export type MortgageSourceRole = "details" | "schedule" | "unknown";

export type MortgageEvidenceParseStatus = "parsed" | "partial" | "unsupported";

export type MortgageSchedulePeriod =
  | { readonly granularity: "monthly"; readonly year: number; readonly month: number }
  | { readonly granularity: "annual"; readonly year: number }
  | { readonly granularity: "unknown" };

export interface MortgageScheduleRowEvidence {
  readonly periodLabel: string;
  readonly period: MortgageSchedulePeriod;
  readonly principalMinor: number | null;
  readonly interestMinor: number | null;
  readonly feeMinor: number | null;
  readonly paymentMinor: number | null;
  readonly projectedClosingBalanceMinor: number | null;
  readonly sourceHeaders: readonly string[];
  readonly sourceValues: readonly string[];
  readonly sourceYearGroupLabel: string | null;
  readonly sourceFieldHeaderMapping?: MortgageScheduleHeaderMapping["fieldHeaders"];
}

export interface MortgageScheduleSourceExcerptCell {
  readonly sourceLabel: string;
  readonly sourceValue: string;
}

export interface MortgageScheduleSourceExcerpt {
  readonly yearGroupLabel: string | null;
  readonly cells: readonly MortgageScheduleSourceExcerptCell[];
}

export type MortgageSchedulePreviewRow = Omit<
  MortgageScheduleRowEvidence,
  "sourceHeaders" | "sourceValues" | "sourceYearGroupLabel"
> & {
  readonly sourceExcerpt: MortgageScheduleSourceExcerpt;
};

export interface MortgageHtmlParseLimits {
  readonly maxSourceCharacters: number;
  readonly maxElements: number;
  readonly maxDepth: number;
}

export interface MortgageScheduleHeaderMapping {
  readonly role: "schedule";
  readonly periodGrouping: MortgageScheduleMappingCandidate["periodGrouping"];
  readonly sourceHeaders: readonly string[];
  readonly fieldHeaders: {
    readonly period: string;
    readonly principal: string;
    readonly interest: string;
    readonly fee?: string | null;
    readonly payment: string;
    readonly closingBalance: string;
  };
}

export interface MortgageScheduleMappingCandidate {
  readonly tableIndex: number;
  readonly sourceHeaders: readonly string[];
  readonly sampleRows: readonly (readonly string[])[];
  readonly recordCount: number;
  readonly periodGrouping:
    | "verified-year-groups"
    | "year-in-each-period"
    | "not-detected";
}

export interface MortgageBankLayoutMapping extends MortgageScheduleHeaderMapping {
  readonly id: string;
  readonly householdId: string;
  readonly variantName: string;
  readonly createdAtIso: string;
  readonly updatedAtIso: string;
}

/** These deterministic input-safety bounds are not device-performance claims. */
export const PROVISIONAL_MORTGAGE_HTML_MAX_BYTES = 256 * 1024;
export const PROVISIONAL_MORTGAGE_HTML_PARSE_LIMITS: MortgageHtmlParseLimits = Object.freeze({
  maxSourceCharacters: 256 * 1024,
  maxElements: 6_000,
  maxDepth: 32,
});

interface MortgageDetailFieldEvidenceBase {
  readonly sourceLabel: string;
  readonly sourceValue: string;
}

export type MortgageDetailFieldEvidence =
  | (MortgageDetailFieldEvidenceBase & {
      readonly field: "originalPrincipalMinor" | "remainingPrincipalMinor";
      readonly amountMinor: number | null;
    })
  | (MortgageDetailFieldEvidenceBase & {
      readonly field: "nominalAnnualRateBasisPoints" | "effectiveAnnualRateBasisPoints";
      readonly valueBasisPoints: number | null;
    })
  | (MortgageDetailFieldEvidenceBase & {
      readonly field: "payoffDate";
      readonly dateIso: string | null;
    })
  | (MortgageDetailFieldEvidenceBase & {
      readonly field: "unsupportedProductType";
    });

