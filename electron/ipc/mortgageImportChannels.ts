import type {
  MortgageEvidenceContinuityDecision,
  MortgageEvidencePeriodReconciliationRequest,
  MortgageImportTarget,
  MortgageImportPreviewTarget,
  MortgageManualTermCorrectionInput,
} from "../../src/shared/mortgageBankEvidence.js";
import { isIsoCalendarDate } from "../../src/domain/date/calendarDate.js";
import { isCurrencyCode } from "../../src/domain/types.js";
import { assertCurrencyAvailable } from "../../src/shared/currencyReleaseGate.js";
import { validateMortgageScheduleHeaderMapping } from "../../src/domain/import/rogalandMortgageHtml.js";
import { isMortgageManualTermField, validateMortgageManualTermValue } from "../../src/domain/mortgageManualTerms.js";
import {
  associateMortgagePayments,
  preserveMortgagePaymentReviewsBeforeChange,
  updateMortgagePaymentReviewsAfterSave,
  type LedgerChannelContext,
} from "./context.js";
import { parseNonEmptyString } from "./validation.js";
import type { MortgageScheduleHeaderMapping } from "../../src/shared/mortgageBankEvidence.js";
import type {
  MortgageAutomaticMatchPreview,
  MortgageHistoricalPaymentCandidate,
  MortgageManualMatchPreview,
  MortgagePaymentReversalCandidate,
} from "../../src/shared/mortgageCashEvents.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseManualTermCorrection(value: unknown): MortgageManualTermCorrectionInput {
  if (!isRecord(value)) throw new Error("Mortgage correction must be an object.");
  const field = value["field"];
  if (!isMortgageManualTermField(field)) throw new Error("Mortgage term field is invalid.");
  const common = {
    loanId: parseNonEmptyString(value["loanId"], "loanId"),
    expectedRevision: parseNonEmptyString(value["expectedRevision"], "expectedRevision"),
    field,
  };
  if (value["decision"] === "manual") {
    if (typeof value["value"] !== "number") throw new Error("Mortgage term value is invalid.");
    validateMortgageManualTermValue(field, value["value"]);
    return { ...common, decision: "manual", value: value["value"] };
  }
  if (value["decision"] === "use-bank" || value["decision"] === "keep-manual") {
    return {
      ...common,
      decision: value["decision"],
      sourceVersionId: parseNonEmptyString(value["sourceVersionId"], "sourceVersionId"),
    };
  }
  throw new Error("Mortgage correction decision is invalid.");
}

function parseTarget(value: unknown): MortgageImportTarget {
  if (!isRecord(value)) throw new Error("Mortgage import target must be an object.");
  if (value["kind"] === "existing") {
    return {
      kind: "existing",
      loanId: parseNonEmptyString(value["loanId"], "loanId"),
    };
  }
  if (value["kind"] === "new-source-only") {
    const currencyCode = parseNonEmptyString(value["currencyCode"], "currencyCode");
    if (!isCurrencyCode(currencyCode)) {
      throw new Error("currencyCode must be a three-letter currency code.");
    }
    assertCurrencyAvailable(currencyCode);
    const propertyId = value["propertyId"];
    if (propertyId !== undefined && (typeof propertyId !== "string" || propertyId.trim() === "")) {
      throw new Error("propertyId must be a non-empty string when provided.");
    }
    return {
      kind: "new-source-only",
      label: parseNonEmptyString(value["label"], "label"),
      currencyCode,
      ...(propertyId === undefined ? {} : { propertyId }),
    };
  }
  throw new Error("Mortgage import target kind is unsupported.");
}

function parsePreviewInput(value: unknown): {
  requestId: string;
  target: MortgageImportPreviewTarget;
} {
  if (!isRecord(value)) throw new Error("Mortgage preview request must be an object.");
  if (Object.hasOwn(value, "filePaths")) {
    throw new Error("Mortgage file paths must be chosen by the desktop dialog.");
  }
  if (Object.hasOwn(value, "attachmentConfirmed")) {
    throw new Error("Attachment confirmation must use its dedicated action.");
  }
  return {
    requestId: parseNonEmptyString(value["requestId"], "requestId"),
    target: isRecord(value["target"]) && value["target"]["kind"] === "unassigned"
      ? { kind: "unassigned" }
      : parseTarget(value["target"]),
  };
}

function parseAcceptInput(value: unknown): {
  previewId: string;
  acceptPartial: boolean;
  acknowledgeTermDifferences: boolean;
  continuityDecision?: MortgageEvidenceContinuityDecision;
} {
  if (!isRecord(value)) throw new Error("Mortgage acceptance request must be an object.");
  const acceptPartial = value["acceptPartial"] ?? false;
  if (typeof acceptPartial !== "boolean") throw new Error("acceptPartial must be a boolean.");
  const acknowledgeTermDifferences = value["acknowledgeTermDifferences"] ?? false;
  if (typeof acknowledgeTermDifferences !== "boolean") {
    throw new Error("acknowledgeTermDifferences must be a boolean.");
  }
  const continuityDecision = parseContinuityDecision(value["continuityDecision"]);
  return {
    previewId: parseNonEmptyString(value["previewId"], "previewId"),
    acceptPartial,
    acknowledgeTermDifferences,
    ...(continuityDecision === undefined ? {} : { continuityDecision }),
  };
}

