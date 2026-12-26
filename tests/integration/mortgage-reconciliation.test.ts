import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { createLocalLedgerDatabase } from "../../src/app/backup/localLedgerSqlite.js";
import { createMortgageBankImportService } from "../../src/app/mortgageBankImportService.js";
import { createMortgageReconciliationService } from "../../src/app/mortgageReconciliationService.js";
import { runCsvImportWorkflow } from "../../src/app/import/importCsv.js";
import { runPdfImportWorkflow } from "../../src/app/import/importPdf.js";
import { submitManualEntry } from "../../src/app/import/manualEntry.js";
import { parseCsvText } from "../../src/domain/import/parseCsvText.js";
import { defaultParserAdapterRegistry } from "../../src/domain/import/parserAdapterRegistry.js";
import { queryHouseholdDashboardView } from "../../src/app/dashboardApi.js";
import { createLoanRegistry } from "../../src/app/loanRegistry.js";
import { createBackupSnapshot } from "../../src/app/backup/createBackupSnapshot.js";
import { restoreBackupSnapshot } from "../../src/app/backup/restoreBackupSnapshot.js";
import { exportLoanHistoryToFile } from "../../src/app/exportLoanHistory.js";
import { exportLedgerCsvToFile } from "../../src/app/exportCsv.js";
import { LedgerOperationCoordinator } from "../../src/app/ledgerOperationCoordinator.js";
import { registerReviewLedgerChannels } from "../../electron/ipc/reviewLedgerChannels.js";
import { registerImportsChannels } from "../../electron/ipc/importsChannels.js";
import { registerMortgageImportChannels } from "../../electron/ipc/mortgageImportChannels.js";
import { registerReportsChannels } from "../../electron/ipc/reportsChannels.js";
import { registerRegistriesChannels } from "../../electron/ipc/registriesChannels.js";
import { digestImportBytes, ImportPreviewRegistry } from "../../src/app/import/importPreviewRegistry.js";
import { createAccountLifecycleService } from "../../src/app/accountLifecycleService.js";
import { filterMortgageCashEvents } from "../../src/shared/mortgageCashEvents.js";
import { registerSetupChannels } from "../../electron/ipc/setupChannels.js";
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

async function createContinuityFixture(directory: string, linked: boolean | "unconfirmed") {
  const paths = {
    january: join(directory, "january.html"),
    march: join(directory, "march.html"),
    revisedJanuary: join(directory, "revised-january.html"),
  };
  writeFileSync(paths.january, scheduleHtml, "utf8");
  writeFileSync(paths.march, scheduleHtml.replace("15.01.2026", "05.03.2026")
    .replace("Januar 2026", "Mars 2026").replace("29.01.2026", "29.03.2026"), "utf8");
  writeFileSync(paths.revisedJanuary, scheduleHtml.replace("15.01.2026", "06.05.2026")
    .replace("<td>10,00</td><td>1 100,00</td>", "<td>11,00</td><td>1 101,00</td>"), "utf8");
  const database = createLocalLedgerDatabase({
    dbPath: join(directory, "ledger.sqlite"),
    seedData: {
      household: { id: "household-a", name: "Synthetic household", createdAtIso: "2026-01-01T00:00:00.000Z" },
      accounts: [{ id: "account-a", householdId: "household-a", name: "Current", currencyCode: "NOK" }],
      transactions: linked ? [
        {
          id: "payment-january", householdId: "household-a", accountId: "account-a",
          bookedAtIso: "2026-01-29", amountMinor: -110000, currencyCode: "NOK",
          merchantRaw: "Synthetic lender", sourceReference: "loan-123", sourceType: "manual",
        },
        {
          id: "payment-march", householdId: "household-a", accountId: "account-a",
          bookedAtIso: "2026-03-29", amountMinor: -110000, currencyCode: "NOK",
          merchantRaw: "Synthetic lender", sourceReference: "loan-123", sourceType: "manual",
        },
      ] : [],
      importJobs: [], monthlyCategoryTargets: [],
    },
  });
  database.saveAccountStatementCoveragePeriod({
    id: "coverage-a", accountId: "account-a", startDateIso: "2026-01-01", endDateIso: "2026-06-02",
    currencyCode: "NOK", sourceName: "Synthetic statement", sourceType: "manual",
    confirmed: true, confirmedAtIso: "2026-06-03T00:00:00.000Z",
  });
  const importer = createMortgageBankImportService(database, {
    createId: (() => { let id = 0; return () => `mortgage-${String(++id).padStart(4, "0")}`; })(),
    now: () => new Date("2026-06-04T00:00:00.000Z"),
  });
  const firstPreview = await importer.previewFiles({
    filePaths: [paths.january],
    target: { kind: "new-source-only", label: "Synthetic loan", currencyCode: "NOK" },
    attachmentConfirmed: true,
  });
  const first = importer.acceptPreview(firstPreview.previewId, true);
  const context = { householdId: "household-a", loanId: first.loanId, accountId: "account-a" };
  const service = createMortgageReconciliationService(database);
  const january = service.listCashEvents(context)[0];
  if (january === undefined) throw new Error("Expected January obligation.");
  const proposal = service.previewAutomaticMatches(context).matches
    .find((match) => match.transactionId === "payment-january");
  const decision = linked === true && proposal !== undefined ? service.confirmAutomaticMatch({ ...context, proposal }) : null;
  if (linked === true && decision === null) throw new Error("Expected January payment proposal.");
  return { database, importer, context, service, paths, first, january, decision };
}

