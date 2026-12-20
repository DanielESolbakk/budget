import { createTransactionRepository } from "./transactionRepository.js";
import { createImportHistoryRepository } from "./importHistoryRepository.js";
import { createImportLedgerRepository } from "./importLedgerRepository.js";
import { createImportReviewRepository } from "./importReviewRepository.js";
import { createCorrectionRepository } from "./correctionRepository.js";
import { createRegistryRepository } from "./registryRepository.js";
import { createAccountCoverageRepository } from "./accountCoverageRepository.js";
import { createExchangeRateRepository } from "./exchangeRateRepository.js";
import { createRecurringCommitmentRepository } from "./recurringCommitmentRepository.js";
import { createMortgagePaymentDecisionRepository } from "./mortgagePaymentDecisionRepository.js";
import { createMortgagePaymentGroupReviewRepository } from "./mortgagePaymentGroupReviewRepository.js";
import { createReportingPreferencesRepository } from "./reportingPreferencesRepository.js";
import { createCategoryRepository } from "./categoryRepository.js";
import { beginLedgerWrite, finishLedgerWrite, rollbackLedgerWrite, runAtomicLedgerWrite } from "./ledgerWriteTransaction.js";
import { ensureSchema } from "./ledgerSchema.js";
import { insertLedgerSnapshot, loadLedgerSnapshotData as readLedgerSnapshot } from "./ledgerSnapshot.js";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  closeSync, constants, copyFileSync, existsSync, fstatSync, linkSync, mkdirSync,
  mkdtempSync, openSync, readSync, rmSync, rmdirSync, statSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { normalizeHouseholdSetupInput } from "../onboarding/householdSetup.js";
import {
  archiveAccount as createArchivedAccount,
  normalizeAccountInput,
  normalizeAccountUpdateInput,
  type AccountHistorySummary,
  type AccountUpdateInput,
} from "../../shared/accountLifecycle.js";
import type { BackupSnapshotCatalogEntry, LedgerSnapshotData } from "../../domain/backup/snapshotContract.js";
import type { CsvImportProfile } from "../../domain/import/csvImportProfile.js";
import { type SavedLedgerView } from "../../domain/ledger/filterTransactions.js";
import {
  createMortgageIdentityFingerprinter,
  type MortgageIdentityFingerprinter,
} from "../../domain/import/mortgageIdentityFingerprint.js";
import type {
  Account,
  Household,
  MonthlyCategoryTarget,
} from "../../domain/types.js";
import type { LocalLedgerDatabase, LocalLedgerRuntimeMetadata } from "./localLedgerContracts.js";
export type { LocalLedgerDatabase, LocalLedgerRuntimeMetadata } from "./localLedgerContracts.js";

type LocalLedgerSeedData = Omit<LedgerSnapshotData, "createdAtIso">;

interface CreateLocalLedgerDatabaseOptions {
  dbPath?: string;
  seedData?: LocalLedgerSeedData;
  mortgageIdentityFingerprinter?: MortgageIdentityFingerprinter;
  assertExistingSnapshot?: (snapshot: LedgerSnapshotData) => void;
}

let testMortgageIdentityFingerprinter: MortgageIdentityFingerprinter | undefined;

function getTestMortgageIdentityFingerprinter(): MortgageIdentityFingerprinter {
  if (process.env.NODE_ENV !== "test") {
    throw new Error("A protected mortgage identity fingerprint key is required.");
  }
  testMortgageIdentityFingerprinter ??= createMortgageIdentityFingerprinter(randomBytes(32));
  return testMortgageIdentityFingerprinter;
}

function defaultLocalDatabasePath(): string {
  return process.env.BUDGET_DB_PATH ?? join(process.cwd(), "data", "local", "budget.sqlite");
}

const LEDGER_APPLICATION_ID = 0x42554447;
const LEDGER_GENERATION = 5;
const SQLITE_READONLY_ROLLBACK = 776;
const INCOMPATIBLE_LEDGER_MESSAGE =
  "Incompatible or unsupported ledger database format. The existing file was not modified. " +
  "To start fresh, choose a different database path or move the existing file yourself.";

function ledgerSchemaHash(db: DatabaseSync): string {
  const rows = db.prepare(`
    SELECT type, name, tbl_name, sql FROM sqlite_schema
    WHERE type IN ('table', 'index', 'view')
      AND name NOT LIKE 'sqlite_%' AND name != 'ledger_format'
    ORDER BY type, name
  `).all();
  return createHash("sha256").update(JSON.stringify(rows)).digest("hex");
}

function assertCompatibleLedger(db: DatabaseSync): void {
  const applicationId = db.prepare("PRAGMA application_id").get()?.application_id;
  const generation = db.prepare("PRAGMA user_version").get()?.user_version;
  const formatTable = db.prepare(
    "SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'ledger_format'"
  ).get();
  if (applicationId !== LEDGER_APPLICATION_ID ||
      (generation !== 1 && generation !== 2 && generation !== 3 && generation !== 4 &&
        generation !== LEDGER_GENERATION) ||
      formatTable === undefined) {
    throw new Error(INCOMPATIBLE_LEDGER_MESSAGE);
  }
  const format = db.prepare("SELECT schema_hash FROM ledger_format").get();
  if (format?.schema_hash !== ledgerSchemaHash(db)) {
    throw new Error(INCOMPATIBLE_LEDGER_MESSAGE);
  }
}

