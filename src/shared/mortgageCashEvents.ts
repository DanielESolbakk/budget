import { isIsoCalendarDate } from "../domain/date/calendarDate.js";
import type { CurrencyCode } from "../domain/types.js";

export interface MortgagePaymentScopeSetting {
  readonly householdId: string;
  readonly loanId: string;
  readonly accountId: string;
  readonly scope: "full" | "partial" | "unknown";
  readonly identityRevision: string;
  readonly updatedAtIso: string;
}

export interface MortgagePaymentScope extends MortgagePaymentScopeSetting {
  readonly requiresReconfirmation: boolean;
}

export interface MortgageImportReviewHint {
  readonly loanId: string;
  readonly loanLabel: string;
  readonly differentAccount: boolean;
  readonly paymentAccountConfigured: boolean;
}

export function isMortgagePaymentScopeSetting(value: unknown): value is MortgagePaymentScopeSetting {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = Object.fromEntries(Object.entries(value));
  return typeof record["householdId"] === "string" && record["householdId"].trim().length > 0 &&
    typeof record["loanId"] === "string" && record["loanId"].trim().length > 0 &&
    typeof record["accountId"] === "string" && record["accountId"].trim().length > 0 &&
    (record["scope"] === "full" || record["scope"] === "partial" || record["scope"] === "unknown") &&
    typeof record["identityRevision"] === "string" && /^[a-f0-9]{64}$/.test(record["identityRevision"]) &&
    typeof record["updatedAtIso"] === "string" && !Number.isNaN(Date.parse(record["updatedAtIso"]));
}

export interface MortgageObligationIdentity {
  readonly householdId: string;
  readonly loanId: string;
  readonly loanPartId: string | null;
  readonly periodStartIso: string;
  readonly periodEndExclusiveIso: string;
}

export interface MortgageCashEvent extends MortgageObligationIdentity {
  readonly obligationId: string;
  readonly loanLabel: string;
  readonly sourceVersionId: string;
  readonly sourceValidityRevision: string;
  readonly settlementRevision: string;
  readonly precision: "day" | "month" | "year";
  readonly currencyCode: CurrencyCode;
  readonly amountMinor: number;
  readonly plannedComponents: {
    readonly principalMinor: number | null;
    readonly interestMinor: number | null;
    readonly feeMinor: number | null;
  };
  readonly cashScope: {
    readonly householdId: string;
    readonly accountIds: readonly string[];
    readonly status: "full" | "partial" | "unknown";
  };
  readonly coverage: {
    readonly status: "complete" | "partial" | "unknown";
    readonly accountIds: readonly string[];
  };
  readonly collectionDate:
    | { readonly kind: "lender"; readonly dateIso: string; readonly sourceVersionId: string }
    | { readonly kind: "derived"; readonly dateIso: string; readonly assumption: string }
    | { readonly kind: "unknown" };
  readonly sourceValidity: "active" | "superseded" | "invalidated" | "unknown";
  readonly settlement: {
    readonly status: "unknown" | "unmatched" | "pending" | "booked" | "split-review" |
      "combined-review" | "needs-review";
    readonly reviewId?: string;
    readonly transactionIds: readonly string[];
    readonly decisionIds: readonly string[];
    readonly reversals: readonly {
      readonly decisionId: string;
      readonly reversalOfDecisionId: string;
      readonly transactionId: string;
      readonly transactionRevision: string;
      readonly isCurrentAssociation: boolean;
      readonly bookedTransaction: {
        readonly bookedAtIso: string;
        readonly amountMinor: number;
        readonly currencyCode: string | null;
        readonly merchantRaw: string;
      } | null;
    }[];
    readonly bookedAmountMinor: number | null;
    readonly remainingAmountMinor: number | null;
    readonly differenceMinor: number | null;
    readonly bookedTransactions: readonly {
      readonly transactionId: string;
      readonly bookedAtIso: string;
      readonly amountMinor: number;
      readonly currencyCode: string | null;
      readonly isCurrentAssociation: boolean;
    }[];
  };
}

