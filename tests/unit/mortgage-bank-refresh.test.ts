import { describe, expect, it } from "vitest";
import {
  areMortgageEvidenceDocumentsEquivalent,
  compareMortgageBankRefreshSnapshots,
  type MortgageBankRefreshSnapshot,
} from "../../src/domain/import/mortgageBankRefresh.js";
import {
  getActiveMortgageReplacementEffectiveDates,
  getMortgageEvidenceLifecycleState,
} from "../../src/domain/import/mortgageEvidenceLifecycle.js";
import type { MortgageEvidenceLifecycleEvent } from "../../src/shared/mortgageBankEvidence.js";
import { parseRogalandMortgageHtml } from "../../src/domain/import/rogalandMortgageHtml.js";
import { PROVISIONAL_MORTGAGE_HTML_PARSE_LIMITS } from "../../src/shared/mortgageBankEvidence.js";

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
      loanPartReference: "1",
      currencyCode: "NOK",
    },
    sourceAsOfDateIso,
    detailsFields: [],
    rows,
  };
}

describe("mortgage bank refresh comparison", () => {
  it("does not collapse evidence produced by a different parser interpretation", () => {
    const parsedDocument = parseRogalandMortgageHtml(
      "<h1>Lånedetaljer</h1><dl><dt>Restgjeld</dt><dd>99 000,00</dd></dl>",
      PROVISIONAL_MORTGAGE_HTML_PARSE_LIMITS
    );
    const original = {
      role: "details" as const,
      sourceHashSha256: "a".repeat(64),
      parserVersion: "parser-1",
      parserLimits: PROVISIONAL_MORTGAGE_HTML_PARSE_LIMITS,
      parsedDocument,
    };
    expect(areMortgageEvidenceDocumentsEquivalent(original, {
      ...original,
      sourceHashSha256: "b".repeat(64),
      parserVersion: "parser-2",
    })).toBe(false);
  });

  it("does not collapse different mappings when the mapped values happen to match", () => {
    const source = `<h1>Nedbetalingsplan</h1><table>
      <tr><th>Termin</th><th>Avdrag</th><th>Renter</th><th>Gebyr</th>
      <th>Terminbeløp</th><th>Restgjeld</th></tr>
      <tr><td>Januar 2026</td><td>100,00</td><td>100,00</td><td>0,00</td>
      <td>200,00</td><td>900,00</td></tr></table>`;
    const mapping = {
      role: "schedule" as const,
      periodGrouping: "year-in-each-period" as const,
      sourceHeaders: ["Termin", "Avdrag", "Renter", "Gebyr", "Terminbeløp", "Restgjeld"],
      fieldHeaders: {
        period: "Termin", principal: "Avdrag", interest: "Renter",
        fee: "Gebyr", payment: "Terminbeløp", closingBalance: "Restgjeld",
      },
    };
    const original = {
      role: "schedule" as const,
      sourceHashSha256: "a".repeat(64),
      parserVersion: "parser-1",
      parserLimits: PROVISIONAL_MORTGAGE_HTML_PARSE_LIMITS,
      parsedDocument: parseRogalandMortgageHtml(source, PROVISIONAL_MORTGAGE_HTML_PARSE_LIMITS, mapping),
    };
    const remapped = parseRogalandMortgageHtml(source, PROVISIONAL_MORTGAGE_HTML_PARSE_LIMITS, {
      ...mapping,
      fieldHeaders: { ...mapping.fieldHeaders, principal: "Renter", interest: "Avdrag" },
    });
    expect(areMortgageEvidenceDocumentsEquivalent(original, {
      ...original,
      sourceHashSha256: "b".repeat(64),
      parsedDocument: remapped,
    })).toBe(false);
  });

  it("retains a new version when the lender changes an explicit payment due date", () => {
    const source = `<h1>Nedbetalingsplan</h1><table>
      <tr><th>Termin</th><th>Forfallsdato</th><th>Avdrag</th><th>Renter</th><th>Gebyr</th>
      <th>Terminbeløp</th><th>Restgjeld</th></tr>
      <tr><td>Januar 2026</td><td>29.01.2026</td><td>100,00</td><td>100,00</td><td>0,00</td>
      <td>200,00</td><td>900,00</td></tr></table>`;
    const document = (html: string, hash: string) => ({
      role: "schedule" as const,
      sourceHashSha256: hash.repeat(64),
      parserVersion: "parser-1",
      parserLimits: PROVISIONAL_MORTGAGE_HTML_PARSE_LIMITS,
      parsedDocument: parseRogalandMortgageHtml(html, PROVISIONAL_MORTGAGE_HTML_PARSE_LIMITS),
    });
    const original = document(source, "a");
    const changed = document(source.replace("29.01.2026", "30.01.2026"), "b");
    const sameDate = document(source.replace("29.01.2026", "2026-01-29"), "c");

    expect(areMortgageEvidenceDocumentsEquivalent(original, changed)).toBe(false);
    expect(areMortgageEvidenceDocumentsEquivalent(original, sameDate)).toBe(true);
  });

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
    it("inherits replacement retirement only through the selected same-loan chain", () => {
      const replacement: MortgageEvidenceLifecycleEvent = {
        kind: "accept", id: "accept-replacement", loanId: "replacement", householdId: "household-a",
        versionId: "version-1", previousVersionId: null, previousAcceptanceEventId: null,
        recordedAtIso: "2026-11-21T09:00:00.000Z",
        continuityDecision: {
          kind: "replacement", replacedLoanId: "original", effectiveDateIso: "2026-12-01",
        },
        acceptanceScope: { documentRoles: ["schedule"], schedulePeriodKeys: ["2026-12"] },
      };
      const refresh: MortgageEvidenceLifecycleEvent = {
        ...replacement, id: "accept-refresh", versionId: "version-2",
        previousVersionId: "version-1", previousAcceptanceEventId: replacement.id,
        recordedAtIso: "2026-11-22T09:00:00.000Z", continuityDecision: { kind: "same-loan" },
      };
      const newBaseline: MortgageEvidenceLifecycleEvent = {
        ...refresh, id: "accept-new-baseline", versionId: "version-3",
        previousVersionId: "version-2", previousAcceptanceEventId: refresh.id,
        recordedAtIso: "2026-11-23T09:00:00.000Z", continuityDecision: { kind: "new-baseline" },
      };
      const undoBaseline: MortgageEvidenceLifecycleEvent = {
        kind: "undo", id: "undo-new-baseline", loanId: "replacement", householdId: "household-a",
        targetAcceptanceEventId: newBaseline.id, restoredVersionId: "version-2",
        restoredAcceptanceEventId: refresh.id, recordedAtIso: "2026-11-24T09:00:00.000Z",
      };
      expect(getActiveMortgageReplacementEffectiveDates([replacement, refresh], "original"))
        .toEqual(["2026-12-01"]);
      expect(getActiveMortgageReplacementEffectiveDates([replacement, refresh, newBaseline], "original"))
        .toEqual([]);
      expect(getActiveMortgageReplacementEffectiveDates([replacement, refresh, newBaseline, undoBaseline], "original"))
        .toEqual(["2026-12-01"]);
    });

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

  it("shows previous and new values without inventing unknown schedule amounts", () => {
    const previous = snapshot("2028-01-01", [monthlyRow(2028, 1)]);
    const candidate = snapshot("2028-01-01", [
      monthlyRow(2028, 1, { paymentMinor: 1_200, feeMinor: null }),
    ]);

    expect(compareMortgageBankRefreshSnapshots(previous, candidate)).toEqual({
      status: "comparable",
      unchangedPeriods: [],
      changedPeriods: [{
        period: "2028-01",
        currencyCode: "NOK",
        fields: ["feeMinor", "paymentMinor"],
        values: [
          { field: "feeMinor", previous: 10, current: null },
          { field: "paymentMinor", previous: 1_100, current: 1_200 },
        ],
      }],
      addedFutureCoverage: [],
      expiredPriorCoverage: [],
      missingFutureCoverage: [],
      granularityChanges: [],
    });
  });

  it("compares bank rates and payoff dates, marking missing source values unknown", () => {
    const previous = {
      ...snapshot("2028-01-01", [monthlyRow(2028, 1)]),
      detailsFields: [
        { field: "nominalAnnualRateBasisPoints", sourceLabel: "Nominell rente", sourceValue: "5 %", valueBasisPoints: 500 },
        { field: "payoffDate", sourceLabel: "Nedbetalt dato", sourceValue: "2050-12-15", dateIso: "2050-12-15" },
      ] as const,
    };
    const candidate = {
      ...snapshot("2028-02-01", [monthlyRow(2028, 1)]),
      detailsFields: [
        { field: "nominalAnnualRateBasisPoints", sourceLabel: "Nominell rente", sourceValue: "5.25 %", valueBasisPoints: 525 },
      ] as const,
    };
    expect(compareMortgageBankRefreshSnapshots(previous, candidate)).toMatchObject({
      detailChanges: [
        { field: "nominalAnnualRateBasisPoints", previous: 500, current: 525 },
        { field: "payoffDate", previous: "2050-12-15", current: null },
      ],
    });
  });

  it("does not compare details across conflicting loan identities", () => {
    const previous = {
      ...snapshot("2028-01-01", [monthlyRow(2028, 1)]),
      detailsFields: [{
        field: "nominalAnnualRateBasisPoints", sourceLabel: "Nominell rente",
        sourceValue: "5 %", valueBasisPoints: 500,
      }] as const,
    };
    const candidate = {
      ...previous,
      identity: { ...previous.identity, currencyCode: "EUR" },
      detailsFields: [{
        field: "nominalAnnualRateBasisPoints", sourceLabel: "Nominell rente",
        sourceValue: "6 %", valueBasisPoints: 600,
      }] as const,
    };
    const result = compareMortgageBankRefreshSnapshots(previous, candidate);
    expect(result.status).toBe("identity-conflict");
    expect(result.detailChanges).toBeUndefined();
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

  it("does not compare annual totals when their covered intervals are unknown", () => {
    const previous = snapshot("2028-01-01", [annualRow(2028)]);
    const candidate = snapshot("2028-10-01", [{
      ...annualRow(2028),
      paymentMinor: 3_000,
    }]);

    expect(compareMortgageBankRefreshSnapshots(previous, candidate)).toMatchObject({
      status: "no-comparable-overlap",
      changedPeriods: [],
      unchangedPeriods: [],
      uncertainAnnualPeriods: ["2028"],
    });
  });

  it("compares monthly overlap while reporting an uncertain annual interval", () => {
    const previous = snapshot("2028-01-01", [annualRow(2028), monthlyRow(2028, 1)]);
    const candidate = snapshot("2028-10-01", [annualRow(2028), monthlyRow(2028, 1)]);

    expect(compareMortgageBankRefreshSnapshots(previous, candidate)).toMatchObject({
      status: "comparable",
      changedPeriods: [],
      unchangedPeriods: ["2028-01"],
      uncertainAnnualPeriods: ["2028"],
    });
  });

  it("reports missing future coverage without inventing payments when periods do not overlap", () => {
    const previous = snapshot("2026-01-01", [monthlyRow(2026, 1)]);
    const candidate = snapshot("2028-01-01", [monthlyRow(2028, 1)]);

    expect(compareMortgageBankRefreshSnapshots(previous, candidate)).toEqual({
      status: "no-comparable-overlap",
      unchangedPeriods: [],
      changedPeriods: [],
      addedFutureCoverage: ["2028-01"],
      expiredPriorCoverage: ["2026-01"],
      missingFutureCoverage: [],
      granularityChanges: [],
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
        loanPartReference: "1",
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

  it("blocks comparison when only the native currency differs", () => {
    const previous = snapshot("2028-01-01", [monthlyRow(2028, 1)]);
    const candidate = {
      ...snapshot("2028-01-01", [monthlyRow(2028, 1)]),
      identity: {
        ...previous.identity,
        currencyCode: "EUR",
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

  it("requires a reviewed baseline when part identity is present on only one snapshot", () => {
    const previous = snapshot("2028-01-01", [monthlyRow(2028, 1)]);
    const candidate = {
      ...snapshot("2028-01-01", [monthlyRow(2028, 1)]),
      identity: {
        ...previous.identity,
        loanPartReference: null,
      },
    };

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

  it("requires a new baseline when the confirmed loan part changes", () => {
    const previous = snapshot("2028-01-01", [monthlyRow(2028, 1)]);
    const candidate = {
      ...snapshot("2028-02-01", [monthlyRow(2028, 1)]),
      identity: {
        ...previous.identity,
        loanPartReference: "2",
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
