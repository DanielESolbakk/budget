import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { createLocalLedgerDatabase } from "../../src/app/backup/localLedgerSqlite.js";
import { createMortgageBankImportService } from "../../src/app/mortgageBankImportService.js";
import { createMortgageReconciliationService } from "../../src/app/mortgageReconciliationService.js";
import { queryHouseholdDashboardView } from "../../src/app/dashboardApi.js";
import { createLoanRegistry } from "../../src/app/loanRegistry.js";
import { createBackupSnapshot } from "../../src/app/backup/createBackupSnapshot.js";
import { restoreBackupSnapshot } from "../../src/app/backup/restoreBackupSnapshot.js";
import { exportLoanHistoryToFile } from "../../src/app/exportLoanHistory.js";
import {
  getInvalidatedMortgageSchedulePeriodKeys,
  getMortgageSchedulePeriodReconciliationCandidates,
  getRetiredMortgageSchedulePeriodKeys,
} from "../../src/domain/import/mortgageEvidenceLifecycle.js";

const scheduleHtml = `
  <h1>Nedbetalingsplan</h1>
  <dl><dt>Utskriftsdato</dt><dd>15.01.2026</dd><dt>Inngående saldo</dt><dd>100 000,00</dd>
    <dt>Lånenummer</dt><dd>loan-123</dd><dt>Lånevaluta</dt><dd>NOK</dd></dl>
  <table>
    <tr><th>Termin</th><th>Forfallsdato</th><th>Avdrag</th><th>Renter</th>
      <th>Gebyr</th><th>Terminbeløp</th><th>Restgjeld</th></tr>
    <tr><td>Januar 2026</td><td>29.01.2026</td><td>1 000,00</td>
      <td>90,00</td><td>10,00</td><td>1 100,00</td><td>99 000,00</td></tr>
  </table>
`;

