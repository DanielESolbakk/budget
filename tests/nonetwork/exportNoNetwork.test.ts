import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createLocalLedgerDatabase } from "../../src/app/backup/localLedgerSqlite.js";
import { exportCsv, exportCsvToFile, exportLedgerCsvToFile } from "../../src/app/exportCsv.js";
import { exportLoanHistoryToFile } from "../../src/app/exportLoanHistory.js";
import { buildCsvOutput } from "../../src/domain/export/buildCsvRows.js";
import { loadRogalandBookedTransactions } from "../helpers/loadRogalandBookedTransactions.js";

const FIXTURE_PATH = "tests/fixtures/synthetic/rogaland-2026-05-synthetic.csv";

describe("export no-network verification", () => {
  const originalFetch = (globalThis as unknown as { fetch?: unknown }).fetch;

  afterEach(() => {
    (globalThis as unknown as { fetch?: unknown }).fetch = originalFetch;
  });

  it("exportCsv does not invoke fetch", () => {
    const transactions = loadRogalandBookedTransactions(FIXTURE_PATH);
    let fetchCalled = false;
    (globalThis as unknown as { fetch?: () => unknown }).fetch = () => {
      fetchCalled = true;
      throw new Error("Network access is not allowed in this test.");
    };

    const result = exportCsv({ transactions });

    expect(result.rowCount).toBeGreaterThan(0);
    expect(fetchCalled).toBe(false);
  });

  it("buildCsvOutput does not invoke fetch", () => {
    const transactions = loadRogalandBookedTransactions(FIXTURE_PATH);
    let fetchCalled = false;
    (globalThis as unknown as { fetch?: () => unknown }).fetch = () => {
      fetchCalled = true;
      throw new Error("Network access is not allowed in this test.");
    };

    const csvText = buildCsvOutput(transactions);

    expect(csvText.length).toBeGreaterThan(0);
    expect(fetchCalled).toBe(false);
  });

  it("exportCsv produces identical results on repeated offline calls (determinism)", () => {
    const transactions = loadRogalandBookedTransactions(FIXTURE_PATH);
    let fetchCalled = false;
    (globalThis as unknown as { fetch?: () => unknown }).fetch = () => {
      fetchCalled = true;
      throw new Error("Network access is not allowed in this test.");
    };

    const first = exportCsv({ transactions });
    const second = exportCsv({ transactions });

    expect(first.csvText).toBe(second.csvText);
    expect(first.rowCount).toBe(second.rowCount);
    expect(fetchCalled).toBe(false);
  });

  it("exportCsvToFile does not invoke fetch", () => {
    const transactions = loadRogalandBookedTransactions(FIXTURE_PATH);
    const tempDir = mkdtempSync(join(tmpdir(), "budget-export-no-network-"));
    const outputPath = join(tempDir, "export.csv");
    let fetchCalled = false;
    (globalThis as unknown as { fetch?: () => unknown }).fetch = () => {
      fetchCalled = true;
      throw new Error("Network access is not allowed in this test.");
    };

    try {
      const result = exportCsvToFile({ transactions, outputPath });
      expect(result.rowCount).toBeGreaterThan(0);
      expect(fetchCalled).toBe(false);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("exportLedgerCsvToFile does not invoke fetch", () => {
    const transactions = loadRogalandBookedTransactions(FIXTURE_PATH);
    const tempDir = mkdtempSync(join(tmpdir(), "budget-ledger-export-no-network-"));
    const outputPath = join(tempDir, "export.csv");
    let fetchCalled = false;
    (globalThis as unknown as { fetch?: () => unknown }).fetch = () => {
      fetchCalled = true;
      throw new Error("Network access is not allowed in this test.");
    };

    try {
      const result = exportLedgerCsvToFile({
        ledger: {
          loadLedgerSnapshotData: () => ({ transactions }),
        },
        outputPath,
      });

      expect(result.rowCount).toBeGreaterThan(0);
      expect(fetchCalled).toBe(false);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("exports loan history without network access", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "budget-loan-history-no-network-"));
    const database = createLocalLedgerDatabase({ dbPath: join(tempDir, "ledger.sqlite") });
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(() => {
      throw new Error("Network access is not allowed in this test.");
    });
    try {
      database.createInitialHouseholdAndAccount({
        householdName: "Synthetic household",
        accountName: "Current",
        currencyCode: "NOK",
      });
      expect(exportLoanHistoryToFile(database, join(tempDir, "loan-history.json")))
        .toMatchObject({ loanCount: 0 });
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      fetch.mockRestore();
      database.close();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