export interface MortgageHtmlParseResult {
  readonly parseStatus: MortgageEvidenceParseStatus;
  readonly role: MortgageSourceRole;
  readonly sourceDateEvidence: MortgageSourceDateEvidence;
  readonly detailsFields: readonly MortgageDetailFieldEvidence[];
  readonly identityEvidence: MortgageDocumentIdentityEvidence;
  readonly openingBalanceEvidence: MortgageScheduleOpeningBalanceEvidence | null;
  readonly scheduleRows: readonly MortgageScheduleRowEvidence[];
}

export interface MortgageSourceDateEvidence {
  readonly dateIso: string | null;
  readonly sourceLabels: readonly string[];
  readonly sourceValues: readonly string[];
  readonly conflict: boolean;
}

export interface MortgageScheduleOpeningBalanceEvidence {
  readonly amountMinor: number;
  readonly beforePeriod: Exclude<MortgageSchedulePeriod, { readonly granularity: "unknown" }>;
  readonly sourceKind: "lender-opening-balance";
  readonly sourceLabel: string;
  readonly sourceValue: string;
}

export type MortgageScheduleValidationIssueCode =
  | "incomplete-row"
  | "payment-total-mismatch"
  | "closing-balance-mismatch"
  | "payoff-date-closing-balance-mismatch"
  | "unreconciled-balance-increase"
  | "opening-balance-unknown"
  | "opening-balance-period-mismatch"
  | "opening-balance-unsupported-source"
  | "period-gap"
  | "duplicate-period"
  | "out-of-order-period"
  | "mixed-period-granularity"
  | "unsupported-sign";

export interface MortgageScheduleValidationIssue {
  readonly code: MortgageScheduleValidationIssueCode;
  readonly rowIndex: number;
}

export interface MortgageScheduleValidationResult {
  readonly status: "valid" | "partial" | "invalid";
  readonly issues: readonly MortgageScheduleValidationIssue[];
}

export type MortgagePayoffConsistency =
  | { readonly status: "unverified" | "consistent" }
  | { readonly status: "mismatch"; readonly rowIndex: number };

export interface MortgageDocumentIdentityEvidence {
  readonly loanReference: string | null;
  readonly loanPartReference?: string | null;
  readonly currencyCode: string | null;
  readonly loanReferenceValues: readonly string[];
  readonly loanPartReferenceValues?: readonly string[];
  readonly currencyValues: readonly string[];
  readonly conflicts: readonly (
    | "loan-reference-mismatch"
    | "loan-part-mismatch"
    | "currency-mismatch"
  )[];
}

export interface MortgageEvidenceIdentityFingerprint {
  readonly keyId: string;
  readonly references: readonly string[];
  readonly partReferences?: readonly string[];
}

export interface MortgageIdentityReferenceDisclosure {
  readonly documents: readonly {
    readonly role: Exclude<MortgageSourceRole, "unknown">;
    readonly references: readonly string[];
  }[];
}

export interface MortgageEvidenceDocumentVersion {
  readonly role: Exclude<MortgageSourceRole, "unknown">;
  readonly sourceHashSha256: string;
  readonly parserVersion: string;
  readonly parserLimits: MortgageHtmlParseLimits;
  readonly parsedDocument: MortgageHtmlParseResult;
  readonly identityFingerprint?: MortgageEvidenceIdentityFingerprint;
}

export interface MortgageEvidenceVersion {
  readonly id: string;
  readonly loanId: string;
  readonly householdId: string;
  readonly versionNumber: number;
  readonly sourceAsOfDateIso: string | null;
  readonly importedAtIso: string;
  readonly documents: readonly MortgageEvidenceDocumentVersion[];
  readonly pairing: MortgageDocumentPairingResult | null;
  readonly attachment: MortgageDocumentPairingResult;
  readonly termComparisons: readonly MortgageTermComparison[];
  readonly termDifferencesAcknowledged: boolean;
  readonly scheduleValidation: MortgageScheduleValidationResult | null;
}

