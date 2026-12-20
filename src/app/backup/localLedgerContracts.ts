import type { BackupSnapshotCatalogEntry, LedgerSnapshotData } from "../../domain/backup/snapshotContract.js";
import type { CsvImportProfile } from "../../domain/import/csvImportProfile.js";
import type { ImportJobHistoryEntry, UndoImportJobResult } from "../../domain/import/importJobHistory.js";
import {
  type SavedLedgerView,
  type TransactionPage,
  type TransactionQuery,
} from "../../domain/ledger/filterTransactions.js";
import type {
  AccountBalanceCheckpoint,
  AccountStatementCoveragePeriod,
  Account,
  CategorizationDecision,
  Category,
  Household,
  HoldingRecord,
  HoldingRecordRevision,
  HoldingValuationSnapshot,
  ImportJob,
  ImportReviewItem,
  LoanBalanceSnapshot,
  LoanChangeHistoryEntry,
  LoanRecord,
  SourceOnlyLoanRecord,
  MerchantCorrectionProvenance,
  MerchantCategoryRule,
  MonthlyCategoryTarget,
  ExchangeRate,
  PendingTransactionObservation,
  PropertyRecord,
  PropertyValuationSnapshot,
  RecurringCommitment,
  RecurringCommitmentDecision,
  RecurringCommitmentPaymentLink,
  MonthlyTotal,
  SameMerchantPropagationInput,
  SameMerchantPropagationOperation,
  Transaction,
  TransactionCategoryEditProvenance,
  TransactionCategoryAllocation,
} from "../../domain/types.js";
import type {
  MerchantCategoryRuleEffect,
  TransactionCategoryEditExpectedState,
} from "../../shared/transactionCategoryEdit.js";
import type { ReportingPeriodRule } from "../../shared/applicationPreferences.js";
import type {
  MortgageEvidenceVersion,
  MortgageEvidenceAcceptanceEvent,
  MortgageEvidenceLifecycleEvent,
  MortgageEvidencePeriodReconciliationEvent,
  MortgageEvidenceUndoEvent,
  MortgageEvidenceVersionInput,
  MortgageBankLayoutMapping,
  MortgageManualTermCorrection,
} from "../../shared/mortgageBankEvidence.js";
import type { MortgageIdentityFingerprinter } from "../../domain/import/mortgageIdentityFingerprint.js";
import type { MortgagePaymentDecision } from "../../domain/import/mortgagePaymentDecisions.js";
import type { MortgagePaymentGroupReviewRecord } from "../../domain/import/mortgagePaymentMatching.js";
import type { MortgageHistoricalPaymentDecision } from "../../domain/import/mortgageHistoricalPaymentDecisions.js";
import type { MortgagePaymentScopeSetting } from "../../shared/mortgageCashEvents.js";
import type {
  AccountHistorySummary,
  AccountUpdateInput,
} from "../../shared/accountLifecycle.js";

export interface LocalLedgerRuntimeMetadata {
  household: Household;
  accounts: Account[];
  monthlyCategoryTargets: MonthlyCategoryTarget[];
  merchantCategoryRules: MerchantCategoryRule[];
}