function parseContinuityDecision(value: unknown): MortgageEvidenceContinuityDecision | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) throw new Error("continuityDecision must be an object.");
  if (value["kind"] === "new-baseline" || value["kind"] === "same-loan") {
    return { kind: value["kind"] };
  }
  if (value["kind"] === "replacement") {
    const effectiveDateIso = parseNonEmptyString(value["effectiveDateIso"], "effectiveDateIso");
    if (!isIsoCalendarDate(effectiveDateIso)) {
      throw new Error("effectiveDateIso must be a calendar date.");
    }
    return {
      kind: "replacement",
      replacedLoanId: parseNonEmptyString(value["replacedLoanId"], "replacedLoanId"),
      effectiveDateIso,
    };
  }
  if (value["kind"] === "additional-borrowing") {
    return {
      kind: "additional-borrowing",
      relatedLoanId: parseNonEmptyString(value["relatedLoanId"], "relatedLoanId"),
    };
  }
  throw new Error("continuityDecision kind is unsupported.");
}

function parseLoanIdInput(value: unknown): { loanId: string } {
  if (!isRecord(value)) throw new Error("Mortgage undo preview request must be an object.");
  return { loanId: parseNonEmptyString(value["loanId"], "loanId") };
}

function parsePeriodReconciliationInput(value: unknown): MortgageEvidencePeriodReconciliationRequest {
  if (!isRecord(value)) throw new Error("Mortgage period reconciliation request must be an object.");
  const schedulePeriodKey = parseNonEmptyString(value["schedulePeriodKey"], "schedulePeriodKey");
  if (!/^(?:\d{4}|\d{4}-(?:0[1-9]|1[0-2]))$/.test(schedulePeriodKey)) {
    throw new Error("schedulePeriodKey must identify a calendar month or year.");
  }
  return {
    loanId: parseNonEmptyString(value["loanId"], "loanId"),
    sourceVersionId: parseNonEmptyString(value["sourceVersionId"], "sourceVersionId"),
    schedulePeriodKey,
    changeRevision: parseNonEmptyString(value["changeRevision"], "changeRevision"),
  };
}

function parseManualPaymentProposal(value: unknown): MortgageManualMatchPreview {
  if (!isRecord(value)) throw new Error("Mortgage payment proposal must be an object.");
  const periodStartIso = parseNonEmptyString(value["periodStartIso"], "periodStartIso");
  const periodEndExclusiveIso = parseNonEmptyString(value["periodEndExclusiveIso"], "periodEndExclusiveIso");
  const bookedDateIso = parseNonEmptyString(value["bookedDateIso"], "bookedDateIso");
  const dueDateIso = value["dueDateIso"] === null ? null : parseNonEmptyString(value["dueDateIso"], "dueDateIso");
  const currencyCode = parseNonEmptyString(value["currencyCode"], "currencyCode");
  const scheduledAmountMinor = value["scheduledAmountMinor"];
  const bookedAmountMinor = value["bookedAmountMinor"];
  const merchantRaw = value["merchantRaw"];
  const previouslyRejected = value["previouslyRejected"];
  const statementReference = value["statementReference"];
  const referenceComparison = value["referenceComparison"];
  if (![periodStartIso, periodEndExclusiveIso, bookedDateIso].every(isIsoCalendarDate) ||
      (dueDateIso !== null && !isIsoCalendarDate(dueDateIso)) ||
      periodStartIso >= periodEndExclusiveIso || !isCurrencyCode(currencyCode) ||
      typeof scheduledAmountMinor !== "number" || !Number.isSafeInteger(scheduledAmountMinor) ||
      scheduledAmountMinor <= 0 ||
      typeof bookedAmountMinor !== "number" || !Number.isSafeInteger(bookedAmountMinor) ||
      bookedAmountMinor >= 0 || typeof merchantRaw !== "string" ||
      typeof previouslyRejected !== "boolean" ||
      (statementReference !== null && typeof statementReference !== "string") ||
      (referenceComparison !== "same" && referenceComparison !== "different" && referenceComparison !== "unknown")) {
    throw new Error("Mortgage payment proposal contains invalid evidence.");
  }
  return {
    obligationId: parseNonEmptyString(value["obligationId"], "obligationId"),
    obligationRevision: parseNonEmptyString(value["obligationRevision"], "obligationRevision"),
    transactionId: parseNonEmptyString(value["transactionId"], "transactionId"),
    transactionRevision: parseNonEmptyString(value["transactionRevision"], "transactionRevision"),
    sourceVersionId: parseNonEmptyString(value["sourceVersionId"], "sourceVersionId"),
    periodStartIso, periodEndExclusiveIso, bookedDateIso, dueDateIso,
    scheduledAmountMinor, bookedAmountMinor, currencyCode, merchantRaw, previouslyRejected,
    statementReference, referenceComparison,
  };
}