function migrateCurrencyConfirmation(db: DatabaseSync): void {
  if (db.prepare("PRAGMA user_version").get()?.user_version === LEDGER_GENERATION) return;
  db.exec("BEGIN IMMEDIATE");
  try {
    assertCompatibleLedger(db);
    if (db.prepare("PRAGMA user_version").get()?.user_version === LEDGER_GENERATION) {
      db.exec("COMMIT");
      return;
    }
    if (db.prepare("PRAGMA user_version").get()?.user_version === 1) {
      db.exec("ALTER TABLE transactions ADD COLUMN currency_confirmation_json TEXT");
    }
    if (Number(db.prepare("PRAGMA user_version").get()?.user_version) < 3) {
      db.exec("CREATE TABLE mortgage_payment_scopes (loan_id TEXT PRIMARY KEY, household_id TEXT NOT NULL, setting_json TEXT NOT NULL)");
    }
    db.prepare("UPDATE ledger_format SET schema_hash = ?").run(ledgerSchemaHash(db));
    db.exec(`PRAGMA user_version = ${LEDGER_GENERATION}`);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function reserveNewLedger(dbPath: string): number | undefined {
  try {
    return openSync(dbPath, "wx");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EEXIST") return undefined;
    throw error;
  }
}

function removeInitializingFile(path: string, reserved: { dev: bigint; ino: bigint }): void {
  let current: { dev: bigint; ino: bigint };
  try {
    current = statSync(path, { bigint: true });
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return;
    throw error;
  }
  if (current.dev === reserved.dev && current.ino === reserved.ino) rmSync(path);
}

function openReservedLedger(dbPath: string, reservation: number | undefined): DatabaseSync {
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(dbPath);
    if (reservation !== undefined) {
      const reservedFile = fstatSync(reservation, { bigint: true });
      const openedPath = statSync(dbPath, { bigint: true });
      if (reservedFile.dev !== openedPath.dev || reservedFile.ino !== openedPath.ino) {
        throw new Error(INCOMPATIBLE_LEDGER_MESSAGE);
      }
      db.exec("PRAGMA busy_timeout = 5000");
    }
    return db;
  } catch (error) {
    db?.close();
    throw error;
  } finally {
    if (reservation !== undefined) closeSync(reservation);
  }
}

function assertExistingSnapshot(
  db: DatabaseSync,
  fingerprinter: MortgageIdentityFingerprinter,
  assertion: ((snapshot: LedgerSnapshotData) => void) | undefined
): void {
  if (assertion === undefined || !hasHousehold(db)) return;
  assertion(readLedgerSnapshot(db, {
    ...createRegistryRepository(db, fingerprinter),
    ...createMortgagePaymentDecisionRepository(db),
    ...createMortgagePaymentGroupReviewRepository(db),
    ...createExchangeRateRepository(db),
    ...createReportingPreferencesRepository(db),
    ...createCategoryRepository(db),
  }, { omitReportingPeriodRule: true }));
}

function hashFile(path: string): string {
  const file = openSync(path, "r");
  try {
    const hash = createHash("sha256");
    const buffer = Buffer.allocUnsafe(64 * 1024);
    let bytesRead: number;
    while ((bytesRead = readSync(file, buffer, 0, buffer.length, null)) > 0) {
      hash.update(buffer.subarray(0, bytesRead));
    }
    return hash.digest("hex");
  } finally {
    closeSync(file);
  }
}

function assertNoSuperJournal(path: string): void {
  const file = openSync(path, "r");
  try {
    const size = fstatSync(file).size;
    const trailer = Buffer.alloc(8);
    if (size >= 16 && readSync(file, trailer, 0, trailer.length, size - trailer.length) === trailer.length &&
      trailer.equals(Buffer.from("d9d505f920a163d7", "hex"))) {
      throw new Error("Automatic recovery does not support a SQLite super-journal.");
    }
  } finally {
    closeSync(file);
  }
}

function assertRecoverableLedger(
  dbPath: string,
  fingerprinter: MortgageIdentityFingerprinter,
  assertion: ((snapshot: LedgerSnapshotData) => void) | undefined
): void {
  const directory = mkdtempSync(join(dirname(dbPath), ".budget-recovery-"));
  const copyPath = join(directory, "ledger.sqlite");
  const journalPath = `${dbPath}-journal`;
  const copyJournalPath = `${copyPath}-journal`;
  try {
    copyFileSync(dbPath, copyPath, constants.COPYFILE_EXCL);
    copyFileSync(journalPath, copyJournalPath, constants.COPYFILE_EXCL);
    assertNoSuperJournal(copyJournalPath);
    const databaseHash = hashFile(copyPath);
    const journalHash = hashFile(copyJournalPath);
    if (hashFile(dbPath) !== databaseHash || hashFile(journalPath) !== journalHash) {
      throw new Error("Ledger changed while checking interrupted transaction recovery.");
    }
    const recovered = new DatabaseSync(copyPath);
    try {
      assertCompatibleLedger(recovered);
      assertExistingSnapshot(recovered, fingerprinter, assertion);
    } finally {
      recovered.close();
    }
    if (hashFile(dbPath) !== databaseHash || hashFile(journalPath) !== journalHash) {
      throw new Error("Ledger changed while checking interrupted transaction recovery.");
    }
  } finally {
    rmSync(copyJournalPath, { force: true });
    rmSync(copyPath, { force: true });
    rmdirSync(directory);
  }
}

function seedIfEmpty(
  db: DatabaseSync,
  seedData: LocalLedgerSeedData,
  fingerprinter: MortgageIdentityFingerprinter
): void {
  const existingCount = db
    .prepare("SELECT COUNT(*) AS count FROM households")
    .get() as { count: number };

  if (existingCount.count > 0) {
    return;
  }

  db.exec("BEGIN");

  try {
    insertLedgerSnapshot(db, seedData, fingerprinter);

    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function hasHousehold(db: DatabaseSync): boolean {
  return db.prepare("SELECT id FROM households LIMIT 1").get() !== undefined;
}

function createInitialHouseholdAndAccount(
  db: DatabaseSync,
  input: { householdName: string; accountName: string; currencyCode: string }
): { household: Household; account: Account } {
  const { householdName, accountName, currencyCode } = normalizeHouseholdSetupInput(input);

  const household: Household = {
    id: randomUUID(),
    name: householdName,
    createdAtIso: new Date().toISOString(),
  };
  const account: Account = {
    id: randomUUID(),
    householdId: household.id,
    name: accountName,
    currencyCode,
  };

  db.exec("BEGIN IMMEDIATE");
  try {
    if (hasHousehold(db)) {
      throw new Error("A household has already been set up.");
    }
    db.prepare("INSERT INTO households (id, name, created_at_iso) VALUES (?, ?, ?)")
      .run(household.id, household.name, household.createdAtIso);
    db.prepare("INSERT INTO accounts (id, household_id, name, currency_code) VALUES (?, ?, ?, ?)")
      .run(account.id, account.householdId, account.name, account.currencyCode);
    createCategoryRepository(db).seedCategories(household);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }

  return { household, account };
}

function createAccount(
  db: DatabaseSync,
  input: { householdId: string; accountName: string; currencyCode: string }
): Account {
  const { accountName, currencyCode } = normalizeAccountInput(input);
  const account: Account = {
    id: randomUUID(),
    householdId: input.householdId,
    name: accountName,
    currencyCode,
  };

  const nested = beginLedgerWrite(db, "immediate");
  try {
    const householdExists = db
      .prepare("SELECT 1 FROM households WHERE id = ?")
      .get(account.householdId);
    if (householdExists === undefined) {
      throw new Error("Account household does not exist.");
    }
    db.prepare("INSERT INTO accounts (id, household_id, name, currency_code) VALUES (?, ?, ?, ?)")
      .run(account.id, account.householdId, account.name, account.currencyCode);
    finishLedgerWrite(db, nested);
  } catch (error) {
    rollbackLedgerWrite(db, nested);
    throw error;
  }

  return account;
}

function getAccountHistorySummary(db: DatabaseSync, accountId: string): AccountHistorySummary {
  if (typeof accountId !== "string" || accountId.trim().length === 0) {
    throw new Error("Account id is required.");
  }
  if (db.prepare("SELECT 1 FROM accounts WHERE id = ?").get(accountId) === undefined) {
    throw new Error(`Account not found: ${accountId}`);
  }
  return {
    transactionCount: (db.prepare(
      "SELECT COUNT(*) AS count FROM transactions WHERE account_id = ?"
    ).get(accountId) as { count: number }).count,
    coveragePeriodCount: (db.prepare(
      "SELECT COUNT(*) AS count FROM account_statement_coverage_periods WHERE account_id = ?"
    ).get(accountId) as { count: number }).count,
    checkpointCount: (db.prepare(
      "SELECT COUNT(*) AS count FROM account_balance_checkpoints WHERE account_id = ?"
    ).get(accountId) as { count: number }).count,
  };
}

function updateAccount(
  db: DatabaseSync,
  input: AccountUpdateInput
): Account {
  if (typeof input.accountId !== "string" || input.accountId.trim().length === 0) {
    throw new Error("Account id is required.");
  }

  const nested = beginLedgerWrite(db, "immediate");
  try {
    const existingAccount = db.prepare(`
      SELECT id, household_id, currency_code, archived_at_iso
      FROM accounts
      WHERE id = ?
    `).get(input.accountId) as {
      id: string;
      household_id: string;
      currency_code: string;
      archived_at_iso: string | null;
    } | undefined;
    if (existingAccount === undefined) {
      throw new Error(`Account not found: ${input.accountId}`);
    }
    if (existingAccount.archived_at_iso !== null) {
      throw new Error("Archived accounts are read-only. Restore this account before changing account details.");
    }

    const history = getAccountHistorySummary(db, input.accountId);
    const { accountName, currencyCode } = normalizeAccountUpdateInput(
      input,
      existingAccount.currency_code,
      history
    );
    db.prepare("UPDATE accounts SET name = ?, currency_code = ? WHERE id = ?")
      .run(accountName, currencyCode, existingAccount.id);
    finishLedgerWrite(db, nested);

    return {
      id: existingAccount.id,
      householdId: existingAccount.household_id,
      name: accountName,
      currencyCode,
      ...(existingAccount.archived_at_iso === null
        ? {}
        : { archivedAtIso: existingAccount.archived_at_iso }),
    };
  } catch (error) {
    rollbackLedgerWrite(db, nested);
    throw error;
  }
}

function archiveAccount(
  db: DatabaseSync,
  accountId: string,
  archivedAtIso: string
): Account {
  if (typeof accountId !== "string" || accountId.trim().length === 0) {
    throw new Error("Account id is required.");
  }

  const nested = beginLedgerWrite(db, "immediate");
  try {
    const accountRow = db.prepare(`
      SELECT id, household_id, name, currency_code, archived_at_iso
      FROM accounts
      WHERE id = ?
    `).get(accountId) as {
      id: string;
      household_id: string;
      name: string;
      currency_code: string;
      archived_at_iso: string | null;
    } | undefined;
    if (accountRow === undefined) {
      throw new Error(`Account not found: ${accountId}`);
    }

    const account: Account = {
      id: accountRow.id,
      householdId: accountRow.household_id,
      name: accountRow.name,
      currencyCode: accountRow.currency_code,
      ...(accountRow.archived_at_iso === null ? {} : { archivedAtIso: accountRow.archived_at_iso }),
    };
    const activeAccountCount = (db.prepare(`
      SELECT COUNT(*) AS count
      FROM accounts
      WHERE household_id = ? AND archived_at_iso IS NULL
    `).get(account.householdId) as { count: number }).count;
    const archivedAccount = createArchivedAccount(account, activeAccountCount, archivedAtIso);
    db.prepare("UPDATE accounts SET archived_at_iso = ? WHERE id = ?")
      .run(archivedAtIso, account.id);
    finishLedgerWrite(db, nested);
    return archivedAccount;
  } catch (error) {
    rollbackLedgerWrite(db, nested);
    throw error;
  }
}

function restoreAccount(db: DatabaseSync, accountId: string): Account {
  if (typeof accountId !== "string" || accountId.trim().length === 0) {
    throw new Error("Account id is required.");
  }

  const nested = beginLedgerWrite(db, "immediate");
  try {
    const accountRow = db.prepare(`
      SELECT id, household_id, name, currency_code, archived_at_iso
      FROM accounts
      WHERE id = ?
    `).get(accountId) as {
      id: string;
      household_id: string;
      name: string;
      currency_code: string;
      archived_at_iso: string | null;
    } | undefined;
    if (accountRow === undefined) {
      throw new Error(`Account not found: ${accountId}`);
    }
    if (accountRow.archived_at_iso === null) {
      throw new Error("Account is already active.");
    }

    db.prepare("UPDATE accounts SET archived_at_iso = NULL WHERE id = ?")
      .run(accountRow.id);
    finishLedgerWrite(db, nested);
    return {
      id: accountRow.id,
      householdId: accountRow.household_id,
      name: accountRow.name,
      currencyCode: accountRow.currency_code,
    };
  } catch (error) {
    rollbackLedgerWrite(db, nested);
    throw error;
  }
}

export function createLocalLedgerDatabase(
  options: CreateLocalLedgerDatabaseOptions
): LocalLedgerDatabase {
  const mortgageIdentityFingerprinter = options.mortgageIdentityFingerprinter ??
    getTestMortgageIdentityFingerprinter();
  const dbPath = options.dbPath ?? defaultLocalDatabasePath();
  mkdirSync(dirname(dbPath), { recursive: true });

  const isNewLedger = !existsSync(dbPath);
  const initializationPath = isNewLedger ? `${dbPath}.${randomUUID()}.initializing` : dbPath;
  const reservation = isNewLedger ? reserveNewLedger(initializationPath) : undefined;
  const reservedFile = reservation === undefined ? undefined : fstatSync(reservation, { bigint: true });
  if (isNewLedger && reservation === undefined) {
    throw new Error("Unable to reserve a new ledger initialization file.");
  }
  if (!isNewLedger) {
    let readOnly: DatabaseSync | undefined;
    try {
      readOnly = new DatabaseSync(dbPath, { readOnly: true });
      assertCompatibleLedger(readOnly);
      assertExistingSnapshot(readOnly, mortgageIdentityFingerprinter, options.assertExistingSnapshot);
    } catch (error) {
      if (error instanceof Error && "errcode" in error && error.errcode === SQLITE_READONLY_ROLLBACK) {
        readOnly?.close();
        readOnly = undefined;
        assertRecoverableLedger(dbPath, mortgageIdentityFingerprinter, options.assertExistingSnapshot);
      } else if (error instanceof Error && "errcode" in error && typeof error.errcode === "number" &&
        ((error.errcode & 0xff) === 11 || (error.errcode & 0xff) === 26)) {
        throw new Error(INCOMPATIBLE_LEDGER_MESSAGE, { cause: error });
      } else {
        throw error;
      }
    } finally {
      readOnly?.close();
    }
  }
  let db: DatabaseSync;
  try {
    db = openReservedLedger(initializationPath, reservation);
  } catch (error) {
    if (reservedFile !== undefined) removeInitializingFile(initializationPath, reservedFile);
    throw error;
  }
  let categoryRepository = createCategoryRepository(db);
  try {
    if (!isNewLedger) {
      assertCompatibleLedger(db);
      assertExistingSnapshot(db, mortgageIdentityFingerprinter, options.assertExistingSnapshot);
      migrateCurrencyConfirmation(db);
    }
    ensureSchema(db, mortgageIdentityFingerprinter);
    if (isNewLedger) {
      db.exec("BEGIN IMMEDIATE");
      try {
        db.exec("CREATE TABLE ledger_format (schema_hash TEXT NOT NULL)");
        db.prepare("INSERT INTO ledger_format (schema_hash) VALUES (?)").run(ledgerSchemaHash(db));
        db.exec(`PRAGMA application_id = ${LEDGER_APPLICATION_ID};
          PRAGMA user_version = ${LEDGER_GENERATION};
          COMMIT;`);
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    }
    if (options.seedData !== undefined) {
      seedIfEmpty(db, options.seedData, mortgageIdentityFingerprinter);
    }
    db.exec("BEGIN IMMEDIATE");
    try {
      const households = db.prepare("SELECT id, name, created_at_iso FROM households").all() as Array<{
        id: string; name: string; created_at_iso: string;
      }>;
      for (const household of households) {
        categoryRepository.seedCategories({
          id: household.id,
          name: household.name,
          createdAtIso: household.created_at_iso,
        });
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    if (isNewLedger) db.exec("PRAGMA busy_timeout = 0");
  } catch (error) {
    db.close();
    if (reservedFile !== undefined) removeInitializingFile(initializationPath, reservedFile);
    throw error;
  }

  if (isNewLedger) {
    db.close();
    const initializedFile = openSync(initializationPath, "r");
    try {
      const initialized = fstatSync(initializedFile, { bigint: true });
      if (reservedFile === undefined || initialized.dev !== reservedFile.dev || initialized.ino !== reservedFile.ino) {
        throw new Error(INCOMPATIBLE_LEDGER_MESSAGE);
      }
      try {
        linkSync(initializationPath, dbPath);
      } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "EEXIST") {
          return createLocalLedgerDatabase(options);
        }
        throw error;
      }
      const publishedDb = openReservedLedger(dbPath, undefined);
      try {
        const published = statSync(dbPath, { bigint: true });
        if (initialized.dev !== published.dev || initialized.ino !== published.ino) {
          throw new Error(INCOMPATIBLE_LEDGER_MESSAGE);
        }
      } catch (error) {
        publishedDb.close();
        throw error;
      }
      db = publishedDb;
      categoryRepository = createCategoryRepository(db);
    } finally {
      closeSync(initializedFile);
      if (reservedFile !== undefined) removeInitializingFile(initializationPath, reservedFile);
    }
  }
  const { listCategories, createCategoryRecord, updateCategoryRecordLabel } = categoryRepository;

  const {
    listMonthlyTotals,
    getTransactionsForMonth,
    getTransactionsForDateRange,
    getTransactionsForAccount,
    listPendingTransactionObservations,
    getTransactionById,
    confirmTransactionCurrency,
    updateTransactionCategoryAllocations,
    queryTransactions,
    getFilteredTransactions,
    listUncategorizedTransactions,
    getAccountsForHousehold,
    getTransactionsForImportJob,
    getImportedTransactionsForSource,
  } = createTransactionRepository(db, { loadLedgerSnapshotData });
  const {
    backfillImportJobHistory,
    listImportJobHistory,
    undoImportJob,
  } = createImportHistoryRepository(db);
  const {
    appendImportJob,
    hasImportJob,
    appendTransactions,
    appendImportJobAndTransactions,
    appendManualEntry,
  } = createImportLedgerRepository(db);
  const {
    listImportReviewItems,
    completeImportReviewCorrection,
    completeImportReviewDismissal,
  } = createImportReviewRepository(db, { getTransactionById });
  const {
    updateTransactionCategory,
    updateTransactionCategoryAndRule,
    applyTransactionCategoryEdit,
    listMerchantCorrectionProvenance,
    listTransactionCategoryEdits,
    applySameMerchantPropagation,
    listSameMerchantPropagationOperations,
    undoSameMerchantPropagation,
    listMerchantCategoryRules,
    upsertMerchantCategoryRule,
  } = createCorrectionRepository(db, { getTransactionById });

  const {
    createPropertyRecord,
    updatePropertyRecordLabel,
    updatePropertyOwnershipShare,
    listPropertyRecords,
    appendPropertyValuationSnapshot,
    listPropertyValuationSnapshots,
    createHoldingRecord,
    listHoldingRecords,
    correctHoldingRecord,
    appendHoldingValuationSnapshot,
    listHoldingValuationSnapshots,
    createLoanRecord,
    createSourceOnlyLoanRecord,
    listSourceOnlyLoanRecords,
    updateLoanResponsibilityShare,
    listLoanRecords,
    appendLoanBalanceSnapshot,
    listLoanBalanceSnapshots,
    appendLoanChangeEvent,
    listLoanChangeEvents,
    getMortgageEvidenceRevision,
    listMortgageManualTermCorrections,
    appendMortgageManualTermCorrection,
    appendMortgageEvidenceVersion,
    listMortgageEvidenceLifecycleEvents,
    appendMortgageEvidencePeriodReconciliationEvent,
    undoMortgageEvidenceVersion,
    listMortgageEvidenceVersions,
    saveMortgageBankLayoutMapping,
    listMortgageBankLayoutMappings,
  } = createRegistryRepository(db, mortgageIdentityFingerprinter);
  const {
    listMortgagePaymentScopes, saveMortgagePaymentScope,
    listMortgagePaymentDecisions, appendMortgagePaymentDecision,
    listMortgageHistoricalPaymentDecisions, appendMortgageHistoricalPaymentDecision,
  } =
    createMortgagePaymentDecisionRepository(db);
  const { listMortgagePaymentGroupReviews, upsertMortgagePaymentGroupReview } =
    createMortgagePaymentGroupReviewRepository(db);
  const {
    saveAccountStatementCoveragePeriod,
    appendAccountBalanceCheckpoint,
    listAccountStatementCoveragePeriods,
    listAccountBalanceCheckpoints,
  } = createAccountCoverageRepository(db);
  const {
    upsertExchangeRate,
    upsertExchangeRates,
    listExchangeRates,
  } = createExchangeRateRepository(db);
  const {
    createRecurringCommitment,
    updateRecurringCommitment,
    updateRecurringCommitmentAndDecision,
    listRecurringCommitments,
    createRecurringCommitmentPaymentLink,
    listRecurringCommitmentPaymentLinks,
    createRecurringCommitmentDecision,
    listRecurringCommitmentDecisions,
  } = createRecurringCommitmentRepository(db, { getTransactionById, getAccountsForHousehold });
  const { getReportingPeriodRule, saveReportingPeriodRule } =
    createReportingPreferencesRepository(db);

  function loadRuntimeMetadata(): LocalLedgerRuntimeMetadata | null {
    const householdRow = db
      .prepare("SELECT id, name, created_at_iso FROM households ORDER BY id LIMIT 1")
      .get() as { id: string; name: string; created_at_iso: string } | undefined;
    if (householdRow === undefined) return null;

    const targets = db.prepare(`
      SELECT year_month, category_id, target_minor
      FROM monthly_category_targets
      ORDER BY year_month, category_id
    `).all() as Array<{ year_month: string; category_id: string; target_minor: number }>;

    return {
      household: {
        id: householdRow.id,
        name: householdRow.name,
        createdAtIso: householdRow.created_at_iso,
      },
      accounts: getAccountsForHousehold(householdRow.id),
      monthlyCategoryTargets: targets.map((target) => ({
        yearMonth: target.year_month,
        categoryId: target.category_id,
        targetMinor: target.target_minor,
      })),
      merchantCategoryRules: listMerchantCategoryRules(),
    };
  }

  backfillImportJobHistory();

  function loadLedgerSnapshotData(): LedgerSnapshotData {
    return readLedgerSnapshot(db, {
      listExchangeRates,
      listHoldingRecords,
      listLoanRecords,
      listSourceOnlyLoanRecords,
      listLoanChangeEvents,
      listMortgageEvidenceVersions,
      listMortgageEvidenceLifecycleEvents,
      listMortgageManualTermCorrections,
      listMortgageBankLayoutMappings,
      listMortgagePaymentDecisions,
      listMortgagePaymentGroupReviews,
      listMortgagePaymentScopes,
      listMortgageHistoricalPaymentDecisions,
      getReportingPeriodRule,
      listCategories,
    });
  }

  function replaceLedgerSnapshotData(snapshot: LedgerSnapshotData): void {
    db.exec("BEGIN");
    try {
      db.exec(`
        DELETE FROM household_preferences;
        DELETE FROM categories;
        DELETE FROM import_job_transaction_baselines;
        DELETE FROM import_job_operations;
        DELETE FROM same_merchant_propagation_changes;
        DELETE FROM same_merchant_propagation_operations;
        DELETE FROM transaction_category_edit_provenance;
        DELETE FROM merchant_correction_provenance;
        DELETE FROM recurring_commitment_payment_links;
        DELETE FROM recurring_commitment_decisions;
        DELETE FROM recurring_commitments;
        DELETE FROM exchange_rates;
        DELETE FROM account_balance_checkpoints;
        DELETE FROM account_statement_coverage_periods;
        DELETE FROM monthly_category_targets;
        DELETE FROM pending_transaction_observations;
        DELETE FROM transactions;
        DELETE FROM import_jobs;
        DELETE FROM merchant_category_rules;
        DELETE FROM loan_balance_snapshots;
        DELETE FROM loan_change_events;
        DELETE FROM mortgage_evidence_lifecycle_events;
        DELETE FROM mortgage_manual_term_corrections;
        DELETE FROM mortgage_payment_decisions;
        DELETE FROM mortgage_payment_group_reviews;
        DELETE FROM mortgage_payment_scopes;
        DELETE FROM mortgage_historical_payment_decisions;
        DELETE FROM mortgage_evidence_versions;
        DELETE FROM mortgage_bank_layout_mappings;
        DELETE FROM source_only_loan_records;
        DELETE FROM loan_records;
        DELETE FROM holding_valuation_snapshots;
        DELETE FROM investment_holdings;
        DELETE FROM property_valuation_snapshots;
        DELETE FROM properties;
        DELETE FROM accounts;
        DELETE FROM households;
      `);
      insertLedgerSnapshot(db, snapshot, mortgageIdentityFingerprinter);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  function upsertMonthlyCategoryTarget(target: MonthlyCategoryTarget): void {
    db.prepare(
      "INSERT INTO monthly_category_targets (year_month, category_id, target_minor) VALUES (?, ?, ?) ON CONFLICT(year_month, category_id) DO UPDATE SET target_minor = excluded.target_minor"
    ).run(target.yearMonth, target.categoryId, target.targetMinor);
  }

  function saveLedgerView(savedLedgerView: SavedLedgerView): void {
    db.prepare(
      "INSERT INTO saved_ledger_views (id, name, filters_json) VALUES (?, ?, ?) ON CONFLICT(name) DO UPDATE SET id = excluded.id, filters_json = excluded.filters_json"
    ).run(savedLedgerView.id, savedLedgerView.name, JSON.stringify(savedLedgerView.filters));
  }

  function listSavedLedgerViews(): SavedLedgerView[] {
    return db
      .prepare("SELECT id, name, filters_json FROM saved_ledger_views ORDER BY name COLLATE NOCASE")
      .all()
      .map((row) => {
        const savedView = row as { id: string; name: string; filters_json: string };
        return {
          id: savedView.id,
          name: savedView.name,
          filters: JSON.parse(savedView.filters_json) as SavedLedgerView["filters"],
        };
      });
  }

  function deleteSavedLedgerView(viewId: string): boolean {
    const result = db
      .prepare("DELETE FROM saved_ledger_views WHERE id = ?")
      .run(viewId) as { changes: number | bigint };
    return Number(result.changes) > 0;
  }

  function saveBackupSnapshot(entry: BackupSnapshotCatalogEntry): void {
    db.prepare(`
      INSERT INTO backup_snapshots (
        snapshot_path, kind, version, household_name, created_at_iso, saved_at_iso,
        account_count, transaction_count, content_hash_sha256
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(snapshot_path) DO UPDATE SET
        kind = excluded.kind,
        version = excluded.version,
        household_name = excluded.household_name,
        created_at_iso = excluded.created_at_iso,
        saved_at_iso = excluded.saved_at_iso,
        account_count = excluded.account_count,
        transaction_count = excluded.transaction_count,
        content_hash_sha256 = excluded.content_hash_sha256
    `).run(
      entry.snapshotPath,
      entry.kind,
      entry.version,
      entry.householdName,
      entry.createdAtIso,
      entry.savedAtIso,
      entry.accountCount,
      entry.transactionCount,
      entry.contentHashSha256
    );
  }

  function listBackupSnapshots(): BackupSnapshotCatalogEntry[] {
    return db.prepare(`
      SELECT snapshot_path, kind, version, household_name, created_at_iso, saved_at_iso,
        account_count, transaction_count, content_hash_sha256
      FROM backup_snapshots
      ORDER BY saved_at_iso DESC, snapshot_path ASC
    `).all().map((row) => {
      const snapshot = row as {
        snapshot_path: string;
        kind: BackupSnapshotCatalogEntry["kind"];
        version: BackupSnapshotCatalogEntry["version"];
        household_name: string;
        created_at_iso: string;
        saved_at_iso: string;
        account_count: number;
        transaction_count: number;
        content_hash_sha256: string;
      };
      return {
        snapshotPath: snapshot.snapshot_path,
        kind: snapshot.kind,
        version: snapshot.version,
        householdName: snapshot.household_name,
        createdAtIso: snapshot.created_at_iso,
        savedAtIso: snapshot.saved_at_iso,
        accountCount: snapshot.account_count,
        transactionCount: snapshot.transaction_count,
        contentHashSha256: snapshot.content_hash_sha256,
      };
    });
  }

  function deleteBackupSnapshot(snapshotPath: string): boolean {
    const result = db.prepare(
      "DELETE FROM backup_snapshots WHERE snapshot_path = ?"
    ).run(snapshotPath) as { changes: number | bigint };
    return Number(result.changes) > 0;
  }

  function saveCsvImportProfile(profile: CsvImportProfile): void {
    const accountExists = db.prepare(
      "SELECT 1 FROM accounts WHERE id = ? AND household_id = ?"
    ).get(profile.accountId, profile.householdId);
    if (accountExists === undefined) {
      throw new Error("CSV import profile account must belong to its household.");
    }

    db.prepare(`
      INSERT INTO csv_import_profiles (
        id, household_id, name, account_id, column_mapping_json, created_at_iso, updated_at_iso
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        household_id = excluded.household_id,
        name = excluded.name,
        account_id = excluded.account_id,
        column_mapping_json = excluded.column_mapping_json,
        updated_at_iso = excluded.updated_at_iso
    `).run(
      profile.id,
      profile.householdId,
      profile.name,
      profile.accountId,
      JSON.stringify(profile.columnMapping),
      profile.createdAtIso,
      profile.updatedAtIso
    );
  }

  function listCsvImportProfiles(householdId: string): CsvImportProfile[] {
    return db.prepare(`
      SELECT id, household_id, name, account_id, column_mapping_json, created_at_iso, updated_at_iso
      FROM csv_import_profiles
      WHERE household_id = ?
      ORDER BY name COLLATE NOCASE
    `).all(householdId).map((row) => {
      const profile = row as {
        id: string;
        household_id: string;
        name: string;
        account_id: string;
        column_mapping_json: string;
        created_at_iso: string;
        updated_at_iso: string;
      };
      return {
        id: profile.id,
        householdId: profile.household_id,
        name: profile.name,
        accountId: profile.account_id,
        columnMapping: JSON.parse(profile.column_mapping_json) as CsvImportProfile["columnMapping"],
        createdAtIso: profile.created_at_iso,
        updatedAtIso: profile.updated_at_iso,
      };
    });
  }

  function deleteCsvImportProfile(householdId: string, profileId: string): boolean {
    const result = db.prepare(
      "DELETE FROM csv_import_profiles WHERE household_id = ? AND id = ?"
    ).run(householdId, profileId) as { changes: number | bigint };
    return Number(result.changes) > 0;
  }

  return {
    databaseFilePath: dbPath === ":memory:" ? null : resolve(dbPath),
    mortgageIdentityFingerprinter,
    listCategories,
    createCategoryRecord,
    updateCategoryRecordLabel,
    hasHousehold: () => hasHousehold(db),
    createInitialHouseholdAndAccount: (input) => createInitialHouseholdAndAccount(db, input),
    createAccount: (input) => createAccount(db, input),
    updateAccount: (input) => updateAccount(db, input),
    archiveAccount: (accountId, archivedAtIso) => archiveAccount(db, accountId, archivedAtIso),
    restoreAccount: (accountId) => restoreAccount(db, accountId),
    getAccountHistorySummary: (accountId) => getAccountHistorySummary(db, accountId),
    getReportingPeriodRule,
    saveReportingPeriodRule,
    loadRuntimeMetadata,
    listMonthlyTotals,
    getTransactionsForMonth,
    getTransactionsForDateRange,
    getTransactionsForAccount,
    listPendingTransactionObservations,
    getTransactionById,
    confirmTransactionCurrency,
    updateTransactionCategoryAllocations,
    saveAccountStatementCoveragePeriod,
    appendAccountBalanceCheckpoint,
    listAccountStatementCoveragePeriods,
    listAccountBalanceCheckpoints,
    upsertExchangeRate,
    upsertExchangeRates,
    listExchangeRates,
    createPropertyRecord,
    updatePropertyRecordLabel,
    updatePropertyOwnershipShare,
    listPropertyRecords,
    appendPropertyValuationSnapshot,
    listPropertyValuationSnapshots,
    createHoldingRecord,
    listHoldingRecords,
    correctHoldingRecord,
    appendHoldingValuationSnapshot,
    listHoldingValuationSnapshots,
    createLoanRecord,
    createSourceOnlyLoanRecord,
    listSourceOnlyLoanRecords,
    updateLoanResponsibilityShare,
    listLoanRecords,
    appendLoanBalanceSnapshot,
    listLoanBalanceSnapshots,
    appendLoanChangeEvent,
    listLoanChangeEvents,
    getMortgageEvidenceRevision,
    listMortgageManualTermCorrections,
    appendMortgageManualTermCorrection,
    appendMortgageEvidenceVersion,
    listMortgageEvidenceLifecycleEvents,
    appendMortgageEvidencePeriodReconciliationEvent,
    undoMortgageEvidenceVersion,
    listMortgageEvidenceVersions,
    saveMortgageBankLayoutMapping,
    listMortgageBankLayoutMappings,
    listMortgagePaymentDecisions,
    listMortgagePaymentGroupReviews,
    upsertMortgagePaymentGroupReview,
    listMortgagePaymentScopes,
    saveMortgagePaymentScope,
    appendMortgagePaymentDecision,
    listMortgageHistoricalPaymentDecisions,
    appendMortgageHistoricalPaymentDecision,
    createRecurringCommitment,
    updateRecurringCommitment,
    updateRecurringCommitmentAndDecision,
    listRecurringCommitments,
    createRecurringCommitmentPaymentLink,
    listRecurringCommitmentPaymentLinks,
    createRecurringCommitmentDecision,
    listRecurringCommitmentDecisions,
    loadLedgerSnapshotData,
    replaceLedgerSnapshotData,
    queryTransactions,
    getFilteredTransactions,
    listUncategorizedTransactions,
    saveLedgerView,
    listSavedLedgerViews,
    deleteSavedLedgerView,
    saveBackupSnapshot,
    listBackupSnapshots,
    deleteBackupSnapshot,
    saveCsvImportProfile,
    listCsvImportProfiles,
    deleteCsvImportProfile,
    listImportJobHistory,
    undoImportJob,
    getAccountsForHousehold,
    upsertMonthlyCategoryTarget,
    appendImportJob,
    hasImportJob,
    getTransactionsForImportJob,
    getImportedTransactionsForSource,
    listImportReviewItems,
    completeImportReviewCorrection,
    completeImportReviewDismissal,
    appendImportJobAndTransactions,
    appendTransactions,
    updateTransactionCategory,
    updateTransactionCategoryAndRule,
    applyTransactionCategoryEdit,
    listMerchantCorrectionProvenance,
    listTransactionCategoryEdits,
    applySameMerchantPropagation,
    listSameMerchantPropagationOperations,
    undoSameMerchantPropagation,
    listMerchantCategoryRules,
    upsertMerchantCategoryRule,
    appendManualEntry,
    runAtomicLedgerWrite: (write) => runAtomicLedgerWrite(db, write),
    close: () => db.close(),
  };
}