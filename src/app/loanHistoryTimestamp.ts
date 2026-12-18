import type { LocalLedgerDatabase } from "./backup/localLedgerContracts.js";

type LoanHistoryReader = Pick<LocalLedgerDatabase,
  "listLoanChangeEvents" | "listMortgageEvidenceLifecycleEvents" | "listMortgageManualTermCorrections"
>;

export function nextLoanHistoryTimestamp(
  database: LoanHistoryReader,
  householdId: string,
  loanId: string,
  proposedTimestamp: string
): string {
  const history = [
    ...database.listLoanChangeEvents(householdId, loanId),
    ...database.listMortgageEvidenceLifecycleEvents(householdId, loanId),
    ...database.listMortgageManualTermCorrections(householdId, loanId),
  ];
  const latest = history.reduce(
    (previous, event) => Math.max(previous, Date.parse(event.recordedAtIso)),
    Number.NEGATIVE_INFINITY
  );
  const proposed = Date.parse(proposedTimestamp);
  if (Number.isNaN(proposed) || Number.isNaN(latest)) {
    throw new Error("Loan history timestamp is invalid.");
  }
  return new Date(Math.max(proposed, latest + 1)).toISOString();
}