export interface LocalLedgerDatabase {
  readonly databaseFilePath: string | null;
  readonly mortgageIdentityFingerprinter: MortgageIdentityFingerprinter;
  listMortgagePaymentScopes: (householdId: string) => MortgagePaymentScopeSetting[];
  saveMortgagePaymentScope: (setting: MortgagePaymentScopeSetting, validateCurrent: () => void) => void;
  listCategories: (householdId: string) => Category[];
  createCategoryRecord: (category: Category) => void;
  updateCategoryRecordLabel: (householdId: string, categoryId: string, label: string, updatedAtIso: string) => void;
  hasHousehold: () => boolean;
  createInitialHouseholdAndAccount: (input: {
    householdName: string;
    accountName: string;
    currencyCode: string;
  }) => { household: Household; account: Account };
  createAccount: (input: {
    householdId: string;
    accountName: string;
    currencyCode: string;
  }) => Account;
  updateAccount: (input: AccountUpdateInput) => Account;
  archiveAccount: (accountId: string, archivedAtIso: string) => Account;
  restoreAccount: (accountId: string) => Account;
  getAccountHistorySummary: (accountId: string) => AccountHistorySummary;
  getReportingPeriodRule: (householdId: string) => ReportingPeriodRule;
  saveReportingPeriodRule: (householdId: string, rule: ReportingPeriodRule) => ReportingPeriodRule;
  loadRuntimeMetadata: () => LocalLedgerRuntimeMetadata | null;
  listMonthlyTotals: (householdId: string) => MonthlyTotal[];
  getTransactionsForMonth: (householdId: string, yearMonth: string) => Transaction[];
  getTransactionsForDateRange: (
    householdId: string,
    startDateIso: string,
    endDateExclusiveIso: string
  ) => Transaction[];
  getTransactionsForAccount: (accountId: string) => Transaction[];
  listPendingTransactionObservations: (householdId: string) => PendingTransactionObservation[];
  getTransactionById: (transactionId: string) => Transaction | undefined;
  confirmTransactionCurrency: (
    input: { householdId: string; accountId: string; transactionId: string; currencyCode: string },
    assertCurrent: (transaction: Transaction) => void
  ) => Transaction;
  updateTransactionCategoryAllocations: (
    transactionId: string,
    allocations: TransactionCategoryAllocation[]
  ) => Transaction;
  saveAccountStatementCoveragePeriod: (period: AccountStatementCoveragePeriod) => void;
  appendAccountBalanceCheckpoint: (checkpoint: AccountBalanceCheckpoint) => void;
  listAccountStatementCoveragePeriods: (accountId: string) => AccountStatementCoveragePeriod[];
  listAccountBalanceCheckpoints: (accountId: string) => AccountBalanceCheckpoint[];
  upsertExchangeRate: (rate: ExchangeRate) => void;
  upsertExchangeRates: (rates: ExchangeRate[]) => void;
  listExchangeRates: (currencyCode?: string) => ExchangeRate[];
  createPropertyRecord: (property: PropertyRecord) => void;
  updatePropertyRecordLabel: (propertyId: string, label: string) => void;
  updatePropertyOwnershipShare: (propertyId: string, basisPoints: number) => void;
  listPropertyRecords: (householdId: string) => PropertyRecord[];
  appendPropertyValuationSnapshot: (valuation: PropertyValuationSnapshot) => void;
  listPropertyValuationSnapshots: (propertyId: string) => PropertyValuationSnapshot[];
  createHoldingRecord: (holding: HoldingRecord) => void;
  correctHoldingRecord: (holding: HoldingRecord, revision: HoldingRecordRevision) => void;
  listHoldingRecords: (householdId: string) => HoldingRecord[];
  appendHoldingValuationSnapshot: (valuation: HoldingValuationSnapshot) => void;
  listHoldingValuationSnapshots: (holdingId: string) => HoldingValuationSnapshot[];
  createLoanRecord: (loan: LoanRecord) => void;
  createSourceOnlyLoanRecord: (loan: SourceOnlyLoanRecord) => void;
  listSourceOnlyLoanRecords: (householdId: string) => SourceOnlyLoanRecord[];
  updateLoanResponsibilityShare: (loanId: string, basisPoints: number) => void;
  listLoanRecords: (householdId: string) => LoanRecord[];
  appendLoanBalanceSnapshot: (balance: LoanBalanceSnapshot) => void;
  listLoanBalanceSnapshots: (loanId: string) => LoanBalanceSnapshot[];
  appendLoanChangeEvent: (event: LoanChangeHistoryEntry) => void;
  listLoanChangeEvents: (householdId: string, loanId?: string) => LoanChangeHistoryEntry[];
  getMortgageEvidenceRevision: (loanId: string, householdId: string) => string | null;
  listMortgageManualTermCorrections: (
    householdId: string, loanId?: string
  ) => MortgageManualTermCorrection[];
  appendMortgageManualTermCorrection: (
    correction: MortgageManualTermCorrection,
    expectedLoanRevision: string,
    validateCurrent: () => void
  ) => void;
  appendMortgageEvidenceVersion: (
    input: MortgageEvidenceVersionInput,
    expectedLoanRevision: string | null,
    expectedVersionNumber: number,
    sourceOnlyLoan?: SourceOnlyLoanRecord,
    acceptanceEvent?: MortgageEvidenceAcceptanceEvent
  ) => MortgageEvidenceVersion;
  listMortgageEvidenceVersions: (householdId: string, loanId?: string) => MortgageEvidenceVersion[];
  listMortgageEvidenceLifecycleEvents: (
    householdId: string,
    loanId?: string
  ) => MortgageEvidenceLifecycleEvent[];
  appendMortgageEvidencePeriodReconciliationEvent: (
    event: MortgageEvidencePeriodReconciliationEvent,
    expectedLoanRevision: string,
    validateCurrent: () => void
  ) => MortgageEvidencePeriodReconciliationEvent;
  undoMortgageEvidenceVersion: (
    event: MortgageEvidenceUndoEvent,
    expectedLoanRevision: string
  ) => MortgageEvidenceUndoEvent;
  saveMortgageBankLayoutMapping: (mapping: MortgageBankLayoutMapping) => void;
  listMortgageBankLayoutMappings: (householdId: string) => MortgageBankLayoutMapping[];
  listMortgagePaymentDecisions: (householdId: string) => MortgagePaymentDecision[];
  appendMortgagePaymentDecision: (
    decision: Omit<MortgagePaymentDecision, "sequence">,
    validateCurrent: () => void
  ) => MortgagePaymentDecision;
  listMortgagePaymentGroupReviews: (householdId: string) => MortgagePaymentGroupReviewRecord[];
  upsertMortgagePaymentGroupReview: (review: MortgagePaymentGroupReviewRecord) => void;
  listMortgageHistoricalPaymentDecisions: (householdId: string) => MortgageHistoricalPaymentDecision[];
  appendMortgageHistoricalPaymentDecision: (
    decision: Omit<MortgageHistoricalPaymentDecision, "sequence">,
    validateCurrent: () => void
  ) => MortgageHistoricalPaymentDecision;
  createRecurringCommitment: (commitment: RecurringCommitment) => void;
  updateRecurringCommitment: (commitment: RecurringCommitment) => void;
  updateRecurringCommitmentAndDecision: (
    commitment: RecurringCommitment,
    decision: RecurringCommitmentDecision
  ) => void;
  listRecurringCommitments: (householdId: string) => RecurringCommitment[];
  createRecurringCommitmentPaymentLink: (link: RecurringCommitmentPaymentLink) => void;
  listRecurringCommitmentPaymentLinks: (householdId: string) => RecurringCommitmentPaymentLink[];
  createRecurringCommitmentDecision: (decision: RecurringCommitmentDecision) => void;
  listRecurringCommitmentDecisions: (householdId: string) => RecurringCommitmentDecision[];
  loadLedgerSnapshotData: () => LedgerSnapshotData;
  replaceLedgerSnapshotData: (snapshot: LedgerSnapshotData) => void;
  saveBackupSnapshot: (entry: BackupSnapshotCatalogEntry) => void;
  listBackupSnapshots: () => BackupSnapshotCatalogEntry[];
  deleteBackupSnapshot: (snapshotPath: string) => boolean;
  queryTransactions: (householdId: string, query: TransactionQuery) => TransactionPage;
  getFilteredTransactions: (householdId: string, query: TransactionQuery) => Transaction[];
  listUncategorizedTransactions: (householdId: string) => Transaction[];
  saveLedgerView: (savedLedgerView: SavedLedgerView) => void;
  listSavedLedgerViews: () => SavedLedgerView[];
  deleteSavedLedgerView: (viewId: string) => boolean;
  saveCsvImportProfile: (profile: CsvImportProfile) => void;
  listCsvImportProfiles: (householdId: string) => CsvImportProfile[];
  deleteCsvImportProfile: (householdId: string, profileId: string) => boolean;
  listImportJobHistory: (householdId: string) => ImportJobHistoryEntry[];
  undoImportJob: (importJobId: string) => UndoImportJobResult;
  getAccountsForHousehold: (householdId: string) => Account[];
  upsertMonthlyCategoryTarget: (target: MonthlyCategoryTarget) => void;
  appendImportJob: (importJob: ImportJob) => void;
  hasImportJob: (importJobId: string) => boolean;
  getTransactionsForImportJob: (importJobId: string) => Transaction[];
  getImportedTransactionsForSource: (sourceType: ImportJob["sourceType"], sourceName: string, accountId: string, sourceIdentity?: string) => Transaction[];
  listImportReviewItems: (householdId: string) => ImportReviewItem[];
  completeImportReviewCorrection: (
    reviewItemId: string,
    transaction: Transaction,
    correctionJson: string,
    correctedAtIso: string
  ) => { item: ImportReviewItem; transaction: Transaction };
  completeImportReviewDismissal: (
    reviewItemId: string,
    reason: string,
    dismissedAtIso: string
  ) => ImportReviewItem;
  appendImportJobAndTransactions: (
    importJob: ImportJob,
    transactions: Transaction[],
    reviewItems?: ImportReviewItem[],
    pendingObservations?: PendingTransactionObservation[]
  ) => number;
  appendTransactions: (transactions: Transaction[]) => number;
  updateTransactionCategory: (transactionId: string, categoryId: string) => void;
  updateTransactionCategoryAndRule: (
    transactionId: string,
    rule: MerchantCategoryRule,
    categorization?: CategorizationDecision
  ) => void;
  applyTransactionCategoryEdit: (input: {
    transactionId: string;
    expectedState: Pick<TransactionCategoryEditExpectedState, "transaction" | "merchantCategoryRule">;
    merchantAlias: string;
    mode: "single" | "split";
    categoryId?: string;
    allocations?: TransactionCategoryAllocation[];
    rememberForMerchant: boolean;
    merchantRuleEffect: MerchantCategoryRuleEffect;
    merchantRuleToSave?: MerchantCategoryRule;
    categorization: CategorizationDecision;
  }) => TransactionCategoryEditProvenance;
  listMerchantCorrectionProvenance: () => MerchantCorrectionProvenance[];
  listTransactionCategoryEdits: () => TransactionCategoryEditProvenance[];
  applySameMerchantPropagation: (input: SameMerchantPropagationInput) => SameMerchantPropagationOperation;
  listSameMerchantPropagationOperations: () => SameMerchantPropagationOperation[];
  undoSameMerchantPropagation: (operationId: string) => boolean;
  listMerchantCategoryRules: () => MerchantCategoryRule[];
  upsertMerchantCategoryRule: (rule: MerchantCategoryRule) => void;
  appendManualEntry: (importJob: ImportJob, transaction: Transaction) => void;
  runAtomicLedgerWrite: <T>(write: () => T) => T;
  close: () => void;
}
