import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildBackupSnapshot,
  createBackupSnapshot,
} from "../../src/app/backup/createBackupSnapshot.js";
import { createLocalLedgerDatabase } from "../../src/app/backup/localLedgerSqlite.js";
import { restoreBackupSnapshot } from "../../src/app/backup/restoreBackupSnapshot.js";
import { createLoanRegistry } from "../../src/app/loanRegistry.js";
import { exportLoanHistoryToFile } from "../../src/app/exportLoanHistory.js";
import { createPropertyRegistry } from "../../src/app/propertyRegistry.js";
import { SNAPSHOT_VERSION } from "../../src/domain/backup/snapshotContract.js";
import type { SourceOnlyLoanRecord } from "../../src/domain/types.js";

const HOUSEHOLD = {
  id: "household-loan-test",
  name: "Synthetic household",
  createdAtIso: "2026-01-01T00:00:00.000Z",
};

function openLedger(dbPath: string) {
  return createLocalLedgerDatabase({
    dbPath,
    seedData: {
      household: HOUSEHOLD,
      accounts: [{ id: "account-nok", householdId: HOUSEHOLD.id, name: "Current", currencyCode: "NOK" }],
      transactions: [],
      importJobs: [],
      monthlyCategoryTargets: [],
    },
  });
}