function parsePaymentProposal(value: unknown): MortgageAutomaticMatchPreview {
  if (!isRecord(value)) throw new Error("Mortgage payment proposal must be an object.");
  const proposal = parseManualPaymentProposal({
    ...value, previouslyRejected: false, statementReference: null, referenceComparison: "unknown",
  });
  if (proposal.dueDateIso === null) throw new Error("An automatic payment proposal requires a bank due date.");
  return { ...proposal, dueDateIso: proposal.dueDateIso };
}

function parseHistoricalCandidate(value: unknown): MortgageHistoricalPaymentCandidate {
  if (!isRecord(value)) throw new Error("Historical payment candidate must be an object.");
  const bookedDateIso = parseNonEmptyString(value["bookedDateIso"], "bookedDateIso");
  const currencyCode = parseNonEmptyString(value["currencyCode"], "currencyCode");
  const amountMinor = value["amountMinor"];
  if (!isIsoCalendarDate(bookedDateIso) || !isCurrencyCode(currencyCode) ||
      typeof amountMinor !== "number" || !Number.isSafeInteger(amountMinor) || amountMinor >= 0 ||
      typeof value["merchantRaw"] !== "string" || typeof value["referenceMatchesLinkedPayment"] !== "boolean") {
    throw new Error("Historical mortgage payment candidate contains invalid evidence.");
  }
  return {
    transactionId: parseNonEmptyString(value["transactionId"], "transactionId"),
    transactionRevision: parseNonEmptyString(value["transactionRevision"], "transactionRevision"),
    loanRevision: parseNonEmptyString(value["loanRevision"], "loanRevision"),
    bookedDateIso, amountMinor, currencyCode, merchantRaw: value["merchantRaw"],
    referenceMatchesLinkedPayment: value["referenceMatchesLinkedPayment"],
  };
}

function parseReversalCandidate(value: unknown): MortgagePaymentReversalCandidate {
  if (!isRecord(value)) throw new Error("Mortgage reversal candidate must be an object.");
  const bookedAtIso = parseNonEmptyString(value["bookedAtIso"], "bookedAtIso");
  const currencyCode = parseNonEmptyString(value["currencyCode"], "currencyCode");
  const amountMinor = value["amountMinor"];
  const merchantRaw = value["merchantRaw"];
  if (!isIsoCalendarDate(bookedAtIso.slice(0, 10)) || !isCurrencyCode(currencyCode) ||
      typeof amountMinor !== "number" || !Number.isSafeInteger(amountMinor) || amountMinor <= 0 ||
      typeof merchantRaw !== "string") {
    throw new Error("Mortgage reversal candidate contains invalid evidence.");
  }
  return {
    transactionId: parseNonEmptyString(value["transactionId"], "transactionId"),
    transactionRevision: parseNonEmptyString(value["transactionRevision"], "transactionRevision"),
    bookedAtIso,
    amountMinor,
    currencyCode,
    merchantRaw,
  };
}

function parseHistoricalContext(value: unknown): { loanId: string; accountId: string; yearMonth: string; page: number } {
  if (!isRecord(value)) throw new Error("Historical payment request must be an object.");
  const yearMonth = parseNonEmptyString(value["yearMonth"], "yearMonth");
  if (!/^\d{4}-\d{2}$/.test(yearMonth) || !isIsoCalendarDate(`${yearMonth}-01`)) {
    throw new Error("yearMonth must be a valid calendar month.");
  }
  const page = value["page"] ?? 0;
  if (typeof page !== "number" || !Number.isSafeInteger(page) || page < 0 ||
      page > Math.floor(Number.MAX_SAFE_INTEGER / 50)) {
    throw new Error("page must be a non-negative safe page number.");
  }
  return {
    loanId: parseNonEmptyString(value["loanId"], "loanId"),
    accountId: parseNonEmptyString(value["accountId"], "accountId"),
    yearMonth,
    page,
  };
}

function parseManualCandidatePage(value: unknown): number {
  const page = value ?? 0;
  if (typeof page !== "number" || !Number.isSafeInteger(page) || page < 0 ||
      page > Math.floor(Number.MAX_SAFE_INTEGER / 50) - 1) {
    throw new Error("manualPage must be a non-negative safe page number.");
  }
  return page;
}

function parseShowRejected(value: unknown): boolean {
  if (value === undefined) return false;
  if (typeof value !== "boolean") throw new Error("showRejected must be a boolean.");
  return value;
}

function parsePaymentSearchWindow(value: unknown): 3 | 14 {
  if (value === undefined) return 3;
  if (value !== 3 && value !== 14) throw new Error("searchWindowDays must be 3 or 14.");
  return value;
}