describe("mortgage reconciliation", () => {
  it.each([
    { change: { kind: "early-payoff" as const, payoffAmountMinor: null }, legacy: false, unmarked: false },
    { change: { kind: "early-payoff" as const, payoffAmountMinor: null }, legacy: false, unmarked: true },
    { change: { kind: "early-payoff" as const, payoffAmountMinor: null }, legacy: true, unmarked: false },
    { change: { kind: "refinancing" as const, replacementLoanId: null, settlementAmountMinor: null }, legacy: false, unmarked: false },
    { change: { kind: "refinancing" as const, replacementLoanId: null, settlementAmountMinor: null }, legacy: true, unmarked: false },
  ])("retires future obligations after $change.kind while preserving earlier links (legacy: $legacy, unmarked: $unmarked)", async ({
    change, legacy, unmarked,
  }) => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-closure-"));
    const schedulePath = join(directory, "schedule.html");
    const schedule = scheduleHtml.replace("15.01.2026", "02.03.2026").replace("</table>", `
      <tr><td>Februar 2026</td><td>28.02.2026</td><td>1 000,00</td>
        <td>89,00</td><td>10,00</td><td>1 099,00</td><td>98 000,00</td></tr>
      <tr><td>Mars 2026</td><td>29.03.2026</td><td>1 000,00</td>
        <td>88,00</td><td>10,00</td><td>1 098,00</td><td>97 000,00</td></tr>
      </table>`);
    writeFileSync(schedulePath, schedule, "utf8");
    const database = createLocalLedgerDatabase({
      dbPath: join(directory, "ledger.sqlite"),
      seedData: {
        household: { id: "household-a", name: "Synthetic household", createdAtIso: "2026-01-01T00:00:00.000Z" },
        accounts: [{ id: "account-a", householdId: "household-a", name: "Current", currencyCode: "NOK" }],
        transactions: [{
          id: "payment-a", householdId: "household-a", accountId: "account-a",
          bookedAtIso: "2026-01-29", amountMinor: -110000, currencyCode: "NOK",
          merchantRaw: "Synthetic lender", sourceReference: "loan-123", sourceType: "manual",
        }, {
          id: "payment-february", householdId: "household-a", accountId: "account-a",
          bookedAtIso: "2026-02-28", amountMinor: -109900, currencyCode: "NOK",
          merchantRaw: "Synthetic lender", sourceReference: "loan-123", sourceType: "manual",
        }, {
          id: "payment-march", householdId: "household-a", accountId: "account-a",
          bookedAtIso: "2026-03-29", amountMinor: -109800, currencyCode: "NOK",
          merchantRaw: "Synthetic lender", sourceReference: "loan-123", sourceType: "manual",
        }],
        importJobs: [], monthlyCategoryTargets: [],
      },
    });
    try {
      database.saveAccountStatementCoveragePeriod({
        id: "coverage-a", accountId: "account-a", startDateIso: "2026-01-01",
        endDateIso: "2026-04-04", currencyCode: "NOK", sourceName: "Synthetic statement",
        sourceType: "manual", confirmed: true, confirmedAtIso: "2026-04-05T00:00:00.000Z",
      });
      const importer = createMortgageBankImportService(database, {
        now: () => new Date("2026-04-04T00:00:00.000Z"),
      });
      const preview = await importer.previewFiles({
        filePaths: [schedulePath],
        target: { kind: "new-source-only", label: "Synthetic loan", currencyCode: "NOK" },
        attachmentConfirmed: true,
      });
      const version = importer.acceptPreview(preview.previewId, true);
      const reconciliation = createMortgageReconciliationService(database);
      const context = { householdId: "household-a", loanId: version.loanId, accountId: "account-a" };
      let nextChangeId = 0;
      let changeTime = "2026-04-06T00:00:00.000Z";
      const loans = createLoanRegistry(database, {
        createId: () => `change-${++nextChangeId}`,
        now: () => new Date(changeTime),
      });
      const preexistingChange = loans.recordChange({
        loanId: version.loanId, effectiveDateIso: "2026-04-15",
        change: { kind: "rate-change", annualInterestRateBasisPoints: 525 },
      });
      changeTime = "2026-04-05T00:00:00.000Z";
      const januaryProposal = reconciliation.previewAutomaticMatches(context).matches
        .find((match) => match.transactionId === "payment-a");
      if (januaryProposal === undefined) throw new Error("Expected a January payment proposal.");
      let januaryDecision = reconciliation.confirmAutomaticMatch({ ...context, proposal: januaryProposal });
      if (legacy || unmarked) {
        const history = database.listMortgageEvidenceLifecycleEvents("household-a", version.loanId);
        const acceptance = history.find((event) => event.kind === "accept" && event.versionId === version.id);
        const row = database.listMortgageEvidenceVersions("household-a", version.loanId)[0]
          ?.documents.find((document) => document.role === "schedule")?.parsedDocument.scheduleRows[0];
        if (acceptance === undefined || row === undefined) throw new Error("Expected accepted schedule evidence.");
        const legacyRevision = createHash("sha256").update(JSON.stringify({
          versionId: version.id, acceptance, history,
          changes: database.listLoanChangeEvents("household-a", version.loanId), row, accountId: "account-a",
          coverage: database.listAccountStatementCoveragePeriods("account-a"), sourceValidity: "active",
        })).digest("hex");
        const obligationRevision = legacy ? legacyRevision : januaryDecision.obligationRevision.replace(/^v2:/, "");
        januaryDecision = { ...januaryDecision, obligationRevision };
        const rawDecision = new DatabaseSync(join(directory, "ledger.sqlite"));
        try {
          rawDecision.prepare("UPDATE mortgage_payment_decisions SET decision_json = ? WHERE id = ?")
            .run(JSON.stringify(januaryDecision), januaryDecision.id);
        } finally {
          rawDecision.close();
        }
      }
      expect(reconciliation.previewAutomaticMatches(context).associations)
        .toContainEqual(expect.objectContaining({ transactionId: "payment-a", status: "linked" }));
      const proposal = reconciliation.previewAutomaticMatches(context).matches
        .find((match) => match.transactionId === "payment-march");
      if (proposal === undefined) throw new Error("Expected a March payment proposal.");
      const decision = reconciliation.confirmAutomaticMatch({ ...context, proposal });
      const staleProposal = reconciliation.previewAutomaticMatches(context).matches
        .find((match) => match.transactionId === "payment-february");
      if (staleProposal === undefined) throw new Error("Expected a February payment proposal.");
      const recorded = loans.recordChange({
        loanId: version.loanId, effectiveDateIso: "2026-02-15", change,
      });
      expect(reconciliation.previewAutomaticMatches(context).associations)
        .toContainEqual(expect.objectContaining({ transactionId: "payment-a", status: "linked" }));
      expect(() => reconciliation.confirmAutomaticMatch({ ...context, proposal: staleProposal }))
        .toThrow(/evidence changed/i);
      const acceptance = database.listMortgageEvidenceLifecycleEvents("household-a", version.loanId)
        .find((event) => event.kind === "accept" && event.versionId === version.id);
      if (acceptance?.kind !== "accept") throw new Error("Expected an accepted bank plan.");
      const legacyCandidate = {
        schedulePeriodKey: "2026-02",
        sourceVersionId: version.id,
        changeRevision: JSON.stringify({
          sourceVersionId: version.id, acceptanceEventId: acceptance.id, schedulePeriodKey: "2026-02",
          changes: [{ id: recorded.id, effectiveDateIso: recorded.effectiveDateIso }],
          replacementEffectiveDateIsos: [],
        }),
      };
      const loanRevision = database.getMortgageEvidenceRevision(version.loanId, "household-a");
      if (loanRevision === null) throw new Error("Expected a mortgage evidence revision.");
      database.appendMortgageEvidencePeriodReconciliationEvent({
        kind: "period-reconciled", id: "legacy-review", householdId: "household-a",
        loanId: version.loanId, ...legacyCandidate, recordedAtIso: "2026-04-06T00:00:00.000Z",
      }, loanRevision, () => {});
      const summary = importer.listEvidenceSummaries().find((entry) => entry.id === version.id);
      expect(summary).toMatchObject({
        invalidatedSchedulePeriodKeys: ["2026-02"],
        retiredSchedulePeriodKeys: ["2026-03"],
        reconciliationCandidates: [],
        monthlyObligationIdentities: [{ loanId: version.loanId, year: 2026, month: 1 }],
      });
      expect(() => importer.reconcileInvalidatedPeriod({
        loanId: version.loanId, ...legacyCandidate,
      })).toThrow(/changed or is not eligible/i);
      const annualVersion = {
        ...version,
        documents: version.documents.map((document) => ({
          ...document,
          parsedDocument: {
            ...document.parsedDocument,
            scheduleRows: document.parsedDocument.scheduleRows.map((row, index) => ({
              ...row, period: { granularity: "annual" as const, year: 2025 + index },
            })),
          },
        })),
      };
      const annualAcceptance = {
        ...acceptance,
        acceptanceScope: { ...acceptance.acceptanceScope, schedulePeriodKeys: ["2025", "2026", "2027"] },
      };
      for (const [changes, replacements] of [
        [[recorded], []],
        [[], ["2026-02-15"]],
      ] as const) {
        expect(getInvalidatedMortgageSchedulePeriodKeys(annualVersion, annualAcceptance, changes, replacements))
          .toEqual(["2026"]);
        expect(getRetiredMortgageSchedulePeriodKeys(annualVersion, annualAcceptance, changes, replacements))
          .toEqual(["2027"]);
        expect(getMortgageSchedulePeriodReconciliationCandidates(
          annualVersion, annualAcceptance, changes, replacements
        )).toEqual([]);
      }
      expect(reconciliation.previewAutomaticMatches(context).cashEvents).toMatchObject([
        { periodStartIso: "2026-01-01", sourceValidity: "active" },
        { periodStartIso: "2026-02-01", sourceValidity: "invalidated" },
        {
          periodStartIso: "2026-03-01", sourceValidity: "superseded",
          settlement: { status: "needs-review", transactionIds: ["payment-march"] },
        },
      ]);
      expect(database.listMortgagePaymentDecisions("household-a")).toEqual([januaryDecision, decision]);
      expect(reconciliation.previewAutomaticMatches(context).matches)
        .not.toEqual(expect.arrayContaining([expect.objectContaining({ transactionId: "payment-march" })]));
      expect(database.getTransactionById("payment-a")).toMatchObject({
        bookedAtIso: "2026-01-29", amountMinor: -110000,
      });
      const snapshotPath = join(directory, "backup.json");
      createBackupSnapshot({ ...database.loadLedgerSnapshotData(), outputPath: snapshotPath });
      const restored = createLocalLedgerDatabase({ dbPath: join(directory, "restored.sqlite") });
      try {
        restored.replaceLedgerSnapshotData(restoreBackupSnapshot({ snapshotPath }));
        expect(createMortgageBankImportService(restored).listEvidenceSummaries()
          .find((entry) => entry.id === version.id)).toMatchObject({
          invalidatedSchedulePeriodKeys: ["2026-02"], retiredSchedulePeriodKeys: ["2026-03"],
        });
        expect(restored.listMortgagePaymentDecisions("household-a")).toEqual([januaryDecision, decision]);
        const restoredReconciliation = createMortgageReconciliationService(restored);
        const restoredAssociation = restoredReconciliation.previewAutomaticMatches(context).associations
          .find((entry) => entry.transactionId === "payment-a");
        expect(restoredAssociation).toMatchObject({
          status: legacy ? "needs-review" : "linked",
        });
        if (legacy) {
          if (restoredAssociation?.manualReviewProposal !== null &&
              restoredAssociation?.manualReviewProposal !== undefined) {
            restoredReconciliation.reconfirmManualPayment({
              ...context, decisionId: januaryDecision.id, proposal: restoredAssociation.manualReviewProposal,
            });
          } else if (restoredAssociation?.reviewProposal !== null &&
                     restoredAssociation?.reviewProposal !== undefined) {
            restoredReconciliation.reconfirmPayment({
              ...context, decisionId: januaryDecision.id, proposal: restoredAssociation.reviewProposal,
            });
          } else {
            throw new Error("Expected a review proposal for the restored legacy link.");
          }
        }
        expect(restoredReconciliation.previewAutomaticMatches(context).associations)
          .toContainEqual(expect.objectContaining({
            transactionId: "payment-a", status: "linked",
          }));
        createLoanRegistry(restored, {
          createId: () => "restored-rate-change",
          now: () => new Date("2026-04-07T00:00:00.000Z"),
        }).recordChange({
          loanId: version.loanId, effectiveDateIso: "2026-01-15",
          change: { kind: "rate-change", annualInterestRateBasisPoints: 550 },
        });
        const restoredImporter = createMortgageBankImportService(restored, {
          now: () => new Date("2026-04-08T00:00:00.000Z"),
        });
        const candidate = restoredImporter.listEvidenceSummaries()
          .find((entry) => entry.id === version.id)?.reconciliationCandidates
          .find((entry) => entry.schedulePeriodKey === "2026-01");
        if (candidate === undefined) throw new Error("Expected January reconciliation evidence.");
        restoredImporter.reconcileInvalidatedPeriod({ loanId: version.loanId, ...candidate });
        const restoredPreview = restoredReconciliation.previewAutomaticMatches(context);
        expect(restoredPreview.cashEvents[0]).toMatchObject({ sourceValidity: "active" });
        expect(restoredPreview.associations)
          .toContainEqual(expect.objectContaining({ transactionId: "payment-a", status: "needs-review" }));
        expect(restored.getTransactionById("payment-march")).toMatchObject({
          bookedAtIso: "2026-03-29", amountMinor: -109800,
        });
      } finally {
        restored.close();
      }
      const correction = loans.correctChange({
        action: "void", loanId: version.loanId, targetEventId: recorded.id,
      });
      expect(loans.listChanges(version.loanId)).toEqual([recorded, correction, preexistingChange]);
      expect(reconciliation.previewAutomaticMatches(context).associations)
        .toContainEqual(expect.objectContaining({ transactionId: "payment-a", status: "linked" }));
      const raw = new DatabaseSync(join(directory, "ledger.sqlite"));
      try {
        raw.prepare("UPDATE transactions SET merchant_raw = ? WHERE id = ?")
          .run("Corrected synthetic lender", "payment-a");
        expect(reconciliation.previewAutomaticMatches(context).associations)
          .toContainEqual(expect.objectContaining({ transactionId: "payment-a", status: "needs-review" }));
        raw.prepare("UPDATE transactions SET merchant_raw = ? WHERE id = ?")
          .run("Synthetic lender", "payment-a");
      } finally {
        raw.close();
      }
      expect(importer.listEvidenceSummaries().find((entry) => entry.id === version.id)).toMatchObject({
        invalidatedSchedulePeriodKeys: [], retiredSchedulePeriodKeys: [],
      });
      const laterChange = loans.recordChange({
        loanId: version.loanId, effectiveDateIso: "2026-02-15", change,
      });
      const earlierCorrection = loans.correctChange({
        action: "supersede", loanId: version.loanId, targetEventId: laterChange.id,
        effectiveDateIso: "2026-01-15", change,
      });
      loans.correctChange({ action: "void", loanId: version.loanId, targetEventId: earlierCorrection.id });
      expect(reconciliation.previewAutomaticMatches(context).associations)
        .toContainEqual(expect.objectContaining({ transactionId: "payment-a", status: "needs-review" }));
      loans.recordChange({
        loanId: version.loanId, effectiveDateIso: "2026-01-01", change,
      });
      database.saveAccountStatementCoveragePeriod({
        id: "coverage-a", accountId: "account-a", startDateIso: "2026-01-01",
        endDateIso: "2026-02-01", currencyCode: "NOK", sourceName: "Synthetic statement",
        sourceType: "manual", confirmed: true, confirmedAtIso: "2026-04-05T00:00:00.000Z",
      });
      const closedReview = reconciliation.previewAutomaticMatches(context);
      expect(closedReview.cashEvents.map((event) => event.sourceValidity))
        .toEqual(["superseded", "superseded", "superseded"]);
      expect(closedReview.matches).toEqual([]);
      expect.soft(closedReview.reasons).not.toContain("unresolved-match");
      expect.soft(closedReview.reasons).not.toContain("coverage-unknown");
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("classifies an older booked debit to a loan without inventing a bank period", () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-historical-"));
    const databasePath = join(directory, "ledger.sqlite");
    const snapshotPath = join(directory, "backup.json");
    let database = createLocalLedgerDatabase({
      dbPath: databasePath,
      seedData: {
        household: { id: "household-a", name: "Synthetic household", createdAtIso: "2026-01-01T00:00:00.000Z" },
        accounts: [{ id: "account-a", householdId: "household-a", name: "Current", currencyCode: "NOK" }],
        transactions: [
          {
            id: "older-payment", householdId: "household-a", accountId: "account-a",
            bookedAtIso: "2025-01-30", amountMinor: -105000, currencyCode: "NOK",
            merchantRaw: "Synthetic lender", sourceReference: "loan-123", sourceType: "manual",
          },
          {
            id: "related-payment", householdId: "household-a", accountId: "account-a",
            bookedAtIso: "2025-01-31", amountMinor: -103000, currencyCode: "NOK",
            merchantRaw: "Synthetic lender", sourceReference: "loan-123", sourceType: "manual",
          },
          {
            id: "unrelated-payment", householdId: "household-a", accountId: "account-a",
            bookedAtIso: "2025-01-31", amountMinor: -104000, currencyCode: "NOK",
            merchantRaw: "Other lender", sourceReference: "other-loan", sourceType: "manual",
          },
        ],
        importJobs: [],
        monthlyCategoryTargets: [],
      },
    });
    try {
      const loan = createLoanRegistry(database, { createId: () => "loan-a" }).create({
        label: "Synthetic loan", principalMinor: 10000000, annualInterestRateBasisPoints: 500,
        termMonths: 300, paymentAmountMinor: 110000, paymentFrequency: "monthly", currencyCode: "NOK",
      });
      const service = createMortgageReconciliationService(database);
      const context = { householdId: "household-a", loanId: loan.id, accountId: "account-a", yearMonth: "2025-01" };
      expect(service).toHaveProperty("previewHistoricalPayments");
      const preview = service.previewHistoricalPayments(context);
      expect(preview.candidates[0]).toMatchObject({
        transactionId: "older-payment", bookedDateIso: "2025-01-30",
        amountMinor: -105000, currencyCode: "NOK",
      });
      const before = database.getTransactionById("older-payment");
      const decision = service.confirmHistoricalPayment({ ...context, candidate: preview.candidates[0]! });
      expect(decision).toMatchObject({
        action: "confirm", loanId: loan.id, transactionId: "older-payment",
      });
      expect(decision).not.toHaveProperty("periodStartIso");
      expect(database.getTransactionById("older-payment")).toEqual(before);
      const afterLink = service.previewHistoricalPayments(context);
      expect(afterLink.candidates).toEqual(expect.arrayContaining([
        expect.objectContaining({ transactionId: "related-payment", referenceMatchesLinkedPayment: true }),
        expect.objectContaining({ transactionId: "unrelated-payment", referenceMatchesLinkedPayment: false }),
      ]));
      expect(JSON.stringify(afterLink)).not.toContain("loan-123");
      expect(() => service.confirmHistoricalPayment({ ...context, candidate: preview.candidates[0]! }))
        .toThrow(/review|linked/i);
      const exportPath = join(directory, "loan-history.json");
      exportLoanHistoryToFile(database, exportPath);
      const exported: unknown = JSON.parse(readFileSync(exportPath, "utf8"));
      expect(exported).toMatchObject({ mortgageHistoricalPaymentDecisions: [decision] });
      expect(exported).not.toHaveProperty("transactions");
      createBackupSnapshot({ ...database.loadLedgerSnapshotData(), outputPath: snapshotPath });
      database.close();
      database = createLocalLedgerDatabase({ dbPath: databasePath });
      expect(restoreBackupSnapshot({ snapshotPath }).mortgageHistoricalPaymentDecisions).toEqual([decision]);
      const restarted = createMortgageReconciliationService(database);
      expect(restarted.previewHistoricalPayments(context))
        .toMatchObject({ associations: [{ transactionId: "older-payment", status: "linked" }] });
      expect(database.getTransactionById("older-payment")).toEqual(before);
      const related = restarted.previewHistoricalPayments(context).candidates
        .find((candidate) => candidate.transactionId === "related-payment");
      if (related === undefined) throw new Error("Expected a related historical payment.");
      expect(related.referenceMatchesLinkedPayment).toBe(true);
      restarted.unlinkHistoricalPayment({ householdId: "household-a", loanId: loan.id, decisionId: decision.id });
      expect(() => restarted.confirmHistoricalPayment({ ...context, candidate: related })).toThrow(/changed/i);
      expect(restarted.previewHistoricalPayments(context).candidates)
        .toEqual(expect.arrayContaining([
          expect.objectContaining({ transactionId: "related-payment", referenceMatchesLinkedPayment: false }),
        ]));
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("offers ambiguous booked debits for review without proposing an automatic match", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-manual-candidates-"));
    const schedulePath = join(directory, "schedule.html");
    writeFileSync(schedulePath, scheduleHtml, "utf8");
    let database = createLocalLedgerDatabase({
      dbPath: join(directory, "ledger.sqlite"),
      seedData: {
        household: { id: "household-a", name: "Synthetic household", createdAtIso: "2026-01-01T00:00:00.000Z" },
        accounts: [
          { id: "account-a", householdId: "household-a", name: "Current", currencyCode: "NOK" },
          { id: "account-b", householdId: "household-a", name: "Other", currencyCode: "NOK" },
        ],
        transactions: [
          {
            id: "payment-a", householdId: "household-a", accountId: "account-a",
            bookedAtIso: "2026-01-29", amountMinor: -110000, currencyCode: "NOK",
            merchantRaw: "Synthetic lender", sourceType: "manual",
          },
          {
            id: "payment-b", householdId: "household-a", accountId: "account-a",
            bookedAtIso: "2026-02-01", amountMinor: -110000, currencyCode: "NOK",
            merchantRaw: "Synthetic lender", sourceType: "manual",
          },
          {
            id: "other-account", householdId: "household-a", accountId: "account-b",
            bookedAtIso: "2026-01-29", amountMinor: -110000, currencyCode: "NOK",
            merchantRaw: "Other account", sourceType: "manual",
          },
          {
            id: "other-currency", householdId: "household-a", accountId: "account-a",
            bookedAtIso: "2026-01-29", amountMinor: -110000, currencyCode: "EUR",
            merchantRaw: "Other currency", sourceType: "manual",
          },
          {
            id: "other-reference", householdId: "household-a", accountId: "account-a",
            bookedAtIso: "2026-01-29", amountMinor: -110000, currencyCode: "NOK",
            merchantRaw: "Other loan", sourceReference: "other-loan", sourceType: "manual",
          },
          {
            id: "outside-window", householdId: "household-a", accountId: "account-a",
            bookedAtIso: "2026-02-02", amountMinor: -110000, currencyCode: "NOK",
            merchantRaw: "Outside window", sourceType: "manual",
          },
        ],
        importJobs: [],
        monthlyCategoryTargets: [],
      },
    });
    try {
      let nextId = 0;
      const importer = createMortgageBankImportService(database, {
        createId: () => `mortgage-${++nextId}`,
        now: () => new Date("2026-02-02T00:00:00.000Z"),
      });
      const imported = await importer.previewFiles({
        filePaths: [schedulePath],
        target: { kind: "new-source-only", label: "Synthetic loan", currencyCode: "NOK" },
        attachmentConfirmed: true,
      });
      const version = importer.acceptPreview(imported.previewId, true);
      const before = database.getTransactionsForAccount("account-a");
      const service = createMortgageReconciliationService(database);
      const context = {
        householdId: "household-a", loanId: version.loanId, accountId: "account-a",
      };
      const result = service.previewAutomaticMatches(context);

      expect(result.matches).toEqual([]);
      expect(result).toMatchObject({
        status: "incomplete",
        manualCandidates: [
          { transactionId: "payment-a", bookedDateIso: "2026-01-29", scheduledAmountMinor: 110000 },
          { transactionId: "payment-b", bookedDateIso: "2026-02-01", scheduledAmountMinor: 110000 },
        ],
      });
      expect(service).toHaveProperty("confirmManualMatch");
      const candidate = result.manualCandidates[1]!;
      const decision = service.confirmManualMatch({ ...context, proposal: candidate });
      expect(decision).toMatchObject({ transactionId: "payment-b", action: "confirm", matchMethod: "manual" });
      expect(service.previewAutomaticMatches(context)).toMatchObject({
        manualCandidates: [],
        associations: [{ transactionId: "payment-b", status: "linked" }],
      });
      expect(() => service.confirmManualMatch({ ...context, proposal: result.manualCandidates[0]! }))
        .toThrow(/review/i);
      service.unlinkPayment({ householdId: context.householdId, loanId: context.loanId, decisionId: decision.id });
      const relinkCandidate = service.previewAutomaticMatches(context).manualCandidates
        .find((entry) => entry.transactionId === "payment-b");
      expect(relinkCandidate).toMatchObject({ transactionId: "payment-b", previouslyRejected: true });
      if (relinkCandidate === undefined) throw new Error("Expected an explicitly marked relink candidate.");
      const relinked = service.confirmManualMatch({ ...context, proposal: relinkCandidate });
      expect(relinked).toMatchObject({ action: "confirm", matchMethod: "manual", transactionId: "payment-b" });
      const refreshPath = join(directory, "refreshed-schedule.html");
      writeFileSync(refreshPath, scheduleHtml.replace("29.01.2026", "30.01.2026")
        .replace("15.01.2026", "16.01.2026"), "utf8");
      const refresh = await importer.previewFiles({
        filePaths: [refreshPath],
        target: { kind: "existing", loanId: version.loanId },
        attachmentConfirmed: true,
      });
      importer.acceptPreview(refresh.previewId, true, false, { kind: "same-loan" });
      const association = service.previewAutomaticMatches(context).associations[0];
      expect(association).toMatchObject({
        decisionId: relinked.id, status: "needs-review",
        manualReviewProposal: { transactionId: "payment-b", dueDateIso: "2026-01-30" },
      });
      const manualReview = association?.manualReviewProposal;
      if (manualReview === null || manualReview === undefined) throw new Error("Expected manual review evidence.");
      expect(() => service.reconfirmManualPayment({
        ...context, decisionId: relinked.id, proposal: { ...manualReview, bookedAmountMinor: -1 },
      })).toThrow(/changed/i);
      const reviewed = service.reconfirmManualPayment({ ...context, decisionId: relinked.id, proposal: manualReview });
      expect(reviewed).toMatchObject({ action: "reconfirm", matchMethod: "manual", transactionId: "payment-b" });
      const snapshotPath = join(directory, "backup.json");
      createBackupSnapshot({ ...database.loadLedgerSnapshotData(), outputPath: snapshotPath });
      expect(restoreBackupSnapshot({ snapshotPath }).mortgagePaymentDecisions).toEqual([
        decision,
        expect.objectContaining({ action: "unlink", matchMethod: "manual" }),
        relinked,
        reviewed,
      ]);
      expect(database.getTransactionsForAccount("account-a")).toEqual(before);
      database.close();
      database = createLocalLedgerDatabase({ dbPath: join(directory, "ledger.sqlite") });
      expect(database.listMortgagePaymentDecisions("household-a")).toEqual([
        decision,
        expect.objectContaining({ action: "unlink", matchMethod: "manual" }),
        relinked,
        reviewed,
      ]);
      expect(createMortgageReconciliationService(database).previewAutomaticMatches(context))
        .toMatchObject({ associations: [{ transactionId: "payment-b", status: "linked" }] });
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("bounds manual candidates without a bank due date and rejects stale transaction evidence", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-manual-bounds-"));
    const schedulePath = join(directory, "schedule.html");
    const databasePath = join(directory, "ledger.sqlite");
    writeFileSync(schedulePath, scheduleHtml
      .replace("<th>Forfallsdato</th>", "")
      .replace("<td>29.01.2026</td>", ""), "utf8");
    const database = createLocalLedgerDatabase({
      dbPath: databasePath,
      seedData: {
        household: { id: "household-a", name: "Synthetic household", createdAtIso: "2026-01-01T00:00:00.000Z" },
        accounts: [{ id: "account-a", householdId: "household-a", name: "Current", currencyCode: "NOK" }],
        transactions: Array.from({ length: 51 }, (_, index) => ({
          id: `payment-${String(index).padStart(2, "0")}`,
          householdId: "household-a", accountId: "account-a", bookedAtIso: "2026-02-03",
          amountMinor: -110000, currencyCode: "NOK", merchantRaw: `Synthetic lender ${index}`,
          sourceType: "manual" as const,
        })),
        importJobs: [],
        monthlyCategoryTargets: [],
      },
    });
    try {
      let nextId = 0;
      const importer = createMortgageBankImportService(database, {
        createId: () => `mortgage-${++nextId}`,
        now: () => new Date("2026-02-04T00:00:00.000Z"),
      });
      const imported = await importer.previewFiles({
        filePaths: [schedulePath],
        target: { kind: "new-source-only", label: "Synthetic loan", currencyCode: "NOK" },
        attachmentConfirmed: true,
      });
      const version = importer.acceptPreview(imported.previewId, true);
      const service = createMortgageReconciliationService(database);
      const context = { householdId: "household-a", loanId: version.loanId, accountId: "account-a" };
      const historicalFirst = service.previewHistoricalPayments({ ...context, yearMonth: "2026-02", page: 0 });
      const historicalSecond = service.previewHistoricalPayments({ ...context, yearMonth: "2026-02", page: 1 });
      expect(historicalFirst.candidates).toHaveLength(50);
      expect(historicalFirst).toMatchObject({ hasNext: true });
      expect(historicalSecond.candidates).toHaveLength(1);
      expect(historicalSecond).toMatchObject({ hasPrevious: true, hasNext: false });
      const preview = service.previewAutomaticMatches(context);
      expect(preview.matches).toEqual([]);
      expect(preview.reasons).toEqual(expect.arrayContaining(["due-date-unknown", "too-many-candidates"]));
      expect(preview.manualCandidates).toHaveLength(50);
      expect(preview.manualCandidateHasNext).toBe(true);
      const nextPage = service.previewAutomaticMatches({ ...context, manualPage: 1 });
      expect(nextPage.manualCandidateHasPrevious).toBe(true);
      expect(nextPage.manualCandidateHasNext).toBe(false);
      expect(nextPage.manualCandidates).toHaveLength(1);
      const candidate = nextPage.manualCandidates[0]!;
      expect(preview.manualCandidates.some((entry) => entry.transactionId === candidate.transactionId)).toBe(false);
      expect(candidate).toMatchObject({ dueDateIso: null, bookedDateIso: "2026-02-03" });
      const raw = new DatabaseSync(databasePath);
      try {
        raw.prepare("UPDATE transactions SET merchant_raw = ? WHERE id = ?")
          .run("Corrected synthetic lender", candidate.transactionId);
      } finally {
        raw.close();
      }
      expect(() => service.confirmManualMatch({ ...context, manualPage: 1, proposal: candidate })).toThrow(/changed/i);
      expect(database.listMortgagePaymentDecisions("household-a")).toEqual([]);
      const refreshed = service.previewAutomaticMatches({ ...context, manualPage: 1 }).manualCandidates
        .find((entry) => entry.transactionId === candidate.transactionId);
      if (refreshed === undefined) throw new Error("Expected a refreshed payment candidate.");
      expect(refreshed.merchantRaw).toBe("Corrected synthetic lender");
      expect(service.confirmManualMatch({ ...context, manualPage: 1, proposal: refreshed })).toMatchObject({
        action: "confirm", matchMethod: "manual", transactionId: candidate.transactionId,
      });
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("finds a uniquely referenced booked payment without moving it into the obligation month", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-reconciliation-"));
    const schedulePath = join(directory, "schedule.html");
    writeFileSync(schedulePath, scheduleHtml, "utf8");
    const database = createLocalLedgerDatabase({
      dbPath: join(directory, "ledger.sqlite"),
      seedData: {
        household: { id: "household-a", name: "Synthetic household", createdAtIso: "2026-01-01T00:00:00.000Z" },
        accounts: [{ id: "account-a", householdId: "household-a", name: "Current", currencyCode: "NOK" }],
        transactions: [{
          id: "payment-a", householdId: "household-a", accountId: "account-a",
          bookedAtIso: "2026-02-01", amountMinor: -110000, currencyCode: "NOK",
          merchantRaw: "Synthetic lender", sourceReference: "loan-123", sourceType: "manual",
        }],
        importJobs: [],
        monthlyCategoryTargets: [],
      },
    });
    try {
      database.saveAccountStatementCoveragePeriod({
        id: "coverage-a", accountId: "account-a", startDateIso: "2026-01-26", endDateIso: "2026-02-01",
        currencyCode: "NOK", sourceName: "Synthetic statement", sourceType: "manual",
        confirmed: true, confirmedAtIso: "2026-02-02T00:00:00.000Z",
      });
      let nextId = 0;
      const importer = createMortgageBankImportService(database, {
        createId: () => `mortgage-${++nextId}`,
        now: () => new Date("2026-02-02T00:00:00.000Z"),
      });
      const preview = await importer.previewFiles({
        filePaths: [schedulePath],
        target: { kind: "new-source-only", label: "Synthetic loan", currencyCode: "NOK" },
        attachmentConfirmed: true,
      });
      const version = importer.acceptPreview(preview.previewId, true);
      const service = createMortgageReconciliationService(database);
      const context = { householdId: "household-a", loanId: version.loanId, accountId: "account-a" };
      const before = database.getTransactionById("payment-a");
      const result = service.previewAutomaticMatches(context);

      expect(result.status).toBe("review-required");
      expect(result.matches).toHaveLength(1);
      expect(result.matches[0]).toMatchObject({
        sourceVersionId: version.id,
        periodStartIso: "2026-01-01",
        bookedDateIso: "2026-02-01",
        transactionId: "payment-a",
        dueDateIso: "2026-01-29",
        scheduledAmountMinor: 110000,
        bookedAmountMinor: -110000,
        currencyCode: "NOK",
        merchantRaw: "Synthetic lender",
      });
      expect(service.listCashEvents({
        ...context,
      })).toEqual([
        expect.objectContaining({
          householdId: "household-a",
          loanId: version.loanId,
          loanPartId: null,
          periodStartIso: "2026-01-01",
          periodEndExclusiveIso: "2026-02-01",
          sourceVersionId: version.id,
          precision: "month",
          currencyCode: "NOK",
          amountMinor: 110000,
          cashScope: { householdId: "household-a", accountIds: [], status: "unknown" },
          coverage: { status: "complete", accountIds: ["account-a"] },
          collectionDate: { kind: "lender", dateIso: "2026-01-29", sourceVersionId: version.id },
          sourceValidity: "active",
          settlement: {
            status: "unmatched",
            transactionIds: [],
            decisionIds: [],
            bookedAmountMinor: null,
            remainingAmountMinor: null,
            differenceMinor: null,
            bookedTransactions: [],
            reversals: [],
          },
        }),
      ]);
      const decision = service.confirmAutomaticMatch({ ...context, proposal: result.matches[0]! });
      expect(service.listCashEvents(context)[0]).toMatchObject({
        cashScope: { householdId: "household-a", accountIds: ["account-a"], status: "partial" },
        coverage: { status: "complete", accountIds: ["account-a"] },
        settlement: {
          status: "booked",
          transactionIds: ["payment-a"],
          decisionIds: [decision.id],
          bookedAmountMinor: -110000,
          remainingAmountMinor: 0,
          differenceMinor: 0,
          bookedTransactions: [{
            transactionId: "payment-a", bookedAtIso: "2026-02-01", amountMinor: -110000, currencyCode: "NOK",
          }],
        },
      });
      const januaryView = queryHouseholdDashboardView(database, "household-a", "2026-01");
      const februaryView = queryHouseholdDashboardView(database, "household-a", "2026-02");
      expect(januaryView.state === "loading" ? null : januaryView.snapshot).toMatchObject({
        monthlyTotals: { expenseMinor: 0 },
        mortgageCashEvents: [{
          periodStartIso: "2026-01-01",
          settlement: { status: "booked", transactionIds: ["payment-a"] },
        }],
      });
      expect(februaryView.state === "loading" ? null : februaryView.snapshot).toMatchObject({
        monthlyTotals: { expenseMinor: 110000 },
        mortgageCashEvents: [],
      });
      expect(JSON.stringify(result)).not.toContain("loan-123");
      expect(database.getTransactionById("payment-a")).toEqual(before);
      database.saveAccountStatementCoveragePeriod({
        id: "coverage-a", accountId: "account-a", startDateIso: "2026-01-26", endDateIso: "2026-01-31",
        currencyCode: "NOK", sourceName: "Synthetic statement", sourceType: "manual",
        confirmed: true, confirmedAtIso: "2026-02-02T00:00:00.000Z",
      });
      const withoutCoverage = service.previewAutomaticMatches({
        householdId: "household-a", loanId: version.loanId, accountId: "account-a",
      });
      expect(withoutCoverage).toMatchObject({ status: "incomplete", matches: [] });
      expect(withoutCoverage.reasons).toContain("coverage-unknown");
      database.saveAccountStatementCoveragePeriod({
        id: "coverage-a", accountId: "account-a", startDateIso: "2026-01-26", endDateIso: "2026-02-01",
        currencyCode: "NOK", sourceName: "Synthetic statement", sourceType: "manual",
        confirmed: true, confirmedAtIso: "2026-02-02T00:00:00.000Z",
      });
      const competingPath = join(directory, "competing-schedule.html");
      writeFileSync(competingPath, scheduleHtml
        .replace("loan-123", "loan-456")
        .replace("<dt>Lånevaluta</dt><dd>NOK</dd>", ""), "utf8");
      const competingPreview = await importer.previewFiles({
        filePaths: [competingPath],
        target: { kind: "new-source-only", label: "Other synthetic loan", currencyCode: "NOK" },
        attachmentConfirmed: true,
      });
      const competingVersion = importer.acceptPreview(
        competingPreview.previewId, true, undefined, { kind: "new-baseline" }
      );
      const uncertainCompetitor = service.previewAutomaticMatches({
        householdId: "household-a", loanId: version.loanId, accountId: "account-a",
      });
      expect(uncertainCompetitor.status).toBe("incomplete");
      expect(uncertainCompetitor.reasons).toContain("competing-source-unknown");
      expect(uncertainCompetitor.matches).toEqual([]);
      importer.confirmUndo(importer.previewUndo(competingVersion.loanId).previewId);
      const undo = importer.previewUndo(version.loanId);
      importer.confirmUndo(undo.previewId);
      expect(service.previewAutomaticMatches({
        householdId: "household-a", loanId: version.loanId, accountId: "account-a",
      })).toMatchObject({ status: "incomplete", matches: [], reasons: ["source-inactive"] });
      expect(database.getTransactionById("payment-a")).toEqual(before);
      const januaryAfterUndo = queryHouseholdDashboardView(database, "household-a", "2026-01");
      const februaryAfterUndo = queryHouseholdDashboardView(database, "household-a", "2026-02");
      expect(januaryAfterUndo.state === "loading" ? null : januaryAfterUndo.snapshot).toMatchObject({
        monthlyTotals: { expenseMinor: 0 },
        mortgageCashEvents: [],
      });
      expect(februaryAfterUndo.state === "loading" ? null : februaryAfterUndo.snapshot).toMatchObject({
        monthlyTotals: { expenseMinor: 110000 },
        mortgageCashEvents: [],
      });
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("reports unresolved periods instead of treating one proposed match as complete reconciliation", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-unresolved-"));
    const schedulePath = join(directory, "schedule.html");
    const twoMonths = scheduleHtml.replace("</table>", `
      <tr><td>Februar 2026</td><td>28.02.2026</td><td>1 000,00</td>
        <td>89,00</td><td>10,00</td><td>1 099,00</td><td>98 000,00</td></tr>
      </table>`);
    writeFileSync(schedulePath, twoMonths, "utf8");
    const database = createLocalLedgerDatabase({
      dbPath: join(directory, "ledger.sqlite"),
      seedData: {
        household: { id: "household-a", name: "Synthetic household", createdAtIso: "2026-01-01T00:00:00.000Z" },
        accounts: [{ id: "account-a", householdId: "household-a", name: "Current", currencyCode: "NOK" }],
        transactions: [{
          id: "payment-a", householdId: "household-a", accountId: "account-a",
          bookedAtIso: "2026-02-01", amountMinor: -110000, currencyCode: "NOK",
          merchantRaw: "Synthetic lender", sourceReference: "loan-123", sourceType: "manual",
        }],
        importJobs: [],
        monthlyCategoryTargets: [],
      },
    });
    try {
      database.saveAccountStatementCoveragePeriod({
        id: "coverage-a", accountId: "account-a", startDateIso: "2026-01-01", endDateIso: "2026-03-03",
        currencyCode: "NOK", sourceName: "Synthetic statement", sourceType: "manual",
        confirmed: true, confirmedAtIso: "2026-03-04T00:00:00.000Z",
      });
      let nextId = 0;
      const importer = createMortgageBankImportService(database, {
        createId: () => `mortgage-${++nextId}`,
        now: () => new Date("2026-03-04T00:00:00.000Z"),
      });
      const preview = await importer.previewFiles({
        filePaths: [schedulePath],
        target: { kind: "new-source-only", label: "Synthetic loan", currencyCode: "NOK" },
        attachmentConfirmed: true,
      });
      const version = importer.acceptPreview(preview.previewId, true);
      const result = createMortgageReconciliationService(database).previewAutomaticMatches({
        householdId: "household-a", loanId: version.loanId, accountId: "account-a",
      });
      expect(result.status).toBe("incomplete");
      expect(result.reasons).toContain("unresolved-match");
      expect(result.matches).toHaveLength(1);
      createLoanRegistry(database, {
        createId: () => "loan-change-a",
        now: () => new Date("2026-03-05T00:00:00.000Z"),
      }).recordChange({
        loanId: version.loanId,
        effectiveDateIso: "2026-02-01",
        change: { kind: "extra-repayment", amountMinor: 50000 },
      });
      const afterChange = createMortgageReconciliationService(database).previewAutomaticMatches({
        householdId: "household-a", loanId: version.loanId, accountId: "account-a",
      });
      expect(afterChange.status).toBe("incomplete");
      expect(afterChange.reasons).toContain("source-invalidated");
      expect(afterChange.matches).toEqual([]);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("restores a reconciled predecessor after a newer mortgage refresh is undone", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-period-reconciliation-"));
    const databasePath = join(directory, "ledger.sqlite");
    const snapshotPath = join(directory, "backup.json");
    const schedulePath = join(directory, "schedule.html");
    const refreshedSchedulePath = join(directory, "refreshed-schedule.html");
    writeFileSync(schedulePath, scheduleHtml, "utf8");
    writeFileSync(refreshedSchedulePath, scheduleHtml.replace("15.01.2026", "02.02.2026"), "utf8");
    let database = createLocalLedgerDatabase({
      dbPath: databasePath,
      seedData: {
        household: { id: "household-a", name: "Synthetic household", createdAtIso: "2026-01-01T00:00:00.000Z" },
        accounts: [{ id: "account-a", householdId: "household-a", name: "Current", currencyCode: "NOK" }],
        transactions: [{
          id: "payment-a", householdId: "household-a", accountId: "account-a",
          bookedAtIso: "2026-02-01", amountMinor: -110000, currencyCode: "NOK",
          merchantRaw: "Synthetic lender", sourceReference: "loan-123", sourceType: "manual",
        }],
        importJobs: [],
        monthlyCategoryTargets: [],
      },
    });
    try {
      database.saveAccountStatementCoveragePeriod({
        id: "coverage-a", accountId: "account-a", startDateIso: "2026-01-26", endDateIso: "2026-02-02",
        currencyCode: "NOK", sourceName: "Synthetic statement", sourceType: "manual",
        confirmed: true, confirmedAtIso: "2026-02-03T00:00:00.000Z",
      });
      let nextId = 0;
      const importer = createMortgageBankImportService(database, {
        createId: () => `mortgage-${++nextId}`,
        now: () => new Date("2026-02-03T00:00:00.000Z"),
      });
      const initialPreview = await importer.previewFiles({
        filePaths: [schedulePath],
        target: { kind: "new-source-only", label: "Synthetic loan", currencyCode: "NOK" },
        attachmentConfirmed: true,
      });
      const initialVersion = importer.acceptPreview(initialPreview.previewId, true);
      const context = {
        householdId: "household-a", loanId: initialVersion.loanId, accountId: "account-a",
      };
      const service = createMortgageReconciliationService(database);
      let nextChangeId = 0;
      const loans = createLoanRegistry(database, {
        createId: () => `loan-change-${++nextChangeId}`,
        now: () => new Date("2026-02-03T00:00:00.000Z"),
      });
      loans.recordChange({
        loanId: initialVersion.loanId,
        effectiveDateIso: "2026-01-29",
        change: { kind: "extra-repayment", amountMinor: 50000 },
      });

      expect(service.previewAutomaticMatches(context)).toMatchObject({
        status: "incomplete",
        reasons: expect.arrayContaining(["source-invalidated"]),
        matches: [],
      });
      const refreshPreview = await importer.previewFiles({
        filePaths: [refreshedSchedulePath],
        target: { kind: "existing", loanId: initialVersion.loanId },
        attachmentConfirmed: true,
      });
      expect(refreshPreview.refreshComparison?.status).toBe("comparable");
      const refreshedVersion = importer.acceptPreview(
        refreshPreview.previewId, true, false, { kind: "same-loan" }
      );
      expect(service.previewAutomaticMatches(context).reasons).toContain("source-invalidated");

      const summary = importer.listEvidenceSummaries().find((entry) => entry.id === refreshedVersion.id);
      const reconciliation = summary?.reconciliationCandidates.find((entry) =>
        entry.schedulePeriodKey === "2026-01"
      );
      expect(reconciliation).toMatchObject({
        schedulePeriodKey: "2026-01",
        sourceVersionId: refreshedVersion.id,
      });
      if (reconciliation === undefined) throw new Error("Expected an affected period for explicit review.");
      loans.recordChange({
        loanId: refreshedVersion.loanId,
        effectiveDateIso: "2026-01-28",
        change: { kind: "rate-change", annualInterestRateBasisPoints: 525 },
      });
      expect(() => importer.reconcileInvalidatedPeriod({
        loanId: refreshedVersion.loanId,
        ...reconciliation,
      })).toThrow(/changed or is not eligible/i);
      const currentReconciliation = importer.listEvidenceSummaries()
        .find((entry) => entry.id === refreshedVersion.id)?.reconciliationCandidates
        .find((entry) => entry.schedulePeriodKey === "2026-01");
      if (currentReconciliation === undefined) {
        throw new Error("Expected refreshed reconciliation evidence after a recorded change.");
      }
      importer.reconcileInvalidatedPeriod({
        loanId: refreshedVersion.loanId,
        ...currentReconciliation,
      });

      const review = service.previewAutomaticMatches(context);
      expect(review.reasons).not.toContain("source-invalidated");
      expect(review.matches).toMatchObject([{
        transactionId: "payment-a", bookedDateIso: "2026-02-01", dueDateIso: "2026-01-29",
      }]);
      expect(database.getTransactionById("payment-a")).toMatchObject({
        bookedAtIso: "2026-02-01", amountMinor: -110000,
      });
      expect(importer.listEvidenceSummaries().find((entry) => entry.id === refreshedVersion.id)
        ?.invalidatedSchedulePeriodKeys).toEqual([]);
      createBackupSnapshot({ ...database.loadLedgerSnapshotData(), outputPath: snapshotPath });
      database.close();
      database = createLocalLedgerDatabase({ dbPath: databasePath });
      expect(restoreBackupSnapshot({ snapshotPath }).mortgageEvidenceLifecycleEvents)
        .toEqual(database.loadLedgerSnapshotData().mortgageEvidenceLifecycleEvents);
      const restoredImporter = createMortgageBankImportService(database);
      expect(restoredImporter.listEvidenceSummaries().find((entry) => entry.id === refreshedVersion.id))
        .toMatchObject({ invalidatedSchedulePeriodKeys: [], reconciliationCandidates: [] });
      expect(createMortgageReconciliationService(database).previewAutomaticMatches(context).matches)
        .toMatchObject([{ transactionId: "payment-a", bookedDateIso: "2026-02-01" }]);
      expect(database.getTransactionById("payment-a")).toMatchObject({
        bookedAtIso: "2026-02-01", amountMinor: -110000,
      });

      const laterSchedulePath = join(directory, "later-schedule.html");
      writeFileSync(laterSchedulePath, scheduleHtml.replace("15.01.2026", "03.02.2026"), "utf8");
      const laterPreview = await restoredImporter.previewFiles({
        filePaths: [laterSchedulePath],
        target: { kind: "existing", loanId: refreshedVersion.loanId },
        attachmentConfirmed: true,
      });
      const laterVersion = restoredImporter.acceptPreview(
        laterPreview.previewId, true, false, { kind: "same-loan" }
      );
      const laterLoans = createLoanRegistry(database, {
        createId: (() => { let id = 0; return () => `later-loan-change-${++id}`; })(),
        now: () => new Date("2026-12-31T12:00:00.000Z"),
      });
      const laterChange = laterLoans.recordChange({
        loanId: refreshedVersion.loanId,
        effectiveDateIso: "2026-01-30",
        change: { kind: "rate-change", annualInterestRateBasisPoints: 550 },
      });
      const blockedUndo = restoredImporter.previewUndo(refreshedVersion.loanId);
      expect(blockedUndo.conflicts).toContainEqual({
        kind: "predecessor-invalid", periodKeys: ["2026-01"],
      });
      expect(() => restoredImporter.confirmUndo(blockedUndo.previewId)).toThrow(/resolve.*loan change/i);
      const correction = laterLoans.correctChange({
        action: "void",
        loanId: refreshedVersion.loanId,
        targetEventId: laterChange.id,
      });
      expect(() => restoredImporter.confirmUndo(blockedUndo.previewId)).toThrow(/changed after undo preview/i);
      const undo = restoredImporter.previewUndo(refreshedVersion.loanId);
      expect(undo).toMatchObject({
        selectedVersionId: laterVersion.id,
        restoredVersionId: refreshedVersion.id,
        conflicts: [],
      });
      const event = restoredImporter.confirmUndo(undo.previewId);
      expect(restoredImporter.confirmUndo(undo.previewId)).toEqual(event);
      expect(restoredImporter.listEvidenceSummaries().find((entry) => entry.id === refreshedVersion.id))
        .toMatchObject({ isActive: true, invalidatedSchedulePeriodKeys: [] });
      expect(laterLoans.listChanges(refreshedVersion.loanId)).toContainEqual(laterChange);
      expect(laterLoans.listChanges(refreshedVersion.loanId)).toContainEqual(correction);
      expect(database.getTransactionById("payment-a")).toMatchObject({
        bookedAtIso: "2026-02-01", amountMinor: -110000,
      });
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("persists a confirmed payment decision through restart and backup restore", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-decisions-"));
    const schedulePath = join(directory, "schedule.html");
    const databasePath = join(directory, "ledger.sqlite");
    const snapshotPath = join(directory, "backup.json");
    writeFileSync(schedulePath, scheduleHtml, "utf8");
    let database = createLocalLedgerDatabase({
      dbPath: databasePath,
      seedData: {
        household: { id: "household-a", name: "Synthetic household", createdAtIso: "2026-01-01T00:00:00.000Z" },
        accounts: [{ id: "account-a", householdId: "household-a", name: "Current", currencyCode: "NOK" }],
        transactions: [{
          id: "payment-a", householdId: "household-a", accountId: "account-a",
          bookedAtIso: "2026-02-01", amountMinor: -110000, currencyCode: "NOK",
          merchantRaw: "Synthetic lender", sourceReference: "loan-123", sourceType: "manual",
        }],
        importJobs: [],
        monthlyCategoryTargets: [],
      },
    });
    try {
      database.saveAccountStatementCoveragePeriod({
        id: "coverage-a", accountId: "account-a", startDateIso: "2026-01-26", endDateIso: "2026-02-01",
        currencyCode: "NOK", sourceName: "Synthetic statement", sourceType: "manual",
        confirmed: true, confirmedAtIso: "2026-02-02T00:00:00.000Z",
      });
      let nextId = 0;
      const importer = createMortgageBankImportService(database, {
        createId: () => `mortgage-${++nextId}`,
        now: () => new Date("2026-02-02T00:00:00.000Z"),
      });
      const preview = await importer.previewFiles({
        filePaths: [schedulePath],
        target: { kind: "new-source-only", label: "Synthetic loan", currencyCode: "NOK" },
        attachmentConfirmed: true,
      });
      const version = importer.acceptPreview(preview.previewId, true);
      const context = { householdId: "household-a", loanId: version.loanId, accountId: "account-a" };
      const service = createMortgageReconciliationService(database);
      const proposal = service.previewAutomaticMatches(context).matches[0];
      if (proposal === undefined) throw new Error("Expected a payment proposal.");
      expect(() => service.confirmAutomaticMatch({
        ...context, proposal: { ...proposal, scheduledAmountMinor: 100 },
      })).toThrow(/changed/i);
      database.saveAccountStatementCoveragePeriod({
        id: "coverage-a", accountId: "account-a", startDateIso: "2026-01-26", endDateIso: "2026-01-31",
        currencyCode: "NOK", sourceName: "Synthetic statement", sourceType: "manual",
        confirmed: true, confirmedAtIso: "2026-02-02T00:00:00.000Z",
      });
      expect(() => service.confirmAutomaticMatch({ ...context, proposal })).toThrow(/changed/i);
      expect(() => service.rejectAutomaticMatch({ ...context, proposal })).toThrow(/changed/i);
      expect(database.listMortgagePaymentDecisions("household-a")).toEqual([]);
      database.saveAccountStatementCoveragePeriod({
        id: "coverage-a", accountId: "account-a", startDateIso: "2026-01-26", endDateIso: "2026-02-01",
        currencyCode: "NOK", sourceName: "Synthetic statement", sourceType: "manual",
        confirmed: true, confirmedAtIso: "2026-02-02T00:00:00.000Z",
      });
      const currentProposal = service.previewAutomaticMatches(context).matches[0];
      if (currentProposal === undefined) throw new Error("Expected a refreshed payment proposal.");
      const staleUndoPreview = importer.previewUndo(version.loanId);
      const decision = service.confirmAutomaticMatch({ ...context, proposal: currentProposal });
      expect(decision).toMatchObject({
        action: "confirm", transactionId: "payment-a", sourceVersionId: version.id,
      });
      expect(() => service.confirmAutomaticMatch({ ...context, proposal: currentProposal })).toThrow(/changed/i);
      expect(() => importer.confirmUndo(staleUndoPreview.previewId)).toThrow(/changed/i);
      expect(database.listMortgagePaymentDecisions("household-a")).toEqual([decision]);
      expect(service.previewAutomaticMatches(context).matches).toEqual([]);
      expect(service.previewAutomaticMatches(context)).toMatchObject({
        status: "review-required", reasons: [],
      });
      expect(service.previewAutomaticMatches(context).associations).toMatchObject([{
        decisionId: decision.id, transactionId: "payment-a", status: "linked",
        bookedTransaction: { bookedAtIso: "2026-02-01", amountMinor: -110000 },
      }]);
      expect(importer.previewUndo(version.loanId).linkedPayments).toEqual([{
        decisionId: decision.id,
        transactionId: "payment-a",
        accountId: "account-a",
        accountName: "Current",
        periodStartIso: "2026-01-01",
        periodEndExclusiveIso: "2026-02-01",
        bookedTransaction: {
          bookedAtIso: "2026-02-01", amountMinor: -110000, currencyCode: "NOK",
          merchantRaw: "Synthetic lender",
        },
        reversal: null,
      }]);
      createBackupSnapshot({ ...database.loadLedgerSnapshotData(), outputPath: snapshotPath });
      database.close();
      database = createLocalLedgerDatabase({ dbPath: databasePath });
      expect(database.listMortgagePaymentDecisions("household-a")).toEqual([decision]);
      expect(restoreBackupSnapshot({ snapshotPath }).mortgagePaymentDecisions).toEqual([decision]);
      database.replaceLedgerSnapshotData(restoreBackupSnapshot({ snapshotPath }));
      expect(database.listMortgagePaymentDecisions("household-a")).toEqual([decision]);
      const corruptPath = join(directory, "corrupt.json");
      const corrupt = JSON.parse(readFileSync(snapshotPath, "utf8")) as {
        mortgagePaymentDecisions: Array<{ sourceVersionId: string }>;
      };
      corrupt.mortgagePaymentDecisions[0]!.sourceVersionId = "different-version";
      writeFileSync(corruptPath, JSON.stringify(corrupt), "utf8");
      expect(() => restoreBackupSnapshot({ snapshotPath: corruptPath })).toThrow(/mortgage payment decisions/i);
      expect(database.listMortgagePaymentDecisions("household-a")).toEqual([decision]);
      expect(database.getTransactionById("payment-a")?.amountMinor).toBe(-110000);
      const restoredService = createMortgageReconciliationService(database);
      const unlink = restoredService.unlinkPayment({
        householdId: "household-a", loanId: version.loanId, decisionId: decision.id,
      });
      expect(unlink).toMatchObject({ action: "unlink", transactionId: "payment-a" });
      expect(restoredService.previewAutomaticMatches(context).matches).toEqual([]);
      expect(createMortgageBankImportService(database).previewUndo(version.loanId).linkedPayments).toEqual([]);
      expect(() => restoredService.unlinkPayment({
        householdId: "household-a", loanId: version.loanId, decisionId: decision.id,
      })).toThrow(/changed|active/i);
      createBackupSnapshot({ ...database.loadLedgerSnapshotData(), outputPath: snapshotPath });
      database.close();
      database = createLocalLedgerDatabase({ dbPath: databasePath });
      expect(database.listMortgagePaymentDecisions("household-a")).toEqual([decision, unlink]);
      expect(restoreBackupSnapshot({ snapshotPath }).mortgagePaymentDecisions).toEqual([decision, unlink]);
      expect(database.getTransactionById("payment-a")?.amountMinor).toBe(-110000);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("retains a rejected proposal across restart and backup restore", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-reject-"));
    const schedulePath = join(directory, "schedule.html");
    const databasePath = join(directory, "ledger.sqlite");
    const snapshotPath = join(directory, "backup.json");
    writeFileSync(schedulePath, scheduleHtml, "utf8");
    let database = createLocalLedgerDatabase({
      dbPath: databasePath,
      seedData: {
        household: { id: "household-a", name: "Synthetic household", createdAtIso: "2026-01-01T00:00:00.000Z" },
        accounts: [{ id: "account-a", householdId: "household-a", name: "Current", currencyCode: "NOK" }],
        transactions: [{
          id: "payment-a", householdId: "household-a", accountId: "account-a",
          bookedAtIso: "2026-02-01", amountMinor: -110000, currencyCode: "NOK",
          merchantRaw: "Synthetic lender", sourceReference: "loan-123", sourceType: "manual",
        }],
        importJobs: [],
        monthlyCategoryTargets: [],
      },
    });
    try {
      database.saveAccountStatementCoveragePeriod({
        id: "coverage-a", accountId: "account-a", startDateIso: "2026-01-26", endDateIso: "2026-02-01",
        currencyCode: "NOK", sourceName: "Synthetic statement", sourceType: "manual",
        confirmed: true, confirmedAtIso: "2026-02-02T00:00:00.000Z",
      });
      let nextId = 0;
      const importer = createMortgageBankImportService(database, {
        createId: () => `mortgage-${++nextId}`,
        now: () => new Date("2026-02-02T00:00:00.000Z"),
      });
      const preview = await importer.previewFiles({
        filePaths: [schedulePath],
        target: { kind: "new-source-only", label: "Synthetic loan", currencyCode: "NOK" },
        attachmentConfirmed: true,
      });
      const version = importer.acceptPreview(preview.previewId, true);
      const context = { householdId: "household-a", loanId: version.loanId, accountId: "account-a" };
      const service = createMortgageReconciliationService(database);
      const proposal = service.previewAutomaticMatches(context).matches[0];
      if (proposal === undefined) throw new Error("Expected a payment proposal.");
      const rejection = service.rejectAutomaticMatch({ ...context, proposal });
      expect(rejection.action).toBe("reject");
      expect(service.previewAutomaticMatches(context).matches).toEqual([]);
      createBackupSnapshot({ ...database.loadLedgerSnapshotData(), outputPath: snapshotPath });
      database.close();
      database = createLocalLedgerDatabase({ dbPath: databasePath });
      expect(database.listMortgagePaymentDecisions("household-a")).toEqual([rejection]);
      expect(createMortgageReconciliationService(database).previewAutomaticMatches(context).matches).toEqual([]);
      expect(restoreBackupSnapshot({ snapshotPath }).mortgagePaymentDecisions).toEqual([rejection]);
      expect(database.getTransactionById("payment-a")?.amountMinor).toBe(-110000);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("reviews refreshed links and allows unlink after the booked transaction is removed", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-missing-"));
    const schedulePath = join(directory, "schedule.html");
    const databasePath = join(directory, "ledger.sqlite");
    const snapshotPath = join(directory, "backup.json");
    writeFileSync(schedulePath, scheduleHtml, "utf8");
    const database = createLocalLedgerDatabase({
      dbPath: databasePath,
      seedData: {
        household: { id: "household-a", name: "Synthetic household", createdAtIso: "2026-01-01T00:00:00.000Z" },
        accounts: [{ id: "account-a", householdId: "household-a", name: "Current", currencyCode: "NOK" }],
        transactions: [{
          id: "payment-a", householdId: "household-a", accountId: "account-a",
          bookedAtIso: "2026-02-01", amountMinor: -110000, currencyCode: "NOK",
          merchantRaw: "Synthetic lender", sourceReference: "loan-123", sourceType: "manual",
        }],
        importJobs: [],
        monthlyCategoryTargets: [],
      },
    });
    try {
      database.saveAccountStatementCoveragePeriod({
        id: "coverage-a", accountId: "account-a", startDateIso: "2026-01-26", endDateIso: "2026-02-02",
        currencyCode: "NOK", sourceName: "Synthetic statement", sourceType: "manual",
        confirmed: true, confirmedAtIso: "2026-02-02T00:00:00.000Z",
      });
      let nextId = 0;
      const importer = createMortgageBankImportService(database, {
        createId: () => `mortgage-${++nextId}`,
        now: () => new Date("2026-02-02T00:00:00.000Z"),
      });
      const preview = await importer.previewFiles({
        filePaths: [schedulePath],
        target: { kind: "new-source-only", label: "Synthetic loan", currencyCode: "NOK" },
        attachmentConfirmed: true,
      });
      const version = importer.acceptPreview(preview.previewId, true);
      const context = { householdId: "household-a", loanId: version.loanId, accountId: "account-a" };
      const service = createMortgageReconciliationService(database);
      const proposal = service.previewAutomaticMatches(context).matches[0];
      if (proposal === undefined) throw new Error("Expected a payment proposal.");
      const confirmation = service.confirmAutomaticMatch({ ...context, proposal });
      const refreshedPath = join(directory, "refreshed-schedule.html");
      writeFileSync(refreshedPath, scheduleHtml.replace("29.01.2026", "30.01.2026")
        .replace("15.01.2026", "16.01.2026"), "utf8");
      const refresh = await importer.previewFiles({
        filePaths: [refreshedPath],
        target: { kind: "existing", loanId: version.loanId },
        attachmentConfirmed: true,
      });
      expect(refresh.refreshComparison).toMatchObject({ status: "comparable" });
      importer.acceptPreview(refresh.previewId, true, false, { kind: "same-loan" });
      expect(service.previewAutomaticMatches(context).associations).toMatchObject([{
        decisionId: confirmation.id, status: "needs-review",
      }]);
      database.saveAccountStatementCoveragePeriod({
        id: "coverage-a", accountId: "account-a", startDateIso: "2026-01-26", endDateIso: "2026-02-01",
        currencyCode: "NOK", sourceName: "Synthetic statement", sourceType: "manual",
        confirmed: true, confirmedAtIso: "2026-02-02T00:00:00.000Z",
      });
      expect(service.previewAutomaticMatches(context).associations).toMatchObject([{ reviewProposal: null }]);
      database.saveAccountStatementCoveragePeriod({
        id: "coverage-a", accountId: "account-a", startDateIso: "2026-01-26", endDateIso: "2026-02-02",
        currencyCode: "NOK", sourceName: "Synthetic statement", sourceType: "manual",
        confirmed: true, confirmedAtIso: "2026-02-02T00:00:00.000Z",
      });
      const reviewProposal = service.previewAutomaticMatches(context).associations[0]?.reviewProposal;
      expect(reviewProposal).toMatchObject({ transactionId: "payment-a", dueDateIso: "2026-01-30" });
      if (reviewProposal === null || reviewProposal === undefined) throw new Error("Expected refreshed evidence.");
      expect(() => service.reconfirmPayment({
        ...context, decisionId: confirmation.id,
        proposal: { ...reviewProposal, bookedAmountMinor: -1 },
      })).toThrow(/changed/i);
      expect(database.listMortgagePaymentDecisions("household-a")).toEqual([confirmation]);
      const reconfirmation = service.reconfirmPayment({
        ...context, decisionId: confirmation.id, proposal: reviewProposal,
      });
      expect(reconfirmation.action).toBe("reconfirm");
      expect(service.previewAutomaticMatches(context).associations).toMatchObject([{
        decisionId: reconfirmation.id, status: "linked",
      }]);
      expect(database.getTransactionById("payment-a")?.amountMinor).toBe(-110000);
      const refreshUndo = importer.previewUndo(version.loanId);
      expect(refreshUndo.linkedPayments).toMatchObject([{ decisionId: reconfirmation.id }]);
      importer.confirmUndo(refreshUndo.previewId);
      expect(service.previewAutomaticMatches(context).associations).toMatchObject([{
        decisionId: reconfirmation.id, status: "needs-review",
      }]);
      expect(() => service.reconfirmPayment({
        ...context, decisionId: confirmation.id, proposal: reviewProposal,
      })).toThrow(/changed|active/i);
      expect(() => service.reconfirmPayment({
        ...context, decisionId: reconfirmation.id, proposal: reviewProposal,
      })).toThrow(/changed/i);
      const staleUndoPreview = importer.previewUndo(version.loanId);
      const raw = new DatabaseSync(databasePath);
      try {
        raw.prepare("UPDATE transactions SET amount_minor = ? WHERE id = ?").run(-109000, "payment-a");
        expect(service.previewAutomaticMatches(context).associations).toMatchObject([{
          decisionId: reconfirmation.id, status: "needs-review",
        }]);
        expect(() => importer.confirmUndo(staleUndoPreview.previewId)).toThrow(/changed/i);
        const correctedUndoPreview = importer.previewUndo(version.loanId);
        raw.prepare("DELETE FROM transactions WHERE id = ?").run("payment-a");
        expect(() => importer.confirmUndo(correctedUndoPreview.previewId)).toThrow(/changed/i);
      } finally {
        raw.close();
      }
      expect(service.previewAutomaticMatches(context).associations).toMatchObject([{
        decisionId: reconfirmation.id, status: "needs-review", bookedTransaction: null,
      }]);
      expect(importer.previewUndo(version.loanId).linkedPayments).toMatchObject([{
        decisionId: reconfirmation.id,
        transactionId: "payment-a",
        bookedTransaction: null,
      }]);
      const currentUndo = importer.previewUndo(version.loanId);
      importer.confirmUndo(currentUndo.previewId);
      expect(service.previewAutomaticMatches(context)).toMatchObject({
        status: "incomplete",
        reasons: expect.arrayContaining(["source-inactive"]),
        associations: [{ decisionId: reconfirmation.id, status: "needs-review" }],
      });
      const unlink = service.unlinkPayment({ ...context, decisionId: reconfirmation.id });
      expect(unlink.action).toBe("unlink");
      expect(database.getTransactionById("payment-a")).toBeUndefined();
      createBackupSnapshot({ ...database.loadLedgerSnapshotData(), outputPath: snapshotPath });
      expect(restoreBackupSnapshot({ snapshotPath }).mortgagePaymentDecisions)
        .toEqual([confirmation, reconfirmation, unlink]);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("links an explicit reversal and reopens the scheduled payment for review", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-reversal-"));
    const schedulePath = join(directory, "schedule.html");
    const databasePath = join(directory, "ledger.sqlite");
    const snapshotPath = join(directory, "backup.json");
    writeFileSync(schedulePath, scheduleHtml, "utf8");
    let database = createLocalLedgerDatabase({
      dbPath: databasePath,
      seedData: {
        household: { id: "household-a", name: "Synthetic household", createdAtIso: "2026-01-01T00:00:00.000Z" },
        accounts: [{ id: "account-a", householdId: "household-a", name: "Current", currencyCode: "NOK" }],
        transactions: [
          {
            id: "payment-a", householdId: "household-a", accountId: "account-a",
            bookedAtIso: "2026-01-29", amountMinor: -110000, currencyCode: "NOK",
            merchantRaw: "Synthetic lender", sourceReference: "loan-123", sourceType: "manual",
          },
          {
            id: "refund-a", householdId: "household-a", accountId: "account-a",
            bookedAtIso: "2026-02-01", amountMinor: 110000, currencyCode: "NOK",
            merchantRaw: "Synthetic lender refund", sourceReference: "loan-123", sourceType: "manual",
          },
        ],
        importJobs: [],
        monthlyCategoryTargets: [],
      },
    });
    try {
      database.saveAccountStatementCoveragePeriod({
        id: "coverage-a", accountId: "account-a", startDateIso: "2026-01-26", endDateIso: "2026-02-03",
        currencyCode: "NOK", sourceName: "Synthetic statement", sourceType: "manual",
        confirmed: true, confirmedAtIso: "2026-02-03T00:00:00.000Z",
      });
      const importer = createMortgageBankImportService(database, {
        createId: (() => { let id = 0; return () => `mortgage-${++id}`; })(),
        now: () => new Date("2026-02-03T00:00:00.000Z"),
      });
      const imported = await importer.previewFiles({
        filePaths: [schedulePath],
        target: { kind: "new-source-only", label: "Synthetic loan", currencyCode: "NOK" },
        attachmentConfirmed: true,
      });
      const version = importer.acceptPreview(imported.previewId, true);
      const service = createMortgageReconciliationService(database);
      const context = { householdId: "household-a", loanId: version.loanId, accountId: "account-a" };
      const proposal = service.previewAutomaticMatches(context).matches[0];
      if (proposal === undefined) throw new Error("Expected the original booked payment proposal.");
      const confirmation = service.confirmAutomaticMatch({ ...context, proposal });
      const staleUndoPreview = importer.previewUndo(version.loanId);
      const activePreview = service.previewAutomaticMatches(context);
      expect(activePreview.associations).toMatchObject([{ status: "linked" }]);
      const reversalCandidate = activePreview.associations[0]?.reversalCandidates[0];
      if (reversalCandidate === undefined) throw new Error("Expected an explicit reversal candidate.");

      const originalPayment = database.getTransactionById("payment-a");
      const reversalPayment = database.getTransactionById("refund-a");
      const reversalDecision = service.linkPaymentReversal({
        ...context, decisionId: confirmation.id, candidate: reversalCandidate,
      });

      expect(service.previewAutomaticMatches(context)).toMatchObject({
        associations: [{
          decisionId: reversalDecision.id,
          status: "needs-review",
          reversal: {
            transactionId: "refund-a",
            bookedTransaction: {
              bookedAtIso: "2026-02-01",
              amountMinor: 110000,
            },
          },
        }],
        cashEvents: [{
          periodStartIso: "2026-01-01",
          settlement: { status: "needs-review" },
        }],
      });
      expect(() => importer.confirmUndo(staleUndoPreview.previewId)).toThrow(/changed/i);
      expect(database.getTransactionById("payment-a")).toEqual(originalPayment);
      expect(database.getTransactionById("refund-a")).toEqual(reversalPayment);
      const rawReversal = new DatabaseSync(databasePath);
      try {
        rawReversal.prepare("UPDATE transactions SET amount_minor = ? WHERE id = ?").run(-110000, "refund-a");
      } finally {
        rawReversal.close();
      }
      expect(service.previewHistoricalPayments({ ...context, yearMonth: "2026-02" }).candidates)
        .not.toContainEqual(expect.objectContaining({ transactionId: "refund-a" }));
      const restoreReversal = new DatabaseSync(databasePath);
      try {
        restoreReversal.prepare("UPDATE transactions SET amount_minor = ? WHERE id = ?").run(110000, "refund-a");
      } finally {
        restoreReversal.close();
      }
      const correctionUndoPreview = importer.previewUndo(version.loanId);
      const raw = new DatabaseSync(databasePath);
      try {
        raw.prepare("UPDATE transactions SET amount_minor = ? WHERE id = ?").run(109999, "refund-a");
        expect(() => importer.confirmUndo(correctionUndoPreview.previewId)).toThrow(/changed/i);
        raw.prepare("UPDATE transactions SET amount_minor = ? WHERE id = ?").run(110000, "refund-a");
      } finally {
        raw.close();
      }
      expect(importer.previewUndo(version.loanId).linkedPayments).toMatchObject([{
        reversal: {
          transactionId: "refund-a",
          bookedTransaction: { bookedAtIso: "2026-02-01", amountMinor: 110000 },
        },
      }]);
      createBackupSnapshot({ ...database.loadLedgerSnapshotData(), outputPath: snapshotPath });
      database.close();
      database = createLocalLedgerDatabase({ dbPath: databasePath });
      expect(database.listMortgagePaymentDecisions("household-a")).toEqual([confirmation, reversalDecision]);
      expect(restoreBackupSnapshot({ snapshotPath }).mortgagePaymentDecisions)
        .toEqual([confirmation, reversalDecision]);
      expect(createMortgageReconciliationService(database).previewAutomaticMatches(context))
        .toMatchObject({
          associations: [{
            decisionId: reversalDecision.id,
            status: "needs-review",
            reversal: { transactionId: "refund-a" },
          }],
        });
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("keeps a split payment as one review case without allocating its booked debits", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-split-review-"));
    const databasePath = join(directory, "ledger.sqlite");
    const snapshotPath = join(directory, "backup.json");
    const schedulePath = join(directory, "schedule.html");
    let database = createLocalLedgerDatabase({
      dbPath: databasePath,
      seedData: {
        household: { id: "household-a", name: "Synthetic household", createdAtIso: "2026-01-01T00:00:00.000Z" },
        accounts: [{ id: "account-a", householdId: "household-a", name: "Current", currencyCode: "NOK" }],
        transactions: [
          {
            id: "mortgage-payment", householdId: "household-a", accountId: "account-a",
            bookedAtIso: "2026-01-29", amountMinor: -109000, currencyCode: "NOK",
            merchantRaw: "Synthetic lender", sourceReference: "loan-123", sourceType: "manual",
          },
          {
            id: "mortgage-fee", householdId: "household-a", accountId: "account-a",
            bookedAtIso: "2026-01-29", amountMinor: -1000, currencyCode: "NOK",
            merchantRaw: "Synthetic lender", sourceReference: "loan-123", sourceType: "manual",
          },
        ],
        importJobs: [],
        monthlyCategoryTargets: [],
      },
    });
    let restoredDatabase: ReturnType<typeof createLocalLedgerDatabase> | undefined;
    writeFileSync(schedulePath, scheduleHtml, "utf8");
    try {
      database.saveAccountStatementCoveragePeriod({
        id: "coverage-a", accountId: "account-a", startDateIso: "2026-01-26", endDateIso: "2026-02-01",
        currencyCode: "NOK", sourceName: "Synthetic statement", sourceType: "manual",
        confirmed: true, confirmedAtIso: "2026-02-02T00:00:00.000Z",
      });
      const importer = createMortgageBankImportService(database, {
        createId: (() => { let next = 0; return () => `mortgage-${++next}`; })(),
        now: () => new Date("2026-02-02T00:00:00.000Z"),
      });
      const importPreview = await importer.previewFiles({
        filePaths: [schedulePath],
        target: { kind: "new-source-only", label: "Synthetic loan", currencyCode: "NOK" },
        attachmentConfirmed: true,
      });
      const version = importer.acceptPreview(importPreview.previewId, true);
      const before = database.getTransactionsForAccount("account-a");
      const result = createMortgageReconciliationService(database).previewAutomaticMatches({
        householdId: "household-a", loanId: version.loanId, accountId: "account-a",
      });

      expect(result.matches).toEqual([]);
      expect(result.groupReviews).toMatchObject([{
        status: "split-review",
        obligationIds: [expect.any(String)],
        transactionIds: ["mortgage-fee", "mortgage-payment"],
        transactions: [
          { transactionId: "mortgage-fee", amountMinor: -1000, bookedAtIso: "2026-01-29" },
          { transactionId: "mortgage-payment", amountMinor: -109000, bookedAtIso: "2026-01-29" },
        ],
      }]);
      const reviewId = result.groupReviews[0]?.reviewId;
      if (reviewId === undefined) throw new Error("Expected one split mortgage payment review.");
      expect(result.cashEvents).toMatchObject([{
        settlement: { status: "split-review", reviewId },
      }]);
      expect(database.getTransactionsForAccount("account-a")).toEqual(before);
      createBackupSnapshot({ ...database.loadLedgerSnapshotData(), outputPath: snapshotPath });
      database.close();
      database = createLocalLedgerDatabase({ dbPath: databasePath });
      expect(createMortgageReconciliationService(database).previewAutomaticMatches({
        householdId: "household-a", loanId: version.loanId, accountId: "account-a",
      }).groupReviews[0]?.reviewId).toBe(reviewId);
      restoredDatabase = createLocalLedgerDatabase({ dbPath: join(directory, "restored.sqlite") });
      restoredDatabase.replaceLedgerSnapshotData(restoreBackupSnapshot({ snapshotPath }));
      const restored = createMortgageReconciliationService(restoredDatabase).previewAutomaticMatches({
        householdId: "household-a", loanId: version.loanId, accountId: "account-a",
      });
      expect(restored.groupReviews[0]?.reviewId).toBe(reviewId);
      expect(restoredDatabase.getTransactionsForAccount("account-a")).toEqual(before);
    } finally {
      database.close();
      restoredDatabase?.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("keeps a combined debit as one stable review across both mortgage obligations", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-combined-review-"));
    const databasePath = join(directory, "ledger.sqlite");
    const snapshotPath = join(directory, "backup.json");
    const firstSchedulePath = join(directory, "first-schedule.html");
    const secondSchedulePath = join(directory, "second-schedule.html");
    const sharedReference = "shared-loan-reference";
    writeFileSync(firstSchedulePath, scheduleHtml
      .replace("loan-123", sharedReference)
      .replace("1 000,00", "600,00")
      .replace("1 100,00", "700,00")
      .replace("99 000,00", "99 400,00"), "utf8");
    writeFileSync(secondSchedulePath, scheduleHtml
      .replace("loan-123", sharedReference)
      .replace("1 000,00", "300,00")
      .replace("1 100,00", "400,00")
      .replace("99 000,00", "99 700,00"), "utf8");
    let database = createLocalLedgerDatabase({
      dbPath: databasePath,
      seedData: {
        household: { id: "household-a", name: "Synthetic household", createdAtIso: "2026-01-01T00:00:00.000Z" },
        accounts: [{ id: "account-a", householdId: "household-a", name: "Current", currencyCode: "NOK" }],
        transactions: [{
          id: "combined-payment", householdId: "household-a", accountId: "account-a",
          bookedAtIso: "2026-01-29", amountMinor: -110000, currencyCode: "NOK",
          merchantRaw: "Synthetic lender", sourceReference: sharedReference, sourceType: "manual",
        }],
        importJobs: [],
        monthlyCategoryTargets: [],
      },
    });
    let restoredDatabase: ReturnType<typeof createLocalLedgerDatabase> | undefined;
    try {
      database.saveAccountStatementCoveragePeriod({
        id: "coverage-a", accountId: "account-a", startDateIso: "2026-01-26", endDateIso: "2026-02-01",
        currencyCode: "NOK", sourceName: "Synthetic statement", sourceType: "manual",
        confirmed: true, confirmedAtIso: "2026-02-02T00:00:00.000Z",
      });
      let nextId = 0;
      const importer = createMortgageBankImportService(database, {
        createId: () => `mortgage-${++nextId}`,
        now: () => new Date("2026-02-02T00:00:00.000Z"),
      });
      const firstPreview = await importer.previewFiles({
        filePaths: [firstSchedulePath],
        target: { kind: "new-source-only", label: "First synthetic loan", currencyCode: "NOK" },
        attachmentConfirmed: true,
      });
      const firstVersion = importer.acceptPreview(firstPreview.previewId, true);
      const secondPreview = await importer.previewFiles({
        filePaths: [secondSchedulePath],
        target: { kind: "new-source-only", label: "Second synthetic loan", currencyCode: "NOK" },
        attachmentConfirmed: true,
      });
      const secondVersion = importer.acceptPreview(
        secondPreview.previewId,
        true,
        false,
        { kind: "additional-borrowing", relatedLoanId: firstVersion.loanId },
      );
      const firstContext = {
        householdId: "household-a", loanId: firstVersion.loanId, accountId: "account-a",
      };
      const secondContext = {
        householdId: "household-a", loanId: secondVersion.loanId, accountId: "account-a",
      };
      const service = createMortgageReconciliationService(database);
      const firstReview = service.previewAutomaticMatches(firstContext);
      const secondReview = service.previewAutomaticMatches(secondContext);
      const reviewId = firstReview.groupReviews[0]?.reviewId;
      if (reviewId === undefined) throw new Error("Expected one combined mortgage payment review.");

      expect(firstReview).toMatchObject({
        matches: [],
        groupReviews: [{
          status: "combined-review",
          obligationIds: [expect.any(String), expect.any(String)],
          transactionIds: ["combined-payment"],
        }],
        cashEvents: [{ settlement: { status: "combined-review", reviewId } }],
      });
      expect(secondReview.groupReviews).toMatchObject([{
        status: "combined-review",
        reviewId,
        transactionIds: ["combined-payment"],
      }]);
      expect(database.getTransactionById("combined-payment")).toMatchObject({
        amountMinor: -110000, bookedAtIso: "2026-01-29",
      });

      const dashboard = queryHouseholdDashboardView(database, "household-a", "2026-01");
      if (dashboard.state === "loading") throw new Error("Expected the monthly dashboard to be ready.");
      expect(dashboard.snapshot.mortgageCashEvents).toMatchObject([
        { loanId: firstVersion.loanId, amountMinor: 70000, settlement: { status: "combined-review", reviewId } },
        { loanId: secondVersion.loanId, amountMinor: 40000, settlement: { status: "combined-review", reviewId } },
      ]);
      createBackupSnapshot({ ...database.loadLedgerSnapshotData(), outputPath: snapshotPath });
      database.close();
      database = createLocalLedgerDatabase({ dbPath: databasePath });
      expect(createMortgageReconciliationService(database).previewAutomaticMatches(firstContext)
        .groupReviews[0]?.reviewId).toBe(reviewId);

      restoredDatabase = createLocalLedgerDatabase({ dbPath: join(directory, "restored.sqlite") });
      restoredDatabase.replaceLedgerSnapshotData(restoreBackupSnapshot({ snapshotPath }));
      expect(createMortgageReconciliationService(restoredDatabase).previewAutomaticMatches(firstContext)
        .groupReviews[0]?.reviewId).toBe(reviewId);
      expect(restoredDatabase.getTransactionById("combined-payment")).toMatchObject({
        amountMinor: -110000, bookedAtIso: "2026-01-29",
      });
    } finally {
      database.close();
      restoredDatabase?.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("requires explicit review after a linked debit is undone and reimported with a corrected account", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-corrected-payment-"));
    const schedulePath = join(directory, "schedule.html");
    const database = createLocalLedgerDatabase({
      dbPath: join(directory, "ledger.sqlite"),
      seedData: {
        household: { id: "household-a", name: "Synthetic household", createdAtIso: "2026-01-01T00:00:00.000Z" },
        accounts: [
          { id: "account-a", householdId: "household-a", name: "Previous", currencyCode: "NOK" },
          { id: "account-b", householdId: "household-a", name: "Corrected", currencyCode: "NOK" },
        ],
        transactions: [],
        importJobs: [],
        monthlyCategoryTargets: [],
      },
    });
    writeFileSync(schedulePath, scheduleHtml, "utf8");
    try {
      for (const accountId of ["account-a", "account-b"]) {
        database.saveAccountStatementCoveragePeriod({
          id: `coverage-${accountId}`, accountId, startDateIso: "2026-01-26", endDateIso: "2026-02-01",
          currencyCode: "NOK", sourceName: "Synthetic statement", sourceType: "manual",
          confirmed: true, confirmedAtIso: "2026-02-02T00:00:00.000Z",
        });
      }
      const originalImportJobId = "bank-import-original";
      database.appendImportJobAndTransactions({
        id: originalImportJobId,
        householdId: "household-a",
        sourceType: "csv",
        sourceName: "synthetic-original.csv",
        startedAtIso: "2026-02-02T00:00:00.000Z",
        finishedAtIso: "2026-02-02T00:00:01.000Z",
        candidateCount: 1,
      }, [{
        id: "payment-original",
        householdId: "household-a",
        accountId: "account-a",
        bookedAtIso: "2026-02-01",
        amountMinor: -110000,
        currencyCode: "NOK",
        merchantRaw: "Synthetic lender",
        sourceReference: "loan-123",
        sourceType: "csv",
        importJobId: originalImportJobId,
      }]);
      const importer = createMortgageBankImportService(database, {
        createId: (() => { let id = 0; return () => `mortgage-${++id}`; })(),
        now: () => new Date("2026-02-02T00:00:00.000Z"),
      });
      const imported = await importer.previewFiles({
        filePaths: [schedulePath],
        target: { kind: "new-source-only", label: "Synthetic loan", currencyCode: "NOK" },
        attachmentConfirmed: true,
      });
      const version = importer.acceptPreview(imported.previewId, true);
      const context = {
        householdId: "household-a", loanId: version.loanId, accountId: "account-a",
      };
      const service = createMortgageReconciliationService(database);
      const proposal = service.previewAutomaticMatches(context).matches[0];
      if (proposal === undefined) throw new Error("Expected the original imported payment proposal.");
      const confirmation = service.confirmAutomaticMatch({ ...context, proposal });

      expect(database.undoImportJob(originalImportJobId)).toMatchObject({
        removedCount: 1, retainedCount: 0, alreadyUndone: false,
      });
      expect(database.getTransactionById("payment-original")).toBeUndefined();
      expect(service.previewAutomaticMatches(context).associations).toMatchObject([{
        decisionId: confirmation.id,
        status: "needs-review",
        bookedTransaction: null,
      }]);
      expect(database.listMortgagePaymentDecisions("household-a")).toEqual([confirmation]);

      const correctedImportJobId = "bank-import-corrected";
      database.appendImportJobAndTransactions({
        id: correctedImportJobId,
        householdId: "household-a",
        sourceType: "csv",
        sourceName: "synthetic-corrected.csv",
        startedAtIso: "2026-02-03T00:00:00.000Z",
        finishedAtIso: "2026-02-03T00:00:01.000Z",
        candidateCount: 1,
      }, [{
        id: "payment-corrected",
        householdId: "household-a",
        accountId: "account-b",
        bookedAtIso: "2026-02-01",
        amountMinor: -110000,
        currencyCode: "NOK",
        merchantRaw: "Synthetic lender",
        sourceReference: "loan-123",
        sourceType: "csv",
        importJobId: correctedImportJobId,
      }]);
      const correctedContext = { ...context, accountId: "account-b" };
      expect(service.previewAutomaticMatches(correctedContext)).toMatchObject({
        matches: [],
        manualCandidates: [],
      });

      const unlink = service.unlinkPayment({
        householdId: context.householdId, loanId: context.loanId, decisionId: confirmation.id,
      });
      const correctedProposal = service.previewAutomaticMatches(correctedContext).matches[0];
      if (correctedProposal === undefined) throw new Error("Expected the corrected payment for explicit review.");
      const correctedConfirmation = service.confirmAutomaticMatch({
        ...correctedContext, proposal: correctedProposal,
      });

      expect(unlink).toMatchObject({ action: "unlink", transactionId: "payment-original" });
      expect(correctedConfirmation).toMatchObject({
        action: "confirm", transactionId: "payment-corrected",
      });
      expect(service.previewAutomaticMatches(correctedContext).associations).toMatchObject([{
        decisionId: correctedConfirmation.id,
        status: "linked",
        bookedTransaction: { bookedAtIso: "2026-02-01", amountMinor: -110000 },
      }]);
      expect(database.getTransactionById("payment-corrected")).toMatchObject({
        accountId: "account-b", bookedAtIso: "2026-02-01", amountMinor: -110000,
      });
      expect(database.listMortgagePaymentDecisions("household-a"))
        .toEqual([confirmation, unlink, correctedConfirmation]);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
