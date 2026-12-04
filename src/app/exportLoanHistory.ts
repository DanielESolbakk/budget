import { closeSync, fstatSync, ftruncateSync, openSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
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
  | "listMortgageBankLayoutMappings"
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
    loanBalanceSnapshots: loanRecords.flatMap((loan) => ledger.listLoanBalanceSnapshots(loan.id)),
    loanChangeEvents: ledger.listLoanChangeEvents(householdId),
    mortgageEvidenceVersions: ledger.listMortgageEvidenceVersions(householdId),
    mortgageEvidenceLifecycleEvents: ledger.listMortgageEvidenceLifecycleEvents(householdId),
    mortgageBankLayoutMappings: ledger.listMortgageBankLayoutMappings(householdId),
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
  let fd: number;
  if (expectedFileIdentity === undefined) {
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
  } else {
    fd = openSync(outputPath, "r+");
  }
  try {
    assertSafeDestination(fd, outputPath, ledger.databaseFilePath);
    if (expectedFileIdentity !== undefined && fileIdentity(fd) !== expectedFileIdentity) {
      throw new Error("The destination changed after confirmation. Choose it again before replacing it.");
    }
    const contents = `${JSON.stringify(bundle, null, 2)}\n`;
    writeFileSync(fd, contents, "utf8");
    ftruncateSync(fd, Buffer.byteLength(contents));
  } finally {
    closeSync(fd);
  }
  return { outputPath, loanCount: loanRecords.length + sourceOnlyLoanRecords.length };
}
