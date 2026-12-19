import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { createLocalLedgerDatabase } from "../../src/app/backup/localLedgerSqlite.js";
import type { LocalLedgerDatabase } from "../../src/app/backup/localLedgerSqlite.js";
import {
  buildCsvImportRequest,
  filterPreviouslyImportedCsvTransactions,
  normalizeCsvImportErrors,
  previewCsvRowsWithProgress,
  runCsvImportWorkflow,
} from "../../src/app/import/importCsv.js";
import { parseCsvText } from "../../src/domain/import/parseCsvText.js";
import { mapCsvRows } from "../../src/domain/import/csvRowMapper.js";
import { buildDashboardViewContract } from "../../src/app/dashboardApi.js";
import type { Household, Account, ImportJob, Transaction } from "../../src/domain/types.js";
import type { CsvImportProfile } from "../../src/domain/import/csvImportProfile.js";
import { withIsolatedLedger } from "../helpers/isolatedLedger.js";

const testLedgers = new Set<LocalLedgerDatabase>();
afterEach(() => {
  for (const ledger of testLedgers) ledger.close();
});

const FIXTURE_PATH = "tests/fixtures/synthetic/rogaland-2026-05-synthetic.csv";

const SAMPLE_HOUSEHOLD: Household = {
  id: "hh-integration",
  name: "Integration Household",
  createdAtIso: "2026-01-01T00:00:00Z",
};

const SAMPLE_ACCOUNT: Account = {
  id: "acc-integration",
  householdId: "hh-integration",
  name: "Brukskonto",
  currencyCode: "NOK",
};

function makeTestLedger(suffix: string, cleanupOnClose = true) {
  const dir = join(tmpdir(), `budget-integration-${suffix}`);
  mkdirSync(dir, { recursive: true });
  const dbPath = join(dir, "test.sqlite");

  const ledger = createLocalLedgerDatabase({
    dbPath,
    seedData: {
      household: SAMPLE_HOUSEHOLD,
      accounts: [SAMPLE_ACCOUNT],
      transactions: [],
      importJobs: [],
      monthlyCategoryTargets: [],
    },
  });

  const testLedger = {
    ...ledger,
    dbPath,
    close() {
      if (!testLedgers.delete(testLedger)) return;
      try {
        ledger.close();
      } finally {
        if (cleanupOnClose) rmSync(dir, { recursive: true, force: true });
      }
    },
  };
  testLedgers.add(testLedger);
  return testLedger;
}

function openTestLedger(dbPath: string) {
  return createLocalLedgerDatabase({
    dbPath,
    seedData: {
      household: SAMPLE_HOUSEHOLD,
      accounts: [SAMPLE_ACCOUNT],
      transactions: [],
      importJobs: [],
      monthlyCategoryTargets: [],
    },
  });
}

function importCsvIntoLedger(
  csvText: string,
  ledger: ReturnType<typeof makeTestLedger>,
  options: { householdId: string; accountId: string }
) {
  return runCsvImportWorkflow({
    rows: parseCsvText(csvText),
    filePath: "synthetic-test.csv",
    householdId: options.householdId,
    accountId: options.accountId,
    importJobId: `import-csv-test-${randomUUID()}`,
    sourceIdentity: createHash("sha256").update(csvText).digest("hex"),
    sourceScope: "synthetic-test.csv",
    startedAtIso: "2026-06-01T12:00:00Z",
    finishedAtIso: "2026-06-01T12:00:01Z",
  }, {
    categoryRules: new Map(),
    loadLedgerSnapshotData: ledger.loadLedgerSnapshotData,
    getImportedTransactionsForSource: ledger.getImportedTransactionsForSource,
    appendImportJobAndTransactions: ledger.appendImportJobAndTransactions,
    getTransactionsForImportJob: ledger.getTransactionsForImportJob,
  });
}

