import { appendFileSync, copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";
import { createLocalLedgerDatabase } from "../../src/app/backup/localLedgerSqlite.js";

const race = vi.hoisted(() => ({ beforeOpen: undefined as ((path: string) => void) | undefined }));

vi.mock("node:sqlite", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:sqlite")>();
  class RacingDatabaseSync extends actual.DatabaseSync {
    constructor(...args: ConstructorParameters<typeof actual.DatabaseSync>) {
      const beforeOpen = race.beforeOpen;
      race.beforeOpen = undefined;
      if (beforeOpen !== undefined) {
        if (typeof args[0] !== "string") throw new Error("Expected a SQLite path");
        beforeOpen(args[0]);
      }
      super(...args);
    }
  }
  return { ...actual, DatabaseSync: RacingDatabaseSync };
});

it("does not initialize a different file placed at the target during first creation", () => {
  const directory = mkdtempSync(join(tmpdir(), "budget-currency-path-race-"));
  const sourcePath = join(directory, "existing.sqlite");
  const targetPath = join(directory, "ledger.sqlite");
  const existing = new DatabaseSync(sourcePath);
  existing.exec("CREATE TABLE old_data (value TEXT); INSERT INTO old_data VALUES ('synthetic')");
  existing.close();
  const original = readFileSync(sourcePath);
  let ledger: ReturnType<typeof createLocalLedgerDatabase> | undefined;
  try {
    race.beforeOpen = () => {
      copyFileSync(sourcePath, targetPath);
    };
    expect(() => { ledger = createLocalLedgerDatabase({ dbPath: targetPath }); }).toThrow(/incompatible|replaced/i);
    expect(readFileSync(targetPath)).toEqual(original);
  } finally {
    race.beforeOpen = undefined;
    ledger?.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("does not initialize or remove a different file substituted after reservation", () => {
  const directory = mkdtempSync(join(tmpdir(), "budget-currency-reservation-race-"));
  const sourcePath = join(directory, "existing.sqlite");
  const targetPath = join(directory, "ledger.sqlite");
  const existing = new DatabaseSync(sourcePath);
  existing.exec("CREATE TABLE old_data (value TEXT); INSERT INTO old_data VALUES ('synthetic')");
  existing.close();
  const original = readFileSync(sourcePath);
  let substitutedPath = "";
  let ledger: ReturnType<typeof createLocalLedgerDatabase> | undefined;
  try {
    race.beforeOpen = (path) => {
      substitutedPath = path;
      unlinkSync(path);
      copyFileSync(sourcePath, path);
    };
    expect(() => { ledger = createLocalLedgerDatabase({ dbPath: targetPath }); }).toThrow(/incompatible|replaced/i);
    expect(existsSync(targetPath)).toBe(false);
    expect(readFileSync(substitutedPath)).toEqual(original);
  } finally {
    race.beforeOpen = undefined;
    ledger?.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("allows a fresh start after interruption before a new ledger is initialized", () => {
  const directory = mkdtempSync(join(tmpdir(), "budget-ledger-interrupted-"));
  const targetPath = join(directory, "ledger.sqlite");
  let ledger: ReturnType<typeof createLocalLedgerDatabase> | undefined;
  try {
    race.beforeOpen = () => {
      expect(existsSync(targetPath)).toBe(false);
      throw new Error("Synthetic startup interruption");
    };
    expect(() => createLocalLedgerDatabase({ dbPath: targetPath }))
      .toThrow("Synthetic startup interruption");
    expect(existsSync(targetPath)).toBe(false);
    ledger = createLocalLedgerDatabase({ dbPath: targetPath });
    expect(ledger.loadRuntimeMetadata()).toBeNull();
  } finally {
    race.beforeOpen = undefined;
    ledger?.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

function interruptCategoryUpdate(dbPath: string): void {
  execFileSync(process.execPath, ["-e", `
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(process.argv[1]);
    db.exec("PRAGMA cache_size=5; BEGIN IMMEDIATE");
    db.prepare("UPDATE categories SET label = label || ?").run("y".repeat(4096));
    process.exit(0);
  `, dbPath]);
  const journal = readFileSync(`${dbPath}-journal`);
  expect(journal.subarray(0, 8).some((byte) => byte !== 0)).toBe(true);
}

it("recovers a compatible published ledger after an interrupted transaction spills to disk", () => {
  const directory = mkdtempSync(join(tmpdir(), "budget-ledger-hot-journal-"));
  const dbPath = join(directory, "ledger.sqlite");
  let ledger: ReturnType<typeof createLocalLedgerDatabase> | undefined;
  try {
    ledger = createLocalLedgerDatabase({ dbPath, seedData: {
      household: { id: "hh", name: "Synthetic", createdAtIso: "2026-01-01T00:00:00Z" },
      accounts: [{ id: "acc", householdId: "hh", name: "Current", currencyCode: "NOK" }],
      transactions: [], importJobs: [], monthlyCategoryTargets: [],
    } });
    ledger.close();
    ledger = undefined;
    const raw = new DatabaseSync(dbPath);
    raw.exec("BEGIN IMMEDIATE");
    const insert = raw.prepare(`INSERT INTO categories
      (id, household_id, label, normalized_label, created_at_iso, updated_at_iso)
      VALUES (?, 'hh', ?, ?, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`);
    for (let i = 0; i < 1200; i++) insert.run(`audit-${i}`, "x".repeat(1024), `audit-${i}`);
    raw.exec("COMMIT");
    raw.close();

    interruptCategoryUpdate(dbPath);
    ledger = createLocalLedgerDatabase({ dbPath });
    expect(ledger.listCategories("hh").find((category) => category.id === "audit-0")?.label)
      .toBe("x".repeat(1024));
  } finally {
    ledger?.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("leaves an unsupported database and its hot journal unchanged", () => {
  const directory = mkdtempSync(join(tmpdir(), "budget-unsupported-hot-journal-"));
  const dbPath = join(directory, "ledger.sqlite");
  try {
    const raw = new DatabaseSync(dbPath);
    raw.exec("CREATE TABLE categories (label TEXT); BEGIN IMMEDIATE");
    const insert = raw.prepare("INSERT INTO categories VALUES (?)");
    for (let i = 0; i < 1200; i++) insert.run("x".repeat(1024));
    raw.exec("COMMIT");
    raw.close();
    interruptCategoryUpdate(dbPath);
    const before = readFileSync(dbPath);
    const journalBefore = readFileSync(`${dbPath}-journal`);
    expect(() => createLocalLedgerDatabase({ dbPath })).toThrow();
    expect(readFileSync(dbPath).equals(before)).toBe(true);
    expect(readFileSync(`${dbPath}-journal`).equals(journalBefore)).toBe(true);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it("preserves the original hot journal when recovered household data is rejected", () => {
  const directory = mkdtempSync(join(tmpdir(), "budget-rejected-hot-snapshot-"));
  const dbPath = join(directory, "ledger.sqlite");
  try {
    const ledger = createLocalLedgerDatabase({ dbPath, seedData: {
      household: { id: "hh", name: "Synthetic", createdAtIso: "2026-01-01T00:00:00Z" },
      accounts: [{ id: "acc", householdId: "hh", name: "Current", currencyCode: "NOK" }],
      transactions: [], importJobs: [], monthlyCategoryTargets: [],
    } });
    ledger.close();
    const raw = new DatabaseSync(dbPath);
    raw.exec("BEGIN IMMEDIATE");
    const insert = raw.prepare(`INSERT INTO categories
      (id, household_id, label, normalized_label, created_at_iso, updated_at_iso)
      VALUES (?, 'hh', ?, ?, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`);
    for (let i = 0; i < 1200; i++) insert.run(`audit-${i}`, "x".repeat(1024), `audit-${i}`);
    raw.exec("COMMIT");
    raw.close();
    interruptCategoryUpdate(dbPath);
    const before = readFileSync(dbPath);
    const journalBefore = readFileSync(`${dbPath}-journal`);
    expect(() => createLocalLedgerDatabase({
      dbPath,
      assertExistingSnapshot: () => { throw new Error("Synthetic snapshot rejection"); },
    })).toThrow("Synthetic snapshot rejection");
    expect(readFileSync(dbPath).equals(before)).toBe(true);
    expect(readFileSync(`${dbPath}-journal`).equals(journalBefore)).toBe(true);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it("rejects a hot journal that refers to a super-journal without touching it", () => {
  const directory = mkdtempSync(join(tmpdir(), "budget-super-journal-"));
  const dbPath = join(directory, "ledger.sqlite");
  const superJournal = join(directory, "synthetic-super-journal");
  try {
    const raw = new DatabaseSync(dbPath);
    raw.exec("CREATE TABLE categories (label TEXT); BEGIN IMMEDIATE");
    const insert = raw.prepare("INSERT INTO categories VALUES (?)");
    for (let i = 0; i < 1200; i++) insert.run("x".repeat(1024));
    raw.exec("COMMIT");
    raw.close();
    interruptCategoryUpdate(dbPath);
    const name = Buffer.from(superJournal, "utf8");
    const suffix = Buffer.alloc(16);
    suffix.writeUInt32BE(name.length, 0);
    suffix.writeUInt32BE(name.reduce((sum, byte) => sum + byte, 0), 4);
    Buffer.from("d9d505f920a163d7", "hex").copy(suffix, 8);
    appendFileSync(`${dbPath}-journal`, Buffer.concat([name, suffix]));
    writeFileSync(superJournal, "synthetic\0");
    const before = readFileSync(dbPath);
    const journalBefore = readFileSync(`${dbPath}-journal`);
    expect(() => createLocalLedgerDatabase({ dbPath })).toThrow(/super-journal/i);
    expect(readFileSync(dbPath).equals(before)).toBe(true);
    expect(readFileSync(`${dbPath}-journal`).equals(journalBefore)).toBe(true);
    expect(readFileSync(superJournal, "utf8")).toBe("synthetic\0");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
