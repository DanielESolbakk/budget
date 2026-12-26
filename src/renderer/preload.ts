import { contextBridge, ipcRenderer } from "electron";
import type { LedgerQueryResult } from "../shared/ledgerSummary.js";
import type {
  DashboardData,
  DashboardForecast,
  DashboardOverviewScope,
  DashboardViewContract,
  CashflowScenarioRequest,
  CashflowScenarioResult,
  SpendableCashEstimate,
  SpendableCashEstimateRequest,
  NokMonthlyReport,
  NokValuationReport,
} from "../shared/dashboard.js";
import type { ExportCsvSummary } from "../app/exportCsv.js";
import type { LoanHistoryExportResult } from "../app/exportLoanHistory.js";
import type {
  MortgagePaymentDecisionRequest,
  MortgageCurrencyConfirmationRequest,
  MortgageManualPaymentDecisionRequest,
  MortgageHistoricalPaymentCandidate,
  MortgageHistoricalPaymentPreview,
  MortgageHistoricalPaymentRequest,
  MortgagePaymentReversalCandidate,
  MortgageReconciliationPreview,
  MortgagePaymentScope,
  MortgagePaymentScopeSetting,
  MortgageImportReviewHint,
  MortgageUndoPaymentReview,
} from "../shared/mortgageCashEvents.js";
import type { MortgagePaymentDecision } from "../domain/import/mortgagePaymentDecisions.js";
import type { MortgageHistoricalPaymentDecision } from "../domain/import/mortgageHistoricalPaymentDecisions.js";
import type {
  CsvImportPreviewResponse,
  CsvImportResponse,
} from "../app/import/importCsv.js";
import type { ManualEntryResponse } from "../app/import/manualEntry.js";
import type {
  ImportReviewCorrectionResult,
  ImportReviewDismissalResult,
} from "../app/reviewService.js";
import type {
  PdfImportPreviewResponse,
  PdfImportResponse,
} from "../app/import/importPdf.js";
import type {
  AccountBalanceCheckpoint,
  AccountCoverageAssessment,
  AccountStatementCoveragePeriod,
  Account,
  Category,
  HouseholdAccountContext,
  ExchangeRate,
  HoldingCorrectionInput,
  HoldingRecord,
  HoldingRecordInput,
  HoldingValuationInput,
  HoldingValuationCorrectionInput,
  HoldingValuationSnapshot,
  HoldingWithValuations,
  ImportReviewCorrectionInput,
  ImportReviewItem,
  LoanBalanceInput,
  LoanBalanceSnapshot,
  LoanChangeCorrectionInput,
  LoanChangeHistoryEntry,
  LoanChangeInput,
  LoanChangeRecord,
  LoanRecord,
  LoanRecordInput,
  LoanResponsibilityShareUpdateInput,
  LoanWithBalances,
  ManualEntryInput,
  MerchantCorrectionProvenance,
  MonthlyCategoryTarget,
  MonthlyCategoryTargetInput,
  PendingTransactionObservation,
  PropertyLabelUpdateInput,
  PropertyOwnershipShareUpdateInput,
  PropertyRecord,
  PropertyRecordInput,
  PropertyValuationCorrectionInput,
  PropertyValuationInput,
  PropertyValuationSnapshot,
  PropertyWithValuations,
  RecurringCommitment,
  RecurringCommitmentInput,
  RecurringCommitmentPaymentLinkInput,
  RecurringCommitmentSchedule,
  SameMerchantPropagationApplyRequest,
  SameMerchantPropagationPreview,
  SameMerchantPropagationPreviewRequest,
  SameMerchantPropagationOperation,
  SourceOnlyLoanWithBalances,
  Transaction,
  TransactionCategoryAllocation,
} from "../domain/types.js";
import type {
  BackupSnapshotCatalogEntry,
  BackupSnapshotFileOutput,
  BackupSnapshotSummary,
  RestoreSnapshotInput,
  RestoreSnapshotResult,
} from "../domain/backup/snapshotContract.js";
import type {
  SavedLedgerView,
  TransactionFilters,
  TransactionQuery,
} from "../domain/ledger/filterTransactions.js";
import type { TransactionCategoryAllocationUpdateResult } from "../domain/ledger/transactionAllocations.js";
import type {
  MortgageBankImportPreview,
  MortgageEvidenceContinuityDecision,
  MortgageEvidenceAcceptanceSummary,
  MortgageManualTermCorrectionInput,
  MortgageManualTerms,
  MortgageEvidencePeriodReconciliationEvent,
  MortgageEvidencePeriodReconciliationRequest,
  MortgageEvidenceUndoEvent,
  MortgageEvidenceUndoPreview,
  MortgageImportTarget,
  MortgageImportPreviewTarget,
  MortgageScheduleHeaderMapping,
} from "../shared/mortgageBankEvidence.js";
import type {
  TransactionCategoryEditContext,
  TransactionCategoryEditInput,
  TransactionCategoryEditResult,
} from "../shared/transactionCategoryEdit.js";
import type { CsvColumnMapping } from "../domain/import/csvRowMapper.js";
import type { CsvImportProfile } from "../domain/import/csvImportProfile.js";
import type { DuplicateImportDecision } from "../domain/import/filterPreviouslyImportedTransactions.js";
import type { ImportJobHistoryEntry, UndoImportJobResult } from "../domain/import/importJobHistory.js";
import type { ImportPreflightProgress } from "../app/import/importPreflight.js";
import type { ReportingPeriodRule } from "../shared/applicationPreferences.js";
import type {
  AccountHistorySummary,
  AccountInput,
  AccountUpdateInput,
} from "../shared/accountLifecycle.js";
import type { CategoryCreateInput, CategoryRenameInput } from "../shared/categoryManagement.js";

