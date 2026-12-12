import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { Socket as DatagramSocket } from "node:dgram";
import dns from "node:dns";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { createBackupSnapshot } from "../../src/app/backup/createBackupSnapshot.js";
import { createLocalLedgerDatabase } from "../../src/app/backup/localLedgerSqlite.js";
import { restoreBackupSnapshot } from "../../src/app/backup/restoreBackupSnapshot.js";

describe("currency-scale database boundary", () => {
  it("reopens the previous amounts and undo history after a failed current-version restore", () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-currency-restore-failure-"));
    const dbPath = join(directory, "ledger.sqlite");
    const snapshotPath = join(directory, "backup.json");
    const transaction = {
      id: "yen-tx", householdId: "hh", accountId: "yen", bookedAtIso: "2026-05-01",
      amountMinor: -100, merchantRaw: "Synthetic JPY", currencyCode: "JPY",
      sourceType: "csv" as const, sourceReference: "row-1", importJobId: "yen-job",
    };
    const seedData = {
      household: { id: "hh", name: "Synthetic", createdAtIso: "2026-01-01T00:00:00Z" },
      accounts: [{ id: "yen", householdId: "hh", name: "Yen", currencyCode: "JPY" }],
      transactions: [transaction],
      importJobs: [{
        id: "yen-job", householdId: "hh", sourceType: "csv" as const,
        sourceName: "synthetic.csv", startedAtIso: "2026-05-03T00:00:00Z",
        provenance: { sourceIdentity: "synthetic-yen", accountId: "yen" },
      }],
      monthlyCategoryTargets: [],
      recoveryHistory: {
        merchantCorrections: [], transactionCategoryEdits: [], sameMerchantPropagations: [],
        importOperations: [{
          importJobId: "yen-job", accountId: "yen", candidateCount: 1, importedCount: 1,
          duplicateCount: 0, undoAvailable: true, undoRemovedCount: 0, undoRetainedCount: 0,
          transactionBaselines: [{
            transactionId: transaction.id,
            serializedTransaction: JSON.stringify({ ...transaction, categoryId: null, categoryAllocations: null }),
          }],
        }],
      },
    };
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(() => {
      throw new Error("Unexpected network request");
    });
    const connect = vi.spyOn(Socket.prototype, "connect").mockImplementation(() => {
      throw new Error("Unexpected network connection");
    });
    const send = vi.spyOn(DatagramSocket.prototype, "send").mockImplementation(() => {
      throw new Error("Unexpected datagram");
    });
    const lookup = vi.spyOn(dns, "lookup").mockImplementation(() => {
      throw new Error("Unexpected DNS lookup");
    });
    const resolveDns = vi.spyOn(dns, "resolve").mockImplementation(() => {
      throw new Error("Unexpected DNS resolution");
    });
    let ledger: ReturnType<typeof createLocalLedgerDatabase> | undefined;
    try {
      const database = createLocalLedgerDatabase({ dbPath, seedData });
      ledger = database;
      const before = database.loadLedgerSnapshotData();
      expect(before.recoveryHistory?.importOperations).toHaveLength(1);
      createBackupSnapshot({ ...before, outputPath: snapshotPath });
      const restored = restoreBackupSnapshot({ snapshotPath });
      const injector = new DatabaseSync(dbPath);
      try {
        injector.exec(`
          CREATE TRIGGER fail_restore_transaction BEFORE INSERT ON transactions
          BEGIN SELECT RAISE(ABORT, 'synthetic restore failure'); END
        `);
      } finally {
        injector.close();
      }
      expect(() => database.replaceLedgerSnapshotData(restored)).toThrow("synthetic restore failure");
      database.close();
      ledger = undefined;
      ledger = createLocalLedgerDatabase({ dbPath });
      expect(ledger.loadLedgerSnapshotData()).toEqual(before);
      expect(fetch).not.toHaveBeenCalled();
      expect(connect).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
      expect(lookup).not.toHaveBeenCalled();
      expect(resolveDns).not.toHaveBeenCalled();
    } finally {
      ledger?.close();
      fetch.mockRestore();
      connect.mockRestore();
      send.mockRestore();
      lookup.mockRestore();
      resolveDns.mockRestore();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("reopens and restores exact native amounts, provenance and undo history", () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-currency-roundtrip-"));
    const sourcePath = join(directory, "source.sqlite");
    const restoredPath = join(directory, "restored.sqlite");
    const snapshotPath = join(directory, "backup.json");
    const household = { id: "hh", name: "Synthetic", createdAtIso: "2026-01-01T00:00:00Z" };
    const transactions = [
      { id: "yen-tx", householdId: "hh", accountId: "yen", bookedAtIso: "2026-05-01",
        amountMinor: -100, merchantRaw: "Synthetic JPY", currencyCode: "JPY",
        sourceType: "csv" as const, sourceReference: "row-1", importJobId: "yen-job" },
      { id: "dinar-tx", householdId: "hh", accountId: "dinar", bookedAtIso: "2026-05-02",
        amountMinor: -1234, merchantRaw: "Synthetic KWD", currencyCode: "KWD",
        sourceType: "csv" as const, sourceReference: "row-2", importJobId: "dinar-job" },
    ];
    const seedData = {
      household,
      accounts: [
        { id: "yen", householdId: "hh", name: "JPY", currencyCode: "JPY" },
        { id: "dinar", householdId: "hh", name: "KWD", currencyCode: "KWD" },
      ],
      transactions,
      importJobs: transactions.map(transaction => ({
        id: transaction.importJobId, householdId: "hh", sourceType: "csv" as const,
        sourceName: "synthetic.csv", startedAtIso: "2026-05-03T00:00:00Z",
        provenance: { sourceIdentity: `synthetic-${transaction.accountId}`, accountId: transaction.accountId },
      })),
      monthlyCategoryTargets: [],
      recoveryHistory: {
        merchantCorrections: [], transactionCategoryEdits: [], sameMerchantPropagations: [],
        importOperations: transactions.map(transaction => ({
          importJobId: transaction.importJobId, accountId: transaction.accountId, candidateCount: 1, importedCount: 1,
          duplicateCount: 0, undoAvailable: true, undoRemovedCount: 0, undoRetainedCount: 0,
          transactionBaselines: [{
            transactionId: transaction.id,
            serializedTransaction: JSON.stringify({ ...transaction, categoryId: null, categoryAllocations: null }),
          }],
        })),
      },
    };
    let source: ReturnType<typeof createLocalLedgerDatabase> | undefined;
    let restored: ReturnType<typeof createLocalLedgerDatabase> | undefined;
    try {
      source = createLocalLedgerDatabase({ dbPath: sourcePath, seedData });
      source.close();
      source = createLocalLedgerDatabase({ dbPath: sourcePath });
      const before = source.loadLedgerSnapshotData();
      expect(before.transactions).toEqual(expect.arrayContaining(transactions));
      createBackupSnapshot({ ...before, outputPath: snapshotPath });
      const snapshot = JSON.parse(readFileSync(snapshotPath, "utf8")) as { metadata: { version: string } };
      expect(snapshot.metadata.version).toBe("29");
      const recovered = restoreBackupSnapshot({ snapshotPath });
      restored = createLocalLedgerDatabase({ dbPath: restoredPath });
      restored.replaceLedgerSnapshotData(recovered);
      restored.close();
      restored = createLocalLedgerDatabase({ dbPath: restoredPath });
      const after = restored.loadLedgerSnapshotData();
      expect(after.transactions).toEqual(before.transactions);
      expect(after.importJobs).toEqual(before.importJobs);
      expect(after.recoveryHistory).toEqual(before.recoveryHistory);
    } finally {
      source?.close();
      restored?.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("rejects an existing unmarked database without changing its contents", () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-currency-boundary-"));
    const dbPath = join(directory, "ledger.sqlite");
    const oldDatabase = new DatabaseSync(dbPath);
    oldDatabase.exec("CREATE TABLE old_data (value TEXT); INSERT INTO old_data VALUES ('synthetic');");
    oldDatabase.close();
    const original = readFileSync(dbPath);
    let ledger: ReturnType<typeof createLocalLedgerDatabase> | undefined;

    try {
      expect(() => {
        ledger = createLocalLedgerDatabase({ dbPath });
      }).toThrow(/incompatible|unsupported/i);
      expect(readFileSync(dbPath)).toEqual(original);
    } finally {
      ledger?.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("rejects a marked database with an incomplete schema without repairing it", () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-currency-incomplete-"));
    const dbPath = join(directory, "ledger.sqlite");
    const ledger = createLocalLedgerDatabase({ dbPath });
    ledger.close();
    const database = new DatabaseSync(dbPath);
    database.exec("DROP TABLE transactions");
    database.close();
    const original = readFileSync(dbPath);
    let reopened: ReturnType<typeof createLocalLedgerDatabase> | undefined;

    try {
      expect(() => {
        reopened = createLocalLedgerDatabase({ dbPath });
      }).toThrow(/incompatible|incomplete/i);
      expect(readFileSync(dbPath)).toEqual(original);
    } finally {
      reopened?.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("leaves a schema interrupted before its format marker untouched", () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-currency-interrupted-"));
    const dbPath = join(directory, "ledger.sqlite");
    const ledger = createLocalLedgerDatabase({ dbPath });
    ledger.close();
    const interrupted = new DatabaseSync(dbPath);
    interrupted.exec("DROP TABLE ledger_format; PRAGMA application_id = 0; PRAGMA user_version = 0;");
    interrupted.close();
    const original = readFileSync(dbPath);
    try {
      expect(() => createLocalLedgerDatabase({ dbPath })).toThrow(/incompatible|unsupported/i);
      expect(readFileSync(dbPath)).toEqual(original);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("preserves one usable ledger when two processes compete to create it", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-currency-competing-"));
    const dbPath = join(directory, "ledger.sqlite");
    const moduleUrl = pathToFileURL(resolve("src", "app", "backup", "localLedgerSqlite.ts")).href;
    const script = `
      process.stdout.write("ready\\n");
      process.stdin.once("data", async () => {
        try {
          const { createLocalLedgerDatabase } = await import(process.env.LEDGER_MODULE);
          const ledger = createLocalLedgerDatabase({ dbPath: process.env.LEDGER_PATH });
          ledger.close();
          process.stdout.write("created\\n");
        } catch (error) {
          process.stdout.write("rejected: " + error.message + "\\n");
        }
      });
    `;
    const children = Array.from({ length: 2 }, () => spawn(process.execPath, [
      "--import", "tsx", "--input-type=module", "-e", script,
    ], {
      env: { ...process.env, NODE_ENV: "test", LEDGER_MODULE: moduleUrl, LEDGER_PATH: dbPath },
      stdio: ["pipe", "pipe", "pipe"],
    }));
    try {
      const results = children.map(child => new Promise<string>((resolveResult, reject) => {
        let output = "";
        let errors = "";
        child.stdout.setEncoding("utf8");
        child.stderr.setEncoding("utf8");
        child.stdout.on("data", chunk => { output += chunk; });
        child.stderr.on("data", chunk => { errors += chunk; });
        child.on("error", reject);
        child.on("exit", code => {
          if (code !== 0) reject(new Error(`Creation process failed (${code}): ${errors}`));
          else resolveResult(output);
        });
      }));
      await Promise.all(children.map(child => new Promise<void>((ready, reject) => {
        child.stdout.once("data", () => ready());
        child.once("error", reject);
        child.once("exit", code => reject(new Error(`Process exited before ready: ${code}`)));
      })));
      for (const child of children) child.stdin.end("start");
      const outputs = await Promise.all(results);
      expect(outputs).toEqual(expect.arrayContaining([expect.stringContaining("created")]));
      for (const output of outputs) {
        expect(output).toMatch(/created|rejected:.*(incompatible|locked|busy)/i);
      }
      const reopened = createLocalLedgerDatabase({ dbPath });
      reopened.close();
    } finally {
      for (const child of children) {
        if (child.exitCode === null) child.kill();
      }
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it.each(["empty", "corrupt"])("rejects an existing %s file without replacing it", kind => {
    const directory = mkdtempSync(join(tmpdir(), "budget-currency-invalid-file-"));
    const dbPath = join(directory, "ledger.sqlite");
    writeFileSync(dbPath, kind === "empty" ? "" : "synthetic corrupt database");
    const original = readFileSync(dbPath);
    try {
      expect(() => createLocalLedgerDatabase({ dbPath })).toThrow(/incompatible|unsupported/i);
      expect(readFileSync(dbPath)).toEqual(original);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("reopens a valid database whose committed state is in a live WAL", () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-currency-wal-"));
    const dbPath = join(directory, "ledger.sqlite");
    const created = createLocalLedgerDatabase({ dbPath });
    created.close();
    const writer = new DatabaseSync(dbPath);
    writer.exec("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;");
    writer.exec("INSERT INTO households (id, name, created_at_iso) VALUES ('wal-hh', 'WAL household', '2026-01-01T00:00:00Z')");
    let reopened: ReturnType<typeof createLocalLedgerDatabase> | undefined;
    try {
      reopened = createLocalLedgerDatabase({ dbPath });
      expect(reopened.loadRuntimeMetadata()?.household).toMatchObject({ id: "wal-hh", name: "WAL household" });
    } finally {
      reopened?.close();
      writer.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("rejects an incompatible WAL-backed database without changing its committed files", () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-currency-old-wal-"));
    const dbPath = join(directory, "ledger.sqlite");
    const writer = new DatabaseSync(dbPath);
    writer.exec("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;");
    writer.exec("CREATE TABLE old_data (value TEXT); INSERT INTO old_data VALUES ('synthetic')");
    const originalDatabase = readFileSync(dbPath);
    const originalWal = readFileSync(`${dbPath}-wal`);
    try {
      expect(() => createLocalLedgerDatabase({ dbPath })).toThrow(/incompatible|unsupported/i);
      expect(readFileSync(dbPath)).toEqual(originalDatabase);
      expect(readFileSync(`${dbPath}-wal`)).toEqual(originalWal);
      expect(writer.prepare("SELECT value FROM old_data").all()).toEqual([{ value: "synthetic" }]);
    } finally {
      writer.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("does not overwrite a valid database when initialization encounters a writer lock", () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-currency-locked-"));
    const dbPath = join(directory, "ledger.sqlite");
    const created = createLocalLedgerDatabase({ dbPath });
    created.close();
    try {
      const writer = new DatabaseSync(dbPath);
      writer.exec("BEGIN IMMEDIATE");
      const original = readFileSync(dbPath);
      let reopened: ReturnType<typeof createLocalLedgerDatabase> | undefined;
      try {
        expect(() => {
          reopened = createLocalLedgerDatabase({ dbPath });
        }).toThrow(/locked|busy/i);
        expect(readFileSync(dbPath)).toEqual(original);
      } finally {
        reopened?.close();
        writer.exec("ROLLBACK");
        writer.close();
      }
      const final = createLocalLedgerDatabase({ dbPath });
      final.close();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
