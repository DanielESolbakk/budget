import { isIsoCalendarDate } from "../date/calendarDate.js";
import { isCurrencyCode } from "../types.js";
import {
  mortgageObligationId,
  type MortgageCashEvent,
  type MortgageObligationIdentity,
} from "../../shared/mortgageCashEvents.js";

export interface MortgageAutomaticMatchObligation extends Pick<
  MortgageCashEvent,
  "obligationId" | "householdId" | "currencyCode" | "amountMinor"
>, MortgageObligationIdentity {
  readonly debitAccountId: string | null;
  readonly dueDate:
    | { readonly kind: "lender" | "derived"; readonly dateIso: string }
    | { readonly kind: "unknown" };
  readonly loanReferenceFingerprint: { readonly keyId: string; readonly digest: string } | null;
  readonly statementCoverageConfirmed: boolean;
  readonly revision: string;
}

export interface MortgageAutomaticMatchTransaction {
  readonly transactionId: string;
  readonly householdId: string;
  readonly accountId: string;
  readonly currencyCode: string;
  readonly amountMinor: number;
  readonly bookedDateIso: string;
  readonly loanReferenceFingerprint: { readonly keyId: string; readonly digest: string } | null;
  readonly revision: string;
}

export interface MortgageAutomaticMatchState {
  readonly unavailableObligationIds: readonly string[];
  readonly unavailableTransactionIds: readonly string[];
  readonly rejectedPairs: readonly {
    readonly obligationId: string;
    readonly transactionId: string;
    readonly obligationRevision: string;
    readonly transactionRevision: string;
  }[];
}

export interface MortgageAutomaticMatch {
  readonly obligationId: string;
  readonly transactionId: string;
  readonly obligationRevision: string;
  readonly transactionRevision: string;
}

export interface MortgagePaymentGroupReview {
  readonly reviewId: string;
  readonly status: "split-review" | "combined-review";
  readonly obligationIds: readonly string[];
  readonly transactionIds: readonly string[];
}

export interface MortgagePaymentGroupReviewRecord extends MortgagePaymentGroupReview {
  readonly householdId: string;
  readonly accountId: string;
  readonly currencyCode: string;
  readonly obligationLoanIds: readonly string[];
}

export function isMortgagePaymentGroupReviewRecord(
  value: unknown
): value is MortgagePaymentGroupReviewRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  const obligationIds = record["obligationIds"];
  const obligationLoanIds = record["obligationLoanIds"];
  const transactionIds = record["transactionIds"];
  const isSortedIdentifierList = (ids: unknown): ids is string[] =>
    Array.isArray(ids) && ids.length > 0 &&
    ids.every((id) => typeof id === "string" && id.trim() !== "") &&
    new Set(ids).size === ids.length &&
    ids.every((id, index) => index === 0 || ids[index - 1]!.localeCompare(id) <= 0);
  if (
    typeof record["householdId"] !== "string" || record["householdId"].trim() === "" ||
    typeof record["accountId"] !== "string" || record["accountId"].trim() === "" ||
    typeof record["currencyCode"] !== "string" || !isCurrencyCode(record["currencyCode"]) ||
    !isSortedIdentifierList(obligationIds) ||
    !Array.isArray(obligationLoanIds) || obligationLoanIds.length !== obligationIds.length ||
    !obligationLoanIds.every((loanId) => typeof loanId === "string" && loanId.trim() !== "") ||
    !isSortedIdentifierList(transactionIds) ||
    (record["status"] !== "split-review" && record["status"] !== "combined-review") ||
    (record["status"] === "split-review" && (obligationIds.length !== 1 || transactionIds.length !== 2)) ||
    (record["status"] === "combined-review" && (obligationIds.length !== 2 || transactionIds.length !== 1))
  ) return false;
  return record["reviewId"] === mortgagePaymentReviewId(obligationIds);
}

