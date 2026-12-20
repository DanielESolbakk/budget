import type { IpcMain } from "electron";
import type { LocalLedgerDatabase } from "../../src/app/backup/localLedgerSqlite.js";
import type { createCashflowScenarioService } from "../../src/app/cashflowScenarioService.js";
import type { createAccountLifecycleService } from "../../src/app/accountLifecycleService.js";
import type { createCategoryManagementService } from "../../src/app/categoryManagementService.js";
import type { createHoldingRegistry } from "../../src/app/holdingRegistry.js";
import type { ImportPreviewRegistry } from "../../src/app/import/importPreviewRegistry.js";
import type { LedgerOperationCoordinator } from "../../src/app/ledgerOperationCoordinator.js";
import type { createLoanRegistry } from "../../src/app/loanRegistry.js";
import type { createMortgageBankImportService } from "../../src/app/mortgageBankImportService.js";
import type { createMortgageReconciliationService } from "../../src/app/mortgageReconciliationService.js";
import type { createPropertyRegistry } from "../../src/app/propertyRegistry.js";
import type { createRecurringCommitmentService } from "../../src/app/recurringCommitmentService.js";
import type { createSpendableCashService } from "../../src/app/spendableCashService.js";
import type { Account, Household, MonthlyCategoryTargetInput } from "../../src/domain/types.js";
import type { MonthlyCategoryTargetStore } from "../../src/shared/dashboard.js";
import type { createDashboardProvider } from "../dashboardProvider.js";
import type {
  BackupOutputDialog,
  CsvExportDialog,
  ExchangeRateImportDialog,
  ImportStatementDialog,
  MortgageHtmlImportDialog,
  RestoreSnapshotDialog,
} from "../fileDialogProvider.js";

export interface LedgerChannelContext {
  ipcMain: Pick<IpcMain, "handle">;
  assertTrustedRenderer: (event: Electron.IpcMainInvokeEvent) => void;
  localLedgerDatabase: LocalLedgerDatabase;
  accountLifecycleService: ReturnType<typeof createAccountLifecycleService>;
  categoryManagementService: ReturnType<typeof createCategoryManagementService>;
  sampleHousehold: Household;
  sampleTargetStore: MonthlyCategoryTargetStore;
  runtimeState: { ledgerGeneration: number; databaseGeneration: number };
  propertyRegistry: ReturnType<typeof createPropertyRegistry>;
  holdingRegistry: ReturnType<typeof createHoldingRegistry>;
  loanRegistry: ReturnType<typeof createLoanRegistry>;
  mortgageBankImportService: ReturnType<typeof createMortgageBankImportService>;
  mortgageReconciliationService: ReturnType<typeof createMortgageReconciliationService>;
  recurringCommitmentService: ReturnType<typeof createRecurringCommitmentService>;
  spendableCashService: ReturnType<typeof createSpendableCashService>;
  cashflowScenarioService: ReturnType<typeof createCashflowScenarioService>;
  learnedCategoryRules: Map<string, string>;
  importPreviewRegistry: ImportPreviewRegistry;
  ledgerOperationCoordinator: LedgerOperationCoordinator;
  activeImportPreflights: Map<string, { cancelled: boolean }>;
  resolveDefaultAccountId: (householdId: string) => string;
  accountBelongsToHousehold: (accountId: string, householdId: string) => boolean;
  applyRuntimeLedgerSnapshot: (snapshot: {
    household: Household;
    accounts: Account[];
    monthlyCategoryTargets: MonthlyCategoryTargetInput[];
    merchantCategoryRules?: Array<{ merchantAlias: string; categoryId: string }>;
  }) => void;
  applyTransactionListTestControl: (queryKind: "ledger" | "review") => Promise<void>;
  applyRecoveryOperationTestDelay: () => Promise<void>;
  dashboardProvider: ReturnType<typeof createDashboardProvider>;
  backupOutputDialog: BackupOutputDialog;
  csvExportDialog: CsvExportDialog;
  exchangeRateImportDialog: ExchangeRateImportDialog;
  importStatementDialog: ImportStatementDialog;
  mortgageHtmlImportDialog: MortgageHtmlImportDialog;
  restoreSnapshotDialog: RestoreSnapshotDialog;
}

export function assertDatabaseGeneration(
  runtimeState: LedgerChannelContext["runtimeState"],
  expectedGeneration: number,
  retryInstruction: string,
): void {
  if (runtimeState.databaseGeneration !== expectedGeneration) {
    throw new Error(`The ledger changed. ${retryInstruction}`);
  }
}

export function associateMortgagePaymentsAfterSave(
  context: Pick<LedgerChannelContext, "localLedgerDatabase" | "mortgageReconciliationService" | "runtimeState">,
  input: { householdId: string; accountId?: string; loanId?: string; savedDescription: string },
): void {
  try {
    const scopes = context.localLedgerDatabase.listMortgagePaymentScopes(input.householdId);
    preserveMortgagePaymentReviewsBeforeChange(context, input.householdId);
    for (const scope of scopes) {
      if ((input.accountId !== undefined && scope.accountId !== input.accountId) ||
          (input.loanId !== undefined && scope.loanId !== input.loanId)) continue;
      const decisions = context.mortgageReconciliationService.associateAutomaticPayments({
        householdId: input.householdId, loanId: scope.loanId, accountId: scope.accountId,
      });
      if (decisions.length > 0) context.runtimeState.ledgerGeneration += 1;
    }
  } catch (error) {
    throw new Error(
      `${input.savedDescription} was saved, but automatic payment association failed. Review the mortgage payments.`,
      { cause: error },
    );
  }

}

export function preserveMortgagePaymentReviewsBeforeChange(
  context: Pick<LedgerChannelContext, "localLedgerDatabase" | "mortgageReconciliationService" | "runtimeState">,
  householdId: string,
): void {
  for (const scope of context.localLedgerDatabase.listMortgagePaymentScopes(householdId)) {
    const decisions = context.mortgageReconciliationService.requireReviewForChangedAutomaticPayments({
      householdId, loanId: scope.loanId,
    });
    if (decisions.length > 0) context.runtimeState.ledgerGeneration += 1;
  }
}

export function updateMortgagePaymentReviewsAfterSave(
  context: Pick<LedgerChannelContext, "localLedgerDatabase" | "mortgageReconciliationService" | "runtimeState">,
  householdId: string,
  savedDescription: string,
): void {
  try {
    preserveMortgagePaymentReviewsBeforeChange(context, householdId);
  } catch (error) {
    throw new Error(
      `${savedDescription} was saved, but mortgage payment review could not be updated. Review the mortgage payments.`,
      { cause: error },
    );
  }
}
