import {
  closeSync, fsyncSync, fstatSync, ftruncateSync, openSync, realpathSync, renameSync, statSync, unlinkSync,
  writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { basename, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { LocalLedgerDatabase } from "./backup/localLedgerContracts.js";

type LoanHistoryExportSource = Pick<LocalLedgerDatabase,
  | "databaseFilePath"
  | "loadRuntimeMetadata"
  | "listLoanRecords"
  | "listSourceOnlyLoanRecords"
  | "listLoanBalanceSnapshots"
  | "listLoanChangeEvents"
  | "listMortgageEvidenceVersions"
  | "listMortgageEvidenceLifecycleEvents"
  | "listMortgageManualTermCorrections"
  | "listMortgageBankLayoutMappings"
  | "listMortgagePaymentDecisions"
  | "listMortgageHistoricalPaymentDecisions"
>;

export interface LoanHistoryExportSummary {
  readonly outputPath: string;
  readonly loanCount: number;
}

export type LoanHistoryExportResult = LoanHistoryExportSummary | {
  readonly destinationExists: true;
  readonly outputPath: string;
  readonly fileIdentity: string;
};

function isMissingFile(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

function protectedPaths(databaseFilePath: string | null): string[] {
  return databaseFilePath === null ? [] : [
    databaseFilePath,
    `${databaseFilePath}-wal`,
    `${databaseFilePath}-shm`,
    `${databaseFilePath}-journal`,
  ];
}

function normalizedPath(value: string): string {
  const absolute = resolve(value);
  return process.platform === "win32" ? absolute.toLowerCase() : absolute;
}

function withLedgerReplacementLock<T>(databaseFilePath: string | null, operation: () => T): T {
  if (databaseFilePath === null) return operation();
  const lockDatabase = new DatabaseSync(databaseFilePath);
  let transactionStarted = false;
  try {
    lockDatabase.exec("BEGIN IMMEDIATE");
    transactionStarted = true;
    return operation();
  } finally {
    try {
      if (transactionStarted) lockDatabase.exec("ROLLBACK");
    } finally {
      lockDatabase.close();
    }
  }
}

function assertSafeDestination(fd: number, outputPath: string, databaseFilePath: string | null): void {
  const file = fstatSync(fd, { bigint: true });
  for (const [index, path] of protectedPaths(databaseFilePath).entries()) {
    if (normalizedPath(outputPath) === normalizedPath(path)) {
      throw new Error("The active database and its journal files cannot be overwritten.");
    }
    let protectedFile;
    try {
      protectedFile = statSync(path, { bigint: true });
    } catch (error) {
      if (index !== 0 && isMissingFile(error)) continue;
      throw error;
    }
    if (file.dev === protectedFile.dev && file.ino === protectedFile.ino) {
      throw new Error("The active database and its journal files cannot be overwritten.");
    }
  }
}

function fileIdentity(fd: number): string {
  const file = fstatSync(fd, { bigint: true });
  return `${file.dev}:${file.ino}:${file.size}:${file.mtimeNs}`;
}

function replaceExistingExport(
  outputPath: string,
  expectedFileIdentity: string,
  databaseFilePath: string | null,
  contents: string
): void {
  function verifiedDestination(): string {
    const fd = openSync(outputPath, "r");
    try {
      assertSafeDestination(fd, outputPath, databaseFilePath);
      if (fileIdentity(fd) !== expectedFileIdentity) {
        throw new Error("The destination changed after confirmation. Choose it again before replacing it.");
      }
      const target = realpathSync(outputPath);
      assertSafeDestination(fd, target, databaseFilePath);
      return target;
    } finally {
      closeSync(fd);
    }
  }

  const target = verifiedDestination();
  const temporaryPath = join(dirname(target), `.${basename(target)}.${randomUUID()}.tmp`);
  let temporaryExists = false;
  try {
    const fd = openSync(temporaryPath, "wx", 0o600);
    temporaryExists = true;
    try {
      writeFileSync(fd, contents, "utf8");
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    if (normalizedPath(verifiedDestination()) !== normalizedPath(target)) {
      throw new Error("The destination changed after confirmation. Choose it again before replacing it.");
    }
    renameSync(temporaryPath, target);
    temporaryExists = false;
  } finally {
    if (temporaryExists) unlinkSync(temporaryPath);
  }
}

export function exportLoanHistoryToFile(
  ledger: LoanHistoryExportSource,
  outputPath: string,
  expectedFileIdentity?: string
): LoanHistoryExportResult {
  const metadata = ledger.loadRuntimeMetadata();
  if (metadata === null) throw new Error("A household is required to export loan history.");
  const householdId = metadata.household.id;
  const loanRecords = ledger.listLoanRecords(householdId);
  const sourceOnlyLoanRecords = ledger.listSourceOnlyLoanRecords(householdId);
  const bundle = {
    format: "budget-loan-history",
    version: 1,
    loanRecords,
    sourceOnlyLoanRecords,
    loanBalanceSnapshots: [...loanRecords, ...sourceOnlyLoanRecords]
      .flatMap((loan) => ledger.listLoanBalanceSnapshots(loan.id)),
    loanChangeEvents: ledger.listLoanChangeEvents(householdId),
    mortgageEvidenceVersions: ledger.listMortgageEvidenceVersions(householdId),
    mortgageEvidenceLifecycleEvents: ledger.listMortgageEvidenceLifecycleEvents(householdId),
    mortgageManualTermCorrections: ledger.listMortgageManualTermCorrections(householdId),
    mortgageBankLayoutMappings: ledger.listMortgageBankLayoutMappings(householdId),
    mortgagePaymentDecisions: ledger.listMortgagePaymentDecisions(householdId),
    mortgageHistoricalPaymentDecisions: ledger.listMortgageHistoricalPaymentDecisions(householdId),
  };
  const protectedFilePaths = protectedPaths(ledger.databaseFilePath);
  if (protectedFilePaths.some((path) => normalizedPath(path) === normalizedPath(outputPath))) {
    throw new Error("The active database and its journal files cannot be overwritten.");
  }
  if (protectedFilePaths.length > 0) {
    const realDestination = normalizedPath(join(realpathSync(dirname(outputPath)), basename(outputPath)));
    if (protectedFilePaths.some((path) =>
      normalizedPath(join(realpathSync(dirname(path)), basename(path))) === realDestination
    )) {
      throw new Error("The active database and its journal files cannot be overwritten.");
    }
  }
  const contents = `${JSON.stringify(bundle, null, 2)}\n`;
  if (expectedFileIdentity !== undefined) {
    withLedgerReplacementLock(ledger.databaseFilePath, () =>
      replaceExistingExport(outputPath, expectedFileIdentity, ledger.databaseFilePath, contents)
    );
    return { outputPath, loanCount: loanRecords.length + sourceOnlyLoanRecords.length };
  }
  let fd: number;
  try {
    fd = openSync(outputPath, "wx", 0o600);
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
    const existingFd = openSync(outputPath, "r");
    try {
      assertSafeDestination(existingFd, outputPath, ledger.databaseFilePath);
      return { destinationExists: true, outputPath, fileIdentity: fileIdentity(existingFd) };
    } finally {
      closeSync(existingFd);
    }
  }
  try {
    assertSafeDestination(fd, outputPath, ledger.databaseFilePath);
    writeFileSync(fd, contents, "utf8");
    ftruncateSync(fd, Buffer.byteLength(contents));
  } finally {
    closeSync(fd);
  }
  return { outputPath, loanCount: loanRecords.length + sourceOnlyLoanRecords.length };
}
