import { createHash, randomUUID } from "node:crypto";
import { getEffectiveLoanChangeRecords } from "../domain/loanChangeEvents.js";
import {
  getActiveMortgageReplacementEffectiveDates,
  getInvalidatedMortgageSchedulePeriodKeys,
  getRetiredMortgageSchedulePeriodKeys,
  getMortgageEvidenceLifecycleState,
  mortgageSchedulePeriodKey,
} from "../domain/import/mortgageEvidenceLifecycle.js";
import {
  findAutomaticMortgagePaymentMatches,
  findMortgagePaymentGroupReviews,
  type MortgageAutomaticMatch,
  type MortgageAutomaticMatchObligation,
  type MortgageAutomaticMatchTransaction,
  type MortgagePaymentGroupReviewRecord,
} from "../domain/import/mortgagePaymentMatching.js";
import { getMortgageScheduleDueDate } from "../domain/import/rogalandMortgageHtml.js";
import type { AccountStatementCoveragePeriod, PendingTransactionObservation, Transaction } from "../domain/types.js";
import { isIsoCalendarDate } from "../domain/date/calendarDate.js";
import {
  getActiveMortgageHistoricalPaymentDecisions,
  type MortgageHistoricalPaymentDecision,
} from "../domain/import/mortgageHistoricalPaymentDecisions.js";
import {
  assessMortgagePaymentDecisions,
  getActiveMortgagePaymentDecisions,
  type MortgagePaymentDecision,
} from "../domain/import/mortgagePaymentDecisions.js";
import {
  mortgageObligationId,
  type MortgageCashEvent,
  type MortgageAutomaticMatchPreview,
  type MortgageManualMatchPreview,
  type MortgageCurrencyUnknownCandidate,
  type MortgageHistoricalPaymentCandidate,
  type MortgageHistoricalPaymentPreview,
  type MortgageReconciliationIncompleteReason,
  type MortgageReconciliationPreview,
  type MortgagePaymentReversalCandidate,
  type MortgagePaymentScope,
  type MortgagePaymentScopeSetting,
  type MortgageImportReviewHint,
  type MortgageUndoPaymentReview,
} from "../shared/mortgageCashEvents.js";
import type {
  MortgageEvidenceAcceptanceEvent,
  MortgageEvidencePeriodReconciliationEvent,
  MortgageEvidenceVersion,
} from "../shared/mortgageBankEvidence.js";
import type { LocalLedgerDatabase } from "./backup/localLedgerContracts.js";

interface AutomaticMortgageMatchDecisionInput {
  readonly householdId: string;
  readonly loanId: string;
  readonly accountId: string;
  readonly proposal: MortgageAutomaticMatchPreview;
}

interface ManualMortgageMatchDecisionInput {
  readonly householdId: string;
  readonly loanId: string;
  readonly accountId: string;
  readonly proposal: MortgageManualMatchPreview;
  readonly manualPage?: number;
  readonly showRejected?: boolean;
  readonly searchWindowDays?: 3 | 14;
}

interface HistoricalPaymentContext {
  readonly householdId: string;
  readonly loanId: string;
  readonly accountId: string;
  readonly yearMonth: string;
  readonly page?: number;
}

export type MortgageReconciliationDatabase = Pick<LocalLedgerDatabase,
  | "appendMortgageHistoricalPaymentDecision"
  | "appendMortgagePaymentDecision"
  | "confirmTransactionCurrency"
  | "getAccountsForHousehold"
  | "getTransactionById"
  | "getTransactionsForAccount"
  | "getTransactionsForImportJob"
  | "loadLedgerSnapshotData"
  | "listPendingTransactionObservations"
  | "listAccountStatementCoveragePeriods"
  | "listImportJobHistory"
  | "listLoanChangeEvents"
  | "listLoanRecords"
  | "listMortgageEvidenceLifecycleEvents"
  | "listMortgageEvidenceVersions"
  | "listMortgageHistoricalPaymentDecisions"
  | "listMortgagePaymentDecisions"
  | "listMortgagePaymentGroupReviews"
  | "listMortgagePaymentScopes"
  | "upsertMortgagePaymentGroupReview"
  | "saveMortgagePaymentScope"
  | "listSourceOnlyLoanRecords"
  | "mortgageIdentityFingerprinter"
>;