export interface DashboardApi {
  getData: () => Promise<DashboardData>;
  getViewData: (
    yearMonth: string,
    reportingPeriodRule?: ReportingPeriodRule,
    selectedPeriodStartDateIso?: string,
    scope?: DashboardOverviewScope
  ) => Promise<DashboardViewContract>;
}

export interface ReportingPreferencesApi {
  getPeriodRule: () => Promise<ReportingPeriodRule>;
  savePeriodRule: (rule: ReportingPeriodRule) => Promise<ReportingPeriodRule>;
}

export interface ForecastApi {
  getResult: () => Promise<DashboardForecast>;
}

export interface SpendableCashApi {
  getEstimate: (input: SpendableCashEstimateRequest) => Promise<SpendableCashEstimate>;
}

export interface CashflowScenariosApi {
  evaluate: (input: CashflowScenarioRequest) => Promise<CashflowScenarioResult>;
}

export interface CategoryTargetsApi {
  upsert: (input: MonthlyCategoryTargetInput) => Promise<MonthlyCategoryTarget>;
  listByMonth: (yearMonth: string) => Promise<MonthlyCategoryTarget[]>;
}

export interface AccountsApi {
  list: (householdId: string) => Promise<Account[]>;
  getCurrent: () => Promise<HouseholdAccountContext | null>;
  getHistorySummary: (accountId: string) => Promise<AccountHistorySummary>;
  create: (input: AccountInput) => Promise<Account>;
  update: (input: AccountUpdateInput) => Promise<Account>;
  archive: (accountId: string) => Promise<Account>;
  restore: (accountId: string) => Promise<Account>;
}

export interface SetupApi {
  isRequired: () => Promise<boolean>;
  create: (input: { householdName: string; accountName: string; currencyCode: string }) => Promise<void>;
}

export interface ExportApi {
  writeLedgerCsv: (outputPath: string) => Promise<ExportCsvSummary>;
  writeLoanHistoryJson: (outputPath: string, expectedFileIdentity?: string) => Promise<LoanHistoryExportResult>;
}

export interface FileDialogApi {
  chooseImportStatementPath: () => Promise<string | null>;
  chooseCsvExportPath: () => Promise<string | null>;
  chooseLoanHistoryExportPath: () => Promise<string | null>;
  chooseBackupOutputPath: () => Promise<string | null>;
  chooseRestoreSnapshotPath: () => Promise<string | null>;
}

export interface MortgageImportApi {
  getManualTerms: (loanId: string) => Promise<MortgageManualTerms>;
  saveManualTermCorrection: (input: MortgageManualTermCorrectionInput) => Promise<MortgageManualTerms>;
  previewFiles: (input: {
    target: MortgageImportPreviewTarget;
    requestId: string;
  }) => Promise<MortgageBankImportPreview | null>;
  assignTarget: (input: {
    previewId: string;
    target: MortgageImportTarget;
  }) => Promise<MortgageBankImportPreview>;
  applyScheduleMapping: (input: {
    previewId: string;
    sourceIndex: number;
    variantName: string;
    mapping: MortgageScheduleHeaderMapping;
  }) => Promise<MortgageBankImportPreview>;
  revealAttachmentIdentity: (previewId: string) => Promise<MortgageBankImportPreview>;
  confirmAttachment: (
    previewId: string,
    acknowledgeUnavailableIdentity?: boolean
  ) => Promise<MortgageBankImportPreview>;
  acceptPreview: (
    previewId: string,
    acceptPartial?: boolean,
    acknowledgeTermDifferences?: boolean,
    continuityDecision?: MortgageEvidenceContinuityDecision
  ) => Promise<MortgageEvidenceAcceptanceSummary>;
  cancelPreview: (previewId: string) => Promise<boolean>;
  reconcileInvalidatedPeriod: (
    input: MortgageEvidencePeriodReconciliationRequest
  ) => Promise<MortgageEvidencePeriodReconciliationEvent>;
  previewUndo: (loanId: string) => Promise<MortgageEvidenceUndoPreview>;
  getPaymentScope: (loanId: string) => Promise<MortgagePaymentScope | null>;
  reviewImportedPayments: (importJobId: string) => Promise<readonly MortgageImportReviewHint[]>;
  listPaymentsNeedingReview: (loanId: string) => Promise<readonly MortgageUndoPaymentReview[]>;
  savePaymentScope: (input: {
    loanId: string; accountId: string; scope: MortgagePaymentScopeSetting["scope"];
  }) => Promise<MortgagePaymentScope>;
  previewPayments: (input: {
    loanId: string; accountId: string; manualPage?: number; showRejected?: boolean; searchWindowDays?: 3 | 14;
  }) => Promise<MortgageReconciliationPreview>;
  confirmPaymentCurrency: (input: MortgageCurrencyConfirmationRequest) => Promise<Transaction>;
  previewHistoricalPayments: (input: MortgageHistoricalPaymentRequest) => Promise<MortgageHistoricalPaymentPreview>;
  confirmHistoricalPayment: (
    input: MortgageHistoricalPaymentRequest & { candidate: MortgageHistoricalPaymentCandidate }
  ) => Promise<MortgageHistoricalPaymentDecision>;
  unlinkHistoricalPayment: (input: { loanId: string; decisionId: string }) => Promise<MortgageHistoricalPaymentDecision>;
  confirmPayment: (input: MortgagePaymentDecisionRequest) => Promise<MortgagePaymentDecision>;
  confirmManualPayment: (input: MortgageManualPaymentDecisionRequest) => Promise<MortgagePaymentDecision>;
  rejectManualPayment: (input: MortgageManualPaymentDecisionRequest) => Promise<MortgagePaymentDecision>;
  rejectPayment: (input: MortgagePaymentDecisionRequest) => Promise<MortgagePaymentDecision>;
  reconfirmPayment: (
    input: MortgagePaymentDecisionRequest & { decisionId: string }
  ) => Promise<MortgagePaymentDecision>;
  reconfirmManualPayment: (
    input: MortgageManualPaymentDecisionRequest & { decisionId: string }
  ) => Promise<MortgagePaymentDecision>;
  unlinkPayment: (input: { loanId: string; decisionId: string }) => Promise<MortgagePaymentDecision>;
  linkPaymentReversal: (input: {
    loanId: string;
    accountId: string;
    decisionId: string;
    candidate: MortgagePaymentReversalCandidate;
  }) => Promise<MortgagePaymentDecision>;
  confirmUndo: (previewId: string) => Promise<MortgageEvidenceUndoEvent>;
  cancelUndoPreview: (previewId: string) => Promise<boolean>;
  listEvidenceSummaries: () => Promise<MortgageEvidenceAcceptanceSummary[]>;
}

