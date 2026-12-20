import {
  type TransactionRow,
  type PendingTransactionObservationRow,
  mapTransactionRow,
  mapPendingTransactionObservationRow,
} from "./ledgerTransactionRows.js";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { beginLedgerWrite, finishLedgerWrite, rollbackLedgerWrite } from "./ledgerWriteTransaction.js";
import { normalizeMerchantName } from "../../domain/merchant/normalizeMerchantName.js";
import {
  DEFAULT_TRANSACTION_PAGE_SIZE,
  LARGE_TRANSACTION_THRESHOLD_MINOR,
  MAX_TRANSACTION_PAGE_SIZE,
  resolveTransactionDateBounds,
  type TransactionPage,
  type TransactionQuery,
  type TransactionSortDirection,
  type TransactionSortField,
} from "../../domain/ledger/filterTransactions.js";
import { validateTransactionCategoryAllocations } from "../../domain/ledger/transactionAllocations.js";
import type {
  Account,
  CategorizationDecision,
  ImportJob,
  PendingTransactionObservation,
  MonthlyTotal,
  Transaction,
  TransactionCategoryAllocation,
} from "../../domain/types.js";
import { isCurrencyCode, isYearMonth } from "../../domain/types.js";
import { getCurrencyMinorUnitScale } from "../../domain/money/currencyScales.js";
import { isIsoCalendarDate, nextYearMonth } from "../../domain/date/calendarDate.js";
import type { LocalLedgerDatabase } from "./localLedgerContracts.js";
import { createCategoryIdReader } from "./categoryRepository.js";

type SnapshotReader = Pick<LocalLedgerDatabase,
  | "loadLedgerSnapshotData"
>;
type TransactionRepository = Pick<LocalLedgerDatabase,
  | "listMonthlyTotals"
  | "getTransactionsForMonth"
  | "getTransactionsForDateRange"
  | "getTransactionsForAccount"
  | "listPendingTransactionObservations"
  | "getTransactionById"
  | "confirmTransactionCurrency"
  | "updateTransactionCategoryAllocations"
  | "queryTransactions"
  | "getFilteredTransactions"
  | "listUncategorizedTransactions"
  | "getAccountsForHousehold"
  | "getTransactionsForImportJob"
  | "getImportedTransactionsForSource"
>;

const transactionSortColumns: Record<TransactionSortField, string> = {
  bookedAtIso: "t.booked_at_iso",
  merchantRaw: "t.merchant_search",
  amountMinor: "t.amount_minor",
  categoryId: `COALESCE(
    (SELECT c.label FROM categories AS c WHERE c.household_id = t.household_id AND c.id = t.category_id),
    t.category_id, 'Uncategorized'
  ) COLLATE NOCASE`,
  accountId: "COALESCE(a.name, t.account_id)",
};

