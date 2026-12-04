import { writeFileSync } from "node:fs";
import type { LocalLedgerDatabase } from "./backup/localLedgerContracts.js";

type LoanHistoryExportSource = Pick<LocalLedgerDatabase,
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

export function exportLoanHistoryToFile(
  ledger: LoanHistoryExportSource,
  outputPath: string
): LoanHistoryExportSummary {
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
  writeFileSync(outputPath, `${JSON.stringify(bundle, null, 2)}\n`, "utf8");
  return { outputPath, loanCount: loanRecords.length + sourceOnlyLoanRecords.length };
}
