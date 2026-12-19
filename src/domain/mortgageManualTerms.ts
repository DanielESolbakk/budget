import type { LoanRecord, SourceOnlyLoanRecord } from "./types.js";
import type {
  MortgageEvidenceVersion,
  MortgageManualTermCorrection,
  MortgageManualTermField,
  MortgageManualTerms,
} from "../shared/mortgageBankEvidence.js";

export const MORTGAGE_MANUAL_TERM_FIELDS: readonly MortgageManualTermField[] = [
  "originalPrincipalMinor",
  "nominalAnnualRateBasisPoints",
  "effectiveAnnualRateBasisPoints",
];

export function isMortgageManualTermField(value: unknown): value is MortgageManualTermField {
  return value === "originalPrincipalMinor" || value === "nominalAnnualRateBasisPoints" ||
    value === "effectiveAnnualRateBasisPoints";
}

export function validateMortgageManualTermValue(field: MortgageManualTermField, value: number): void {
  if (!Number.isSafeInteger(value) ||
      (field === "originalPrincipalMinor" ? value <= 0 : value < 0 || value > 10_000)) {
    throw new Error("Enter a valid mortgage term value.");
  }
}

export function mortgageSourceTermValue(
  version: MortgageEvidenceVersion,
  field: MortgageManualTermField,
  currencyCode: string
): number | null {
  const values = version.documents.flatMap((document) => {
    const identity = document.parsedDocument.identityEvidence;
    const confirmedMissingCurrency = identity.currencyCode === null &&
      identity.currencyValues.length === 0 &&
      !identity.conflicts.includes("currency-mismatch") &&
      version.attachment.status === "confirmed";
    if (document.role !== "details" ||
        (field === "originalPrincipalMinor" &&
          identity.currencyCode !== currencyCode && !confirmedMissingCurrency)) return [];
    return document.parsedDocument.detailsFields.flatMap((evidence) => {
      if (evidence.field !== field) return [];
      if (evidence.field === "originalPrincipalMinor") {
        return [evidence.amountMinor];
      }
      if (evidence.field === "nominalAnnualRateBasisPoints" ||
          evidence.field === "effectiveAnnualRateBasisPoints") {
        return [evidence.valueBasisPoints];
      }
      return [];
    });
  });
  return values.length === 1 ? values[0] ?? null : null;
}

export function projectMortgageManualTerms(
  loan: LoanRecord | SourceOnlyLoanRecord,
  revision: string,
  history: readonly MortgageManualTermCorrection[],
  activeVersion: MortgageEvidenceVersion | undefined
): MortgageManualTerms {
  const ordered = [...history].sort((left, right) =>
    left.recordedAtIso.localeCompare(right.recordedAtIso) || left.id.localeCompare(right.id)
  );
  function projectField(field: MortgageManualTermField): MortgageManualTerms["fields"][MortgageManualTermField] {
    const latest = ordered.filter((event) => event.field === field).at(-1);
    const baseline = "principalMinor" in loan
      ? field === "originalPrincipalMinor" ? loan.principalMinor
        : field === "nominalAnnualRateBasisPoints" ? loan.annualInterestRateBasisPoints : null
      : null;
    const manualValue = latest?.value ?? baseline;
    const sourceValue = activeVersion === undefined
      ? null
      : mortgageSourceTermValue(activeVersion, field, loan.currencyCode);
    const sourceVersionId = sourceValue === null ? null : activeVersion?.id ?? null;
    const conflict = manualValue !== null && sourceValue !== null && manualValue !== sourceValue;
    return {
      manualValue,
      sourceValue,
      sourceVersionId,
      conflict: conflict && !(latest?.decision === "keep-manual" &&
        latest.sourceVersionId === sourceVersionId),
    };
  }
  const fields: MortgageManualTerms["fields"] = {
    originalPrincipalMinor: projectField("originalPrincipalMinor"),
    nominalAnnualRateBasisPoints: projectField("nominalAnnualRateBasisPoints"),
    effectiveAnnualRateBasisPoints: projectField("effectiveAnnualRateBasisPoints"),
  };
  return { loanId: loan.id, revision, fields, history: ordered };
}