export interface ImportApi {
  cancelPreview: (requestId: string) => Promise<boolean>;
  onPreflightProgress: (listener: (progress: ImportPreflightProgress) => void) => () => void;
  history: {
    list: () => Promise<ImportJobHistoryEntry[]>;
    undo: (importJobId: string) => Promise<UndoImportJobResult>;
  };
  profiles: {
    list: () => Promise<CsvImportProfile[]>;
    save: (input: { id?: string; name: string; accountId: string; columnMapping: CsvColumnMapping }) => Promise<CsvImportProfile>;
    delete: (profileId: string) => Promise<boolean>;
  };
  previewCsv: (input: { filePath: string; requestId?: string; accountId?: string; columnMapping?: CsvColumnMapping }) => Promise<CsvImportPreviewResponse>;
  importCsv: (input: { filePath: string; previewId: string; accountId?: string; columnMapping?: CsvColumnMapping; duplicateDecisions?: DuplicateImportDecision[] }) => Promise<CsvImportResponse>;
  addManualTransaction: (input: ManualEntryInput) => Promise<ManualEntryResponse>;
  previewPdf: (input: { filePath: string; requestId?: string; accountId?: string }) => Promise<PdfImportPreviewResponse>;
  importPdf: (input: { filePath: string; previewId: string; accountId?: string; duplicateDecisions?: DuplicateImportDecision[]; acknowledgeExcludedRows?: boolean }) => Promise<PdfImportResponse>;
  review: {
    list: () => Promise<ImportReviewItem[]>;
    correct: (input: { reviewItemId: string; correction: ImportReviewCorrectionInput }) => Promise<ImportReviewCorrectionResult>;
    dismiss: (input: { reviewItemId: string; reason: string }) => Promise<ImportReviewDismissalResult>;
  };
}

export interface ReviewApi {
  list: () => Promise<Transaction[]>;
  updateCategory: (input: { transactionId: string; categoryId: string }) => Promise<CategoryUpdateResult>;
  history: {
    corrections: () => Promise<MerchantCorrectionProvenance[]>;
    propagations: () => Promise<SameMerchantPropagationOperation[]>;
  };
  propagation: {
    preview: (input: SameMerchantPropagationPreviewRequest) => Promise<SameMerchantPropagationPreview>;
    apply: (input: SameMerchantPropagationApplyRequest) => Promise<SameMerchantPropagationOperation>;
    undo: (operationId: string) => Promise<boolean>;
  };
}

export interface CategoryUpdateResult {
  transaction: Transaction;
  futureMatchingChanged: boolean;
}

export interface LedgerApi {
  list: (query: TransactionQuery) => Promise<LedgerQueryResult>;
  getCategoryEditContext: (transactionId: string) => Promise<TransactionCategoryEditContext>;
  editCategory: (input: TransactionCategoryEditInput) => Promise<TransactionCategoryEditResult>;
  updateCategoryAllocations: (
    input: { transactionId: string; allocations: TransactionCategoryAllocation[] }
  ) => Promise<TransactionCategoryAllocationUpdateResult>;
  savedViews: {
    list: () => Promise<SavedLedgerView[]>;
    save: (input: { name: string; filters: TransactionFilters }) => Promise<SavedLedgerView>;
    delete: (viewId: string) => Promise<boolean>;
  };
}