export type MortgageEvidenceVersionInput = Omit<MortgageEvidenceVersion, "versionNumber">;

export interface MortgageEvidenceAcceptanceScope {
  readonly documentRoles: readonly Exclude<MortgageSourceRole, "unknown">[];
  readonly schedulePeriodKeys: readonly string[];
}

export type MortgageEvidenceContinuityDecision =
  | { readonly kind: "new-baseline" }
  | { readonly kind: "same-loan" }
  | {
      readonly kind: "replacement";
      readonly replacedLoanId: string;
      readonly effectiveDateIso: string;
    }
  | { readonly kind: "additional-borrowing"; readonly relatedLoanId: string };

export interface MortgageEvidenceAcceptanceEvent {
  readonly kind: "accept";
  readonly id: string;
  readonly loanId: string;
  readonly householdId: string;
  readonly versionId: string;
  readonly previousVersionId: string | null;
  readonly previousAcceptanceEventId: string | null;
  readonly recordedAtIso: string;
  readonly continuityDecision: MortgageEvidenceContinuityDecision;
  readonly acceptanceScope: MortgageEvidenceAcceptanceScope;
  readonly retainedSeparately?: true;
}

export interface MortgageEvidenceUndoEvent {
  readonly kind: "undo";
  readonly id: string;
  readonly loanId: string;
  readonly householdId: string;
  readonly targetAcceptanceEventId: string;
  readonly restoredVersionId: string | null;
  readonly restoredAcceptanceEventId: string | null;
  readonly recordedAtIso: string;
}

export interface MortgageEvidencePeriodReconciliationEvent {
  readonly kind: "period-reconciled";
  readonly id: string;
  readonly loanId: string;
  readonly householdId: string;
  readonly sourceVersionId: string;
  readonly schedulePeriodKey: string;
  readonly changeRevision: string;
  readonly recordedAtIso: string;
}

export interface MortgageEvidencePeriodReconciliationCandidate {
  readonly schedulePeriodKey: string;
  readonly sourceVersionId: string;
  readonly changeRevision: string;
}

export interface MortgageEvidencePeriodReconciliationRequest
  extends MortgageEvidencePeriodReconciliationCandidate {
  readonly loanId: string;
}

export type MortgageEvidenceUndoConflict =
  | {
      readonly kind: "loan-change";
      readonly eventId: string;
      readonly effectiveDateIso: string;
    }
  | {
      readonly kind: "predecessor-invalid";
      readonly periodKeys: readonly string[];
    }
  | {
      readonly kind: "dependent-replacement";
      readonly loanId: string;
    };

export interface MortgageEvidenceUndoPreview {
  readonly previewId: string;
  readonly loanId: string;
  readonly householdId: string;
  readonly selectedVersionId: string;
  readonly restoredVersionId: string | null;
  readonly documentRoles: readonly ("details" | "schedule")[];
  readonly schedulePeriodKeys: readonly string[];
  readonly conflicts: readonly MortgageEvidenceUndoConflict[];
  readonly linkedPayments: readonly {
    readonly decisionId: string;
    readonly transactionId: string;
    readonly accountId: string;
    readonly accountName: string;
    readonly periodStartIso: string;
    readonly periodEndExclusiveIso: string;
    readonly bookedTransaction: {
      readonly bookedAtIso: string;
      readonly amountMinor: number;
      readonly currencyCode: string | null;
      readonly merchantRaw: string;
    } | null;
    readonly reversal: {
      readonly reversalOfDecisionId: string;
      readonly transactionId: string;
      readonly bookedTransaction: {
        readonly bookedAtIso: string;
        readonly amountMinor: number;
        readonly currencyCode: string | null;
        readonly merchantRaw: string;
      } | null;
    } | null;
  }[];
  readonly protectedRecordCounts: {
    readonly bookedTransactions: number;
    readonly accountCheckpoints: number;
  };
}

