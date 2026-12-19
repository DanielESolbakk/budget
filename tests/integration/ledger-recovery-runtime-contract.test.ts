import { copyFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildBackupSnapshot } from "../../src/app/backup/createBackupSnapshot.js";
import { createLocalLedgerDatabase } from "../../src/app/backup/localLedgerSqlite.js";
import { LedgerOperationCoordinator } from "../../src/app/ledgerOperationCoordinator.js";
import { runPdfImportWorkflow } from "../../src/app/import/importPdf.js";
import { restoreBackupSnapshot } from "../../src/app/backup/restoreBackupSnapshot.js";
import { createPreRestoreBackupSnapshot } from "../../src/app/backup/snapshotCatalog.js";
import type { LedgerSnapshotData } from "../../src/domain/backup/snapshotContract.js";
import type { Transaction } from "../../src/domain/types.js";

const HOUSEHOLD = {
  id: "hh-recovery",
  name: "Recovery Household",
  createdAtIso: "2026-01-01T00:00:00Z",
};
const ACCOUNT = {
  id: "acc-recovery",
  householdId: HOUSEHOLD.id,
  name: "Brukskonto",
  currencyCode: "NOK" as const,
};

interface BackupSnapshotCatalogEntry {
  snapshotPath: string;
  kind: "backup" | "pre-restore";
  version: "1" | "2";
  householdName: string;
  createdAtIso: string;
  savedAtIso: string;
  accountCount: number;
  transactionCount: number;
  contentHashSha256: string;
}

interface BackupSnapshotCatalogStore {
  saveBackupSnapshot?: (entry: BackupSnapshotCatalogEntry) => void;
  listBackupSnapshots?: () => BackupSnapshotCatalogEntry[];
}

function createSnapshotData(): LedgerSnapshotData {
  return {
    household: HOUSEHOLD,
    recoveryHistory: {
      merchantCorrections: [],
      transactionCategoryEdits: [],
      sameMerchantPropagations: [],
      importOperations: [],
    },
    categories: [
      { id: "dining", label: "Dining" },
      { id: "fees", label: "Fees" },
      { id: "fuel", label: "Fuel" },
      { id: "groceries", label: "Groceries & food" },
      { id: "health", label: "Health" },
      { id: "housing", label: "Housing" },
      { id: "insurance", label: "Insurance" },
      { id: "other", label: "Other" },
      { id: "public-transit", label: "Public transit" },
      { id: "restored", label: "restored" },
      { id: "salary", label: "Salary / wages" },
      { id: "shopping", label: "Shopping" },
      { id: "subscriptions", label: "Subscriptions" },
      { id: "transport", label: "Transport" },
      { id: "utilities", label: "Utilities" },
    ].map((category) => ({
      ...category,
      householdId: HOUSEHOLD.id,
      createdAtIso: "2026-01-01T00:00:00Z",
      updatedAtIso: "2026-01-01T00:00:00Z",
    })),
    accounts: [ACCOUNT],
    transactions: [
      {
        id: "tx-restored",
        householdId: HOUSEHOLD.id,
        accountId: ACCOUNT.id,
        bookedAtIso: "2026-05-20T00:00:00Z",
        amountMinor: -12500,
        merchantRaw: "Restored merchant",
        categoryId: "restored",
      },
    ],
    importJobs: [],
    monthlyCategoryTargets: [
      { yearMonth: "2026-05", categoryId: "restored", targetMinor: 15000 },
    ],
    merchantCategoryRules: [],
    accountStatementCoveragePeriods: [],
    accountBalanceCheckpoints: [],
    exchangeRates: [],
    properties: [],
    propertyValuations: [],
    holdings: [],
    holdingValuations: [],
    loanRecords: [],
    sourceOnlyLoanRecords: [],
    loanBalanceSnapshots: [],
    loanChangeEvents: [],
    mortgageEvidenceVersions: [],
    mortgageEvidenceLifecycleEvents: [],
    mortgageManualTermCorrections: [],
    mortgageBankLayoutMappings: [],
    mortgagePaymentDecisions: [],
    mortgagePaymentGroupReviews: [],
    mortgagePaymentScopes: [],
    mortgageHistoricalPaymentDecisions: [],
    recurringCommitments: [],
    recurringCommitmentPaymentLinks: [],
    recurringCommitmentDecisions: [],
    reportingPeriodRule: { type: "calendar-month" },
  };
}

