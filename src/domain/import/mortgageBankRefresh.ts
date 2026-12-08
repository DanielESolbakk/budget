import type {
  MortgageBankRefreshComparison,
  MortgageDetailFieldEvidence,
  MortgageEvidenceDocumentVersion,
  MortgageScheduleRowEvidence,
} from "../../shared/mortgageBankEvidence.js";
import { getMortgageScheduleDueDate } from "./rogalandMortgageHtml.js";

function semanticDocumentKey(document: MortgageEvidenceDocumentVersion): string | null {
  const parsed = document.parsedDocument;
  if (
    parsed.parseStatus !== "parsed" ||
    parsed.sourceDateEvidence.conflict ||
    (parsed.sourceDateEvidence.dateIso === null && parsed.sourceDateEvidence.sourceValues.length > 0) ||
    parsed.identityEvidence.conflicts.length > 0 ||
    parsed.detailsFields.some((field) =>
      field.field === "unsupportedProductType" ||
      ("amountMinor" in field && field.amountMinor === null) ||
      ("valueBasisPoints" in field && field.valueBasisPoints === null) ||
      ("dateIso" in field && field.dateIso === null) ||
      ("dayOfMonth" in field && field.dayOfMonth === null)
    ) ||
    parsed.scheduleRows.some((row) =>
      row.period.granularity === "unknown" ||
      row.principalMinor === null ||
      row.interestMinor === null ||
      row.paymentMinor === null ||
      row.projectedClosingBalanceMinor === null
    )
  ) {
    return null;
  }

  const details = parsed.detailsFields.map((field) => {
    if ("amountMinor" in field) return { field: field.field, value: field.amountMinor };
    if ("valueBasisPoints" in field) return { field: field.field, value: field.valueBasisPoints };
    if ("dateIso" in field) return { field: field.field, value: field.dateIso };
    if ("dayOfMonth" in field) return { field: field.field, value: field.dayOfMonth };
    return { field: field.field, value: field.sourceValue };
  }).map((field) => JSON.stringify(field)).sort();
  const opening = parsed.openingBalanceEvidence;
  return JSON.stringify({
    role: document.role,
    parserVersion: document.parserVersion,
    parserLimits: document.parserLimits,
    sourceDate: parsed.sourceDateEvidence.dateIso,
    currency: parsed.identityEvidence.currencyCode,
    fingerprint: document.identityFingerprint ?? null,
    details,
    opening: opening === null ? null : {
      amountMinor: opening.amountMinor,
      beforePeriod: opening.beforePeriod,
      sourceKind: opening.sourceKind,
    },
    rows: parsed.scheduleRows.map((row) => ({
      period: row.period,
      dueDateIso: getMortgageScheduleDueDate(row),
      sourceFieldHeaderMapping: row.sourceFieldHeaderMapping ?? null,
      principalMinor: row.principalMinor,
      interestMinor: row.interestMinor,
      feeMinor: row.feeMinor,
      paymentMinor: row.paymentMinor,
      projectedClosingBalanceMinor: row.projectedClosingBalanceMinor,
    })),
  });
}

export function areMortgageEvidenceDocumentsEquivalent(
  left: MortgageEvidenceDocumentVersion,
  right: MortgageEvidenceDocumentVersion
): boolean {
  if (JSON.stringify(left) === JSON.stringify(right)) return true;
  const leftKey = semanticDocumentKey(left);
  return leftKey !== null && leftKey === semanticDocumentKey(right);
}

type MortgageBankRefreshRow = Pick<
  MortgageScheduleRowEvidence,
  | "period"
  | "principalMinor"
  | "interestMinor"
  | "feeMinor"
  | "paymentMinor"
  | "projectedClosingBalanceMinor"
>;

export interface MortgageBankRefreshSnapshot {
  readonly identity: {
    readonly householdId: string | null;
    readonly loanId: string | null;
    readonly loanReference: string | null;
    readonly loanPartReference: string | null;
    readonly currencyCode: string | null;
  };
  readonly sourceAsOfDateIso: string | null;
  readonly detailsFields: readonly MortgageDetailFieldEvidence[];
  readonly rows: readonly MortgageBankRefreshRow[];
}

