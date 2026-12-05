import { copyFileSync, mkdtempSync, readFileSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";
import { createLocalLedgerDatabase } from "../../src/app/backup/localLedgerSqlite.js";

const race = vi.hoisted(() => ({ beforeOpen: undefined as (() => void) | undefined }));

vi.mock("node:sqlite", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:sqlite")>();
  class RacingDatabaseSync extends actual.DatabaseSync {
    constructor(...args: ConstructorParameters<typeof actual.DatabaseSync>) {
      const beforeOpen = race.beforeOpen;
      race.beforeOpen = undefined;
      beforeOpen?.();
      super(...args);
    }
  }
  return { ...actual, DatabaseSync: RacingDatabaseSync };
});

it("does not initialize a different file substituted after first-creation reservation", () => {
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
      unlinkSync(targetPath);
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
