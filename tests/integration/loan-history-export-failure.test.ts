import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { createLocalLedgerDatabase } from "../../src/app/backup/localLedgerSqlite.js";
import { exportLoanHistoryToFile } from "../../src/app/exportLoanHistory.js";

const fault = vi.hoisted(() => ({ failNextWrite: false, changeDestination: "" }));

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    writeFileSync: (...args: Parameters<typeof actual.writeFileSync>) => {
      if (fault.failNextWrite && typeof args[0] === "number") {
        fault.failNextWrite = false;
        actual.writeSync(args[0], "partial replacement");
        throw new Error("Synthetic replacement write failure");
      }
      const result = actual.writeFileSync(...args);
      if (fault.changeDestination !== "" && typeof args[0] === "number") {
        const path = fault.changeDestination;
        fault.changeDestination = "";
        actual.writeFileSync(path, "changed by another operation", "utf8");
      }
      return result;
    },
  };
});

describe("loan history export replacement", () => {
  it("preserves the previous export when a replacement write fails partway through", () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-loan-export-failure-"));
    const outputPath = join(directory, "history.json");
    const database = createLocalLedgerDatabase({ dbPath: join(directory, "ledger.sqlite") });
    try {
      database.createInitialHouseholdAndAccount({
        householdName: "Synthetic household", accountName: "Current", currencyCode: "NOK",
      });
      writeFileSync(outputPath, "previous complete export", "utf8");
      const confirmation = exportLoanHistoryToFile(database, outputPath);
      if (!("destinationExists" in confirmation)) throw new Error("Expected an overwrite confirmation.");
      fault.failNextWrite = true;
      expect(() => exportLoanHistoryToFile(database, outputPath, confirmation.fileIdentity))
        .toThrow(/replacement write failure/i);
      expect(readFileSync(outputPath, "utf8")).toBe("previous complete export");
      expect(readdirSync(directory).filter((name) => name.startsWith(".history.json."))).toEqual([]);
    } finally {
      fault.failNextWrite = false;
      fault.changeDestination = "";
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("does not replace a destination changed while the replacement is being staged", () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-loan-export-stale-"));
    const outputPath = join(directory, "history.json");
    const database = createLocalLedgerDatabase({ dbPath: join(directory, "ledger.sqlite") });
    try {
      database.createInitialHouseholdAndAccount({
        householdName: "Synthetic household", accountName: "Current", currencyCode: "NOK",
      });
      writeFileSync(outputPath, "previous complete export", "utf8");
      const confirmation = exportLoanHistoryToFile(database, outputPath);
      if (!("destinationExists" in confirmation)) throw new Error("Expected an overwrite confirmation.");
      fault.changeDestination = outputPath;
      expect(() => exportLoanHistoryToFile(database, outputPath, confirmation.fileIdentity))
        .toThrow(/destination changed/i);
      expect(readFileSync(outputPath, "utf8")).toBe("changed by another operation");
      expect(readdirSync(directory).filter((name) => name.startsWith(".history.json."))).toEqual([]);
    } finally {
      fault.changeDestination = "";
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("does not replace an export while another ledger connection holds the write lock", () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-loan-export-concurrent-"));
    const databasePath = join(directory, "ledger.sqlite");
    const outputPath = join(directory, "history.json");
    const database = createLocalLedgerDatabase({ dbPath: databasePath });
    const competingProcess = new DatabaseSync(databasePath);
    let lockAcquired = false;
    try {
      database.createInitialHouseholdAndAccount({
        householdName: "Synthetic household", accountName: "Current", currencyCode: "NOK",
      });
      writeFileSync(outputPath, "previous complete export", "utf8");
      const confirmation = exportLoanHistoryToFile(database, outputPath);
      if (!("destinationExists" in confirmation)) throw new Error("Expected an overwrite confirmation.");
      competingProcess.exec("BEGIN IMMEDIATE");
      lockAcquired = true;
      expect(() => exportLoanHistoryToFile(database, outputPath, confirmation.fileIdentity))
        .toThrow(/locked|busy/i);
      expect(readFileSync(outputPath, "utf8")).toBe("previous complete export");
    } finally {
      try {
        if (lockAcquired) competingProcess.exec("ROLLBACK");
      } finally {
        competingProcess.close();
        database.close();
        rmSync(directory, { recursive: true, force: true });
      }
    }
  });
});