type ComparableGranularity = "monthly" | "annual";
type ComparablePeriod = Exclude<MortgageScheduleRowEvidence["period"], { granularity: "unknown" }>;

const COMPARABLE_FIELDS = [
  "principalMinor",
  "interestMinor",
  "feeMinor",
  "paymentMinor",
  "projectedClosingBalanceMinor",
] as const satisfies readonly (keyof MortgageBankRefreshRow)[];

function normalizeIdentityValue(value: string): string {
  return value.trim().toUpperCase().replace(/\s+/g, "");
}

function isValidDateIso(value: string | null): value is string {
  if (value === null) return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (match === null) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day;
}

function comparablePeriod(period: MortgageScheduleRowEvidence["period"]): ComparablePeriod | null {
  if (period.granularity === "monthly") {
    return Number.isSafeInteger(period.year) &&
      period.year > 0 &&
      Number.isSafeInteger(period.month) &&
      period.month >= 1 &&
      period.month <= 12
      ? period
      : null;
  }
  if (period.granularity === "annual") {
    return Number.isSafeInteger(period.year) && period.year > 0 ? period : null;
  }
  return null;
}

function periodKey(period: ComparablePeriod): string {
  return period.granularity === "monthly"
    ? `${period.year}-${String(period.month).padStart(2, "0")}`
    : String(period.year);
}

function periodStartIso(period: ComparablePeriod): string {
  return period.granularity === "monthly"
    ? `${period.year}-${String(period.month).padStart(2, "0")}-01`
    : `${period.year}-01-01`;
}

function periodEndIso(period: ComparablePeriod): string {
  if (period.granularity === "annual") return `${period.year}-12-31`;
  const finalDay = new Date(Date.UTC(period.year, period.month, 0)).getUTCDate();
  return `${period.year}-${String(period.month).padStart(2, "0")}-${String(finalDay).padStart(2, "0")}`;
}

function isUsableIdentity(value: string | null): value is string {
  return value !== null && normalizeIdentityValue(value) !== "";
}

function compareDetails(
  previous: readonly MortgageDetailFieldEvidence[],
  candidate: readonly MortgageDetailFieldEvidence[]
): NonNullable<MortgageBankRefreshComparison["detailChanges"]> {
  const changes: NonNullable<MortgageBankRefreshComparison["detailChanges"]>[number][] = [];
  for (const field of ["nominalAnnualRateBasisPoints", "effectiveAnnualRateBasisPoints"] as const) {
    const value = (fields: readonly MortgageDetailFieldEvidence[]): number | null => {
      const values = new Set(fields.flatMap((entry) =>
        entry.field === field ? [entry.valueBasisPoints] : []
      ));
      return values.size === 1 ? [...values][0] ?? null : null;
    };
    const oldValue = value(previous);
    const newValue = value(candidate);
    if (oldValue !== newValue) changes.push({ field, previous: oldValue, current: newValue });
  }
  for (const field of ["paymentAmountMinor", "paymentDayOfMonth"] as const) {
    const value = (fields: readonly MortgageDetailFieldEvidence[]): number | null => {
      const matches = fields.filter((entry) => entry.field === field);
      if (matches.length !== 1) return null;
      const entry = matches[0]!;
      if (entry.field === "paymentAmountMinor") return entry.amountMinor;
      if (entry.field === "paymentDayOfMonth") return entry.dayOfMonth;
      return null;
    };
    const oldValue = value(previous);
    const newValue = value(candidate);
    if (oldValue !== newValue) changes.push({ field, previous: oldValue, current: newValue });
  }
  const payoff = (fields: readonly MortgageDetailFieldEvidence[]): string | null => {
    const values = new Set(fields.flatMap((entry) => entry.field === "payoffDate" ? [entry.dateIso] : []));
    return values.size === 1 ? [...values][0] ?? null : null;
  };
  const oldPayoff = payoff(previous);
  const newPayoff = payoff(candidate);
  if (oldPayoff !== newPayoff) {
    changes.push({ field: "payoffDate", previous: oldPayoff, current: newPayoff });
  }
  return changes;
}