export function filterMortgageCashEvents(
  events: readonly MortgageCashEvent[],
  filters: { readonly accountId?: string; readonly currencyCode?: CurrencyCode },
): MortgageCashEvent[] {
  return events.filter((event) => {
    if (filters.currencyCode !== undefined && event.currencyCode !== filters.currencyCode) return false;
    if (filters.accountId === undefined) return true;
    if (event.cashScope.status !== "full" || event.cashScope.accountIds.length === 0 ||
        event.settlement.status === "split-review" || event.settlement.status === "combined-review") {
      return true;
    }
    return event.cashScope.accountIds.includes(filters.accountId);
  });
}

export interface MortgageAutomaticMatchPreview {
  readonly obligationId: string;
  readonly obligationRevision: string;
  readonly transactionId: string;
  readonly transactionRevision: string;
  readonly sourceVersionId: string;
  readonly periodStartIso: string;
  readonly periodEndExclusiveIso: string;
  readonly bookedDateIso: string;
  readonly dueDateIso: string;
  readonly scheduledAmountMinor: number;
  readonly bookedAmountMinor: number;
  readonly currencyCode: string;
  readonly merchantRaw: string;
}

export interface MortgageManualMatchPreview extends Omit<MortgageAutomaticMatchPreview, "dueDateIso"> {
  readonly dueDateIso: string | null;
  readonly previouslyRejected: boolean;
  readonly statementReference: string | null;
  readonly referenceComparison: "same" | "different" | "unknown";
}

export interface MortgageCurrencyUnknownCandidate {
  readonly transactionId: string;
  readonly transactionRevision: string;
  readonly bookedDateIso: string;
  readonly amountMinor: number;
  readonly merchantRaw: string;
  readonly accountName: string;
  readonly accountCurrencyCode: string;
  readonly sourceName: string | null;
  readonly statementReference: string | null;
}

export interface MortgageCurrencyConfirmationRequest {
  readonly loanId: string;
  readonly accountId: string;
  readonly candidate: Pick<MortgageCurrencyUnknownCandidate, "transactionId" | "transactionRevision">;
  readonly currencyCode: string;
  readonly searchWindowDays?: 3 | 14;
}

export type MortgageReconciliationIncompleteReason =
  | "coverage-unknown"
  | "competing-source-unknown"
  | "currency-unknown"
  | "due-date-unknown"
  | "reference-unknown"
  | "source-inactive"
  | "source-invalidated"
  | "too-many-candidates"
  | "unsupported-period"
  | "unresolved-match";

export interface MortgageReconciliationPreview {
  readonly status: "review-required" | "incomplete";
  readonly reasons: readonly MortgageReconciliationIncompleteReason[];
  readonly cashEvents: readonly MortgageCashEvent[];
  readonly groupReviews: readonly {
    readonly reviewId: string;
    readonly status: "split-review" | "combined-review";
    readonly obligationIds: readonly string[];
    readonly transactionIds: readonly string[];
    readonly obligations: readonly (
      | {
          readonly status: "available";
          readonly obligationId: string;
          readonly loanId: string;
          readonly loanLabel: string;
          readonly periodStartIso: string;
          readonly amountMinor: number;
          readonly currencyCode: CurrencyCode;
          readonly plannedComponents: MortgageCashEvent["plannedComponents"];
        }
      | {
          readonly status: "unavailable";
          readonly obligationId: string;
          readonly loanId: string;
        }
    )[];
    readonly transactions: readonly (
      | {
          readonly status: "available";
          readonly transactionId: string;
          readonly bookedAtIso: string;
          readonly amountMinor: number;
          readonly currencyCode: string | null;
          readonly merchantRaw: string;
          readonly accountName: string;
        }
      | {
          readonly status: "unavailable";
          readonly transactionId: string;
        }
    )[];
  }[];
  readonly matches: readonly MortgageAutomaticMatchPreview[];
  readonly manualCandidates: readonly MortgageManualMatchPreview[];
  readonly currencyUnknownCandidates: readonly MortgageCurrencyUnknownCandidate[];
  readonly confirmedCurrencyCandidates: readonly (MortgageCurrencyUnknownCandidate & {
    readonly currencyCode: string;
  })[];
  readonly manualCandidateHasPrevious: boolean;
  readonly manualCandidateHasNext: boolean;
  readonly associations: readonly {
    readonly decisionId: string;
    readonly decisionOrigin: "automatic" | "user";
    readonly transactionId: string;
    readonly periodStartIso: string;
    readonly periodEndExclusiveIso: string;
    readonly status: "linked" | "needs-review";
    readonly reversal: {
      readonly reversalOfDecisionId: string;
      readonly transactionId: string;
      readonly transactionRevision: string;
      readonly bookedTransaction: {
        readonly bookedAtIso: string;
        readonly amountMinor: number;
        readonly currencyCode: string | null;
        readonly merchantRaw: string;
      } | null;
    } | null;
    readonly reversalCandidates: readonly MortgagePaymentReversalCandidate[];
    readonly reviewProposal: MortgageAutomaticMatchPreview | null;
    readonly manualReviewProposal: MortgageManualMatchPreview | null;
    readonly bookedTransaction: {
      readonly bookedAtIso: string;
      readonly amountMinor: number;
      readonly currencyCode: string | null;
      readonly merchantRaw: string;
    } | null;
  }[];
}

