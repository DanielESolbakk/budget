import { randomUUID } from "node:crypto";
import { nextLoanHistoryTimestamp } from "./loanHistoryTimestamp.js";
import type { LocalLedgerDatabase } from "./backup/localLedgerSqlite.js";
import {
  DEFAULT_HOUSEHOLD_SHARE_BASIS_POINTS,
  validateLoanResponsibilityShareUpdate,
} from "../domain/householdShareValidation.js";
import {
  validateLoanBalanceInput,
  validateLoanRecordInput,
} from "../domain/loanRecordValidation.js";
import type {
  LoanBalanceInput,
  LoanBalanceSnapshot,
  LoanChangeCorrectionInput,
  LoanChangeHistoryEntry,
  LoanChangeInput,
  LoanChangeRecord,
  LoanChangeVoidRecord,
  LoanRecord,
  LoanRecordInput,
  LoanResponsibilityShareUpdateInput,
  LoanWithBalances,
  SourceOnlyLoanWithBalances,
} from "../domain/types.js";
import {
  validateLoanChangeCorrectionInput,
  validateLoanChangeInput,
} from "../domain/loanChangeEvents.js";

export interface LoanRegistryOptions {
  createId?: () => string;
  now?: () => Date;
}

export interface LoanRegistry {
  list: () => LoanWithBalances[];
  create: (input: LoanRecordInput) => LoanRecord;
  listSourceOnly: () => SourceOnlyLoanWithBalances[];
  updateResponsibilityShare: (input: LoanResponsibilityShareUpdateInput) => LoanRecord;
  appendBalance: (input: LoanBalanceInput) => LoanBalanceSnapshot;
  listChanges: (loanId: string) => LoanChangeHistoryEntry[];
  recordChange: (input: LoanChangeInput) => LoanChangeRecord;
  correctChange: (input: LoanChangeCorrectionInput) => LoanChangeHistoryEntry;
}

export function createLoanRegistry(
  database: LocalLedgerDatabase,
  options: LoanRegistryOptions = {}
): LoanRegistry {
  const createId = options.createId ?? randomUUID;
  const now = options.now ?? (() => new Date());

  function currentHouseholdId(): string {
    const metadata = database.loadRuntimeMetadata();
    if (metadata === null) {
      throw new Error("Local household is not available for the loan registry.");
    }
    return metadata.household.id;
  }

  function list(): LoanWithBalances[] {
    return database.listLoanRecords(currentHouseholdId()).map((loan) => ({
      ...loan,
      balances: database.listLoanBalanceSnapshots(loan.id),
    }));
  }

  function create(input: LoanRecordInput): LoanRecord {
    const householdId = currentHouseholdId();
    const propertyIds = database.listPropertyRecords(householdId).map((property) => property.id);
    const validated = validateLoanRecordInput(input, propertyIds);
    const loan: LoanRecord = {
      ...validated,
      id: createId(),
      householdId,
      createdAtIso: now().toISOString(),
      responsibilityShareBasisPoints: DEFAULT_HOUSEHOLD_SHARE_BASIS_POINTS,
    };
    database.createLoanRecord(loan);
    return loan;
  }

  function listSourceOnly(): SourceOnlyLoanWithBalances[] {
    return database.listSourceOnlyLoanRecords(currentHouseholdId()).map((loan) => ({
      ...loan,
      balances: database.listLoanBalanceSnapshots(loan.id),
    }));
  }

  function updateResponsibilityShare(input: LoanResponsibilityShareUpdateInput): LoanRecord {
    const validated = validateLoanResponsibilityShareUpdate(input);
    const loan = database.listLoanRecords(currentHouseholdId())
      .find((record) => record.id === validated.loanId);
    if (loan === undefined) throw new Error(`Loan not found: ${validated.loanId}`);
    database.updateLoanResponsibilityShare(validated.loanId, validated.responsibilityShareBasisPoints);
    return { ...loan, responsibilityShareBasisPoints: validated.responsibilityShareBasisPoints };
  }

  function appendBalance(input: LoanBalanceInput): LoanBalanceSnapshot {
    const validated = validateLoanBalanceInput(input);
    const householdId = currentHouseholdId();
    const loan = [
      ...database.listLoanRecords(householdId),
      ...database.listSourceOnlyLoanRecords(householdId),
    ].find((record) => record.id === validated.loanId);
    if (loan === undefined) {
      throw new Error(`Loan not found: ${validated.loanId}`);
    }

    const snapshot: LoanBalanceSnapshot = {
      ...validated,
      id: createId(),
      currencyCode: loan.currencyCode,
      recordedAtIso: now().toISOString(),
    };
    database.appendLoanBalanceSnapshot(snapshot);
    return snapshot;
  }

  function listChanges(loanId: string): LoanChangeHistoryEntry[] {
    const householdId = currentHouseholdId();
    assertChangeLoanExists(householdId, loanId);
    return database.listLoanChangeEvents(householdId, loanId);
  }

  function assertChangeLoanExists(householdId: string, loanId: string): void {
    const exists = database.listLoanRecords(householdId).some((loan) => loan.id === loanId) ||
      database.listSourceOnlyLoanRecords(householdId).some((loan) => loan.id === loanId);
    if (!exists) throw new Error(`Loan not found: ${loanId}`);
  }

  function recordChange(input: LoanChangeInput): LoanChangeRecord {
    const householdId = currentHouseholdId();
    const validated = validateLoanChangeInput(input);
    assertChangeLoanExists(householdId, validated.loanId);

    const event: LoanChangeRecord = {
      ...validated,
      id: createId(),
      householdId,
      recordedAtIso: nextLoanHistoryTimestamp(database, householdId, validated.loanId, now().toISOString()),
    };
    database.appendLoanChangeEvent(event);
    return event;
  }

  function correctChange(input: LoanChangeCorrectionInput): LoanChangeHistoryEntry {
    const householdId = currentHouseholdId();
    const validated = validateLoanChangeCorrectionInput(
      input,
      database.listLoanChangeEvents(householdId)
    );
    assertChangeLoanExists(householdId, validated.loanId);

    const base = {
      id: createId(),
      loanId: validated.loanId,
      householdId,
      recordedAtIso: nextLoanHistoryTimestamp(database, householdId, validated.loanId, now().toISOString()),
    };
    const event: LoanChangeHistoryEntry = validated.action === "void"
      ? {
          ...base,
          correction: {
            action: "void",
            targetEventId: validated.targetEventId,
          },
        } satisfies LoanChangeVoidRecord
      : {
          ...base,
          effectiveDateIso: validated.effectiveDateIso,
          change: validated.change,
          correction: {
            action: "supersede",
            targetEventId: validated.targetEventId,
          },
        } satisfies LoanChangeRecord;
    database.appendLoanChangeEvent(event);
    return event;
  }

  return {
    list,
    create,
    listSourceOnly,
    updateResponsibilityShare,
    appendBalance,
    listChanges,
    recordChange,
    correctChange,
  };
}
