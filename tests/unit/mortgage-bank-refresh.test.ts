import { describe, expect, it } from "vitest";
import {
  areMortgageEvidenceDocumentsEquivalent,
  compareMortgageBankRefreshSnapshots,
  type MortgageBankRefreshSnapshot,
} from "../../src/domain/import/mortgageBankRefresh.js";
import {
  getActiveMortgageReplacementEffectiveDates,
  getInvalidatedMortgageSchedulePeriodKeys,
  getMortgageEvidenceLifecycleState,
  getMortgageSchedulePeriodReconciliationCandidates,
  getMortgageUndoConflicts,
} from "../../src/domain/import/mortgageEvidenceLifecycle.js";
import { getEffectiveLoanChangeRecords } from "../../src/domain/loanChangeEvents.js";
import type { LoanChangeHistoryEntry, LoanChangeRecord } from "../../src/domain/types.js";
import type {
  MortgageEvidenceAcceptanceEvent,
  MortgageEvidenceLifecycleEvent,
  MortgageEvidenceVersion,
} from "../../src/shared/mortgageBankEvidence.js";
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

describe("mortgage bank refresh and lifecycle", () => {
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

  describe("mortgage undo predecessor validity", () => {
    const rows = [
      { ...monthlyRow(2028, 3), periodLabel: "Mars 2028" },
      { ...monthlyRow(2028, 4), periodLabel: "April 2028" },
      { ...monthlyRow(2028, 5), periodLabel: "Mai 2028" },
      { ...annualRow(2028), periodLabel: "2028" },
    ].map((row) => ({
      ...row,
      sourceHeaders: ["Termin", "Terminbeløp"],
      sourceValues: [row.periodLabel, row.period.granularity === "annual" ? "131,20" : "11,00"],
      sourceYearGroupLabel: "2028",
    }));
    const versionA: MortgageEvidenceVersion = {
      id: "version-a",
      loanId: "loan-a",
      householdId: "household-a",
      versionNumber: 1,
      sourceAsOfDateIso: "2028-03-01",
      importedAtIso: "2028-03-02T09:00:00.000Z",
      documents: [{
        role: "schedule",
        sourceHashSha256: "a".repeat(64),
        parserVersion: "synthetic-parser",
        parserLimits: PROVISIONAL_MORTGAGE_HTML_PARSE_LIMITS,
        parsedDocument: {
          parseStatus: "parsed",
          role: "schedule",
          sourceDateEvidence: {
            dateIso: "2028-03-01", sourceLabels: ["Dato"], sourceValues: ["01.03.2028"], conflict: false,
          },
          detailsFields: [],
          identityEvidence: {
            loanReference: null, currencyCode: "NOK", loanReferenceValues: [], currencyValues: ["NOK"], conflicts: [],
          },
          openingBalanceEvidence: null,
          scheduleRows: rows,
        },
      }],
      pairing: null,
      attachment: { status: "confirmed", verification: "explicit-user-attachment" },
      termComparisons: [],
      termDifferencesAcknowledged: false,
      scheduleValidation: { status: "valid", issues: [] },
    };
    const acceptA: MortgageEvidenceAcceptanceEvent = {
      kind: "accept",
      id: "accept-a",
      loanId: "loan-a",
      householdId: "household-a",
      versionId: versionA.id,
      previousVersionId: null,
      previousAcceptanceEventId: null,
      recordedAtIso: "2028-03-02T09:00:00.000Z",
      continuityDecision: { kind: "new-baseline" },
      acceptanceScope: {
        documentRoles: ["schedule"],
        schedulePeriodKeys: ["2028-03", "2028-04", "2028-05", "2028"],
      },
    };
    const versionB: MortgageEvidenceVersion = {
      ...versionA, id: "version-b", versionNumber: 2, importedAtIso: "2028-03-10T09:00:00.000Z",
    };
    const acceptB: MortgageEvidenceAcceptanceEvent = {
      ...acceptA,
      id: "accept-b",
      versionId: versionB.id,
      previousVersionId: versionA.id,
      previousAcceptanceEventId: acceptA.id,
      recordedAtIso: "2028-03-10T09:00:00.000Z",
      continuityDecision: { kind: "same-loan" },
    };
    const undoB: MortgageEvidenceLifecycleEvent = {
      kind: "undo",
      id: "undo-b",
      loanId: "loan-a",
      householdId: "household-a",
      targetAcceptanceEventId: acceptB.id,
      restoredVersionId: versionA.id,
      restoredAcceptanceEventId: acceptA.id,
      recordedAtIso: "2028-06-10T09:00:00.000Z",
    };

    it.each([
      ["rate change", { kind: "rate-change", annualInterestRateBasisPoints: 525 }],
      ["extra repayment", { kind: "extra-repayment", amountMinor: 25_000 }],
    ] as const)("keeps earlier periods valid and reports undo conflicts after a later %s", (_name, change) => {
      const original: LoanChangeRecord = {
        id: "later-change", loanId: "loan-a", householdId: "household-a",
        effectiveDateIso: "2028-04-01", recordedAtIso: "2028-03-15T09:00:00.000Z", change,
      };
      const correction: LoanChangeRecord = {
        ...original,
        id: "corrected-change",
        effectiveDateIso: "2028-05-01",
        recordedAtIso: "2028-03-16T09:00:00.000Z",
        correction: { action: "supersede", targetEventId: original.id },
      };
      const sourceBefore = structuredClone(versionA.documents);
      expect(getInvalidatedMortgageSchedulePeriodKeys(versionA, acceptA, [original]))
        .toEqual(["2028", "2028-04", "2028-05"]);
      expect(getMortgageUndoConflicts(acceptB, [acceptA, acceptB], [versionA, versionB], [original]))
        .toEqual([
          { kind: "loan-change", eventId: "later-change", effectiveDateIso: "2028-04-01" },
          { kind: "predecessor-invalid", periodKeys: ["2028", "2028-04", "2028-05"] },
        ]);

      const history: LoanChangeHistoryEntry[] = [original, correction];
      const historyBefore = structuredClone(history);
      expect(getInvalidatedMortgageSchedulePeriodKeys(versionA, acceptA, getEffectiveLoanChangeRecords(history)))
        .toEqual(["2028", "2028-05"]);
      expect(getMortgageUndoConflicts(acceptB, [acceptA, acceptB], [versionA, versionB], history))
        .toEqual([
          { kind: "loan-change", eventId: "corrected-change", effectiveDateIso: "2028-05-01" },
          { kind: "predecessor-invalid", periodKeys: ["2028", "2028-05"] },
        ]);
      expect(history).toEqual(historyBefore);
      expect(versionA.documents).toEqual(sourceBefore);
    });

    it("retains both a repayment and corrected rate change when evaluating undo", () => {
      const rate: LoanChangeRecord = {
        id: "rate-change", loanId: "loan-a", householdId: "household-a",
        effectiveDateIso: "2028-04-01", recordedAtIso: "2028-03-15T09:00:00.000Z",
        change: { kind: "rate-change", annualInterestRateBasisPoints: 525 },
      };
      const repayment: LoanChangeRecord = {
        id: "extra-repayment", loanId: "loan-a", householdId: "household-a",
        effectiveDateIso: "2028-04-15", recordedAtIso: "2028-03-16T09:00:00.000Z",
        change: { kind: "extra-repayment", amountMinor: 25_000 },
      };
      const correction: LoanChangeRecord = {
        ...rate, id: "rate-correction", effectiveDateIso: "2028-05-01",
        recordedAtIso: "2028-03-17T09:00:00.000Z",
        change: { kind: "rate-change", annualInterestRateBasisPoints: 500 },
        correction: { action: "supersede", targetEventId: rate.id },
      };
      const changes: LoanChangeHistoryEntry[] = [rate, repayment, correction];
      const before = structuredClone(changes);
      const sourceBefore = structuredClone(versionA.documents);

      expect(getEffectiveLoanChangeRecords(changes)).toEqual([repayment, correction]);
      expect(getInvalidatedMortgageSchedulePeriodKeys(versionA, acceptA, getEffectiveLoanChangeRecords(changes)))
        .toEqual(["2028", "2028-04", "2028-05"]);
      expect(getMortgageUndoConflicts(acceptB, [acceptA, acceptB], [versionA, versionB], changes))
        .toEqual([
          { kind: "loan-change", eventId: "extra-repayment", effectiveDateIso: "2028-04-15" },
          { kind: "loan-change", eventId: "rate-correction", effectiveDateIso: "2028-05-01" },
          { kind: "predecessor-invalid", periodKeys: ["2028", "2028-04", "2028-05"] },
        ]);
      expect(changes).toEqual(before);
      expect(versionA.documents).toEqual(sourceBefore);

      const reversals: LoanChangeHistoryEntry[] = [
        {
          id: "void-correction", loanId: "loan-a", householdId: "household-a",
          recordedAtIso: "2028-03-18T09:00:00.000Z",
          correction: { action: "void", targetEventId: correction.id },
        },
        {
          id: "void-rate", loanId: "loan-a", householdId: "household-a",
          recordedAtIso: "2028-03-19T09:00:00.000Z",
          correction: { action: "void", targetEventId: rate.id },
        },
        {
          id: "void-repayment", loanId: "loan-a", householdId: "household-a",
          recordedAtIso: "2028-03-20T09:00:00.000Z",
          correction: { action: "void", targetEventId: repayment.id },
        },
      ];
      const resolvedHistory = [...changes, ...reversals];
      const resolvedBefore = structuredClone(resolvedHistory);
      expect(getEffectiveLoanChangeRecords(resolvedHistory)).toEqual([]);
      expect(getMortgageUndoConflicts(acceptB, [acceptA, acceptB], [versionA, versionB], resolvedHistory))
        .toEqual([]);
      expect(getMortgageEvidenceLifecycleState([acceptA, acceptB, undoB, {
        ...undoB, id: "repeat-undo", recordedAtIso: "2028-06-11T09:00:00.000Z",
      }], "loan-a")).toEqual({
        selectedVersionId: versionA.id,
        activeAcceptanceEventId: acceptA.id,
        undoneAcceptanceEventIds: [acceptB.id],
      });
      expect(resolvedHistory).toEqual(resolvedBefore);
    });

    it("requires a fresh conflict evaluation after a later change is reversed", () => {
      const reviewedA: MortgageEvidenceVersion = {
        ...versionA,
        sourceAsOfDateIso: "2028-06-01",
        importedAtIso: "2028-06-02T09:00:00.000Z",
        documents: versionA.documents.map((document) => ({
          ...document,
          parsedDocument: {
            ...document.parsedDocument,
            sourceDateEvidence: {
              dateIso: "2028-06-01", sourceLabels: ["Dato"], sourceValues: ["01.06.2028"], conflict: false,
            },
          },
        })),
      };
      const reviewedB: MortgageEvidenceVersion = {
        ...reviewedA, id: versionB.id, versionNumber: 2, importedAtIso: "2028-06-03T09:00:00.000Z",
      };
      const reviewedAcceptA: MortgageEvidenceAcceptanceEvent = {
        ...acceptA, recordedAtIso: "2028-06-02T09:00:00.000Z",
      };
      const reviewedAcceptB: MortgageEvidenceAcceptanceEvent = {
        ...acceptB, recordedAtIso: "2028-06-03T09:00:00.000Z",
      };
      const earlierChange: LoanChangeRecord = {
        id: "earlier-rate", loanId: "loan-a", householdId: "household-a",
        effectiveDateIso: "2028-04-01", recordedAtIso: "2028-04-02T09:00:00.000Z",
        change: { kind: "rate-change", annualInterestRateBasisPoints: 500 },
      };
      const candidates = getMortgageSchedulePeriodReconciliationCandidates(reviewedA, reviewedAcceptA, [earlierChange]);
      expect(candidates.map((candidate) => candidate.schedulePeriodKey)).toEqual(["2028", "2028-04", "2028-05"]);
      const reconciliations: MortgageEvidenceLifecycleEvent[] = candidates.map((candidate) => ({
        kind: "period-reconciled",
        id: `review-${candidate.schedulePeriodKey}`,
        loanId: "loan-a",
        householdId: "household-a",
        ...candidate,
        recordedAtIso: "2028-06-02T10:00:00.000Z",
      }));
      const laterChange: LoanChangeRecord = {
        id: "later-repayment", loanId: "loan-a", householdId: "household-a",
        effectiveDateIso: "2028-05-01", recordedAtIso: "2028-06-04T09:00:00.000Z",
        change: { kind: "extra-repayment", amountMinor: 25_000 },
      };
      const evidenceHistory = [reviewedAcceptA, ...reconciliations, reviewedAcceptB];
      expect(getMortgageUndoConflicts(
        reviewedAcceptB, evidenceHistory, [reviewedA, reviewedB], [earlierChange, laterChange]
      )).toEqual([
        { kind: "loan-change", eventId: "later-repayment", effectiveDateIso: "2028-05-01" },
        { kind: "predecessor-invalid", periodKeys: ["2028", "2028-05"] },
      ]);

      const reversal: LoanChangeHistoryEntry = {
        id: "void-later-repayment", loanId: "loan-a", householdId: "household-a",
        recordedAtIso: "2028-06-05T09:00:00.000Z",
        correction: { action: "void", targetEventId: laterChange.id },
      };
      const changes: LoanChangeHistoryEntry[] = [earlierChange, laterChange, reversal];
      const changesBefore = structuredClone(changes);
      expect(getMortgageUndoConflicts(reviewedAcceptB, evidenceHistory, [reviewedA, reviewedB], changes))
        .toEqual([]);
      expect(getEffectiveLoanChangeRecords(changes)).toEqual([earlierChange]);
      expect(getMortgageEvidenceLifecycleState([...evidenceHistory, undoB, {
        ...undoB, id: "repeat-undo", recordedAtIso: "2028-06-11T09:00:00.000Z",
      }], "loan-a")).toEqual({
        selectedVersionId: versionA.id,
        activeAcceptanceEventId: acceptA.id,
        undoneAcceptanceEventIds: [acceptB.id],
      });
      expect(changes).toEqual(changesBefore);
    });

    it("reports an invalid predecessor even when the change predates the newer acceptance", () => {
      const earlierChange: LoanChangeRecord = {
        id: "earlier-rate", loanId: "loan-a", householdId: "household-a",
        effectiveDateIso: "2028-04-01", recordedAtIso: "2028-03-05T09:00:00.000Z",
        change: { kind: "rate-change", annualInterestRateBasisPoints: 525 },
      };
      expect(getMortgageUndoConflicts(acceptB, [acceptA, acceptB], [versionA, versionB], [earlierChange]))
        .toEqual([{ kind: "predecessor-invalid", periodKeys: ["2028", "2028-04", "2028-05"] }]);
    });

    it("only invalidates periods included in the predecessor's accepted scope", () => {
      const partialAcceptance: MortgageEvidenceAcceptanceEvent = {
        ...acceptA,
        acceptanceScope: { documentRoles: ["schedule"], schedulePeriodKeys: ["2028-03", "2028-04"] },
      };
      const change: LoanChangeRecord = {
        id: "later-rate", loanId: "loan-a", householdId: "household-a",
        effectiveDateIso: "2028-04-01", recordedAtIso: "2028-03-15T09:00:00.000Z",
        change: { kind: "rate-change", annualInterestRateBasisPoints: 525 },
      };
      expect(getInvalidatedMortgageSchedulePeriodKeys(versionA, partialAcceptance, [change]))
        .toEqual(["2028-04"]);
      expect(getMortgageUndoConflicts(
        acceptB, [partialAcceptance, acceptB], [versionA, versionB], [change]
      )).toEqual([
        { kind: "loan-change", eventId: "later-rate", effectiveDateIso: "2028-04-01" },
        { kind: "predecessor-invalid", periodKeys: ["2028-04"] },
      ]);
    });

    it("rejects undo analysis when the predecessor evidence or acceptance is missing", () => {
      expect(() => getMortgageUndoConflicts(acceptB, [acceptA, acceptB], [versionB], []))
        .toThrow(/previous mortgage evidence and its acceptance/i);
      expect(() => getMortgageUndoConflicts(acceptB, [acceptB], [versionA, versionB], []))
        .toThrow(/previous mortgage evidence and its acceptance/i);
    });

    it("blocks undo while a successor replacement depends on it and clears the conflict after successor undo", () => {
      const replacement: MortgageEvidenceAcceptanceEvent = {
        ...acceptB,
        continuityDecision: {
          kind: "replacement", replacedLoanId: "original-loan", effectiveDateIso: "2028-04-01",
        },
      };
      const successor: MortgageEvidenceAcceptanceEvent = {
        ...acceptA,
        id: "accept-successor",
        loanId: "successor-loan",
        versionId: "successor-version",
        recordedAtIso: "2028-03-11T09:00:00.000Z",
        continuityDecision: {
          kind: "replacement", replacedLoanId: "loan-a", effectiveDateIso: "2028-05-01",
        },
      };
      const undoSuccessor: MortgageEvidenceLifecycleEvent = {
        kind: "undo", id: "undo-successor", loanId: "successor-loan", householdId: "household-a",
        targetAcceptanceEventId: successor.id, restoredVersionId: null, restoredAcceptanceEventId: null,
        recordedAtIso: "2028-03-12T09:00:00.000Z",
      };
      const history = [acceptA, replacement];

      expect(getMortgageUndoConflicts(replacement, history, [versionA, versionB], [], [], [
        ...history, successor,
      ])).toEqual([{ kind: "dependent-replacement", loanId: "successor-loan" }]);
      expect(getMortgageUndoConflicts(replacement, history, [versionA, versionB], [], [], [
        ...history, successor, undoSuccessor,
      ])).toEqual([]);
    });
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