function parseUndoPreviewIdInput(value: unknown): { previewId: string } {
  if (!isRecord(value)) throw new Error("Mortgage undo confirmation request must be an object.");
  return { previewId: parseNonEmptyString(value["previewId"], "previewId") };
}

function parseAttachmentConfirmationInput(value: unknown): {
  previewId: string;
  acknowledgeUnavailableIdentity: boolean;
} {
  if (!isRecord(value)) throw new Error("Mortgage attachment confirmation must be an object.");
  const acknowledgeUnavailableIdentity = value["acknowledgeUnavailableIdentity"] ?? false;
  if (typeof acknowledgeUnavailableIdentity !== "boolean") {
    throw new Error("acknowledgeUnavailableIdentity must be a boolean.");
  }
  return {
    previewId: parseNonEmptyString(value["previewId"], "previewId"),
    acknowledgeUnavailableIdentity,
  };
}

function parseScheduleMappingInput(value: unknown): {
  previewId: string;
  sourceIndex: number;
  variantName: string;
  mapping: MortgageScheduleHeaderMapping;
} {
  if (!isRecord(value)) throw new Error("Mortgage schedule mapping request must be an object.");
  const sourceIndex = value["sourceIndex"];
  if (
    typeof sourceIndex !== "number" ||
    !Number.isSafeInteger(sourceIndex) ||
    sourceIndex < 0
  ) {
    throw new Error("sourceIndex must be a non-negative safe integer.");
  }
  return {
    previewId: parseNonEmptyString(value["previewId"], "previewId"),
    sourceIndex,
    variantName: parseNonEmptyString(value["variantName"], "variantName"),
    mapping: validateMortgageScheduleHeaderMapping(value["mapping"]),
  };
}

