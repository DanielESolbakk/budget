import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createLocalLedgerDatabase } from "../../src/app/backup/localLedgerSqlite.js";
import type { CategorizationDecision } from "../../src/domain/types.js";

describe("incomplete ledger schema boundary", () => {
  it.each([1, 2])("migrates a generation %i ledger atomically and preserves source-only loans through reopen", (generation) => {
    const directory = mkdtempSync(join(tmpdir(), "budget-reviewed-terms-migration-"));
    const dbPath = join(directory, "ledger.sqlite");
    let ledger: ReturnType<typeof createLocalLedgerDatabase> | undefined;
    let raw: DatabaseSync | undefined;
    try {
      ledger = createLocalLedgerDatabase({ dbPath, seedData: {
        household: { id: "hh", name: "Synthetic", createdAtIso: "2026-01-01T00:00:00Z" },
        accounts: [{ id: "acc", householdId: "hh", name: "Current", currencyCode: "NOK" }],
        transactions: [], importJobs: [], monthlyCategoryTargets: [],
      } });
      ledger.createSourceOnlyLoanRecord({
        id: "loan", householdId: "hh", label: "Mortgage", currencyCode: "NOK",
        createdAtIso: "2026-01-01T00:00:00Z", responsibilityShareBasisPoints: 10000,
        recordStatus: "source-only",
      });
      ledger.close();
      ledger = undefined;
      raw = new DatabaseSync(dbPath);
      if (generation === 1) raw.exec("ALTER TABLE source_only_loan_records DROP COLUMN reviewed_terms_json;");
      raw.exec(`PRAGMA user_version = ${generation};`);
      const schema = raw.prepare(`
        SELECT type, name, tbl_name, sql FROM sqlite_schema
        WHERE type IN ('table', 'index', 'view')
          AND name NOT LIKE 'sqlite_%' AND name != 'ledger_format'
        ORDER BY type, name
      `).all();
      raw.prepare("UPDATE ledger_format SET schema_hash = ?")
        .run(createHash("sha256").update(JSON.stringify(schema)).digest("hex"));
      raw.close();
      raw = undefined;

      const preflight: string[] = [];
      ledger = createLocalLedgerDatabase({
        dbPath,
        assertExistingSnapshot: (snapshot) => {
          preflight.push(snapshot.sourceOnlyLoanRecords?.[0]?.label ?? "missing");
        },
      });
      expect(preflight).toEqual(["Mortgage", "Mortgage"]);
      expect(ledger.listSourceOnlyLoanRecords("hh")[0]).toMatchObject({ id: "loan", label: "Mortgage" });
      ledger.close();
      ledger = undefined;
      raw = new DatabaseSync(dbPath, { readOnly: true });
      expect(raw.prepare("PRAGMA user_version").get()?.user_version).toBe(3);
      expect(raw.prepare("PRAGMA integrity_check").get()).toMatchObject({ integrity_check: "ok" });
      raw.close();
      raw = undefined;
      ledger = createLocalLedgerDatabase({ dbPath });
      expect(ledger.listSourceOnlyLoanRecords("hh")[0]).not.toHaveProperty("reviewedTerms");
    } finally {
      raw?.close();
      ledger?.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("rejects a database missing account archive state without modifying it", () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-account-archive-schema-"));
    const dbPath = join(directory, "ledger.sqlite");
    let ledger: ReturnType<typeof createLocalLedgerDatabase> | undefined;
    let raw: DatabaseSync | undefined;
    try {
      ledger = createLocalLedgerDatabase({ dbPath, seedData: {
        household: { id: "hh", name: "Synthetic", createdAtIso: "2026-01-01T00:00:00Z" },
        accounts: [{ id: "acc", householdId: "hh", name: "Current", currencyCode: "NOK" }],
        transactions: [], importJobs: [], monthlyCategoryTargets: [],
      } });
      ledger.close();
      ledger = undefined;

      raw = new DatabaseSync(dbPath);
      const accountColumns = raw.prepare("PRAGMA table_info(accounts)")
        .all() as Array<{ name: string }>;
      if (accountColumns.some((column) => column.name === "archived_at_iso")) {
        raw.exec("ALTER TABLE accounts DROP COLUMN archived_at_iso");
      }
      raw.close();
      raw = undefined;

      const original = readFileSync(dbPath);
      expect(() => createLocalLedgerDatabase({ dbPath })).toThrow(/incompatible|unsupported/i);
      expect(readFileSync(dbPath)).toEqual(original);
      raw = new DatabaseSync(dbPath);
      expect(raw.prepare("SELECT id, name, currency_code FROM accounts").all())
        .toEqual([{ id: "acc", name: "Current", currency_code: "NOK" }]);
      expect(raw.prepare("PRAGMA integrity_check").get()).toMatchObject({ integrity_check: "ok" });
    } finally {
      raw?.close();
      ledger?.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("rejects an incomplete populated recovery schema without changing it", () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-recovery-schema-"));
    const dbPath = join(directory, "ledger.sqlite");
    let ledger: ReturnType<typeof createLocalLedgerDatabase> | undefined;
    let raw: DatabaseSync | undefined;
    try {
      ledger = createLocalLedgerDatabase({ dbPath, seedData: {
        household: { id: "hh", name: "Synthetic", createdAtIso: "2026-01-01T00:00:00Z" },
        accounts: [{ id: "acc", householdId: "hh", name: "Current", currencyCode: "NOK" }],
        transactions: [], importJobs: [], monthlyCategoryTargets: [],
      } });
      ledger.appendImportJobAndTransactions({
        id: "job", householdId: "hh", sourceType: "csv", sourceName: "synthetic.csv",
        startedAtIso: "2026-05-01T00:00:00Z",
      }, [{
        id: "tx", householdId: "hh", accountId: "acc", amountMinor: -2500,
        bookedAtIso: "2026-05-01", merchantRaw: "KIWI", categoryId: "groceries", importJobId: "job",
      }]);
      ledger.close();
      ledger = undefined;
      raw = new DatabaseSync(dbPath);
      raw.exec(`
        INSERT INTO pending_transaction_observations (
          id, household_id, account_id, transaction_date_iso, amount_minor, merchant_raw,
          source_row_index, source_type, status, source_status
        ) VALUES ('pending', 'hh', 'acc', '2026-05-02', -1800, 'Ruter', 2, 'csv', 'reserved', 'Reservert');
        INSERT INTO merchant_correction_provenance (
          id, source_transaction_id, merchant_alias, category_id, corrected_at_iso
        ) VALUES ('correction', 'tx', 'kiwi', 'groceries', '2026-05-01T12:00:00Z');
        INSERT INTO same_merchant_propagation_operations (
          id, source_transaction_id, merchant_alias, category_id, applied_at_iso
        ) VALUES ('propagation', 'tx', 'kiwi', 'groceries', '2026-05-01T12:00:00Z');
        INSERT INTO same_merchant_propagation_changes (
          operation_id, transaction_id, before_category_id, after_category_id
        ) VALUES ('propagation', 'tx', NULL, 'groceries');
        INSERT INTO backup_snapshots (
          snapshot_path, kind, version, household_name, created_at_iso, saved_at_iso,
          account_count, transaction_count, content_hash_sha256
        ) VALUES ('synthetic-backup.json', 'backup', '3', 'Synthetic', '2026-05-01T00:00:00Z',
          '2026-05-01T00:00:00Z', 1, 1, '0000000000000000000000000000000000000000000000000000000000000000');
      `);
      const categorization: CategorizationDecision = {
        status: "categorized", categoryId: "groceries", confidence: 0.95,
        confidenceLevel: "high", requiresReview: false, matchingRules: [],
      };
      raw.prepare("UPDATE transactions SET categorization_json = ? WHERE id = 'tx'")
        .run(JSON.stringify(categorization));
      raw.exec(`
        ALTER TABLE pending_transaction_observations DROP COLUMN reconciled_transaction_id;
        ALTER TABLE pending_transaction_observations DROP COLUMN reconciled_at_iso;
        ALTER TABLE merchant_correction_provenance DROP COLUMN actor;
        ALTER TABLE merchant_correction_provenance DROP COLUMN original_categorization_json;
        ALTER TABLE same_merchant_propagation_changes DROP COLUMN before_categorization_json;
        ALTER TABLE same_merchant_propagation_changes DROP COLUMN after_categorization_json;
        ALTER TABLE import_job_operations DROP COLUMN undo_available;
        ALTER TABLE backup_snapshots DROP COLUMN version;
      `);
      raw.close();
      raw = undefined;
      const original = readFileSync(dbPath);
      expect(() => createLocalLedgerDatabase({ dbPath })).toThrow(/incompatible|unsupported/i);
      expect(readFileSync(dbPath)).toEqual(original);
      raw = new DatabaseSync(dbPath);
      expect(raw.prepare("SELECT id, amount_minor FROM transactions").all())
        .toEqual([{ id: "tx", amount_minor: -2500 }]);
      expect(raw.prepare("SELECT id FROM merchant_correction_provenance").all())
        .toEqual([{ id: "correction" }]);
      expect(raw.prepare("SELECT id FROM pending_transaction_observations").all())
        .toEqual([{ id: "pending" }]);
      expect(raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
      expect(raw.prepare("PRAGMA integrity_check").get()).toMatchObject({ integrity_check: "ok" });
    } finally {
      raw?.close();
      ledger?.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("rejects incomplete registry and import columns without changing data", () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-schema-upgrade-"));
    const dbPath = join(directory, "ledger.sqlite");
    let ledger: ReturnType<typeof createLocalLedgerDatabase> | undefined;
    let raw: DatabaseSync | undefined;
    try {
      ledger = createLocalLedgerDatabase({ dbPath, seedData: {
        household: { id: "hh", name: "Synthetic", createdAtIso: "2026-01-01T00:00:00Z" },
        accounts: [{ id: "acc", householdId: "hh", name: "Current", currencyCode: "NOK" }],
        transactions: [{ id: "tx", householdId: "hh", accountId: "acc", amountMinor: -2500,
          bookedAtIso: "2026-05-01", merchantRaw: "Kiwi" }],
        importJobs: [{ id: "job", householdId: "hh", sourceName: "synthetic.csv",
          sourceType: "csv", startedAtIso: "2026-05-01T00:00:00Z" }],
        monthlyCategoryTargets: [],
        holdings: [{ id: "holding", householdId: "hh", label: "Fund", quantity: 1,
          costBasisMinor: 10000, currencyCode: "NOK", createdAtIso: "2026-01-01T00:00:00Z" }],
      } });
      ledger.close();
      ledger = undefined;
      raw = new DatabaseSync(dbPath);
      raw.exec(`
        ALTER TABLE investment_holdings DROP COLUMN revisions_json;
        ALTER TABLE holding_valuation_snapshots DROP COLUMN correction_json;
        ALTER TABLE property_valuation_snapshots DROP COLUMN correction_json;
        ALTER TABLE import_review_items DROP COLUMN source_evidence_json;
        ALTER TABLE import_jobs DROP COLUMN adapter_id;
        ALTER TABLE import_jobs DROP COLUMN candidate_count;
        ALTER TABLE import_jobs DROP COLUMN validation_failure_count;
        ALTER TABLE import_jobs DROP COLUMN provenance_json;
      `);
      raw.close();
      raw = undefined;
      const original = readFileSync(dbPath);
      expect(() => createLocalLedgerDatabase({ dbPath })).toThrow(/incompatible|unsupported/i);
      expect(readFileSync(dbPath)).toEqual(original);
      raw = new DatabaseSync(dbPath);
      expect(raw.prepare("SELECT booked_at_iso, booked_at_millis, amount_minor FROM transactions WHERE id = 'tx'").get())
        .toMatchObject({ booked_at_iso: "2026-05-01", booked_at_millis: 1777593600000, amount_minor: -2500 });
      expect(raw.prepare("SELECT id, cost_basis_minor FROM investment_holdings").all())
        .toEqual([{ id: "holding", cost_basis_minor: 10000 }]);
      expect(raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
      expect(raw.prepare("PRAGMA integrity_check").get()).toMatchObject({ integrity_check: "ok" });
    } finally {
      raw?.close();
      ledger?.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