export interface MortgageBankRefreshComparison {
  readonly status: "comparable" | "no-comparable-overlap" | "identity-unavailable" | "identity-conflict";
  readonly unchangedPeriods: readonly string[];
  readonly changedPeriods: readonly {
    readonly period: string;
    readonly fields: readonly string[];
    readonly currencyCode: string;
    readonly values: readonly {
      readonly field: string;
      readonly previous: number | null;
      readonly current: number | null;
    }[];
  }[];
  readonly detailChanges?: readonly (
    | {
        readonly field: "nominalAnnualRateBasisPoints" | "effectiveAnnualRateBasisPoints";
        readonly previous: number | null;
        readonly current: number | null;
      }
    | {
        readonly field: "payoffDate";
        readonly previous: string | null;
        readonly current: string | null;
      }
  )[];
  readonly addedFutureCoverage: readonly string[];
  readonly expiredPriorCoverage: readonly string[];
  readonly missingFutureCoverage: readonly string[];
  readonly uncertainAnnualPeriods?: readonly string[];
  readonly granularityChanges: readonly {
    readonly year: number;
    readonly previous: "monthly" | "annual";
    readonly current: "monthly" | "annual";
  }[];
}

export type MortgageEvidenceLifecycleEvent =
  | MortgageEvidenceAcceptanceEvent
  | MortgageEvidenceUndoEvent
  | MortgageEvidencePeriodReconciliationEvent;

export type MortgageTermComparison =
  | {
      readonly field: "originalPrincipalMinor" | "remainingPrincipalMinor";
      readonly sourceLabel: string;
      readonly sourceValueMinor: number;
      readonly savedValueMinor: number;
      readonly currencyCode: string;
      readonly savedEffectiveDateIso?: string;
      readonly status: "matches" | "differs";
    }
  | {
      readonly field: "nominalAnnualRateBasisPoints" | "effectiveAnnualRateBasisPoints";
      readonly sourceLabel: string;
      readonly sourceValueBasisPoints: number;
      readonly savedValueBasisPoints: number;
      readonly status: "matches" | "differs";
    };

export type MortgageManualTermField =
  | "originalPrincipalMinor"
  | "nominalAnnualRateBasisPoints"
  | "effectiveAnnualRateBasisPoints";

export interface MortgageManualTermCorrection {
  readonly id: string;
  readonly householdId: string;
  readonly loanId: string;
  readonly field: MortgageManualTermField;
  readonly value: number;
  readonly decision: "manual" | "keep-manual" | "use-bank";
  readonly sourceVersionId: string | null;
  readonly recordedAtIso: string;
}

export type MortgageManualTermCorrectionInput =
  | {
      readonly loanId: string;
      readonly field: MortgageManualTermField;
      readonly expectedRevision: string;
      readonly decision: "manual";
      readonly value: number;
    }
  | {
      readonly loanId: string;
      readonly field: MortgageManualTermField;
      readonly expectedRevision: string;
      readonly decision: "keep-manual" | "use-bank";
      readonly sourceVersionId: string;
    };

export interface MortgageManualTerms {
  readonly loanId: string;
  readonly revision: string;
  readonly fields: Record<MortgageManualTermField, {
    readonly manualValue: number | null;
    readonly sourceValue: number | null;
    readonly sourceVersionId: string | null;
    readonly conflict: boolean;
  }>;
  readonly history: readonly MortgageManualTermCorrection[];
}

export interface MortgageSchedulePreviewIdentityDisplay {
  readonly maskedLoanReference: string | null;
  readonly maskedLoanReferenceValues: readonly string[];
  readonly maskedLoanPartReference: string | null;
  readonly maskedLoanPartReferenceValues: readonly string[];
  readonly currencyCode: string | null;
  readonly currencyValues: readonly string[];
  readonly conflicts: MortgageDocumentIdentityEvidence["conflicts"];
}

export interface MortgageSchedulePreviewDocument
  extends Omit<MortgageHtmlParseResult, "identityEvidence" | "scheduleRows"> {
  readonly identityDisplay: MortgageSchedulePreviewIdentityDisplay;
  readonly scheduleRows: readonly MortgageSchedulePreviewRow[];
}

