import type {
  MortgageBankRefreshComparison,
  MortgageScheduleRowEvidence,
} from "../../shared/mortgageBankEvidence.js";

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
    readonly currencyCode: string | null;
  };
  readonly sourceAsOfDateIso: string | null;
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
  const previousCurrencyCode = previous.identity.currencyCode;
  const candidateHouseholdId = candidate.identity.householdId;
  const candidateLoanId = candidate.identity.loanId;
  const candidateLoanReference = candidate.identity.loanReference;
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

  const identityMatches =
    normalizeIdentityValue(previousHouseholdId) === normalizeIdentityValue(candidateHouseholdId) &&
    normalizeIdentityValue(previousLoanId) === normalizeIdentityValue(candidateLoanId) &&
    normalizeIdentityValue(previousLoanReference) === normalizeIdentityValue(candidateLoanReference) &&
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
  const candidateAsOf = candidate.sourceAsOfDateIso;

  for (const [period, previousRow] of previousRows) {
    const candidateRow = candidateRows.get(period);
    if (candidateRow !== undefined) {
      const changedFields = COMPARABLE_FIELDS.filter(
        (field) => previousRow[field] !== candidateRow[field]
      );
      if (changedFields.length === 0) {
        unchangedPeriods.push(period);
      } else {
        changedPeriods.push({ period, fields: changedFields });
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
  return {
    status: hasComparableOverlap ? "comparable" : "no-comparable-overlap",
    unchangedPeriods: sort(unchangedPeriods),
    changedPeriods: changedPeriods.sort((left, right) =>
      left.period.localeCompare(right.period)
    ),
    addedFutureCoverage: sort(addedFutureCoverage),
    expiredPriorCoverage: sort(expiredPriorCoverage),
    missingFutureCoverage: sort(missingFutureCoverage),
    granularityChanges,
  };
}