function emptyComparison(
  status: MortgageBankRefreshComparison["status"]
): MortgageBankRefreshComparison {
  return {
    status,
    unchangedPeriods: [],
    changedPeriods: [],
    addedFutureCoverage: [],
    expiredPriorCoverage: [],
    missingFutureCoverage: [],
    granularityChanges: [],
  };
}

function getGranularityChanges(
  previousRows: ReadonlyMap<string, MortgageBankRefreshRow>,
  candidateRows: ReadonlyMap<string, MortgageBankRefreshRow>
): MortgageBankRefreshComparison["granularityChanges"] {
  const previousByYear = new Map<number, Set<ComparableGranularity>>();
  const candidateByYear = new Map<number, Set<ComparableGranularity>>();
  for (const [rowsByYear, rows] of [
    [previousByYear, previousRows],
    [candidateByYear, candidateRows],
  ] as const) {
    for (const row of rows.values()) {
      const period = comparablePeriod(row.period);
      if (period === null) continue;
      const granularities = rowsByYear.get(period.year) ?? new Set<ComparableGranularity>();
      granularities.add(period.granularity);
      rowsByYear.set(period.year, granularities);
    }
  }

  const changes: MortgageBankRefreshComparison["granularityChanges"][number][] = [];
  for (const [year, previousGranularities] of previousByYear) {
    const candidateGranularities = candidateByYear.get(year);
    if (candidateGranularities === undefined) continue;
    const previous = previousGranularities.has("monthly") ? "monthly" : "annual";
    const current = candidateGranularities.has("monthly") ? "monthly" : "annual";
    if (
      previous !== current &&
      ((previous === "monthly" && candidateGranularities.has("annual")) ||
        (previous === "annual" && candidateGranularities.has("monthly")))
    ) {
      changes.push({ year, previous, current });
    }
  }
  return changes.sort((left, right) => left.year - right.year);
}