export type MortgageBankImportReviewState =
  | "schedule-checks-passed"
  | "details-checks-passed"
  | "paired-schedule-checks-passed"
  | "review-required"
  | "source-date-conflict"
  | "invalid"
  | "unsupported"
  | "attachment-confirmation-required"
  | "identity-check-unavailable"
  | "identity-conflict";

export type MortgageImportTarget =
  | { readonly kind: "existing"; readonly loanId: string }
  | {
      readonly kind: "new-source-only";
      readonly label: string;
      readonly currencyCode: string;
      readonly propertyId?: string;
    };

export interface MortgageBankImportPreviewDocument {
  readonly role: Exclude<MortgageSourceRole, "unknown">;
  readonly parsedDocument: MortgageSchedulePreviewDocument;
}

export type MortgageImportPreviewTarget = MortgageImportTarget | { readonly kind: "unassigned" };

export interface MortgageImportMappingCandidate {
  readonly sourceIndex: number;
  readonly candidate: MortgageScheduleMappingCandidate;
}

export interface MortgageBankImportPreview {
  readonly previewId: string;
  readonly loanId: string | null;
  readonly target: MortgageImportPreviewTarget;
  readonly reviewState: MortgageBankImportReviewState;
  readonly sourceAsOfDateIso: string | null;
  readonly importedAtIso: string;
  readonly documents: readonly MortgageBankImportPreviewDocument[];
  readonly validation: MortgageScheduleValidationResult | null;
  readonly acceptedSchedulePeriodKeys: readonly string[];
  readonly excludedSchedulePeriodKeys: readonly string[];
  readonly missingSchedulePeriodKeys: readonly string[];
  readonly unidentifiedScheduleRowCount: number;
  readonly payoffConsistency: MortgagePayoffConsistency;
  readonly pairing: MortgageDocumentPairingResult | null;
  readonly attachment: MortgageDocumentPairingResult | null;
  readonly previousAcceptedVersionId: string | null;
  readonly continuityDecisionRequired: boolean;
  readonly refreshComparison: MortgageBankRefreshComparison | null;
  readonly identityReferenceDisclosure?: MortgageIdentityReferenceDisclosure;
  readonly termComparisons: readonly MortgageTermComparison[];
  readonly mappingCandidates?: readonly MortgageImportMappingCandidate[];
  readonly appliedMapping?: { readonly id: string; readonly variantName: string };
}

export interface MortgageEvidenceAcceptanceSummary {
  readonly id: string;
  readonly loanId: string;
  readonly versionNumber: number;
  readonly isActive: boolean;
  /** Source-period identities, not evidence that an obligation is payable or settled. */
  readonly monthlyObligationIdentities: readonly {
    readonly loanId: string;
    readonly year: number;
    readonly month: number;
  }[];
  readonly sourceAsOfDateIso: string | null;
  readonly importedAtIso: string;
  readonly documentRoles: readonly Exclude<MortgageSourceRole, "unknown">[];
  readonly attachment: MortgageDocumentPairingResult;
  readonly termDifferenceCount: number;
  readonly termDifferencesAcknowledged: boolean;
  readonly scheduleValidationStatus: MortgageScheduleValidationResult["status"] | null;
  readonly invalidatedSchedulePeriodKeys: readonly string[];
  readonly retiredSchedulePeriodKeys: readonly string[];
  readonly reconciliationCandidates: readonly MortgageEvidencePeriodReconciliationCandidate[];
}

export type MortgageDocumentPairingResult =
  | { readonly status: "verified"; readonly verification: "matching-identifiers" }
  | {
      readonly status: "confirmed";
      readonly verification: "explicit-user-attachment";
      readonly identityCheck?: "unavailable";
    }
  | { readonly status: "confirmation-required" }
  | { readonly status: "identity-check-unavailable" }
  | {
      readonly status: "conflict";
      readonly reason:
        | "loan-reference-mismatch"
        | "loan-part-mismatch"
        | "currency-mismatch"
        | "invalid-currency";
    };