describe("mortgage reconciliation", () => {
  it("automatically associates unique covered payments once and respects an explicit unlink", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-automatic-association-"));
    const { database, service, context } = await createContinuityFixture(directory, "unconfirmed");
    try {
      service.savePaymentScope({ ...context, scope: "full" });
      const before = database.getTransactionsForAccount(context.accountId);

      expect(service.associateAutomaticPayments(context)).toMatchObject([
        { action: "confirm", decisionOrigin: "automatic", transactionId: "payment-january" },
      ]);
      expect(service.associateAutomaticPayments(context)).toEqual([]);
      const backupPath = join(directory, "automatic-backup.json");
      createBackupSnapshot({ ...database.loadLedgerSnapshotData(), outputPath: backupPath });
      expect(JSON.parse(readFileSync(backupPath, "utf8"))).toMatchObject({
        metadata: { version: "32" },
        mortgagePaymentDecisions: [{ decisionOrigin: "automatic" }],
      });
      const legacy = JSON.parse(readFileSync(backupPath, "utf8"));
      legacy.metadata.version = "31";
      const version31Path = join(directory, "version-31-backup.json");
      writeFileSync(version31Path, JSON.stringify(legacy), "utf8");
      expect(restoreBackupSnapshot({ snapshotPath: version31Path })).toMatchObject({
        mortgagePaymentDecisions: [{ action: "confirm", decisionOrigin: "automatic" }],
      });
      legacy.metadata.version = "30";
      delete legacy.mortgagePaymentDecisions[0].decisionOrigin;
      const legacyPath = join(directory, "legacy-backup.json");
      writeFileSync(legacyPath, JSON.stringify(legacy), "utf8");
      expect(restoreBackupSnapshot({ snapshotPath: legacyPath })).toMatchObject({
        mortgagePaymentDecisions: [{ action: "confirm", transactionId: "payment-january" }],
        mortgagePaymentScopes: [{ accountId: context.accountId, scope: "full" }],
      });
      const january = service.previewAutomaticMatches(context).associations
        .find((association) => association.transactionId === "payment-january");
      if (january === undefined) throw new Error("Expected the January association.");
      service.unlinkPayment({ ...context, decisionId: january.decisionId });
      expect(service.associateAutomaticPayments(context)).toEqual([]);
      expect(database.getTransactionsForAccount(context.accountId)).toEqual(before);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("keeps ambiguous automatic evidence under review, including after backup restore", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-automatic-ambiguity-"));
    const fixture = await createContinuityFixture(directory, "unconfirmed");
    let { database, service } = fixture;
    const { context } = fixture;
    try {
      expect(service.associateAutomaticPayments(context)).toEqual([]);
      service.savePaymentScope({ ...context, scope: "full" });
      const original = database.loadLedgerSnapshotData();
      const payment = original.transactions.find((transaction) => transaction.id === "payment-january");
      if (payment === undefined) throw new Error("Expected the January payment.");
      database.replaceLedgerSnapshotData({
        ...original,
        transactions: [...original.transactions, { ...payment, id: "competing-payment" }],
      });

      expect(service.associateAutomaticPayments(context)).toEqual([]);
      database.replaceLedgerSnapshotData(original);
      expect(service.associateAutomaticPayments(context)).toHaveLength(1);
      const linked = database.loadLedgerSnapshotData();
      database.replaceLedgerSnapshotData({
        ...linked,
        transactions: [...linked.transactions, { ...payment, id: "competing-payment" }],
      });
      expect(service.previewAutomaticMatches(context).associations).toMatchObject([
        { transactionId: "payment-january", status: "needs-review" },
      ]);
      const snapshotPath = join(directory, "backup.json");
      createBackupSnapshot({ ...database.loadLedgerSnapshotData(), outputPath: snapshotPath });
      database.close();
      database = createLocalLedgerDatabase({ dbPath: join(directory, "restored.sqlite") });
      database.replaceLedgerSnapshotData(restoreBackupSnapshot({ snapshotPath }));
      service = createMortgageReconciliationService(database);
      expect(database.listMortgagePaymentDecisions(context.householdId)).toMatchObject([
        { transactionId: "payment-january", decisionOrigin: "automatic" },
      ]);
      expect(service.previewAutomaticMatches(context).associations).toMatchObject([
        { transactionId: "payment-january", status: "needs-review" },
      ]);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it.each(["confirm", "unlink"] as const)(
    "keeps an automatic link under review after ambiguity clears until the user chooses to %s",
    async (action) => {
      const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-persistent-review-"));
      const fixture = await createContinuityFixture(directory, "unconfirmed");
      let { database, service } = fixture;
      const { context } = fixture;
      try {
        service.savePaymentScope({ ...context, scope: "full" });
        expect(service.associateAutomaticPayments(context)).toHaveLength(1);
        const linked = database.loadLedgerSnapshotData();
        const payment = linked.transactions.find((transaction) => transaction.id === "payment-january");
        if (payment === undefined) throw new Error("Expected the January payment.");
        database.replaceLedgerSnapshotData({
          ...linked,
          transactions: [...linked.transactions, { ...payment, id: "competing-payment" }],
        });
        service.associateAutomaticPayments(context);
        expect(service.previewAutomaticMatches(context).associations).toMatchObject([
          { transactionId: "payment-january", status: "needs-review" },
        ]);
        const recorded = database.listMortgagePaymentDecisions(context.householdId);
        service.associateAutomaticPayments(context);
        service.previewAutomaticMatches(context);
        expect(database.listMortgagePaymentDecisions(context.householdId)).toEqual(recorded);
        const ambiguous = database.loadLedgerSnapshotData();
        database.replaceLedgerSnapshotData({
          ...ambiguous,
          transactions: ambiguous.transactions.filter((transaction) => transaction.id !== "competing-payment"),
        });
        const snapshotPath = join(directory, "backup.json");
        createBackupSnapshot({ ...database.loadLedgerSnapshotData(), outputPath: snapshotPath });
        const oldFormat = JSON.parse(readFileSync(snapshotPath, "utf8"));
        oldFormat.metadata.version = "31";
        const invalidOldPath = join(directory, "invalid-version-31.json");
        writeFileSync(invalidOldPath, JSON.stringify(oldFormat), "utf8");
        expect(() => restoreBackupSnapshot({ snapshotPath: invalidOldPath })).toThrow(/mortgage payment decisions/i);
        database.close();
        database = createLocalLedgerDatabase({ dbPath: join(directory, "restored.sqlite") });
        database.replaceLedgerSnapshotData(restoreBackupSnapshot({ snapshotPath }));
        service = createMortgageReconciliationService(database);
        const preview = service.previewAutomaticMatches(context);
        const association = preview.associations.find((entry) => entry.transactionId === "payment-january");
        expect(association).toMatchObject({ status: "needs-review" });
        if (association === undefined) throw new Error("Expected the original association.");
        if (action === "confirm") {
          if (association.reviewProposal === null) throw new Error("Expected a current review proposal.");
          service.reconfirmPayment({ ...context, decisionId: association.decisionId, proposal: association.reviewProposal });
        } else {
          service.unlinkPayment({ ...context, decisionId: association.decisionId });
        }
        expect(service.associateAutomaticPayments(context)).toEqual([]);
        const associations = service.previewAutomaticMatches(context).associations;
        expect(associations).toHaveLength(action === "confirm" ? 1 : 0);
        expect(associations).toMatchObject(action === "confirm"
          ? [{ transactionId: "payment-january", status: "linked", decisionOrigin: "user" }]
          : []);
        expect(database.getTransactionsForAccount(context.accountId)).toEqual(linked.transactions);
      } finally {
        database.close();
        rmSync(directory, { recursive: true, force: true });
      }
    }
  );

  it("requires review of an automatic link when the selected payment account changes", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-automatic-scope-"));
    const { database, service, context } = await createContinuityFixture(directory, "unconfirmed");
    try {
      const original = database.loadLedgerSnapshotData();
      database.replaceLedgerSnapshotData({
        ...original,
        accounts: [...original.accounts, {
          id: "account-b", householdId: context.householdId, name: "Other", currencyCode: "NOK",
        }],
      });

      service.savePaymentScope({ ...context, scope: "full" });
      expect(service.associateAutomaticPayments(context)).toHaveLength(1);
      service.savePaymentScope({ ...context, accountId: "account-b", scope: "full" });
      expect(service.previewAutomaticMatches(context).associations).toMatchObject([
        { transactionId: "payment-january", status: "needs-review" },
      ]);
      service.associateAutomaticPayments({ ...context, accountId: "account-b" });
      service.savePaymentScope({ ...context, scope: "full" });
      expect(service.previewAutomaticMatches(context).associations).toMatchObject([
        { transactionId: "payment-january", status: "needs-review" },
      ]);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it.each(["scope", "coverage", "loan"] as const)(
    "retains an already-needed mortgage review when a %s change fails",
    async (operation) => {
      const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-existing-review-change-"));
      const { database, service, context, importer } = await createContinuityFixture(directory, "unconfirmed");
      try {
        const other = database.createAccount({
          householdId: context.householdId, accountName: "Other", currencyCode: "NOK",
        });
        service.savePaymentScope({ ...context, scope: "full" });
        service.associateAutomaticPayments(context);
        const competing = submitManualEntry({
          householdId: context.householdId, accountId: context.accountId, bookedAtIso: "2026-01-29",
          amountMinor: -110000, currencyCode: "NOK", merchantRaw: "Another synthetic payment",
        }, [], database);
        if (!competing.ok) throw new Error("Expected a competing payment.");
        const decisions = database.listMortgagePaymentDecisions(context.householdId);
        const handlers = new Map<string, (...args: unknown[]) => unknown>();
        const ipcMain = { handle: (name: string, handler: (...args: unknown[]) => unknown) => handlers.set(name, handler) };
        const runtimeState = { ledgerGeneration: 0, databaseGeneration: 0 };
        const shared = {
          ipcMain,
          assertTrustedRenderer: () => undefined,
          localLedgerDatabase: database,
          mortgageReconciliationService: service,
          sampleHousehold: { id: context.householdId, name: "Synthetic household", createdAtIso: "2026-01-01T00:00:00Z" },
          runtimeState,
          ledgerOperationCoordinator: new LedgerOperationCoordinator(),
        };
        registerMortgageImportChannels({ ...shared, mortgageBankImportService: importer } as never);
        registerReportsChannels(shared as never);
        registerRegistriesChannels({ ...shared, loanRegistry: createLoanRegistry(database) } as never);
        const cases = {
          scope: {
            channel: "mortgageImport:savePaymentScope", table: "mortgage_payment_scopes", action: "INSERT",
            request: { loanId: context.loanId, accountId: other.id, scope: "full" },
          },
          coverage: {
            channel: "accountCoverage:period:save", table: "account_statement_coverage_periods", action: "INSERT",
            request: {
              id: "coverage-a", accountId: context.accountId, startDateIso: "2026-01-01", endDateIso: "2026-01-28",
              currencyCode: "NOK", sourceName: "Synthetic statement", sourceType: "manual", confirmed: true,
              confirmedAtIso: "2026-06-03T00:00:00.000Z",
            },
          },
          loan: {
            channel: "loanRegistry:recordChange", table: "loan_change_events", action: "INSERT",
            request: {
              loanId: context.loanId, effectiveDateIso: "2026-01-15",
              change: { kind: "extra-repayment", amountMinor: 50000 },
            },
          },
        };
        const scenario = cases[operation];
        const connection = new DatabaseSync(join(directory, "ledger.sqlite"));
        try {
          connection.exec(`CREATE TRIGGER reject_test_write BEFORE ${scenario.action} ON ${scenario.table}
            BEGIN SELECT RAISE(FAIL, 'Injected write failure'); END`);
          const handler = handlers.get(scenario.channel);
          if (handler === undefined) throw new Error("Change channel was not registered.");
          await expect(handler({}, scenario.request)).rejects.toThrow("Injected write failure");
          expect(database.listMortgagePaymentDecisions(context.householdId)).toEqual([
            ...decisions,
            expect.objectContaining({ action: "review", transactionId: "payment-january" }),
          ]);
          expect(runtimeState.ledgerGeneration).toBe(1);
          connection.exec("DROP TRIGGER reject_test_write");
          await handler({}, scenario.request);
        } finally {
          connection.close();
        }
      } finally {
        database.close();
        rmSync(directory, { recursive: true, force: true });
      }
    }
  );

  it.each(["currency", "correction", "import", "undo"] as const)(
    "retains an already-needed mortgage review when %s fails",
    async (operation) => {
      const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-existing-review-ledger-"));
      const { database, service, context, importer } = await createContinuityFixture(directory, "unconfirmed");
      try {
        service.savePaymentScope({ ...context, scope: "full" });
        service.associateAutomaticPayments(context);
        const competing = submitManualEntry({
          householdId: context.householdId, accountId: context.accountId, bookedAtIso: "2026-01-29",
          amountMinor: -110000, currencyCode: "NOK", merchantRaw: "Another synthetic payment",
        }, [], database);
        if (!competing.ok) throw new Error("Expected a competing payment.");
        const unknown = submitManualEntry({
          householdId: context.householdId, accountId: context.accountId, bookedAtIso: "2026-01-30",
          amountMinor: -105000, merchantRaw: "Synthetic unknown currency",
        }, [], database);
        if (!unknown.ok) throw new Error("Expected an unknown-currency payment.");
        const candidate = service.previewAutomaticMatches(context).currencyUnknownCandidates
          .find((entry) => entry.transactionId === unknown.transaction.id);
        if (candidate === undefined) throw new Error("Expected an unknown-currency candidate.");
        const imported = runCsvImportWorkflow({
          rows: parseCsvText([
            "Utført dato;Beskrivelse;Beløp ut;Valuta",
            "15.02.2026;Synthetic purchase;-10.00;NOK",
            "29.01.2026;Synthetic unresolved;invalid;NOK",
          ].join("\n")),
          filePath: "synthetic.csv", householdId: context.householdId, accountId: context.accountId,
          importJobId: "correction-import", sourceIdentity: "correction-synthetic",
          sourceScope: "synthetic.csv", startedAtIso: "2026-02-01T00:00:00Z",
          finishedAtIso: "2026-02-01T00:00:01Z",
        }, { categoryRules: new Map(), ...database });
        if (!imported.ok) throw new Error("Expected a reviewable import.");
        const item = database.listImportReviewItems(context.householdId)[0];
        if (item === undefined) throw new Error("Expected an unresolved import item.");
        const csvPath = join(directory, "new.csv");
        writeFileSync(csvPath, [
          "Utført dato;Beskrivelse;Beløp ut;Valuta",
          "03.02.2026;Another synthetic purchase;-20.00;NOK",
        ].join("\n"), "utf8");
        const registry = new ImportPreviewRegistry();
        const previewId = registry.create({
          format: "csv", filePath: csvPath, fileDigest: digestImportBytes(readFileSync(csvPath)),
          householdId: context.householdId, accountId: context.accountId,
        });
        const decisions = database.listMortgagePaymentDecisions(context.householdId);
        const handlers = new Map<string, (...args: unknown[]) => unknown>();
        const ipcMain = { handle: (name: string, handler: (...args: unknown[]) => unknown) => handlers.set(name, handler) };
        const runtimeState = { ledgerGeneration: 0, databaseGeneration: 0 };
        const shared = {
          ipcMain,
          assertTrustedRenderer: () => undefined,
          localLedgerDatabase: database,
          mortgageReconciliationService: service,
          sampleHousehold: { id: context.householdId, name: "Synthetic household", createdAtIso: "2026-01-01T00:00:00Z" },
          runtimeState,
          learnedCategoryRules: new Map(),
          ledgerOperationCoordinator: new LedgerOperationCoordinator(),
        };
        registerMortgageImportChannels({ ...shared, mortgageBankImportService: importer } as never);
        registerReviewLedgerChannels({ ...shared, applyTransactionListTestControl: async () => undefined } as never);
        registerImportsChannels({
          ...shared, importPreviewRegistry: registry, activeImportPreflights: new Map(),
          resolveDefaultAccountId: () => context.accountId, accountBelongsToHousehold: () => true,
          applyRuntimeLedgerSnapshot: () => undefined,
        } as never);
        const cases = {
          currency: {
            channel: "mortgageImport:confirmPaymentCurrency", action: "UPDATE",
            request: { loanId: context.loanId, accountId: context.accountId, candidate, currencyCode: "NOK" },
          },
          correction: {
            channel: "importReview:correct", action: "INSERT",
            request: {
              reviewItemId: item.id,
              correction: {
                bookedAtIso: "2026-02-03", amountMinor: -3000, currencyCode: "NOK",
                merchantRaw: "Synthetic corrected purchase", accountId: context.accountId,
              },
            },
          },
          import: {
            channel: "import:csv", action: "INSERT",
            request: { filePath: csvPath, accountId: context.accountId, previewId },
          },
          undo: { channel: "import:history:undo", action: "DELETE", request: competing.importJobId },
        };
        const scenario = cases[operation];
        const connection = new DatabaseSync(join(directory, "ledger.sqlite"));
        try {
          connection.exec(`CREATE TRIGGER reject_test_write BEFORE ${scenario.action} ON transactions
            BEGIN SELECT RAISE(FAIL, 'Injected write failure'); END`);
          const handler = handlers.get(scenario.channel);
          if (handler === undefined) throw new Error("Ledger channel was not registered.");
          await expect(handler({}, scenario.request)).rejects.toThrow("Injected write failure");
          expect(database.listMortgagePaymentDecisions(context.householdId)).toEqual([
            ...decisions,
            expect.objectContaining({ action: "review", transactionId: "payment-january" }),
          ]);
          expect(runtimeState.ledgerGeneration).toBe(1);
          connection.exec("DROP TRIGGER reject_test_write");
          await handler({}, scenario.request);
        } finally {
          connection.close();
        }
      } finally {
        database.close();
        rmSync(directory, { recursive: true, force: true });
      }
    }
  );

  it("rolls back a payment scope change if its required mortgage review cannot be recorded", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-scope-atomicity-"));
    const { database, service, context, importer } = await createContinuityFixture(directory, "unconfirmed");
    try {
      const other = database.createAccount({
        householdId: context.householdId, accountName: "Other", currencyCode: "NOK",
      });
      service.savePaymentScope({ ...context, scope: "full" });
      service.associateAutomaticPayments(context);
      const scope = service.getPaymentScope(context);
      const decisions = database.listMortgagePaymentDecisions(context.householdId);
      const handlers = new Map<string, (...args: unknown[]) => unknown>();
      const runtimeState = { ledgerGeneration: 0, databaseGeneration: 0 };
      registerMortgageImportChannels({
        ipcMain: {
          handle: (name: string, handler: (...args: unknown[]) => unknown) => handlers.set(name, handler),
        },
        assertTrustedRenderer: () => undefined,
        localLedgerDatabase: database,
        mortgageBankImportService: importer,
        mortgageReconciliationService: service,
        runtimeState,
        ledgerOperationCoordinator: new LedgerOperationCoordinator(),
      } as never);
      const connection = new DatabaseSync(join(directory, "ledger.sqlite"));
      try {
        connection.exec(`
          CREATE TRIGGER reject_mortgage_review BEFORE INSERT ON mortgage_payment_decisions
          WHEN json_extract(NEW.decision_json, '$.action') = 'review'
          BEGIN SELECT RAISE(FAIL, 'Injected mortgage review failure'); END
        `);
        const saveScope = handlers.get("mortgageImport:savePaymentScope");
        if (saveScope === undefined) throw new Error("Mortgage scope channel was not registered.");
        const request = { loanId: context.loanId, accountId: other.id, scope: "full" };
        await expect(saveScope({}, request)).rejects.toThrow(/review/i);
        expect(service.getPaymentScope(context)).toEqual(scope);
        expect(database.listMortgagePaymentDecisions(context.householdId)).toEqual(decisions);
        expect(runtimeState.ledgerGeneration).toBe(0);
        connection.exec("DROP TRIGGER reject_mortgage_review");
        expect(await saveScope({}, request)).toMatchObject({ accountId: other.id, scope: "full" });
        expect(service.previewAutomaticMatches(context).associations).toMatchObject([
          { transactionId: "payment-january", status: "needs-review" },
        ]);
      } finally {
        connection.close();
      }
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("rolls back a statement coverage change if its required mortgage review cannot be recorded", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-coverage-atomicity-"));
    const { database, service, context } = await createContinuityFixture(directory, "unconfirmed");
    try {
      service.savePaymentScope({ ...context, scope: "full" });
      service.associateAutomaticPayments(context);
      const coverage = database.listAccountStatementCoveragePeriods(context.accountId);
      const decisions = database.listMortgagePaymentDecisions(context.householdId);
      const handlers = new Map<string, (...args: unknown[]) => unknown>();
      const runtimeState = { ledgerGeneration: 0, databaseGeneration: 0 };
      registerReportsChannels({
        ipcMain: {
          handle: (name: string, handler: (...args: unknown[]) => unknown) => handlers.set(name, handler),
        },
        assertTrustedRenderer: () => undefined,
        localLedgerDatabase: database,
        mortgageReconciliationService: service,
        sampleHousehold: { id: context.householdId, name: "Synthetic household", createdAtIso: "2026-01-01T00:00:00Z" },
        runtimeState,
        ledgerOperationCoordinator: new LedgerOperationCoordinator(),
      } as never);
      const connection = new DatabaseSync(join(directory, "ledger.sqlite"));
      try {
        connection.exec(`
          CREATE TRIGGER reject_mortgage_review BEFORE INSERT ON mortgage_payment_decisions
          WHEN json_extract(NEW.decision_json, '$.action') = 'review'
          BEGIN SELECT RAISE(FAIL, 'Injected mortgage review failure'); END
        `);
        const saveCoverage = handlers.get("accountCoverage:period:save");
        if (saveCoverage === undefined) throw new Error("Coverage save channel was not registered.");
        const request = {
          id: "coverage-a", accountId: context.accountId, startDateIso: "2026-01-01", endDateIso: "2026-01-28",
          currencyCode: "NOK", sourceName: "Synthetic statement", sourceType: "manual", confirmed: true,
          confirmedAtIso: "2026-06-03T00:00:00.000Z",
        };
        await expect(saveCoverage({}, request)).rejects.toThrow(/review/i);
        expect(database.listAccountStatementCoveragePeriods(context.accountId)).toEqual(coverage);
        expect(database.listMortgagePaymentDecisions(context.householdId)).toEqual(decisions);
        expect(runtimeState.ledgerGeneration).toBe(0);
        connection.exec("DROP TRIGGER reject_mortgage_review");
        expect(await saveCoverage({}, request)).toEqual(request);
        expect(service.previewAutomaticMatches(context).associations).toMatchObject([
          { transactionId: "payment-january", status: "needs-review" },
        ]);
      } finally {
        connection.close();
      }
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("rolls back a currency confirmation if its automatic mortgage association cannot be recorded", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-currency-atomicity-"));
    const { database, service, context, importer } = await createContinuityFixture(directory, "unconfirmed");
    try {
      const snapshot = database.loadLedgerSnapshotData();
      database.replaceLedgerSnapshotData({
        ...snapshot,
        transactions: snapshot.transactions.map((transaction) => {
          if (transaction.id !== "payment-january") return transaction;
          const { currencyCode: _currencyCode, ...withoutCurrency } = transaction;
          return withoutCurrency;
        }),
      });
      service.savePaymentScope({ ...context, scope: "full" });
      const candidate = service.previewAutomaticMatches(context).currencyUnknownCandidates
        .find((entry) => entry.transactionId === "payment-january");
      if (candidate === undefined) throw new Error("Expected a candidate with unknown currency.");
      const before = database.getTransactionById(candidate.transactionId);
      const decisions = database.listMortgagePaymentDecisions(context.householdId);
      const handlers = new Map<string, (...args: unknown[]) => unknown>();
      const runtimeState = { ledgerGeneration: 0, databaseGeneration: 0 };
      registerMortgageImportChannels({
        ipcMain: {
          handle: (name: string, handler: (...args: unknown[]) => unknown) => handlers.set(name, handler),
        },
        assertTrustedRenderer: () => undefined,
        localLedgerDatabase: database,
        mortgageBankImportService: importer,
        mortgageReconciliationService: service,
        runtimeState,
        ledgerOperationCoordinator: new LedgerOperationCoordinator(),
      } as never);
      const connection = new DatabaseSync(join(directory, "ledger.sqlite"));
      try {
        connection.exec(`
          CREATE TRIGGER reject_mortgage_confirmation BEFORE INSERT ON mortgage_payment_decisions
          BEGIN SELECT RAISE(FAIL, 'Injected mortgage association failure'); END
        `);
        const confirmCurrency = handlers.get("mortgageImport:confirmPaymentCurrency");
        if (confirmCurrency === undefined) throw new Error("Currency confirmation channel was not registered.");
        const request = { loanId: context.loanId, accountId: context.accountId, candidate, currencyCode: "NOK" };
        await expect(confirmCurrency({}, request)).rejects.toThrow(/association/i);
        expect(database.getTransactionById(candidate.transactionId)).toEqual(before);
        expect(database.listMortgagePaymentDecisions(context.householdId)).toEqual(decisions);
        expect(runtimeState.ledgerGeneration).toBe(0);
        connection.exec("DROP TRIGGER reject_mortgage_confirmation");
        expect(await confirmCurrency({}, request)).toMatchObject({ currencyCode: "NOK" });
        expect(service.previewAutomaticMatches(context).associations).toMatchObject([
          { transactionId: "payment-january", status: "linked" },
        ]);
      } finally {
        connection.close();
      }
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("rolls back a loan change if its required mortgage review cannot be recorded", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-loan-change-atomicity-"));
    const { database, service, context } = await createContinuityFixture(directory, "unconfirmed");
    try {
      service.savePaymentScope({ ...context, scope: "full" });
      service.associateAutomaticPayments(context);
      const history = database.listLoanChangeEvents(context.householdId, context.loanId);
      const decisions = database.listMortgagePaymentDecisions(context.householdId);
      const handlers = new Map<string, (...args: unknown[]) => unknown>();
      const runtimeState = { ledgerGeneration: 0, databaseGeneration: 0 };
      registerRegistriesChannels({
        ipcMain: {
          handle: (name: string, handler: (...args: unknown[]) => unknown) => handlers.set(name, handler),
        },
        assertTrustedRenderer: () => undefined,
        localLedgerDatabase: database,
        loanRegistry: createLoanRegistry(database),
        mortgageReconciliationService: service,
        sampleHousehold: { id: context.householdId, name: "Synthetic household", createdAtIso: "2026-01-01T00:00:00Z" },
        runtimeState,
        ledgerOperationCoordinator: new LedgerOperationCoordinator(),
      } as never);
      const connection = new DatabaseSync(join(directory, "ledger.sqlite"));
      try {
        connection.exec(`
          CREATE TRIGGER reject_mortgage_review BEFORE INSERT ON mortgage_payment_decisions
          WHEN json_extract(NEW.decision_json, '$.action') = 'review'
          BEGIN SELECT RAISE(FAIL, 'Injected mortgage review failure'); END
        `);
        const recordChange = handlers.get("loanRegistry:recordChange");
        if (recordChange === undefined) throw new Error("Loan change channel was not registered.");
        const request = {
          loanId: context.loanId, effectiveDateIso: "2026-01-15",
          change: { kind: "extra-repayment", amountMinor: 50000 },
        };
        await expect(recordChange({}, request)).rejects.toThrow(/review/i);
        expect(database.listLoanChangeEvents(context.householdId, context.loanId)).toEqual(history);
        expect(database.listMortgagePaymentDecisions(context.householdId)).toEqual(decisions);
        expect(runtimeState.ledgerGeneration).toBe(0);
        connection.exec("DROP TRIGGER reject_mortgage_review");
        expect(await recordChange({}, request)).toMatchObject(request);
        expect(service.previewAutomaticMatches(context).associations).toMatchObject([
          { transactionId: "payment-january", status: "needs-review" },
        ]);
      } finally {
        connection.close();
      }
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("keeps an automatic payment under review when a competing manual transaction is later removed", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-manual-ambiguity-"));
    const { database, service, context } = await createContinuityFixture(directory, "unconfirmed");
    try {
      service.savePaymentScope({ ...context, scope: "full" });
      service.associateAutomaticPayments(context);
      const handlers = new Map<string, (...args: unknown[]) => unknown>();
      registerReviewLedgerChannels({
        ipcMain: {
          handle: (name: string, handler: (...args: unknown[]) => unknown) => handlers.set(name, handler),
        },
        assertTrustedRenderer: () => undefined,
        localLedgerDatabase: database,
        mortgageReconciliationService: service,
        sampleHousehold: { id: context.householdId, name: "Synthetic household", createdAtIso: "2026-01-01T00:00:00Z" },
        runtimeState: { ledgerGeneration: 0, databaseGeneration: 0 },
        learnedCategoryRules: new Map(),
        ledgerOperationCoordinator: new LedgerOperationCoordinator(),
        applyTransactionListTestControl: async () => undefined,
      } as never);
      const addManual = handlers.get("transaction:addManual");
      if (addManual === undefined) throw new Error("Manual entry channel was not registered.");
      const result = await addManual({}, {
        householdId: context.householdId, accountId: context.accountId, bookedAtIso: "2026-01-29",
        amountMinor: -110000, currencyCode: "NOK", merchantRaw: "Another synthetic payment",
      }) as { ok: boolean; transaction?: { id: string } };
      expect(result.ok).toBe(true);
      if (result.transaction === undefined) throw new Error("Expected the manual transaction.");
      expect(service.previewAutomaticMatches(context).associations).toMatchObject([
        { transactionId: "payment-january", status: "needs-review" },
      ]);
      const snapshot = database.loadLedgerSnapshotData();
      database.replaceLedgerSnapshotData({
        ...snapshot, transactions: snapshot.transactions.filter((transaction) => transaction.id !== result.transaction?.id),
      });
      expect(service.previewAutomaticMatches(context).associations).toMatchObject([
        { transactionId: "payment-january", status: "needs-review" },
      ]);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("retains an already-needed review when a later manual entry fails", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-existing-review-atomicity-"));
    const { database, service, context } = await createContinuityFixture(directory, "unconfirmed");
    try {
      service.savePaymentScope({ ...context, scope: "full" });
      service.associateAutomaticPayments(context);
      const competing = submitManualEntry({
        householdId: context.householdId, accountId: context.accountId, bookedAtIso: "2026-01-29",
        amountMinor: -110000, currencyCode: "NOK", merchantRaw: "Another synthetic payment",
      }, [], database);
      if (!competing.ok) throw new Error("Expected a competing payment.");
      const before = database.getTransactionsForAccount(context.accountId);
      const decisions = database.listMortgagePaymentDecisions(context.householdId);
      const handlers = new Map<string, (...args: unknown[]) => unknown>();
      const runtimeState = { ledgerGeneration: 0, databaseGeneration: 0 };
      registerReviewLedgerChannels({
        ipcMain: {
          handle: (name: string, handler: (...args: unknown[]) => unknown) => handlers.set(name, handler),
        },
        assertTrustedRenderer: () => undefined,
        localLedgerDatabase: database,
        mortgageReconciliationService: service,
        sampleHousehold: { id: context.householdId, name: "Synthetic household", createdAtIso: "2026-01-01T00:00:00Z" },
        runtimeState,
        learnedCategoryRules: new Map(),
        ledgerOperationCoordinator: new LedgerOperationCoordinator(),
        applyTransactionListTestControl: async () => undefined,
      } as never);
      const connection = new DatabaseSync(join(directory, "ledger.sqlite"));
      try {
        connection.exec(`CREATE TRIGGER reject_manual_write BEFORE INSERT ON transactions
          BEGIN SELECT RAISE(FAIL, 'Injected manual write failure'); END`);
        const addManual = handlers.get("transaction:addManual");
        if (addManual === undefined) throw new Error("Manual entry channel was not registered.");
        const request = {
          householdId: context.householdId, accountId: context.accountId, bookedAtIso: "2026-02-02",
          amountMinor: -2000, currencyCode: "NOK", merchantRaw: "Synthetic purchase",
        };
        await expect(addManual({}, request)).rejects.toThrow("Injected manual write failure");
        expect(database.getTransactionsForAccount(context.accountId)).toEqual(before);
        expect(database.listMortgagePaymentDecisions(context.householdId)).toEqual([
          ...decisions,
          expect.objectContaining({ action: "review", transactionId: "payment-january" }),
        ]);
        expect(runtimeState.ledgerGeneration).toBe(1);
        connection.exec("DROP TRIGGER reject_manual_write");
        expect(await addManual({}, request)).toMatchObject({ ok: true });
      } finally {
        connection.close();
      }
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("rolls back a competing manual payment if its required mortgage review cannot be recorded", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-review-atomicity-"));
    const { database, service, context } = await createContinuityFixture(directory, "unconfirmed");
    try {
      service.savePaymentScope({ ...context, scope: "full" });
      service.associateAutomaticPayments(context);
      const before = database.getTransactionsForAccount(context.accountId);
      const decisions = database.listMortgagePaymentDecisions(context.householdId);
      const triggerConnection = new DatabaseSync(join(directory, "ledger.sqlite"));
      try {
        triggerConnection.exec(`
          CREATE TRIGGER reject_mortgage_review BEFORE INSERT ON mortgage_payment_decisions
          WHEN json_extract(NEW.decision_json, '$.action') = 'review'
          BEGIN SELECT RAISE(FAIL, 'Injected mortgage review failure'); END
        `);
      } finally {
        triggerConnection.close();
      }
      const handlers = new Map<string, (...args: unknown[]) => unknown>();
      registerReviewLedgerChannels({
        ipcMain: {
          handle: (name: string, handler: (...args: unknown[]) => unknown) => handlers.set(name, handler),
        },
        assertTrustedRenderer: () => undefined,
        localLedgerDatabase: database,
        mortgageReconciliationService: service,
        sampleHousehold: { id: context.householdId, name: "Synthetic household", createdAtIso: "2026-01-01T00:00:00Z" },
        runtimeState: { ledgerGeneration: 0, databaseGeneration: 0 },
        learnedCategoryRules: new Map(),
        ledgerOperationCoordinator: new LedgerOperationCoordinator(),
        applyTransactionListTestControl: async () => undefined,
      } as never);
      const addManual = handlers.get("transaction:addManual");
      if (addManual === undefined) throw new Error("Manual entry channel was not registered.");
      await expect(addManual({}, {
        householdId: context.householdId, accountId: context.accountId, bookedAtIso: "2026-01-29",
        amountMinor: -110000, currencyCode: "NOK", merchantRaw: "Another synthetic payment",
      })).rejects.toThrow();
      expect(database.getTransactionsForAccount(context.accountId)).toEqual(before);
      expect(database.listMortgagePaymentDecisions(context.householdId)).toEqual(decisions);
      expect(service.previewAutomaticMatches(context).associations).toMatchObject([
        { transactionId: "payment-january", status: "linked" },
      ]);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("rolls back an import correction if its required mortgage review cannot be recorded", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-correction-atomicity-"));
    const { database, service, context } = await createContinuityFixture(directory, "unconfirmed");
    try {
      service.savePaymentScope({ ...context, scope: "full" });
      service.associateAutomaticPayments(context);
      const imported = runCsvImportWorkflow({
        rows: parseCsvText([
          "Utført dato;Beskrivelse;Beløp ut;Valuta",
          "15.02.2026;Synthetic purchase;-10.00;NOK",
          "29.01.2026;Another synthetic lender;invalid;NOK",
        ].join("\n")),
        filePath: "synthetic.csv", householdId: context.householdId, accountId: context.accountId,
        importJobId: "correction-import", sourceIdentity: "correction-synthetic",
        sourceScope: "synthetic.csv", startedAtIso: "2026-02-01T00:00:00Z",
        finishedAtIso: "2026-02-01T00:00:01Z",
      }, { categoryRules: new Map(), ...database });
      expect(imported.ok).toBe(true);
      const item = database.listImportReviewItems(context.householdId)[0];
      if (item === undefined) throw new Error("Expected an unresolved import item.");
      const before = database.getTransactionsForAccount(context.accountId);
      const decisions = database.listMortgagePaymentDecisions(context.householdId);
      const handlers = new Map<string, (...args: unknown[]) => unknown>();
      registerReviewLedgerChannels({
        ipcMain: {
          handle: (name: string, handler: (...args: unknown[]) => unknown) => handlers.set(name, handler),
        },
        assertTrustedRenderer: () => undefined,
        localLedgerDatabase: database,
        mortgageReconciliationService: service,
        sampleHousehold: { id: context.householdId, name: "Synthetic household", createdAtIso: "2026-01-01T00:00:00Z" },
        runtimeState: { ledgerGeneration: 0, databaseGeneration: 0 },
        learnedCategoryRules: new Map(),
        ledgerOperationCoordinator: new LedgerOperationCoordinator(),
        applyTransactionListTestControl: async () => undefined,
      } as never);
      const connection = new DatabaseSync(join(directory, "ledger.sqlite"));
      try {
        connection.exec(`
          CREATE TRIGGER reject_mortgage_review BEFORE INSERT ON mortgage_payment_decisions
          WHEN json_extract(NEW.decision_json, '$.action') = 'review'
          BEGIN SELECT RAISE(FAIL, 'Injected mortgage review failure'); END
        `);
        const correct = handlers.get("importReview:correct");
        if (correct === undefined) throw new Error("Import correction channel was not registered.");
        const request = {
          reviewItemId: item.id,
          correction: {
            bookedAtIso: "2026-01-29", amountMinor: -110000, currencyCode: "NOK",
            merchantRaw: "Another synthetic lender", accountId: context.accountId,
          },
        };
        await expect(correct({}, request)).rejects.toThrow(/review/i);
        expect(database.getTransactionsForAccount(context.accountId)).toEqual(before);
        expect(database.listMortgagePaymentDecisions(context.householdId)).toEqual(decisions);
        expect(database.listImportReviewItems(context.householdId)[0]).toMatchObject({ status: "unresolved" });
        connection.exec("DROP TRIGGER reject_mortgage_review");
        expect(await correct({}, request)).toMatchObject({ ok: true });
        expect(service.previewAutomaticMatches(context).associations).toMatchObject([
          { transactionId: "payment-january", status: "needs-review" },
        ]);
      } finally {
        connection.close();
      }
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("rolls back a statement import if its required mortgage review cannot be recorded", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-import-atomicity-"));
    const { database, service, context } = await createContinuityFixture(directory, "unconfirmed");
    try {
      service.savePaymentScope({ ...context, scope: "full" });
      service.associateAutomaticPayments(context);
      const before = database.getTransactionsForAccount(context.accountId);
      const decisions = database.listMortgagePaymentDecisions(context.householdId);
      const csvPath = join(directory, "competing.csv");
      writeFileSync(csvPath, [
        "Utført dato;Beskrivelse;Beløp ut;Valuta;Melding/KID/Fakt.nr",
        "29.01.2026;Another synthetic lender;-1100.00;NOK;loan-123",
      ].join("\n"), "utf8");
      const registry = new ImportPreviewRegistry();
      const previewId = registry.create({
        format: "csv", filePath: csvPath, fileDigest: digestImportBytes(readFileSync(csvPath)),
        householdId: context.householdId, accountId: context.accountId,
      });
      const handlers = new Map<string, (...args: unknown[]) => unknown>();
      registerImportsChannels({
        ipcMain: {
          handle: (name: string, handler: (...args: unknown[]) => unknown) => handlers.set(name, handler),
        },
        assertTrustedRenderer: () => undefined,
        localLedgerDatabase: database,
        mortgageReconciliationService: service,
        sampleHousehold: { id: context.householdId, name: "Synthetic household", createdAtIso: "2026-01-01T00:00:00Z" },
        runtimeState: { ledgerGeneration: 0, databaseGeneration: 0 },
        learnedCategoryRules: new Map(),
        importPreviewRegistry: registry,
        ledgerOperationCoordinator: new LedgerOperationCoordinator(),
        activeImportPreflights: new Map(),
        resolveDefaultAccountId: () => context.accountId,
        accountBelongsToHousehold: (accountId: string, householdId: string) =>
          accountId === context.accountId && householdId === context.householdId,
        applyRuntimeLedgerSnapshot: () => undefined,
      } as never);
      const connection = new DatabaseSync(join(directory, "ledger.sqlite"));
      try {
        connection.exec(`
          CREATE TRIGGER reject_mortgage_review BEFORE INSERT ON mortgage_payment_decisions
          WHEN json_extract(NEW.decision_json, '$.action') = 'review'
          BEGIN SELECT RAISE(FAIL, 'Injected mortgage review failure'); END
        `);
        const importCsv = handlers.get("import:csv");
        if (importCsv === undefined) throw new Error("CSV import channel was not registered.");
        await expect(importCsv({}, { filePath: csvPath, accountId: context.accountId, previewId })).rejects.toThrow();
        expect(database.getTransactionsForAccount(context.accountId)).toEqual(before);
        expect(database.listMortgagePaymentDecisions(context.householdId)).toEqual(decisions);
        connection.exec("DROP TRIGGER reject_mortgage_review");
        expect(await importCsv({}, { filePath: csvPath, accountId: context.accountId, previewId }))
          .toMatchObject({ ok: true, transactionCount: 1 });
        expect(service.previewAutomaticMatches(context).associations).toMatchObject([
          { transactionId: "payment-january", status: "needs-review" },
        ]);
      } finally {
        connection.close();
      }
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("rolls back import undo if its required mortgage review cannot be recorded", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-undo-atomicity-"));
    const { database, service, context } = await createContinuityFixture(directory, "unconfirmed");
    try {
      const snapshot = database.loadLedgerSnapshotData();
      const payment = snapshot.transactions.find((transaction) => transaction.id === "payment-january");
      if (payment === undefined) throw new Error("Expected the January payment.");
      database.replaceLedgerSnapshotData({
        ...snapshot,
        transactions: snapshot.transactions.filter((transaction) => transaction.id !== payment.id),
      });
      database.appendManualEntry({
        id: "synthetic-import", householdId: context.householdId, sourceType: "manual",
        sourceName: "synthetic-entry", startedAtIso: "2026-01-29T00:00:00Z",
      }, { ...payment, importJobId: "synthetic-import" });
      service.savePaymentScope({ ...context, scope: "full" });
      service.associateAutomaticPayments(context);
      const before = database.getTransactionsForAccount(context.accountId);
      const decisions = database.listMortgagePaymentDecisions(context.householdId);
      const handlers = new Map<string, (...args: unknown[]) => unknown>();
      registerImportsChannels({
        ipcMain: {
          handle: (name: string, handler: (...args: unknown[]) => unknown) => handlers.set(name, handler),
        },
        assertTrustedRenderer: () => undefined,
        localLedgerDatabase: database,
        mortgageReconciliationService: service,
        sampleHousehold: { id: context.householdId, name: "Synthetic household", createdAtIso: "2026-01-01T00:00:00Z" },
        runtimeState: { ledgerGeneration: 0, databaseGeneration: 0 },
        learnedCategoryRules: new Map(),
        importPreviewRegistry: new ImportPreviewRegistry(),
        ledgerOperationCoordinator: new LedgerOperationCoordinator(),
        activeImportPreflights: new Map(),
        resolveDefaultAccountId: () => context.accountId,
        accountBelongsToHousehold: () => true,
        applyRuntimeLedgerSnapshot: () => undefined,
      } as never);
      const connection = new DatabaseSync(join(directory, "ledger.sqlite"));
      try {
        connection.exec(`
          CREATE TRIGGER reject_mortgage_review BEFORE INSERT ON mortgage_payment_decisions
          WHEN json_extract(NEW.decision_json, '$.action') = 'review'
          BEGIN SELECT RAISE(FAIL, 'Injected mortgage review failure'); END
        `);
        const undo = handlers.get("import:history:undo");
        if (undo === undefined) throw new Error("Import undo channel was not registered.");
        await expect(undo({}, "synthetic-import")).rejects.toThrow();
        expect(database.getTransactionsForAccount(context.accountId)).toEqual(before);
        expect(database.listMortgagePaymentDecisions(context.householdId)).toEqual(decisions);
        connection.exec("DROP TRIGGER reject_mortgage_review");
        expect(await undo({}, "synthetic-import")).toMatchObject({ removedCount: 1, alreadyUndone: false });
        expect(service.previewAutomaticMatches(context).associations).toMatchObject([
          { transactionId: "payment-january", status: "needs-review" },
        ]);
      } finally {
        connection.close();
      }
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it.each(["create", "update", "restore"] as const)(
    "retains an already-needed mortgage review when account %s fails",
    async (operation) => {
      const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-account-failure-"));
      const { database, service, context } = await createContinuityFixture(directory, "unconfirmed");
      try {
        const other = database.createAccount({
          householdId: context.householdId, accountName: "Other", currencyCode: "NOK",
        });
        if (operation === "restore") database.archiveAccount(other.id, "2026-06-05T00:00:00.000Z");
        service.savePaymentScope({ ...context, scope: "full" });
        service.associateAutomaticPayments(context);
        const competing = submitManualEntry({
          householdId: context.householdId, accountId: context.accountId, bookedAtIso: "2026-01-29",
          amountMinor: -110000, currencyCode: "NOK", merchantRaw: "Another synthetic payment",
        }, [], database);
        if (!competing.ok) throw new Error("Expected a competing payment.");
        const decisions = database.listMortgagePaymentDecisions(context.householdId);
        expect(service.previewAutomaticMatches(context).associations).toMatchObject([
          { transactionId: "payment-january", status: "needs-review" },
        ]);
        const accounts = database.getAccountsForHousehold(context.householdId);
        const handlers = new Map<string, (...args: unknown[]) => unknown>();
        const runtimeState = { ledgerGeneration: 0, databaseGeneration: 0 };
        registerSetupChannels({
          ipcMain: {
            handle: (name: string, handler: (...args: unknown[]) => unknown) => handlers.set(name, handler),
          },
          assertTrustedRenderer: () => undefined,
          localLedgerDatabase: database,
          accountLifecycleService: createAccountLifecycleService(database),
          mortgageReconciliationService: service,
          sampleHousehold: { id: context.householdId, name: "Synthetic household", createdAtIso: "2026-01-01T00:00:00Z" },
          runtimeState,
          ledgerOperationCoordinator: new LedgerOperationCoordinator(),
          applyRuntimeLedgerSnapshot: () => undefined,
        } as never);
        const connection = new DatabaseSync(join(directory, "ledger.sqlite"));
        try {
          connection.exec(`CREATE TRIGGER reject_account_write BEFORE ${operation === "create" ? "INSERT" : "UPDATE"} ON accounts
            BEGIN SELECT RAISE(FAIL, 'Injected account write failure'); END`);
          const handler = handlers.get(`account:${operation}`);
          if (handler === undefined) throw new Error("Account channel was not registered.");
          const request = operation === "create"
            ? { accountName: "New synthetic account", currencyCode: "NOK" }
            : operation === "update"
              ? { accountId: other.id, accountName: "Renamed", currencyCode: "NOK" }
              : other.id;
          await expect(handler({}, request)).rejects.toThrow("Injected account write failure");
          expect(database.getAccountsForHousehold(context.householdId)).toEqual(accounts);
          expect(database.listMortgagePaymentDecisions(context.householdId)).toEqual([
            ...decisions,
            expect.objectContaining({ action: "review", transactionId: "payment-january" }),
          ]);
          expect(runtimeState.ledgerGeneration).toBe(1);
          connection.exec("DROP TRIGGER reject_account_write");
          await handler({}, request);
          expect(database.listMortgagePaymentDecisions(context.householdId)).toEqual(expect.arrayContaining([
            expect.objectContaining({ action: "review", transactionId: "payment-january" }),
          ]));
        } finally {
          connection.close();
        }
      } finally {
        database.close();
        rmSync(directory, { recursive: true, force: true });
      }
    }
  );

  it("rolls back payment account archival if its required mortgage review cannot be recorded", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-account-atomicity-"));
    const { database, service, context } = await createContinuityFixture(directory, "unconfirmed");
    try {
      database.createAccount({ householdId: context.householdId, accountName: "Other", currencyCode: "NOK" });
      service.savePaymentScope({ ...context, scope: "full" });
      service.associateAutomaticPayments(context);
      const decisions = database.listMortgagePaymentDecisions(context.householdId);
      const handlers = new Map<string, (...args: unknown[]) => unknown>();
      registerSetupChannels({
        ipcMain: {
          handle: (name: string, handler: (...args: unknown[]) => unknown) => handlers.set(name, handler),
        },
        assertTrustedRenderer: () => undefined,
        localLedgerDatabase: database,
        accountLifecycleService: createAccountLifecycleService(database),
        mortgageReconciliationService: service,
        sampleHousehold: { id: context.householdId, name: "Synthetic household", createdAtIso: "2026-01-01T00:00:00Z" },
        runtimeState: { ledgerGeneration: 0, databaseGeneration: 0 },
        ledgerOperationCoordinator: new LedgerOperationCoordinator(),
        applyRuntimeLedgerSnapshot: () => undefined,
      } as never);
      const connection = new DatabaseSync(join(directory, "ledger.sqlite"));
      try {
        connection.exec(`
          CREATE TRIGGER reject_mortgage_review BEFORE INSERT ON mortgage_payment_decisions
          WHEN json_extract(NEW.decision_json, '$.action') = 'review'
          BEGIN SELECT RAISE(FAIL, 'Injected mortgage review failure'); END
        `);
        const archive = handlers.get("account:archive");
        if (archive === undefined) throw new Error("Account archive channel was not registered.");
        await expect(archive({}, context.accountId)).rejects.toThrow(/review/i);
        expect(database.getAccountsForHousehold(context.householdId)
          .find((account) => account.id === context.accountId)?.archivedAtIso).toBeUndefined();
        expect(database.listMortgagePaymentDecisions(context.householdId)).toEqual(decisions);
        connection.exec("DROP TRIGGER reject_mortgage_review");
        await archive({}, context.accountId);
        expect(service.previewAutomaticMatches(context).associations).toMatchObject([
          { transactionId: "payment-january", status: "needs-review" },
        ]);
      } finally {
        connection.close();
      }
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("retains review after the payment account is archived and restored", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-account-lifecycle-"));
    const { database, service, context } = await createContinuityFixture(directory, "unconfirmed");
    try {
      database.createAccount({ householdId: context.householdId, accountName: "Other", currencyCode: "NOK" });
      service.savePaymentScope({ ...context, scope: "full" });
      service.associateAutomaticPayments(context);
      const handlers = new Map<string, (...args: unknown[]) => unknown>();
      registerSetupChannels({
        ipcMain: {
          handle: (name: string, handler: (...args: unknown[]) => unknown) => handlers.set(name, handler),
        },
        assertTrustedRenderer: () => undefined,
        localLedgerDatabase: database,
        accountLifecycleService: createAccountLifecycleService(database),
        mortgageReconciliationService: service,
        sampleHousehold: { id: context.householdId, name: "Synthetic household", createdAtIso: "2026-01-01T00:00:00Z" },
        runtimeState: { ledgerGeneration: 0, databaseGeneration: 0 },
        ledgerOperationCoordinator: new LedgerOperationCoordinator(),
        applyRuntimeLedgerSnapshot: () => undefined,
      } as never);
      const archive = handlers.get("account:archive");
      const restore = handlers.get("account:restore");
      if (archive === undefined || restore === undefined) throw new Error("Account lifecycle channels were not registered.");
      await archive({}, context.accountId);
      expect(service.previewAutomaticMatches(context).associations).toMatchObject([
        { transactionId: "payment-january", status: "needs-review" },
      ]);
      await restore({}, context.accountId);
      expect(service.previewAutomaticMatches(context).associations).toMatchObject([
        { transactionId: "payment-january", status: "needs-review" },
      ]);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("keeps a pending review when evidence acceptance needs a fresh preview", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-accept-stale-review-"));
    const { database, service, context, importer, paths } = await createContinuityFixture(directory, "unconfirmed");
    try {
      service.savePaymentScope({ ...context, scope: "full" });
      service.associateAutomaticPayments(context);
      const competing = submitManualEntry({
        householdId: context.householdId, accountId: context.accountId, bookedAtIso: "2026-01-29",
        amountMinor: -110000, currencyCode: "NOK", merchantRaw: "Another synthetic payment",
      }, [], database);
      if (!competing.ok) throw new Error("Expected a competing payment.");
      const makePreview = () => importer.previewFiles({
        filePaths: [paths.revisedJanuary], target: { kind: "existing", loanId: context.loanId },
        attachmentConfirmed: true,
      });
      const preview = await makePreview();
      const history = database.listMortgageEvidenceLifecycleEvents(context.householdId, context.loanId);
      const handlers = new Map<string, (...args: unknown[]) => unknown>();
      registerMortgageImportChannels({
        ipcMain: {
          handle: (name: string, handler: (...args: unknown[]) => unknown) => handlers.set(name, handler),
        },
        assertTrustedRenderer: () => undefined,
        localLedgerDatabase: database,
        mortgageBankImportService: importer,
        mortgageReconciliationService: service,
        runtimeState: { ledgerGeneration: 0, databaseGeneration: 0 },
        ledgerOperationCoordinator: new LedgerOperationCoordinator(),
      } as never);
      const accept = handlers.get("mortgageImport:acceptPreview");
      if (accept === undefined) throw new Error("Mortgage acceptance channel was not registered.");
      const request = { acceptPartial: true, continuityDecision: { kind: "new-baseline" } };
      await expect(accept({}, { ...request, previewId: preview.previewId })).rejects.toThrow(/changed/i);
      expect(database.listMortgageEvidenceLifecycleEvents(context.householdId, context.loanId)).toEqual(history);
      expect(database.listMortgagePaymentDecisions(context.householdId)).toEqual(expect.arrayContaining([
        expect.objectContaining({ action: "review", transactionId: "payment-january" }),
      ]));
      const fresh = await makePreview();
      expect(await accept({}, { ...request, previewId: fresh.previewId })).toMatchObject({ loanId: context.loanId });
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("rolls back mortgage evidence acceptance if its required mortgage review cannot be recorded", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-evidence-accept-atomicity-"));
    const { database, service, context, importer, paths } = await createContinuityFixture(directory, "unconfirmed");
    try {
      service.savePaymentScope({ ...context, scope: "full" });
      service.associateAutomaticPayments(context);
      const history = database.listMortgageEvidenceLifecycleEvents(context.householdId, context.loanId);
      const decisions = database.listMortgagePaymentDecisions(context.householdId);
      const preview = await importer.previewFiles({
        filePaths: [paths.revisedJanuary], target: { kind: "existing", loanId: context.loanId },
        attachmentConfirmed: true,
      });
      const handlers = new Map<string, (...args: unknown[]) => unknown>();
      registerMortgageImportChannels({
        ipcMain: {
          handle: (name: string, handler: (...args: unknown[]) => unknown) => handlers.set(name, handler),
        },
        assertTrustedRenderer: () => undefined,
        localLedgerDatabase: database,
        mortgageBankImportService: importer,
        mortgageReconciliationService: service,
        runtimeState: { ledgerGeneration: 0, databaseGeneration: 0 },
        ledgerOperationCoordinator: new LedgerOperationCoordinator(),
      } as never);
      const connection = new DatabaseSync(join(directory, "ledger.sqlite"));
      try {
        connection.exec(`
          CREATE TRIGGER reject_mortgage_review BEFORE INSERT ON mortgage_payment_decisions
          WHEN json_extract(NEW.decision_json, '$.action') = 'review'
          BEGIN SELECT RAISE(FAIL, 'Injected mortgage review failure'); END
        `);
        const accept = handlers.get("mortgageImport:acceptPreview");
        if (accept === undefined) throw new Error("Mortgage acceptance channel was not registered.");
        const request = {
          previewId: preview.previewId, acceptPartial: true,
          continuityDecision: { kind: "new-baseline" },
        };
        await expect(accept({}, request)).rejects.toThrow(/review/i);
        expect(database.listMortgageEvidenceLifecycleEvents(context.householdId, context.loanId)).toEqual(history);
        expect(database.listMortgagePaymentDecisions(context.householdId)).toEqual(decisions);
        connection.exec("DROP TRIGGER reject_mortgage_review");
        expect(await accept({}, request)).toMatchObject({ loanId: context.loanId });
        expect(service.previewAutomaticMatches(context).associations).toMatchObject([
          { transactionId: "payment-january", status: "needs-review" },
        ]);
      } finally {
        connection.close();
      }
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("keeps a pending review when evidence undo needs a fresh preview", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-undo-stale-review-"));
    const { database, service, context, importer } = await createContinuityFixture(directory, "unconfirmed");
    try {
      service.savePaymentScope({ ...context, scope: "full" });
      service.associateAutomaticPayments(context);
      const competing = submitManualEntry({
        householdId: context.householdId, accountId: context.accountId, bookedAtIso: "2026-01-29",
        amountMinor: -110000, currencyCode: "NOK", merchantRaw: "Another synthetic payment",
      }, [], database);
      if (!competing.ok) throw new Error("Expected a competing payment.");
      const preview = importer.previewUndo(context.loanId);
      const history = database.listMortgageEvidenceLifecycleEvents(context.householdId, context.loanId);
      const handlers = new Map<string, (...args: unknown[]) => unknown>();
      registerMortgageImportChannels({
        ipcMain: {
          handle: (name: string, handler: (...args: unknown[]) => unknown) => handlers.set(name, handler),
        },
        assertTrustedRenderer: () => undefined,
        localLedgerDatabase: database,
        mortgageBankImportService: importer,
        mortgageReconciliationService: service,
        runtimeState: { ledgerGeneration: 0, databaseGeneration: 0 },
        ledgerOperationCoordinator: new LedgerOperationCoordinator(),
      } as never);
      const undo = handlers.get("mortgageImport:confirmUndo");
      if (undo === undefined) throw new Error("Mortgage undo channel was not registered.");
      await expect(undo({}, { previewId: preview.previewId })).rejects.toThrow(/changed/i);
      expect(database.listMortgageEvidenceLifecycleEvents(context.householdId, context.loanId)).toEqual(history);
      expect(database.listMortgagePaymentDecisions(context.householdId)).toEqual(expect.arrayContaining([
        expect.objectContaining({ action: "review", transactionId: "payment-january" }),
      ]));
      const fresh = importer.previewUndo(context.loanId);
      expect(await undo({}, { previewId: fresh.previewId })).toMatchObject({ kind: "undo" });
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("preserves the required payment review before reconciling an invalidated period", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-period-review-"));
    const { database, service, context, importer } = await createContinuityFixture(directory, "unconfirmed");
    try {
      service.savePaymentScope({ ...context, scope: "full" });
      expect(service.associateAutomaticPayments(context)).toHaveLength(1);
      createLoanRegistry(database).recordChange({
        loanId: context.loanId,
        effectiveDateIso: "2026-01-10",
        change: { kind: "extra-repayment", amountMinor: 50000 },
      });
      const candidate = importer.listEvidenceSummaries()
        .flatMap((summary) => summary.reconciliationCandidates)
        .find((entry) => entry.schedulePeriodKey === "2026-01");
      if (candidate === undefined) throw new Error("Expected an invalidated period to reconcile.");
      const history = database.listMortgageEvidenceLifecycleEvents(context.householdId, context.loanId);
      const handlers = new Map<string, (...args: unknown[]) => unknown>();
      registerMortgageImportChannels({
        ipcMain: {
          handle: (name: string, handler: (...args: unknown[]) => unknown) => handlers.set(name, handler),
        },
        assertTrustedRenderer: () => undefined,
        localLedgerDatabase: database,
        mortgageBankImportService: importer,
        mortgageReconciliationService: service,
        runtimeState: { ledgerGeneration: 0, databaseGeneration: 0 },
        ledgerOperationCoordinator: new LedgerOperationCoordinator(),
      } as never);
      const reconcile = handlers.get("mortgageImport:reconcileInvalidatedPeriod");
      if (reconcile === undefined) throw new Error("Mortgage period reconciliation channel was not registered.");
      const connection = new DatabaseSync(join(directory, "ledger.sqlite"));
      try {
        connection.exec(`
          CREATE TRIGGER reject_mortgage_review BEFORE INSERT ON mortgage_payment_decisions
          WHEN json_extract(NEW.decision_json, '$.action') = 'review'
          BEGIN SELECT RAISE(FAIL, 'Injected mortgage review failure'); END
        `);
        const request = { loanId: context.loanId, ...candidate };
        await expect(reconcile({}, request)).rejects.toThrow("Injected mortgage review failure");
        expect(database.listMortgageEvidenceLifecycleEvents(context.householdId, context.loanId)).toEqual(history);
        connection.exec("DROP TRIGGER reject_mortgage_review");
        expect(await reconcile({}, request)).toMatchObject({ kind: "period-reconciled" });
        expect(service.previewAutomaticMatches(context).associations).toMatchObject([
          { transactionId: "payment-january", status: "needs-review" },
        ]);
      } finally {
        connection.close();
      }
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("rolls back mortgage evidence undo if its required mortgage review cannot be recorded", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-evidence-undo-atomicity-"));
    const { database, service, context, importer } = await createContinuityFixture(directory, "unconfirmed");
    try {
      service.savePaymentScope({ ...context, scope: "full" });
      service.associateAutomaticPayments(context);
      const history = database.listMortgageEvidenceLifecycleEvents(context.householdId, context.loanId);
      const decisions = database.listMortgagePaymentDecisions(context.householdId);
      const preview = importer.previewUndo(context.loanId);
      const handlers = new Map<string, (...args: unknown[]) => unknown>();
      registerMortgageImportChannels({
        ipcMain: {
          handle: (name: string, handler: (...args: unknown[]) => unknown) => handlers.set(name, handler),
        },
        assertTrustedRenderer: () => undefined,
        localLedgerDatabase: database,
        mortgageBankImportService: importer,
        mortgageReconciliationService: service,
        runtimeState: { ledgerGeneration: 0, databaseGeneration: 0 },
        ledgerOperationCoordinator: new LedgerOperationCoordinator(),
      } as never);
      const connection = new DatabaseSync(join(directory, "ledger.sqlite"));
      try {
        connection.exec(`
          CREATE TRIGGER reject_mortgage_review BEFORE INSERT ON mortgage_payment_decisions
          WHEN json_extract(NEW.decision_json, '$.action') = 'review'
          BEGIN SELECT RAISE(FAIL, 'Injected mortgage review failure'); END
        `);
        const undo = handlers.get("mortgageImport:confirmUndo");
        if (undo === undefined) throw new Error("Mortgage undo channel was not registered.");
        await expect(undo({}, { previewId: preview.previewId })).rejects.toThrow(/review/i);
        expect(database.listMortgageEvidenceLifecycleEvents(context.householdId, context.loanId)).toEqual(history);
        expect(database.listMortgagePaymentDecisions(context.householdId)).toEqual(decisions);
        connection.exec("DROP TRIGGER reject_mortgage_review");
        expect(await undo({}, { previewId: preview.previewId })).toMatchObject({ kind: "undo" });
        expect(service.previewAutomaticMatches(context).associations).toMatchObject([
          { transactionId: "payment-january", status: "needs-review" },
        ]);
      } finally {
        connection.close();
      }
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("reports affected linked payments after undo until the user unlinks them, including after restart", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-undo-review-"));
    const fixture = await createContinuityFixture(directory, true);
    const { context, importer, decision } = fixture;
    let { database, service } = fixture;
    try {
      expect(service.listPaymentsNeedingReview(context)).toEqual([]);
      importer.confirmUndo(importer.previewUndo(context.loanId).previewId);
      expect(service.listPaymentsNeedingReview(context)).toMatchObject([{
        accountId: "account-a",
        accountName: "Current",
        transactionId: "payment-january",
        bookedTransaction: { merchantRaw: "Synthetic lender", amountMinor: -110000 },
      }]);

      const backupPath = join(directory, "backup.json");
      createBackupSnapshot({ ...database.loadLedgerSnapshotData(), outputPath: backupPath });
      database.close();
      database = createLocalLedgerDatabase({ dbPath: join(directory, "ledger.sqlite") });
      service = createMortgageReconciliationService(database);
      expect(service.listPaymentsNeedingReview(context)).toHaveLength(1);
      const restored = createLocalLedgerDatabase({ dbPath: join(directory, "restored.sqlite") });
      try {
        restored.replaceLedgerSnapshotData(restoreBackupSnapshot({ snapshotPath: backupPath }));
        expect(createMortgageReconciliationService(restored).listPaymentsNeedingReview(context))
          .toMatchObject([{ transactionId: "payment-january", accountName: "Current" }]);
      } finally {
        restored.close();
      }
      if (decision === null) throw new Error("Expected a confirmed payment.");
      service.unlinkPayment({ ...context, decisionId: decision.id });
      expect(service.listPaymentsNeedingReview(context)).toEqual([]);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("rejects an automatic proposal after the selected payment account or loan changes", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-account-switch-"));
    const { database, service, context } = await createContinuityFixture(directory, "unconfirmed");
    try {
      service.savePaymentScope({ ...context, scope: "full" });
      const proposal = service.previewAutomaticMatches(context).matches[0];
      if (proposal === undefined) throw new Error("Expected an automatic payment proposal.");

      const otherAccount = database.createAccount({
        householdId: context.householdId, accountName: "Other", currencyCode: "NOK",
      });

      expect(() => service.confirmAutomaticMatch({
        ...context, accountId: otherAccount.id, proposal,
      })).toThrow(/evidence changed/i);

      const otherLoan = createLoanRegistry(database).create({
        label: "Other synthetic mortgage",
        principalMinor: 10_000_000,
        annualInterestRateBasisPoints: 500,
        termMonths: 300,
        paymentAmountMinor: 110_000,
        paymentFrequency: "monthly",
        currencyCode: "NOK",
      });
      expect(() => service.confirmAutomaticMatch({
        ...context, loanId: otherLoan.id, proposal,
      })).toThrow(/evidence changed/i);
      expect(database.listMortgagePaymentDecisions(context.householdId)).toEqual([]);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("keeps the full scheduled and booked cash amounts when loan responsibility is 50 percent", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-shared-responsibility-"));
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
        id: "coverage-a", accountId: "account-a", startDateIso: "2026-01-26", endDateIso: "2026-02-02",
        currencyCode: "NOK", sourceName: "Synthetic statement", sourceType: "manual",
        confirmed: true, confirmedAtIso: "2026-02-03T00:00:00.000Z",
      });
      const loans = createLoanRegistry(database);
      const loan = loans.create({
        label: "Synthetic mortgage",
        principalMinor: 10_000_000,
        annualInterestRateBasisPoints: 500,
        termMonths: 300,
        paymentAmountMinor: 110_000,
        paymentFrequency: "monthly",
        currencyCode: "NOK",
      });
      loans.updateResponsibilityShare({ loanId: loan.id, responsibilityShareBasisPoints: 5_000 });

      const importer = createMortgageBankImportService(database);
      const preview = await importer.previewFiles({
        filePaths: [schedulePath],
        target: { kind: "existing", loanId: loan.id },
        attachmentConfirmed: true,
      });
      importer.acceptPreview(preview.previewId, true);

      const service = createMortgageReconciliationService(database);
      const context = { householdId: "household-a", loanId: loan.id, accountId: "account-a" };
      service.savePaymentScope({ ...context, scope: "full" });
      const proposal = service.previewAutomaticMatches(context).matches[0];
      if (proposal === undefined) throw new Error("Expected an automatic mortgage payment proposal.");
      const transactionBefore = database.getTransactionById("payment-a");
      service.confirmAutomaticMatch({ ...context, proposal });

      expect(loans.list()).toMatchObject([{ id: loan.id, responsibilityShareBasisPoints: 5_000 }]);
      expect(service.listCashEvents(context)[0]).toMatchObject({
        amountMinor: 110_000,
        plannedComponents: { principalMinor: 100_000, interestMinor: 9_000, feeMinor: 1_000 },
        settlement: { status: "booked", bookedAmountMinor: -110_000 },
      });
      const februaryView = queryHouseholdDashboardView(database, "household-a", "2026-02");
      expect(februaryView.state === "loading" ? null : februaryView.snapshot.monthlyTotals.expenseMinor)
        .toBe(110_000);
      expect(database.getTransactionById("payment-a")).toEqual(transactionBefore);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("persists the selected payment account and explicit cash scope through backup and restore", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-cash-scope-"));
    const { database, service, context, importer, paths } = await createContinuityFixture(directory, false);
    let restored: ReturnType<typeof createLocalLedgerDatabase> | undefined;
    try {
      expect(service.getPaymentScope(context)).toBeNull();
      expect(service.savePaymentScope({ ...context, scope: "full" })).toMatchObject({
        accountId: context.accountId, scope: "full", requiresReconfirmation: false,
      });
      expect(service.listCashEvents(context)[0]?.cashScope).toMatchObject({
        accountIds: [context.accountId], status: "full",
      });
      const marchPreview = await importer.previewFiles({
        filePaths: [paths.march],
        target: { kind: "existing", loanId: context.loanId },
        attachmentConfirmed: true,
      });
      importer.acceptPreview(marchPreview.previewId, true, false, { kind: "new-baseline" });
      expect(service.getPaymentScope(context)).toMatchObject({ scope: "full", requiresReconfirmation: false });
      const backupPath = join(directory, "backup.json");
      createBackupSnapshot({ ...database.loadLedgerSnapshotData(), outputPath: backupPath });
      restored = createLocalLedgerDatabase({ dbPath: join(directory, "restored.sqlite") });
      restored.replaceLedgerSnapshotData(restoreBackupSnapshot({ snapshotPath: backupPath }));
      const restoredService = createMortgageReconciliationService(restored);
      expect(restoredService.getPaymentScope(context)).toMatchObject({
        accountId: context.accountId, scope: "full", requiresReconfirmation: false,
      });
      expect(restoredService.listCashEvents(context)[0]?.cashScope.status).toBe("full");
    } finally {
      restored?.close();
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("filters native mortgage events by custom reporting periods, not transaction booking month", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-custom-period-"));
    const database = createLocalLedgerDatabase({
      dbPath: join(directory, "ledger.sqlite"),
      seedData: {
        household: { id: "household-a", name: "Synthetic household", createdAtIso: "2026-01-01T00:00:00.000Z" },
        accounts: [{ id: "account-a", householdId: "household-a", name: "Current", currencyCode: "EUR" }],
        transactions: [{
          id: "payment-january",
          householdId: "household-a",
          accountId: "account-a",
          bookedAtIso: "2026-02-01",
          amountMinor: -110000,
          currencyCode: "EUR",
          merchantRaw: "Synthetic lender",
          sourceReference: "loan-123",
          sourceType: "manual",
        }],
        importJobs: [],
        monthlyCategoryTargets: [],
      },
    });
    const schedulePath = join(directory, "two-period-schedule.html");
    const schedule = scheduleHtml.replace("</table>", `    <tr><td>Februar 2026</td><td>26.02.2026</td>
      <td>1 000,00</td><td>90,00</td><td>10,00</td><td>1 100,00</td><td>98 000,00</td></tr>
  </table>`).replaceAll("NOK", "EUR");
    writeFileSync(schedulePath, schedule, "utf8");
    try {
      database.saveReportingPeriodRule("household-a", {
        type: "two-fixed-days",
        firstDayOfMonth: 15,
        secondDayOfMonth: 29,
      });
      database.saveAccountStatementCoveragePeriod({
        id: "coverage-eur",
        accountId: "account-a",
        startDateIso: "2026-01-01",
        endDateIso: "2026-03-01",
        currencyCode: "EUR",
        sourceName: "Synthetic EUR statement",
        sourceType: "manual",
        confirmed: true,
        confirmedAtIso: "2026-03-02T00:00:00.000Z",
      });
      const importer = createMortgageBankImportService(database, {
        createId: (() => { let id = 0; return () => `mortgage-${++id}`; })(),
        now: () => new Date("2026-03-02T00:00:00.000Z"),
      });
      const preview = await importer.previewFiles({
        filePaths: [schedulePath],
        target: { kind: "new-source-only", label: "Synthetic EUR loan", currencyCode: "EUR" },
        attachmentConfirmed: true,
      });
      const version = importer.acceptPreview(preview.previewId, true);
      const context = { householdId: "household-a", loanId: version.loanId, accountId: "account-a" };
      const reconciliation = createMortgageReconciliationService(database);
      reconciliation.savePaymentScope({ ...context, scope: "full" });
      const proposal = reconciliation.previewAutomaticMatches(context).matches[0];
      if (proposal === undefined) throw new Error("Expected the January EUR payment proposal.");
      reconciliation.confirmAutomaticMatch({ ...context, proposal });

      const firstPeriod = queryHouseholdDashboardView(
        database, "household-a", "2026-01", undefined, undefined, "2026-01-15"
      );
      const secondPeriod = queryHouseholdDashboardView(
        database, "household-a", "2026-01", undefined, undefined, "2026-01-29"
      );
      if (firstPeriod.state !== "ready" || secondPeriod.state !== "ready") {
        throw new Error("Expected both custom monthly dashboard periods to be ready.");
      }

      expect(firstPeriod.snapshot.reportingPeriodRange).toEqual({
        startDateIso: "2026-01-15",
        endDateExclusiveIso: "2026-01-29",
      });
      expect(firstPeriod.snapshot.mortgageCashEvents.map((event) => event.periodStartIso)).toEqual([
        "2026-01-01",
      ]);
      expect(firstPeriod.snapshot.mortgageCashEvents[0]).toMatchObject({
        currencyCode: "EUR",
        amountMinor: 110000,
        settlement: {
          status: "booked",
          bookedTransactions: [{ bookedAtIso: "2026-02-01", amountMinor: -110000 }],
        },
      });
      expect(secondPeriod.snapshot.reportingPeriodRange).toEqual({
        startDateIso: "2026-01-29",
        endDateExclusiveIso: "2026-02-15",
      });
      expect(secondPeriod.snapshot.mortgageCashEvents.map((event) => event.periodStartIso)).toEqual([
        "2026-01-01",
        "2026-02-01",
      ]);
      expect(secondPeriod.snapshot.mortgageCashEvents[0]?.settlement).toMatchObject({
        status: "booked",
        bookedTransactions: [{ bookedAtIso: "2026-02-01", amountMinor: -110000 }],
      });
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("requires scope reconfirmation when the payment account or bank loan identity changes", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-scope-changes-"));
    const { database, service, context, first } = await createContinuityFixture(directory, false);
    try {
      service.savePaymentScope({ ...context, scope: "full" });
      const second = database.createAccount({
        householdId: context.householdId, accountName: "Other", currencyCode: "NOK",
      });
      expect(service.listCashEvents({ ...context, accountId: second.id })[0]?.cashScope.status).toBe("unknown");
      service.savePaymentScope({ ...context, accountId: second.id, scope: "partial" });
      expect(service.getPaymentScope(context)).toMatchObject({
        accountId: second.id, scope: "partial", requiresReconfirmation: false,
      });
      const dashboard = queryHouseholdDashboardView(database, context.householdId, "2026-01");
      if (dashboard.state === "loading") throw new Error("Expected a monthly dashboard.");
      expect(dashboard.snapshot.mortgageCashEvents[0]?.loanLabel).toBe("Synthetic loan");
      expect(dashboard.snapshot.mortgageCashEvents[0]?.cashScope).toMatchObject({
        accountIds: [second.id], status: "partial",
      });
      expect(dashboard.snapshot.mortgageCashEvents[0]?.coverage).toMatchObject({
        status: "partial", accountIds: [context.accountId],
      });
      database.archiveAccount(second.id, "2026-06-05T00:00:00.000Z");
      expect(service.getPaymentScope(context)).toMatchObject({ requiresReconfirmation: true });
      expect(service.listCashEvents({ ...context, accountId: second.id })[0]?.cashScope.status).toBe("unknown");
      expect(() => service.savePaymentScope({ ...context, accountId: second.id, scope: "full" }))
        .toThrow(/active payment account/i);
      service.savePaymentScope({ ...context, scope: "full" });
      const selectedDashboard = queryHouseholdDashboardView(database, context.householdId, "2026-01");
      if (selectedDashboard.state === "loading") throw new Error("Expected a monthly dashboard.");
      expect(selectedDashboard.snapshot.mortgageCashEvents[0]?.cashScope).toMatchObject({
        accountIds: [context.accountId], status: "full",
      });
      expect(filterMortgageCashEvents(selectedDashboard.snapshot.mortgageCashEvents, {
        accountId: second.id,
      })).toEqual([]);
      expect(filterMortgageCashEvents(selectedDashboard.snapshot.mortgageCashEvents, {
        accountId: context.accountId, currencyCode: "NOK",
      })).toEqual(selectedDashboard.snapshot.mortgageCashEvents);
      expect(filterMortgageCashEvents(selectedDashboard.snapshot.mortgageCashEvents, {
        currencyCode: "EUR",
      })).toEqual([]);
      const raw = new DatabaseSync(join(directory, "ledger.sqlite"));
      try {
        const row = raw.prepare("SELECT documents_json FROM mortgage_evidence_versions WHERE loan_id = ?")
          .get(first.loanId);
        if (typeof row?.["documents_json"] !== "string") throw new Error("Expected bank evidence.");
        const documents = JSON.parse(row["documents_json"]) as Array<{
          identityFingerprint?: { references: string[] };
        }>;
        if (documents[0]?.identityFingerprint === undefined) throw new Error("Expected loan identity.");
        documents[0].identityFingerprint.references = ["a".repeat(64)];
        raw.prepare("UPDATE mortgage_evidence_versions SET documents_json = ? WHERE loan_id = ?")
          .run(JSON.stringify(documents), first.loanId);
      } finally {
        raw.close();
      }
      expect(service.getPaymentScope(context)).toMatchObject({ requiresReconfirmation: true });
      expect(service.listCashEvents(context)[0]?.cashScope.status).toBe("unknown");
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("flags relevant imported payments without claiming a statement or plan is wrong", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-import-review-"));
    const { database, service, context } = await createContinuityFixture(directory, false);
    try {
      service.savePaymentScope({ ...context, scope: "full" });
      const createPayment = (accountId: string, bookedAtIso: string, amountMinor: number) => {
        const result = submitManualEntry({
          householdId: context.householdId, accountId, bookedAtIso, amountMinor,
          merchantRaw: "SYNTHETIC DEBIT", currencyCode: "NOK",
        }, [], database);
        if (!result.ok) throw new Error("Expected synthetic entry.");
        return result.importJobId;
      };
      const sameAccount = createPayment(context.accountId, "2026-01-30", -105000);
      expect(service.reviewImportedPayments({ householdId: context.householdId, importJobId: sameAccount }))
        .toEqual([expect.objectContaining({ loanId: context.loanId, differentAccount: false })]);
      const unrelatedDate = createPayment(context.accountId, "2026-02-15", -110000);
      expect(service.reviewImportedPayments({ householdId: context.householdId, importJobId: unrelatedDate })).toEqual([]);
      const other = database.createAccount({ householdId: context.householdId, accountName: "Other", currencyCode: "NOK" });
      const ordinaryPurchase = createPayment(other.id, "2026-01-30", -5000);
      expect(service.reviewImportedPayments({ householdId: context.householdId, importJobId: ordinaryPurchase })).toEqual([]);
      const differentAccount = createPayment(other.id, "2026-01-29", -110000);
      expect(service.reviewImportedPayments({ householdId: context.householdId, importJobId: differentAccount }))
        .toEqual([expect.objectContaining({ loanId: context.loanId, differentAccount: true })]);
      expect(() => service.reviewImportedPayments({ householdId: context.householdId, importJobId: "missing" }))
        .toThrow(/import/i);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("reminds the user about a possible mortgage payment when an identical statement is reimported and skipped", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-duplicate-review-"));
    const { database, service, context } = await createContinuityFixture(directory, false);
    try {
      service.savePaymentScope({ ...context, scope: "full" });
      const input = {
        rows: parseCsvText([
          "Utført dato;Beskrivelse;Beløp ut;Valuta;Melding/KID/Fakt.nr",
          "29.01.2026;SYNTETISK BANK;-1050.00;NOK;998877",
        ].join("\n")),
        filePath: "synthetic.csv", householdId: context.householdId, accountId: context.accountId,
        importJobId: "first-statement", sourceIdentity: "same-synthetic-content",
        sourceScope: "synthetic.csv", startedAtIso: "2026-02-01T00:00:00Z",
        finishedAtIso: "2026-02-01T00:00:01Z",
      };
      const dependencies = { categoryRules: new Map(), ...database };
      const first = runCsvImportWorkflow(input, dependencies);
      expect(first).toMatchObject({ ok: true, transactionCount: 1 });
      const repeated = runCsvImportWorkflow({
        ...input, importJobId: "repeated-statement",
        duplicateDecisions: [{ rowIndex: 0, action: "skip" }],
      }, dependencies);
      expect(repeated).toMatchObject({ ok: true, transactionCount: 0, duplicateCount: 1 });
      expect(service.reviewImportedPayments({ householdId: context.householdId, importJobId: "repeated-statement" }))
        .toEqual([expect.objectContaining({ loanId: context.loanId, differentAccount: false })]);
      const unrelated = {
        ...input,
        rows: parseCsvText([
          "Utført dato;Beskrivelse;Beløp ut;Valuta;Melding/KID/Fakt.nr",
          "15.02.2026;SYNTETISK KJØP;-20.00;NOK;11111",
        ].join("\n")),
        importJobId: "unrelated-statement", sourceIdentity: "unrelated-content",
      };
      expect(runCsvImportWorkflow(unrelated, dependencies)).toMatchObject({ ok: true, transactionCount: 1 });
      expect(runCsvImportWorkflow({
        ...unrelated, importJobId: "changed-statement", sourceIdentity: "changed-content",
        duplicateDecisions: [{ rowIndex: 0, action: "skip" }],
      }, dependencies)).toMatchObject({ ok: true, duplicateCount: 1 });
      expect(service.reviewImportedPayments({ householdId: context.householdId, importJobId: "changed-statement" }))
        .toEqual([]);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("does not suppress an automatic proposal when a wider search finds unrelated unknown currency", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-wider-currency-"));
    const { database, service, context } = await createContinuityFixture(directory, "unconfirmed");
    try {
      const unknown = submitManualEntry({
        householdId: context.householdId, accountId: context.accountId,
        bookedAtIso: "2026-02-10", amountMinor: -5000, merchantRaw: "SYNTHETIC PURCHASE",
      }, [], database);
      if (!unknown.ok) throw new Error("Expected synthetic entry to be accepted.");
      const normal = service.previewAutomaticMatches(context);
      const extended = service.previewAutomaticMatches({ ...context, searchWindowDays: 14 });
      expect(normal.matches).toHaveLength(1);
      expect(extended.matches).toEqual(normal.matches);
      expect(extended.currencyUnknownCandidates).toEqual(expect.arrayContaining([
        expect.objectContaining({ transactionId: unknown.transaction.id }),
      ]));
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("offers a bounded wider date search only for explicit manual review", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-wider-search-"));
    const { database, service, context } = await createContinuityFixture(directory, false);
    try {
      for (const [date, merchant, amount] of [
        ["2026-02-10", "SYNTHETIC LENDER", -110000],
        ["2026-02-11", "SYNTHETIC PURCHASE", -5000],
        ["2026-02-13", "SYNTHETIC TOO LATE", -110000],
      ] as const) {
        const result = submitManualEntry({
          householdId: context.householdId, accountId: context.accountId,
          bookedAtIso: date, amountMinor: amount, merchantRaw: merchant, currencyCode: "NOK",
        }, [], database);
        if (!result.ok) throw new Error("Expected synthetic entry to be accepted.");
      }
      const unknown = submitManualEntry({
        householdId: context.householdId, accountId: context.accountId,
        bookedAtIso: "2026-02-10", amountMinor: -105000, merchantRaw: "SYNTHETIC UNKNOWN CURRENCY",
      }, [], database);
      if (!unknown.ok) throw new Error("Expected synthetic entry to be accepted.");
      expect(service.previewAutomaticMatches(context).manualCandidates).toEqual([]);
      expect(service.previewAutomaticMatches(context).currencyUnknownCandidates).toEqual([]);
      const extended = service.previewAutomaticMatches({ ...context, searchWindowDays: 14 });
      expect(extended.matches).toEqual([]);
      const unknownCandidate = extended.currencyUnknownCandidates.find((entry) => entry.transactionId === unknown.transaction.id);
      if (unknownCandidate === undefined) throw new Error("Expected wider-search currency review.");
      expect(() => service.confirmPaymentCurrency({ ...context, candidate: unknownCandidate, currencyCode: "NOK" }))
        .toThrow(/changed/i);
      service.confirmPaymentCurrency({ ...context, candidate: unknownCandidate, currencyCode: "NOK", searchWindowDays: 14 });
      expect(() => service.confirmPaymentCurrency({
        ...context, candidate: unknownCandidate, currencyCode: "EUR", searchWindowDays: 14,
      })).toThrow(/changed/i);
      expect(extended.manualCandidates.map((candidate) => candidate.merchantRaw)).toEqual([
        "SYNTHETIC LENDER", "SYNTHETIC PURCHASE",
      ]);
      const candidate = extended.manualCandidates[0];
      if (candidate === undefined) throw new Error("Expected a wider-search candidate.");
      expect(service.confirmManualMatch({ ...context, proposal: candidate, searchWindowDays: 14 }))
        .toMatchObject({ transactionId: candidate.transactionId, action: "confirm" });
      expect(service.listCashEvents(context)[0]?.settlement.status).toBe("booked");
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("lets a user confirm missing manual-entry currency and preserves the confirmation in a backup", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-currency-"));
    const { database, service, context } = await createContinuityFixture(directory, false);
    let restored: ReturnType<typeof createLocalLedgerDatabase> | undefined;
    try {
      const manual = submitManualEntry({
        householdId: context.householdId, accountId: context.accountId, bookedAtIso: "2026-01-29",
        amountMinor: -105000, merchantRaw: "SYNTHETIC LENDER",
      }, [], database);
      if (!manual.ok) throw new Error("Expected manual entry to be accepted.");
      const preview = service.previewAutomaticMatches(context);
      expect(preview).toMatchObject({
        currencyUnknownCandidates: expect.arrayContaining([
          expect.objectContaining({ transactionId: manual.transaction.id, accountCurrencyCode: "NOK" }),
        ]),
      });
      const candidate = preview.currencyUnknownCandidates.find((entry) => entry.transactionId === manual.transaction.id);
      if (candidate === undefined) throw new Error("Expected a candidate with unknown currency.");
      expect(() => service.confirmPaymentCurrency({ ...context, candidate, currencyCode: "JPY" }))
        .toThrow(/two.decimal/i);
      expect(database.getTransactionById(manual.transaction.id)?.currencyCode).toBeUndefined();
      let confirmed = service.confirmPaymentCurrency({ ...context, candidate, currencyCode: "NOK" });
      expect(confirmed).toMatchObject({
        currencyCode: "NOK", currencyConfirmation: { actor: "user", confirmedAtIso: expect.any(String) },
      });
      expect(() => service.confirmPaymentCurrency({ ...context, candidate, currencyCode: "EUR" }))
        .toThrow(/changed|already/i);
      expect(service.previewAutomaticMatches(context).manualCandidates).toEqual(expect.arrayContaining([
        expect.objectContaining({ transactionId: manual.transaction.id, currencyCode: "NOK" }),
      ]));
      const afterConfirmation = service.previewAutomaticMatches(context);
      expect(afterConfirmation).toMatchObject({
        confirmedCurrencyCandidates: expect.arrayContaining([
          expect.objectContaining({ transactionId: manual.transaction.id, currencyCode: "NOK" }),
        ]),
      });
      const correction = afterConfirmation.confirmedCurrencyCandidates.find(
        (entry) => entry.transactionId === manual.transaction.id,
      );
      if (correction === undefined) throw new Error("Expected a revisitable currency confirmation.");
      confirmed = service.confirmPaymentCurrency({ ...context, candidate: correction, currencyCode: "EUR" });
      expect(confirmed).toMatchObject({
        currencyCode: "EUR", currencyConfirmation: {
          actor: "user", previous: [{ currencyCode: "NOK", confirmedAtIso: expect.any(String) }],
        },
      });
      const path = join(directory, "backup.json");
      createBackupSnapshot({ ...database.loadLedgerSnapshotData(), outputPath: path });
      restored = createLocalLedgerDatabase({ dbPath: join(directory, "restored.sqlite") });
      restored.replaceLedgerSnapshotData(restoreBackupSnapshot({ snapshotPath: path }));
      expect(restored.getTransactionById(manual.transaction.id)).toEqual(confirmed);
    } finally {
      restored?.close();
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("preserves CSV import evidence and protects a currency-confirmed debit during import undo", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-csv-currency-"));
    const { database, service, context } = await createContinuityFixture(directory, false);
    try {
      const csv = [
        "Utført dato;Beskrivelse;Beløp ut;Valuta;Melding/KID/Fakt.nr",
        "29.01.2026;SYNTETISK UKJENT;-1050.00;;998877",
        "29.01.2026;SYNTETISK VALUTA;-1200.00;NOK;112233",
      ].join("\n");
      const result = runCsvImportWorkflow({
        rows: parseCsvText(csv), filePath: "synthetic.csv", householdId: context.householdId,
        accountId: context.accountId, importJobId: "csv-currency-test", sourceIdentity: "synthetic-currency",
        sourceScope: "synthetic.csv", startedAtIso: "2026-02-01T00:00:00Z",
        finishedAtIso: "2026-02-01T00:00:01Z",
      }, { categoryRules: new Map(), ...database });
      expect(result.ok).toBe(true);
      const preview = service.previewAutomaticMatches(context);
      expect(preview.currencyUnknownCandidates).toMatchObject([{
        merchantRaw: "SYNTETISK UKJENT", sourceName: "synthetic.csv", statementReference: "998877",
      }]);
      expect(preview.matches).toEqual([]);
      const candidate = preview.currencyUnknownCandidates[0];
      if (candidate === undefined) throw new Error("Expected unknown CSV currency.");
      const baseline = database.loadLedgerSnapshotData().recoveryHistory?.importOperations
        .find((operation) => operation.importJobId === "csv-currency-test")?.transactionBaselines
        .find((entry) => entry.transactionId === candidate.transactionId)?.serializedTransaction;
      expect(baseline).toEqual(expect.any(String));
      expect(JSON.parse(baseline!) as { currencyCode: unknown }).toMatchObject({ currencyCode: null });
      service.confirmPaymentCurrency({ ...context, candidate, currencyCode: "NOK" });
      expect(database.getTransactionsForAccount(context.accountId)).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: candidate.transactionId, currencyCode: "NOK" }),
      ]));
      expect(database.loadLedgerSnapshotData().recoveryHistory?.importOperations
        .find((operation) => operation.importJobId === "csv-currency-test")?.transactionBaselines
        .find((entry) => entry.transactionId === candidate.transactionId)?.serializedTransaction).toBe(baseline);
      expect(database.undoImportJob("csv-currency-test")).toMatchObject({
        removedCount: 1, retainedCount: 1,
        retainedTransactions: [expect.objectContaining({ id: candidate.transactionId, reason: "changed-after-import" })],
      });
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("prompts for payment-account setup when an imported payment matches an unconfigured loan", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-import-setup-"));
    const { database, service, context } = await createContinuityFixture(directory, false);
    try {
      const result = submitManualEntry({
        householdId: context.householdId,
        accountId: context.accountId,
        bookedAtIso: "2026-01-29",
        amountMinor: -110000,
        merchantRaw: "SYNTHETIC LENDER",
        currencyCode: "NOK",
      }, [], database);
      if (!result.ok) throw new Error("Expected synthetic entry.");

      expect(service.reviewImportedPayments({
        householdId: context.householdId,
        importJobId: result.importJobId,
      })).toEqual([
        expect.objectContaining({
          loanId: context.loanId,
          differentAccount: false,
          paymentAccountConfigured: false,
        }),
      ]);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("keeps a PDF debit without stated currency unconfirmed through import and mortgage review", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-pdf-currency-"));
    const { database, service, context } = await createContinuityFixture(directory, false);
    try {
      service.savePaymentScope({ ...context, scope: "unknown" });
      const pdfText = [
        "ROGALAND SPAREBANK",
        "Kontoopplysninger",
        "Dato         Beskrivelse                              Beløp          Saldo",
        "29.01.2026   SYNTHETIC LENDER                        -1 050,00     10 000,00",
      ].join("\n");
      const result = runPdfImportWorkflow({
        pdfText, filePath: "synthetic.pdf", householdId: context.householdId, accountId: context.accountId,
        importJobId: "pdf-currency-test", startedAtIso: "2026-02-01T00:00:00Z",
        finishedAtIso: "2026-02-01T00:00:01Z",
      }, {
        parserRegistry: defaultParserAdapterRegistry,
        ...database,
        getAccountCurrencyCode: () => "NOK",
      });
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error("Expected the synthetic PDF text to import.");
      expect(result.reconciliation.fullyReconciled).toBe(false);
      expect(service.reviewImportedPayments({ householdId: context.householdId, importJobId: result.importJobId }))
        .toEqual([expect.objectContaining({ loanId: context.loanId, differentAccount: false })]);
      const repeated = runPdfImportWorkflow({
        pdfText, filePath: "synthetic.pdf", householdId: context.householdId, accountId: context.accountId,
        importJobId: "pdf-repeat", startedAtIso: "2026-02-01T00:00:00Z",
        finishedAtIso: "2026-02-01T00:00:01Z", duplicateDecisions: [{ rowIndex: 0, action: "skip" }],
      }, {
        parserRegistry: defaultParserAdapterRegistry,
        ...database,
        getAccountCurrencyCode: () => "NOK",
      });
      expect(repeated).toMatchObject({ ok: true, transactionCount: 0, duplicateCount: 1 });
      expect(service.reviewImportedPayments({ householdId: context.householdId, importJobId: "pdf-repeat" }))
        .toEqual([expect.objectContaining({ loanId: context.loanId, differentAccount: false })]);
      const autoRepeated = runPdfImportWorkflow({
        pdfText, filePath: "synthetic.pdf", householdId: context.householdId, accountId: context.accountId,
        importJobId: "pdf-auto-repeat", startedAtIso: "2026-02-01T00:00:00Z",
        finishedAtIso: "2026-02-01T00:00:01Z",
      }, {
        parserRegistry: defaultParserAdapterRegistry,
        ...database,
        getAccountCurrencyCode: () => "NOK",
      });
      expect(autoRepeated).toMatchObject({ ok: true, transactionCount: 0 });
      expect(service.reviewImportedPayments({ householdId: context.householdId, importJobId: "pdf-auto-repeat" }))
        .toEqual([expect.objectContaining({ loanId: context.loanId, differentAccount: false })]);
      const preview = service.previewAutomaticMatches(context);
      expect(preview.currencyUnknownCandidates).toMatchObject([{
        merchantRaw: "SYNTHETIC LENDER", accountCurrencyCode: "NOK", sourceName: "synthetic.pdf",
      }]);
      expect(preview.matches).toEqual([]);
      const candidate = preview.currencyUnknownCandidates[0];
      if (candidate === undefined) throw new Error("Expected unknown PDF currency.");
      expect(database.getTransactionById(candidate.transactionId)?.currencyCode).toBeUndefined();
      expect(service.confirmPaymentCurrency({ ...context, candidate, currencyCode: "NOK" }))
        .toMatchObject({ currencyCode: "NOK", sourceType: "pdf" });
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("does not suppress a mortgage proposal because an unrelated old debit lacks currency", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-unrelated-currency-"));
    const { database, service, context } = await createContinuityFixture(directory, false);
    try {
      database.appendTransactions([
        {
          id: "loan-payment", householdId: context.householdId, accountId: context.accountId,
          bookedAtIso: "2026-01-29", amountMinor: -110000, currencyCode: "NOK",
          merchantRaw: "SYNTHETIC LENDER", sourceReference: "loan-123",
        },
        {
          id: "old-purchase", householdId: context.householdId, accountId: context.accountId,
          bookedAtIso: "2025-01-10", amountMinor: -12500, merchantRaw: "SYNTHETIC GROCERY",
        },
      ]);
      const preview = service.previewAutomaticMatches(context);
      expect(preview.matches).toMatchObject([{ transactionId: "loan-payment" }]);
      expect(preview.reasons).not.toContain("currency-unknown");
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("does not change group review when opening the rejected-payment list", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-rejected-group-"));
    const { database, importer, service, context } = await createContinuityFixture(directory, false);
    try {
      database.appendTransactions([
        {
          id: "split-principal", householdId: context.householdId, accountId: context.accountId,
          bookedAtIso: "2026-01-29", amountMinor: -109000, currencyCode: "NOK",
          merchantRaw: "SYNTHETIC LENDER", sourceReference: "loan-123", sourceType: "manual",
        },
        {
          id: "split-fee", householdId: context.householdId, accountId: context.accountId,
          bookedAtIso: "2026-01-29", amountMinor: -1000, currencyCode: "NOK",
          merchantRaw: "SYNTHETIC FEE", sourceReference: "loan-123", sourceType: "manual",
        },
      ]);
      expect(service.previewAutomaticMatches(context).groupReviews).toHaveLength(1);
      importer.confirmUndo(importer.previewUndo(context.loanId).previewId);
      const path = join(directory, "synthetic-february.html");
      writeFileSync(path, scheduleHtml.replace("15.01.2026", "01.02.2026")
        .replace("Januar 2026", "Februar 2026")
        .replace("29.01.2026", "01.02.2026")
        .replace("1 000,00", "5,00").replace("90,00", "4,00")
        .replace("10,00", "1,00").replace("1 100,00", "10,00")
        .replace("99 000,00", "99 995,00"), "utf8");
      const preview = await importer.previewFiles({
        filePaths: [path], target: { kind: "existing", loanId: context.loanId }, attachmentConfirmed: true,
      });
      importer.acceptPreview(preview.previewId, true, false, { kind: "new-baseline" });
      const proposal = service.previewAutomaticMatches(context).matches
        .find((match) => match.transactionId === "split-fee");
      if (proposal === undefined) throw new Error("Expected the later payment proposal.");
      service.rejectAutomaticMatch({ ...context, proposal });
      const raw = new DatabaseSync(join(directory, "ledger.sqlite"));
      try {
        raw.prepare("UPDATE transactions SET merchant_raw = ? WHERE id = ?")
          .run("CORRECTED SYNTHETIC FEE", "split-fee");
      } finally {
        raw.close();
      }
      const normal = service.previewAutomaticMatches(context);
      expect(normal.manualCandidates).toEqual(expect.arrayContaining([
        expect.objectContaining({ transactionId: "split-fee", previouslyRejected: true }),
      ]));
      expect(service.previewAutomaticMatches({ ...context, showRejected: true }).groupReviews)
        .toEqual(normal.groupReviews);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("keeps unchanged rejected payments separate and returns changed evidence for review", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-rejected-review-"));
    const { database, service, context } = await createContinuityFixture(directory, false);
    try {
      database.appendTransactions([{
        id: "rejected-payment", householdId: context.householdId, accountId: context.accountId,
        bookedAtIso: "2026-01-29", amountMinor: -105000, currencyCode: "NOK",
        merchantRaw: "SYNTHETIC LENDER", sourceReference: "loan-123", sourceType: "manual",
      }]);
      const original = service.previewAutomaticMatches(context).manualCandidates
        .find((candidate) => candidate.transactionId === "rejected-payment");
      if (original === undefined) throw new Error("Expected a candidate.");
      service.rejectManualMatch({ ...context, proposal: original });
      expect(service.previewAutomaticMatches(context).manualCandidates).toEqual([]);
      const rejected = service.previewAutomaticMatches({ ...context, showRejected: true }).manualCandidates[0];
      expect(rejected).toMatchObject({ transactionId: "rejected-payment", previouslyRejected: true });
      if (rejected === undefined) throw new Error("Expected rejected payment to be available separately.");
      const raw = new DatabaseSync(join(directory, "ledger.sqlite"));
      try {
        raw.prepare("UPDATE transactions SET merchant_raw = ? WHERE id = ?")
          .run("CORRECTED SYNTHETIC LENDER", "rejected-payment");
      } finally {
        raw.close();
      }
      expect(() => service.confirmManualMatch({ ...context, showRejected: true, proposal: rejected }))
        .toThrow(/changed/i);
      const review = service.previewAutomaticMatches(context);
      expect(review.matches).toEqual([]);
      expect(review.manualCandidates).toMatchObject([{
        transactionId: "rejected-payment", previouslyRejected: true, merchantRaw: "CORRECTED SYNTHETIC LENDER",
      }]);
      expect(service.previewAutomaticMatches({ ...context, showRejected: true }).manualCandidates).toEqual([]);
      const changed = review.manualCandidates[0];
      if (changed === undefined) throw new Error("Expected updated evidence to be reviewable.");
      expect(service.confirmManualMatch({ ...context, proposal: changed })).toMatchObject({
        action: "confirm", matchMethod: "manual", transactionId: "rejected-payment",
      });
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("paginates rejected payments separately so they cannot crowd out new candidates", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-rejected-pages-"));
    const { database, service, context } = await createContinuityFixture(directory, false);
    try {
      database.appendTransactions(Array.from({ length: 52 }, (_, index) => ({
        id: `payment-${String(index).padStart(2, "0")}`, householdId: context.householdId,
        accountId: context.accountId, bookedAtIso: "2026-01-29", amountMinor: -(1000 + index),
        currencyCode: "NOK" as const, merchantRaw: "SYNTHETIC PURCHASE", sourceType: "manual" as const,
      })));
      for (let index = 0; index < 51; index++) {
        const candidate = service.previewAutomaticMatches(context).manualCandidates[0];
        if (candidate === undefined) throw new Error("Expected an unrejected candidate.");
        service.rejectManualMatch({ ...context, proposal: candidate });
      }
      const normal = service.previewAutomaticMatches(context);
      expect(normal.manualCandidates).toHaveLength(1);
      expect(normal.manualCandidateHasNext).toBe(false);
      const first = service.previewAutomaticMatches({ ...context, showRejected: true });
      expect(first.manualCandidates).toHaveLength(50);
      expect(first.manualCandidateHasNext).toBe(true);
      const second = service.previewAutomaticMatches({ ...context, showRejected: true, manualPage: 1 });
      expect(second.manualCandidates).toHaveLength(1);
      expect(second.manualCandidateHasNext).toBe(false);
      const candidate = second.manualCandidates[0];
      if (candidate === undefined) throw new Error("Expected the last rejected candidate.");
      expect(service.confirmManualMatch({
        ...context, showRejected: true, manualPage: 1, proposal: candidate,
      })).toMatchObject({ transactionId: candidate.transactionId, action: "confirm" });
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("offers a different CSV KID for manual review without automatically matching it", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-csv-reference-"));
    const fixture = await createContinuityFixture(directory, false);
    const { database, service, context } = fixture;
    try {
      const csv = [
        "Utført dato;Beskrivelse;Beløp ut;Valuta;Melding/KID/Fakt.nr",
        "29.01.2026;SYNTETISK BANK;-1050.00;NOK;9988776655",
        "29.01.2026;SYNTETISK ANNEN;-1150.00;NOK;",
        "29.01.2026;SYNTETISK MATCH;-1100.00;NOK;loan-123",
      ].join("\n");
      const result = runCsvImportWorkflow({
        rows: parseCsvText(csv),
        filePath: "synthetic.csv",
        householdId: context.householdId,
        accountId: context.accountId,
        importJobId: "csv-reference-test",
        sourceIdentity: "synthetic-reference-csv",
        sourceScope: "synthetic.csv",
        startedAtIso: "2026-02-01T00:00:00Z",
        finishedAtIso: "2026-02-01T00:00:01Z",
      }, { categoryRules: new Map(), ...database });
      expect(result.ok).toBe(true);
      const review = service.previewAutomaticMatches(context);
      expect(review.matches).toMatchObject([{ merchantRaw: "SYNTETISK MATCH" }]);
      expect(review.manualCandidates).toEqual(expect.arrayContaining([
        expect.objectContaining({
          merchantRaw: "SYNTETISK BANK", statementReference: "9988776655", referenceComparison: "different",
        }),
        expect.objectContaining({
          merchantRaw: "SYNTETISK ANNEN", statementReference: null, referenceComparison: "unknown",
        }),
      ]));
      const candidate = review.manualCandidates.find((entry) => entry.merchantRaw === "SYNTETISK BANK");
      if (candidate === undefined) throw new Error("Expected the imported payment candidate.");
      expect(() => service.confirmManualMatch({
        ...context, proposal: { ...candidate, referenceComparison: "same" },
      })).toThrow(/changed/i);
      expect(service.confirmManualMatch({ ...context, proposal: candidate })).toMatchObject({
        action: "confirm", matchMethod: "manual", transactionId: candidate.transactionId,
      });
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it.each(["split", "combined"] as const)(
    "keeps the %s group review in its original month through future-only refreshes and month navigation",
    async (kind) => {
      const directory = mkdtempSync(join(process.cwd(), ".mortgage-group-refresh-"));
      const reference = kind === "split" ? "loan-123" : "shared-loan-reference";
      const firstSchedule = kind === "split" ? scheduleHtml : scheduleHtml
        .replace("loan-123", reference).replace("1 000,00", "600,00")
        .replace("1 100,00", "700,00").replace("99 000,00", "99 400,00");
      const secondSchedule = scheduleHtml.replace("loan-123", reference).replace("1 000,00", "300,00")
        .replace("1 100,00", "400,00").replace("99 000,00", "99 700,00");
      const schedulePaths = [join(directory, "first.html"), join(directory, "second.html")];
      writeFileSync(schedulePaths[0]!, firstSchedule, "utf8");
      writeFileSync(schedulePaths[1]!, secondSchedule, "utf8");
      const database = createLocalLedgerDatabase({
        dbPath: join(directory, "ledger.sqlite"),
        seedData: {
          household: { id: "household-a", name: "Synthetic household", createdAtIso: "2026-01-01T00:00:00.000Z" },
          accounts: [{ id: "account-a", householdId: "household-a", name: "Current", currencyCode: "NOK" }],
          transactions: kind === "split" ? [
            {
              id: "payment", householdId: "household-a", accountId: "account-a",
              bookedAtIso: "2026-02-01", amountMinor: -109000, currencyCode: "NOK",
              merchantRaw: "Synthetic lender", sourceReference: reference, sourceType: "manual",
            },
            {
              id: "fee", householdId: "household-a", accountId: "account-a",
              bookedAtIso: "2026-02-01", amountMinor: -1000, currencyCode: "NOK",
              merchantRaw: "Synthetic lender", sourceReference: reference, sourceType: "manual",
            },
          ] : [{
            id: "combined-payment", householdId: "household-a", accountId: "account-a",
            bookedAtIso: "2026-02-01", amountMinor: -110000, currencyCode: "NOK",
            merchantRaw: "Synthetic lender", sourceReference: reference, sourceType: "manual",
          }],
          importJobs: [], monthlyCategoryTargets: [],
        },
      });
      try {
        database.saveAccountStatementCoveragePeriod({
          id: "coverage-a", accountId: "account-a", startDateIso: "2026-01-26", endDateIso: "2026-02-01",
          currencyCode: "NOK", sourceName: "Synthetic statement", sourceType: "manual",
          confirmed: true, confirmedAtIso: "2026-02-02T00:00:00.000Z",
        });
        const importer = createMortgageBankImportService(database, {
          createId: (() => { let id = 0; return () => `group-refresh-${++id}`; })(),
          now: () => new Date("2026-03-05T00:00:00.000Z"),
        });
        const initialPreview = await importer.previewFiles({
          filePaths: [schedulePaths[0]!],
          target: { kind: "new-source-only", label: "First synthetic loan", currencyCode: "NOK" },
          attachmentConfirmed: true,
        });
        const first = importer.acceptPreview(initialPreview.previewId, true);
        const versions = [first];
        if (kind === "combined") {
          const secondPreview = await importer.previewFiles({
            filePaths: [schedulePaths[1]!],
            target: { kind: "new-source-only", label: "Second synthetic loan", currencyCode: "NOK" },
            attachmentConfirmed: true,
          });
          versions.push(importer.acceptPreview(secondPreview.previewId, true, false,
            { kind: "additional-borrowing", relatedLoanId: first.loanId }));
        }
        const service = createMortgageReconciliationService(database);
        const context = (loanId: string) => ({ householdId: "household-a", loanId, accountId: "account-a" });
        const initialReview = service.previewAutomaticMatches(context(first.loanId)).groupReviews[0];
        if (initialReview === undefined) throw new Error("Expected an initial group review.");
        expect(initialReview.status).toBe(kind === "split" ? "split-review" : "combined-review");
        expect(initialReview.obligationIds).toHaveLength(versions.length);
        expect(initialReview.transactionIds).toEqual(kind === "split" ? ["fee", "payment"] : ["combined-payment"]);
        const januaryObligations = versions.map((version) => {
          const events = service.previewAutomaticMatches(context(version.loanId)).cashEvents
            .filter((event) => event.periodStartIso === "2026-01-01");
          if (events.length !== 1) throw new Error("Expected one January obligation per loan.");
          return { loanId: version.loanId, obligationId: events[0]!.obligationId, sourceVersionId: version.id };
        });
        expect(initialReview.obligationIds).toEqual(januaryObligations.map((event) => event.obligationId).sort());
        const transactions = database.getTransactionsForAccount("account-a");
        const outputPath = join(directory, "ledger.csv");
        const assertNavigation = (refreshedLoanIds: readonly string[]) => {
          for (const version of versions) {
            const preview = service.previewAutomaticMatches(context(version.loanId));
            expect.soft(preview.groupReviews).toMatchObject([{
              reviewId: initialReview.reviewId, status: initialReview.status,
              obligationIds: initialReview.obligationIds, transactionIds: initialReview.transactionIds,
            }]);
            expect.soft(preview.matches).toEqual([]);
            expect.soft(preview.manualCandidates).toEqual([]);
          }
          const january = queryHouseholdDashboardView(database, "household-a", "2026-01");
          const february = queryHouseholdDashboardView(database, "household-a", "2026-02");
          const march = queryHouseholdDashboardView(database, "household-a", "2026-03");
          const januaryAgain = queryHouseholdDashboardView(database, "household-a", "2026-01");
          if (january.state === "loading" || february.state === "loading" ||
              march.state === "loading" || januaryAgain.state === "loading") {
            throw new Error("Expected monthly dashboards to be ready.");
          }
          expect.soft(january.snapshot.monthlyTotals.expenseMinor).toBe(0);
          expect.soft(february.snapshot.monthlyTotals.expenseMinor).toBe(110000);
          expect.soft(march.snapshot.monthlyTotals.expenseMinor).toBe(0);
          expect.soft(february.snapshot.mortgageCashEvents).toEqual([]);
          expect.soft(march.snapshot.mortgageCashEvents.map((event) => event.loanId).sort())
            .toEqual([...refreshedLoanIds].sort());
          expect.soft(january.snapshot.mortgageCashEvents).toHaveLength(versions.length);
          expect.soft(januaryAgain.snapshot.mortgageCashEvents).toEqual(january.snapshot.mortgageCashEvents);
          for (const obligation of januaryObligations) {
            expect.soft(january.snapshot.mortgageCashEvents).toContainEqual(expect.objectContaining({
              ...obligation, periodStartIso: "2026-01-01",
              sourceValidity: "active",
              settlement: expect.objectContaining({
                status: initialReview.status, reviewId: initialReview.reviewId,
                transactionIds: [], decisionIds: [], bookedTransactions: [],
                bookedAmountMinor: null, remainingAmountMinor: null,
              }),
            }));
          }
          expect.soft(database.getTransactionsForAccount("account-a")).toEqual(transactions);
          expect.soft(database.listMortgagePaymentDecisions("household-a")).toEqual([]);
          exportLedgerCsvToFile({ ledger: database, outputPath });
          const bookedRows = readFileSync(outputPath, "utf8").trimEnd().split(/\r?\n/).slice(1)
            .map((row) => row.split(",").slice(0, 5));
          expect(bookedRows).toEqual(kind === "split" ? [
            ["fee", "household-a", "account-a", "2026-02-01", "-1000"],
            ["payment", "household-a", "account-a", "2026-02-01", "-109000"],
          ] : [["combined-payment", "household-a", "account-a", "2026-02-01", "-110000"]]);
        };
        assertNavigation([]);
        const refreshedLoanIds: string[] = [];
        for (const [index, version] of versions.entries()) {
          const refreshPath = join(directory, `future-${index}.html`);
          const initialSchedule = index === 0 ? firstSchedule : secondSchedule;
          writeFileSync(refreshPath, initialSchedule.replace("15.01.2026", "05.03.2026")
            .replace("Januar 2026", "Mars 2026").replace("29.01.2026", "29.03.2026"), "utf8");
          const refresh = await importer.previewFiles({
            filePaths: [refreshPath], target: { kind: "existing", loanId: version.loanId },
            attachmentConfirmed: true,
          });
          expect(refresh.refreshComparison?.status).not.toBe("comparable");
          importer.acceptPreview(refresh.previewId, true, false, { kind: "new-baseline" });
          refreshedLoanIds.push(version.loanId);
          assertNavigation(refreshedLoanIds);
        }
      } finally {
        database.close();
        rmSync(directory, { recursive: true, force: true });
      }
    },
  );

  it("preserves an existing account balance checkpoint when accepted mortgage source evidence is undone", async () => {
    const directory = mkdtempSync(join(process.cwd(), ".mortgage-undo-checkpoint-"));
    const databasePath = join(directory, "ledger.sqlite");
    const snapshotPath = join(directory, "backup.json");
    const schedulePath = join(directory, "schedule.html");
    writeFileSync(schedulePath, scheduleHtml, "utf8");
    let database = createLocalLedgerDatabase({
      dbPath: databasePath,
      seedData: {
        household: { id: "household-a", name: "Synthetic household", createdAtIso: "2026-01-01T00:00:00.000Z" },
        accounts: [{ id: "account-a", householdId: "household-a", name: "Current", currencyCode: "NOK" }],
        transactions: [{
          id: "protected-payment", householdId: "household-a", accountId: "account-a",
          bookedAtIso: "2026-01-29", amountMinor: -110000, currencyCode: "NOK",
          merchantRaw: "Synthetic lender", sourceReference: "loan-123", sourceType: "manual",
        }],
        importJobs: [], monthlyCategoryTargets: [],
      },
    });
    let restored: ReturnType<typeof createLocalLedgerDatabase> | undefined;
    try {
      const checkpoint = {
        id: "existing-checkpoint", accountId: "account-a", dateIso: "2026-01-31",
        currencyCode: "NOK", balanceMinor: 9000000, source: "Synthetic statement",
        recordedAtIso: "2026-02-01T12:00:00.000Z",
      };
      database.appendAccountBalanceCheckpoint(checkpoint);
      const transactions = database.getTransactionsForAccount("account-a");
      const importer = createMortgageBankImportService(database, {
        createId: (() => { let id = 0; return () => `checkpoint-undo-${++id}`; })(),
        now: () => new Date("2026-02-03T00:00:00.000Z"),
      });
      const preview = await importer.previewFiles({
        filePaths: [schedulePath],
        target: { kind: "new-source-only", label: "Synthetic loan", currencyCode: "NOK" },
        attachmentConfirmed: true,
      });
      const accepted = importer.acceptPreview(preview.previewId, true);
      expect(database.listAccountBalanceCheckpoints("account-a")).toEqual([checkpoint]);
      const laterCheckpoint = {
        id: "later-checkpoint", accountId: "account-a", dateIso: "2026-02-04",
        currencyCode: "NOK", balanceMinor: 8750000, source: "Synthetic statement",
        recordedAtIso: "2026-02-05T12:00:00.000Z",
      };
      database.appendAccountBalanceCheckpoint(laterCheckpoint);
      const checkpoints = [checkpoint, laterCheckpoint];
      const undo = importer.previewUndo(accepted.loanId);
      expect(undo).toMatchObject({
        restoredVersionId: null, conflicts: [],
        protectedRecordCounts: { bookedTransactions: 1, accountCheckpoints: 2 },
      });
      importer.confirmUndo(undo.previewId);
      expect(database.listAccountBalanceCheckpoints("account-a")).toEqual(checkpoints);
      expect(database.getTransactionsForAccount("account-a")).toEqual(transactions);
      expect(importer.listEvidenceSummaries()).toMatchObject([{ id: accepted.id, isActive: false }]);
      createBackupSnapshot({ ...database.loadLedgerSnapshotData(), outputPath: snapshotPath });
      database.close();
      database = createLocalLedgerDatabase({ dbPath: databasePath });
      expect(database.listAccountBalanceCheckpoints("account-a")).toEqual(checkpoints);
      expect(database.getTransactionsForAccount("account-a")).toEqual(transactions);
      restored = createLocalLedgerDatabase({ dbPath: join(directory, "restored.sqlite") });
      restored.replaceLedgerSnapshotData(restoreBackupSnapshot({ snapshotPath }));
      expect(restored.listAccountBalanceCheckpoints("account-a")).toEqual(checkpoints);
      expect(restored.getTransactionsForAccount("account-a")).toEqual(transactions);
    } finally {
      restored?.close();
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it.each([
    { kind: "split", transition: "undo", effectiveDate: null },
    { kind: "split", transition: "closure", effectiveDate: "2026-01-15" },
    { kind: "split", transition: "closure", effectiveDate: "2026-01-01" },
    { kind: "combined", transition: "undo", effectiveDate: null },
    { kind: "combined", transition: "closure", effectiveDate: "2026-01-15" },
    { kind: "combined", transition: "closure", effectiveDate: "2026-01-01" },
    { kind: "combined", transition: "undo-one", effectiveDate: null },
    { kind: "combined", transition: "closure-one", effectiveDate: "2026-01-15" },
    { kind: "combined", transition: "closure-one", effectiveDate: "2026-01-01" },
  ] as const)("retains $kind review evidence after $transition $effectiveDate and recovery", async ({
    kind, transition, effectiveDate,
  }) => {
    const directory = mkdtempSync(join(process.cwd(), ".mortgage-group-continuity-"));
    const databasePath = join(directory, "ledger.sqlite");
    const snapshotPath = join(directory, "backup.json");
    const firstPath = join(directory, "first.html");
    const secondPath = join(directory, "second.html");
    const reference = kind === "split" ? "loan-123" : "shared-loan-reference";
    writeFileSync(firstPath, kind === "split" ? scheduleHtml : scheduleHtml
      .replace("loan-123", reference).replace("1 000,00", "600,00")
      .replace("1 100,00", "700,00").replace("99 000,00", "99 400,00"), "utf8");
    writeFileSync(secondPath, scheduleHtml.replace("loan-123", reference).replace("1 000,00", "300,00")
      .replace("1 100,00", "400,00").replace("99 000,00", "99 700,00"), "utf8");
    let database = createLocalLedgerDatabase({
      dbPath: databasePath,
      seedData: {
        household: { id: "household-a", name: "Synthetic household", createdAtIso: "2026-01-01T00:00:00.000Z" },
        accounts: [{ id: "account-a", householdId: "household-a", name: "Current", currencyCode: "NOK" }],
        transactions: kind === "split" ? [
          {
            id: "payment", householdId: "household-a", accountId: "account-a",
            bookedAtIso: "2026-01-29", amountMinor: -109000, currencyCode: "NOK",
            merchantRaw: "Synthetic lender", sourceReference: reference, sourceType: "manual",
          },
          {
            id: "fee", householdId: "household-a", accountId: "account-a",
            bookedAtIso: "2026-01-29", amountMinor: -1000, currencyCode: "NOK",
            merchantRaw: "Synthetic lender", sourceReference: reference, sourceType: "manual",
          },
        ] : [{
          id: "combined-payment", householdId: "household-a", accountId: "account-a",
          bookedAtIso: "2026-01-29", amountMinor: -110000, currencyCode: "NOK",
          merchantRaw: "Synthetic lender", sourceReference: reference, sourceType: "manual",
        }],
        importJobs: [], monthlyCategoryTargets: [],
      },
    });
    let restored: ReturnType<typeof createLocalLedgerDatabase> | undefined;
    let unavailableRestored: ReturnType<typeof createLocalLedgerDatabase> | undefined;
    try {
      database.saveAccountStatementCoveragePeriod({
        id: "coverage-a", accountId: "account-a", startDateIso: "2026-01-26", endDateIso: "2026-02-01",
        currencyCode: "NOK", sourceName: "Synthetic statement", sourceType: "manual",
        confirmed: true, confirmedAtIso: "2026-02-02T00:00:00.000Z",
      });
      const importer = createMortgageBankImportService(database, {
        createId: (() => { let id = 0; return () => `mortgage-${String(++id).padStart(4, "0")}`; })(),
        now: () => new Date("2026-02-03T00:00:00.000Z"),
      });
      const firstPreview = await importer.previewFiles({
        filePaths: [firstPath],
        target: { kind: "new-source-only", label: "Synthetic loan", currencyCode: "NOK" },
        attachmentConfirmed: true,
      });
      const first = importer.acceptPreview(firstPreview.previewId, true);
      const loans = [first.loanId];
      if (kind === "combined") {
        const secondPreview = await importer.previewFiles({
          filePaths: [secondPath],
          target: { kind: "new-source-only", label: "Second synthetic loan", currencyCode: "NOK" },
          attachmentConfirmed: true,
        });
        const second = importer.acceptPreview(secondPreview.previewId, true, false,
          { kind: "additional-borrowing", relatedLoanId: first.loanId });
        loans.push(second.loanId);
      }
      const context = (loanId: string) => ({ householdId: "household-a", loanId, accountId: "account-a" });
      const service = createMortgageReconciliationService(database);
      const initial = service.previewAutomaticMatches(context(first.loanId));
      const review = initial.groupReviews[0];
      if (review === undefined) throw new Error("Expected an initial group review.");
      expect(review.status).toBe(kind === "split" ? "split-review" : "combined-review");
      expect(review.obligationIds).toHaveLength(loans.length);
      const originalTransactions = database.getTransactionsForAccount("account-a");
      const status = effectiveDate === "2026-01-01" ? "superseded" : "invalidated";
      const undoConflicts = [];
      const affectedLoans = transition.endsWith("-one") ? loans.slice(0, 1) : loans;
      for (const loanId of affectedLoans) {
        if (transition.startsWith("undo")) {
          const undo = importer.previewUndo(loanId);
          undoConflicts.push(undo.conflicts);
          importer.confirmUndo(undo.previewId);
        } else {
          if (effectiveDate === null) throw new Error("Expected a closure date.");
          createLoanRegistry(database, {
            createId: () => `payoff-${loanId}`,
            now: () => new Date("2026-02-04T00:00:00.000Z"),
          }).recordChange({
            loanId, effectiveDateIso: effectiveDate,
            change: { kind: "early-payoff", payoffAmountMinor: null },
          });
        }
      }
      expect(undoConflicts).toEqual(transition.startsWith("undo") ? affectedLoans.map(() => []) : []);
      const expectedReview = {
        reviewId: review.reviewId, status: review.status,
        obligationIds: review.obligationIds, transactionIds: review.transactionIds,
      };
      for (const loanId of loans) {
        const after = service.previewAutomaticMatches(context(loanId));
        expect.soft(after.groupReviews).toMatchObject([expectedReview]);
        expect.soft(after.cashEvents).toMatchObject([{
          sourceValidity: affectedLoans.includes(loanId) ? status : "active",
          settlement: {
            status: review.status, reviewId: review.reviewId,
            decisionIds: [], bookedAmountMinor: null, remainingAmountMinor: null, bookedTransactions: [],
          },
        }]);
        expect.soft(after.matches).toEqual([]);
        expect.soft(after.manualCandidates).toEqual([]);
      }
      expect(database.getTransactionsForAccount("account-a")).toEqual(originalTransactions);
      expect(database.listMortgagePaymentDecisions("household-a")).toEqual([]);
      createBackupSnapshot({ ...database.loadLedgerSnapshotData(), outputPath: snapshotPath });
      database.close();
      database = createLocalLedgerDatabase({ dbPath: databasePath });
      for (const loanId of loans) {
        expect.soft(createMortgageReconciliationService(database).previewAutomaticMatches(context(loanId)).groupReviews)
          .toMatchObject([expectedReview]);
      }
      restored = createLocalLedgerDatabase({ dbPath: join(directory, "restored.sqlite") });
      restored.replaceLedgerSnapshotData(restoreBackupSnapshot({ snapshotPath }));
      for (const loanId of loans) {
        expect.soft(createMortgageReconciliationService(restored).previewAutomaticMatches(context(loanId)).groupReviews)
          .toMatchObject([expectedReview]);
      }
      expect(restored.getTransactionsForAccount("account-a")).toEqual(originalTransactions);
      expect(restored.listMortgagePaymentDecisions("household-a")).toEqual([]);
      const snapshot = restored.loadLedgerSnapshotData();
      const competingPath = join(directory, "competing.html");
      writeFileSync(competingPath, kind === "split" ? scheduleHtml
        .replace("1 000,00", "5,00").replace("90,00", "4,00")
        .replace("10,00", "1,00").replace("1 100,00", "10,00")
        .replace("99 000,00", "99 995,00") : scheduleHtml.replace("loan-123", reference), "utf8");
      const competingImporter = createMortgageBankImportService(restored, {
        createId: (() => { let id = 0; return () => `competing-${String(++id).padStart(4, "0")}`; })(),
        now: () => new Date("2026-02-05T00:00:00.000Z"),
      });
      const competingPreview = await competingImporter.previewFiles({
        filePaths: [competingPath],
        target: { kind: "new-source-only", label: "Competing synthetic loan", currencyCode: "NOK" },
        attachmentConfirmed: true,
      });
      const competing = competingImporter.acceptPreview(competingPreview.previewId, true, false,
        { kind: "additional-borrowing", relatedLoanId: first.loanId });
      const competed = createMortgageReconciliationService(restored);
      expect.soft(competed.previewAutomaticMatches(context(first.loanId)).groupReviews).toEqual([]);
      expect.soft(competed.previewAutomaticMatches(context(competing.loanId)).groupReviews).toEqual([]);
      expect.soft(competed.previewAutomaticMatches({ ...context(first.loanId), showRejected: true }).groupReviews)
        .toEqual([]);
      expect.soft(competed.previewAutomaticMatches({ ...context(competing.loanId), showRejected: true }).groupReviews)
        .toEqual([]);
      const removedTransaction = snapshot.transactions[0];
      if (removedTransaction === undefined) throw new Error("Expected grouped payment transaction evidence.");
      const removedTransactionId = removedTransaction.id;
      restored.replaceLedgerSnapshotData({ ...snapshot, transactions: snapshot.transactions.slice(1) });
      const unavailablePreview = createMortgageReconciliationService(restored)
        .previewAutomaticMatches(context(first.loanId));
      expect(unavailablePreview.groupReviews).toMatchObject([{
          reviewId: review.reviewId,
          status: review.status,
          obligationIds: review.obligationIds,
          transactionIds: review.transactionIds,
          transactions: expect.arrayContaining([{
            transactionId: removedTransactionId,
            status: "unavailable",
          }]),
        }]);
      expect(unavailablePreview.cashEvents).toMatchObject([{
        settlement: {
          status: review.status,
          reviewId: review.reviewId,
          bookedAmountMinor: null,
          remainingAmountMinor: null,
          differenceMinor: null,
          bookedTransactions: [],
        },
      }]);
      const unavailableSnapshotPath = join(directory, "unavailable-evidence-backup.json");
      createBackupSnapshot({ ...restored.loadLedgerSnapshotData(), outputPath: unavailableSnapshotPath });
      unavailableRestored = createLocalLedgerDatabase({ dbPath: join(directory, "unavailable-restored.sqlite") });
      unavailableRestored.replaceLedgerSnapshotData(restoreBackupSnapshot({
        snapshotPath: unavailableSnapshotPath,
      }));
      const unavailableRestoredPreview = createMortgageReconciliationService(unavailableRestored)
        .previewAutomaticMatches(context(first.loanId));
      expect(unavailableRestoredPreview.groupReviews).toMatchObject([{
        reviewId: review.reviewId,
        status: review.status,
        obligationIds: review.obligationIds,
        transactionIds: review.transactionIds,
        transactions: expect.arrayContaining([{
          transactionId: removedTransactionId,
          status: "unavailable",
        }]),
      }]);
      expect(unavailableRestoredPreview.cashEvents).toMatchObject([{
        settlement: {
          status: review.status,
          reviewId: review.reviewId,
          bookedAmountMinor: null,
          remainingAmountMinor: null,
          differenceMinor: null,
          bookedTransactions: [],
        },
      }]);
    } finally {
      unavailableRestored?.close();
      restored?.close();
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it.each([false, true])("retains later reviews through predecessor and sequential undos (linked: %s)", async (linked) => {
    const directory = mkdtempSync(join(process.cwd(), ".mortgage-sequential-undo-"));
    const fixture = await createContinuityFixture(directory, linked);
    let restored: ReturnType<typeof createLocalLedgerDatabase> | undefined;
    try {
      const { database, importer, context, service, paths, first, january, decision } = fixture;
      const preview = await importer.previewFiles({
        filePaths: [paths.march], target: { kind: "existing", loanId: first.loanId },
        attachmentConfirmed: true,
      });
      const marchVersion = importer.acceptPreview(preview.previewId, true, false, { kind: "new-baseline" });
      const march = service.listCashEvents(context).find((event) => event.periodStartIso === "2026-03-01");
      if (march === undefined) throw new Error("Expected March obligation.");
      const proposal = service.previewAutomaticMatches(context).matches
        .find((match) => match.transactionId === "payment-march");
      const marchDecision = linked && proposal !== undefined
        ? service.confirmAutomaticMatch({ ...context, proposal }) : null;
      if (linked && marchDecision === null) throw new Error("Expected March payment proposal.");
      const undoMarch = importer.previewUndo(first.loanId);
      expect(undoMarch.restoredVersionId).toBe(first.id);
      expect(undoMarch.linkedPayments.map((item) => item.decisionId).sort())
        .toEqual(linked ? [decision!.id, marchDecision!.id].sort() : []);
      importer.confirmUndo(undoMarch.previewId);
      const afterMarch = service.previewAutomaticMatches(context);
      expect.soft(afterMarch.cashEvents.filter((event) => event.periodStartIso === "2026-01-01"))
        .toMatchObject([{ obligationId: january.obligationId, sourceVersionId: first.id, sourceValidity: "active" }]);
      expect.soft(afterMarch.cashEvents.filter((event) => event.periodStartIso === "2026-03-01"))
        .toMatchObject([{
          obligationId: march.obligationId, sourceVersionId: marchVersion.id, sourceValidity: "invalidated",
          settlement: linked
            ? { status: "needs-review", decisionIds: [marchDecision!.id], transactionIds: ["payment-march"] }
            : { status: "unmatched", remainingAmountMinor: null },
        }]);
      expect.soft(afterMarch.matches.some((match) => match.obligationId === march.obligationId)).toBe(false);
      expect.soft(afterMarch.manualCandidates.some((match) => match.obligationId === march.obligationId)).toBe(false);

      const undoJanuary = importer.previewUndo(first.loanId);
      expect(undoJanuary.restoredVersionId).toBeNull();
      expect(undoJanuary.linkedPayments.map((item) => item.decisionId).sort())
        .toEqual(linked ? [decision!.id, marchDecision!.id].sort() : []);
      importer.confirmUndo(undoJanuary.previewId);
      const afterBoth = service.previewAutomaticMatches(context);
      expect.soft(afterBoth.reasons).toContain("source-inactive");
      expect.soft(afterBoth.cashEvents.map((event) => [event.obligationId, event.sourceValidity]).sort())
        .toEqual([[january.obligationId, "invalidated"], [march.obligationId, "invalidated"]].sort());
      expect.soft(afterBoth.matches).toEqual([]);
      expect.soft(afterBoth.manualCandidates).toEqual([]);
      const restarted = createLocalLedgerDatabase({ dbPath: join(directory, "ledger.sqlite") });
      try {
        expect.soft(createMortgageReconciliationService(restarted).listCashEvents(context)
          .map((event) => [event.obligationId, event.sourceValidity]).sort())
          .toEqual([[january.obligationId, "invalidated"], [march.obligationId, "invalidated"]].sort());
      } finally {
        restarted.close();
      }
      const snapshotPath = join(directory, "backup.json");
      createBackupSnapshot({ ...database.loadLedgerSnapshotData(), outputPath: snapshotPath });
      restored = createLocalLedgerDatabase({ dbPath: join(directory, "restored.sqlite") });
      restored.replaceLedgerSnapshotData(restoreBackupSnapshot({ snapshotPath }));
      expect.soft(createMortgageReconciliationService(restored).listCashEvents(context)
        .map((event) => [event.obligationId, event.sourceValidity]).sort())
        .toEqual([[january.obligationId, "invalidated"], [march.obligationId, "invalidated"]].sort());
      expect(database.listMortgagePaymentDecisions("household-a")).toHaveLength(linked ? 2 : 0);
      expect(database.getTransactionsForAccount("account-a")).toHaveLength(linked ? 2 : 0);
    } finally {
      restored?.close();
      fixture.database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it.each([false, true])("retains an undone review after a new plan without overriding its active period (linked: %s)", async (linked) => {
    const directory = mkdtempSync(join(process.cwd(), ".mortgage-new-after-undo-"));
    const fixture = await createContinuityFixture(directory, linked);
    let restored: ReturnType<typeof createLocalLedgerDatabase> | undefined;
    try {
      const { database, importer, context, service, paths, first, january, decision } = fixture;
      importer.confirmUndo(importer.previewUndo(first.loanId).previewId);
      const futurePreview = await importer.previewFiles({
        filePaths: [paths.march], target: { kind: "existing", loanId: first.loanId },
        attachmentConfirmed: true,
      });
      const future = importer.acceptPreview(futurePreview.previewId, true, false, { kind: "new-baseline" });
      if (!linked) {
        const snapshot = database.loadLedgerSnapshotData();
        database.replaceLedgerSnapshotData({
          ...snapshot,
          transactions: [{
            id: "payment-january", householdId: "household-a", accountId: "account-a",
            bookedAtIso: "2026-01-29", amountMinor: -110000, currencyCode: "NOK",
            merchantRaw: "Synthetic lender", sourceReference: "loan-123", sourceType: "manual",
          }],
        });
      }
      const afterFuture = service.previewAutomaticMatches(context);
      expect.soft(afterFuture.cashEvents.filter((event) => event.periodStartIso === "2026-01-01"))
        .toMatchObject([{
          obligationId: january.obligationId, sourceVersionId: first.id, sourceValidity: "invalidated",
          settlement: linked ? { status: "needs-review", decisionIds: [decision!.id] }
            : { status: "unmatched", remainingAmountMinor: null },
        }]);
      expect.soft(afterFuture.cashEvents.filter((event) => event.periodStartIso === "2026-03-01"))
        .toMatchObject([{ sourceVersionId: future.id, sourceValidity: "active" }]);
      expect.soft(afterFuture.matches.some((match) => match.obligationId === january.obligationId)).toBe(false);
      expect.soft(afterFuture.manualCandidates.some((match) => match.obligationId === january.obligationId)).toBe(false);

      const overlapPreview = await importer.previewFiles({
        filePaths: [paths.revisedJanuary], target: { kind: "existing", loanId: first.loanId },
        attachmentConfirmed: true,
      });
      const overlap = importer.acceptPreview(overlapPreview.previewId, true, false, { kind: "new-baseline" });
      const overlapSettlement = linked ? { status: "needs-review", decisionIds: [decision!.id] }
        : { status: "unmatched", remainingAmountMinor: null };
      expect.soft(service.listCashEvents(context).filter((event) => event.periodStartIso === "2026-01-01"))
        .toMatchObject([{
          obligationId: january.obligationId, sourceVersionId: overlap.id, sourceValidity: "active", amountMinor: 110100,
          settlement: overlapSettlement,
        }]);
      const undoOverlap = importer.previewUndo(first.loanId);
      expect(undoOverlap.restoredVersionId).toBe(future.id);
      expect(undoOverlap.linkedPayments.map((item) => item.decisionId))
        .toEqual(linked ? [decision!.id] : []);
      importer.confirmUndo(undoOverlap.previewId);
      expect.soft(service.listCashEvents(context).filter((event) => event.periodStartIso === "2026-01-01"))
        .toMatchObject([{ obligationId: january.obligationId, sourceValidity: "invalidated" }]);
      const restarted = createLocalLedgerDatabase({ dbPath: join(directory, "ledger.sqlite") });
      try {
        expect.soft(createMortgageReconciliationService(restarted).listCashEvents(context)
          .filter((event) => event.periodStartIso === "2026-01-01"))
          .toMatchObject([{ obligationId: january.obligationId, sourceValidity: "invalidated" }]);
      } finally {
        restarted.close();
      }
      const snapshotPath = join(directory, "backup.json");
      createBackupSnapshot({ ...database.loadLedgerSnapshotData(), outputPath: snapshotPath });
      restored = createLocalLedgerDatabase({ dbPath: join(directory, "restored.sqlite") });
      restored.replaceLedgerSnapshotData(restoreBackupSnapshot({ snapshotPath }));
      expect.soft(createMortgageReconciliationService(restored).listCashEvents(context)
        .filter((event) => event.periodStartIso === "2026-01-01"))
        .toMatchObject([{ obligationId: january.obligationId, sourceValidity: "invalidated" }]);
      expect(database.listMortgagePaymentDecisions("household-a")).toHaveLength(linked ? 1 : 0);
      expect(database.getTransactionsForAccount("account-a")).toHaveLength(linked ? 2 : 1);
    } finally {
      restored?.close();
      fixture.database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it.each([false, true])("retains the original review identity after undo of the only plan (previously linked: %s)", async (linked) => {
    const directory = mkdtempSync(join(process.cwd(), ".mortgage-no-active-"));
    const schedulePath = join(directory, "schedule.html");
    const databasePath = join(directory, "ledger.sqlite");
    const snapshotPath = join(directory, "backup.json");
    writeFileSync(schedulePath, scheduleHtml, "utf8");
    let database = createLocalLedgerDatabase({
      dbPath: databasePath,
      seedData: {
        household: { id: "household-a", name: "Synthetic household", createdAtIso: "2026-01-01T00:00:00.000Z" },
        accounts: [{ id: "account-a", householdId: "household-a", name: "Current", currencyCode: "NOK" }],
        transactions: linked ? [{
          id: "payment-a", householdId: "household-a", accountId: "account-a",
          bookedAtIso: "2026-02-01", amountMinor: -110000, currencyCode: "NOK",
          merchantRaw: "Synthetic lender", sourceReference: "loan-123", sourceType: "manual",
        }] : [],
        importJobs: [], monthlyCategoryTargets: [],
      },
    });
    try {
      database.saveAccountStatementCoveragePeriod({
        id: "coverage-a", accountId: "account-a", startDateIso: "2026-01-26", endDateIso: "2026-02-01",
        currencyCode: "NOK", sourceName: "Synthetic statement", sourceType: "manual",
        confirmed: true, confirmedAtIso: "2026-02-02T00:00:00.000Z",
      });
      const importer = createMortgageBankImportService(database, {
        createId: (() => { let id = 0; return () => `mortgage-${++id}`; })(),
        now: () => new Date("2026-02-03T00:00:00.000Z"),
      });
      const preview = await importer.previewFiles({
        filePaths: [schedulePath],
        target: { kind: "new-source-only", label: "Synthetic loan", currencyCode: "NOK" },
        attachmentConfirmed: true,
      });
      const version = importer.acceptPreview(preview.previewId, true);
      const context = { householdId: "household-a", loanId: version.loanId, accountId: "account-a" };
      const service = createMortgageReconciliationService(database);
      const original = service.previewAutomaticMatches(context).cashEvents[0];
      if (original === undefined) throw new Error("Expected the original January obligation.");
      const proposal = service.previewAutomaticMatches(context).matches[0];
      const decision = linked && proposal !== undefined ? service.confirmAutomaticMatch({ ...context, proposal }) : null;
      if (linked && decision === null) throw new Error("Expected a confirmed January payment.");
      const undo = importer.previewUndo(version.loanId);
      expect(undo.restoredVersionId).toBeNull();
      importer.confirmUndo(undo.previewId);

      const unresolvedStatus = expect.stringMatching(/^(unmatched|needs-review)$/);
      const expected = {
        obligationId: original.obligationId,
        sourceVersionId: version.id,
        periodStartIso: "2026-01-01",
        collectionDate: { kind: "lender", dateIso: "2026-01-29", sourceVersionId: version.id },
        sourceValidity: expect.stringMatching(/^(unknown|invalidated|superseded)$/),
        settlement: linked
          ? { status: "needs-review", transactionIds: ["payment-a"], decisionIds: [decision!.id],
              remainingAmountMinor: null }
          : { status: unresolvedStatus, remainingAmountMinor: null },
      };
      const afterUndo = service.previewAutomaticMatches(context);
      expect.soft(afterUndo.reasons).toContain("source-inactive");
      expect.soft(afterUndo.cashEvents).toMatchObject([expected]);
      expect.soft(afterUndo.matches).toEqual([]);
      expect.soft(afterUndo.manualCandidates).toEqual([]);
      createBackupSnapshot({ ...database.loadLedgerSnapshotData(), outputPath: snapshotPath });
      database.close();
      database = createLocalLedgerDatabase({ dbPath: databasePath });
      expect.soft(createMortgageReconciliationService(database).listCashEvents(context)).toMatchObject([expected]);
      database.close();
      database = createLocalLedgerDatabase({ dbPath: join(directory, "restored.sqlite") });
      database.replaceLedgerSnapshotData(restoreBackupSnapshot({ snapshotPath }));
      expect.soft(createMortgageReconciliationService(database).listCashEvents(context)).toMatchObject([expected]);
      if (!linked) {
        const snapshot = database.loadLedgerSnapshotData();
        database.replaceLedgerSnapshotData({
          ...snapshot,
          transactions: [{
            id: "late-payment", householdId: "household-a", accountId: "account-a",
            bookedAtIso: "2026-02-01", amountMinor: -110000, currencyCode: "NOK",
            merchantRaw: "Synthetic lender", sourceReference: "loan-123", sourceType: "manual",
          }],
        });
      }
      const afterLatePayment = createMortgageReconciliationService(database).previewAutomaticMatches(context);
      expect.soft(afterLatePayment.cashEvents).toMatchObject([expected]);
      expect.soft(afterLatePayment.matches).toEqual([]);
      expect.soft(afterLatePayment.manualCandidates).toEqual([]);
      const dashboard = queryHouseholdDashboardView(database, "household-a", "2026-01");
      expect.soft(dashboard.state === "loading" ? null : dashboard.snapshot.mortgageCashEvents)
        .toMatchObject([expected]);
      expect(database.getTransactionsForAccount("account-a")).toHaveLength(1);
      expect(database.listMortgagePaymentDecisions("household-a")).toHaveLength(linked ? 1 : 0);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("keeps an unresolved prior period reviewable after payoff and restore, then links a late payment once", async () => {
    const directory = mkdtempSync(join(process.cwd(), ".mortgage-closed-unresolved-"));
    const schedulePath = join(directory, "schedule.html");
    const databasePath = join(directory, "ledger.sqlite");
    const snapshotPath = join(directory, "backup.json");
    writeFileSync(schedulePath, scheduleHtml.replace("</table>", `
      <tr><td>Februar 2026</td><td>28.02.2026</td><td>1 000,00</td>
        <td>89,00</td><td>10,00</td><td>1 099,00</td><td>98 000,00</td></tr>
      </table>`), "utf8");
    let database = createLocalLedgerDatabase({
      dbPath: databasePath,
      seedData: {
        household: { id: "household-a", name: "Synthetic household", createdAtIso: "2026-01-01T00:00:00.000Z" },
        accounts: [{ id: "account-a", householdId: "household-a", name: "Current", currencyCode: "NOK" }],
        transactions: [], importJobs: [], monthlyCategoryTargets: [],
      },
    });
    try {
      database.saveAccountStatementCoveragePeriod({
        id: "coverage-a", accountId: "account-a", startDateIso: "2026-01-26", endDateIso: "2026-02-01",
        currencyCode: "NOK", sourceName: "Synthetic statement", sourceType: "manual",
        confirmed: true, confirmedAtIso: "2026-02-02T00:00:00.000Z",
      });
      const importer = createMortgageBankImportService(database, {
        createId: (() => { let id = 0; return () => `mortgage-${++id}`; })(),
        now: () => new Date("2026-02-03T00:00:00.000Z"),
      });
      const preview = await importer.previewFiles({
        filePaths: [schedulePath],
        target: { kind: "new-source-only", label: "Synthetic loan", currencyCode: "NOK" },
        attachmentConfirmed: true,
      });
      const version = importer.acceptPreview(preview.previewId, true);
      const context = { householdId: "household-a", loanId: version.loanId, accountId: "account-a" };
      const original = createMortgageReconciliationService(database).listCashEvents(context)[0];
      if (original === undefined) throw new Error("Expected the original January obligation.");
      expect(original.settlement).toMatchObject({ status: "unmatched", remainingAmountMinor: null });
      createLoanRegistry(database, {
        createId: () => "payoff-a",
        now: () => new Date("2026-02-16T00:00:00.000Z"),
      }).recordChange({
        loanId: version.loanId, effectiveDateIso: "2026-02-15",
        change: { kind: "early-payoff", payoffAmountMinor: null },
      });
      expect(createMortgageReconciliationService(database).listCashEvents(context)).toContainEqual(
        expect.objectContaining({ obligationId: original.obligationId, sourceValidity: "active",
          settlement: expect.objectContaining({ status: "unmatched", remainingAmountMinor: null }) })
      );
      createBackupSnapshot({ ...database.loadLedgerSnapshotData(), outputPath: snapshotPath });
      database.close();
      database = createLocalLedgerDatabase({ dbPath: databasePath });
      expect(createMortgageReconciliationService(database).listCashEvents(context))
        .toContainEqual(expect.objectContaining({ obligationId: original.obligationId, sourceValidity: "active" }));
      database.close();
      database = createLocalLedgerDatabase({ dbPath: join(directory, "restored.sqlite") });
      database.replaceLedgerSnapshotData(restoreBackupSnapshot({ snapshotPath }));
      expect(createMortgageReconciliationService(database).listCashEvents(context))
        .toContainEqual(expect.objectContaining({ obligationId: original.obligationId, sourceValidity: "active" }));
      const snapshot = database.loadLedgerSnapshotData();
      database.replaceLedgerSnapshotData({
        ...snapshot,
        transactions: [{
          id: "late-payment", householdId: "household-a", accountId: "account-a",
          bookedAtIso: "2026-02-01", amountMinor: -110000, currencyCode: "NOK",
          merchantRaw: "Synthetic lender", sourceReference: "loan-123", sourceType: "manual",
        }],
      });
      const service = createMortgageReconciliationService(database);
      const proposal = service.previewAutomaticMatches(context).manualCandidates
        .find((entry) => entry.obligationId === original.obligationId && entry.transactionId === "late-payment");
      if (proposal === undefined) throw new Error("Expected a late payment review for the January obligation.");
      const decision = service.confirmManualMatch({ ...context, proposal });
      expect(() => service.confirmManualMatch({ ...context, proposal })).toThrow(/review|changed/i);
      expect(service.listCashEvents(context).filter((event) => event.obligationId === original.obligationId))
        .toMatchObject([{ sourceValidity: "active",
          settlement: { status: "booked", transactionIds: ["late-payment"], decisionIds: [decision.id] } }]);
      expect(database.listMortgagePaymentDecisions("household-a")).toHaveLength(1);
      expect(database.getTransactionsForAccount("account-a")).toHaveLength(1);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it.each([true, false])("retains an unresolved older period across a future-only refresh, restart and restore (lender date: %s)", async (hasDueDate) => {
    const directory = mkdtempSync(join(process.cwd(), ".mortgage-continuity-"));
    let databasePath = join(directory, "ledger.sqlite");
    const snapshotPath = join(directory, "backup.json");
    const initialPath = join(directory, "initial.html");
    const refreshPath = join(directory, "future.html");
    const laterPath = join(directory, "later.html");
    writeFileSync(initialPath, hasDueDate ? scheduleHtml : scheduleHtml.replace("29.01.2026", ""), "utf8");
    writeFileSync(refreshPath, scheduleHtml.replace("15.01.2026", "05.03.2026")
      .replace("Januar 2026", "Mars 2026").replace("29.01.2026", "29.03.2026"), "utf8");
    writeFileSync(laterPath, scheduleHtml.replace("15.01.2026", "05.04.2026")
      .replace("Januar 2026", "April 2026").replace("29.01.2026", "29.04.2026"), "utf8");
    let database = createLocalLedgerDatabase({
      dbPath: databasePath,
      seedData: {
        household: { id: "household-a", name: "Synthetic household", createdAtIso: "2026-01-01T00:00:00.000Z" },
        accounts: [{ id: "account-a", householdId: "household-a", name: "Current", currencyCode: "NOK" }],
        transactions: [], importJobs: [], monthlyCategoryTargets: [],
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
        now: () => new Date("2026-03-05T00:00:00.000Z"),
      });
      const initialPreview = await importer.previewFiles({
        filePaths: [initialPath],
        target: { kind: "new-source-only", label: "Synthetic loan", currencyCode: "NOK" },
        attachmentConfirmed: true,
      });
      const initial = importer.acceptPreview(initialPreview.previewId, true);
      const context = { householdId: "household-a", loanId: initial.loanId, accountId: "account-a" };
      const original = createMortgageReconciliationService(database).previewAutomaticMatches(context).cashEvents[0];
      expect(original).toMatchObject({
        periodStartIso: "2026-01-01", sourceVersionId: initial.id,
        collectionDate: hasDueDate ? { kind: "lender", dateIso: "2026-01-29" } : { kind: "unknown" },
        plannedComponents: { principalMinor: 100000, interestMinor: 9000, feeMinor: 1000 },
        settlement: { status: "unmatched", remainingAmountMinor: null },
      });
      if (original === undefined) throw new Error("Expected January obligation.");
      const refreshPreview = await importer.previewFiles({
        filePaths: [refreshPath], target: { kind: "existing", loanId: initial.loanId },
        attachmentConfirmed: true,
      });
      expect(refreshPreview.refreshComparison?.status).not.toBe("comparable");
      importer.acceptPreview(refreshPreview.previewId, true, false, { kind: "new-baseline" });
      const afterRefresh = createMortgageReconciliationService(database).previewAutomaticMatches(context);
      expect(afterRefresh.cashEvents.filter((event) => event.periodStartIso === "2026-01-01"))
        .toMatchObject([{ obligationId: original.obligationId, sourceVersionId: initial.id,
          plannedComponents: { principalMinor: 100000, interestMinor: 9000, feeMinor: 1000 },
          settlement: { status: "unmatched", remainingAmountMinor: null } }]);
      const laterPreview = await importer.previewFiles({
        filePaths: [laterPath], target: { kind: "existing", loanId: initial.loanId },
        attachmentConfirmed: true,
      });
      importer.acceptPreview(laterPreview.previewId, true, false, { kind: "new-baseline" });
      expect(createMortgageReconciliationService(database).previewAutomaticMatches(context).cashEvents
        .map((event) => event.periodStartIso).sort())
        .toEqual(["2026-01-01", "2026-03-01", "2026-04-01"]);

      createBackupSnapshot({ ...database.loadLedgerSnapshotData(), outputPath: snapshotPath });
      database.close();
      database = createLocalLedgerDatabase({ dbPath: databasePath });
      expect(createMortgageReconciliationService(database).previewAutomaticMatches(context).cashEvents)
        .toContainEqual(expect.objectContaining({ obligationId: original.obligationId }));
      database.close();
      databasePath = join(directory, "restored.sqlite");
      database = createLocalLedgerDatabase({ dbPath: databasePath });
      database.replaceLedgerSnapshotData(restoreBackupSnapshot({ snapshotPath }));
      expect(createMortgageReconciliationService(database).previewAutomaticMatches(context).cashEvents)
        .toContainEqual(expect.objectContaining({ obligationId: original.obligationId }));

      const snapshot = database.loadLedgerSnapshotData();
      database.replaceLedgerSnapshotData({
        ...snapshot,
        transactions: [{
          id: "late-payment", householdId: "household-a", accountId: "account-a",
          bookedAtIso: "2026-02-01", amountMinor: -110000, currencyCode: "NOK",
          merchantRaw: "Synthetic lender", sourceReference: "loan-123", sourceType: "manual",
        }],
      });
      const service = createMortgageReconciliationService(database);
      const preview = service.previewAutomaticMatches(context);
      const { decision, retryConfirmation } = (() => {
        if (hasDueDate) {
          const proposal = preview.matches.find((entry) => entry.obligationId === original.obligationId);
          if (proposal === undefined) throw new Error("Expected late payment proposal for January.");
          return {
            decision: service.confirmAutomaticMatch({ ...context, proposal }),
            retryConfirmation: () => service.confirmAutomaticMatch({ ...context, proposal }),
          };
        }
        const proposal = preview.manualCandidates.find((entry) => entry.obligationId === original.obligationId);
        if (proposal === undefined) throw new Error("Expected late manual payment proposal for January.");
        return {
          decision: service.confirmManualMatch({ ...context, proposal }),
          retryConfirmation: () => service.confirmManualMatch({ ...context, proposal }),
        };
      })();
      expect(retryConfirmation).toThrow(/changed|review/i);
      expect(service.previewAutomaticMatches(context).cashEvents.filter((event) =>
        event.obligationId === original.obligationId
      )).toMatchObject([{
        sourceVersionId: initial.id,
        collectionDate: hasDueDate ? { kind: "lender", dateIso: "2026-01-29" } : { kind: "unknown" },
        settlement: { status: "booked", transactionIds: ["late-payment"], decisionIds: [decision.id] },
      }]);
      expect(database.getTransactionsForAccount("account-a")).toHaveLength(1);
      expect(database.listMortgagePaymentDecisions("household-a")).toHaveLength(1);
      expect(createMortgageBankImportService(database).previewUndo(initial.loanId).linkedPayments)
        .toMatchObject([{ decisionId: decision.id, transactionId: "late-payment" }]);
      createBackupSnapshot({ ...database.loadLedgerSnapshotData(), outputPath: snapshotPath });
      database.close();
      database = createLocalLedgerDatabase({ dbPath: databasePath });
      database.replaceLedgerSnapshotData(restoreBackupSnapshot({ snapshotPath }));
      const restoredService = createMortgageReconciliationService(database);
      expect(restoredService.previewAutomaticMatches(context).cashEvents.filter((event) =>
        event.obligationId === original.obligationId
      )).toMatchObject([{
        sourceVersionId: initial.id,
        settlement: { status: "booked", transactionIds: ["late-payment"], decisionIds: [decision.id] },
      }]);

      const restoredImporter = createMortgageBankImportService(database);
      const undoBeforeChange = restoredImporter.previewUndo(initial.loanId);
      const loans = createLoanRegistry(database, {
        createId: (() => { let id = 0; return () => `continuity-change-${++id}`; })(),
        now: () => new Date("2026-03-06T00:00:00.000Z"),
      });
      const payoff = loans.recordChange({
        loanId: initial.loanId, effectiveDateIso: "2026-02-15",
        change: { kind: "early-payoff", payoffAmountMinor: null },
      });
      const closed = restoredService.previewAutomaticMatches(context).cashEvents;
      expect(closed.filter((event) => event.obligationId === original.obligationId))
        .toMatchObject([{ sourceValidity: "active", settlement: { status: "booked" } }]);
      expect(closed.filter((event) => event.periodStartIso === "2026-03-01"))
        .toMatchObject([{ sourceValidity: "superseded" }]);
      expect(() => restoredImporter.confirmUndo(undoBeforeChange.previewId)).toThrow(/changed/i);
      expect(restoredImporter.previewUndo(initial.loanId).conflicts)
        .toEqual(expect.arrayContaining([expect.objectContaining({ kind: "loan-change", eventId: payoff.id })]));
      loans.correctChange({ action: "void", loanId: initial.loanId, targetEventId: payoff.id });
      const affected = loans.recordChange({
        loanId: initial.loanId, effectiveDateIso: "2026-01-15",
        change: { kind: "extra-repayment", amountMinor: 50000 },
      });
      expect(restoredService.previewAutomaticMatches(context).cashEvents.filter((event) =>
        event.obligationId === original.obligationId
      )).toMatchObject([{ sourceValidity: "invalidated", settlement: { status: "needs-review" } }]);
      expect(restoredImporter.previewUndo(initial.loanId).conflicts)
        .toEqual(expect.arrayContaining([expect.objectContaining({
          kind: "predecessor-invalid", periodKeys: ["2026-03"],
        })]));
      loans.correctChange({ action: "void", loanId: initial.loanId, targetEventId: affected.id });
      const undo = restoredImporter.previewUndo(initial.loanId);
      expect(undo.conflicts).toEqual([]);
      restoredImporter.confirmUndo(undo.previewId);
      const afterUndo = restoredService.previewAutomaticMatches(context);
      expect(afterUndo.cashEvents.filter((event) => event.obligationId === original.obligationId))
        .toMatchObject([{ sourceVersionId: initial.id, sourceValidity: "active" }]);
      expect(database.getTransactionsForAccount("account-a")).toHaveLength(1);
      expect(database.listMortgagePaymentDecisions("household-a")).toHaveLength(1);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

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
      expect(loans.listChanges(version.loanId)).toEqual([preexistingChange, recorded, correction]);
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
          { transactionId: "other-reference", referenceComparison: "different" },
          { transactionId: "payment-a", bookedDateIso: "2026-01-29", scheduledAmountMinor: 110000 },
          { transactionId: "payment-b", bookedDateIso: "2026-02-01", scheduledAmountMinor: 110000 },
        ],
      });
      expect(service).toHaveProperty("confirmManualMatch");
      const candidate = result.manualCandidates[2]!;
      const decision = service.confirmManualMatch({ ...context, proposal: candidate });
      expect(decision).toMatchObject({ transactionId: "payment-b", action: "confirm", matchMethod: "manual" });
      expect(service.previewAutomaticMatches(context)).toMatchObject({
        manualCandidates: [],
        associations: [{ transactionId: "payment-b", status: "linked" }],
      });
      expect(() => service.confirmManualMatch({ ...context, proposal: result.manualCandidates[0]! }))
        .toThrow(/review/i);
      service.unlinkPayment({ householdId: context.householdId, loanId: context.loanId, decisionId: decision.id });
      const relinkCandidate = service.previewAutomaticMatches({ ...context, showRejected: true }).manualCandidates
        .find((entry) => entry.transactionId === "payment-b");
      expect(relinkCandidate).toMatchObject({ transactionId: "payment-b", previouslyRejected: true });
      if (relinkCandidate === undefined) throw new Error("Expected an explicitly marked relink candidate.");
      const relinked = service.confirmManualMatch({ ...context, showRejected: true, proposal: relinkCandidate });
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

  it("keeps a month and debit day as an unknown due date for manual payment review", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-month-debit-day-"));
    const { database, service, context, importer, paths } = await createContinuityFixture(directory, "unconfirmed");
    try {
      writeFileSync(paths.revisedJanuary, scheduleHtml
        .replace("15.01.2026", "06.05.2026")
        .replace("</dl>", "<dt>Trekkdato</dt><dd>29.</dd></dl>")
        .replace("<th>Forfallsdato</th>", "")
        .replace("<td>29.01.2026</td>", ""), "utf8");
      const preview = await importer.previewFiles({
        filePaths: [paths.revisedJanuary],
        target: { kind: "existing", loanId: context.loanId },
        attachmentConfirmed: true,
      });
      importer.acceptPreview(preview.previewId, true, false, { kind: "new-baseline" });
      service.savePaymentScope({ ...context, scope: "full" });
      const before = database.getTransactionsForAccount(context.accountId);

      expect(service.associateAutomaticPayments(context)).toEqual([]);
      const review = service.previewAutomaticMatches(context);
      expect(review.reasons).toContain("due-date-unknown");
      expect(review.matches).toEqual([]);
      const candidate = review.manualCandidates.find((entry) => entry.transactionId === "payment-january");
      expect(candidate).toMatchObject({ dueDateIso: null, bookedDateIso: "2026-01-29" });
      if (candidate === undefined) throw new Error("Expected the booked payment for manual review.");
      expect(service.confirmManualMatch({ ...context, proposal: candidate })).toMatchObject({
        action: "confirm", matchMethod: "manual", transactionId: "payment-january",
      });
      expect(database.getTransactionsForAccount(context.accountId)).toEqual(before);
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

  it.each([
    [-105000, -5000],
    [-115000, 5000],
  ])("lets a user reject and relink a booked amount of %i without rewriting evidence", async (amountMinor, differenceMinor) => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-amount-review-"));
    const schedulePath = join(directory, "schedule.html");
    writeFileSync(schedulePath, scheduleHtml, "utf8");
    const database = createLocalLedgerDatabase({
      dbPath: join(directory, "ledger.sqlite"),
      seedData: {
        household: { id: "household-a", name: "Synthetic household", createdAtIso: "2026-01-01T00:00:00.000Z" },
        accounts: [{ id: "account-a", householdId: "household-a", name: "Current", currencyCode: "NOK" }],
        transactions: [{
          id: "payment-a", householdId: "household-a", accountId: "account-a",
          bookedAtIso: "2026-02-01", amountMinor, currencyCode: "NOK",
          merchantRaw: "Synthetic lender", sourceReference: "loan-123", sourceType: "manual",
        }],
        importJobs: [],
        monthlyCategoryTargets: [],
      },
    });
    try {
      const importer = createMortgageBankImportService(database);
      const preview = await importer.previewFiles({
        filePaths: [schedulePath],
        target: { kind: "new-source-only", label: "Synthetic loan", currencyCode: "NOK" },
        attachmentConfirmed: true,
      });
      const version = importer.acceptPreview(preview.previewId, true);
      const service = createMortgageReconciliationService(database);
      const context = { householdId: "household-a", loanId: version.loanId, accountId: "account-a" };
      const before = database.getTransactionById("payment-a");
      const review = service.previewAutomaticMatches(context);
      expect(review.matches).toEqual([]);
      const candidate = review.manualCandidates.find((entry) => entry.transactionId === "payment-a");
      expect(candidate).toMatchObject({
        scheduledAmountMinor: 110000, bookedAmountMinor: amountMinor,
        periodStartIso: "2026-01-01", bookedDateIso: "2026-02-01",
      });
      if (candidate === undefined) throw new Error("Expected an amount-difference candidate.");
      expect(() => service.rejectManualMatch({
        ...context, proposal: { ...candidate, bookedAmountMinor: amountMinor - 1 },
      })).toThrow(/evidence changed/i);
      service.rejectManualMatch({ ...context, proposal: candidate });
      const rejected = service.previewAutomaticMatches({ ...context, showRejected: true }).manualCandidates
        .find((entry) => entry.transactionId === "payment-a");
      expect(rejected?.previouslyRejected).toBe(true);
      if (rejected === undefined) throw new Error("Expected the rejected candidate to remain available.");
      service.confirmManualMatch({ ...context, showRejected: true, proposal: rejected });
      expect(service.listCashEvents(context)[0]).toMatchObject({
        amountMinor: 110000,
        settlement: {
          status: "booked", bookedAmountMinor: amountMinor, differenceMinor,
          remainingAmountMinor: null,
        },
      });
      expect(database.getTransactionById("payment-a")).toEqual(before);
      const february = queryHouseholdDashboardView(database, "household-a", "2026-02");
      expect(february.state === "loading" ? null : february.snapshot.monthlyTotals.expenseMinor).toBe(-amountMinor);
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
        cashScope: { householdId: "household-a", accountIds: [], status: "unknown" },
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
        mortgageCashEvents: [{
          obligationId: decision.obligationId,
          sourceValidity: "invalidated",
          settlement: {
            status: "needs-review", transactionIds: ["payment-a"], decisionIds: [decision.id],
            bookedAmountMinor: null, remainingAmountMinor: null,
          },
        }],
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
      const manualTerms = restoredImporter.getManualTerms(laterVersion.loanId);
      restoredImporter.saveManualTermCorrection({
        loanId: laterVersion.loanId,
        field: "originalPrincipalMinor",
        value: 10_500_000,
        expectedRevision: manualTerms.revision,
        decision: "manual",
      });
      database.appendImportJobAndTransactions({
        id: "later-import", householdId: "household-a", sourceType: "csv",
        sourceName: "synthetic-later.csv", startedAtIso: "2026-02-04T00:00:00.000Z",
      }, [{
        id: "later-booked-payment", householdId: "household-a", accountId: "account-a",
        bookedAtIso: "2026-02-04", amountMinor: -105_000, currencyCode: "NOK",
        merchantRaw: "Synthetic lender", sourceReference: "later-payment",
        sourceType: "csv", importJobId: "later-import",
      }]);
      const laterLoans = createLoanRegistry(database, {
        createId: (() => { let id = 0; return () => `later-loan-change-${++id}`; })(),
        now: () => new Date("2026-12-31T12:00:00.000Z"),
      });
      const laterChange = laterLoans.recordChange({
        loanId: refreshedVersion.loanId,
        effectiveDateIso: "2026-01-30",
        change: { kind: "rate-change", annualInterestRateBasisPoints: 550 },
      });
      const laterReconciliation = restoredImporter.listEvidenceSummaries()
        .find((entry) => entry.id === laterVersion.id)?.reconciliationCandidates
        .find((entry) => entry.schedulePeriodKey === "2026-01");
      if (laterReconciliation === undefined) throw new Error("Expected a dependent review of the later source.");
      const dependentDecision = restoredImporter.reconcileInvalidatedPeriod({
        loanId: laterVersion.loanId,
        ...laterReconciliation,
      });
      const beforeBlockedUndo = database.loadLedgerSnapshotData();
      const cancelledUndo = restoredImporter.previewUndo(refreshedVersion.loanId);
      expect(cancelledUndo.conflicts).toContainEqual({
        kind: "predecessor-invalid", periodKeys: ["2026-01"],
      });
      expect(restoredImporter.cancelUndoPreview(cancelledUndo.previewId)).toBe(true);
      expect(() => restoredImporter.confirmUndo(cancelledUndo.previewId)).toThrow(/not found or has expired/i);
      expect(database.loadLedgerSnapshotData()).toEqual(beforeBlockedUndo);
      const blockedUndo = restoredImporter.previewUndo(refreshedVersion.loanId);
      expect(blockedUndo.conflicts).toContainEqual({
        kind: "predecessor-invalid", periodKeys: ["2026-01"],
      });
      expect(() => restoredImporter.confirmUndo(blockedUndo.previewId)).toThrow(/resolve.*loan change/i);
      expect(database.loadLedgerSnapshotData()).toEqual(beforeBlockedUndo);
      expect(restoredImporter.listEvidenceSummaries().find((entry) => entry.id === laterVersion.id)
        ?.isActive).toBe(true);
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
      expect(database.getTransactionById("later-booked-payment")).toMatchObject({
        bookedAtIso: "2026-02-04", amountMinor: -105_000,
      });
      expect(restoredImporter.getManualTerms(laterVersion.loanId).fields.originalPrincipalMinor.manualValue)
        .toBe(10_500_000);
      expect(database.loadLedgerSnapshotData().mortgageEvidenceLifecycleEvents).toContainEqual(dependentDecision);
      database.close();
      database = createLocalLedgerDatabase({ dbPath: databasePath });
      const reopenedImporter = createMortgageBankImportService(database);
      expect(reopenedImporter.listEvidenceSummaries().find((entry) => entry.id === refreshedVersion.id))
        .toMatchObject({ isActive: true, invalidatedSchedulePeriodKeys: [] });
      expect(reopenedImporter.getManualTerms(laterVersion.loanId).fields.originalPrincipalMinor.manualValue)
        .toBe(10_500_000);
      expect(database.getTransactionById("later-booked-payment")?.amountMinor).toBe(-105_000);
      const reopenedEvents = database.loadLedgerSnapshotData().mortgageEvidenceLifecycleEvents;
      expect(reopenedEvents).toContainEqual(dependentDecision);
      expect(() => reopenedImporter.confirmUndo(undo.previewId)).toThrow(/not found or has expired/i);
      expect(database.loadLedgerSnapshotData().mortgageEvidenceLifecycleEvents).toEqual(reopenedEvents);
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
      expect(() => service.linkPaymentReversal({
        ...context, decisionId: confirmation.id, candidate: reversalCandidate,
      })).toThrow(/not active/i);
      expect(database.listMortgagePaymentDecisions("household-a")).toEqual([
        confirmation, reversalDecision,
      ]);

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
      const restoredService = createMortgageReconciliationService(database);
      const unlink = restoredService.unlinkPayment({ ...context, decisionId: reversalDecision.id });
      expect(() => restoredService.unlinkPayment({ ...context, decisionId: reversalDecision.id }))
        .toThrow(/changed|not active/i);
      const afterUnlink = restoredService.previewAutomaticMatches(context);
      expect(afterUnlink.associations).toEqual([]);
      expect(afterUnlink.matches).toEqual([]);
      expect(afterUnlink.cashEvents[0]?.settlement).toMatchObject({
        status: "needs-review",
        reversals: [{ decisionId: reversalDecision.id, transactionId: "refund-a", isCurrentAssociation: false }],
      });
      expect(database.listMortgagePaymentDecisions("household-a")).toEqual([confirmation, reversalDecision, unlink]);
      expect(database.getTransactionById("payment-a")).toEqual(originalPayment);
      expect(database.getTransactionById("refund-a")).toEqual(reversalPayment);
      const manual = restoredService.previewAutomaticMatches({ ...context, showRejected: true }).manualCandidates
        .find((candidate) => candidate.transactionId === "payment-a");
      if (manual === undefined) throw new Error("Expected an explicitly reviewable original payment.");
      restoredService.confirmManualMatch({ ...context, showRejected: true, proposal: manual });
      expect(restoredService.previewAutomaticMatches(context).cashEvents[0]?.settlement).toMatchObject({
        status: "booked",
        reversals: [{ decisionId: reversalDecision.id, isCurrentAssociation: false }],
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
        accounts: [
          { id: "account-a", householdId: "household-a", name: "Current", currencyCode: "NOK" },
          { id: "account-b", householdId: "household-a", name: "Savings", currencyCode: "NOK" },
        ],
        transactions: [
          {
            id: "mortgage-payment", householdId: "household-a", accountId: "account-a",
            bookedAtIso: "2026-01-29", amountMinor: -109000, currencyCode: "NOK",
            merchantRaw: "Synthetic lender", sourceReference: "loan-123", sourceType: "manual",
          },
          {
            id: "mortgage-fee", householdId: "household-a", accountId: "account-b",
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
      const beforeA = database.getTransactionsForAccount("account-a");
      const beforeB = database.getTransactionsForAccount("account-b");
      const result = createMortgageReconciliationService(database).previewAutomaticMatches({
        householdId: "household-a", loanId: version.loanId, accountId: "account-a",
      });

      expect(result.matches).toEqual([]);
      expect(result.groupReviews).toMatchObject([{
        status: "split-review",
        obligationIds: [expect.any(String)],
        transactionIds: ["mortgage-fee", "mortgage-payment"],
        transactions: [
          { transactionId: "mortgage-fee", amountMinor: -1000, bookedAtIso: "2026-01-29", accountName: "Savings" },
          { transactionId: "mortgage-payment", amountMinor: -109000, bookedAtIso: "2026-01-29", accountName: "Current" },
        ],
      }]);
      const reviewId = result.groupReviews[0]?.reviewId;
      if (reviewId === undefined) throw new Error("Expected one split mortgage payment review.");
      expect(result.cashEvents).toMatchObject([{
        settlement: { status: "split-review", reviewId },
      }]);
      expect(database.getTransactionsForAccount("account-a")).toEqual(beforeA);
      expect(database.getTransactionsForAccount("account-b")).toEqual(beforeB);
      createBackupSnapshot({ ...database.loadLedgerSnapshotData(), outputPath: snapshotPath });
      database.close();
      database = createLocalLedgerDatabase({ dbPath: databasePath });
      expect(createMortgageReconciliationService(database).previewAutomaticMatches({
        householdId: "household-a", loanId: version.loanId, accountId: "account-a",
      }).groupReviews[0]?.reviewId).toBe(reviewId);
      expect(database.getTransactionsForAccount("account-b")).toEqual(beforeB);
      restoredDatabase = createLocalLedgerDatabase({ dbPath: join(directory, "restored.sqlite") });
      restoredDatabase.replaceLedgerSnapshotData(restoreBackupSnapshot({ snapshotPath }));
      const restored = createMortgageReconciliationService(restoredDatabase).previewAutomaticMatches({
        householdId: "household-a", loanId: version.loanId, accountId: "account-a",
      });
      expect(restored.groupReviews[0]?.reviewId).toBe(reviewId);
      expect(restored.groupReviews[0]?.transactions).toMatchObject([
        { transactionId: "mortgage-fee", accountName: "Savings" },
        { transactionId: "mortgage-payment", accountName: "Current" },
      ]);
      expect(restoredDatabase.getTransactionsForAccount("account-a")).toEqual(beforeA);
      expect(restoredDatabase.getTransactionsForAccount("account-b")).toEqual(beforeB);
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
        accounts: [
          { id: "account-a", householdId: "household-a", name: "Current", currencyCode: "NOK" },
          { id: "account-b", householdId: "household-a", name: "Savings", currencyCode: "NOK" },
        ],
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
      expect(firstReview.groupReviews[0]?.obligations).toEqual([
        expect.objectContaining({
          loanId: firstVersion.loanId,
          loanLabel: "First synthetic loan",
          periodStartIso: "2026-01-01",
          amountMinor: 70000,
          currencyCode: "NOK",
          plannedComponents: { principalMinor: 60000, interestMinor: 9000, feeMinor: 1000 },
        }),
        expect.objectContaining({
          loanId: secondVersion.loanId,
          loanLabel: "Second synthetic loan",
          periodStartIso: "2026-01-01",
          amountMinor: 40000,
          currencyCode: "NOK",
          plannedComponents: { principalMinor: 30000, interestMinor: 9000, feeMinor: 1000 },
        }),
      ]);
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
      const scoped = queryHouseholdDashboardView(
        database, "household-a", "2026-01", undefined, undefined, undefined,
        { accountId: "account-b", currencyCode: "NOK" },
      );
      if (scoped.state === "loading") throw new Error("Expected the scoped dashboard to be ready.");
      expect(scoped.snapshot.monthlyTotals.expenseMinor).toBe(0);
      expect(scoped.snapshot.mortgageCashEvents).toMatchObject([
        { loanId: firstVersion.loanId, settlement: { status: "combined-review", reviewId } },
        { loanId: secondVersion.loanId, settlement: { status: "combined-review", reviewId } },
      ]);
      expect(filterMortgageCashEvents(scoped.snapshot.mortgageCashEvents, { currencyCode: "EUR" })).toEqual([]);
      expect(filterMortgageCashEvents(scoped.snapshot.mortgageCashEvents, { accountId: "account-a" }))
        .toHaveLength(2);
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