export function compareMortgageBankRefreshSnapshots(
  previous: MortgageBankRefreshSnapshot,
  candidate: MortgageBankRefreshSnapshot
): MortgageBankRefreshComparison {
  const previousHouseholdId = previous.identity.householdId;
  const previousLoanId = previous.identity.loanId;
  const previousLoanReference = previous.identity.loanReference;
  const previousLoanPartReference = previous.identity.loanPartReference;
  const previousCurrencyCode = previous.identity.currencyCode;
  const candidateHouseholdId = candidate.identity.householdId;
  const candidateLoanId = candidate.identity.loanId;
  const candidateLoanReference = candidate.identity.loanReference;
  const candidateLoanPartReference = candidate.identity.loanPartReference;
  const candidateCurrencyCode = candidate.identity.currencyCode;
  if (
    !isUsableIdentity(previousHouseholdId) ||
    !isUsableIdentity(previousLoanId) ||
    !isUsableIdentity(previousLoanReference) ||
    !isUsableIdentity(previousCurrencyCode) ||
    !isUsableIdentity(candidateHouseholdId) ||
    !isUsableIdentity(candidateLoanId) ||
    !isUsableIdentity(candidateLoanReference) ||
    !isUsableIdentity(candidateCurrencyCode) ||
    !isValidDateIso(previous.sourceAsOfDateIso) ||
    !isValidDateIso(candidate.sourceAsOfDateIso)
  ) {
    return emptyComparison("identity-unavailable");
  }
  const previousHasLoanPart = isUsableIdentity(previousLoanPartReference);
  const candidateHasLoanPart = isUsableIdentity(candidateLoanPartReference);
  if (previousHasLoanPart !== candidateHasLoanPart) {
    return emptyComparison("identity-unavailable");
  }

  const identityMatches =
    normalizeIdentityValue(previousHouseholdId) === normalizeIdentityValue(candidateHouseholdId) &&
    normalizeIdentityValue(previousLoanId) === normalizeIdentityValue(candidateLoanId) &&
    normalizeIdentityValue(previousLoanReference) === normalizeIdentityValue(candidateLoanReference) &&
    (
      !isUsableIdentity(previousLoanPartReference) ||
      !isUsableIdentity(candidateLoanPartReference) ||
      normalizeIdentityValue(previousLoanPartReference) ===
        normalizeIdentityValue(candidateLoanPartReference)
    ) &&
    normalizeIdentityValue(previousCurrencyCode) === normalizeIdentityValue(candidateCurrencyCode);
  if (!identityMatches) return emptyComparison("identity-conflict");

  const previousRows = new Map<string, MortgageBankRefreshRow>();
  const candidateRows = new Map<string, MortgageBankRefreshRow>();
  for (const row of previous.rows) {
    const period = comparablePeriod(row.period);
    if (period !== null) previousRows.set(periodKey(period), row);
  }
  for (const row of candidate.rows) {
    const period = comparablePeriod(row.period);
    if (period !== null) candidateRows.set(periodKey(period), row);
  }

  const granularityChanges = getGranularityChanges(previousRows, candidateRows);
  const changedYears = new Set(granularityChanges.map(({ year }) => year));
  const unchangedPeriods: string[] = [];
  const changedPeriods: MortgageBankRefreshComparison["changedPeriods"][number][] = [];
  const addedFutureCoverage: string[] = [];
  const expiredPriorCoverage: string[] = [];
  const missingFutureCoverage: string[] = [];
  const uncertainAnnualPeriods: string[] = [];
  const candidateAsOf = candidate.sourceAsOfDateIso;

  for (const [period, previousRow] of previousRows) {
    const candidateRow = candidateRows.get(period);
    if (candidateRow !== undefined) {
      if (previousRow.period.granularity === "annual") {
        uncertainAnnualPeriods.push(period);
        continue;
      }
      const changedFields = COMPARABLE_FIELDS.filter(
        (field) => previousRow[field] !== candidateRow[field]
      );
      if (changedFields.length === 0) {
        unchangedPeriods.push(period);
      } else {
        changedPeriods.push({
          period,
          fields: changedFields,
          currencyCode: candidateCurrencyCode,
          values: changedFields.map((field) => ({
            field,
            previous: previousRow[field],
            current: candidateRow[field],
          })),
        });
      }
      continue;
    }

    const parsedPeriod = comparablePeriod(previousRow.period);
    if (parsedPeriod === null || changedYears.has(parsedPeriod.year)) continue;
    if (periodEndIso(parsedPeriod) < candidateAsOf) {
      expiredPriorCoverage.push(period);
    } else {
      missingFutureCoverage.push(period);
    }
  }

  for (const [period, candidateRow] of candidateRows) {
    if (previousRows.has(period)) continue;
    const parsedPeriod = comparablePeriod(candidateRow.period);
    if (
      parsedPeriod !== null &&
      !changedYears.has(parsedPeriod.year) &&
      periodStartIso(parsedPeriod) >= candidateAsOf
    ) {
      addedFutureCoverage.push(period);
    }
  }

  const sort = (values: string[]) => values.sort((left, right) => left.localeCompare(right));
  const hasComparableOverlap = unchangedPeriods.length > 0 || changedPeriods.length > 0;
  const detailChanges = compareDetails(previous.detailsFields, candidate.detailsFields);
  return {
    status: hasComparableOverlap ? "comparable" : "no-comparable-overlap",
    unchangedPeriods: sort(unchangedPeriods),
    changedPeriods: changedPeriods.sort((left, right) =>
      left.period.localeCompare(right.period)
    ),
    ...(detailChanges.length === 0 ? {} : { detailChanges }),
    addedFutureCoverage: sort(addedFutureCoverage),
    expiredPriorCoverage: sort(expiredPriorCoverage),
    missingFutureCoverage: sort(missingFutureCoverage),
    ...(uncertainAnnualPeriods.length === 0 ? {} : {
      uncertainAnnualPeriods: sort(uncertainAnnualPeriods),
    }),
    granularityChanges,
  };
}