describe("loan registry persistence and backup", () => {
  it("keeps source-only loan creation out of the generic registry API", () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-source-only-api-"));
    const databasePath = join(directory, "ledger.sqlite");
    const database = openLedger(databasePath);

    try {
      expect(createLoanRegistry(database)).not.toHaveProperty("createSourceOnly");
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("persists and restores a source-only loan without invented terms or balances", () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-source-only-loan-"));
    const sourcePath = join(directory, "source.sqlite");
    const restoredPath = join(directory, "restored.sqlite");
    const snapshotPath = join(directory, "backup.json");
    const source = openLedger(sourcePath);
    const restored = openLedger(restoredPath);

    try {
      const loans = createLoanRegistry(source);
      const loan: SourceOnlyLoanRecord = {
        id: "source-only-loan-1",
        householdId: HOUSEHOLD.id,
        label: "Rogaland mortgage",
        currencyCode: "NOK",
        createdAtIso: "2026-11-21T12:00:00.000Z",
        responsibilityShareBasisPoints: 10_000,
        recordStatus: "source-only",
      };
      source.createSourceOnlyLoanRecord(loan);

      expect(loan).toEqual({
        id: "source-only-loan-1",
        householdId: HOUSEHOLD.id,
        label: "Rogaland mortgage",
        currencyCode: "NOK",
        createdAtIso: "2026-11-21T12:00:00.000Z",
        responsibilityShareBasisPoints: 10_000,
        recordStatus: "source-only",
      });

      expect("principalMinor" in loan).toBe(false);
      expect(loans.list()).toEqual([]);
      expect(loans.listSourceOnly()).toEqual([{ ...loan, balances: [] }]);

      createBackupSnapshot({
        ...source.loadLedgerSnapshotData(),
        outputPath: snapshotPath,
        createdAtIso: "2026-11-21T12:01:00.000Z",
      });
      const snapshot = restoreBackupSnapshot({ snapshotPath });
      expect(snapshot.sourceOnlyLoanRecords).toEqual([loan]);
      expect(snapshot.loanBalanceSnapshots).toEqual([]);
      restored.replaceLedgerSnapshotData(snapshot);
      expect(createLoanRegistry(restored).listSourceOnly()).toEqual([{ ...loan, balances: [] }]);
    } finally {
      source.close();
      restored.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("preserves an actual balance on an incomplete loan through backup and export", () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-source-only-balance-"));
    const snapshotPath = join(directory, "backup.json");
    const exportPath = join(directory, "loan-history.json");
    const source = openLedger(join(directory, "source.sqlite"));
    const restored = openLedger(join(directory, "restored.sqlite"));
    try {
      source.createSourceOnlyLoanRecord({
        id: "incomplete-loan",
        householdId: HOUSEHOLD.id,
        label: "Rogaland mortgage",
        currencyCode: "NOK",
        createdAtIso: "2026-11-21T12:00:00.000Z",
        responsibilityShareBasisPoints: 10_000,
        recordStatus: "source-only",
      });
      const loans = createLoanRegistry(source, {
        createId: () => "actual-balance",
        now: () => new Date("2026-11-23T12:00:00.000Z"),
      });
      const balance = loans.appendBalance({
        loanId: "incomplete-loan",
        effectiveDateIso: "2026-11-22",
        amountMinor: 12_500_000,
      });
      expect(balance).toMatchObject({
        loanId: "incomplete-loan",
        effectiveDateIso: "2026-11-22",
        amountMinor: 12_500_000,
        currencyCode: "NOK",
      });
      createBackupSnapshot({
        ...source.loadLedgerSnapshotData(),
        outputPath: snapshotPath,
        createdAtIso: "2026-11-23T12:01:00.000Z",
      });
      const currentSnapshot = JSON.parse(readFileSync(snapshotPath, "utf8")) as {
        metadata: { version: string };
        loanBalanceSnapshots: unknown[];
      };
      const legacySnapshotPath = join(directory, "legacy-backup.json");
      writeFileSync(legacySnapshotPath, JSON.stringify({
        ...currentSnapshot,
        metadata: { ...currentSnapshot.metadata, version: "27" },
        loanBalanceSnapshots: [],
      }));
      const legacyRestored = restoreBackupSnapshot({ snapshotPath: legacySnapshotPath });
      expect(legacyRestored.sourceOnlyLoanRecords).toHaveLength(1);
      expect(legacyRestored.categories).toEqual(source.loadLedgerSnapshotData().categories);
      expect(legacyRestored.recoveryHistory).toEqual(source.loadLedgerSnapshotData().recoveryHistory);
      writeFileSync(legacySnapshotPath, JSON.stringify({
        ...currentSnapshot,
        metadata: { ...currentSnapshot.metadata, version: "27" },
      }));
      expect(() => restoreBackupSnapshot({ snapshotPath: legacySnapshotPath }))
        .toThrow("loan balance snapshots");
      restored.replaceLedgerSnapshotData(restoreBackupSnapshot({ snapshotPath }));
      expect(restored.listLoanBalanceSnapshots("incomplete-loan")).toEqual([balance]);
      expect(createLoanRegistry(restored).listSourceOnly()[0]?.balances).toEqual([balance]);
      expect(createLoanRegistry(restored).list()).toEqual([]);
      expect(createLoanRegistry(restored).listSourceOnly()[0]).not.toHaveProperty("principalMinor");
      exportLoanHistoryToFile(restored, exportPath);
      expect(JSON.parse(readFileSync(exportPath, "utf8"))).toMatchObject({
        loanBalanceSnapshots: [balance],
      });
    } finally {
      source.close();
      restored.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("keeps complete and source-only loan IDs globally unique", () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-loan-id-collision-"));
    const databasePath = join(directory, "ledger.sqlite");
    const database = openLedger(databasePath);
    const registry = createLoanRegistry(database, {
      createId: () => "shared-loan-id",
      now: () => new Date("2026-11-21T12:00:00.000Z"),
    });

    try {
      registry.create({
        label: "Existing mortgage",
        principalMinor: 10_000_000,
        annualInterestRateBasisPoints: 500,
        termMonths: 120,
        paymentAmountMinor: 100_000,
        paymentFrequency: "monthly",
        currencyCode: "NOK",
      });

      const sourceOnlyLoan: SourceOnlyLoanRecord = {
        id: "shared-loan-id",
        householdId: HOUSEHOLD.id,
        label: "Imported source-only mortgage",
        currencyCode: "NOK",
        createdAtIso: "2026-11-21T12:00:00.000Z",
        responsibilityShareBasisPoints: 10_000,
        recordStatus: "source-only",
      };
      expect(() => database.createSourceOnlyLoanRecord(sourceOnlyLoan))
        .toThrow("Loan ID is already in use.");
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("rejects source-only backup entries containing fabricated loan terms", () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-source-only-invalid-backup-"));
    const sourcePath = join(directory, "source.sqlite");
    const snapshotPath = join(directory, "backup.json");
    const invalidSnapshotPath = join(directory, "invalid-backup.json");
    const source = openLedger(sourcePath);

    try {
      const sourceOnlyLoan: SourceOnlyLoanRecord = {
        id: "source-only-loan-1",
        householdId: HOUSEHOLD.id,
        label: "Rogaland mortgage",
        currencyCode: "NOK",
        createdAtIso: "2026-11-21T12:00:00.000Z",
        responsibilityShareBasisPoints: 10_000,
        recordStatus: "source-only",
      };
      source.createSourceOnlyLoanRecord(sourceOnlyLoan);
      createBackupSnapshot({
        ...source.loadLedgerSnapshotData(),
        outputPath: snapshotPath,
        createdAtIso: "2026-11-21T12:01:00.000Z",
      });

      const invalidSnapshot = JSON.parse(readFileSync(snapshotPath, "utf8")) as Record<string, unknown>;
      const sourceOnlyRecords = invalidSnapshot["sourceOnlyLoanRecords"];
      if (!Array.isArray(sourceOnlyRecords) || typeof sourceOnlyRecords[0] !== "object" ||
          sourceOnlyRecords[0] === null) {
        throw new Error("Expected a source-only loan in the synthetic snapshot.");
      }
      (sourceOnlyRecords[0] as Record<string, unknown>)["principalMinor"] = 0;
      writeFileSync(invalidSnapshotPath, JSON.stringify(invalidSnapshot), "utf8");

      expect(() => restoreBackupSnapshot({ snapshotPath: invalidSnapshotPath }))
        .toThrow("source-only loan records");
    } finally {
      source.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("includes loan terms and dated balances in new backup snapshots", () => {
    const loan = {
      id: "loan-home",
      householdId: HOUSEHOLD.id,
      label: "Home mortgage",
      propertyId: "property-home",
      principalMinor: 300_000_000,
      annualInterestRateBasisPoints: 500,
      termMonths: 300,
      paymentAmountMinor: 1_750_000,
      paymentFrequency: "monthly" as const,
      currencyCode: "NOK",
      createdAtIso: "2026-10-01T08:00:00.000Z",
    };
    const balance = {
      id: "balance-home-1",
      loanId: loan.id,
      effectiveDateIso: "2026-10-01",
      amountMinor: 300_000_000,
      currencyCode: "NOK",
      recordedAtIso: "2026-10-02T09:00:00.000Z",
    };
    const data = {
      household: HOUSEHOLD,
      accounts: [],
      transactions: [],
      importJobs: [],
      monthlyCategoryTargets: [],
      loanRecords: [{ ...loan, responsibilityShareBasisPoints: 10_000 }],
      loanBalanceSnapshots: [balance],
      createdAtIso: "2026-10-03T09:00:00.000Z",
    };

    const snapshot = buildBackupSnapshot(data);

    expect(snapshot).toMatchObject({
      loanRecords: [loan],
      loanBalanceSnapshots: [balance],
      metadata: { version: SNAPSHOT_VERSION },
    });
  });

  it("persists linked and unsecured loans with append-only original-currency balances through restart and restore", () => {
      const directory = mkdtempSync(join(tmpdir(), "budget-loan-history-"));
      const sourcePath = join(directory, "source.sqlite");
      const restoredPath = join(directory, "restored.sqlite");
      const snapshotPath = join(directory, "backup.json");
      const propertyTimes = [
        "2026-09-01T08:00:00.000Z",
        "2026-09-02T09:00:00.000Z",
      ];
      let propertyTimeIndex = 0;
      const propertyDatabase = openLedger(sourcePath);
      let source = propertyDatabase;
      const restored = openLedger(restoredPath);
      const propertyRegistry = createPropertyRegistry(propertyDatabase, {
        createId: () => "property-home",
        now: () => new Date(propertyTimes[propertyTimeIndex++]!),
      });
      const home = propertyRegistry.create({ label: "Home" });
      propertyRegistry.appendValuation({
        propertyId: home.id,
        effectiveDateIso: "2026-09-01",
        amountMinor: 45_000_000,
        currencyCode: "NOK",
      });
      const propertyHistoryBeforeLoans = propertyRegistry.list();
      const recordedTimes = [
        "2026-10-01T08:00:00.000Z",
        "2026-10-02T09:00:00.000Z",
        "2026-11-02T09:00:00.000Z",
        "2026-11-03T10:00:00.000Z",
        "2026-11-04T10:00:00.000Z",
      ];
      let recordedTimeIndex = 0;
      let idIndex = 0;

      try {
        const loans = createLoanRegistry(source, {
          createId: () => `loan-entry-${++idIndex}`,
          now: () => new Date(recordedTimes[recordedTimeIndex++]!),
        });
        const mortgage = loans.create({
          label: "Home mortgage",
          principalMinor: 300_000_000,
          annualInterestRateBasisPoints: 500,
          termMonths: 300,
          paymentAmountMinor: 1_750_000,
          paymentFrequency: "monthly",
          currencyCode: "NOK",
          propertyId: home.id,
        });
        loans.appendBalance({
          loanId: mortgage.id,
          effectiveDateIso: "2026-10-01",
          amountMinor: 300_000_000,
        });
        loans.appendBalance({
          loanId: mortgage.id,
          effectiveDateIso: "2026-11-01",
          amountMinor: 299_500_000,
        });
        const personalLoan = loans.create({
          label: "Personal loan",
          principalMinor: 1_000_000,
          annualInterestRateBasisPoints: 400,
          termMonths: 36,
          paymentAmountMinor: 30_000,
          paymentFrequency: "monthly",
          currencyCode: "EUR",
        });
        loans.appendBalance({
          loanId: personalLoan.id,
          effectiveDateIso: "2026-11-01",
          amountMinor: 900_000,
        });
        const expectedLoans = [
          {
            ...mortgage,
            balances: [
              {
                id: "loan-entry-2",
                loanId: mortgage.id,
                effectiveDateIso: "2026-10-01",
                amountMinor: 300_000_000,
                currencyCode: "NOK",
                recordedAtIso: "2026-10-02T09:00:00.000Z",
              },
              {
                id: "loan-entry-3",
                loanId: mortgage.id,
                effectiveDateIso: "2026-11-01",
                amountMinor: 299_500_000,
                currencyCode: "NOK",
                recordedAtIso: "2026-11-02T09:00:00.000Z",
              },
            ],
          },
          {
            ...personalLoan,
            balances: [
              {
                id: "loan-entry-5",
                loanId: personalLoan.id,
                effectiveDateIso: "2026-11-01",
                amountMinor: 900_000,
                currencyCode: "EUR",
                recordedAtIso: "2026-11-04T10:00:00.000Z",
              },
            ],
          },
        ];

        expect(loans.list()).toEqual(expectedLoans);
        expect(source.listExchangeRates()).toEqual([]);
        expect(propertyRegistry.list()).toEqual(propertyHistoryBeforeLoans);

        source.close();
        source = openLedger(sourcePath);
        expect(createLoanRegistry(source).list()).toEqual(expectedLoans);
        expect(source.listExchangeRates()).toEqual([]);

        createBackupSnapshot({
          ...source.loadLedgerSnapshotData(),
          outputPath: snapshotPath,
          createdAtIso: "2026-11-05T10:00:00.000Z",
        });
        const snapshot = restoreBackupSnapshot({ snapshotPath });
        expect(snapshot.loanRecords).toEqual([
          {
            id: "loan-entry-1",
            householdId: HOUSEHOLD.id,
            label: "Home mortgage",
            propertyId: home.id,
            principalMinor: 300_000_000,
            annualInterestRateBasisPoints: 500,
            termMonths: 300,
            paymentAmountMinor: 1_750_000,
            paymentFrequency: "monthly",
            currencyCode: "NOK",
            createdAtIso: "2026-10-01T08:00:00.000Z",
            responsibilityShareBasisPoints: 10_000,
          },
          {
            id: "loan-entry-4",
            householdId: HOUSEHOLD.id,
            label: "Personal loan",
            principalMinor: 1_000_000,
            annualInterestRateBasisPoints: 400,
            termMonths: 36,
            paymentAmountMinor: 30_000,
            paymentFrequency: "monthly",
            currencyCode: "EUR",
            createdAtIso: "2026-11-03T10:00:00.000Z",
            responsibilityShareBasisPoints: 10_000,
          },
        ]);
        expect(snapshot.loanBalanceSnapshots).toEqual([
          ...expectedLoans[0]!.balances,
          ...expectedLoans[1]!.balances,
        ]);
        restored.replaceLedgerSnapshotData(snapshot);
        expect(createLoanRegistry(restored).list()).toEqual(expectedLoans);
        expect(createPropertyRegistry(restored).list()).toEqual(propertyHistoryBeforeLoans);
        expect(restored.listExchangeRates()).toEqual([]);
      } finally {
        source.close();
        restored.close();
        rmSync(directory, { recursive: true, force: true });
      }
    });

  it("rejects version-five snapshots without loan collections", () => {
      const directory = mkdtempSync(join(tmpdir(), "budget-loan-legacy-snapshot-"));
      const snapshotPath = join(directory, "version-five.json");

      try {
        const snapshot = JSON.parse(JSON.stringify(buildBackupSnapshot({
          household: HOUSEHOLD,
          accounts: [],
          transactions: [],
          importJobs: [],
          monthlyCategoryTargets: [],
          createdAtIso: "2026-10-03T09:00:00.000Z",
        }))) as Record<string, unknown>;
        const metadata = snapshot["metadata"] as Record<string, unknown>;
        metadata["version"] = "5";
        delete snapshot["loanRecords"];
        delete snapshot["loanBalanceSnapshots"];
        writeFileSync(snapshotPath, JSON.stringify(snapshot), "utf8");

        expect(() => restoreBackupSnapshot({ snapshotPath })).toThrow(/Unsupported snapshot version/);
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
  });
});
