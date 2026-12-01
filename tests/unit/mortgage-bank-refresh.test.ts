import { describe, expect, it } from "vitest";
import {
  compareMortgageBankRefreshSnapshots,
  type MortgageBankRefreshSnapshot,
} from "../../src/domain/import/mortgageBankRefresh.js";
import { getMortgageEvidenceLifecycleState } from "../../src/domain/import/mortgageEvidenceLifecycle.js";
import type { MortgageEvidenceLifecycleEvent } from "../../src/shared/mortgageBankEvidence.js";

type MortgageBankRefreshRow = MortgageBankRefreshSnapshot["rows"][number];

function monthlyRow(
  year: number,
  month: number,
  values: Partial<Omit<MortgageBankRefreshRow, "period">> = {}
): MortgageBankRefreshRow {
  return {
    period: { granularity: "monthly", year, month },
    principalMinor: 1_000,
    interestMinor: 90,
    feeMinor: 10,
    paymentMinor: 1_100,
    projectedClosingBalanceMinor: 75_000,
    ...values,
  };
}

function annualRow(year: number): MortgageBankRefreshRow {
  return {
    period: { granularity: "annual", year },
    principalMinor: 12_000,
    interestMinor: 1_000,
    feeMinor: 120,
    paymentMinor: 13_120,
    projectedClosingBalanceMinor: 63_000,
  };
}

function snapshot(
  sourceAsOfDateIso: string,
  rows: readonly MortgageBankRefreshRow[]
): MortgageBankRefreshSnapshot {
  return {
    identity: {
      householdId: "household-synthetic",
      loanId: "loan-synthetic",
      loanReference: "part-1",
      currencyCode: "NOK",
    },
    sourceAsOfDateIso,
    rows,
  };
}

describe("mortgage bank refresh comparison", () => {
  it("keeps elapsed periods distinct from lost future coverage when comparable values agree", () => {
    const previous = snapshot("2026-01-01", [
      monthlyRow(2026, 1),
      monthlyRow(2027, 1),
      monthlyRow(2028, 1),
      monthlyRow(2028, 3),
    ]);
    const candidate = snapshot("2028-01-01", [
      monthlyRow(2028, 1),
      monthlyRow(2028, 2),
    ]);

    expect(compareMortgageBankRefreshSnapshots(previous, candidate)).toEqual({
      status: "comparable",
      unchangedPeriods: ["2028-01"],
      changedPeriods: [],
      addedFutureCoverage: ["2028-02"],
      expiredPriorCoverage: ["2026-01", "2027-01"],
      missingFutureCoverage: ["2028-03"],
      granularityChanges: [],
    });
  });

  describe("mortgage evidence lifecycle", () => {
    it("restores the previous selected version on undo without toggling on a repeat", () => {
      const acceptA: MortgageEvidenceLifecycleEvent = {
        kind: "accept",
        id: "accept-a",
        loanId: "loan-a",
        householdId: "household-a",
        versionId: "version-a",
        previousVersionId: null,
        previousAcceptanceEventId: null,
        recordedAtIso: "2028-01-01T09:00:00.000Z",
        continuityDecision: { kind: "new-baseline" },
        acceptanceScope: {
          documentRoles: ["schedule"],
          schedulePeriodKeys: ["monthly:2028-01"],
        },
      };
      const acceptB: MortgageEvidenceLifecycleEvent = {
        ...acceptA,
        id: "accept-b",
        versionId: "version-b",
        previousVersionId: "version-a",
        previousAcceptanceEventId: acceptA.id,
        recordedAtIso: "2028-02-01T09:00:00.000Z",
        continuityDecision: { kind: "same-loan" },
      };
      const undoB: MortgageEvidenceLifecycleEvent = {
        kind: "undo",
        id: "undo-b",
        loanId: "loan-a",
        householdId: "household-a",
        targetAcceptanceEventId: acceptB.id,
        restoredVersionId: "version-a",
        restoredAcceptanceEventId: acceptA.id,
        recordedAtIso: "2028-02-02T09:00:00.000Z",
      };

      expect(getMortgageEvidenceLifecycleState([acceptA, acceptB, undoB], "loan-a")).toEqual({
        selectedVersionId: "version-a",
        activeAcceptanceEventId: acceptA.id,
        undoneAcceptanceEventIds: [acceptB.id],
      });
      expect(getMortgageEvidenceLifecycleState([
        acceptA,
        acceptB,
        undoB,
        { ...undoB, id: "repeat-undo-b", recordedAtIso: "2028-02-03T09:00:00.000Z" },
      ], "loan-a")).toEqual({
        selectedVersionId: "version-a",
        activeAcceptanceEventId: acceptA.id,
        undoneAcceptanceEventIds: [acceptB.id],
      });
    });
  });

  it("reports a changed field for an otherwise comparable monthly period", () => {
    const previous = snapshot("2028-01-01", [monthlyRow(2028, 1)]);
    const candidate = snapshot("2028-01-01", [
      monthlyRow(2028, 1, { paymentMinor: 1_200 }),
    ]);

    expect(compareMortgageBankRefreshSnapshots(previous, candidate)).toEqual({
      status: "comparable",
      unchangedPeriods: [],
      changedPeriods: [{ period: "2028-01", fields: ["paymentMinor"] }],
      addedFutureCoverage: [],
      expiredPriorCoverage: [],
      missingFutureCoverage: [],
      granularityChanges: [],
    });
  });

  it("reports a granularity change instead of treating annual and monthly rows as raw deltas", () => {
    const previous = snapshot("2028-01-01", [
      monthlyRow(2028, 1),
      monthlyRow(2028, 2),
    ]);
    const candidate = snapshot("2028-01-01", [annualRow(2028)]);

    expect(compareMortgageBankRefreshSnapshots(previous, candidate)).toEqual({
      status: "no-comparable-overlap",
      unchangedPeriods: [],
      changedPeriods: [],
      addedFutureCoverage: [],
      expiredPriorCoverage: [],
      missingFutureCoverage: [],
      granularityChanges: [{ year: 2028, previous: "monthly", current: "annual" }],
    });
  });

  it("blocks comparison when confirmed loan identity or currency differs", () => {
    const previous = snapshot("2028-01-01", [monthlyRow(2028, 1)]);
    const candidate = {
      ...snapshot("2028-01-01", [monthlyRow(2028, 1)]),
      identity: {
        householdId: "household-synthetic",
        loanId: "loan-synthetic",
        loanReference: "part-2",
        currencyCode: "NOK",
      },
    };

    expect(compareMortgageBankRefreshSnapshots(previous, candidate)).toEqual({
      status: "identity-conflict",
      unchangedPeriods: [],
      changedPeriods: [],
      addedFutureCoverage: [],
      expiredPriorCoverage: [],
      missingFutureCoverage: [],
      granularityChanges: [],
    });
  });

  it("does not classify coverage using an impossible source date", () => {
    const previous = snapshot("2028-01-01", [monthlyRow(2028, 1)]);
    const candidate = snapshot("2028-02-30", [monthlyRow(2028, 1)]);

    expect(compareMortgageBankRefreshSnapshots(previous, candidate)).toEqual({
      status: "identity-unavailable",
      unchangedPeriods: [],
      changedPeriods: [],
      addedFutureCoverage: [],
      expiredPriorCoverage: [],
      missingFutureCoverage: [],
      granularityChanges: [],
    });
  });
});