export function registerMortgageImportChannels({
  ipcMain,
  assertTrustedRenderer,
  mortgageBankImportService,
  mortgageReconciliationService,
  localLedgerDatabase,
  mortgageHtmlImportDialog,
  ledgerOperationCoordinator,
  runtimeState,
}: Pick<LedgerChannelContext,
  | "ipcMain"
  | "assertTrustedRenderer"
  | "mortgageBankImportService"
  | "mortgageReconciliationService"
  | "localLedgerDatabase"
  | "mortgageHtmlImportDialog"
  | "ledgerOperationCoordinator"
  | "runtimeState"
>): void {
  ipcMain.handle("mortgageImport:previewFiles", async (event, input: unknown) => {
    assertTrustedRenderer(event);
    const request = parsePreviewInput(input);
    mortgageBankImportService.beginPreviewRequest(request.requestId);
    try {
      const result = await mortgageHtmlImportDialog({
        properties: ["openFile", "multiSelections"],
        filters: [{ name: "Mortgage HTML documents", extensions: ["html", "htm"] }],
      });
      if (result.canceled || result.filePaths.length === 0) return null;
      return await mortgageBankImportService.previewFiles({
        requestId: request.requestId,
        filePaths: result.filePaths,
        target: request.target,
        attachmentConfirmed: false,
      });
    } finally {
      mortgageBankImportService.finishPreviewRequest(request.requestId);
    }
  });

  ipcMain.handle("mortgageImport:revealAttachmentIdentity", (event, previewId: unknown) => {
    assertTrustedRenderer(event);
    return mortgageBankImportService.revealAttachmentIdentity(
      parseNonEmptyString(previewId, "previewId")
    );
  });

  ipcMain.handle("mortgageImport:assignTarget", async (event, input: unknown) => {
    assertTrustedRenderer(event);
    if (!isRecord(input)) throw new Error("Mortgage loan setup must be an object.");
    return mortgageBankImportService.assignTarget({
      previewId: parseNonEmptyString(input["previewId"], "previewId"),
      target: parseTarget(input["target"]),
    });
  });

  ipcMain.handle("mortgageImport:confirmAttachment", (event, input: unknown) => {
    assertTrustedRenderer(event);
    const request = parseAttachmentConfirmationInput(input);
    return mortgageBankImportService.confirmAttachmentPreview(
      request.previewId,
      request.acknowledgeUnavailableIdentity
    );
  });

  ipcMain.handle("mortgageImport:applyScheduleMapping", async (event, input: unknown) => {
    assertTrustedRenderer(event);
    const request = parseScheduleMappingInput(input);
    return ledgerOperationCoordinator.runExclusive(async () => {
      const preview = await mortgageBankImportService.applyScheduleMapping(request);
      runtimeState.ledgerGeneration += 1;
      return preview;
    });
  });

  ipcMain.handle("mortgageImport:acceptPreview", async (event, input: unknown) => {
    assertTrustedRenderer(event);
    const request = parseAcceptInput(input);
    return ledgerOperationCoordinator.runExclusive(async () => {
      const metadata = localLedgerDatabase.loadRuntimeMetadata();
      if (metadata === null) throw new Error("Local household is not available for mortgage payment review.");
      preserveMortgagePaymentReviewsBeforeChange(
        { localLedgerDatabase, mortgageReconciliationService, runtimeState }, metadata.household.id,
      );
      await mortgageBankImportService.revalidatePreview(request.previewId);
      const previousGeneration = runtimeState.ledgerGeneration;
      let evidence: ReturnType<typeof mortgageBankImportService.acceptPreview>;
      try {
        evidence = mortgageBankImportService.acceptPreview(
          request.previewId,
          request.acceptPartial,
          request.acknowledgeTermDifferences,
          request.continuityDecision,
          (write) => localLedgerDatabase.runAtomicLedgerWrite(() => {
            const result = write();
            associateMortgagePayments(
              { localLedgerDatabase, mortgageReconciliationService, runtimeState },
              { householdId: result.householdId, loanId: result.loanId },
            );
            return result;
          })
        );
      } catch (error) {
        runtimeState.ledgerGeneration = previousGeneration;
        throw error;
      }
      runtimeState.ledgerGeneration += 1;
      const summary = mortgageBankImportService.listEvidenceSummaries()
        .find((candidate) => candidate.id === evidence.id);
      if (summary === undefined) {
        throw new Error("Mortgage evidence was saved but its summary could not be loaded.");
      }
      return summary;
    });
  });

  ipcMain.handle("mortgageImport:cancelPreview", (event, previewId: unknown): boolean => {
    assertTrustedRenderer(event);
    return mortgageBankImportService.cancelPreview(
      parseNonEmptyString(previewId, "previewId")
    );
  });

  ipcMain.handle("mortgageImport:previewUndo", (event, input: unknown) => {
    assertTrustedRenderer(event);
    const request = parseLoanIdInput(input);
    return mortgageBankImportService.previewUndo(request.loanId);
  });

  ipcMain.handle("mortgageImport:getPaymentScope", (event, input: unknown) => {
    assertTrustedRenderer(event);
    if (!isRecord(input)) throw new Error("Mortgage payment scope request must be an object.");
    const loanId = parseNonEmptyString(input["loanId"], "loanId");
    const metadata = localLedgerDatabase.loadRuntimeMetadata();
    if (metadata === null) throw new Error("Local household is not available for mortgage payment review.");
    return mortgageReconciliationService.getPaymentScope({ householdId: metadata.household.id, loanId });
  });

  ipcMain.handle("mortgageImport:reviewImportedPayments", (event, input: unknown) => {
    assertTrustedRenderer(event);
    if (!isRecord(input)) throw new Error("Mortgage import review request must be an object.");
    const importJobId = parseNonEmptyString(input["importJobId"], "importJobId");
    return ledgerOperationCoordinator.runExclusive(() => {
      const metadata = localLedgerDatabase.loadRuntimeMetadata();
      if (metadata === null) throw new Error("Local household is not available for mortgage payment review.");
      return mortgageReconciliationService.reviewImportedPayments({ householdId: metadata.household.id, importJobId });
    });
  });

  ipcMain.handle("mortgageImport:listPaymentsNeedingReview", (event, input: unknown) => {
    assertTrustedRenderer(event);
    const { loanId } = parseLoanIdInput(input);
    return ledgerOperationCoordinator.runExclusive(() => {
      const metadata = localLedgerDatabase.loadRuntimeMetadata();
      if (metadata === null) throw new Error("Local household is not available for mortgage payment review.");
      return mortgageReconciliationService.listPaymentsNeedingReview({ householdId: metadata.household.id, loanId });
    });
  });

  ipcMain.handle("mortgageImport:savePaymentScope", (event, input: unknown) => {
    assertTrustedRenderer(event);
    if (!isRecord(input)) throw new Error("Mortgage payment scope request must be an object.");
    const loanId = parseNonEmptyString(input["loanId"], "loanId");
    const accountId = parseNonEmptyString(input["accountId"], "accountId");
    const scope = input["scope"];
    if (scope !== "full" && scope !== "partial" && scope !== "unknown") {
      throw new Error("Mortgage payment cash scope is invalid.");
    }
    return ledgerOperationCoordinator.runExclusive(() => {
      const metadata = localLedgerDatabase.loadRuntimeMetadata();
      if (metadata === null) throw new Error("Local household is not available for mortgage payment review.");
      preserveMortgagePaymentReviewsBeforeChange(
        { localLedgerDatabase, mortgageReconciliationService, runtimeState }, metadata.household.id,
      );
      const previousGeneration = runtimeState.ledgerGeneration;
      try {
        return localLedgerDatabase.runAtomicLedgerWrite(() => {
          const result = mortgageReconciliationService.savePaymentScope({
            householdId: metadata.household.id, loanId, accountId, scope,
          });
          runtimeState.ledgerGeneration += 1;
          associateMortgagePayments(
            { localLedgerDatabase, mortgageReconciliationService, runtimeState },
            { householdId: metadata.household.id, loanId, accountId },
          );
          return result;
        });
      } catch (error) {
        runtimeState.ledgerGeneration = previousGeneration;
        throw error;
      }
    });
  });

  ipcMain.handle("mortgageImport:previewPayments", (event, input: unknown) => {
    assertTrustedRenderer(event);
    if (!isRecord(input)) throw new Error("Mortgage payment preview request must be an object.");
    const loanId = parseNonEmptyString(input["loanId"], "loanId");
    const accountId = parseNonEmptyString(input["accountId"], "accountId");
    const manualPage = parseManualCandidatePage(input["manualPage"]);
    const showRejected = parseShowRejected(input["showRejected"]);
    const searchWindowDays = parsePaymentSearchWindow(input["searchWindowDays"]);
    const metadata = localLedgerDatabase.loadRuntimeMetadata();
    if (metadata === null) throw new Error("Local household is not available for mortgage payment review.");
    return mortgageReconciliationService.previewAutomaticMatches({
      householdId: metadata.household.id, loanId, accountId, manualPage, showRejected, searchWindowDays,
    });
  });

  ipcMain.handle("mortgageImport:confirmPaymentCurrency", (event, input: unknown) => {
    assertTrustedRenderer(event);
    if (!isRecord(input) || !isRecord(input["candidate"])) {
      throw new Error("Currency confirmation request must contain a candidate.");
    }
    const loanId = parseNonEmptyString(input["loanId"], "loanId");
    const accountId = parseNonEmptyString(input["accountId"], "accountId");
    const currencyCode = parseNonEmptyString(input["currencyCode"], "currencyCode");
    const searchWindowDays = parsePaymentSearchWindow(input["searchWindowDays"]);
    if (!isCurrencyCode(currencyCode)) throw new Error("currencyCode must be a supported currency code.");
    assertCurrencyAvailable(currencyCode);
    const candidate = {
      transactionId: parseNonEmptyString(input["candidate"]["transactionId"], "transactionId"),
      transactionRevision: parseNonEmptyString(input["candidate"]["transactionRevision"], "transactionRevision"),
    };
    return ledgerOperationCoordinator.runExclusive(() => {
      const metadata = localLedgerDatabase.loadRuntimeMetadata();
      if (metadata === null) throw new Error("Local household is not available for mortgage payment review.");
      preserveMortgagePaymentReviewsBeforeChange(
        { localLedgerDatabase, mortgageReconciliationService, runtimeState }, metadata.household.id,
      );
      const previousGeneration = runtimeState.ledgerGeneration;
      try {
        return localLedgerDatabase.runAtomicLedgerWrite(() => {
          const transaction = mortgageReconciliationService.confirmPaymentCurrency({
            householdId: metadata.household.id, loanId, accountId, candidate, currencyCode, searchWindowDays,
          });
          runtimeState.ledgerGeneration += 1;
          associateMortgagePayments(
            { localLedgerDatabase, mortgageReconciliationService, runtimeState },
            { householdId: metadata.household.id, accountId },
          );
          return transaction;
        });
      } catch (error) {
        runtimeState.ledgerGeneration = previousGeneration;
        throw error;
      }
    });
  });

  ipcMain.handle("mortgageImport:previewHistoricalPayments", (event, input: unknown) => {
    assertTrustedRenderer(event);
    const request = parseHistoricalContext(input);
    const metadata = localLedgerDatabase.loadRuntimeMetadata();
    if (metadata === null) throw new Error("Local household is not available for mortgage payment review.");
    return mortgageReconciliationService.previewHistoricalPayments({ householdId: metadata.household.id, ...request });
  });

  ipcMain.handle("mortgageImport:confirmHistoricalPayment", (event, input: unknown) => {
    assertTrustedRenderer(event);
    const request = parseHistoricalContext(input);
    if (!isRecord(input)) throw new Error("Historical payment request must be an object.");
    const candidate = parseHistoricalCandidate(input["candidate"]);
    return ledgerOperationCoordinator.runExclusive(() => {
      const metadata = localLedgerDatabase.loadRuntimeMetadata();
      if (metadata === null) throw new Error("Local household is not available for mortgage payment review.");
      const decision = mortgageReconciliationService.confirmHistoricalPayment({
        householdId: metadata.household.id, ...request, candidate,
      });
      runtimeState.ledgerGeneration += 1;
      return decision;
    });
  });

  ipcMain.handle("mortgageImport:unlinkHistoricalPayment", (event, input: unknown) => {
    assertTrustedRenderer(event);
    if (!isRecord(input)) throw new Error("Historical payment unlink request must be an object.");
    const loanId = parseNonEmptyString(input["loanId"], "loanId");
    const decisionId = parseNonEmptyString(input["decisionId"], "decisionId");
    return ledgerOperationCoordinator.runExclusive(() => {
      const metadata = localLedgerDatabase.loadRuntimeMetadata();
      if (metadata === null) throw new Error("Local household is not available for mortgage payment review.");
      const decision = mortgageReconciliationService.unlinkHistoricalPayment({
        householdId: metadata.household.id, loanId, decisionId,
      });
      runtimeState.ledgerGeneration += 1;
      return decision;
    });
  });

  for (const action of ["confirm", "reject"] as const) {
    ipcMain.handle(`mortgageImport:${action}Payment`, (event, input: unknown) => {
      assertTrustedRenderer(event);
      if (!isRecord(input)) throw new Error("Mortgage payment decision request must be an object.");
      const loanId = parseNonEmptyString(input["loanId"], "loanId");
      const accountId = parseNonEmptyString(input["accountId"], "accountId");
      const proposal = parsePaymentProposal(input["proposal"]);
      return ledgerOperationCoordinator.runExclusive(() => {
        const metadata = localLedgerDatabase.loadRuntimeMetadata();
        if (metadata === null) throw new Error("Local household is not available for mortgage payment review.");
        const request = { householdId: metadata.household.id, loanId, accountId, proposal };
        const decision = action === "confirm"
          ? mortgageReconciliationService.confirmAutomaticMatch(request)
          : mortgageReconciliationService.rejectAutomaticMatch(request);
        runtimeState.ledgerGeneration += 1;
        return decision;
      });
    });
  }

  for (const action of ["confirm", "reject"] as const) {
    ipcMain.handle(`mortgageImport:${action}ManualPayment`, (event, input: unknown) => {
      assertTrustedRenderer(event);
      if (!isRecord(input)) throw new Error("Mortgage payment decision request must be an object.");
      const loanId = parseNonEmptyString(input["loanId"], "loanId");
      const accountId = parseNonEmptyString(input["accountId"], "accountId");
      const manualPage = parseManualCandidatePage(input["manualPage"]);
      const showRejected = parseShowRejected(input["showRejected"]);
      const searchWindowDays = parsePaymentSearchWindow(input["searchWindowDays"]);
      const proposal = parseManualPaymentProposal(input["proposal"]);
      return ledgerOperationCoordinator.runExclusive(() => {
        const metadata = localLedgerDatabase.loadRuntimeMetadata();
        if (metadata === null) throw new Error("Local household is not available for mortgage payment review.");
        const request = { householdId: metadata.household.id, loanId, accountId, proposal, manualPage, showRejected, searchWindowDays };
        const decision = action === "confirm"
          ? mortgageReconciliationService.confirmManualMatch(request)
          : mortgageReconciliationService.rejectManualMatch(request);
        runtimeState.ledgerGeneration += 1;
        return decision;
      });
    });
  }

  ipcMain.handle("mortgageImport:reconfirmPayment", (event, input: unknown) => {
    assertTrustedRenderer(event);
    if (!isRecord(input)) throw new Error("Mortgage payment review request must be an object.");
    const loanId = parseNonEmptyString(input["loanId"], "loanId");
    const accountId = parseNonEmptyString(input["accountId"], "accountId");
    const decisionId = parseNonEmptyString(input["decisionId"], "decisionId");
    const proposal = parsePaymentProposal(input["proposal"]);
    return ledgerOperationCoordinator.runExclusive(() => {
      const metadata = localLedgerDatabase.loadRuntimeMetadata();
      if (metadata === null) throw new Error("Local household is not available for mortgage payment review.");
      const decision = mortgageReconciliationService.reconfirmPayment({
        householdId: metadata.household.id, loanId, accountId, decisionId, proposal,
      });
      runtimeState.ledgerGeneration += 1;
      return decision;
    });
  });

  ipcMain.handle("mortgageImport:reconfirmManualPayment", (event, input: unknown) => {
    assertTrustedRenderer(event);
    if (!isRecord(input)) throw new Error("Mortgage payment review request must be an object.");
    const loanId = parseNonEmptyString(input["loanId"], "loanId");
    const accountId = parseNonEmptyString(input["accountId"], "accountId");
    const decisionId = parseNonEmptyString(input["decisionId"], "decisionId");
    const proposal = parseManualPaymentProposal(input["proposal"]);
    return ledgerOperationCoordinator.runExclusive(() => {
      const metadata = localLedgerDatabase.loadRuntimeMetadata();
      if (metadata === null) throw new Error("Local household is not available for mortgage payment review.");
      const decision = mortgageReconciliationService.reconfirmManualPayment({
        householdId: metadata.household.id, loanId, accountId, decisionId, proposal,
      });
      runtimeState.ledgerGeneration += 1;
      return decision;
    });
  });

  ipcMain.handle("mortgageImport:unlinkPayment", (event, input: unknown) => {
    assertTrustedRenderer(event);
    if (!isRecord(input)) throw new Error("Mortgage payment unlink request must be an object.");
    const loanId = parseNonEmptyString(input["loanId"], "loanId");
    const decisionId = parseNonEmptyString(input["decisionId"], "decisionId");
    return ledgerOperationCoordinator.runExclusive(() => {
      const metadata = localLedgerDatabase.loadRuntimeMetadata();
      if (metadata === null) throw new Error("Local household is not available for mortgage payment review.");
      const decision = mortgageReconciliationService.unlinkPayment({
        householdId: metadata.household.id, loanId, decisionId,
      });
      runtimeState.ledgerGeneration += 1;
      return decision;
    });
  });

  ipcMain.handle("mortgageImport:linkPaymentReversal", (event, input: unknown) => {
    assertTrustedRenderer(event);
    if (!isRecord(input)) throw new Error("Mortgage payment reversal request must be an object.");
    const loanId = parseNonEmptyString(input["loanId"], "loanId");
    const accountId = parseNonEmptyString(input["accountId"], "accountId");
    const decisionId = parseNonEmptyString(input["decisionId"], "decisionId");
    const candidate = parseReversalCandidate(input["candidate"]);
    return ledgerOperationCoordinator.runExclusive(() => {
      const metadata = localLedgerDatabase.loadRuntimeMetadata();
      if (metadata === null) throw new Error("Local household is not available for mortgage payment review.");
      const decision = mortgageReconciliationService.linkPaymentReversal({
        householdId: metadata.household.id,
        loanId,
        accountId,
        decisionId,
        candidate,
      });
      runtimeState.ledgerGeneration += 1;
      return decision;
    });
  });

  ipcMain.handle("mortgageImport:confirmUndo", (event, input: unknown) => {
    assertTrustedRenderer(event);
    const request = parseUndoPreviewIdInput(input);
    return ledgerOperationCoordinator.runExclusive(() => {
      const metadata = localLedgerDatabase.loadRuntimeMetadata();
      if (metadata === null) throw new Error("Local household is not available for mortgage payment review.");
      preserveMortgagePaymentReviewsBeforeChange(
        { localLedgerDatabase, mortgageReconciliationService, runtimeState }, metadata.household.id,
      );
      const previousGeneration = runtimeState.ledgerGeneration;
      let undo: ReturnType<typeof mortgageBankImportService.confirmUndo>;
      try {
        undo = mortgageBankImportService.confirmUndo(request.previewId, (write) =>
          localLedgerDatabase.runAtomicLedgerWrite(() => {
            const result = write();
            preserveMortgagePaymentReviewsBeforeChange(
              { localLedgerDatabase, mortgageReconciliationService, runtimeState }, metadata.household.id,
            );
            return result;
          })
        );
      } catch (error) {
        runtimeState.ledgerGeneration = previousGeneration;
        throw error;
      }
      runtimeState.ledgerGeneration += 1;
      return undo;
    });
  });

  ipcMain.handle("mortgageImport:cancelUndoPreview", (event, previewId: unknown): boolean => {
    assertTrustedRenderer(event);
    return mortgageBankImportService.cancelUndoPreview(
      parseNonEmptyString(previewId, "previewId")
    );
  });

  ipcMain.handle("mortgageImport:listEvidenceSummaries", (event) => {
    assertTrustedRenderer(event);
    return mortgageBankImportService.listEvidenceSummaries();
  });

  ipcMain.handle("mortgageImport:getManualTerms", (event, loanId: unknown) => {
    assertTrustedRenderer(event);
    return mortgageBankImportService.getManualTerms(parseNonEmptyString(loanId, "loanId"));
  });

  ipcMain.handle("mortgageImport:saveManualTermCorrection", (event, input: unknown) => {
    assertTrustedRenderer(event);
    const request = parseManualTermCorrection(input);
    return ledgerOperationCoordinator.runExclusive(() => {
      const metadata = localLedgerDatabase.loadRuntimeMetadata();
      if (metadata === null) throw new Error("Local household is not available for mortgage payment review.");
      preserveMortgagePaymentReviewsBeforeChange(
        { localLedgerDatabase, mortgageReconciliationService, runtimeState }, metadata.household.id,
      );
      const terms = mortgageBankImportService.saveManualTermCorrection(request);
      runtimeState.ledgerGeneration += 1;
      updateMortgagePaymentReviewsAfterSave(
        { localLedgerDatabase, mortgageReconciliationService, runtimeState },
        metadata.household.id, "The mortgage term correction",
      );
      return terms;
    });
  });

  ipcMain.handle("mortgageImport:reconcileInvalidatedPeriod", async (event, input: unknown) => {
    assertTrustedRenderer(event);
    const request = parsePeriodReconciliationInput(input);
    return ledgerOperationCoordinator.runExclusive(() => {
      const metadata = localLedgerDatabase.loadRuntimeMetadata();
      if (metadata === null) throw new Error("Local household is not available for mortgage payment review.");
      preserveMortgagePaymentReviewsBeforeChange(
        { localLedgerDatabase, mortgageReconciliationService, runtimeState }, metadata.household.id,
      );
      const reconciliation = mortgageBankImportService.reconcileInvalidatedPeriod(request);
      runtimeState.ledgerGeneration += 1;
      updateMortgagePaymentReviewsAfterSave(
        { localLedgerDatabase, mortgageReconciliationService, runtimeState },
        metadata.household.id, "The mortgage period reconciliation",
      );
      return reconciliation;
    });
  });
}