export interface AccountCoverageApi {
  listPeriods: (accountId: string) => Promise<AccountStatementCoveragePeriod[]>;
  savePeriod: (period: AccountStatementCoveragePeriod) => Promise<AccountStatementCoveragePeriod>;
  listCheckpoints: (accountId: string) => Promise<AccountBalanceCheckpoint[]>;
  appendCheckpoint: (checkpoint: AccountBalanceCheckpoint) => Promise<AccountBalanceCheckpoint>;
  getAssessment: (periodId: string, evaluatedAtIso: string) => Promise<AccountCoverageAssessment>;
}

export interface ExchangeRatesApi {
  list: (currencyCode?: string) => Promise<ExchangeRate[]>;
  record: (rate: ExchangeRate) => Promise<ExchangeRate>;
  importFromFile: () => Promise<ExchangeRate[] | null>;
  getMonthlyReport: (input: {
    yearMonth: string;
    monthlyReferenceRateIds?: Record<string, string>;
    useLatestRateScenario?: boolean;
  }) => Promise<NokMonthlyReport>;
  getValuationReport: (input: {
    valuationDateIso: string;
    monthlyReferenceRateIds?: Record<string, string>;
  }) => Promise<NokValuationReport>;
}

export interface PendingApi {
  list: () => Promise<PendingTransactionObservation[]>;
}

export interface RecurringCommitmentsApi {
  getSchedule: (evaluatedAtIso?: string) => Promise<RecurringCommitmentSchedule>;
  create: (input: RecurringCommitmentInput) => Promise<RecurringCommitment>;
  update: (commitmentId: string, input: RecurringCommitmentInput) => Promise<RecurringCommitment>;
  confirm: (commitmentId: string) => Promise<RecurringCommitment>;
  pause: (commitmentId: string) => Promise<RecurringCommitment>;
  resume: (commitmentId: string) => Promise<RecurringCommitment>;
  end: (commitmentId: string) => Promise<RecurringCommitment>;
  linkPayment: (input: RecurringCommitmentPaymentLinkInput) => Promise<void>;
  confirmPriceChange: (commitmentId: string, newAmountMinor: number) => Promise<RecurringCommitment>;
}

export interface BackupApi {
  create: (outputPath: string) => Promise<BackupSnapshotFileOutput>;
  inspect: (input: RestoreSnapshotInput) => Promise<BackupSnapshotSummary>;
  listSnapshots: () => Promise<BackupSnapshotCatalogEntry[]>;
  restore: (input: RestoreSnapshotInput) => Promise<RestoreSnapshotResult>;
}

export interface PropertyRegistryApi {
  list: () => Promise<PropertyWithValuations[]>;
  create: (input: PropertyRecordInput) => Promise<PropertyRecord>;
  renameProperty: (input: PropertyLabelUpdateInput) => Promise<PropertyRecord>;
  updateOwnershipShare: (input: PropertyOwnershipShareUpdateInput) => Promise<PropertyRecord>;
  appendValuation: (input: PropertyValuationInput) => Promise<PropertyValuationSnapshot>;
  appendCorrection: (input: PropertyValuationCorrectionInput) => Promise<PropertyValuationSnapshot>;
}

export interface HoldingRegistryApi {
  list: () => Promise<HoldingWithValuations[]>;
  create: (input: HoldingRecordInput) => Promise<HoldingRecord>;
  appendValuation: (input: HoldingValuationInput) => Promise<HoldingValuationSnapshot>;
  correctHolding: (input: HoldingCorrectionInput) => Promise<HoldingRecord>;
  correctValuation: (input: HoldingValuationCorrectionInput) => Promise<HoldingValuationSnapshot>;
}

export interface LoanRegistryApi {
  list: () => Promise<LoanWithBalances[]>;
  listSourceOnly: () => Promise<SourceOnlyLoanWithBalances[]>;
  create: (input: LoanRecordInput) => Promise<LoanRecord>;
  updateResponsibilityShare: (input: LoanResponsibilityShareUpdateInput) => Promise<LoanRecord>;
  appendBalance: (input: LoanBalanceInput) => Promise<LoanBalanceSnapshot>;
  listChanges: (loanId: string) => Promise<LoanChangeHistoryEntry[]>;
  recordChange: (input: LoanChangeInput) => Promise<LoanChangeRecord>;
  correctChange: (input: LoanChangeCorrectionInput) => Promise<LoanChangeHistoryEntry>;
}

export interface CategoriesApi {
  list: () => Promise<Category[]>;
  create: (input: CategoryCreateInput) => Promise<Category>;
  rename: (input: CategoryRenameInput) => Promise<Category>;
}

export interface BudgetApi {
  dashboard: DashboardApi;
  reportingPreferences: ReportingPreferencesApi;
  accounts: AccountsApi;
  categories: CategoriesApi;
  setup: SetupApi;
  forecast: ForecastApi;
  spendableCash: SpendableCashApi;
  cashflowScenarios: CashflowScenariosApi;
  categoryTargets: CategoryTargetsApi;
  export: ExportApi;
  import: ImportApi;
  mortgageImport: MortgageImportApi;
  pending: PendingApi;
  recurringCommitments: RecurringCommitmentsApi;
  review: ReviewApi;
  ledger: LedgerApi;
  accountCoverage: AccountCoverageApi;
  exchangeRates: ExchangeRatesApi;
  propertyRegistry: PropertyRegistryApi;
  holdingRegistry: HoldingRegistryApi;
  loanRegistry: LoanRegistryApi;
  backup: BackupApi;
  dialogs: FileDialogApi;
}