function revision(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

const maxLegacyRevisionCandidates = 256;
const obligationRevisionPrefix = "v3:";
const previousObligationRevisionPrefix = "v2:";

function obligationRevision(value: unknown, prefix = obligationRevisionPrefix): string {
  // Backup serialization reorders object keys, so persisted revisions must not depend on their order.
  const json = JSON.stringify(value, (_key, nestedValue: unknown) =>
    nestedValue !== null && typeof nestedValue === "object" && !Array.isArray(nestedValue)
      ? Object.fromEntries(Object.entries(nestedValue).sort(([left], [right]) =>
        left < right ? -1 : left > right ? 1 : 0
      ))
      : nestedValue
  );
  return `${prefix}${createHash("sha256").update(json).digest("hex")}`;
}

function sameProposal(
  left: (Omit<MortgageAutomaticMatchPreview, "dueDateIso"> & { readonly dueDateIso: string | null }) | undefined,
  right: Omit<MortgageAutomaticMatchPreview, "dueDateIso"> & { readonly dueDateIso: string | null }
): boolean {
  return left !== undefined && left.obligationId === right.obligationId &&
    left.transactionId === right.transactionId &&
    left.obligationRevision === right.obligationRevision &&
    left.transactionRevision === right.transactionRevision &&
    left.sourceVersionId === right.sourceVersionId &&
    left.periodStartIso === right.periodStartIso &&
    left.periodEndExclusiveIso === right.periodEndExclusiveIso &&
    left.bookedDateIso === right.bookedDateIso &&
    left.dueDateIso === right.dueDateIso &&
    left.scheduledAmountMinor === right.scheduledAmountMinor &&
    left.bookedAmountMinor === right.bookedAmountMinor &&
    left.currencyCode === right.currencyCode &&
    left.merchantRaw === right.merchantRaw;
}

function dateOffset(dateIso: string, days: number): string {
  return new Date(Date.parse(`${dateIso}T00:00:00.000Z`) + days * 86_400_000)
    .toISOString().slice(0, 10);
}

function hasConfirmedWindow(
  periods: readonly AccountStatementCoveragePeriod[],
  currencyCode: string,
  dueDateIso: string
): boolean {
  return confirmedWindowDays(periods, currencyCode, dueDateIso).every(Boolean);
}

function confirmedWindowDays(
  periods: readonly AccountStatementCoveragePeriod[],
  currencyCode: string,
  dueDateIso: string
): boolean[] {
  return Array.from({ length: 7 }, (_, index) => dateOffset(dueDateIso, index - 3))
    .map((dateIso) => periods.some((period) =>
      period.confirmed && period.currencyCode === currencyCode &&
      period.startDateIso <= dateIso && dateIso <= period.endDateIso
    ));
}

export interface MortgageReconciliationService {
  reviewImportedPayments: (input: {
    readonly householdId: string; readonly importJobId: string;
  }) => readonly MortgageImportReviewHint[];
  getPaymentScope: (input: { readonly householdId: string; readonly loanId: string }) => MortgagePaymentScope | null;
  listPaymentsNeedingReview: (input: {
    readonly householdId: string; readonly loanId: string;
  }) => readonly MortgageUndoPaymentReview[];
  savePaymentScope: (input: {
    readonly householdId: string; readonly loanId: string; readonly accountId: string;
    readonly scope: MortgagePaymentScopeSetting["scope"];
  }) => MortgagePaymentScope;
  listCashEvents: (input: {
    readonly householdId: string;
    readonly loanId: string;
    readonly accountId: string;
  }) => readonly MortgageCashEvent[];
  associateAutomaticPayments: (input: {
    readonly householdId: string;
    readonly loanId: string;
    readonly accountId: string;
  }) => readonly MortgagePaymentDecision[];
  requireReviewForChangedAutomaticPayments: (input: {
    readonly householdId: string;
    readonly loanId: string;
  }) => readonly MortgagePaymentDecision[];
  previewAutomaticMatches: (input: {
    readonly householdId: string;
    readonly loanId: string;
    readonly accountId: string;
    readonly manualPage?: number;
    readonly showRejected?: boolean;
    readonly searchWindowDays?: 3 | 14;
  }) => MortgageReconciliationPreview;
  confirmPaymentCurrency: (input: {
    readonly householdId: string;
    readonly loanId: string;
    readonly accountId: string;
    readonly candidate: Pick<MortgageCurrencyUnknownCandidate, "transactionId" | "transactionRevision">;
    readonly currencyCode: string;
    readonly searchWindowDays?: 3 | 14;
  }) => Transaction;
  confirmAutomaticMatch: (input: AutomaticMortgageMatchDecisionInput) => MortgagePaymentDecision;
  confirmManualMatch: (input: ManualMortgageMatchDecisionInput) => MortgagePaymentDecision;
  rejectManualMatch: (input: ManualMortgageMatchDecisionInput) => MortgagePaymentDecision;
  rejectAutomaticMatch: (input: AutomaticMortgageMatchDecisionInput) => MortgagePaymentDecision;
  reconfirmPayment: (
    input: AutomaticMortgageMatchDecisionInput & { readonly decisionId: string }
  ) => MortgagePaymentDecision;
  reconfirmManualPayment: (
    input: ManualMortgageMatchDecisionInput & { readonly decisionId: string }
  ) => MortgagePaymentDecision;
  unlinkPayment: (input: {
    readonly householdId: string;
    readonly loanId: string;
    readonly decisionId: string;
  }) => MortgagePaymentDecision;
  linkPaymentReversal: (input: {
    readonly householdId: string;
    readonly loanId: string;
    readonly accountId: string;
    readonly decisionId: string;
    readonly candidate: MortgagePaymentReversalCandidate;
  }) => MortgagePaymentDecision;
  previewHistoricalPayments: (input: HistoricalPaymentContext) => MortgageHistoricalPaymentPreview;
  confirmHistoricalPayment: (
    input: HistoricalPaymentContext & { readonly candidate: MortgageHistoricalPaymentCandidate }
  ) => MortgageHistoricalPaymentDecision;
  unlinkHistoricalPayment: (input: {
    readonly householdId: string;
    readonly loanId: string;
    readonly decisionId: string;
  }) => MortgageHistoricalPaymentDecision;
}

export function createMortgageReconciliationService(
  database: MortgageReconciliationDatabase
): MortgageReconciliationService {
  function recordProposal(
    { householdId, loanId, accountId, proposal }: AutomaticMortgageMatchDecisionInput,
    action: "confirm" | "reject",
    decisionOrigin: "user" | "automatic" = "user"
  ): MortgagePaymentDecision {
    return database.appendMortgagePaymentDecision({
      id: randomUUID(),
      householdId,
      loanId,
      loanPartId: null,
      accountId,
      obligationId: proposal.obligationId,
      sourceVersionId: proposal.sourceVersionId,
      transactionId: proposal.transactionId,
      obligationRevision: proposal.obligationRevision,
      transactionRevision: proposal.transactionRevision,
      periodStartIso: proposal.periodStartIso,
      periodEndExclusiveIso: proposal.periodEndExclusiveIso,
      action,
      decisionOrigin,
      recordedAtIso: new Date().toISOString(),
    }, () => {
      if (decisionOrigin === "automatic") {
        const scope = service.getPaymentScope({ householdId, loanId });
        if (scope === null || scope.accountId !== accountId || scope.requiresReconfirmation) {
          throw new Error("Mortgage payment scope changed; review it again.");
        }
      }
      const fresh = service.previewAutomaticMatches({ householdId, loanId, accountId }).matches
        .find((match) => match.obligationId === proposal.obligationId &&
          match.transactionId === proposal.transactionId);
      if (!sameProposal(fresh, proposal)) {
        throw new Error("Mortgage payment evidence changed; review it again.");
      }
    });
  }

  function recordManualProposal(
    { householdId, loanId, accountId, proposal, manualPage = 0, showRejected = false, searchWindowDays = 3 }: ManualMortgageMatchDecisionInput,
    action: "confirm" | "reject"
  ): MortgagePaymentDecision {
    return database.appendMortgagePaymentDecision({
      id: randomUUID(),
      householdId,
      loanId,
      loanPartId: null,
      accountId,
      obligationId: proposal.obligationId,
      sourceVersionId: proposal.sourceVersionId,
      transactionId: proposal.transactionId,
      obligationRevision: proposal.obligationRevision,
      transactionRevision: proposal.transactionRevision,
      periodStartIso: proposal.periodStartIso,
      periodEndExclusiveIso: proposal.periodEndExclusiveIso,
      action,
      matchMethod: "manual",
      recordedAtIso: new Date().toISOString(),
    }, () => {
      const fresh = service.previewAutomaticMatches({ householdId, loanId, accountId, manualPage, showRejected, searchWindowDays }).manualCandidates
        .find((candidate) => candidate.obligationId === proposal.obligationId &&
          candidate.transactionId === proposal.transactionId);
      if (!sameProposal(fresh, proposal) || fresh?.previouslyRejected !== proposal.previouslyRejected ||
          fresh?.statementReference !== proposal.statementReference ||
          fresh?.referenceComparison !== proposal.referenceComparison) {
        throw new Error("Mortgage payment evidence changed; review it again.");
      }
    });
  }

  function paymentScopeIdentity(householdId: string, loanId: string, accountId: string): string {
    const account = database.getAccountsForHousehold(householdId).find((entry) => entry.id === accountId);
    const loan = [...database.listLoanRecords(householdId), ...database.listSourceOnlyLoanRecords(householdId)]
      .find((entry) => entry.id === loanId);
    if (account === undefined || loan === undefined) throw new Error("Mortgage loan or payment account is not in this household.");
    const history = database.listMortgageEvidenceLifecycleEvents(householdId, loanId);
    const selectedVersionId = getMortgageEvidenceLifecycleState(history, loanId).selectedVersionId;
    const selectedVersion = database.listMortgageEvidenceVersions(householdId, loanId)
      .find((entry) => entry.id === selectedVersionId);
    const document = selectedVersion?.documents.find((entry) => entry.role === "schedule");
    const fingerprint = document?.identityFingerprint;
    const identity = fingerprint !== undefined && fingerprint.references.length === 1
      ? { keyId: fingerprint.keyId, reference: fingerprint.references[0],
        parts: [...(fingerprint.partReferences ?? [])].sort() }
      : { versionId: selectedVersionId };
    return revision({
      householdId, loanId, accountId, accountCurrency: account.currencyCode,
      accountArchived: account.archivedAtIso !== undefined, loanCurrency: loan.currencyCode,
      sourceCurrency: document?.parsedDocument.identityEvidence.currencyCode ?? null, identity,
    });
  }

  const service: MortgageReconciliationService = {
    reviewImportedPayments: ({ householdId, importJobId }) => {
      const job = database.listImportJobHistory(householdId).find((entry) => entry.id === importJobId);
      if (job === undefined) throw new Error("Statement import was not found in this household.");
      const importedTransactions = database.getTransactionsForImportJob(importJobId);
      if ((job.duplicateCount > 0 || (job.sourceType === "pdf" && job.candidateCount > job.importedCount)) &&
          job.accountId !== null && job.sourceType !== "manual") {
        const snapshot = database.loadLedgerSnapshotData();
        const source = snapshot.importJobs.find((entry) => entry.id === importJobId);
        const identity = job.sourceType === "pdf"
          ? source?.provenance?.contentDigest : source?.provenance?.sourceIdentity;
        if (identity !== undefined && identity !== "") {
          const matchingJobs = new Set(snapshot.importJobs.filter((entry) =>
            entry.id !== importJobId &&
            entry.householdId === householdId &&
            entry.sourceType === job.sourceType &&
            entry.provenance?.accountId === job.accountId &&
            (job.sourceType === "pdf"
              ? entry.provenance?.contentDigest === identity
              : entry.provenance?.sourceIdentity === identity)
          ).map((entry) => entry.id));
          importedTransactions.push(...snapshot.transactions.filter((entry) =>
            entry.importJobId !== undefined && matchingJobs.has(entry.importJobId) &&
            entry.accountId === job.accountId
          ));
        }
      }
      const booked = importedTransactions
        .filter((entry) => entry.householdId === householdId && entry.amountMinor < 0)
        .map((entry) => ({
          accountId: entry.accountId, date: entry.bookedAtIso.slice(0, 10),
          amountMinor: entry.amountMinor, currencyCode: entry.currencyCode,
        }));
      const pending = database.listPendingTransactionObservations(householdId)
        .filter((entry) => entry.importJobId === importJobId && entry.amountMinor < 0 &&
          entry.reconciledTransactionId === undefined)
        .map((entry) => ({
          accountId: entry.accountId, date: entry.transactionDateIso.slice(0, 10),
          amountMinor: entry.amountMinor, currencyCode: entry.currencyCode,
        }));
      const imported = [...booked, ...pending];
      if (imported.length === 0) return [];
      const loans = [...database.listLoanRecords(householdId), ...database.listSourceOnlyLoanRecords(householdId)];
      const scopes = database.listMortgagePaymentScopes(householdId);
      const configuredLoanIds = new Set(scopes.map((setting) => setting.loanId));
      const scopedHints = scopes.flatMap((setting) => {
        const loan = loans.find((entry) => entry.id === setting.loanId);
        if (loan === undefined) throw new Error("Saved mortgage payment loan is unavailable.");
        const events = service.listCashEvents({ householdId, loanId: loan.id, accountId: setting.accountId })
          .filter((event) => event.sourceValidity === "active" && event.settlement.status !== "booked");
        const related = imported.filter((entry) => events.some((event) => {
          const start = event.collectionDate.kind === "lender"
            ? dateOffset(event.collectionDate.dateIso, -3) : dateOffset(event.periodStartIso, -3);
          const end = event.collectionDate.kind === "lender"
            ? dateOffset(event.collectionDate.dateIso, 3) : dateOffset(event.periodEndExclusiveIso, 2);
          return entry.date >= start && entry.date <= end &&
            (entry.accountId === setting.accountId ||
              (-entry.amountMinor === event.amountMinor &&
                (entry.currencyCode === undefined || entry.currencyCode === event.currencyCode)));
        }));
        return related.length === 0 ? [] : [{
          loanId: loan.id, loanLabel: loan.label,
          differentAccount: related.every((entry) => entry.accountId !== setting.accountId),
          paymentAccountConfigured: true,
        }];
      });
      const importedPaymentKeysByAccount = new Map<string, Set<string>>();
      const paymentKey = (dateIso: string, currencyCode: string, amountMinor: number): string =>
        JSON.stringify([dateIso, currencyCode, amountMinor]);
      for (const entry of imported) {
        if (entry.currencyCode === undefined) continue;
        const accountKeys = importedPaymentKeysByAccount.get(entry.accountId) ?? new Set<string>();
        accountKeys.add(paymentKey(entry.date, entry.currencyCode, -entry.amountMinor));
        importedPaymentKeysByAccount.set(entry.accountId, accountKeys);
      }
      const setupHints = loans.flatMap((loan) => {
        if (configuredLoanIds.has(loan.id)) return [];
        const hasPossiblePayment = [...importedPaymentKeysByAccount].some(([accountId, paymentKeys]) =>
          service.listCashEvents({ householdId, loanId: loan.id, accountId })
            .some((event) => {
              if (event.sourceValidity !== "active" || event.settlement.status === "booked" ||
                  event.collectionDate.kind !== "lender") return false;
              for (let offset = -3; offset <= 3; offset += 1) {
                if (paymentKeys.has(paymentKey(
                  dateOffset(event.collectionDate.dateIso, offset),
                  event.currencyCode,
                  event.amountMinor
                ))) return true;
              }
              return false;
            })
        );
        return hasPossiblePayment ? [{
          loanId: loan.id,
          loanLabel: loan.label,
          differentAccount: false,
          paymentAccountConfigured: false,
        }] : [];
      });
      return [...scopedHints, ...setupHints];
    },
    listPaymentsNeedingReview: ({ householdId, loanId }) => {
      const history = database.listMortgageEvidenceLifecycleEvents(householdId, loanId);
      const undoneIds = new Set(getMortgageEvidenceLifecycleState(history, loanId).undoneAcceptanceEventIds);
      const undoneVersionIds = new Set(history.flatMap((event) =>
        event.kind === "accept" && undoneIds.has(event.id) ? [event.versionId] : []
      ));
      const decisions = getActiveMortgagePaymentDecisions(database.listMortgagePaymentDecisions(householdId))
        .filter((decision) => decision.loanId === loanId && undoneVersionIds.has(decision.sourceVersionId));
      const accounts = database.getAccountsForHousehold(householdId);
      return [...new Set(decisions.map((decision) => decision.accountId))].flatMap((accountId) => {
        const account = accounts.find((entry) => entry.id === accountId);
        if (account === undefined) throw new Error("Linked mortgage payment account was not found.");
        const decisionIds = new Set(decisions.filter((decision) => decision.accountId === accountId)
          .map((decision) => decision.id));
        return service.previewAutomaticMatches({ householdId, loanId, accountId }).associations
          .filter((association) => association.status === "needs-review" && decisionIds.has(association.decisionId))
          .map((association) => ({
            accountId, accountName: account.name, decisionId: association.decisionId,
            transactionId: association.transactionId, periodStartIso: association.periodStartIso,
            bookedTransaction: association.bookedTransaction,
          }));
      });
    },
    getPaymentScope: ({ householdId, loanId }) => {
      const setting = database.listMortgagePaymentScopes(householdId).find((entry) => entry.loanId === loanId);
      if (setting === undefined) return null;
      return {
        ...setting,
        requiresReconfirmation: setting.identityRevision !== paymentScopeIdentity(householdId, loanId, setting.accountId),
      };
    },
    savePaymentScope: ({ householdId, loanId, accountId, scope }) => {
      if (scope !== "full" && scope !== "partial" && scope !== "unknown") {
        throw new Error("Mortgage payment cash scope is invalid.");
      }
      const account = database.getAccountsForHousehold(householdId).find((entry) => entry.id === accountId);
      if (account === undefined || account.archivedAtIso !== undefined) throw new Error("Choose an active payment account.");
      const identityRevision = paymentScopeIdentity(householdId, loanId, accountId);
      const setting: MortgagePaymentScopeSetting = {
        householdId, loanId, accountId, scope, identityRevision, updatedAtIso: new Date().toISOString(),
      };
      database.saveMortgagePaymentScope(setting, () => {
        if (paymentScopeIdentity(householdId, loanId, accountId) !== identityRevision) {
          throw new Error("Mortgage payment account or loan identity changed; review it again.");
        }
      });
      return { ...setting, requiresReconfirmation: false };
    },
    confirmPaymentCurrency: ({ householdId, loanId, accountId, candidate, currencyCode, searchWindowDays = 3 }) =>
      database.confirmTransactionCurrency({
        householdId, accountId, transactionId: candidate.transactionId, currencyCode,
      }, (current) => {
        const preview = service.previewAutomaticMatches({ householdId, loanId, accountId, searchWindowDays });
        if (revision(current) !== candidate.transactionRevision ||
            ![...preview.currencyUnknownCandidates, ...preview.confirmedCurrencyCandidates]
              .some((entry) => entry.transactionId === current.id &&
                entry.transactionRevision === candidate.transactionRevision)) {
          throw new Error("Transaction evidence changed; review its currency again.");
        }
      }),
    listCashEvents: (input) => service.previewAutomaticMatches(input).cashEvents,
    requireReviewForChangedAutomaticPayments: (input) => {
      const decisions: MortgagePaymentDecision[] = [];
      const active = getActiveMortgagePaymentDecisions(database.listMortgagePaymentDecisions(input.householdId))
        .filter((decision) => decision.loanId === input.loanId && decision.action === "confirm" &&
          decision.decisionOrigin === "automatic");
      for (const accountId of new Set(active.map((decision) => decision.accountId))) {
        const preview = service.previewAutomaticMatches({ ...input, accountId });
        for (const association of preview.associations.filter((entry) => entry.status === "needs-review")) {
          const original = active.find((decision) => decision.id === association.decisionId);
          if (original === undefined) continue;
          decisions.push(database.appendMortgagePaymentDecision({
            ...original,
            id: randomUUID(),
            action: "review",
            recordedAtIso: new Date().toISOString(),
          }, () => {
            const current = service.previewAutomaticMatches({ ...input, accountId }).associations
              .find((entry) => entry.decisionId === original.id);
            if (current?.status !== "needs-review") {
              throw new Error("Mortgage payment evidence changed; review it again.");
            }
          }));
        }
      }
      return decisions;
    },
    associateAutomaticPayments: (input) => {
      const decisions = [...service.requireReviewForChangedAutomaticPayments(input)];
      const scope = service.getPaymentScope(input);
      if (scope === null || scope.accountId !== input.accountId || scope.requiresReconfirmation) return decisions;
      for (const proposal of service.previewAutomaticMatches(input).matches) {
        decisions.push(recordProposal({ ...input, proposal }, "confirm", "automatic"));
      }
      return decisions;
    },
    rejectAutomaticMatch: (input) => recordProposal(input, "reject"),
    confirmAutomaticMatch: (input) => recordProposal(input, "confirm"),
    confirmManualMatch: (input) => recordManualProposal(input, "confirm"),
    rejectManualMatch: (input) => recordManualProposal(input, "reject"),
    reconfirmPayment: ({ householdId, loanId, accountId, decisionId, proposal }) => {
      const original = getActiveMortgagePaymentDecisions(database.listMortgagePaymentDecisions(householdId))
        .find((decision) => decision.id === decisionId && decision.loanId === loanId &&
          decision.accountId === accountId);
      if (original === undefined) throw new Error("Mortgage payment association is not active.");
      if (original.action === "reverse") {
        throw new Error("A reversed mortgage payment cannot be reconfirmed.");
      }
      return database.appendMortgagePaymentDecision({
        ...original,
        id: randomUUID(),
        sourceVersionId: proposal.sourceVersionId,
        obligationRevision: proposal.obligationRevision,
        transactionRevision: proposal.transactionRevision,
        action: "reconfirm",
        decisionOrigin: "user",
        recordedAtIso: new Date().toISOString(),
      }, () => {
        const association = service.previewAutomaticMatches({ householdId, loanId, accountId }).associations
          .find((entry) => entry.decisionId === decisionId);
        if (association?.status !== "needs-review" ||
            !sameProposal(association.reviewProposal ?? undefined, proposal)) {
          throw new Error("Mortgage payment evidence changed; review it again.");
        }
      });
    },
    reconfirmManualPayment: ({ householdId, loanId, accountId, decisionId, proposal }) => {
      const original = getActiveMortgagePaymentDecisions(database.listMortgagePaymentDecisions(householdId))
        .find((decision) => decision.id === decisionId && decision.loanId === loanId &&
          decision.accountId === accountId);
      if (original === undefined) throw new Error("Mortgage payment association is not active.");
      if (original.action === "reverse") {
        throw new Error("A reversed mortgage payment cannot be reconfirmed.");
      }
      return database.appendMortgagePaymentDecision({
        ...original,
        id: randomUUID(),
        sourceVersionId: proposal.sourceVersionId,
        obligationRevision: proposal.obligationRevision,
        transactionRevision: proposal.transactionRevision,
        action: "reconfirm",
        matchMethod: "manual",
        decisionOrigin: "user",
        recordedAtIso: new Date().toISOString(),
      }, () => {
        const association = service.previewAutomaticMatches({ householdId, loanId, accountId }).associations
          .find((entry) => entry.decisionId === decisionId);
        const fresh = association?.manualReviewProposal;
        if (association?.status !== "needs-review" || fresh === null ||
            !sameProposal(fresh, proposal) || fresh?.previouslyRejected !== proposal.previouslyRejected ||
            fresh?.statementReference !== proposal.statementReference ||
            fresh?.referenceComparison !== proposal.referenceComparison) {
          throw new Error("Mortgage payment evidence changed; review it again.");
        }
      });
    },
    unlinkPayment: ({ householdId, loanId, decisionId }) => {
      const original = database.listMortgagePaymentDecisions(householdId)
        .find((decision) => decision.id === decisionId && decision.loanId === loanId &&
          (decision.action === "confirm" || decision.action === "reconfirm" ||
            decision.action === "review" || decision.action === "reverse"));
      if (original === undefined) throw new Error("Mortgage payment association is not active.");
      return database.appendMortgagePaymentDecision({
        id: randomUUID(),
        householdId,
        loanId,
        loanPartId: original.loanPartId,
        accountId: original.accountId,
        obligationId: original.obligationId,
        sourceVersionId: original.sourceVersionId,
        transactionId: original.transactionId,
        obligationRevision: original.obligationRevision,
        transactionRevision: original.transactionRevision,
        periodStartIso: original.periodStartIso,
        periodEndExclusiveIso: original.periodEndExclusiveIso,
        action: "unlink",
        ...(original.matchMethod === undefined ? {} : { matchMethod: original.matchMethod }),
        recordedAtIso: new Date().toISOString(),
      }, () => {
        const latest = [...database.listMortgagePaymentDecisions(householdId)].reverse()
          .find((decision) => decision.obligationId === original.obligationId &&
            decision.transactionId === original.transactionId);
        if (latest?.id !== decisionId ||
            (latest.action !== "confirm" && latest.action !== "reconfirm" &&
              latest.action !== "review" && latest.action !== "reverse")) {
          throw new Error("Mortgage payment association changed; review it again.");
        }
      });
    },
    linkPaymentReversal: ({ householdId, loanId, accountId, decisionId, candidate }) => {
      const original = getActiveMortgagePaymentDecisions(database.listMortgagePaymentDecisions(householdId))
        .find((decision) => decision.id === decisionId && decision.loanId === loanId &&
          decision.accountId === accountId);
      if (original === undefined || (original.action !== "confirm" && original.action !== "reconfirm")) {
        throw new Error("Mortgage payment association is not active.");
      }
      return database.appendMortgagePaymentDecision({
        ...original,
        id: randomUUID(),
        action: "reverse",
        decisionOrigin: "user",
        reversalOfDecisionId: original.id,
        reversalTransactionId: candidate.transactionId,
        reversalTransactionRevision: candidate.transactionRevision,
        recordedAtIso: new Date().toISOString(),
      }, () => {
        const association = service.previewAutomaticMatches({ householdId, loanId, accountId })
          .associations.find((entry) => entry.decisionId === decisionId);
        const fresh = association?.reversalCandidates.find((entry) =>
          entry.transactionId === candidate.transactionId
        );
        if (association?.status !== "linked" || fresh === undefined ||
            fresh.transactionRevision !== candidate.transactionRevision ||
            fresh.bookedAtIso !== candidate.bookedAtIso || fresh.amountMinor !== candidate.amountMinor ||
            fresh.currencyCode !== candidate.currencyCode || fresh.merchantRaw !== candidate.merchantRaw) {
          throw new Error("Mortgage reversal evidence changed; review it again.");
        }
      });
    },
    previewHistoricalPayments: ({ householdId, loanId, accountId, yearMonth, page = 0 }) => {
      if (!/^\d{4}-\d{2}$/.test(yearMonth) || !isIsoCalendarDate(`${yearMonth}-01`)) {
        throw new Error("Historical payment month must be a valid calendar month.");
      }
      if (!Number.isSafeInteger(page) || page < 0 || page > Math.floor(Number.MAX_SAFE_INTEGER / 50)) {
        throw new Error("Historical payment page is invalid.");
      }
      const account = database.getAccountsForHousehold(householdId).find((entry) => entry.id === accountId);
      if (account === undefined) throw new Error("Mortgage payment account is not in this household.");
      const loan = [...database.listLoanRecords(householdId), ...database.listSourceOnlyLoanRecords(householdId)]
        .find((entry) => entry.id === loanId);
      if (loan === undefined) throw new Error("Mortgage loan is not in this household.");
      const loanRevision = revision(loan);
      const transactions = database.getTransactionsForAccount(accountId);
      const byId = new Map(transactions.map((transaction) => [transaction.id, transaction]));
      const historical = getActiveMortgageHistoricalPaymentDecisions(
        database.listMortgageHistoricalPaymentDecisions(householdId)
      );
      const linkedReferences = new Set(historical.flatMap((decision) => {
        const transaction = byId.get(decision.transactionId);
        if (decision.loanId !== loanId || decision.accountId !== accountId ||
            decision.loanRevision !== loanRevision || transaction === undefined ||
            revision(transaction) !== decision.transactionRevision || !transaction.sourceReference?.trim()) {
          return [];
        }
        return [database.mortgageIdentityFingerprinter.fingerprint(transaction.sourceReference)];
      }));
      const unavailable = new Set([
        ...assessMortgagePaymentDecisions(database.listMortgagePaymentDecisions(householdId))
          .unavailableTransactionIds,
        ...historical.map((decision) => decision.transactionId),
      ]);
      const inMonth = transactions.filter((transaction) =>
        transaction.bookedAtIso.slice(0, 7) === yearMonth && transaction.amountMinor < 0 &&
        !unavailable.has(transaction.id)
      );
      const eligible = inMonth.filter((transaction) => transaction.currencyCode === loan.currencyCode);
      return {
        candidates: eligible.slice(page * 50, (page + 1) * 50).map((transaction) => ({
          transactionId: transaction.id,
          transactionRevision: revision(transaction),
          loanRevision,
          bookedDateIso: transaction.bookedAtIso.slice(0, 10),
          amountMinor: transaction.amountMinor,
          currencyCode: loan.currencyCode,
          merchantRaw: transaction.merchantRaw,
          referenceMatchesLinkedPayment: transaction.sourceReference?.trim()
            ? linkedReferences.has(database.mortgageIdentityFingerprinter.fingerprint(transaction.sourceReference))
            : false,
        })),
        hasPrevious: page > 0,
        hasNext: (page + 1) * 50 < eligible.length,
        currencyUnknownCount: inMonth.filter((transaction) => transaction.currencyCode === undefined).length,
        associations: historical.filter((decision) => decision.loanId === loanId && decision.accountId === accountId)
          .map((decision) => {
            const transaction = byId.get(decision.transactionId);
            return {
              decisionId: decision.id,
              transactionId: decision.transactionId,
              status: transaction !== undefined && revision(transaction) === decision.transactionRevision &&
                loanRevision === decision.loanRevision ? "linked" as const : "needs-review" as const,
              bookedTransaction: transaction === undefined ? null : {
                bookedAtIso: transaction.bookedAtIso,
                amountMinor: transaction.amountMinor,
                currencyCode: transaction.currencyCode ?? null,
                merchantRaw: transaction.merchantRaw,
              },
            };
          }),
      };
    },
    confirmHistoricalPayment: ({ candidate, ...context }) =>
      database.appendMortgageHistoricalPaymentDecision({
        id: randomUUID(), householdId: context.householdId, loanId: context.loanId, accountId: context.accountId,
        transactionId: candidate.transactionId, loanRevision: candidate.loanRevision,
        transactionRevision: candidate.transactionRevision, action: "confirm", recordedAtIso: new Date().toISOString(),
      }, () => {
        const fresh = service.previewHistoricalPayments(context).candidates
          .find((entry) => entry.transactionId === candidate.transactionId);
        if (fresh === undefined || fresh.transactionRevision !== candidate.transactionRevision ||
            fresh.loanRevision !== candidate.loanRevision || fresh.bookedDateIso !== candidate.bookedDateIso ||
            fresh.amountMinor !== candidate.amountMinor || fresh.currencyCode !== candidate.currencyCode ||
            fresh.merchantRaw !== candidate.merchantRaw ||
            fresh.referenceMatchesLinkedPayment !== candidate.referenceMatchesLinkedPayment) {
          throw new Error("Historical mortgage payment evidence changed; review it again.");
        }
      }),
    unlinkHistoricalPayment: ({ householdId, loanId, decisionId }) => {
      const original = getActiveMortgageHistoricalPaymentDecisions(database.listMortgageHistoricalPaymentDecisions(householdId))
        .find((entry) => entry.id === decisionId && entry.loanId === loanId);
      if (original === undefined) throw new Error("Historical mortgage payment association is not active.");
      return database.appendMortgageHistoricalPaymentDecision({
        ...original, id: randomUUID(), action: "unlink", recordedAtIso: new Date().toISOString(),
      }, () => {
        const active = getActiveMortgageHistoricalPaymentDecisions(
          database.listMortgageHistoricalPaymentDecisions(householdId)
        );
        if (!active.some((entry) => entry.id === decisionId && entry.loanId === loanId)) {
          throw new Error("Historical mortgage payment association changed; review it again.");
        }
      });
    },
    previewAutomaticMatches: ({ householdId, loanId, accountId, manualPage = 0, showRejected = false, searchWindowDays = 3 }) => {
      if (!Number.isSafeInteger(manualPage) || manualPage < 0 ||
          manualPage > Math.floor(Number.MAX_SAFE_INTEGER / 50) - 1) {
        throw new Error("Mortgage payment candidate page is invalid.");
      }
      if (typeof showRejected !== "boolean") throw new Error("Mortgage rejected-payment view is invalid.");
      if (searchWindowDays !== 3 && searchWindowDays !== 14) throw new Error("Mortgage payment search window is invalid.");
      const householdAccounts = database.getAccountsForHousehold(householdId);
      const account = householdAccounts.find((candidate) => candidate.id === accountId);
      if (account === undefined) throw new Error("Mortgage payment account is not in this household.");
      const loans = [
        ...database.listLoanRecords(householdId),
        ...database.listSourceOnlyLoanRecords(householdId),
      ];
      const loanIds = new Set(loans.map((loan) => loan.id));
      const loan = loans.find((candidate) => candidate.id === loanId);
      if (loan === undefined) throw new Error("Mortgage loan is not in this household.");
      const paymentScope = service.getPaymentScope({ householdId, loanId });
      const coverageByAccount = new Map(householdAccounts.map((candidate) => [
        candidate.id,
        database.listAccountStatementCoveragePeriods(candidate.id),
      ]));
      const coverage = coverageByAccount.get(accountId) ?? [];
      const transactions = database.getTransactionsForAccount(accountId);
      const householdTransactions = householdAccounts.flatMap((candidate) =>
        candidate.id === accountId ? transactions : database.getTransactionsForAccount(candidate.id)
      );
      const accountNameById = new Map(householdAccounts.map((candidate) => [candidate.id, candidate.name]));
      const pendingObservations = database.listPendingTransactionObservations(householdId);
      const allHistory = database.listMortgageEvidenceLifecycleEvents(householdId);
      const replacementDates = getActiveMortgageReplacementEffectiveDates(allHistory, loanId);
      const obligations: MortgageAutomaticMatchObligation[] = [];
      const cashObligations: MortgageAutomaticMatchObligation[] = [];
      const sourceByObligation = new Map<string, {
        sourceVersionId: string;
        periodStartIso: string;
        periodEndExclusiveIso: string;
        loanId: string;
        sourceValidity: "active" | "invalidated" | "superseded";
        sourceUndone: boolean;
        plannedComponents: MortgageCashEvent["plannedComponents"];
        matchesPriorRevision: (priorRevision: string) => boolean;
      }>();
      const eventCoverageByObligation = new Map<string, MortgageCashEvent["coverage"]>();
      const reasons = new Set<MortgageReconciliationIncompleteReason>();
      let legacySearchAttempts = 0;

      for (const candidateLoanId of loanIds) {
        const history = allHistory.filter((event) => event.loanId === candidateLoanId);
        const state = getMortgageEvidenceLifecycleState(history, candidateLoanId);
        const activeAcceptance = history.find((event): event is MortgageEvidenceAcceptanceEvent =>
          event.kind === "accept" && event.id === state.activeAcceptanceEventId
        );
        const versions = database.listMortgageEvidenceVersions(householdId, candidateLoanId);
        const activeVersion = versions
          .find((entry) => entry.id === state.selectedVersionId);
        const noActivePlan = state.activeAcceptanceEventId === null && state.selectedVersionId === null;
        if (activeAcceptance === undefined || activeVersion === undefined) {
          if (candidateLoanId === loanId) reasons.add("source-inactive");
          if (!noActivePlan) continue;
        }
        const sources: Array<{
          acceptance: MortgageEvidenceAcceptanceEvent;
          version: MortgageEvidenceVersion;
          beforePeriod: string | null;
          sourceUndone: boolean;
        }> = [];
        let acceptance: MortgageEvidenceAcceptanceEvent | undefined = activeAcceptance;
        let version: MortgageEvidenceVersion | undefined = activeVersion;
        let beforePeriod: string | null = null;
        const visited = new Set<string>();
        while (acceptance !== undefined && version !== undefined && !visited.has(acceptance.id)) {
          visited.add(acceptance.id);
          sources.push({ acceptance, version, beforePeriod, sourceUndone: false });
          const schedule = version.documents.find((entry) => entry.role === "schedule");
          const rows = schedule?.parsedDocument.scheduleRows ?? [];
          const acceptedKeys = acceptance.acceptanceScope.schedulePeriodKeys;
          const keys = rows.map(mortgageSchedulePeriodKey).filter((key): key is string => key !== null);
          if (rows.length === 0 || keys.length !== rows.length || rows.some((row) =>
            row.period.granularity !== "monthly"
          ) || keys.some((key) => !acceptedKeys.includes(key)
          ) || !acceptance.acceptanceScope.documentRoles.includes("schedule") ||
              (acceptance.continuityDecision.kind !== "same-loan" &&
                acceptance.continuityDecision.kind !== "new-baseline")) break;
          const earliest = keys.sort()[0]!;
          if (beforePeriod === null || earliest < beforePeriod) beforePeriod = earliest;
          const previousAcceptanceId: string | null = acceptance.previousAcceptanceEventId;
          const previousVersionId: string | null = acceptance.previousVersionId;
          acceptance = history.find((event): event is MortgageEvidenceAcceptanceEvent =>
            event.kind === "accept" && event.id === previousAcceptanceId && event.versionId === previousVersionId
          );
          version = versions.find((entry) => entry.id === previousVersionId);
        }
        const undoneIds = new Set(state.undoneAcceptanceEventIds);
        const versionsById = new Map(versions.map((entry) => [entry.id, entry]));
        const undoneSources = history.flatMap((event) => {
          if (event.kind !== "accept" || !undoneIds.has(event.id)) return [];
          const undoneVersion = versionsById.get(event.versionId);
          return undoneVersion === undefined ? [] : [{
            acceptance: event, version: undoneVersion, beforePeriod: null, sourceUndone: true,
          }];
        }).sort((left, right) => right.version.versionNumber - left.version.versionNumber);
        sources.push(...undoneSources);
        const changes = database.listLoanChangeEvents(householdId, candidateLoanId);
        const changesById = new Map(changes.map((change) => [change.id, change]));
        const representedPeriodKeys = new Set<string>();
        const activeAnnualYears = new Set<number>();
        for (const { acceptance, version, beforePeriod, sourceUndone } of sources) {
        const invalidated = new Set(getInvalidatedMortgageSchedulePeriodKeys(
          version, acceptance, getEffectiveLoanChangeRecords(changes),
          candidateLoanId === loanId
            ? replacementDates
            : getActiveMortgageReplacementEffectiveDates(allHistory, candidateLoanId),
          history.filter((event): event is MortgageEvidencePeriodReconciliationEvent =>
            event.kind === "period-reconciled"
          )
        ));
        const retired = new Set(getRetiredMortgageSchedulePeriodKeys(
          version, acceptance, getEffectiveLoanChangeRecords(changes),
          candidateLoanId === loanId
            ? replacementDates
            : getActiveMortgageReplacementEffectiveDates(allHistory, candidateLoanId)
        ));
        const document = version.documents.find((entry) => entry.role === "schedule");
        if (document === undefined || !acceptance.acceptanceScope.documentRoles.includes("schedule")) {
          if (candidateLoanId === loanId && !sourceUndone) reasons.add("source-inactive");
          continue;
        }
        const fingerprint = document.identityFingerprint;
        const reference = fingerprint?.keyId === database.mortgageIdentityFingerprinter.keyId &&
          fingerprint.references.length === 1
          ? { keyId: fingerprint.keyId, digest: fingerprint.references[0]! }
          : null;
        for (const row of document.parsedDocument.scheduleRows) {
          const periodKey = mortgageSchedulePeriodKey(row);
          if (periodKey === null || !acceptance.acceptanceScope.schedulePeriodKeys.includes(periodKey)) continue;
          if (beforePeriod !== null && periodKey >= beforePeriod) continue;
          if (representedPeriodKeys.has(periodKey) ||
              (sourceUndone && row.period.granularity === "monthly" && activeAnnualYears.has(row.period.year))) {
            continue;
          }
          representedPeriodKeys.add(periodKey);
          if (!sourceUndone && row.period.granularity === "annual") activeAnnualYears.add(row.period.year);
          if (row.period.granularity !== "monthly" || row.paymentMinor === null ||
              row.paymentMinor <= 0 || (fingerprint?.partReferences?.length ?? 0) > 0) {
            if (!sourceUndone) {
              if (candidateLoanId === loanId) reasons.add("unsupported-period");
              else reasons.add("competing-source-unknown");
            }
            continue;
          }
          const year = row.period.year;
          const month = row.period.month;
          const periodStartIso = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-01`;
          const periodEndExclusiveIso = month === 12
            ? `${String(year + 1).padStart(4, "0")}-01-01`
            : `${String(year).padStart(4, "0")}-${String(month + 1).padStart(2, "0")}-01`;
          const currencyCode = document.parsedDocument.identityEvidence.currencyCode;
          if (currencyCode === null) {
            if (!sourceUndone) {
              if (candidateLoanId === loanId) reasons.add("currency-unknown");
              else reasons.add("competing-source-unknown");
            }
            continue;
          }
          const dueDate = getMortgageScheduleDueDate(row);
          const identity = {
            householdId, loanId: candidateLoanId, loanPartId: null, periodStartIso, periodEndExclusiveIso,
          };
          const obligationId = mortgageObligationId(identity);
          const sourceValidity = retired.has(periodKey)
            ? "superseded"
            : sourceUndone || invalidated.has(periodKey) ? "invalidated" : "active";
          const isLaterChange = (index: number): boolean => {
            let change = changes[index];
            const seen = new Set<string>();
            while (change !== undefined && !seen.has(change.id)) {
              seen.add(change.id);
              if ("effectiveDateIso" in change && change.effectiveDateIso < periodEndExclusiveIso) return false;
              if (change.correction === undefined) return "effectiveDateIso" in change;
              change = changesById.get(change.correction.targetEventId);
            }
            return false;
          };
          const revisionEvidence = {
            versionId: version.id, acceptance, history, changes, row, accountId, coverage, sourceValidity,
          };
          const periodRevisionEvidence = {
            ...revisionEvidence,
            history: history.filter((event) =>
              event.kind !== "period-reconciled" || event.schedulePeriodKey === periodKey
            ),
            changes: changes.filter((_change, index) => !isLaterChange(index)),
          };
          const acceptanceAffectsPeriod = (event: MortgageEvidenceAcceptanceEvent): boolean =>
            !event.acceptanceScope.documentRoles.includes("schedule") ||
            event.acceptanceScope.schedulePeriodKeys.length === 0 ||
            event.acceptanceScope.schedulePeriodKeys.some((key) =>
              key === periodKey || key === String(year)
            );
          const periodRevision = obligationRevision({
            ...periodRevisionEvidence,
            history: periodRevisionEvidence.history.filter((event) => {
              if (event.kind === "accept") return acceptanceAffectsPeriod(event);
              if (event.kind === "undo") {
                const target = history.find((candidate): candidate is MortgageEvidenceAcceptanceEvent =>
                  candidate.kind === "accept" && candidate.id === event.targetAcceptanceEventId
                );
                return target === undefined || acceptanceAffectsPeriod(target);
              }
              return true;
            }),
            coverage: dueDate === null ? [] : confirmedWindowDays(coverage, currencyCode, dueDate),
          });
          if (sourceValidity === "invalidated" && !sourceUndone) {
            if (candidateLoanId === loanId) reasons.add("source-invalidated");
            else reasons.add("competing-source-unknown");
          }
          const coverageConfirmed = dueDate !== null && hasConfirmedWindow(coverage, currencyCode, dueDate);
          const coveredAccountIds = dueDate === null ? [] : householdAccounts
            .filter((candidate) => hasConfirmedWindow(
              coverageByAccount.get(candidate.id) ?? [], currencyCode, dueDate
            ))
            .map((candidate) => candidate.id);
          eventCoverageByObligation.set(obligationId, {
            status: coveredAccountIds.length === 0
              ? "unknown"
              : coveredAccountIds.length === householdAccounts.length ? "complete" : "partial",
            accountIds: coveredAccountIds,
          });
          if (candidateLoanId === loanId && sourceValidity !== "superseded" && !sourceUndone) {
            if (dueDate === null) reasons.add("due-date-unknown");
            if (dueDate !== null && !coverageConfirmed) reasons.add("coverage-unknown");
            if (reference === null) reasons.add("reference-unknown");
          }
          const cashObligation: MortgageAutomaticMatchObligation = {
            ...identity,
            obligationId,
            debitAccountId: candidateLoanId === loanId ? accountId : null,
            currencyCode,
            amountMinor: row.paymentMinor,
            dueDate: dueDate === null ? { kind: "unknown" } : { kind: "lender", dateIso: dueDate },
            loanReferenceFingerprint: reference,
            statementCoverageConfirmed: coverageConfirmed,
            revision: periodRevision,
          };
          cashObligations.push(cashObligation);
          if (sourceValidity === "active") obligations.push(cashObligation);
          sourceByObligation.set(obligationId, {
            sourceVersionId: version.id,
            periodStartIso,
            periodEndExclusiveIso,
            loanId: candidateLoanId,
            sourceValidity,
            sourceUndone,
            plannedComponents: {
              principalMinor: row.principalMinor,
              interestMinor: row.interestMinor,
              feeMinor: row.feeMinor,
            },
            matchesPriorRevision: (priorRevision) => {
              if (priorRevision.startsWith(obligationRevisionPrefix)) return false;
              const isVersionedV2 = priorRevision.startsWith(previousObligationRevisionPrefix);
              if (!isVersionedV2) {
                if (legacySearchAttempts >= maxLegacyRevisionCandidates) return false;
                legacySearchAttempts++;
              }
              const previousRevision = obligationRevision(periodRevisionEvidence, previousObligationRevisionPrefix);
              if (priorRevision === previousRevision ||
                  priorRevision === previousRevision.slice(previousObligationRevisionPrefix.length)) return true;
              if (isVersionedV2) return false;
              if (legacySearchAttempts >= maxLegacyRevisionCandidates) return false;
              const removable = [
                ...history.flatMap((event, index) =>
                  event.kind === "period-reconciled" && event.schedulePeriodKey !== periodKey
                    ? [{ kind: "history" as const, index }] : []
                ),
                ...changes.flatMap((_change, index) =>
                  isLaterChange(index) ? [{ kind: "change" as const, index }] : []
                ),
              ];
              const removed = new Set<number>();
              const matchesCandidate = (): boolean => {
                if (legacySearchAttempts >= maxLegacyRevisionCandidates) return false;
                legacySearchAttempts++;
                const removedHistory = new Set<number>();
                const removedChanges = new Set<number>();
                for (const index of removed) {
                  const event = removable[index]!;
                  (event.kind === "history" ? removedHistory : removedChanges).add(event.index);
                }
                return revision({
                  ...revisionEvidence,
                  history: history.filter((_event, index) => !removedHistory.has(index)),
                  changes: changes.filter((_event, index) => !removedChanges.has(index)),
                }) === priorRevision;
              };
              if (matchesCandidate()) return true;
              removable.forEach((_event, index) => removed.add(index));
              if (removable.length > 0 && matchesCandidate()) return true;
              removed.clear();
              const historyPositions = new Map<number, number>();
              const changePositions = new Map<number, number>();
              removable.forEach((event, index) =>
                (event.kind === "history" ? historyPositions : changePositions).set(event.index, index)
              );
              const suffix = (length: number, positions: Map<number, number>): number[] => {
                const result: number[] = [];
                for (let index = length - 1; index >= 0; index--) {
                  const position = positions.get(index);
                  if (position === undefined) break;
                  result.push(position);
                }
                return result;
              };
              const historySuffix = suffix(history.length, historyPositions);
              const changeSuffix = suffix(changes.length, changePositions);
              let suffixAttempts = 0;
              for (let count = 1; count <= historySuffix.length + changeSuffix.length &&
                suffixAttempts < 64 && legacySearchAttempts < maxLegacyRevisionCandidates; count++) {
                for (let historyCount = Math.max(0, count - changeSuffix.length);
                  historyCount <= Math.min(count, historySuffix.length) &&
                    suffixAttempts < 64 && legacySearchAttempts < maxLegacyRevisionCandidates; historyCount++) {
                  for (const index of historySuffix.slice(0, historyCount)) removed.add(index);
                  for (const index of changeSuffix.slice(0, count - historyCount)) removed.add(index);
                  suffixAttempts++;
                  if (matchesCandidate()) return true;
                  removed.clear();
                }
              }
              const search = (start: number, remaining: number): boolean => {
                if (legacySearchAttempts >= maxLegacyRevisionCandidates) return false;
                if (remaining === 0) return matchesCandidate();
                for (let index = start; index <= removable.length - remaining; index++) {
                  removed.add(index);
                  if (search(index + 1, remaining - 1)) return true;
                  removed.delete(index);
                  if (legacySearchAttempts >= maxLegacyRevisionCandidates) return false;
                }
                return false;
              };
              // Legacy hashes reveal no event ordering; compare only exact candidates within a bounded search.
              for (let count = 1;
                count < removable.length && legacySearchAttempts < maxLegacyRevisionCandidates; count++) {
                if (search(0, count)) return true;
              }
              return false;
            },
          });
        }
        }
      }

      const pendingCandidatesById = new Map<string, PendingTransactionObservation>();
      const obligationIdsByPendingId = new Map<string, Set<string>>();
      const pendingIdsByObligationId = new Map<string, Set<string>>();
      for (const obligation of obligations) {
        if (obligation.dueDate.kind !== "lender" || obligation.loanReferenceFingerprint === null ||
            !obligation.statementCoverageConfirmed || obligation.amountMinor <= 0 ||
            (obligation.debitAccountId !== null && obligation.debitAccountId !== accountId)) continue;
        const earliestDate = dateOffset(obligation.dueDate.dateIso, -3);
        const latestDate = dateOffset(obligation.dueDate.dateIso, 3);
        for (const observation of pendingObservations) {
          if (observation.householdId !== householdId || observation.accountId !== accountId ||
              observation.reconciledTransactionId !== undefined ||
              (observation.sourceType !== "csv" && observation.sourceType !== "pdf") ||
              observation.currencyCode !== obligation.currencyCode || observation.amountMinor >= 0 ||
              -observation.amountMinor !== obligation.amountMinor ||
              !isIsoCalendarDate(observation.transactionDateIso) ||
              observation.transactionDateIso < earliestDate || observation.transactionDateIso > latestDate) {
            continue;
          }
          const sourceReference = observation.sourceReference?.trim();
          if (!sourceReference) continue;
          const reference = {
            keyId: database.mortgageIdentityFingerprinter.keyId,
            digest: database.mortgageIdentityFingerprinter.fingerprint(sourceReference),
          };
          if (reference.keyId !== obligation.loanReferenceFingerprint.keyId ||
              reference.digest !== obligation.loanReferenceFingerprint.digest) continue;

          pendingCandidatesById.set(observation.id, observation);
          const matchingObligations = obligationIdsByPendingId.get(observation.id) ?? new Set<string>();
          matchingObligations.add(obligation.obligationId);
          obligationIdsByPendingId.set(observation.id, matchingObligations);
          const matchingObservations = pendingIdsByObligationId.get(obligation.obligationId) ?? new Set<string>();
          matchingObservations.add(observation.id);
          pendingIdsByObligationId.set(obligation.obligationId, matchingObservations);
        }
      }
      const pendingByObligationId = new Map<string, {
        observation: PendingTransactionObservation;
        revision: string;
      }>();
      for (const [obligationId, pendingIds] of pendingIdsByObligationId) {
        if (pendingIds.size !== 1) continue;
        const pendingId = pendingIds.values().next().value as string | undefined;
        const observation = pendingId === undefined ? undefined : pendingCandidatesById.get(pendingId);
        if (pendingId === undefined || observation === undefined ||
            obligationIdsByPendingId.get(pendingId)?.size !== 1) continue;
        const sourceReference = observation.sourceReference?.trim();
        if (!sourceReference) continue;
        pendingByObligationId.set(obligationId, {
          observation,
          revision: revision({
            id: observation.id,
            householdId: observation.householdId,
            accountId: observation.accountId,
            transactionDateIso: observation.transactionDateIso,
            amountMinor: observation.amountMinor,
            currencyCode: observation.currencyCode ?? null,
            sourceType: observation.sourceType,
            sourceReferenceFingerprint: database.mortgageIdentityFingerprinter.fingerprint(sourceReference),
            status: observation.status,
            sourceStatus: observation.sourceStatus,
          }),
        });
      }

      const selectedObligations = cashObligations.filter((obligation) => obligation.loanId === loanId);
      function isInCurrencyReviewWindow(transaction: Transaction, days: 3 | 14): boolean {
        return selectedObligations.some((obligation) => {
          const date = transaction.bookedAtIso.slice(0, 10);
          const start = obligation.dueDate.kind === "lender"
            ? dateOffset(obligation.dueDate.dateIso, -days) : dateOffset(obligation.periodStartIso, -days);
          const end = obligation.dueDate.kind === "lender"
            ? dateOffset(obligation.dueDate.dateIso, days) : dateOffset(obligation.periodEndExclusiveIso, days - 1);
          return date >= start && date <= end;
        });
      }
      const currencyReviewTransactions = transactions.filter((transaction) =>
        (transaction.currencyCode === undefined || transaction.currencyConfirmation !== undefined) &&
        transaction.amountMinor < 0 && isInCurrencyReviewWindow(transaction, searchWindowDays)
      );
      const unknownTransactions = currencyReviewTransactions.filter((transaction) => transaction.currencyCode === undefined);
      const toMatchingTransactions = (
        entries: readonly Transaction[]
      ): MortgageAutomaticMatchTransaction[] => entries
        .filter((transaction) => transaction.currencyCode !== undefined)
        .map((transaction) => ({
          transactionId: transaction.id,
          householdId: transaction.householdId,
          accountId: transaction.accountId,
          currencyCode: transaction.currencyCode!,
          amountMinor: transaction.amountMinor,
          bookedDateIso: transaction.bookedAtIso.slice(0, 10),
          loanReferenceFingerprint: transaction.sourceReference?.trim()
            ? {
                keyId: database.mortgageIdentityFingerprinter.keyId,
                digest: database.mortgageIdentityFingerprinter.fingerprint(transaction.sourceReference),
              }
            : null,
          revision: revision(transaction),
        }));
      const matchingTransactions = toMatchingTransactions(transactions);
      const groupMatchingTransactions = matchingTransactions.concat(toMatchingTransactions(
        householdTransactions.filter((transaction) => transaction.accountId !== accountId)
      ));
      const automaticCurrencyUnknown = reasons.has("currency-unknown") ||
        unknownTransactions.some((transaction) => isInCurrencyReviewWindow(transaction, 3));
      if (unknownTransactions.length > 0) {
        reasons.add("currency-unknown");
      }
      const transactionById = new Map(matchingTransactions.map((transaction) => [transaction.transactionId, transaction]));
      const bookedById = new Map(transactions.map((transaction) => [transaction.id, transaction]));
      const groupTransactionById = new Map(groupMatchingTransactions.map((transaction) =>
        [transaction.transactionId, transaction]
      ));
      const groupBookedById = new Map(householdTransactions.map((transaction) => [transaction.id, transaction]));
      const obligationById = new Map(cashObligations.map((obligation) => [obligation.obligationId, obligation]));
      const decisions = database.listMortgagePaymentDecisions(householdId);
      const scheduledState = assessMortgagePaymentDecisions(decisions);
      const state = {
        ...scheduledState,
        unavailableTransactionIds: [
          ...scheduledState.unavailableTransactionIds,
          ...getActiveMortgageHistoricalPaymentDecisions(database.listMortgageHistoricalPaymentDecisions(householdId))
            .map((decision) => decision.transactionId),
        ],
      };
      function toPreview(match: MortgageAutomaticMatch): MortgageAutomaticMatchPreview[] {
        const source = sourceByObligation.get(match.obligationId);
        const transaction = transactionById.get(match.transactionId);
        if (source?.loanId !== loanId || transaction === undefined ||
            automaticCurrencyUnknown || reasons.has("competing-source-unknown") ||
            reasons.has("unsupported-period") || reasons.has("source-invalidated")) return [];
        const obligation = obligationById.get(match.obligationId);
        const booked = bookedById.get(match.transactionId);
        if (obligation === undefined || obligation.dueDate.kind !== "lender" || booked === undefined) {
          throw new Error("Mortgage payment proposal evidence was not found.");
        }
        return [{
          ...match,
          sourceVersionId: source.sourceVersionId,
          periodStartIso: source.periodStartIso,
          periodEndExclusiveIso: source.periodEndExclusiveIso,
          bookedDateIso: transaction.bookedDateIso,
          dueDateIso: obligation.dueDate.dateIso,
          scheduledAmountMinor: obligation.amountMinor,
          bookedAmountMinor: transaction.amountMinor,
          currencyCode: transaction.currencyCode,
          merchantRaw: booked.merchantRaw,
        }];
      }
      const matches = findAutomaticMortgagePaymentMatches(obligations, matchingTransactions, state).flatMap(toPreview);
      const automaticPairs = new Set(matches.map((match) =>
        JSON.stringify([match.obligationId, match.transactionId])
      ));
      const rejectedPairs = new Set(state.rejectedPairs.map((pair) =>
        JSON.stringify([pair.obligationId, pair.transactionId])
      ));
      const rejectedEvidence = new Map(state.rejectedPairs.map((pair) =>
        [JSON.stringify([pair.obligationId, pair.transactionId]), pair] as const
      ));
      const unavailableObligations = new Set(state.unavailableObligationIds);
      const unavailableTransactions = new Set(state.unavailableTransactionIds);
      const active = getActiveMortgagePaymentDecisions(decisions)
        .filter((decision) => decision.loanId === loanId && decision.accountId === accountId);
      const reversalTransactionIds = new Set(decisions.flatMap((entry) =>
        entry.action === "reverse" && entry.reversalTransactionId !== undefined
          ? [entry.reversalTransactionId]
          : []
      ));
      const activeByObligation = new Map(active.map((decision) => [decision.obligationId, decision]));
      const transactionsByDate = new Map<string, MortgageAutomaticMatchTransaction[]>();
      for (const transaction of matchingTransactions) {
        if (transaction.amountMinor >= 0) continue;
        const key = JSON.stringify([transaction.currencyCode, transaction.bookedDateIso]);
        const bucket = transactionsByDate.get(key) ?? [];
        bucket.push(transaction);
        transactionsByDate.set(key, bucket);
      }
      const manualCandidates: MortgageManualMatchPreview[] = [];
      const obligationsWithBookedCandidates = new Set(matches.map((match) => match.obligationId));
      const activeCandidateObligations = new Set(matches.map((match) => match.obligationId));
      const activeCandidateTransactions = new Set(matches.map((match) => match.transactionId));
      const manualReviewByPair = new Map<string, MortgageManualMatchPreview>();
      let manualCandidateHasNext = false;
      for (const obligation of obligations) {
        const activeDecision = activeByObligation.get(obligation.obligationId);
        if (obligation.loanId !== loanId ||
            (unavailableObligations.has(obligation.obligationId) && activeDecision === undefined)) continue;
        const source = sourceByObligation.get(obligation.obligationId);
        if (source === undefined) throw new Error("Mortgage payment candidate evidence was not found.");
        const start = obligation.dueDate.kind === "lender"
          ? dateOffset(obligation.dueDate.dateIso, -searchWindowDays) : dateOffset(obligation.periodStartIso, -searchWindowDays);
        const end = obligation.dueDate.kind === "lender"
          ? dateOffset(obligation.dueDate.dateIso, searchWindowDays) : dateOffset(obligation.periodEndExclusiveIso, searchWindowDays - 1);
        const defaultStart = obligation.dueDate.kind === "lender"
          ? dateOffset(obligation.dueDate.dateIso, -3) : dateOffset(obligation.periodStartIso, -3);
        const defaultEnd = obligation.dueDate.kind === "lender"
          ? dateOffset(obligation.dueDate.dateIso, 3) : dateOffset(obligation.periodEndExclusiveIso, 2);
        let candidateCount = 0;
        for (let date = start; date <= end; date = dateOffset(date, 1)) {
          const key = JSON.stringify([obligation.currencyCode, date]);
          for (const transaction of transactionsByDate.get(key) ?? []) {
            const pair = JSON.stringify([obligation.obligationId, transaction.transactionId]);
            if (automaticPairs.has(pair)) continue;
            if (activeDecision !== undefined && activeDecision.transactionId !== transaction.transactionId) continue;
            if (activeDecision === undefined && unavailableTransactions.has(transaction.transactionId)) continue;
            const reference = obligation.loanReferenceFingerprint;
            const paymentReference = transaction.loanReferenceFingerprint;
            const referenceComparison = reference === null || paymentReference === null ||
                reference.keyId !== paymentReference.keyId
              ? "unknown" as const
              : reference.digest === paymentReference.digest ? "same" as const : "different" as const;
            const rejection = rejectedEvidence.get(pair);
            const unchangedRejection = rejection !== undefined &&
              rejection.obligationRevision === obligation.revision &&
              rejection.transactionRevision === transaction.revision;
            if (date >= defaultStart && date <= defaultEnd && activeDecision === undefined && !unchangedRejection &&
                (-transaction.amountMinor === obligation.amountMinor ||
                  referenceComparison === "same")) {
              obligationsWithBookedCandidates.add(obligation.obligationId);
            }
            if (date >= defaultStart && date <= defaultEnd && activeDecision === undefined && !unchangedRejection &&
                -transaction.amountMinor === obligation.amountMinor) {
              activeCandidateObligations.add(obligation.obligationId);
              activeCandidateTransactions.add(transaction.transactionId);
            }
            if (activeDecision === undefined && unchangedRejection !== showRejected) continue;
            candidateCount += 1;
            if (candidateCount > 50) {
              reasons.add("too-many-candidates");
            }
            if (activeDecision === undefined && candidateCount > (manualPage + 1) * 50) {
              manualCandidateHasNext = true;
              continue;
            }
            if (activeDecision === undefined && candidateCount <= manualPage * 50) {
              continue;
            }
            const booked = bookedById.get(transaction.transactionId);
            if (booked === undefined) throw new Error("Mortgage payment candidate transaction was not found.");
            const candidate: MortgageManualMatchPreview = {
              obligationId: obligation.obligationId,
              obligationRevision: obligation.revision,
              transactionId: transaction.transactionId,
              transactionRevision: transaction.revision,
              sourceVersionId: source.sourceVersionId,
              periodStartIso: source.periodStartIso,
              periodEndExclusiveIso: source.periodEndExclusiveIso,
              bookedDateIso: transaction.bookedDateIso,
              dueDateIso: obligation.dueDate.kind === "lender" ? obligation.dueDate.dateIso : null,
              previouslyRejected: rejectedPairs.has(pair),
              scheduledAmountMinor: obligation.amountMinor,
              bookedAmountMinor: transaction.amountMinor,
              currencyCode: transaction.currencyCode,
              merchantRaw: booked.merchantRaw,
              statementReference: booked.sourceReference?.trim() || null,
              referenceComparison,
            };
            if (activeDecision === undefined) manualCandidates.push(candidate);
            else manualReviewByPair.set(pair, candidate);
          }
        }
      }
      const matchedIds = new Set(matches.map((match) => match.obligationId));
      const activeObligations = new Set(active.map((decision) => decision.obligationId));
      const activeTransactions = new Set(active.map((decision) => decision.transactionId));
      const reviewCandidates = active.length === 0 ? [] :
        findAutomaticMortgagePaymentMatches(obligations, matchingTransactions, {
          ...state,
          unavailableObligationIds: state.unavailableObligationIds.filter((id) => !activeObligations.has(id)),
          unavailableTransactionIds: state.unavailableTransactionIds.filter((id) => !activeTransactions.has(id)),
        }).flatMap(toPreview);
      const reviewByPair = new Map(reviewCandidates.map((candidate) =>
        [JSON.stringify([candidate.obligationId, candidate.transactionId]), candidate]
      ));
      const associations = active
        .map((decision) => {
          const obligation = obligationById.get(decision.obligationId);
          const transaction = transactionById.get(decision.transactionId);
          const booked = bookedById.get(decision.transactionId);
          const source = sourceByObligation.get(decision.obligationId);
          const pair = JSON.stringify([decision.obligationId, decision.transactionId]);
          const unchanged = decision.action !== "reverse" && decision.action !== "review" && source?.sourceValidity === "active" &&
            transaction?.revision === decision.transactionRevision &&
            source.sourceVersionId === decision.sourceVersionId &&
            (obligation?.revision === decision.obligationRevision ||
              source.matchesPriorRevision(decision.obligationRevision)) &&
            (decision.decisionOrigin !== "automatic" ||
              (paymentScope !== null && paymentScope.accountId === accountId &&
                !paymentScope.requiresReconfirmation && reviewByPair.has(pair)));
          if (unchanged) matchedIds.add(decision.obligationId);
          const reviewProposal = unchanged || decision.action === "reverse" ? null : reviewByPair.get(pair) ?? null;
          const reversalTransaction = decision.action === "reverse" && decision.reversalTransactionId !== undefined
            ? bookedById.get(decision.reversalTransactionId)
            : undefined;
          let reversal: MortgageReconciliationPreview["associations"][number]["reversal"] = null;
          if (decision.action === "reverse") {
            if (decision.reversalOfDecisionId === undefined || decision.reversalTransactionId === undefined ||
                decision.reversalTransactionRevision === undefined) {
              throw new Error("Mortgage payment reversal decision is incomplete.");
            }
            reversal = {
              reversalOfDecisionId: decision.reversalOfDecisionId,
              transactionId: decision.reversalTransactionId,
              transactionRevision: decision.reversalTransactionRevision,
              bookedTransaction: reversalTransaction === undefined ? null : {
                bookedAtIso: reversalTransaction.bookedAtIso,
                amountMinor: reversalTransaction.amountMinor,
                currencyCode: reversalTransaction.currencyCode ?? null,
                merchantRaw: reversalTransaction.merchantRaw,
              },
            };
          }
          const reversalCandidates = unchanged && transaction !== undefined &&
              transaction.amountMinor < 0 && transaction.currencyCode !== undefined
            ? [...bookedById.values()]
              .filter((entry) => entry.amountMinor === -transaction.amountMinor &&
                entry.accountId === accountId && entry.currencyCode === transaction.currencyCode &&
                entry.bookedAtIso.slice(0, 10) >= transaction.bookedDateIso &&
                !reversalTransactionIds.has(entry.id))
              .map((entry) => ({
                transactionId: entry.id,
                transactionRevision: revision(entry),
                bookedAtIso: entry.bookedAtIso,
                amountMinor: entry.amountMinor,
                currencyCode: transaction.currencyCode,
                merchantRaw: entry.merchantRaw,
              }))
            : [];
          return {
            decisionId: decision.id,
            decisionOrigin: decision.decisionOrigin ?? "user",
            transactionId: decision.transactionId,
            periodStartIso: decision.periodStartIso,
            periodEndExclusiveIso: decision.periodEndExclusiveIso,
            status: unchanged ? "linked" as const : "needs-review" as const,
            reversal,
            reversalCandidates,
            reviewProposal,
            manualReviewProposal: unchanged || decision.action === "reverse" || reviewProposal !== null
              ? null
              : manualReviewByPair.get(pair) ?? null,
            bookedTransaction: booked === undefined ? null : {
              bookedAtIso: booked.bookedAtIso,
              amountMinor: booked.amountMinor,
              currencyCode: booked.currencyCode ?? null,
              merchantRaw: booked.merchantRaw,
            },
          };
        });
      const activeGroupReviews = findMortgagePaymentGroupReviews(obligations, groupMatchingTransactions, state);
      const activeGroupObligations = new Set(activeGroupReviews.flatMap((review) => review.obligationIds));
      const activeGroupTransactions = new Set(activeGroupReviews.flatMap((review) => review.transactionIds));
      const hasCompetingActiveCandidate = (obligationIds: readonly string[], transactionIds: readonly string[]): boolean =>
        obligations.some((obligation) => {
          if (obligationIds.includes(obligation.obligationId) ||
              unavailableObligations.has(obligation.obligationId)) return false;
          const start = obligation.dueDate.kind === "lender"
            ? dateOffset(obligation.dueDate.dateIso, -3) : dateOffset(obligation.periodStartIso, -3);
          const end = obligation.dueDate.kind === "lender"
            ? dateOffset(obligation.dueDate.dateIso, 3) : dateOffset(obligation.periodEndExclusiveIso, 2);
          return transactionIds.some((id) => {
            const transaction = groupTransactionById.get(id);
            if (transaction === undefined || transaction.householdId !== obligation.householdId ||
                (obligation.debitAccountId !== null && obligation.debitAccountId !== transaction.accountId) ||
                transaction.currencyCode !== obligation.currencyCode || -transaction.amountMinor !== obligation.amountMinor ||
                transaction.bookedDateIso < start || transaction.bookedDateIso > end ||
                rejectedPairs.has(JSON.stringify([obligation.obligationId, id]))) return false;
            const reference = obligation.loanReferenceFingerprint;
            const paymentReference = transaction.loanReferenceFingerprint;
            return reference === null || paymentReference === null ||
              (reference.keyId === paymentReference.keyId && reference.digest === paymentReference.digest);
          });
        });
      const historicalGroupReviews = cashObligations.length === obligations.length ? [] :
        findMortgagePaymentGroupReviews(cashObligations, groupMatchingTransactions, state)
          .filter((review) =>
            review.obligationIds.some((id) => sourceByObligation.get(id)?.sourceValidity !== "active") &&
            review.obligationIds.every((id) => !activeGroupObligations.has(id) && !activeCandidateObligations.has(id)) &&
            review.transactionIds.every((id) => !activeGroupTransactions.has(id) && !activeCandidateTransactions.has(id)) &&
            !hasCompetingActiveCandidate(review.obligationIds, review.transactionIds)
          );
      const cashObligationById = new Map(cashObligations.map((obligation) =>
        [obligation.obligationId, obligation] as const
      ));
      const loanById = new Map(loans.map((candidate) => [candidate.id, candidate] as const));
      const currentGroupReviews = [...activeGroupReviews, ...historicalGroupReviews]
        .filter((review) => review.obligationIds.some((obligationId) =>
          sourceByObligation.get(obligationId)?.loanId === loanId
        ));
      const currentGroupReviewRecords: MortgagePaymentGroupReviewRecord[] = currentGroupReviews.map((review) => {
        const obligationsForReview = review.obligationIds.map((obligationId) =>
          cashObligationById.get(obligationId)
        );
        const firstObligation = obligationsForReview[0];
        if (firstObligation === undefined ||
            obligationsForReview.some((obligation) =>
              obligation === undefined || obligation.currencyCode !== firstObligation.currencyCode
            )) {
          throw new Error("Mortgage payment group review obligations are inconsistent.");
        }
        const record: MortgagePaymentGroupReviewRecord = {
          ...review,
          householdId,
          accountId,
          currencyCode: firstObligation.currencyCode,
          obligationLoanIds: obligationsForReview.map((obligation) => {
            if (obligation === undefined) throw new Error("Mortgage payment group review obligation was not found.");
            return obligation.loanId;
          }),
        };
        database.upsertMortgagePaymentGroupReview(record);
        return record;
      });
      const currentGroupReviewIds = new Set(currentGroupReviewRecords.map((review) => review.reviewId));
      const unavailableGroupReviewRecords = database.listMortgagePaymentGroupReviews(householdId)
        .filter((review) => {
          if (review.accountId !== accountId || !review.obligationLoanIds.includes(loanId) ||
              currentGroupReviewIds.has(review.reviewId) ||
              !review.obligationIds.some((id) => !cashObligationById.has(id) ||
                cashObligationById.get(id)?.currencyCode !== review.currencyCode) &&
              !review.transactionIds.some((id) => {
                const transaction = groupBookedById.get(id);
                return transaction === undefined || transaction.currencyCode !== review.currencyCode;
              })) return false;
          return !hasCompetingActiveCandidate(review.obligationIds, review.transactionIds);
        });
      const groupReviewRecords = [
        ...currentGroupReviewRecords,
        ...unavailableGroupReviewRecords,
      ].filter((review) => review.obligationLoanIds.includes(loanId));
      const groupReviews = groupReviewRecords.map((review) => ({
        reviewId: review.reviewId,
        status: review.status,
        obligationIds: review.obligationIds,
        transactionIds: review.transactionIds,
        obligations: review.obligationIds.map((obligationId, index) => {
          const obligation = cashObligationById.get(obligationId);
          const source = sourceByObligation.get(obligationId);
          const obligationLoanId = review.obligationLoanIds[index];
          if (obligationLoanId === undefined) {
            throw new Error("Mortgage payment group review loan identity is incomplete.");
          }
          const obligationLoan = obligationLoanId === undefined ? undefined : loanById.get(obligationLoanId);
          if (obligation === undefined || source === undefined || obligationLoan === undefined ||
              obligation.loanId !== obligationLoanId || obligation.currencyCode !== review.currencyCode) {
            return {
              status: "unavailable" as const,
              obligationId,
              loanId: obligationLoanId,
            };
          }
          return {
            status: "available" as const,
            obligationId,
            loanId: obligation.loanId,
            loanLabel: obligationLoan.label,
            periodStartIso: obligation.periodStartIso,
            amountMinor: obligation.amountMinor,
            currencyCode: obligation.currencyCode,
            plannedComponents: source.plannedComponents,
          };
        }),
        transactions: review.transactionIds.map((transactionId) => {
          const transaction = groupBookedById.get(transactionId);
          if (transaction === undefined || transaction.currencyCode !== review.currencyCode) {
            return { status: "unavailable" as const, transactionId };
          }
          const accountName = accountNameById.get(transaction.accountId);
          if (accountName === undefined) return { status: "unavailable" as const, transactionId };
          return {
            status: "available" as const,
            transactionId,
            bookedAtIso: transaction.bookedAtIso,
            amountMinor: transaction.amountMinor,
            currencyCode: transaction.currencyCode ?? null,
            merchantRaw: transaction.merchantRaw,
            accountName,
          };
        }),
      }));
      const groupReviewByObligation = new Map(groupReviews.flatMap((review) =>
        review.obligationIds.map((obligationId) => [obligationId, review] as const)
      ));
      const visibleManualCandidates = manualCandidates.filter((candidate) =>
        !groupReviews.some((review) => review.obligationIds.includes(candidate.obligationId) &&
          review.transactionIds.includes(candidate.transactionId))
      );
      if (selectedObligations.some((obligation) =>
        sourceByObligation.get(obligation.obligationId)?.sourceValidity !== "superseded" &&
        !sourceByObligation.get(obligation.obligationId)?.sourceUndone &&
        !matchedIds.has(obligation.obligationId)
      )) {
        reasons.add("unresolved-match");
      }
      if (selectedObligations.length === 0 && reasons.size === 0) reasons.add("unsupported-period");
      const associationByObligation = new Map(associations.map((association) =>
        [association.decisionId, association]
      ));
      const cashEvents = selectedObligations.map((obligation): MortgageCashEvent => {
        const source = sourceByObligation.get(obligation.obligationId);
        if (source === undefined) throw new Error("Mortgage cash event source evidence was not found.");
        const decision = activeByObligation.get(obligation.obligationId);
        const association = decision === undefined ? undefined : associationByObligation.get(decision.id);
        const groupReview = groupReviewByObligation.get(obligation.obligationId);
        const pending = pendingByObligationId.get(obligation.obligationId);
        const obligationDecisions = decisions.filter((entry) =>
          entry.obligationId === obligation.obligationId && entry.loanId === loanId &&
          entry.action !== "reject"
        );
        const reversals = obligationDecisions
          .filter((entry) => entry.action === "reverse")
          .map((entry) => {
            if (entry.reversalOfDecisionId === undefined || entry.reversalTransactionId === undefined ||
                entry.reversalTransactionRevision === undefined) {
              throw new Error("Mortgage payment reversal decision is incomplete.");
            }
            const transaction = bookedById.get(entry.reversalTransactionId);
            return {
              decisionId: entry.id,
              reversalOfDecisionId: entry.reversalOfDecisionId,
              transactionId: entry.reversalTransactionId,
              transactionRevision: entry.reversalTransactionRevision,
              isCurrentAssociation: decision?.id === entry.id,
              bookedTransaction: transaction === undefined ? null : {
                bookedAtIso: transaction.bookedAtIso,
                amountMinor: transaction.amountMinor,
                currencyCode: transaction.currencyCode ?? null,
                merchantRaw: transaction.merchantRaw,
              },
            };
          });
        const transactionIds = [...new Set(obligationDecisions.flatMap((entry) => [
          entry.transactionId,
          ...(entry.reversalTransactionId === undefined ? [] : [entry.reversalTransactionId]),
        ]))];
        const decisionIds = obligationDecisions.map((entry) => entry.id);
        const settlementStatus = association === undefined
          ? reversals.length > 0
            ? "needs-review" as const
            : groupReview?.status ??
              (pending === undefined || obligationsWithBookedCandidates.has(obligation.obligationId)
                ? "unmatched" as const
                : "pending" as const)
          : association.status === "linked" ? "booked" as const : "needs-review" as const;
        const bookedTransaction = association?.bookedTransaction ?? null;
        const bookedAmountMinor = association?.status === "linked" &&
            bookedTransaction?.currencyCode === obligation.currencyCode
          ? bookedTransaction.amountMinor
          : null;
        const comparableBookedAmountMinor = bookedAmountMinor === null
          ? null
          : Math.abs(bookedAmountMinor);
        const coverage = eventCoverageByObligation.get(obligation.obligationId);
        if (coverage === undefined) throw new Error("Mortgage cash event coverage was not found.");
        const bookedTransactions = transactionIds.flatMap((transactionId) => {
          const transaction = bookedById.get(transactionId);
          return transaction === undefined ? [] : [{
            transactionId,
            bookedAtIso: transaction.bookedAtIso,
            amountMinor: transaction.amountMinor,
            currencyCode: transaction.currencyCode ?? null,
            isCurrentAssociation: association?.status === "linked" && decision?.transactionId === transactionId,
          }];
        });
        return {
          householdId: obligation.householdId,
          loanId: obligation.loanId,
          loanLabel: loan.label,
          loanPartId: obligation.loanPartId,
          periodStartIso: obligation.periodStartIso,
          periodEndExclusiveIso: obligation.periodEndExclusiveIso,
          obligationId: obligation.obligationId,
          sourceVersionId: source.sourceVersionId,
          sourceValidityRevision: obligation.revision,
          settlementRevision: revision({
            decision: decision ?? null,
            association: association ?? null,
            pendingObservationRevision: pending?.revision ?? null,
            settlementStatus,
          }),
          precision: "month",
          currencyCode: obligation.currencyCode,
          amountMinor: obligation.amountMinor,
          plannedComponents: source.plannedComponents,
          cashScope: {
            householdId: obligation.householdId,
            accountIds: paymentScope?.accountId === accountId ? [accountId] : [],
            status: paymentScope?.accountId === accountId && !paymentScope.requiresReconfirmation &&
              source.sourceValidity === "active" ? paymentScope.scope : "unknown",
          },
          coverage,
          collectionDate: obligation.dueDate.kind === "lender"
            ? {
                kind: "lender",
                dateIso: obligation.dueDate.dateIso,
                sourceVersionId: source.sourceVersionId,
              }
            : { kind: "unknown" },
          sourceValidity: source.sourceValidity,
          settlement: {
            status: settlementStatus,
            ...(groupReview === undefined ? {} : { reviewId: groupReview.reviewId }),
            transactionIds,
            decisionIds,
            reversals,
            bookedAmountMinor,
            remainingAmountMinor: comparableBookedAmountMinor === null ||
                comparableBookedAmountMinor !== obligation.amountMinor
              ? null
              : Math.max(0, obligation.amountMinor - comparableBookedAmountMinor),
            differenceMinor: comparableBookedAmountMinor === null
              ? null
              : comparableBookedAmountMinor - obligation.amountMinor,
            bookedTransactions,
          },
        };
      });
      const sourceNames = new Map((currencyReviewTransactions.length === 0 ? [] : database.listImportJobHistory(householdId))
        .map((job) => [job.id, job.sourceName]));
      const currencyCandidate = (transaction: Transaction): MortgageCurrencyUnknownCandidate => ({
        transactionId: transaction.id,
        transactionRevision: revision(transaction),
        bookedDateIso: transaction.bookedAtIso.slice(0, 10),
        amountMinor: transaction.amountMinor,
        merchantRaw: transaction.merchantRaw,
        accountName: account.name,
        accountCurrencyCode: account.currencyCode,
        sourceName: transaction.importJobId === undefined ? null : sourceNames.get(transaction.importJobId) ?? null,
        statementReference: transaction.sourceReference ?? null,
      });
      const currencyUnknownCandidates = unknownTransactions.map(currencyCandidate);
      const confirmedCurrencyCandidates = currencyReviewTransactions.flatMap((transaction) =>
        transaction.currencyConfirmation === undefined || transaction.currencyCode === undefined
          ? [] : [{ ...currencyCandidate(transaction), currencyCode: transaction.currencyCode }]
      );
      return {
        status: reasons.size === 0 ? "review-required" : "incomplete",
        reasons: [...reasons].sort(),
        cashEvents,
        groupReviews,
        matches,
        manualCandidates: visibleManualCandidates,
        currencyUnknownCandidates,
        confirmedCurrencyCandidates,
        manualCandidateHasPrevious: manualPage > 0,
        manualCandidateHasNext,
        associations,
      };
    },
  };
  return service;
}
