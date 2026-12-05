import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { createLocalLedgerDatabase } from "../../src/app/backup/localLedgerSqlite.js";
import { createLoanRegistry } from "../../src/app/loanRegistry.js";
import { createMortgageBankImportService } from "../../src/app/mortgageBankImportService.js";
import { createMortgageReconciliationService } from "../../src/app/mortgageReconciliationService.js";

const hashWork = vi.hoisted(() => ({ count: 0 }));
vi.mock("node:crypto", async (importOriginal) => {
  const crypto = await importOriginal<typeof import("node:crypto")>();
  return {
    ...crypto,
    createHash: (...args: Parameters<typeof crypto.createHash>) => {
      hashWork.count++;
      return crypto.createHash(...args);
    },
  };
});

describe("mortgage reconciliation revision work", () => {
  it.each([
    { legacy: false, priorHistory: false, multiple: false, maxHashes: 50 },
    { legacy: true, priorHistory: false, multiple: false, maxHashes: 300 },
    { legacy: true, priorHistory: true, multiple: false, maxHashes: 300 },
    { legacy: true, priorHistory: false, multiple: true, maxHashes: 400 },
  ])("keeps revision work bounded (legacy: $legacy, prior history: $priorHistory, multiple: $multiple)", async ({
    legacy, priorHistory, multiple, maxHashes,
  }) => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-revision-work-"));
    const schedulePath = join(directory, "schedule.html");
    writeFileSync(schedulePath, `
      <h1>Nedbetalingsplan</h1>
      <dl><dt>Utskriftsdato</dt><dd>02.06.2026</dd><dt>Inngående saldo</dt><dd>100 000,00</dd>
        <dt>Lånenummer</dt><dd>loan-123</dd><dt>Lånevaluta</dt><dd>NOK</dd></dl>
      <table>
        <tr><th>Termin</th><th>Forfallsdato</th><th>Avdrag</th><th>Renter</th>
          <th>Gebyr</th><th>Terminbeløp</th><th>Restgjeld</th></tr>
        <tr><td>Januar 2026</td><td>29.01.2026</td><td>1 000,00</td>
          <td>90,00</td><td>10,00</td><td>1 100,00</td><td>99 000,00</td></tr>
        <tr><td>Februar 2026</td><td>28.02.2026</td><td>1 000,00</td>
          <td>89,00</td><td>10,00</td><td>1 099,00</td><td>98 000,00</td></tr>
        <tr><td>Mars 2026</td><td>29.03.2026</td><td>1 000,00</td>
          <td>88,00</td><td>10,00</td><td>1 098,00</td><td>97 000,00</td></tr>
        <tr><td>April 2026</td><td>29.04.2026</td><td>1 000,00</td>
          <td>87,00</td><td>10,00</td><td>1 097,00</td><td>96 000,00</td></tr>
        <tr><td>Mai 2026</td><td>29.05.2026</td><td>1 000,00</td>
          <td>86,00</td><td>10,00</td><td>1 096,00</td><td>95 000,00</td></tr>
      </table>`, "utf8");
    const database = createLocalLedgerDatabase({
      dbPath: join(directory, "ledger.sqlite"),
      seedData: {
        household: { id: "household-a", name: "Synthetic household", createdAtIso: "2026-01-01T00:00:00.000Z" },
        accounts: [{ id: "account-a", householdId: "household-a", name: "Current", currencyCode: "NOK" }],
        transactions: [{
          id: "payment-a", householdId: "household-a", accountId: "account-a",
          bookedAtIso: "2026-01-29", amountMinor: -110000, currencyCode: "NOK",
          merchantRaw: "Synthetic lender", sourceReference: "loan-123", sourceType: "manual",
        }, ...([
          ["b", "2026-02-28", -109900],
          ["c", "2026-03-29", -109800],
          ["d", "2026-04-29", -109700],
        ] as const).map(([id, bookedAtIso, amountMinor]) => ({
          id: `payment-${id}`, householdId: "household-a", accountId: "account-a",
          bookedAtIso, amountMinor, currencyCode: "NOK",
          merchantRaw: "Synthetic lender", sourceReference: "loan-123", sourceType: "manual" as const,
        }))],
        importJobs: [], monthlyCategoryTargets: [],
      },
    });
    try {
      const coverage = {
        id: "coverage-a", accountId: "account-a", startDateIso: "2026-01-01",
        endDateIso: "2026-06-04", currencyCode: "NOK", sourceName: "Synthetic statement",
        sourceType: "manual" as const, confirmed: true, confirmedAtIso: "2026-04-05T00:00:00.000Z",
      };
      database.saveAccountStatementCoveragePeriod(coverage);
      const importer = createMortgageBankImportService(database);
      const preview = await importer.previewFiles({
        filePaths: [schedulePath],
        target: { kind: "new-source-only", label: "Synthetic loan", currencyCode: "NOK" },
        attachmentConfirmed: true,
      });
      const version = importer.acceptPreview(preview.previewId, true);
      const reconciliation = createMortgageReconciliationService(database);
      const context = { householdId: "household-a", loanId: version.loanId, accountId: "account-a" };
      let nextChange = 0;
      const loans = createLoanRegistry(database, { createId: () => `change-${++nextChange}` });
      const appendLaterChange = (index: number) => {
        loans.recordChange({
          loanId: version.loanId, effectiveDateIso: "2026-05-15",
          change: { kind: "rate-change", annualInterestRateBasisPoints: 500 + index },
        });
        const candidate = importer.listEvidenceSummaries()
          .find((entry) => entry.id === version.id)?.reconciliationCandidates
          .find((entry) => entry.schedulePeriodKey === "2026-05");
        if (candidate === undefined) throw new Error("Expected May reconciliation evidence.");
        importer.reconcileInvalidatedPeriod({ loanId: version.loanId, ...candidate });
      };
      if (priorHistory) {
        for (let index = 0; index < 30; index++) appendLaterChange(index);
      }
      const proposals = reconciliation.previewAutomaticMatches(context).matches;
      if (proposals.length !== 4) throw new Error("Expected four payment proposals.");
      const decisions = (multiple ? proposals : proposals.slice(0, 1))
        .map((proposal) => reconciliation.confirmAutomaticMatch({ ...context, proposal }));
      if (legacy) {
        const history = database.listMortgageEvidenceLifecycleEvents("household-a", version.loanId);
        const acceptance = history.find((event) => event.kind === "accept" && event.versionId === version.id);
        const rows = database.listMortgageEvidenceVersions("household-a", version.loanId)[0]
          ?.documents.find((document) => document.role === "schedule")?.parsedDocument.scheduleRows;
        if (acceptance === undefined || rows === undefined) throw new Error("Expected accepted schedule evidence.");
        const raw = new DatabaseSync(join(directory, "ledger.sqlite"));
        try {
          for (const decision of decisions) {
            const row = rows.find((entry) =>
              entry.period.granularity === "monthly" &&
              `${entry.period.year}-${String(entry.period.month).padStart(2, "0")}-01` === decision.periodStartIso
            );
            if (row === undefined) throw new Error("Expected the decision's schedule row.");
            const obligationRevision = createHash("sha256").update(JSON.stringify({
              versionId: version.id, acceptance, history,
              changes: database.listLoanChangeEvents("household-a", version.loanId), row, accountId: "account-a",
              coverage: database.listAccountStatementCoveragePeriods("account-a"), sourceValidity: "active",
            })).digest("hex");
            raw.prepare("UPDATE mortgage_payment_decisions SET decision_json = ? WHERE id = ?")
              .run(JSON.stringify({ ...decision, obligationRevision }), decision.id);
          }
        } finally {
          raw.close();
        }
      }
      for (let index = 0; index < (priorHistory ? 2 : 30); index++) appendLaterChange(30 + index);
      hashWork.count = 0;
      const unchanged = reconciliation.previewAutomaticMatches(context);
      expect(unchanged.associations).toContainEqual(expect.objectContaining({
        transactionId: "payment-a", status: "linked",
      }));
      expect(hashWork.count).toBeLessThan(50);
      database.saveAccountStatementCoveragePeriod({ ...coverage, endDateIso: "2026-06-05" });
      hashWork.count = 0;
      const result = reconciliation.previewAutomaticMatches(context);
      expect(result.associations).toContainEqual(expect.objectContaining({
        transactionId: "payment-a", status: "needs-review",
      }));
      expect(result.associations.map((association) => association.status))
        .toEqual(multiple ? ["needs-review", "needs-review", "needs-review", "needs-review"] : ["needs-review"]);
      expect(hashWork.count).toBeLessThan(maxHashes);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