function requireIdentifier(value: string, field: string): void {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${field} must be a non-empty string.`);
  }
}

function requireFingerprint(fingerprint: MortgageAutomaticMatchObligation["loanReferenceFingerprint"]): void {
  if (fingerprint === null) return;
  requireIdentifier(fingerprint.keyId, "Fingerprint key ID");
  requireIdentifier(fingerprint.digest, "Fingerprint digest");
}

function candidateKey(
  householdId: string,
  accountId: string,
  currencyCode: string,
  amountMinor: number,
  dateIso: string
): string {
  return JSON.stringify([householdId, accountId, currencyCode, amountMinor, dateIso]);
}

function mortgagePaymentReviewId(obligationIds: readonly string[]): string {
  return JSON.stringify(["mortgage-payment-review", [...obligationIds].sort()]);
}

export function findAutomaticMortgagePaymentMatches(
  obligations: readonly MortgageAutomaticMatchObligation[],
  transactions: readonly MortgageAutomaticMatchTransaction[],
  state: MortgageAutomaticMatchState
): MortgageAutomaticMatch[] {
  const unavailableObligations = new Set(state.unavailableObligationIds);
  const unavailableTransactions = new Set(state.unavailableTransactionIds);
  const rejectedPairs = new Set(state.rejectedPairs.map((pair) =>
    JSON.stringify([pair.obligationId, pair.transactionId])
  ));
  const candidates = new Map<string, MortgageAutomaticMatchTransaction[]>();
  const transactionIds = new Set<string>();

  for (const transaction of transactions) {
    requireIdentifier(transaction.transactionId, "Transaction ID");
    requireIdentifier(transaction.householdId, "Household ID");
    requireIdentifier(transaction.accountId, "Account ID");
    requireIdentifier(transaction.revision, "Transaction revision");
    requireFingerprint(transaction.loanReferenceFingerprint);
    if (transactionIds.has(transaction.transactionId)) throw new Error("Duplicate transaction ID.");
    transactionIds.add(transaction.transactionId);
    if (!isCurrencyCode(transaction.currencyCode) || !isIsoCalendarDate(transaction.bookedDateIso) ||
        !Number.isSafeInteger(transaction.amountMinor)) {
      throw new Error("Invalid mortgage payment transaction evidence.");
    }
    if (transaction.amountMinor >= 0 || unavailableTransactions.has(transaction.transactionId)) continue;
    const key = candidateKey(transaction.householdId, transaction.accountId, transaction.currencyCode,
      -transaction.amountMinor, transaction.bookedDateIso);
    const matches = candidates.get(key) ?? [];
    matches.push(transaction);
    candidates.set(key, matches);
  }

  const obligationIds = new Set<string>();
  const edges = new Map<string, MortgageAutomaticMatchTransaction[]>();
  const candidateCounts = new Map<string, number>();
  const uncertainObligations = new Map<string, MortgageAutomaticMatchObligation[]>();
  for (const obligation of obligations) {
    requireIdentifier(obligation.obligationId, "Obligation ID");
    if (obligation.obligationId !== mortgageObligationId(obligation)) {
      throw new Error("Mortgage obligation identity does not match its loan and period.");
    }
    requireIdentifier(obligation.householdId, "Household ID");
    requireIdentifier(obligation.revision, "Obligation revision");
    if (obligation.debitAccountId !== null) requireIdentifier(obligation.debitAccountId, "Debit account ID");
    requireFingerprint(obligation.loanReferenceFingerprint);
    if (obligationIds.has(obligation.obligationId)) throw new Error("Duplicate obligation ID.");
    obligationIds.add(obligation.obligationId);
    if (!isCurrencyCode(obligation.currencyCode) || !Number.isSafeInteger(obligation.amountMinor) ||
        typeof obligation.statementCoverageConfirmed !== "boolean" ||
        obligation.amountMinor < 0 ||
        (obligation.dueDate.kind !== "unknown" && !isIsoCalendarDate(obligation.dueDate.dateIso))) {
      throw new Error("Invalid mortgage obligation evidence.");
    }
    if (unavailableObligations.has(obligation.obligationId) || obligation.amountMinor === 0) continue;
    if (obligation.debitAccountId === null || obligation.dueDate.kind === "unknown") {
      const key = JSON.stringify([obligation.householdId, obligation.currencyCode, obligation.amountMinor]);
      const uncertain = uncertainObligations.get(key) ?? [];
      uncertain.push(obligation);
      uncertainObligations.set(key, uncertain);
      continue;
    }
    const baseTime = Date.parse(`${obligation.dueDate.dateIso}T00:00:00.000Z`);
    const matches: MortgageAutomaticMatchTransaction[] = [];
    for (let offset = -3; offset <= 3; offset += 1) {
      const date = new Date(baseTime + offset * 86_400_000).toISOString().slice(0, 10);
      if (!isIsoCalendarDate(date)) continue;
      const key = candidateKey(obligation.householdId, obligation.debitAccountId, obligation.currencyCode,
        obligation.amountMinor, date);
      for (const transaction of candidates.get(key) ?? []) {
        if (rejectedPairs.has(JSON.stringify([obligation.obligationId, transaction.transactionId]))) continue;
        matches.push(transaction);
        candidateCounts.set(transaction.transactionId, (candidateCounts.get(transaction.transactionId) ?? 0) + 1);
      }
    }
    edges.set(obligation.obligationId, matches);
  }

  return obligations.flatMap((obligation) => {
    if (obligation.dueDate.kind !== "lender") return [];
    const matches = edges.get(obligation.obligationId);
    if (matches?.length !== 1) return [];
    const transaction = matches[0]!;
    const uncertainKey = JSON.stringify([obligation.householdId, obligation.currencyCode, obligation.amountMinor]);
    const competingUncertain = (uncertainObligations.get(uncertainKey) ?? []).some((candidate) => {
      if (candidate.debitAccountId !== null && candidate.debitAccountId !== transaction.accountId) return false;
      if (rejectedPairs.has(JSON.stringify([candidate.obligationId, transaction.transactionId]))) return false;
      if (candidate.dueDate.kind === "unknown") return true;
      const candidateTime = Date.parse(`${candidate.dueDate.dateIso}T00:00:00.000Z`);
      const transactionTime = Date.parse(`${transaction.bookedDateIso}T00:00:00.000Z`);
      return Math.abs(candidateTime - transactionTime) <= 3 * 86_400_000;
    });
    if (!obligation.statementCoverageConfirmed || candidateCounts.get(transaction.transactionId) !== 1 ||
        competingUncertain ||
        obligation.loanReferenceFingerprint === null || transaction.loanReferenceFingerprint === null ||
        obligation.loanReferenceFingerprint.keyId !== transaction.loanReferenceFingerprint.keyId ||
        obligation.loanReferenceFingerprint.digest !== transaction.loanReferenceFingerprint.digest) return [];
    return [{
      obligationId: obligation.obligationId,
      transactionId: transaction.transactionId,
      obligationRevision: obligation.revision,
      transactionRevision: transaction.revision,
    }];
  });
}

export function findMortgagePaymentGroupReviews(
  obligations: readonly MortgageAutomaticMatchObligation[],
  transactions: readonly MortgageAutomaticMatchTransaction[],
  state: MortgageAutomaticMatchState
): MortgagePaymentGroupReview[] {
  const exactMatches = findAutomaticMortgagePaymentMatches(obligations, transactions, state);
  const unavailableObligations = new Set([
    ...state.unavailableObligationIds,
    ...exactMatches.map((match) => match.obligationId),
  ]);
  const unavailableTransactions = new Set([
    ...state.unavailableTransactionIds,
    ...exactMatches.map((match) => match.transactionId),
  ]);
  const rejectedPairs = new Set(state.rejectedPairs.map((pair) =>
    JSON.stringify([pair.obligationId, pair.transactionId])
  ));
  const withinWindow = (transaction: MortgageAutomaticMatchTransaction, dueDateIso: string): boolean =>
    Math.abs(Date.parse(`${transaction.bookedDateIso}T00:00:00.000Z`) -
      Date.parse(`${dueDateIso}T00:00:00.000Z`)) <= 3 * 86_400_000;
  const sameReference = (
    left: MortgageAutomaticMatchObligation["loanReferenceFingerprint"],
    right: MortgageAutomaticMatchTransaction["loanReferenceFingerprint"]
  ): boolean => left !== null && right !== null &&
    left.keyId === right.keyId && left.digest === right.digest;
  const reviews: MortgagePaymentGroupReview[] = [];

  for (const obligation of obligations) {
    if (unavailableObligations.has(obligation.obligationId) ||
        obligation.debitAccountId === null ||
        obligation.dueDate.kind !== "lender" ||
        !obligation.statementCoverageConfirmed ||
        obligation.loanReferenceFingerprint === null) continue;
    const dueDateIso = obligation.dueDate.dateIso;
    const candidates = transactions.filter((transaction) =>
      transaction.householdId === obligation.householdId &&
      transaction.accountId === obligation.debitAccountId &&
      transaction.currencyCode === obligation.currencyCode &&
      transaction.amountMinor < 0 &&
      Math.abs(transaction.amountMinor) < obligation.amountMinor &&
      !unavailableTransactions.has(transaction.transactionId) &&
      !rejectedPairs.has(JSON.stringify([obligation.obligationId, transaction.transactionId])) &&
      sameReference(obligation.loanReferenceFingerprint, transaction.loanReferenceFingerprint) &&
      withinWindow(transaction, dueDateIso)
    );
    if (candidates.length !== 2 ||
        Math.abs(candidates[0]!.amountMinor) !==
          obligation.amountMinor - Math.abs(candidates[1]!.amountMinor)) continue;
    const obligationIds = [obligation.obligationId];
    const transactionIds = candidates.map((transaction) => transaction.transactionId).sort();
    reviews.push({
      reviewId: mortgagePaymentReviewId(obligationIds),
      status: "split-review",
      obligationIds,
      transactionIds,
    });
  }

  const combinedCandidates: MortgagePaymentGroupReview[] = [];
  for (const transaction of transactions) {
    if (transaction.amountMinor >= 0 || unavailableTransactions.has(transaction.transactionId)) continue;
    const eligible = obligations.filter((obligation) =>
      !unavailableObligations.has(obligation.obligationId) &&
      obligation.householdId === transaction.householdId &&
      obligation.currencyCode === transaction.currencyCode &&
      obligation.dueDate.kind === "lender" &&
      obligation.statementCoverageConfirmed &&
      (obligation.debitAccountId === null || obligation.debitAccountId === transaction.accountId) &&
      sameReference(obligation.loanReferenceFingerprint, transaction.loanReferenceFingerprint) &&
      withinWindow(transaction, obligation.dueDate.dateIso)
    );
    const pairs: string[][] = [];
    for (let left = 0; left < eligible.length; left += 1) {
      for (let right = left + 1; right < eligible.length; right += 1) {
        const first = eligible[left]!;
        const second = eligible[right]!;
        if (first.amountMinor !== Math.abs(transaction.amountMinor) - second.amountMinor) continue;
        if ([first.obligationId, second.obligationId].some((obligationId) =>
          rejectedPairs.has(JSON.stringify([obligationId, transaction.transactionId]))
        )) continue;
        pairs.push([first.obligationId, second.obligationId].sort());
      }
    }
    if (pairs.length !== 1) continue;
    const obligationIds = pairs[0]!;
    const transactionIds = [transaction.transactionId];
    combinedCandidates.push({
      reviewId: mortgagePaymentReviewId(obligationIds),
      status: "combined-review",
      obligationIds,
      transactionIds,
    });
  }

  reviews.push(...combinedCandidates);
  const obligationUseCounts = new Map<string, number>();
  const transactionUseCounts = new Map<string, number>();
  for (const review of reviews) {
    for (const obligationId of review.obligationIds) {
      obligationUseCounts.set(obligationId, (obligationUseCounts.get(obligationId) ?? 0) + 1);
    }
    for (const transactionId of review.transactionIds) {
      transactionUseCounts.set(transactionId, (transactionUseCounts.get(transactionId) ?? 0) + 1);
    }
  }
  return reviews
    .filter((review) => review.obligationIds.every((id) => obligationUseCounts.get(id) === 1) &&
      review.transactionIds.every((id) => transactionUseCounts.get(id) === 1))
    .sort((left, right) => left.reviewId.localeCompare(right.reviewId));
}
