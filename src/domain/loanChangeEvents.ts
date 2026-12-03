import { isIsoCalendarDate } from "./date/calendarDate.js";
import type {
  LoanChangeCorrectionInput,
  LoanChangeDetails,
  LoanChangeHistoryEntry,
  LoanChangeInput,
  LoanChangeRecord,
} from "./types.js";
import type { MortgageSchedulePeriod } from "../shared/mortgageBankEvidence.js";

type LoanChangeValidationField =
  | "loanId"
  | "effectiveDateIso"
  | "change"
  | "targetEventId";

export class LoanChangeValidationError extends Error {
  constructor(
    readonly field: LoanChangeValidationField,
    message: string
  ) {
    super(message);
    this.name = "LoanChangeValidationError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isNullableNonNegativeMinorAmount(value: unknown): value is number | null {
  return value === null ||
    (typeof value === "number" && Number.isSafeInteger(value) && value >= 0);
}

function validateChangeDetails(
  value: unknown,
  loanId: string
): LoanChangeDetails {
  if (!isRecord(value)) {
    throw new LoanChangeValidationError("change", "Choose a supported real-world loan change.");
  }

  switch (value["kind"]) {
    case "rate-change": {
      const rate = value["annualInterestRateBasisPoints"];
      if (
        typeof rate !== "number" ||
        !Number.isSafeInteger(rate) ||
        rate < 0 ||
        rate > 10_000
      ) {
        throw new LoanChangeValidationError(
          "change",
          "Enter an annual rate from 0 to 100 percent."
        );
      }
      return { kind: "rate-change", annualInterestRateBasisPoints: rate };
    }
    case "extra-repayment": {
      const amountMinor = value["amountMinor"];
      if (
        typeof amountMinor !== "number" ||
        !Number.isSafeInteger(amountMinor) ||
        amountMinor <= 0
      ) {
        throw new LoanChangeValidationError(
          "change",
          "Enter a positive extra repayment amount."
        );
      }
      return { kind: "extra-repayment", amountMinor };
    }
    case "refinancing": {
      const replacementLoanId = value["replacementLoanId"];
      const settlementAmountMinor = value["settlementAmountMinor"];
      if (
        replacementLoanId !== null &&
        (!isNonEmptyString(replacementLoanId) || replacementLoanId.trim() === loanId)
      ) {
        throw new LoanChangeValidationError(
          "change",
          "Choose a different replacement loan or leave it unknown."
        );
      }
      if (!isNullableNonNegativeMinorAmount(settlementAmountMinor)) {
        throw new LoanChangeValidationError(
          "change",
          "Enter a non-negative settlement amount or leave it unknown."
        );
      }
      return {
        kind: "refinancing",
        replacementLoanId: replacementLoanId === null ? null : replacementLoanId.trim(),
        settlementAmountMinor,
      };
    }
    case "early-payoff": {
      const payoffAmountMinor = value["payoffAmountMinor"];
      if (!isNullableNonNegativeMinorAmount(payoffAmountMinor)) {
        throw new LoanChangeValidationError(
          "change",
          "Enter a non-negative payoff amount or leave it unknown."
        );
      }
      return { kind: "early-payoff", payoffAmountMinor };
    }
    default:
      throw new LoanChangeValidationError("change", "Choose a supported real-world loan change.");
  }
}

export function validateLoanChangeInput(input: unknown): LoanChangeInput {
  if (!isRecord(input)) {
    throw new LoanChangeValidationError("loanId", "Choose an existing loan.");
  }

  const loanId = input["loanId"];
  if (!isNonEmptyString(loanId)) {
    throw new LoanChangeValidationError("loanId", "Choose an existing loan.");
  }

  const effectiveDateIso = input["effectiveDateIso"];
  if (!isIsoCalendarDate(effectiveDateIso)) {
    throw new LoanChangeValidationError("effectiveDateIso", "Enter a valid effective date.");
  }

  return {
    loanId: loanId.trim(),
    effectiveDateIso,
    change: validateChangeDetails(input["change"], loanId.trim()),
  };
}

function isLoanChangeRecord(value: LoanChangeHistoryEntry): value is LoanChangeRecord & {
  change: LoanChangeDetails;
  effectiveDateIso: string;
} {
  return value.correction?.action !== "void";
}

export function getEffectiveLoanChangeRecords(
  history: readonly LoanChangeHistoryEntry[]
): LoanChangeRecord[] {
  const orderedHistory = [...history].sort((left, right) =>
    left.recordedAtIso.localeCompare(right.recordedAtIso) || left.id.localeCompare(right.id)
  );
  const recordsById = new Map(orderedHistory.map((record) => [record.id, record]));
  const active = new Map<string, LoanChangeRecord>();

  for (const record of orderedHistory) {
    const correction = record.correction;
    if (correction === undefined) {
      if (isLoanChangeRecord(record)) active.set(record.id, record);
      continue;
    }

    const target = active.get(correction.targetEventId);
    if (target === undefined) continue;
    active.delete(target.id);

    if (correction.action === "supersede") {
      if (isLoanChangeRecord(record)) active.set(record.id, record);
      continue;
    }

    if (target.correction?.action === "supersede") {
      const previous = recordsById.get(target.correction.targetEventId);
      if (previous !== undefined && isLoanChangeRecord(previous)) {
        active.set(previous.id, previous);
      }
    }
  }

  return [...active.values()].sort((left, right) =>
    left.effectiveDateIso.localeCompare(right.effectiveDateIso) ||
    left.recordedAtIso.localeCompare(right.recordedAtIso) ||
    left.id.localeCompare(right.id)
  );
}

export function validateLoanChangeCorrectionInput(
  input: unknown,
  history: readonly LoanChangeHistoryEntry[]
): LoanChangeCorrectionInput {
  if (!isRecord(input)) {
    throw new LoanChangeValidationError("targetEventId", "Choose a loan change to correct.");
  }

  const loanId = input["loanId"];
  if (!isNonEmptyString(loanId)) {
    throw new LoanChangeValidationError("loanId", "Choose an existing loan.");
  }
  const normalizedLoanId = loanId.trim();
  const targetEventId = input["targetEventId"];
  if (!isNonEmptyString(targetEventId)) {
    throw new LoanChangeValidationError("targetEventId", "Choose a loan change to correct.");
  }

  const target = getEffectiveLoanChangeRecords(history)
    .find((record) => record.id === targetEventId.trim());
  if (target === undefined || target.loanId !== normalizedLoanId) {
    throw new LoanChangeValidationError(
      "targetEventId",
      "Choose an active loan change for this loan."
    );
  }

  if (input["action"] === "void") {
    return {
      action: "void",
      loanId: normalizedLoanId,
      targetEventId: target.id,
    };
  }
  if (input["action"] !== "supersede") {
    throw new LoanChangeValidationError("targetEventId", "Choose a correction or reversal action.");
  }

  const validated = validateLoanChangeInput({
    loanId: normalizedLoanId,
    effectiveDateIso: input["effectiveDateIso"],
    change: input["change"],
  });
  return {
    action: "supersede",
    loanId: validated.loanId,
    targetEventId: target.id,
    effectiveDateIso: validated.effectiveDateIso,
    change: validated.change,
  };
}

function periodEndIso(period: MortgageSchedulePeriod): string | null {
  if (period.granularity === "unknown") return null;
  if (
    !Number.isSafeInteger(period.year) ||
    period.year < 1 ||
    period.year > 9999
  ) {
    return null;
  }
  if (period.granularity === "annual") return `${period.year}-12-31`;
  if (
    !Number.isSafeInteger(period.month) ||
    period.month < 1 ||
    period.month > 12
  ) {
    return null;
  }
  const finalDay = new Date(Date.UTC(period.year, period.month, 0)).getUTCDate();
  return `${period.year}-${String(period.month).padStart(2, "0")}-${String(finalDay).padStart(2, "0")}`;
}

export function getLoanChangeAffectedPeriodIndices(
  periods: readonly MortgageSchedulePeriod[],
  effectiveDateIso: string
): { affectedPeriodIndices: number[]; uncertainPeriodIndices: number[] } {
  if (!isIsoCalendarDate(effectiveDateIso)) {
    throw new LoanChangeValidationError("effectiveDateIso", "Enter a valid effective date.");
  }

  const affectedPeriodIndices: number[] = [];
  const uncertainPeriodIndices: number[] = [];
  periods.forEach((period, index) => {
    const endDateIso = periodEndIso(period);
    if (endDateIso === null) {
      uncertainPeriodIndices.push(index);
    } else if (endDateIso >= effectiveDateIso) {
      affectedPeriodIndices.push(index);
    }
  });
  return { affectedPeriodIndices, uncertainPeriodIndices };
}