export function createTransactionRepository(db: DatabaseSync, readers: SnapshotReader): TransactionRepository {
  const { loadLedgerSnapshotData } = readers;

  function listMonthlyTotals(householdId: string): MonthlyTotal[] {
    const rows = db.prepare(`
      SELECT substr(booked_at_iso, 1, 7) AS year_month, SUM(amount_minor) AS total_minor
      FROM transactions
      WHERE household_id = ?
      GROUP BY substr(booked_at_iso, 1, 7)
      ORDER BY year_month
    `).all(householdId) as Array<{ year_month: string; total_minor: number | bigint }>;
    if (rows.length === 0) return [];

    const totalsByMonth = new Map(rows.map((row) => [row.year_month, Number(row.total_minor)]));
    const lastMonth = rows[rows.length - 1]!.year_month;
    const monthlyTotals: MonthlyTotal[] = [];
    let currentMonth = rows[0]!.year_month;
    while (currentMonth <= lastMonth) {
      monthlyTotals.push({
        yearMonth: currentMonth,
        totalMinor: totalsByMonth.get(currentMonth) ?? 0,
      });
      currentMonth = nextYearMonth(currentMonth);
    }
    return monthlyTotals;
  }

  function getTransactionsForMonth(householdId: string, yearMonth: string): Transaction[] {
    const readCategoryIds = createCategoryIdReader(db);
    if (!isYearMonth(yearMonth)) throw new Error(`Invalid dashboard month: ${yearMonth}`);
    const rows = db.prepare(`
      SELECT id, household_id, account_id, booked_at_iso, amount_minor, merchant_raw,
        currency_code, currency_confirmation_json, source_type, source_reference, category_id, import_job_id,
        category_allocations_json, categorization_json
      FROM transactions
      WHERE household_id = ? AND booked_at_iso >= ? AND booked_at_iso < ?
      ORDER BY booked_at_iso ASC, id ASC
    `).all(householdId, `${yearMonth}-01`, `${nextYearMonth(yearMonth)}-01`) as unknown as
      Array<TransactionRow & { categorization_json: string | null }>;
    return rows.map((row) => {
      const transaction = mapTransactionRow(row, row.category_allocations_json == null ? [] : readCategoryIds(row.household_id));
      if (row.categorization_json !== null) {
        transaction.categorization = JSON.parse(row.categorization_json) as CategorizationDecision;
      }
      return transaction;
    });
  }

  function getTransactionsForDateRange(
    householdId: string,
    startDateIso: string,
    endDateExclusiveIso: string
  ): Transaction[] {
    if (!isIsoCalendarDate(startDateIso) || !isIsoCalendarDate(endDateExclusiveIso)) {
      throw new Error("Dashboard reporting range must use valid calendar dates.");
    }
    const readCategoryIds = createCategoryIdReader(db);
    if (startDateIso >= endDateExclusiveIso) {
      throw new Error("Dashboard reporting range end must be after its start.");
    }
    const rows = db.prepare(`
      SELECT id, household_id, account_id, booked_at_iso, amount_minor, merchant_raw,
        currency_code, currency_confirmation_json, source_type, source_reference, category_id, import_job_id,
        category_allocations_json, categorization_json
      FROM transactions
      WHERE household_id = ? AND booked_at_iso >= ? AND booked_at_iso < ?
      ORDER BY booked_at_iso ASC, id ASC
    `).all(householdId, startDateIso, endDateExclusiveIso) as unknown as
      Array<TransactionRow & { categorization_json: string | null }>;
    return rows.map((row) => {
      const transaction = mapTransactionRow(row, row.category_allocations_json == null ? [] : readCategoryIds(row.household_id));
      if (row.categorization_json !== null) {
        transaction.categorization = JSON.parse(row.categorization_json) as CategorizationDecision;
      }
      return transaction;
    });
  }

  function getTransactionsForAccount(accountId: string): Transaction[] {
    const readCategoryIds = createCategoryIdReader(db);
    const rows = db.prepare(`
      SELECT id, household_id, account_id, booked_at_iso, amount_minor, merchant_raw,
        currency_code, currency_confirmation_json, source_type, source_reference, category_id, import_job_id,
        categorization_json, category_allocations_json
      FROM transactions
      WHERE account_id = ?
      ORDER BY booked_at_iso ASC, id ASC
    `).all(accountId) as unknown as TransactionRow[];
    return rows.map((row) => mapTransactionRow(row, row.category_allocations_json == null ? [] : readCategoryIds(row.household_id)));
  }

  function listPendingTransactionObservations(
    householdId: string
  ): PendingTransactionObservation[] {
    const rows = db.prepare(`
      SELECT id, household_id, account_id, transaction_date_iso, amount_minor, merchant_raw,
        source_row_index, currency_code, source_type, source_reference, import_job_id,
        status, source_status, reconciled_transaction_id, reconciled_at_iso
      FROM pending_transaction_observations
      WHERE household_id = ? AND reconciled_transaction_id IS NULL
      ORDER BY transaction_date_iso DESC, id ASC
    `).all(householdId) as unknown as PendingTransactionObservationRow[];
    return rows.map(mapPendingTransactionObservationRow);
  }

  function getTransactionById(transactionId: string): Transaction | undefined {
    const row = db.prepare(`
      SELECT id, household_id, account_id, booked_at_iso, amount_minor, merchant_raw,
        currency_code, currency_confirmation_json, source_type, source_reference, category_id, import_job_id,
        categorization_json, category_allocations_json
      FROM transactions
      WHERE id = ?
    `).get(transactionId) as (TransactionRow & { categorization_json: string | null }) | undefined;
    return row === undefined ? undefined : mapTransactionRow(
      row, row.category_allocations_json == null ? [] : createCategoryIdReader(db)(row.household_id),
    );
  }

  function confirmTransactionCurrency(
    input: { householdId: string; accountId: string; transactionId: string; currencyCode: string },
    assertCurrent: (transaction: Transaction) => void
  ): Transaction {
    if (!isCurrencyCode(input.currencyCode)) throw new Error("The confirmed currency is invalid.");
    if (getCurrencyMinorUnitScale(input.currencyCode) !== 2) {
      throw new Error("Only two-decimal currencies can be confirmed for this transaction.");
    }
    const nested = beginLedgerWrite(db, "immediate");
    try {
      const current = getTransactionById(input.transactionId);
      if (current === undefined || current.householdId !== input.householdId ||
          current.accountId !== input.accountId) {
        throw new Error("Transaction not found in the selected household and account.");
      }
      if (current.currencyCode !== undefined && current.currencyConfirmation === undefined) {
        throw new Error("Transaction currency is already recorded from its source.");
      }
      assertCurrent(current);
      if (current.currencyCode === input.currencyCode) throw new Error("Transaction currency is already confirmed.");
      const previous = current.currencyConfirmation === undefined || current.currencyCode === undefined
        ? []
        : [...(current.currencyConfirmation.previous ?? []), {
          currencyCode: current.currencyCode, confirmedAtIso: current.currencyConfirmation.confirmedAtIso,
        }];
      const confirmation = {
        actor: "user", confirmedAtIso: new Date().toISOString(),
        ...(previous.length === 0 ? {} : { previous }),
      } as const;
      db.prepare("UPDATE transactions SET currency_code = ?, currency_confirmation_json = ? WHERE id = ?")
        .run(input.currencyCode, JSON.stringify(confirmation), current.id);
      const updated = getTransactionById(current.id);
      if (updated === undefined) throw new Error("The confirmed transaction could not be read.");
      finishLedgerWrite(db, nested);
      return updated;
    } catch (error) {
      rollbackLedgerWrite(db, nested);
      throw error;
    }
  }

  function updateTransactionCategoryAllocations(
    transactionId: string,
    allocations: TransactionCategoryAllocation[]
  ): Transaction {
    db.exec("BEGIN IMMEDIATE");
    try {
      const transaction = getTransactionById(transactionId);
      if (transaction === undefined) {
        throw new Error(`Transaction not found: ${transactionId}`);
      }
      if (allocations.length > 0) {
        validateTransactionCategoryAllocations(
          transaction,
          allocations,
          createCategoryIdReader(db)(transaction.householdId)
        );
      }
      const orderedAllocations = allocations.map((allocation) => ({
        categoryId: allocation.categoryId,
        amountMinor: allocation.amountMinor,
      }));
      const result = db.prepare(
        "UPDATE transactions SET category_allocations_json = ? WHERE id = ?"
      ).run(
        orderedAllocations.length === 0 ? null : JSON.stringify(orderedAllocations),
        transactionId
      ) as { changes: number | bigint };
      if (Number(result.changes) !== 1) {
        throw new Error(`Transaction not found: ${transactionId}`);
      }
      db.exec("COMMIT");
      const updated: Transaction = { ...transaction };
      if (orderedAllocations.length === 0) {
        delete updated.categoryAllocations;
      } else {
        updated.categoryAllocations = orderedAllocations;
      }
      return updated;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  function queryTransactions(householdId: string, query: TransactionQuery): TransactionPage {
    return executeTransactionQuery(householdId, query, false);
  }

  function getFilteredTransactions(householdId: string, query: TransactionQuery): Transaction[] {
    return executeTransactionQuery(householdId, query, true).transactions;
  }

  function executeTransactionQuery(householdId: string, query: TransactionQuery, allPages: boolean): TransactionPage {
    const readCategoryIds = createCategoryIdReader(db);
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? DEFAULT_TRANSACTION_PAGE_SIZE;
    if (!Number.isSafeInteger(page) || page < 1) {
      throw new RangeError("page must be a positive safe integer.");
    }
    if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > MAX_TRANSACTION_PAGE_SIZE) {
      throw new RangeError(`pageSize must be an integer between 1 and ${MAX_TRANSACTION_PAGE_SIZE}.`);
    }

    const predicates = ["t.household_id = ?"];
    const parameters: Array<string | number> = [householdId];
    const dateBounds = resolveTransactionDateBounds(query);
    const bookingColumn = query.dateBasis === "booking-date"
      ? "substr(t.booked_at_iso, 1, 10)"
      : "t.booked_at_millis";
    if (query.accountId !== undefined) {
      predicates.push("t.account_id = ?");
      parameters.push(query.accountId);
    }
    if (dateBounds.bookedFromMs !== undefined) {
      predicates.push(`${bookingColumn} >= ?`);
      parameters.push(query.dateBasis === "booking-date"
        ? new Date(dateBounds.bookedFromMs).toISOString().slice(0, 10)
        : dateBounds.bookedFromMs);
    }
    if (dateBounds.bookedToMs !== undefined) {
      predicates.push(`${bookingColumn} <= ?`);
      parameters.push(query.dateBasis === "booking-date"
        ? new Date(dateBounds.bookedToMs).toISOString().slice(0, 10)
        : dateBounds.bookedToMs);
    }
    if (query.amountMinor !== undefined) {
      predicates.push("t.amount_minor = ?");
      parameters.push(query.amountMinor);
    }
    if (query.amountFromMinor !== undefined) {
      predicates.push("t.amount_minor >= ?");
      parameters.push(query.amountFromMinor);
    }
    if (query.amountToMinor !== undefined) {
      predicates.push("t.amount_minor <= ?");
      parameters.push(query.amountToMinor);
    }
    if (query.categoryId !== undefined) {
      predicates.push(`(
        t.category_id = ? OR EXISTS (
          SELECT 1
          FROM json_each(t.category_allocations_json) AS allocation
          WHERE json_extract(allocation.value, '$.categoryId') = ?
        )
      )`);
      parameters.push(query.categoryId, query.categoryId);
    }
    if (query.uncategorizedOnly) {
      predicates.push(
        "t.category_id IS NULL AND NOT EXISTS (SELECT 1 FROM json_each(t.category_allocations_json))"
      );
    }
    if (query.transactionType === "income") predicates.push("t.amount_minor > 0");
    if (query.transactionType === "expenses") predicates.push("t.amount_minor < 0");
    if (query.largeTransactionsOnly) {
      predicates.push("ABS(t.amount_minor) >= ?");
      parameters.push(LARGE_TRANSACTION_THRESHOLD_MINOR);
    }
    if (query.merchant?.trim()) {
      predicates.push("t.merchant_search LIKE ? ESCAPE '\\'");
      parameters.push(`%${query.merchant.trim().toUpperCase().replace(/[\\%_]/g, "\\$&")}%`);
    }

    const whereClause = predicates.join(" AND ");
    const fromClause = "FROM transactions AS t LEFT JOIN accounts AS a ON a.id = t.account_id";
    const countRow = db.prepare(
      `SELECT COUNT(*) AS total_count ${fromClause} WHERE ${whereClause}`
    ).get(...parameters) as { total_count: number };

    const sortBy = query.sortBy ?? "bookedAtIso";
    const sortDirection: TransactionSortDirection = query.sortDirection ?? "desc";
    const transactionRows = db.prepare(`
      SELECT t.id, t.household_id, t.account_id, t.booked_at_iso, t.amount_minor,
        t.merchant_raw, t.currency_code, t.currency_confirmation_json, t.source_type, t.source_reference,
        t.category_id, t.import_job_id, t.category_allocations_json
      ${fromClause}
      WHERE ${whereClause}
      ORDER BY ${transactionSortColumns[sortBy]} ${sortDirection.toUpperCase()}, t.id ASC
      ${allPages ? "" : "LIMIT ? OFFSET ?"}
    `).all(...parameters, ...(allPages ? [] : [pageSize, (page - 1) * pageSize])) as unknown as TransactionRow[];

    return {
      transactions: transactionRows.map((row) => ({
        ...mapTransactionRow(row, row.category_allocations_json == null ? [] : readCategoryIds(row.household_id)),
        merchantAlias: normalizeMerchantName(row.merchant_raw),
      })),
      totalCount: countRow.total_count,
      page,
      pageSize,
    };
  }

  function listUncategorizedTransactions(householdId: string): Transaction[] {
    const transactions = db.prepare(`
      SELECT id, household_id, account_id, booked_at_iso, amount_minor, merchant_raw,
        currency_code, currency_confirmation_json, source_type, source_reference, category_id, import_job_id,
        category_allocations_json
      FROM transactions
      WHERE household_id = ? AND category_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM json_each(category_allocations_json))
      ORDER BY substr(booked_at_iso, 1, 10) ASC, id ASC
    `).all(householdId) as unknown as TransactionRow[];
    return transactions.map((row) => mapTransactionRow(row, []));
  }

  function getAccountsForHousehold(householdId: string): Account[] {
    const accounts = db
      .prepare(
        "SELECT id, household_id, name, currency_code, archived_at_iso FROM accounts WHERE household_id = ? ORDER BY id"
      )
      .all(householdId) as Array<{
      id: string;
      household_id: string;
      name: string;
      currency_code: string;
      archived_at_iso: string | null;
    }>;

    return accounts.map((account) => ({
      id: account.id,
      householdId: account.household_id,
      name: account.name,
      currencyCode: account.currency_code,
      ...(account.archived_at_iso === null ? {} : { archivedAtIso: account.archived_at_iso }),
    }));
  }

  function getTransactionsForImportJob(importJobId: string): Transaction[] {
    return loadLedgerSnapshotData().transactions.filter((transaction) => transaction.importJobId === importJobId);
  }

  function getImportedTransactionsForSource(
    sourceType: ImportJob["sourceType"],
    sourceName: string,
    accountId: string,
    sourceIdentity?: string
  ): Transaction[] {
    const snapshot = loadLedgerSnapshotData();
    const canonicalSourcePath = (path: string): string => {
      const resolvedPath = resolve(path);
      return process.platform === "win32" ? resolvedPath.toLowerCase() : resolvedPath;
    };
    const directSourceJobs = snapshot.importJobs.filter(
      (job) => job.sourceType === sourceType && canonicalSourcePath(job.sourceName) === canonicalSourcePath(sourceName)
    );
    const knownContentDigests = new Set([
      ...directSourceJobs.map((job) => job.provenance?.contentDigest),
      sourceIdentity,
    ].filter((digest): digest is string => digest !== undefined));
    const sourceJobIds = new Set(snapshot.importJobs
      .filter((job) => job.sourceType === sourceType &&
        (job.id === sourceIdentity ||
          knownContentDigests.has(job.id) ||
          canonicalSourcePath(job.sourceName) === canonicalSourcePath(sourceName) ||
          (job.provenance?.contentDigest !== undefined && knownContentDigests.has(job.provenance.contentDigest)) ||
          (sourceType === "csv" && job.provenance?.sourceIdentity !== undefined && knownContentDigests.has(job.provenance.sourceIdentity))))
      .map((job) => job.id));
    return snapshot.transactions.filter((transaction) =>
      transaction.accountId === accountId &&
      transaction.importJobId !== undefined &&
      sourceJobIds.has(transaction.importJobId)
    );
  }

  return {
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
  };
}