export interface MortgageUndoPaymentReview {
  readonly accountId: string;
  readonly accountName: string;
  readonly decisionId: string;
  readonly transactionId: string;
  readonly periodStartIso: string;
  readonly bookedTransaction: MortgageReconciliationPreview["associations"][number]["bookedTransaction"];
}

export interface MortgagePaymentDecisionRequest {
  readonly loanId: string;
  readonly accountId: string;
  readonly proposal: MortgageAutomaticMatchPreview;
}

export interface MortgageManualPaymentDecisionRequest {
  readonly loanId: string;
  readonly accountId: string;
  readonly proposal: MortgageManualMatchPreview;
  readonly manualPage?: number;
  readonly showRejected?: boolean;
  readonly searchWindowDays?: 3 | 14;
}

export interface MortgageHistoricalPaymentCandidate {
  readonly transactionId: string;
  readonly transactionRevision: string;
  readonly loanRevision: string;
  readonly bookedDateIso: string;
  readonly amountMinor: number;
  readonly currencyCode: string;
  readonly merchantRaw: string;
  readonly referenceMatchesLinkedPayment: boolean;
}

export interface MortgageHistoricalPaymentPreview {
  readonly candidates: readonly MortgageHistoricalPaymentCandidate[];
  readonly hasPrevious: boolean;
  readonly hasNext: boolean;
  readonly currencyUnknownCount: number;
  readonly associations: readonly {
    readonly decisionId: string;
    readonly transactionId: string;
    readonly status: "linked" | "needs-review";
    readonly bookedTransaction: {
      readonly bookedAtIso: string;
      readonly amountMinor: number;
      readonly currencyCode: string | null;
      readonly merchantRaw: string;
    } | null;
  }[];
}

export interface MortgageHistoricalPaymentRequest {
  readonly loanId: string;
  readonly accountId: string;
  readonly yearMonth: string;
  readonly page?: number;
}

export interface MortgagePaymentReversalCandidate {
  readonly transactionId: string;
  readonly transactionRevision: string;
  readonly bookedAtIso: string;
  readonly amountMinor: number;
  readonly currencyCode: string;
  readonly merchantRaw: string;
}

export function mortgageObligationId(identity: MortgageObligationIdentity): string {
  const { householdId, loanId, loanPartId, periodStartIso, periodEndExclusiveIso } = identity;
  if ([householdId, loanId, ...(loanPartId === null ? [] : [loanPartId])]
    .some((id) => typeof id !== "string" || id.trim() === "")) {
    throw new Error("Mortgage obligation identifiers must not be empty.");
  }
  if (!isIsoCalendarDate(periodStartIso) || !isIsoCalendarDate(periodEndExclusiveIso) ||
      periodStartIso >= periodEndExclusiveIso) {
    throw new Error("Mortgage obligation period must be a valid non-empty interval.");
  }
  return JSON.stringify([householdId, loanId, loanPartId, periodStartIso, periodEndExclusiveIso]);
}