describe("csv-import-runtime-contract", () => {
  it("requires explicit duplicate choices and persists a deliberately imported duplicate with new identity", async () => {
    await withIsolatedLedger({}, ({ ledger }) => {
      const input = {
        rows: parseCsvText("Utført dato;Beskrivelse;Beløp ut;Valuta\n28.05.2026;SYNTHETIC SHOP;-12.50;NOK\n"),
        filePath: "duplicate.csv", householdId: "hh-isolated", accountId: "acc-isolated",
        sourceIdentity: "duplicate-source", sourceScope: "duplicate.csv",
        startedAtIso: "2026-06-01T12:00:00Z", finishedAtIso: "2026-06-01T12:00:01Z",
      };
      const dependencies = { categoryRules: new Map<string, string>(), ...ledger };
      expect(runCsvImportWorkflow({ ...input, importJobId: "first" }, dependencies)).toMatchObject({ ok: true, transactionCount: 1 });
      const before = ledger.loadLedgerSnapshotData();
      expect(runCsvImportWorkflow({ ...input, importJobId: "missing" }, dependencies)).toMatchObject({
        ok: false, errors: [{ rowIndex: 0, codes: ["DUPLICATE_DECISION_REQUIRED"] }],
      });
      expect(ledger.loadLedgerSnapshotData()).toEqual(before);
      expect(runCsvImportWorkflow({ ...input, importJobId: "skipped", duplicateDecisions: [{ rowIndex: 0, action: "skip" }] }, dependencies))
        .toMatchObject({ ok: true, transactionCount: 0, duplicateCount: 1 });
      const imported = runCsvImportWorkflow({ ...input, importJobId: "imported", duplicateDecisions: [{ rowIndex: 0, action: "import" }] }, dependencies);
      expect(imported).toMatchObject({ ok: true, transactionCount: 1, duplicateCount: 0, reconciliation: { fullyReconciled: true } });
      const rows = ledger.loadLedgerSnapshotData().transactions;
      expect(rows.map(({ amountMinor }) => amountMinor)).toEqual([-1250, -1250]);
      expect(new Set(rows.map(({ id }) => id)).size).toBe(2);
      expect(ledger.listImportJobHistory("hh-isolated")).toHaveLength(3);
    });
  });
  it("returns identical ordered source metadata for repeated previews before duplicate classification", async () => {
    const rows = parseCsvText([
      "Utført dato;Bokført dato;Beskrivelse;Beløp inn;Beløp ut;Valuta;Melding/KID/Fakt.nr",
      "23.05.2026;;KIWI;;-12.50;NOK;KID-100",
      "23.05.2026;;KIWI;;-12.50;NOK;KID-200",
    ].join("\n"));
    const options = {
      householdId: SAMPLE_HOUSEHOLD.id,
      accountId: SAMPLE_ACCOUNT.id,
      sourceScope: "same-source.csv",
    };
    const callbacks = {
      isCancelled: () => false,
      onProgress: () => undefined,
    };

    const firstPreview = await previewCsvRowsWithProgress(rows, options, callbacks);
    const repeatedPreview = await previewCsvRowsWithProgress(rows, options, callbacks);

    expect(firstPreview).not.toBeNull();
    expect(repeatedPreview).not.toBeNull();
    if (firstPreview === null || repeatedPreview === null) return;

    expect(firstPreview).toEqual(repeatedPreview);
    expect(firstPreview.rows.map((row) => row.rowIndex)).toEqual([0, 1]);
    expect(firstPreview.transactions.map(({ sourceType, sourceReference, accountId }) => ({
      sourceType,
      sourceReference,
      accountId,
    }))).toEqual([
      { sourceType: "csv", sourceReference: "KID-100", accountId: SAMPLE_ACCOUNT.id },
      { sourceType: "csv", sourceReference: "KID-200", accountId: SAMPLE_ACCOUNT.id },
    ]);
  });

  it("preserves legacy imported rows when undo baselines are unavailable", () => {
    const ledger = makeTestLedger(randomUUID(), false);
    const dbPath = ledger.dbPath;
    const importJob: ImportJob = {
      id: "legacy-history-job",
      householdId: SAMPLE_HOUSEHOLD.id,
      sourceType: "csv",
      sourceName: "legacy.csv",
      candidateCount: 1,
      startedAtIso: "2026-09-01T10:00:00.000Z",
    };
    const importedTransaction: Transaction = {
      id: "legacy-history-row",
      householdId: SAMPLE_HOUSEHOLD.id,
      accountId: SAMPLE_ACCOUNT.id,
      bookedAtIso: "2026-09-01T00:00:00Z",
      amountMinor: -500,
      merchantRaw: "Legacy Store",
      sourceType: "csv",
      importJobId: importJob.id,
    };
    let originalConnectionOpen = true;

    try {
      ledger.appendImportJobAndTransactions(importJob, [importedTransaction]);
      const database = new DatabaseSync(dbPath);
      database.prepare("DELETE FROM import_job_transaction_baselines").run();
      database.prepare("DELETE FROM import_job_operations").run();
      database.close();
      ledger.close();
      originalConnectionOpen = false;

      const reopenedLedger = openTestLedger(dbPath);
      try {
        const store = reopenedLedger;
        let result: unknown;
        try {
          result = store.undoImportJob(importJob.id);
        } catch (error: unknown) {
          result = error;
        }
        expect(store.listImportJobHistory(SAMPLE_HOUSEHOLD.id)[0]).toMatchObject({ undoAvailable: false });
        expect(result).toMatchObject({ removedCount: 0, retainedCount: 1, alreadyUndone: false });
        expect(reopenedLedger.loadLedgerSnapshotData().transactions).toEqual([importedTransaction]);
      } finally {
        reopenedLedger.close();
      }
    } finally {
      if (originalConnectionOpen) ledger.close();
      rmSync(dirname(dbPath), { recursive: true, force: true });
    }
  });

  it("undoes only unchanged transactions from a job and reports retained corrections", () => {
    const ledger = makeTestLedger(randomUUID());
    const importJob: ImportJob = {
      id: "job-history-undo",
      householdId: SAMPLE_HOUSEHOLD.id,
      sourceType: "csv",
      sourceName: "coffee-export.csv",
      candidateCount: 2,
      startedAtIso: "2026-10-03T10:00:00.000Z",
      finishedAtIso: "2026-10-03T10:01:00.000Z",
    };
    const unchangedTransaction: Transaction = {
      id: "job-history-unchanged",
      householdId: SAMPLE_HOUSEHOLD.id,
      accountId: SAMPLE_ACCOUNT.id,
      bookedAtIso: "2026-10-01T00:00:00Z",
      amountMinor: -450,
      merchantRaw: "Coffee Shop",
      sourceType: "csv",
      importJobId: importJob.id,
    };
    const correctedTransaction: Transaction = {
      ...unchangedTransaction,
      id: "job-history-corrected",
      bookedAtIso: "2026-10-02T00:00:00Z",
      merchantRaw: "Coffee Roaster",
    };
    const unrelatedTransaction: Transaction = {
      ...unchangedTransaction,
      id: "unrelated-transaction",
      importJobId: "unrelated-job",
      merchantRaw: "Bus ticket",
    };
    const historyStore = ledger;

    try {
      ledger.appendImportJobAndTransactions(importJob, [unchangedTransaction, correctedTransaction]);
      ledger.updateTransactionCategoryAndRule(correctedTransaction.id, {
        merchantAlias: "coffee roaster",
        categoryId: "groceries",
      });
      ledger.appendTransactions([unrelatedTransaction]);

      expect(historyStore.listImportJobHistory(SAMPLE_HOUSEHOLD.id)[0]).toMatchObject({
        id: importJob.id,
        accountId: SAMPLE_ACCOUNT.id,
        candidateCount: 2,
        importedCount: 2,
        duplicateCount: 0,
      });
      expect(historyStore.undoImportJob(importJob.id)).toMatchObject({
        importJobId: importJob.id,
        removedCount: 1,
        retainedCount: 1,
        alreadyUndone: false,
        retainedTransactions: [{
          id: correctedTransaction.id,
          bookedAtIso: correctedTransaction.bookedAtIso,
          amountMinor: correctedTransaction.amountMinor,
          merchantRaw: correctedTransaction.merchantRaw,
          currencyCode: undefined,
          reason: "changed-after-import",
        }],
      });
      expect(historyStore.listImportJobHistory(SAMPLE_HOUSEHOLD.id)[0]).toMatchObject({
        undoneAtIso: expect.any(String),
        undoRemovedCount: 1,
        undoRetainedCount: 1,
        retainedTransactions: [{
          id: correctedTransaction.id,
          bookedAtIso: correctedTransaction.bookedAtIso,
          amountMinor: correctedTransaction.amountMinor,
          merchantRaw: correctedTransaction.merchantRaw,
          currencyCode: undefined,
          reason: "changed-after-import",
        }],
      });
      expect(ledger.loadLedgerSnapshotData().transactions).toEqual([
        { ...correctedTransaction, categoryId: "groceries" },
        unrelatedTransaction,
      ]);
      expect(ledger.listMerchantCategoryRules()).toEqual([
        { merchantAlias: "coffee roaster", categoryId: "groceries" },
      ]);
      const historyAfterUndo = historyStore.listImportJobHistory(SAMPLE_HOUSEHOLD.id);
      const reopened = openTestLedger(ledger.dbPath);
      try {
        expect(reopened.undoImportJob(importJob.id)).toEqual({
          importJobId: "job-history-undo",
          removedCount: 1,
          retainedCount: 1,
          alreadyUndone: true,
          retainedTransactions: [{
            id: "job-history-corrected", bookedAtIso: "2026-10-02T00:00:00Z",
            amountMinor: -450, merchantRaw: "Coffee Roaster", currencyCode: undefined,
            reason: "changed-after-import",
          }],
        });
        expect(reopened.listImportJobHistory(SAMPLE_HOUSEHOLD.id)).toEqual(historyAfterUndo);
        expect(reopened.loadLedgerSnapshotData().transactions).toEqual([
          { ...correctedTransaction, categoryId: "groceries" },
          unrelatedTransaction,
        ]);
      } finally {
        reopened.close();
      }
    } finally {
      ledger.close();
    }
  });

  it("creates, edits, deletes, and retains CSV import profiles across a database restart", () => {
    const ledger = makeTestLedger(randomUUID(), false);
    const profileStore = ledger;
    const profile: CsvImportProfile = {
      id: "csv-profile-groceries",
      householdId: SAMPLE_HOUSEHOLD.id,
      name: "Groceries export",
      accountId: SAMPLE_ACCOUNT.id,
      columnMapping: { description: "Merchant", amountOut: "Debit" },
      createdAtIso: "2026-10-03T10:00:00.000Z",
      updatedAtIso: "2026-10-03T10:00:00.000Z",
    };
    let originalConnectionOpen = true;

    try {
      profileStore.saveCsvImportProfile(profile);
      expect(profileStore.listCsvImportProfiles(SAMPLE_HOUSEHOLD.id)).toEqual([profile]);

      const editedProfile: CsvImportProfile = {
        ...profile,
        name: "Updated groceries export",
        columnMapping: { description: "Payee", amountOut: "Debit" },
        updatedAtIso: "2026-10-03T11:00:00.000Z",
      };
      profileStore.saveCsvImportProfile(editedProfile);
      expect(profileStore.listCsvImportProfiles(SAMPLE_HOUSEHOLD.id)).toEqual([editedProfile]);

      const dbPath = ledger.dbPath;
      ledger.close();
      originalConnectionOpen = false;

      const reopenedLedger = openTestLedger(dbPath);
      try {
        const reopenedProfiles = reopenedLedger;
        expect(reopenedProfiles.listCsvImportProfiles(SAMPLE_HOUSEHOLD.id)).toEqual([editedProfile]);
        expect(reopenedProfiles.deleteCsvImportProfile(SAMPLE_HOUSEHOLD.id, profile.id)).toBe(true);
        expect(reopenedProfiles.listCsvImportProfiles(SAMPLE_HOUSEHOLD.id)).toEqual([]);
      } finally {
        reopenedLedger.close();
      }
    } finally {
      if (originalConnectionOpen) ledger.close();
      rmSync(dirname(ledger.dbPath), { recursive: true, force: true });
    }
  });

  it("creates durable local storage for CSV import profiles", () => {
    const ledger = makeTestLedger(randomUUID());
    const database = new DatabaseSync(ledger.dbPath);

    try {
      const profileTable = database.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'csv_import_profiles'"
      ).get();

      expect(profileTable).toBeDefined();
    } finally {
      database.close();
      ledger.close();
    }
  });

  it("removes temporary ledger files after closing the test database", () => {
    const suffix = randomUUID();
    const tempDir = join(tmpdir(), `budget-integration-${suffix}`);
    const ledger = makeTestLedger(suffix);

    expect(existsSync(tempDir)).toBe(true);
    try {
      ledger.close();
      expect(existsSync(tempDir)).toBe(false);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("does not duplicate a legacy CSV import from the same source path", () => {
    const ledger = makeTestLedger(randomUUID());
    const sourceName = "legacy-export.csv";
    const csvText = readFileSync(FIXTURE_PATH, "utf8");
    const rows = parseCsvText(csvText);
    const options = {
      householdId: SAMPLE_HOUSEHOLD.id,
      accountId: SAMPLE_ACCOUNT.id,
      sourceIdentity: "file-digest",
    };
    const oldImportJob: ImportJob = {
      id: "import-csv-old",
      householdId: SAMPLE_HOUSEHOLD.id,
      sourceType: "csv",
      sourceName,
      startedAtIso: "2026-05-31T00:00:00Z",
    };

    try {
      const legacy = mapCsvRows(rows, { ...options, importJobId: oldImportJob.id });
      expect(legacy.skipped).toEqual([]);
      const oldTransactions = legacy.transactions.map((transaction, index) => {
        const { sourceReference: _legacyReference, ...legacyTransaction } = transaction;
        return { ...legacyTransaction, id: `${oldImportJob.id}-${index + 1}` };
      });
      const oldPendingObservations = legacy.pendingObservations ?? [];
      expect(ledger.appendImportJobAndTransactions(
        oldImportJob,
        oldTransactions,
        [],
        oldPendingObservations
      )).toBe(legacy.transactions.length);

      const candidates = mapCsvRows(rows, options).transactions;
      const pending = filterPreviouslyImportedCsvTransactions(
        candidates,
        ledger.loadLedgerSnapshotData(),
        { filePath: sourceName, accountId: SAMPLE_ACCOUNT.id, sourceIdentity: "file-digest" }
      );
      expect(pending).toEqual([]);
      const snapshot = ledger.loadLedgerSnapshotData();
      expect(snapshot.transactions).toHaveLength(legacy.transactions.length);
      expect(snapshot.pendingObservations).toHaveLength(oldPendingObservations.length);
    } finally {
      ledger.close();
    }
  });

  it("does not drop a new purchase when the same CSV path gets another bank reference", () => {
    const ledger = makeTestLedger(randomUUID());
    const sourceName = "changing-export.csv";
    const options = { householdId: SAMPLE_HOUSEHOLD.id, accountId: SAMPLE_ACCOUNT.id };
    const header = "Utført dato;Bokført dato;Beskrivelse;Beløp inn;Beløp ut;Valuta;Melding/KID/Fakt.nr";
    const firstRows = parseCsvText(`${header}\n23.05.2026;;KIWI;;-12.50;NOK;KID-100`);
    const secondRows = parseCsvText(`${header}\n23.05.2026;;KIWI;;-12.50;NOK;KID-100\n23.05.2026;;KIWI;;-12.50;NOK;KID-200`);

    try {
      const first = mapCsvRows(firstRows, { ...options, sourceIdentity: "first-digest", importJobId: "first-job" });
      expect(ledger.appendImportJobAndTransactions({
        id: "first-job", householdId: options.householdId, sourceType: "csv", sourceName,
        startedAtIso: "2026-05-23T00:00:00Z", provenance: { sourceIdentity: "first-digest" },
      }, first.transactions)).toBe(1);

      const second = mapCsvRows(secondRows, { ...options, sourceIdentity: "second-digest" });
      const pending = filterPreviouslyImportedCsvTransactions(second.transactions, ledger.loadLedgerSnapshotData(), {
        filePath: sourceName, accountId: options.accountId, sourceIdentity: "second-digest",
      });
      expect(pending).toHaveLength(1);
      expect(ledger.appendTransactions(pending)).toBe(1);
      expect(ledger.loadLedgerSnapshotData().transactions).toHaveLength(2);
    } finally {
      ledger.close();
    }
  });

  it("tracks unchanged CSV content copied to another path before that copy is extended", () => {
    const ledger = makeTestLedger(randomUUID());
    const header = "Utført dato;Bokført dato;Beskrivelse;Beløp inn;Beløp ut;Valuta;Melding/KID/Fakt.nr";
    const oneRow = parseCsvText(`${header}\n23.05.2026;;KIWI;;-12.50;NOK;KID-100`);
    const twoRows = parseCsvText(`${header}\n23.05.2026;;KIWI;;-12.50;NOK;KID-100\n23.05.2026;;KIWI;;-12.50;NOK;KID-200`);
    const options = { householdId: SAMPLE_HOUSEHOLD.id, accountId: SAMPLE_ACCOUNT.id };

    try {
      const original = mapCsvRows(oneRow, {
        ...options,
        sourceIdentity: "digest-one",
        sourceScope: "A.csv",
        importJobId: "path-a-job",
      });
      expect(ledger.appendImportJobAndTransactions({
        id: "path-a-job", householdId: options.householdId, sourceType: "csv", sourceName: "A.csv",
        startedAtIso: "2026-05-23T00:00:00Z", provenance: { sourceIdentity: "digest-one" },
      }, original.transactions)).toBe(1);

      const copied = mapCsvRows(oneRow, {
        ...options,
        sourceIdentity: "digest-one",
        sourceScope: "B.csv",
        importJobId: "path-b-copy-job",
      });
      const copiedPending = filterPreviouslyImportedCsvTransactions(
        copied.transactions,
        ledger.loadLedgerSnapshotData(),
        { filePath: "B.csv", accountId: options.accountId, sourceIdentity: "digest-one" }
      );
      expect(ledger.appendImportJobAndTransactions({
        id: "path-b-copy-job", householdId: options.householdId, sourceType: "csv", sourceName: "B.csv",
        startedAtIso: "2026-05-23T00:00:01Z", provenance: { sourceIdentity: "digest-one" },
      }, copiedPending)).toBe(0);
      expect(copied.transactions[0]?.id).not.toBe(original.transactions[0]?.id);

      const expanded = mapCsvRows(twoRows, {
        ...options,
        sourceIdentity: "digest-two",
        sourceScope: "B.csv",
      });
      expect(expanded.transactions.find((transaction) => transaction.sourceReference === "KID-100")?.id)
        .toBe(copied.transactions[0]?.id);
      const pending = filterPreviouslyImportedCsvTransactions(expanded.transactions, ledger.loadLedgerSnapshotData(), {
        filePath: "B.csv", accountId: options.accountId, sourceIdentity: "digest-two",
      });
      expect(pending).toHaveLength(1);
      expect(pending[0]?.sourceReference).toBe("KID-200");
    } finally {
      ledger.close();
    }
  });

  it("matches a prior CSV source when only Windows path casing differs", () => {
    const ledger = makeTestLedger(randomUUID());
    const upperPath = join(tmpdir(), "Budget-Imports", "Bank.csv");
    const lowerPath = join(tmpdir(), "budget-imports", "bank.csv");
    const csvText = "Utført dato;Bokført dato;Beskrivelse;Beløp inn;Beløp ut;Valuta;Melding/KID/Fakt.nr\n23.05.2026;;KIWI;;-12.50;NOK;KID-CASE";
    const rows = parseCsvText(csvText);

    try {
      const transactions = mapCsvRows(rows, {
        householdId: SAMPLE_HOUSEHOLD.id,
        accountId: SAMPLE_ACCOUNT.id,
        importJobId: "case-job",
        sourceIdentity: "same-digest",
      }).transactions;
      ledger.appendImportJobAndTransactions({
        id: "case-job",
        householdId: SAMPLE_HOUSEHOLD.id,
        sourceType: "csv",
        sourceName: upperPath,
        startedAtIso: "2026-05-23T00:00:00Z",
        provenance: { sourceIdentity: "same-digest" },
      }, transactions);

      const candidates = mapCsvRows(rows, {
        householdId: SAMPLE_HOUSEHOLD.id,
        accountId: SAMPLE_ACCOUNT.id,
        sourceIdentity: "same-digest",
      }).transactions;
      const pending = filterPreviouslyImportedCsvTransactions(candidates, ledger.loadLedgerSnapshotData(), {
        filePath: lowerPath,
        accountId: SAMPLE_ACCOUNT.id,
        sourceIdentity: "same-digest",
      });
      expect(pending).toEqual([]);
    } finally {
      ledger.close();
    }
  });

  it("keeps separate purchases with the same merchant, date and amount when references differ", () => {
    const ledger = makeTestLedger(randomUUID());
    const header = "Utført dato;Bokført dato;Beskrivelse;Beløp inn;Beløp ut;Valuta;Melding/KID/Fakt.nr";
    const first = mapCsvRows(parseCsvText(`${header}\n23.05.2026;;KIWI;;-12.50;NOK;KID-100`), {
      householdId: SAMPLE_HOUSEHOLD.id,
      accountId: SAMPLE_ACCOUNT.id,
      sourceIdentity: "source-one",
    });
    const second = mapCsvRows(parseCsvText(`${header}\n23.05.2026;;KIWI;;-12.50;NOK;KID-200`), {
      householdId: SAMPLE_HOUSEHOLD.id,
      accountId: SAMPLE_ACCOUNT.id,
      sourceIdentity: "source-two",
    });

    try {
      expect(first.skipped).toEqual([]);
      expect(second.skipped).toEqual([]);
      expect(ledger.appendTransactions(first.transactions)).toBe(1);
      expect(ledger.appendTransactions(second.transactions)).toBe(1);
      expect(ledger.appendTransactions(first.transactions)).toBe(0);
      expect(ledger.loadLedgerSnapshotData().transactions).toHaveLength(2);
    } finally {
      ledger.close();
    }
  });

  it("persists identical rows in one CSV batch and skips them on unchanged re-import", () => {
    const ledger = makeTestLedger(randomUUID());
    const sourceName = "identical-purchases.csv";
    const sourceIdentity = "identical-purchases-digest";
    const header = "Utført dato;Bokført dato;Beskrivelse;Beløp inn;Beløp ut;Valuta;Melding/KID/Fakt.nr";
    const row = "23.05.2026;;KIWI;;-12.50;NOK;";
    const rows = parseCsvText(`${header}\n${row}\n${row}`);
    const options = {
      householdId: SAMPLE_HOUSEHOLD.id,
      accountId: SAMPLE_ACCOUNT.id,
      sourceIdentity,
    };

    try {
      const firstBatch = mapCsvRows(rows, { ...options, importJobId: "identical-csv-job" });
      expect(firstBatch.skipped).toEqual([]);
      expect(firstBatch.transactions).toHaveLength(2);
      expect(firstBatch.transactions[0]).toMatchObject({
        accountId: SAMPLE_ACCOUNT.id,
        bookedAtIso: firstBatch.transactions[1]?.bookedAtIso,
        amountMinor: firstBatch.transactions[1]?.amountMinor,
        merchantRaw: firstBatch.transactions[1]?.merchantRaw,
      });
      expect(firstBatch.transactions[0]?.id).not.toBe(firstBatch.transactions[1]?.id);

      expect(ledger.appendImportJobAndTransactions({
        id: "identical-csv-job",
        householdId: SAMPLE_HOUSEHOLD.id,
        sourceType: "csv",
        sourceName,
        startedAtIso: "2026-05-23T00:00:00Z",
        provenance: { sourceIdentity },
      }, firstBatch.transactions)).toBe(2);

      const retryBatch = mapCsvRows(rows, { ...options, importJobId: "identical-csv-retry" });
      const pending = filterPreviouslyImportedCsvTransactions(
        retryBatch.transactions,
        ledger.loadLedgerSnapshotData(),
        { filePath: sourceName, accountId: SAMPLE_ACCOUNT.id, sourceIdentity }
      );
      expect(ledger.appendImportJobAndTransactions({
        id: "identical-csv-retry",
        householdId: SAMPLE_HOUSEHOLD.id,
        sourceType: "csv",
        sourceName,
        startedAtIso: "2026-05-23T00:00:01Z",
        provenance: { sourceIdentity },
      }, pending)).toBe(0);
      expect(ledger.loadLedgerSnapshotData().transactions).toHaveLength(2);
    } finally {
      ledger.close();
    }
  });

  it("matches duplicate decisions to source row indexes when pending rows come first", () => {
    const ledger = makeTestLedger(randomUUID());
    const sourceName = "mixed-status-reimport.csv";
    const sourceIdentity = "mixed-status-reimport-digest";
    const rows = parseCsvText([
      "Utført dato;Bokført dato;Beskrivelse;Beløp inn;Beløp ut;Valuta;Status;Melding/KID/Fakt.nr",
      "29.05.2026;;SYNTHETIC RESERVED FIRST;;-10.00;NOK;Reservert;REF-RESERVED-001",
      "28.05.2026;;SYNTHETIC CONFIRMED SECOND;;-5.00;NOK;Bekreftet;REF-CONFIRMED-002",
      "27.05.2026;27.05.2026;SYNTHETIC BOOKED THIRD;;-20.00;NOK;Bokført;REF-BOOKED-003",
    ].join("\n"));
    const sharedInput = {
      rows,
      filePath: sourceName,
      householdId: SAMPLE_HOUSEHOLD.id,
      accountId: SAMPLE_ACCOUNT.id,
      sourceIdentity,
      sourceScope: sourceName,
    };
    const dependencies = {
      categoryRules: new Map<string, string>(),
      loadLedgerSnapshotData: ledger.loadLedgerSnapshotData,
      getImportedTransactionsForSource: ledger.getImportedTransactionsForSource,
      appendImportJobAndTransactions: ledger.appendImportJobAndTransactions,
      getTransactionsForImportJob: ledger.getTransactionsForImportJob,
    };

    try {
      const firstImport = runCsvImportWorkflow({
        ...sharedInput,
        importJobId: "mixed-status-first-import",
        startedAtIso: "2026-05-29T00:00:00Z",
        finishedAtIso: "2026-05-29T00:00:01Z",
      }, dependencies);
      expect(firstImport).toMatchObject({
        ok: true,
        transactionCount: 1,
        pendingCount: 2,
      });

      const repeatedImport = runCsvImportWorkflow({
        ...sharedInput,
        importJobId: "mixed-status-second-import",
        startedAtIso: "2026-05-29T00:01:00Z",
        finishedAtIso: "2026-05-29T00:01:01Z",
        duplicateDecisions: [{ rowIndex: 2, action: "skip" }],
      }, dependencies);

      expect(repeatedImport).toMatchObject({
        ok: true,
        transactionCount: 0,
        pendingCount: 2,
        duplicateCount: 1,
      });
      expect(ledger.loadLedgerSnapshotData().transactions).toHaveLength(1);
      expect(ledger.listPendingTransactionObservations(SAMPLE_HOUSEHOLD.id)).toHaveLength(2);
    } finally {
      ledger.close();
    }
  });

  describe("AC-2: Successful CSV import writes expected import job and transaction records", () => {
    it("writes one import_jobs record and expected transaction rows for the synthetic fixture", () => {
      const ledger = makeTestLedger(randomUUID());
      const csvText = readFileSync(FIXTURE_PATH, "utf8");

      const response = importCsvIntoLedger(csvText, ledger, {
        householdId: SAMPLE_HOUSEHOLD.id,
        accountId: SAMPLE_ACCOUNT.id,
      });

      expect(response.ok).toBe(true);
      if (!response.ok) return;

      expect(response).toMatchObject({ transactionCount: 14, pendingCount: 2, unresolvedCount: 0 });

      const snapshot = ledger.loadLedgerSnapshotData();

      expect(snapshot.importJobs).toHaveLength(1);
      expect(snapshot.importJobs[0]!.sourceType).toBe("csv");
      expect(snapshot.importJobs[0]!.id).toBe(response.importJobId);
      expect(snapshot.transactions).toHaveLength(response.transactionCount);

      for (const tx of snapshot.transactions) {
        expect(tx.importJobId).toBe(response.importJobId);
        expect(tx.householdId).toBe(SAMPLE_HOUSEHOLD.id);
        expect(tx.accountId).toBe(SAMPLE_ACCOUNT.id);
      }

      ledger.close();
    });

    it("all imported transactions have integer amountMinor and ISO bookedAtIso", () => {
      const ledger = makeTestLedger(randomUUID());
      const csvText = readFileSync(FIXTURE_PATH, "utf8");

      const response = importCsvIntoLedger(csvText, ledger, {
        householdId: SAMPLE_HOUSEHOLD.id,
        accountId: SAMPLE_ACCOUNT.id,
      });

      expect(response).toMatchObject({ ok: true, transactionCount: 14, pendingCount: 2 });
      const snapshot = ledger.loadLedgerSnapshotData();
      expect(snapshot.transactions).toHaveLength(14);
      for (const tx of snapshot.transactions) {
        expect(Number.isInteger(tx.amountMinor)).toBe(true);
        expect(tx.bookedAtIso).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
        expect(typeof tx.merchantRaw).toBe("string");
        expect(tx.merchantRaw.length).toBeGreaterThan(0);
      }

      ledger.close();
    });
  });

  describe("AC-3: Mixed CSV imports retain valid rows and review malformed rows", () => {
    it("persists valid rows and preserves malformed row diagnostics for review", () => {
      const ledger = makeTestLedger(randomUUID());
      const existingTransaction: Transaction = {
        id: "existing-production-csv-row",
        householdId: SAMPLE_HOUSEHOLD.id,
        accountId: SAMPLE_ACCOUNT.id,
        bookedAtIso: "2026-05-25T00:00:00Z",
        amountMinor: -701,
        merchantRaw: "SYNTHETIC EXISTING CSV ROW",
        sourceType: "manual",
      };
      const rows = parseCsvText([
        "Utført dato;Bokført dato;Beskrivelse;Beløp inn;Beløp ut;Valuta;Status",
        "28.05.2026;28.05.2026;SYNTHETIC CSV FIRST;;-12.50;NOK;Bokført",
        "27.05.2026;27.05.2026;SYNTHETIC CSV BROKEN;;not-a-number;NOK;Bokført",
        "26.05.2026;26.05.2026;SYNTHETIC CSV LAST;;-20.00;NOK;Bokført",
      ].join("\n"));

      try {
        ledger.appendTransactions([existingTransaction]);
        const beforeImport = structuredClone(ledger.loadLedgerSnapshotData());

        const response = runCsvImportWorkflow({
          rows,
          filePath: "production-csv-atomicity.csv",
          householdId: SAMPLE_HOUSEHOLD.id,
          accountId: SAMPLE_ACCOUNT.id,
          importJobId: "production-csv-atomicity-job",
          startedAtIso: "2026-05-29T00:00:00Z",
          finishedAtIso: "2026-05-29T00:00:00Z",
          sourceIdentity: "synthetic-csv-content-identity",
          sourceScope: "production-csv-atomicity.csv",
        }, {
          categoryRules: new Map(),
          loadLedgerSnapshotData: ledger.loadLedgerSnapshotData,
          getImportedTransactionsForSource: ledger.getImportedTransactionsForSource,
          appendImportJobAndTransactions: ledger.appendImportJobAndTransactions,
          getTransactionsForImportJob: ledger.getTransactionsForImportJob,
        });

        expect(response).toMatchObject({
          ok: true,
          transactionCount: 2,
          unresolvedCount: 1,
        });
        const snapshot = ledger.loadLedgerSnapshotData();
        expect(snapshot.transactions).toEqual(expect.arrayContaining([
          ...beforeImport.transactions,
          expect.objectContaining({
            importJobId: "production-csv-atomicity-job",
            bookedAtIso: "2026-05-28T00:00:00Z",
            merchantRaw: "SYNTHETIC CSV FIRST",
            amountMinor: -1250,
          }),
          expect.objectContaining({
            importJobId: "production-csv-atomicity-job",
            bookedAtIso: "2026-05-26T00:00:00Z",
            merchantRaw: "SYNTHETIC CSV LAST",
            amountMinor: -2000,
          }),
        ]));
        expect(snapshot.importJobs).toEqual(expect.arrayContaining([
          expect.objectContaining({
            id: "production-csv-atomicity-job",
            validationFailureCount: 1,
          }),
        ]));
        expect(ledger.listImportReviewItems(SAMPLE_HOUSEHOLD.id)).toEqual([
          expect.objectContaining({
            importJobId: "production-csv-atomicity-job",
            sourceRowIndex: 1,
            rawRow: expect.stringContaining("not-a-number"),
            status: "unresolved",
            parserErrors: [
              expect.objectContaining({
                code: "INVALID_AMOUNT_FORMAT",
                field: "Beløp ut",
              }),
            ],
          }),
        ]);
      } finally {
        ledger.close();
      }
    });

    it("mapper component rejects the batch when an invalid row is between valid CSV rows", () => {
      const ledger = makeTestLedger(randomUUID());
      const existingTransaction: Transaction = {
        id: "existing-csv-ledger-row",
        householdId: SAMPLE_HOUSEHOLD.id,
        accountId: SAMPLE_ACCOUNT.id,
        bookedAtIso: "2026-05-25T00:00:00Z",
        amountMinor: -701,
        merchantRaw: "SYNTHETIC EXISTING CSV ROW",
        sourceType: "manual",
      };
      const csvText = [
        "Utført dato;Bokført dato;Beskrivelse;Beløp inn;Beløp ut;Valuta;Status",
        "28.05.2026;28.05.2026;SYNTHETIC CSV FIRST;;-12.50;NOK;Bokført",
        "27.05.2026;27.05.2026;SYNTHETIC CSV BROKEN;;not-a-number;NOK;Bokført",
        "26.05.2026;26.05.2026;SYNTHETIC CSV LAST;;-20.00;NOK;Bokført",
      ].join("\n");

      try {
        ledger.appendTransactions([existingTransaction]);
        const beforeImport = structuredClone(ledger.loadLedgerSnapshotData());

        const mapped = mapCsvRows(parseCsvText(csvText), {
          householdId: SAMPLE_HOUSEHOLD.id,
          accountId: SAMPLE_ACCOUNT.id,
        });
        expect(mapped.transactions).toEqual([]);
        const response = normalizeCsvImportErrors(mapped.skipped);

        expect(response).toEqual({
          ok: false,
          errors: [{
            rowIndex: 1,
            fields: ["Beløp ut"],
            codes: ["INVALID_AMOUNT_FORMAT"],
            messages: ['Amount-out value "not-a-number" is not a valid number.'],
          }],
        });
        expect(ledger.loadLedgerSnapshotData()).toEqual(beforeImport);
      } finally {
        ledger.close();
      }
    });

    it("mapper component rejects empty and header-only CSV input without ledger writes", () => {
      for (const csvText of ["", "Utført dato;Beskrivelse;Beløp ut;Valuta\n"]) {
        const ledger = makeTestLedger(randomUUID());

        const mapped = mapCsvRows(parseCsvText(csvText), {
          householdId: SAMPLE_HOUSEHOLD.id,
          accountId: SAMPLE_ACCOUNT.id,
        });
        expect(mapped.transactions).toEqual([]);
        const response = normalizeCsvImportErrors(mapped.skipped);

        expect(response).toEqual({
          ok: false,
          errors: [
            {
              rowIndex: -1,
              fields: ["file"],
              codes: ["EMPTY_CSV"],
              messages: ["CSV must contain at least one data row."],
            },
          ],
        });

        const snapshot = ledger.loadLedgerSnapshotData();
        expect(snapshot.transactions).toHaveLength(0);
        expect(snapshot.importJobs).toHaveLength(0);
        ledger.close();
      }
    });

    it("mapper component reports missing headers without writing ledger records", () => {
      const ledger = makeTestLedger(randomUUID());
      // CSV with headers that do not match any supported canonical or alias names.
      const invalidCsv = "OtherDate;OtherText;OtherAmount\n01.01.2026;Test;-100.00\n";

      const mapped = mapCsvRows(parseCsvText(invalidCsv), {
        householdId: SAMPLE_HOUSEHOLD.id,
        accountId: SAMPLE_ACCOUNT.id,
      });
      expect(mapped.transactions).toEqual([]);
      const response = normalizeCsvImportErrors(mapped.skipped);

      expect(response.ok).toBe(false);
      if (response.ok) return;

      expect(response.errors.length).toBeGreaterThan(0);

      const snapshot = ledger.loadLedgerSnapshotData();
      expect(snapshot.transactions).toHaveLength(0);
      expect(snapshot.importJobs).toHaveLength(0);

      ledger.close();
    });

    it("mapper component reports invalid date codes without writing ledger records", () => {
      const ledger = makeTestLedger(randomUUID());
      // Valid headers but invalid date value.
      const invalidCsv =
        "Utført dato;Bokført dato;Rentedato;Beskrivelse;Type;Undertype;Fra konto;Avsender;Til konto;Mottakernavn;Beløp inn;Beløp ut;Valuta;Status;Melding/KID/Fakt.nr\n" +
        "NOT_A_DATE;;29.05.2026;MERCHANT_001;Varekjøp;Debetkort;ACCT-001;;;USER_1;;-45.00;NOK;Reservert;TXN-001\n";

      const mapped = mapCsvRows(parseCsvText(invalidCsv), {
        householdId: SAMPLE_HOUSEHOLD.id,
        accountId: SAMPLE_ACCOUNT.id,
      });
      expect(mapped.transactions).toEqual([]);
      const response = normalizeCsvImportErrors(mapped.skipped);

      expect(response.ok).toBe(false);
      if (response.ok) return;

      const allCodes = response.errors.flatMap((e) => e.codes);
      expect(allCodes).toContain("INVALID_DATE_FORMAT");

      const snapshot = ledger.loadLedgerSnapshotData();
      expect(snapshot.transactions).toHaveLength(0);

      ledger.close();
    });

    it("buildCsvImportRequest throws for empty filePath and leaves ledger unmodified", () => {
      const ledger = makeTestLedger(randomUUID());

      expect(() =>
        buildCsvImportRequest("  ", {
          householdId: SAMPLE_HOUSEHOLD.id,
          accountId: SAMPLE_ACCOUNT.id,
        })
      ).toThrow("filePath must be a non-empty string");

      const snapshot = ledger.loadLedgerSnapshotData();
      expect(snapshot.transactions).toHaveLength(0);

      ledger.close();
    });
  });

  describe("AC-4: Post-import dashboard contract reflects imported transactions", () => {
    it("imported transactions appear in dashboard view for their month", () => {
      const ledger = makeTestLedger(randomUUID());
      const csvText = readFileSync(FIXTURE_PATH, "utf8");

      const response = importCsvIntoLedger(csvText, ledger, {
        householdId: SAMPLE_HOUSEHOLD.id,
        accountId: SAMPLE_ACCOUNT.id,
      });

      expect(response.ok).toBe(true);
      if (!response.ok) return;

      const snapshot = ledger.loadLedgerSnapshotData();
      const allTransactions: Transaction[] = snapshot.transactions;

      const contract = buildDashboardViewContract({
        transactions: allTransactions,
        selectedYearMonth: "2026-05",
        accounts: snapshot.accounts,
        rates: ledger.listExchangeRates(),
      });

      expect(contract.state).toBe("ready");
      if (contract.state !== "ready") return;

      expect(contract.snapshot.selectedYearMonth).toBe("2026-05");
      expect(contract.snapshot.categoryBreakdown.entries.length).toBeGreaterThan(0);
      // Monthly totals should reflect imported transaction amounts for 2026-05.
      expect(contract.snapshot.monthlyTotals.yearMonth).toBe("2026-05");
      expect(contract.snapshot.currencyReport?.incompleteCurrencies).toEqual(["GBP"]);
    });

    it("category breakdown entries come from imported transactions", () => {
      const ledger = makeTestLedger(randomUUID());
      const csvText = readFileSync(FIXTURE_PATH, "utf8");

      const response = importCsvIntoLedger(csvText, ledger, {
        householdId: SAMPLE_HOUSEHOLD.id,
        accountId: SAMPLE_ACCOUNT.id,
      });

      expect(response).toMatchObject({ ok: true, transactionCount: 14, pendingCount: 2 });
      const snapshot = ledger.loadLedgerSnapshotData();
      const contract = buildDashboardViewContract({
        transactions: snapshot.transactions,
        selectedYearMonth: "2026-05",
        accounts: snapshot.accounts,
        rates: ledger.listExchangeRates(),
      });

      expect(contract.state).toBe("ready");
      if (contract.state !== "ready") {
        return;
      }

      const totalMinorFromEntries = contract.snapshot.categoryBreakdown.entries.reduce(
        (sum, entry) => sum + entry.totalMinor,
        0
      );
      expect(Math.abs(totalMinorFromEntries)).toBeGreaterThan(0);

      ledger.close();
    });

    it("appending a second import accumulates transactions from both runs", () => {
      const ledger = makeTestLedger(randomUUID());
      const csvText = readFileSync(FIXTURE_PATH, "utf8");

      const response1 = importCsvIntoLedger(csvText, ledger, {
        householdId: SAMPLE_HOUSEHOLD.id,
        accountId: SAMPLE_ACCOUNT.id,
      });
      expect(response1.ok).toBe(true);

      // Write a second minimal valid CSV to simulate a second import run.
      const secondCsv =
        "Utført dato;Bokført dato;Rentedato;Beskrivelse;Type;Undertype;Fra konto;Avsender;Til konto;Mottakernavn;Beløp inn;Beløp ut;Valuta;Status;Melding/KID/Fakt.nr\n" +
        "01.06.2026;01.06.2026;01.06.2026;EXTRA_MERCHANT;Varekjøp;Debetkort;ACCT-001;;;USER_1;;-999.00;NOK;Bokført;REF-EXTRA\n";

      const response2 = importCsvIntoLedger(secondCsv, ledger, {
        householdId: SAMPLE_HOUSEHOLD.id,
        accountId: SAMPLE_ACCOUNT.id,
      });
      expect(response2.ok).toBe(true);
      if (!response1.ok || !response2.ok) return;

      const snapshot = ledger.loadLedgerSnapshotData();
      expect(snapshot.importJobs).toHaveLength(2);
      expect(snapshot.transactions).toHaveLength(
        response1.transactionCount + response2.transactionCount
      );

      ledger.close();
    });
  });
});