const budgetApi: BudgetApi = {
  setup: {
    isRequired: (): Promise<boolean> => ipcRenderer.invoke("setup:isRequired"),
    create: (input): Promise<void> => ipcRenderer.invoke("setup:create", input),
  },
  accounts: {
    list: (householdId: string): Promise<Account[]> =>
      ipcRenderer.invoke("account:list", householdId),
    getCurrent: (): Promise<HouseholdAccountContext | null> =>
      ipcRenderer.invoke("account:getCurrent"),
    getHistorySummary: (accountId: string): Promise<AccountHistorySummary> =>
      ipcRenderer.invoke("account:getHistorySummary", accountId),
    create: (input): Promise<Account> => ipcRenderer.invoke("account:create", input),
    update: (input): Promise<Account> => ipcRenderer.invoke("account:update", input),
    archive: (accountId: string): Promise<Account> => ipcRenderer.invoke("account:archive", accountId),
    restore: (accountId: string): Promise<Account> => ipcRenderer.invoke("account:restore", accountId),
  },
  categories: {
    list: (): Promise<Category[]> => ipcRenderer.invoke("category:list"),
    create: (input): Promise<Category> => ipcRenderer.invoke("category:create", input),
    rename: (input): Promise<Category> => ipcRenderer.invoke("category:rename", input),
  },
  dashboard: {
    getData: (): Promise<DashboardData> => ipcRenderer.invoke("dashboard:getData"),
    getViewData: (
      yearMonth: string,
      reportingPeriodRule?: ReportingPeriodRule,
      selectedPeriodStartDateIso?: string,
      scope?: DashboardOverviewScope
    ): Promise<DashboardViewContract> =>
      ipcRenderer.invoke(
        "dashboard:getViewData",
        yearMonth,
        reportingPeriodRule,
        selectedPeriodStartDateIso,
        scope
      ),
  },
  reportingPreferences: {
    getPeriodRule: (): Promise<ReportingPeriodRule> =>
      ipcRenderer.invoke("reportingPreferences:getPeriodRule"),
    savePeriodRule: (rule: ReportingPeriodRule): Promise<ReportingPeriodRule> =>
      ipcRenderer.invoke("reportingPreferences:savePeriodRule", rule),
  },
  forecast: {
    getResult: (): Promise<DashboardForecast> =>
      ipcRenderer.invoke("forecast:getResult"),
  },
  spendableCash: {
    getEstimate: (input: SpendableCashEstimateRequest): Promise<SpendableCashEstimate> =>
      ipcRenderer.invoke("spendableCash:estimate", input),
  },
  cashflowScenarios: {
    evaluate: (input: CashflowScenarioRequest): Promise<CashflowScenarioResult> =>
      ipcRenderer.invoke("cashflowScenario:evaluate", input),
  },
  categoryTargets: {
    upsert: (input: MonthlyCategoryTargetInput): Promise<MonthlyCategoryTarget> =>
      ipcRenderer.invoke("categoryTarget:upsert", input),
    listByMonth: (yearMonth: string): Promise<MonthlyCategoryTarget[]> =>
      ipcRenderer.invoke("categoryTarget:listByMonth", yearMonth),
  },
  export: {
    writeLedgerCsv: (outputPath: string): Promise<ExportCsvSummary> =>
      ipcRenderer.invoke("export:writeLedgerCsv", outputPath),
    writeLoanHistoryJson: (outputPath: string, expectedFileIdentity?: string): Promise<LoanHistoryExportResult> =>
      ipcRenderer.invoke("export:writeLoanHistoryJson", outputPath, expectedFileIdentity),
  },
  import: {
    cancelPreview: (requestId: string): Promise<boolean> =>
      ipcRenderer.invoke("import:preflight:cancel", requestId),
    onPreflightProgress: (listener: (progress: ImportPreflightProgress) => void): (() => void) => {
      const handleProgress = (_event: Electron.IpcRendererEvent, progress: ImportPreflightProgress): void => listener(progress);
      ipcRenderer.on("import:preflight:progress", handleProgress);
      return () => ipcRenderer.removeListener("import:preflight:progress", handleProgress);
    },
    history: {
      list: (): Promise<ImportJobHistoryEntry[]> => ipcRenderer.invoke("import:history:list"),
      undo: (importJobId: string): Promise<UndoImportJobResult> =>
        ipcRenderer.invoke("import:history:undo", importJobId),
    },
    profiles: {
      list: (): Promise<CsvImportProfile[]> => ipcRenderer.invoke("import:csvProfiles:list"),
      save: (input: { id?: string; name: string; accountId: string; columnMapping: CsvColumnMapping }): Promise<CsvImportProfile> =>
        ipcRenderer.invoke("import:csvProfiles:save", input),
      delete: (profileId: string): Promise<boolean> =>
        ipcRenderer.invoke("import:csvProfiles:delete", profileId),
    },
    previewCsv: (input: { filePath: string; requestId?: string; accountId?: string; columnMapping?: CsvColumnMapping }): Promise<CsvImportPreviewResponse> =>
      ipcRenderer.invoke("import:csvPreview", input),
    importCsv: (input: { filePath: string; previewId: string; accountId?: string; columnMapping?: CsvColumnMapping; duplicateDecisions?: DuplicateImportDecision[] }): Promise<CsvImportResponse> =>
      ipcRenderer.invoke("import:csv", input),
    addManualTransaction: (input: ManualEntryInput): Promise<ManualEntryResponse> =>
      ipcRenderer.invoke("transaction:addManual", input),
    previewPdf: (input: { filePath: string; requestId?: string; accountId?: string }): Promise<PdfImportPreviewResponse> =>
      ipcRenderer.invoke("import:pdfPreview", input),
    importPdf: (input: { filePath: string; previewId: string; accountId?: string; duplicateDecisions?: DuplicateImportDecision[]; acknowledgeExcludedRows?: boolean }): Promise<PdfImportResponse> =>
      ipcRenderer.invoke("import:pdf", input),
    review: {
      list: (): Promise<ImportReviewItem[]> => ipcRenderer.invoke("importReview:list"),
      correct: (input: { reviewItemId: string; correction: ImportReviewCorrectionInput }): Promise<ImportReviewCorrectionResult> =>
        ipcRenderer.invoke("importReview:correct", input),
      dismiss: (input: { reviewItemId: string; reason: string }): Promise<ImportReviewDismissalResult> =>
        ipcRenderer.invoke("importReview:dismiss", input),
    },
  },
  review: {
    list: (): Promise<Transaction[]> => ipcRenderer.invoke("transaction:listReview"),
    updateCategory: (input: { transactionId: string; categoryId: string }): Promise<CategoryUpdateResult> =>
      ipcRenderer.invoke("transaction:updateCategory", input),
    history: {
      corrections: (): Promise<MerchantCorrectionProvenance[]> =>
        ipcRenderer.invoke("review:correctionHistory:list"),
      propagations: (): Promise<SameMerchantPropagationOperation[]> =>
        ipcRenderer.invoke("review:propagationHistory:list"),
    },
    propagation: {
      preview: (input: SameMerchantPropagationPreviewRequest): Promise<SameMerchantPropagationPreview> =>
        ipcRenderer.invoke("review:propagation:preview", input),
      apply: (input: SameMerchantPropagationApplyRequest): Promise<SameMerchantPropagationOperation> =>
        ipcRenderer.invoke("review:propagation:apply", input),
      undo: (operationId: string): Promise<boolean> =>
        ipcRenderer.invoke("review:propagation:undo", operationId),
    },
  },
  ledger: {
    list: (query: TransactionQuery): Promise<LedgerQueryResult> =>
      ipcRenderer.invoke("transaction:list", query),
    getCategoryEditContext: (transactionId: string): Promise<TransactionCategoryEditContext> =>
      ipcRenderer.invoke("transaction:categoryEditContext", transactionId),
    editCategory: (input: TransactionCategoryEditInput): Promise<TransactionCategoryEditResult> =>
      ipcRenderer.invoke("transaction:editCategory", input),
    updateCategoryAllocations: (
      input: { transactionId: string; allocations: TransactionCategoryAllocation[] }
    ): Promise<TransactionCategoryAllocationUpdateResult> =>
      ipcRenderer.invoke("transaction:updateCategoryAllocations", input),
    savedViews: {
      list: (): Promise<SavedLedgerView[]> => ipcRenderer.invoke("ledgerView:list"),
      save: (input: { name: string; filters: TransactionFilters }): Promise<SavedLedgerView> =>
        ipcRenderer.invoke("ledgerView:save", input),
      delete: (viewId: string): Promise<boolean> => ipcRenderer.invoke("ledgerView:delete", viewId),
    },
  },
  mortgageImport: {
    getManualTerms: (loanId) => ipcRenderer.invoke("mortgageImport:getManualTerms", loanId),
    saveManualTermCorrection: (input) => ipcRenderer.invoke("mortgageImport:saveManualTermCorrection", input),
    previewFiles: (input) =>
      ipcRenderer.invoke("mortgageImport:previewFiles", input),
    assignTarget: (input) =>
      ipcRenderer.invoke("mortgageImport:assignTarget", input),
    applyScheduleMapping: (input) =>
      ipcRenderer.invoke("mortgageImport:applyScheduleMapping", input),
    revealAttachmentIdentity: (previewId) =>
      ipcRenderer.invoke("mortgageImport:revealAttachmentIdentity", previewId),
    confirmAttachment: (previewId, acknowledgeUnavailableIdentity = false) =>
      ipcRenderer.invoke("mortgageImport:confirmAttachment", {
        previewId,
        acknowledgeUnavailableIdentity,
      }),
    acceptPreview: (
      previewId,
      acceptPartial = false,
      acknowledgeTermDifferences = false,
      continuityDecision
    ) =>
      ipcRenderer.invoke("mortgageImport:acceptPreview", {
        previewId,
        acceptPartial,
        acknowledgeTermDifferences,
        continuityDecision,
      }),
    cancelPreview: (previewId) =>
      ipcRenderer.invoke("mortgageImport:cancelPreview", previewId),
    reconcileInvalidatedPeriod: (input) =>
      ipcRenderer.invoke("mortgageImport:reconcileInvalidatedPeriod", input),
    previewUndo: (loanId) =>
      ipcRenderer.invoke("mortgageImport:previewUndo", { loanId }),
    getPaymentScope: (loanId) =>
      ipcRenderer.invoke("mortgageImport:getPaymentScope", { loanId }),
    reviewImportedPayments: (importJobId) =>
      ipcRenderer.invoke("mortgageImport:reviewImportedPayments", { importJobId }),
    listPaymentsNeedingReview: (loanId) =>
      ipcRenderer.invoke("mortgageImport:listPaymentsNeedingReview", { loanId }),
    savePaymentScope: (input) =>
      ipcRenderer.invoke("mortgageImport:savePaymentScope", input),
    previewPayments: (input) =>
      ipcRenderer.invoke("mortgageImport:previewPayments", input),
    confirmPaymentCurrency: (input) =>
      ipcRenderer.invoke("mortgageImport:confirmPaymentCurrency", input),
    previewHistoricalPayments: (input) =>
      ipcRenderer.invoke("mortgageImport:previewHistoricalPayments", input),
    confirmHistoricalPayment: (input) =>
      ipcRenderer.invoke("mortgageImport:confirmHistoricalPayment", input),
    unlinkHistoricalPayment: (input) =>
      ipcRenderer.invoke("mortgageImport:unlinkHistoricalPayment", input),
    confirmPayment: (input) =>
      ipcRenderer.invoke("mortgageImport:confirmPayment", input),
    confirmManualPayment: (input) =>
      ipcRenderer.invoke("mortgageImport:confirmManualPayment", input),
    rejectManualPayment: (input) =>
      ipcRenderer.invoke("mortgageImport:rejectManualPayment", input),
    rejectPayment: (input) =>
      ipcRenderer.invoke("mortgageImport:rejectPayment", input),
    reconfirmPayment: (input) =>
      ipcRenderer.invoke("mortgageImport:reconfirmPayment", input),
    reconfirmManualPayment: (input) =>
      ipcRenderer.invoke("mortgageImport:reconfirmManualPayment", input),
    unlinkPayment: (input) =>
      ipcRenderer.invoke("mortgageImport:unlinkPayment", input),
    linkPaymentReversal: (input) =>
      ipcRenderer.invoke("mortgageImport:linkPaymentReversal", input),
    confirmUndo: (previewId) =>
      ipcRenderer.invoke("mortgageImport:confirmUndo", { previewId }),
    cancelUndoPreview: (previewId) =>
      ipcRenderer.invoke("mortgageImport:cancelUndoPreview", previewId),
    listEvidenceSummaries: () =>
      ipcRenderer.invoke("mortgageImport:listEvidenceSummaries"),
  },
  pending: {
    list: (): Promise<PendingTransactionObservation[]> =>
      ipcRenderer.invoke("pending:list"),
  },
  recurringCommitments: {
    getSchedule: (evaluatedAtIso?: string): Promise<RecurringCommitmentSchedule> =>
      ipcRenderer.invoke("recurringCommitment:schedule", evaluatedAtIso),
    create: (input: RecurringCommitmentInput): Promise<RecurringCommitment> =>
      ipcRenderer.invoke("recurringCommitment:create", input),
    update: (commitmentId: string, input: RecurringCommitmentInput): Promise<RecurringCommitment> =>
      ipcRenderer.invoke("recurringCommitment:update", { commitmentId, input }),
    confirm: (commitmentId: string): Promise<RecurringCommitment> =>
      ipcRenderer.invoke("recurringCommitment:confirm", commitmentId),
    pause: (commitmentId: string): Promise<RecurringCommitment> =>
      ipcRenderer.invoke("recurringCommitment:pause", commitmentId),
    resume: (commitmentId: string): Promise<RecurringCommitment> =>
      ipcRenderer.invoke("recurringCommitment:resume", commitmentId),
    end: (commitmentId: string): Promise<RecurringCommitment> =>
      ipcRenderer.invoke("recurringCommitment:end", commitmentId),
    linkPayment: (input: RecurringCommitmentPaymentLinkInput): Promise<void> =>
      ipcRenderer.invoke("recurringCommitment:linkPayment", input),
    confirmPriceChange: (commitmentId: string, newAmountMinor: number): Promise<RecurringCommitment> =>
      ipcRenderer.invoke("recurringCommitment:confirmPriceChange", { commitmentId, newAmountMinor }),
  },
  accountCoverage: {
    listPeriods: (accountId: string): Promise<AccountStatementCoveragePeriod[]> =>
      ipcRenderer.invoke("accountCoverage:periods:list", accountId),
    savePeriod: (period: AccountStatementCoveragePeriod): Promise<AccountStatementCoveragePeriod> =>
      ipcRenderer.invoke("accountCoverage:period:save", period),
    listCheckpoints: (accountId: string): Promise<AccountBalanceCheckpoint[]> =>
      ipcRenderer.invoke("accountCoverage:checkpoints:list", accountId),
    appendCheckpoint: (checkpoint: AccountBalanceCheckpoint): Promise<AccountBalanceCheckpoint> =>
      ipcRenderer.invoke("accountCoverage:checkpoint:append", checkpoint),
    getAssessment: (periodId: string, evaluatedAtIso: string): Promise<AccountCoverageAssessment> =>
      ipcRenderer.invoke("accountCoverage:assessment:get", { periodId, evaluatedAtIso }),
  },
  exchangeRates: {
    list: (currencyCode?: string): Promise<ExchangeRate[]> =>
      ipcRenderer.invoke("exchangeRate:list", currencyCode),
    record: (rate: ExchangeRate): Promise<ExchangeRate> =>
      ipcRenderer.invoke("exchangeRate:record", rate),
    importFromFile: (): Promise<ExchangeRate[] | null> =>
      ipcRenderer.invoke("exchangeRate:importFromFile"),
    getMonthlyReport: (input): Promise<NokMonthlyReport> =>
      ipcRenderer.invoke("exchangeRate:monthlyReport", input),
    getValuationReport: (input): Promise<NokValuationReport> =>
      ipcRenderer.invoke("exchangeRate:valuationReport", input),
  },
  propertyRegistry: {
    list: (): Promise<PropertyWithValuations[]> =>
      ipcRenderer.invoke("propertyRegistry:list"),
    create: (input: PropertyRecordInput): Promise<PropertyRecord> =>
      ipcRenderer.invoke("propertyRegistry:create", input),
    renameProperty: (input: PropertyLabelUpdateInput): Promise<PropertyRecord> =>
      ipcRenderer.invoke("propertyRegistry:rename", input),
    updateOwnershipShare: (input: PropertyOwnershipShareUpdateInput): Promise<PropertyRecord> =>
      ipcRenderer.invoke("propertyRegistry:updateOwnershipShare", input),
    appendValuation: (input: PropertyValuationInput): Promise<PropertyValuationSnapshot> =>
      ipcRenderer.invoke("propertyRegistry:appendValuation", input),
    appendCorrection: (input: PropertyValuationCorrectionInput): Promise<PropertyValuationSnapshot> =>
      ipcRenderer.invoke("propertyRegistry:appendCorrection", input),
  },
  holdingRegistry: {
    list: (): Promise<HoldingWithValuations[]> =>
      ipcRenderer.invoke("holdingRegistry:list"),
    create: (input: HoldingRecordInput): Promise<HoldingRecord> =>
      ipcRenderer.invoke("holdingRegistry:create", input),
    appendValuation: (input: HoldingValuationInput): Promise<HoldingValuationSnapshot> =>
      ipcRenderer.invoke("holdingRegistry:appendValuation", input),
    correctHolding: (input: HoldingCorrectionInput): Promise<HoldingRecord> =>
      ipcRenderer.invoke("holdingRegistry:correctHolding", input),
    correctValuation: (input: HoldingValuationCorrectionInput): Promise<HoldingValuationSnapshot> =>
      ipcRenderer.invoke("holdingRegistry:correctValuation", input),
  },
  loanRegistry: {
    list: (): Promise<LoanWithBalances[]> =>
      ipcRenderer.invoke("loanRegistry:list"),
    listSourceOnly: (): Promise<SourceOnlyLoanWithBalances[]> =>
      ipcRenderer.invoke("loanRegistry:listSourceOnly"),
    create: (input: LoanRecordInput): Promise<LoanRecord> =>
      ipcRenderer.invoke("loanRegistry:create", input),
    updateResponsibilityShare: (input: LoanResponsibilityShareUpdateInput): Promise<LoanRecord> =>
      ipcRenderer.invoke("loanRegistry:updateResponsibilityShare", input),
    appendBalance: (input: LoanBalanceInput): Promise<LoanBalanceSnapshot> =>
      ipcRenderer.invoke("loanRegistry:appendBalance", input),
    listChanges: (loanId: string): Promise<LoanChangeHistoryEntry[]> =>
      ipcRenderer.invoke("loanRegistry:listChanges", loanId),
    recordChange: (input: LoanChangeInput): Promise<LoanChangeRecord> =>
      ipcRenderer.invoke("loanRegistry:recordChange", input),
    correctChange: (input: LoanChangeCorrectionInput): Promise<LoanChangeHistoryEntry> =>
      ipcRenderer.invoke("loanRegistry:correctChange", input),
  },
  backup: {
    create: (outputPath: string): Promise<BackupSnapshotFileOutput> =>
      ipcRenderer.invoke("backup:create", outputPath),
    inspect: (input: RestoreSnapshotInput): Promise<BackupSnapshotSummary> =>
      ipcRenderer.invoke("backup:inspect", input),
    listSnapshots: (): Promise<BackupSnapshotCatalogEntry[]> =>
      ipcRenderer.invoke("backup:listSnapshots"),
    restore: (input: RestoreSnapshotInput): Promise<RestoreSnapshotResult> =>
      ipcRenderer.invoke("backup:restore", input),
  },
  dialogs: {
    chooseImportStatementPath: (): Promise<string | null> =>
      ipcRenderer.invoke("dialog:chooseImportStatementPath"),
    chooseCsvExportPath: (): Promise<string | null> =>
      ipcRenderer.invoke("dialog:chooseCsvExportPath"),
    chooseLoanHistoryExportPath: (): Promise<string | null> =>
      ipcRenderer.invoke("dialog:chooseLoanHistoryExportPath"),
    chooseBackupOutputPath: (): Promise<string | null> =>
      ipcRenderer.invoke("dialog:chooseBackupOutputPath"),
    chooseRestoreSnapshotPath: (): Promise<string | null> =>
      ipcRenderer.invoke("dialog:chooseRestoreSnapshotPath"),
  },
};

contextBridge.exposeInMainWorld("budgetApi", budgetApi);