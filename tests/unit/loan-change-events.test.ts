import { describe, expect, it } from "vitest";
import {
  getEffectiveLoanChangeRecords,
  getLoanChangeAffectedPeriodIndices,
  validateLoanChangeCorrectionInput,
  validateLoanChangeInput,
} from "../../src/domain/loanChangeEvents.js";
import type { LoanChangeHistoryEntry, LoanChangeRecord } from "../../src/domain/types.js";

const originalRateChange = {
  id: "change-original",
  loanId: "loan-a",
  householdId: "household-a",
  effectiveDateIso: "2028-04-01",
  recordedAtIso: "2028-03-20T09:00:00.000Z",
  change: { kind: "rate-change", annualInterestRateBasisPoints: 450 },
} satisfies LoanChangeRecord;

describe("loan change events", () => {
  it.each([
    [
      "rate-change",
      { kind: "rate-change", annualInterestRateBasisPoints: 525 },
    ],
    [
      "extra-repayment",
      { kind: "extra-repayment", amountMinor: 25_000 },
    ],
    [
      "refinancing with unknown replacement and settlement",
      { kind: "refinancing", replacementLoanId: null, settlementAmountMinor: null },
    ],
    [
      "early-payoff with unknown amount",
      { kind: "early-payoff", payoffAmountMinor: null },
    ],
  ] as const)("validates %s without inventing unknown values", (_name, change) => {
    expect(validateLoanChangeInput({
      loanId: "loan-a",
      effectiveDateIso: "2028-04-01",
      change,
    })).toEqual({
      loanId: "loan-a",
      effectiveDateIso: "2028-04-01",
      change,
    });
  });

  it("validates effective-dated rate changes without rewriting their values", () => {
    expect(validateLoanChangeInput({
      loanId: " loan-a ",
      effectiveDateIso: "2028-04-01",
      change: { kind: "rate-change", annualInterestRateBasisPoints: 525 },
    })).toEqual({
      loanId: "loan-a",
      effectiveDateIso: "2028-04-01",
      change: { kind: "rate-change", annualInterestRateBasisPoints: 525 },
    });
  });

  it("rejects invalid effective dates, rates, and zero extra repayments", () => {
    expect(() => validateLoanChangeInput({
      loanId: "loan-a",
      effectiveDateIso: "2028-02-30",
      change: { kind: "rate-change", annualInterestRateBasisPoints: 525 },
    })).toThrow();

    expect(() => validateLoanChangeInput({
      loanId: "loan-a",
      effectiveDateIso: "2028-04-01",
      change: { kind: "rate-change", annualInterestRateBasisPoints: 10_001 },
    })).toThrow();

    expect(() => validateLoanChangeInput({
      loanId: "loan-a",
      effectiveDateIso: "2028-04-01",
      change: { kind: "extra-repayment", amountMinor: 0 },
    })).toThrow();
  });

  it("restores the superseded event when its correction is reversed", () => {
    const correction = {
      id: "change-correction",
      loanId: "loan-a",
      householdId: "household-a",
      effectiveDateIso: "2028-05-01",
      recordedAtIso: "2028-04-02T09:00:00.000Z",
      change: { kind: "rate-change", annualInterestRateBasisPoints: 525 },
      correction: { action: "supersede", targetEventId: originalRateChange.id },
    } satisfies LoanChangeRecord;
    const reversal = {
      id: "change-reversal",
      loanId: "loan-a",
      householdId: "household-a",
      recordedAtIso: "2028-04-03T09:00:00.000Z",
      correction: { action: "void", targetEventId: correction.id },
    } satisfies LoanChangeHistoryEntry;
    const history: LoanChangeHistoryEntry[] = [originalRateChange, correction, reversal];

    expect(getEffectiveLoanChangeRecords(history)).toEqual([originalRateChange]);
    expect(history).toEqual([originalRateChange, correction, reversal]);
  });

  it("uses a backdated correction to invalidate monthly and annual periods", () => {
    const correction = {
      ...originalRateChange,
      id: "change-correction",
      effectiveDateIso: "2028-01-15",
      recordedAtIso: "2028-04-02T09:00:00.000Z",
      change: { kind: "rate-change", annualInterestRateBasisPoints: 500 },
      correction: { action: "supersede", targetEventId: originalRateChange.id },
    } satisfies LoanChangeRecord;
    const [effectiveChange] = getEffectiveLoanChangeRecords([originalRateChange, correction]);
    if (effectiveChange === undefined) throw new Error("Expected an effective loan change.");

    expect(getLoanChangeAffectedPeriodIndices([
      { granularity: "monthly", year: 2028, month: 1 },
      { granularity: "monthly", year: 2028, month: 2 },
      { granularity: "annual", year: 2028 },
      { granularity: "monthly", year: 2029, month: 1 },
      { granularity: "unknown" },
    ], effectiveChange.effectiveDateIso)).toEqual({
      affectedPeriodIndices: [0, 1, 2, 3],
      uncertainPeriodIndices: [4],
    });
  });

  it("rejects corrections that target an event from another loan", () => {
    expect(() => validateLoanChangeCorrectionInput({
      action: "supersede",
      loanId: "loan-b",
      targetEventId: originalRateChange.id,
      effectiveDateIso: "2028-05-01",
      change: { kind: "rate-change", annualInterestRateBasisPoints: 525 },
    }, [originalRateChange])).toThrow();
  });

  it("marks every future or overlapping period affected and leaves unknown granularity uncertain", () => {
    expect(getLoanChangeAffectedPeriodIndices([
      { granularity: "monthly", year: 2028, month: 3 },
      { granularity: "monthly", year: 2028, month: 4 },
      { granularity: "annual", year: 2028 },
      { granularity: "monthly", year: 2028, month: 5 },
      { granularity: "unknown" },
    ], "2028-04-15")).toEqual({
      affectedPeriodIndices: [1, 2, 3],
      uncertainPeriodIndices: [4],
    });
  });
});