function createDeferred<Result>() {
  let resolve!: (result: Result) => void;
  const promise = new Promise<Result>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function runDeferredPdfImport(
  pdfText: string,
  database: ReturnType<typeof createLocalLedgerDatabase>,
  importJobId: string
) {
  const candidate: Transaction = {
    id: "candidate-pdf",
    householdId: HOUSEHOLD.id,
    accountId: ACCOUNT.id,
    bookedAtIso: "2026-06-01T00:00:00Z",
    amountMinor: -2500,
    merchantRaw: "Queued PDF merchant",
  };
  return runPdfImportWorkflow({
    pdfText,
    filePath: "queued-import.pdf",
    householdId: HOUSEHOLD.id,
    accountId: ACCOUNT.id,
    importJobId,
    startedAtIso: "2026-06-01T00:00:00Z",
    finishedAtIso: "2026-06-01T00:00:01Z",
  }, {
    parserRegistry: {
      parse: () => ({
        ok: true,
        adapterId: "deferred-test-adapter",
        sourceIdentity: "deferred-test-source",
        candidates: [candidate],
        sourceRows: [{
          lineNumber: 1,
          amountMinor: candidate.amountMinor,
          currencyCode: "NOK",
          candidateId: candidate.id,
        }],
      }),
    },
    appendImportJobAndTransactions: database.appendImportJobAndTransactions,
    getTransactionsForImportJob: database.getTransactionsForImportJob,
  });
}

describe("ledger recovery runtime contracts", () => {
  it("retains only the five newest pre-restore snapshots without pruning manual backups", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "budget-pre-restore-retention-"));
    const outputDirectory = join(tempDir, "backups");
    const database = createLocalLedgerDatabase({
      dbPath: join(tempDir, "ledger.sqlite"),
      seedData: createSnapshotData(),
    });

    try {
      const automaticSnapshots = Array.from({ length: 5 }, (_, index) => {
        const entry = createPreRestoreBackupSnapshot({
          outputDirectory,
          ledgerSnapshotData: createSnapshotData(),
          catalog: database,
        });
        const datedEntry = {
          ...entry,
          savedAtIso: `2026-01-0${index + 1}T00:00:00.000Z`,
        };
        database.saveBackupSnapshot(datedEntry);
        return datedEntry;
      });
      const oldestSnapshot = automaticSnapshots[0]!;
      const manualSnapshotPath = join(outputDirectory, "manual-backup.json");
      copyFileSync(automaticSnapshots[4]!.snapshotPath, manualSnapshotPath);
      database.saveBackupSnapshot({
        ...automaticSnapshots[4]!,
        snapshotPath: manualSnapshotPath,
        kind: "backup",
      });

      createPreRestoreBackupSnapshot({
        outputDirectory,
        ledgerSnapshotData: createSnapshotData(),
        catalog: database,
      });

      const catalog = database.listBackupSnapshots();
      const retainedAutomaticSnapshots = catalog.filter((snapshot) => snapshot.kind === "pre-restore");
      expect(retainedAutomaticSnapshots).toHaveLength(5);
      expect(retainedAutomaticSnapshots.some((snapshot) => snapshot.snapshotPath === oldestSnapshot.snapshotPath)).toBe(false);
      expect(existsSync(oldestSnapshot.snapshotPath)).toBe(false);
      expect(catalog.filter((snapshot) => snapshot.kind === "backup")).toHaveLength(1);
      expect(existsSync(manualSnapshotPath)).toBe(true);
    } finally {
      database.close();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("preserves snapshot catalog entries across ledger replacement and database reopen", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "budget-snapshot-catalog-"));
    const dbPath = join(tempDir, "ledger.sqlite");
    const entry: BackupSnapshotCatalogEntry = {
      snapshotPath: join(tempDir, "snapshots", "household-backup.json"),
      kind: "backup",
      version: "2",
      householdName: "Recovery Household",
      createdAtIso: "2026-09-30T12:15:00.000Z",
      savedAtIso: "2026-10-01T08:00:00.000Z",
      accountCount: 1,
      transactionCount: 1,
      contentHashSha256: "a".repeat(64),
    };
    const database = createLocalLedgerDatabase({ dbPath, seedData: createSnapshotData() });
    let reopened: ReturnType<typeof createLocalLedgerDatabase> | undefined;
    let databaseClosed = false;

    try {
      const catalogStore = database as unknown as BackupSnapshotCatalogStore;
      catalogStore.saveBackupSnapshot?.(entry);
      database.replaceLedgerSnapshotData(createSnapshotData());
      database.close();
      databaseClosed = true;

      reopened = createLocalLedgerDatabase({ dbPath, seedData: createSnapshotData() });
      const reopenedCatalogStore = reopened as unknown as BackupSnapshotCatalogStore;
      expect(reopenedCatalogStore.listBackupSnapshots?.()).toEqual([entry]);
    } finally {
      reopened?.close();
      if (!databaseClosed) database.close();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("persists saved ledger views across database reopen and supports deletion", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "budget-saved-ledger-view-"));
    const dbPath = join(tempDir, "ledger.sqlite");
    const savedView = {
      id: "needs-category",
      name: "Needs a category",
      filters: { uncategorizedOnly: true },
    };
    const database = createLocalLedgerDatabase({ dbPath, seedData: createSnapshotData() });
    let reopened: ReturnType<typeof createLocalLedgerDatabase> | undefined;
    let databaseClosed = false;

    try {
      database.saveLedgerView(savedView);
      database.close();
      databaseClosed = true;

      reopened = createLocalLedgerDatabase({ dbPath, seedData: createSnapshotData() });
      expect(reopened.listSavedLedgerViews()).toEqual([savedView]);
      expect(reopened.deleteSavedLedgerView(savedView.id)).toBe(true);
      expect(reopened.listSavedLedgerViews()).toEqual([]);
    } finally {
      reopened?.close();
      if (!databaseClosed) database.close();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("replaces the SQLite ledger and preserves restored state after reopening", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "budget-ledger-replace-"));
    const dbPath = join(tempDir, "ledger.sqlite");
    const initialState = { ...createSnapshotData(), household: { ...HOUSEHOLD, name: "Initial Household" } };
    const restoredState = createSnapshotData();
    const database = createLocalLedgerDatabase({ dbPath, seedData: initialState });
    let reopened: ReturnType<typeof createLocalLedgerDatabase> | undefined;
    let databaseClosed = false;

    try {
      database.replaceLedgerSnapshotData(restoredState);
      expect(database.loadLedgerSnapshotData()).toEqual(restoredState);
      database.close();
      databaseClosed = true;

      reopened = createLocalLedgerDatabase({ dbPath, seedData: restoredState });
      expect(reopened.loadLedgerSnapshotData()).toEqual(restoredState);
    } finally {
      reopened?.close();
      if (!databaseClosed) database.close();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("round-trips more than 10,000 synthetic transactions through SQLite snapshot restore", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "budget-large-ledger-"));
    const dbPath = join(tempDir, "ledger.sqlite");
    const snapshotPath = join(tempDir, "snapshot.json");
    const transactions: Transaction[] = Array.from({ length: 10_001 }, (_, index) => ({
      id: `tx-${String(index).padStart(5, "0")}`,
      householdId: HOUSEHOLD.id,
      accountId: ACCOUNT.id,
      bookedAtIso: "2026-05-15T00:00:00Z",
      amountMinor: index % 2 === 0 ? 125 : -125,
      merchantRaw: `Synthetic merchant ${index % 100}`,
      categoryId: index % 2 === 0 ? "income" : "groceries",
    }));
    const database = createLocalLedgerDatabase({ dbPath, seedData: createSnapshotData() });

    try {
      database.createCategoryRecord({
        id: "income", householdId: HOUSEHOLD.id, label: "Income",
        createdAtIso: "2026-05-01T00:00:00Z", updatedAtIso: "2026-05-01T00:00:00Z",
      });
      database.replaceLedgerSnapshotData({
        ...createSnapshotData(),
        categories: database.listCategories(HOUSEHOLD.id),
        transactions,
      });
      const ledgerState = database.loadLedgerSnapshotData();
      expect(ledgerState.transactions).toHaveLength(10_001);

      const snapshot = buildBackupSnapshot({
        ...ledgerState,
        createdAtIso: "2026-06-01T00:00:00Z",
      });
      writeFileSync(snapshotPath, JSON.stringify(snapshot), "utf8");

      const restored = restoreBackupSnapshot({ snapshotPath });
      database.replaceLedgerSnapshotData(restored);

      expect(restored.transactionCount).toBe(10_001);
      expect(database.loadLedgerSnapshotData().transactions).toEqual(transactions);
    } finally {
      database.close();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("finishes an earlier PDF extraction and import before a later restore", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "budget-import-then-restore-"));
    const database = createLocalLedgerDatabase({ dbPath: join(tempDir, "ledger.sqlite"), seedData: createSnapshotData() });
    const coordinator = new LedgerOperationCoordinator();
    const extraction = createDeferred<string>();
    const events: string[] = [];

    try {
      const importOperation = coordinator.runExclusive(async () => {
        events.push("import-start");
        const response = runDeferredPdfImport(await extraction.promise, database, "queued-pdf-job");
        events.push("import-end");
        return response;
      });
      const restoreOperation = coordinator.runExclusive(() => {
        events.push("restore-start");
        database.replaceLedgerSnapshotData(createSnapshotData());
        events.push("restore-end");
      });

      await Promise.resolve();
      expect(events).toEqual(["import-start"]);
      extraction.resolve("deferred synthetic PDF text");
      const [importResponse] = await Promise.all([importOperation, restoreOperation]);

      expect(importResponse).toMatchObject({ ok: true, transactionCount: 1 });
      expect(events).toEqual(["import-start", "import-end", "restore-start", "restore-end"]);
      expect(database.loadLedgerSnapshotData()).toEqual(createSnapshotData());
    } finally {
      database.close();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("completes an earlier restore before a later PDF import", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "budget-restore-then-import-"));
    const database = createLocalLedgerDatabase({ dbPath: join(tempDir, "ledger.sqlite"), seedData: createSnapshotData() });
    const coordinator = new LedgerOperationCoordinator();
    const extraction = createDeferred<string>();
    const events: string[] = [];

    try {
      const restoreOperation = coordinator.runExclusive(() => {
        events.push("restore-start");
        database.replaceLedgerSnapshotData(createSnapshotData());
        events.push("restore-end");
      });
      const importOperation = coordinator.runExclusive(async () => {
        events.push("import-start");
        const response = runDeferredPdfImport(await extraction.promise, database, "queued-pdf-after-restore");
        events.push("import-end");
        return response;
      });

      await restoreOperation;
      expect(events).toEqual(["restore-start", "restore-end"]);
      extraction.resolve("deferred synthetic PDF text");
      const importResponse = await importOperation;

      expect(importResponse).toMatchObject({ ok: true, transactionCount: 1 });
      expect(events).toEqual(["restore-start", "restore-end", "import-start", "import-end"]);
      expect(database.loadLedgerSnapshotData().transactions.map((transaction) => transaction.id))
        .toEqual(expect.arrayContaining(["tx-restored", expect.any(String)]));
      expect(database.loadLedgerSnapshotData().importJobs).toHaveLength(1);
    } finally {
      database.close();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("rejects inconsistent snapshot metadata before persistence is attempted", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "budget-invalid-restore-"));
    const snapshotPath = join(tempDir, "invalid-snapshot.json");

    try {
      const snapshot = buildBackupSnapshot({
        ...createSnapshotData(),
        createdAtIso: "2026-09-22T10:00:00Z",
      });
      snapshot.metadata.transactionCount = 999;
      writeFileSync(snapshotPath, JSON.stringify(snapshot), "utf8");

      expect(() => restoreBackupSnapshot({ snapshotPath })).toThrow(
        "Snapshot transaction count does not match"
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("rejects a transaction that references an account outside the snapshot", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "budget-invalid-reference-"));
    const snapshotPath = join(tempDir, "invalid-reference.json");

    try {
      const snapshot = buildBackupSnapshot({
        ...createSnapshotData(),
        transactions: [
          {
            ...createSnapshotData().transactions[0]!,
            accountId: "missing-account",
          },
        ],
        createdAtIso: "2026-09-22T10:00:00Z",
      });
      writeFileSync(snapshotPath, JSON.stringify(snapshot), "utf8");

      expect(() => restoreBackupSnapshot({ snapshotPath })).toThrow(
        "Invalid snapshot transactions"
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("rejects malformed transaction fields before replacement", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "budget-invalid-record-"));
    const snapshotPath = join(tempDir, "invalid-record.json");

    try {
      const snapshot = buildBackupSnapshot({
        ...createSnapshotData(),
        transactions: [
          {
            ...createSnapshotData().transactions[0]!,
            amountMinor: Number.NaN,
          },
        ],
        createdAtIso: "2026-09-22T10:00:00Z",
      });
      writeFileSync(snapshotPath, JSON.stringify(snapshot), "utf8");

      expect(() => restoreBackupSnapshot({ snapshotPath })).toThrow(
        "Invalid snapshot transactions"
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("keeps the existing database unchanged when replacement insertion fails", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "budget-rollback-restore-"));
    const dbPath = join(tempDir, "ledger.sqlite");
    const initialState = createSnapshotData();
    const invalidState: LedgerSnapshotData = {
      ...createSnapshotData(),
      accounts: [ACCOUNT, ACCOUNT],
    };
    const database = createLocalLedgerDatabase({ dbPath, seedData: initialState });

    try {
      expect(() => database.replaceLedgerSnapshotData(invalidState)).toThrow();
      expect(database.loadLedgerSnapshotData()).toEqual(initialState);
    } finally {
      database.close();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("hydrates monthly targets from the reopened local ledger", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "budget-target-reopen-"));
    const dbPath = join(tempDir, "ledger.sqlite");
    const seedData = { ...createSnapshotData(), transactions: [], monthlyCategoryTargets: [] };

    try {
      const firstDatabase = createLocalLedgerDatabase({ dbPath, seedData });
      firstDatabase.upsertMonthlyCategoryTarget({
        yearMonth: "2026-05",
        categoryId: "groceries",
        targetMinor: 9500,
      });
      firstDatabase.close();

      const reopenedDatabase = createLocalLedgerDatabase({ dbPath, seedData });
      expect(reopenedDatabase.loadLedgerSnapshotData().monthlyCategoryTargets).toEqual([
        { yearMonth: "2026-05", categoryId: "groceries", targetMinor: 9500 },
      ]);
      reopenedDatabase.close();
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("does not reseed demo targets when an existing ledger has no targets", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "budget-target-no-reseed-"));
    const dbPath = join(tempDir, "ledger.sqlite");
    const demoSeedData: LedgerSnapshotData = {
      ...createSnapshotData(),
      monthlyCategoryTargets: [
        { yearMonth: "2026-05", categoryId: "demo-seed", targetMinor: 7_000 },
      ],
    };
    const existingLedgerWithoutTargets: LedgerSnapshotData = {
      ...createSnapshotData(),
      monthlyCategoryTargets: [],
    };

    try {
      const firstDatabase = createLocalLedgerDatabase({ dbPath, seedData: demoSeedData });
      expect(firstDatabase.loadLedgerSnapshotData().monthlyCategoryTargets).toEqual([
        { yearMonth: "2026-05", categoryId: "demo-seed", targetMinor: 7_000 },
      ]);
      firstDatabase.replaceLedgerSnapshotData(existingLedgerWithoutTargets);
      firstDatabase.close();

      const reopenedDatabase = createLocalLedgerDatabase({ dbPath, seedData: demoSeedData });
      expect(reopenedDatabase.loadLedgerSnapshotData().monthlyCategoryTargets).toEqual([]);
      reopenedDatabase.close();
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("preserves a non-NOK account currency through replacement and reopen", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "budget-currency-reopen-"));
    const dbPath = join(tempDir, "ledger.sqlite");
    const currencyState: LedgerSnapshotData = {
      ...createSnapshotData(),
      accounts: [{ ...ACCOUNT, id: "acc-usd", currencyCode: "USD" }],
      transactions: [],
    };

    try {
      const database = createLocalLedgerDatabase({ dbPath, seedData: createSnapshotData() });
      database.replaceLedgerSnapshotData(currencyState);
      expect(database.loadLedgerSnapshotData().accounts[0]?.currencyCode).toBe("USD");
      expect(database.getAccountsForHousehold(HOUSEHOLD.id)[0]?.currencyCode).toBe("USD");
      database.close();

      const reopened = createLocalLedgerDatabase({ dbPath, seedData: currencyState });
      expect(reopened.loadLedgerSnapshotData().accounts[0]?.currencyCode).toBe("USD");
      reopened.close();
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("replaces learned merchant rules atomically and preserves them after reopening", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "budget-rules-reopen-"));
    const dbPath = join(tempDir, "ledger.sqlite");
    const restoredState: LedgerSnapshotData = {
      ...createSnapshotData(),
      merchantCategoryRules: [
        { merchantAlias: "MERCHANT B", categoryId: "transport" },
        { merchantAlias: "MERCHANT A", categoryId: "groceries" },
      ],
    };

    try {
      const database = createLocalLedgerDatabase({ dbPath, seedData: createSnapshotData() });
      database.replaceLedgerSnapshotData(restoredState);
      expect(database.loadLedgerSnapshotData().merchantCategoryRules).toEqual([
        { merchantAlias: "MERCHANT A", categoryId: "groceries" },
        { merchantAlias: "MERCHANT B", categoryId: "transport" },
      ]);
      database.close();

      const reopened = createLocalLedgerDatabase({ dbPath, seedData: createSnapshotData() });
      expect(reopened.loadLedgerSnapshotData().merchantCategoryRules).toEqual([
        { merchantAlias: "MERCHANT A", categoryId: "groceries" },
        { merchantAlias: "MERCHANT B", categoryId: "transport" },
      ]);
      reopened.close();
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("preserves existing learned rules when rejecting a version-1 snapshot", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "budget-rules-v1-restore-"));
    const dbPath = join(tempDir, "ledger.sqlite");
    const snapshotPath = join(tempDir, "legacy-snapshot.json");
    const initialState: LedgerSnapshotData = {
      ...createSnapshotData(),
      merchantCategoryRules: [{ merchantAlias: "OLD MERCHANT", categoryId: "groceries" }],
    };

    try {
      const database = createLocalLedgerDatabase({ dbPath, seedData: initialState });
      const legacySnapshot = buildBackupSnapshot({
        ...createSnapshotData(),
        createdAtIso: "2026-09-22T10:00:00Z",
      });
      legacySnapshot.metadata.version = "1";
      delete (legacySnapshot as unknown as { merchantCategoryRules?: unknown }).merchantCategoryRules;
      writeFileSync(snapshotPath, JSON.stringify(legacySnapshot), "utf8");

      expect(() => restoreBackupSnapshot({ snapshotPath })).toThrow(/Unsupported snapshot version/);
      expect(database.loadLedgerSnapshotData().merchantCategoryRules).toEqual(initialState.merchantCategoryRules);
      database.close();
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("preserves bank source references across SQLite and backup snapshot round trips", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "budget-source-reference-"));
    const database = createLocalLedgerDatabase({
      dbPath: join(tempDir, "ledger.sqlite"),
      seedData: {
        ...createSnapshotData(),
        transactions: [{
          ...createSnapshotData().transactions[0]!,
          sourceReference: "KID-REFERENCE-42",
        }],
      },
    });

    try {
      const loaded = database.loadLedgerSnapshotData();
      expect(loaded.transactions[0]?.sourceReference).toBe("KID-REFERENCE-42");
      const snapshot = buildBackupSnapshot(loaded);
      expect(snapshot.transactions[0]?.sourceReference).toBe("KID-REFERENCE-42");
      const snapshotPath = join(tempDir, "snapshot.json");
      writeFileSync(snapshotPath, JSON.stringify(snapshot), "utf8");
      database.replaceLedgerSnapshotData(restoreBackupSnapshot({ snapshotPath }));
      expect(database.loadLedgerSnapshotData().transactions[0]?.sourceReference).toBe("KID-REFERENCE-42");
    } finally {
      database.close();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("rolls back the import job when atomic transaction insertion fails", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "budget-import-atomic-"));
    const dbPath = join(tempDir, "ledger.sqlite");

    try {
      const database = createLocalLedgerDatabase({ dbPath, seedData: createSnapshotData() });
      const importJob = {
        id: "job-atomic",
        householdId: HOUSEHOLD.id,
        sourceType: "csv" as const,
        sourceName: "broken.csv",
        startedAtIso: "2026-05-31T00:00:00Z",
      };
      const invalidTransaction = {
        id: "tx-invalid",
        householdId: HOUSEHOLD.id,
        accountId: ACCOUNT.id,
        bookedAtIso: "2026-05-31T00:00:00Z",
        amountMinor: -100,
        merchantRaw: undefined,
      } as unknown as Transaction;

      expect(() => database.appendImportJobAndTransactions(importJob, [invalidTransaction])).toThrow();
      expect(database.loadLedgerSnapshotData().importJobs).toEqual([]);
      expect(database.loadLedgerSnapshotData().transactions).toEqual(createSnapshotData().transactions);
      database.close();
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("keeps a transaction category unchanged when its learned rule cannot be saved", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "budget-category-atomic-"));
    const database = createLocalLedgerDatabase({
      dbPath: join(tempDir, "ledger.sqlite"),
      seedData: createSnapshotData(),
    });

    try {
      expect(() => database.updateTransactionCategoryAndRule("tx-restored", {
        merchantAlias: null as unknown as string,
        categoryId: "groceries",
      })).toThrow();
      expect(database.loadLedgerSnapshotData().transactions[0]?.categoryId).toBe("restored");
      expect(database.listMerchantCategoryRules()).toEqual([]);
    } finally {
      database.close();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});