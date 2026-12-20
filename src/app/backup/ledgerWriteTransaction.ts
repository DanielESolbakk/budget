import type { DatabaseSync } from "node:sqlite";

const activeAtomicWrites = new WeakSet<DatabaseSync>();

export function runAtomicLedgerWrite<T>(db: DatabaseSync, write: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  activeAtomicWrites.add(db);
  try {
    const result = write();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  } finally {
    activeAtomicWrites.delete(db);
  }
}

export function beginLedgerWrite(db: DatabaseSync, mode: "deferred" | "immediate"): boolean {
  const nested = activeAtomicWrites.has(db);
  db.exec(nested ? "SAVEPOINT ledger_write" : mode === "immediate" ? "BEGIN IMMEDIATE" : "BEGIN");
  return nested;
}

export function finishLedgerWrite(db: DatabaseSync, nested: boolean): void {
  db.exec(nested ? "RELEASE SAVEPOINT ledger_write" : "COMMIT");
}

export function rollbackLedgerWrite(db: DatabaseSync, nested: boolean): void {
  db.exec(nested ? "ROLLBACK TO SAVEPOINT ledger_write; RELEASE SAVEPOINT ledger_write" : "ROLLBACK");
}
