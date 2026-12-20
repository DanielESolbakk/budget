import type {
  AccountBalanceCheckpoint,
  AccountStatementCoveragePeriod,
  Account,
  Category,
  ExchangeRate,
  Household,
  HoldingRecord,
  HoldingValuationSnapshot,
  ImportJob,
  LoanBalanceSnapshot,
  LoanChangeHistoryEntry,
  LoanRecord,
  MerchantCategoryRule,
  MerchantCorrectionProvenance,
  MonthlyCategoryTarget,
  PendingTransactionObservation,
  PropertyRecord,
  PropertyValuationSnapshot,
  RecurringCommitment,
  RecurringCommitmentDecision,
  RecurringCommitmentPaymentLink,
  SourceOnlyLoanRecord,
  SameMerchantPropagationOperation,
  Transaction,
  TransactionCategoryEditProvenance,
} from "../types.js";
import type { ReportingPeriodRule } from "../../shared/applicationPreferences.js";
import type { MortgagePaymentDecision } from "../import/mortgagePaymentDecisions.js";
import type { MortgagePaymentGroupReviewRecord } from "../import/mortgagePaymentMatching.js";
import type { MortgageHistoricalPaymentDecision } from "../import/mortgageHistoricalPaymentDecisions.js";
import type { MortgagePaymentScopeSetting } from "../../shared/mortgageCashEvents.js";
import type {
  MortgageEvidenceLifecycleEvent,
  MortgageEvidenceVersion,
  MortgageBankLayoutMapping,
  MortgageManualTermCorrection,
} from "../../shared/mortgageBankEvidence.js";

/** Snapshot format version – increment when the serialized recovery contract changes. */
export const SNAPSHOT_VERSION = "32" as const;

export type SnapshotVersion =
  | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "10" | "11" | "12" | "13" | "14" | "15" | "16" | "17" | "18" | "19" | "20" | "21" | "22" | "23" | "24" | "25" | "26" | "27" | "28" | "29" | "30" | "31" | typeof SNAPSHOT_VERSION;

export interface ImportOperationSnapshot {
  importJobId: string;
  accountId?: string;
  candidateCount: number;
  importedCount: number;
  duplicateCount: number;
  undoAvailable: boolean;
  undoneAtIso?: string;
  undoRemovedCount: number;
  undoRetainedCount: number;
  transactionBaselines: Array<{ transactionId: string; serializedTransaction: string }>;
}

export interface LedgerRecoveryHistory {
  merchantCorrections: MerchantCorrectionProvenance[];
  transactionCategoryEdits: TransactionCategoryEditProvenance[];
  sameMerchantPropagations: SameMerchantPropagationOperation[];
  importOperations: ImportOperationSnapshot[];
}

/** Deterministic metadata written into every snapshot. */
export interface SnapshotMetadata {
  /** Snapshot format version string. */
  version: SnapshotVersion;
  /** ISO 8601 datetime string recording when the snapshot was created. */
  createdAtIso: string;
  /** Total number of transactions contained in the snapshot. */
  transactionCount: number;
  /** Total number of accounts contained in the snapshot. */
  accountCount: number;
}

/**
 * Deterministic household ledger snapshot.
 *
 * All collections are sorted by `id` ascending so that identical ledger state
 * always produces byte-for-byte identical JSON when serialized with stable
 * key ordering.
 */
export interface BackupSnapshot {
  metadata: SnapshotMetadata;
  household: Household;
  categories: Category[];
  recoveryHistory: LedgerRecoveryHistory;
  accounts: Account[];
  transactions: Transaction[];
  pendingObservations?: PendingTransactionObservation[];
  importJobs: ImportJob[];
  monthlyCategoryTargets: MonthlyCategoryTarget[];
  merchantCategoryRules: MerchantCategoryRule[];
  accountStatementCoveragePeriods: AccountStatementCoveragePeriod[];
  accountBalanceCheckpoints: AccountBalanceCheckpoint[];
  exchangeRates: ExchangeRate[];
  properties: PropertyRecord[];
  propertyValuations: PropertyValuationSnapshot[];
  holdings: HoldingRecord[];
  holdingValuations: HoldingValuationSnapshot[];
  loanRecords: LoanRecord[];
  sourceOnlyLoanRecords: SourceOnlyLoanRecord[];
  loanBalanceSnapshots: LoanBalanceSnapshot[];
  loanChangeEvents: LoanChangeHistoryEntry[];
  mortgageEvidenceVersions: MortgageEvidenceVersion[];
  mortgageEvidenceLifecycleEvents: MortgageEvidenceLifecycleEvent[];
  mortgageManualTermCorrections: MortgageManualTermCorrection[];
  mortgageBankLayoutMappings: MortgageBankLayoutMapping[];
  mortgagePaymentDecisions: MortgagePaymentDecision[];
  mortgagePaymentGroupReviews: MortgagePaymentGroupReviewRecord[];
  mortgagePaymentScopes: MortgagePaymentScopeSetting[];
  mortgageHistoricalPaymentDecisions: MortgageHistoricalPaymentDecision[];
  recurringCommitments: RecurringCommitment[];
  recurringCommitmentPaymentLinks: RecurringCommitmentPaymentLink[];
  recurringCommitmentDecisions: RecurringCommitmentDecision[];
  reportingPeriodRule: ReportingPeriodRule;
}

/**
 * Full ledger data required to build a snapshot.
 *
 * Used internally by `buildBackupSnapshot` and `createBackupSnapshot`;
 * never exposed to the renderer.
 */
export interface LedgerSnapshotData {
  household: Household;
  categories?: Category[];
  recoveryHistory?: LedgerRecoveryHistory;
  accounts: Account[];
  transactions: Transaction[];
  pendingObservations?: PendingTransactionObservation[];
  importJobs: ImportJob[];
  monthlyCategoryTargets: MonthlyCategoryTarget[];
  merchantCategoryRules?: MerchantCategoryRule[];
  accountStatementCoveragePeriods?: AccountStatementCoveragePeriod[];
  accountBalanceCheckpoints?: AccountBalanceCheckpoint[];
  exchangeRates?: ExchangeRate[];
  properties?: PropertyRecord[];
  propertyValuations?: PropertyValuationSnapshot[];
  holdings?: HoldingRecord[];
  holdingValuations?: HoldingValuationSnapshot[];
  loanRecords?: LoanRecord[];
  sourceOnlyLoanRecords?: SourceOnlyLoanRecord[];
  loanBalanceSnapshots?: LoanBalanceSnapshot[];
  loanChangeEvents?: LoanChangeHistoryEntry[];
  mortgageEvidenceVersions?: MortgageEvidenceVersion[];
  mortgageEvidenceLifecycleEvents?: MortgageEvidenceLifecycleEvent[];
  mortgageManualTermCorrections?: MortgageManualTermCorrection[];
  mortgageBankLayoutMappings?: MortgageBankLayoutMapping[];
  mortgagePaymentDecisions?: MortgagePaymentDecision[];
  mortgagePaymentGroupReviews?: MortgagePaymentGroupReviewRecord[];
  mortgagePaymentScopes?: MortgagePaymentScopeSetting[];
  mortgageHistoricalPaymentDecisions?: MortgageHistoricalPaymentDecision[];
  recurringCommitments?: RecurringCommitment[];
  recurringCommitmentPaymentLinks?: RecurringCommitmentPaymentLink[];
  recurringCommitmentDecisions?: RecurringCommitmentDecision[];
  reportingPeriodRule?: ReportingPeriodRule;
  /** Override the creation timestamp (ISO 8601). Defaults to current UTC time. */
  createdAtIso?: string;
}

/**
 * Renderer-facing input for the `backup:create` IPC channel.
 *
 * The renderer supplies only the output file path; the main process collects
 * ledger data directly from local repositories before building the snapshot.
 */
export interface BackupSnapshotInput {
  /** Absolute path where the snapshot file should be written. */
  outputPath: string;
}

/**
 * Full input required by `createBackupSnapshot`: ledger data loaded by the
 * main process plus the renderer-supplied output path.
 */
export type CreateBackupSnapshotInput = LedgerSnapshotData & BackupSnapshotInput;

/** Output produced when a snapshot is serialized to disk. */
export interface BackupSnapshotFileOutput {
  /** Absolute path where the snapshot was written. */
  outputPath: string;
  /** Number of accounts contained in the snapshot. */
  accountCount: number;
  /** Number of transactions contained in the snapshot. */
  transactionCount: number;
  /** ISO 8601 datetime string recorded as the snapshot creation time. */
  createdAtIso: string;
}

/** Safe-to-display metadata returned when a snapshot is reviewed before restore. */
export interface BackupSnapshotSummary {
  version: SnapshotVersion;
  householdName: string;
  createdAtIso: string;
  accountCount: number;
  transactionCount: number;
  contentHashSha256: string;
}

export type BackupSnapshotKind = "backup" | "pre-restore";

/** Local catalog entry; snapshot contents remain in the referenced file. */
export interface BackupSnapshotCatalogEntry extends BackupSnapshotSummary {
  snapshotPath: string;
  kind: BackupSnapshotKind;
  savedAtIso: string;
}

/** Input required to restore a snapshot. */
export interface RestoreSnapshotInput {
  /** Absolute path to the snapshot file to restore from. */
  snapshotPath: string;
  /** SHA-256 digest from the reviewed file contents. */
  expectedContentHashSha256?: string;
}

/** Output produced by a successful restore. */
export interface RestoreSnapshotOutput {
  household: Household;
  categories?: Category[];
  recoveryHistory?: LedgerRecoveryHistory;
  accounts: Account[];
  transactions: Transaction[];
  pendingObservations?: PendingTransactionObservation[];
  importJobs: ImportJob[];
  monthlyCategoryTargets: MonthlyCategoryTarget[];
  merchantCategoryRules: MerchantCategoryRule[];
  accountStatementCoveragePeriods: AccountStatementCoveragePeriod[];
  accountBalanceCheckpoints: AccountBalanceCheckpoint[];
  exchangeRates: ExchangeRate[];
  properties: PropertyRecord[];
  propertyValuations: PropertyValuationSnapshot[];
  holdings: HoldingRecord[];
  holdingValuations: HoldingValuationSnapshot[];
  loanRecords: LoanRecord[];
  sourceOnlyLoanRecords: SourceOnlyLoanRecord[];
  loanBalanceSnapshots: LoanBalanceSnapshot[];
  loanChangeEvents: LoanChangeHistoryEntry[];
  mortgageEvidenceVersions: MortgageEvidenceVersion[];
  mortgageEvidenceLifecycleEvents: MortgageEvidenceLifecycleEvent[];
  mortgageManualTermCorrections: MortgageManualTermCorrection[];
  mortgageBankLayoutMappings: MortgageBankLayoutMapping[];
  mortgagePaymentDecisions: MortgagePaymentDecision[];
  mortgagePaymentGroupReviews: MortgagePaymentGroupReviewRecord[];
  mortgagePaymentScopes: MortgagePaymentScopeSetting[];
  mortgageHistoricalPaymentDecisions: MortgageHistoricalPaymentDecision[];
  recurringCommitments: RecurringCommitment[];
  recurringCommitmentPaymentLinks: RecurringCommitmentPaymentLink[];
  recurringCommitmentDecisions: RecurringCommitmentDecision[];
  reportingPeriodRule: ReportingPeriodRule;
  /** Number of transactions that were restored. */
  transactionCount: number;
}

/** Restore response including the safety snapshot captured before replacement. */
export interface RestoreSnapshotResult extends RestoreSnapshotOutput {
  recoverySnapshot: BackupSnapshotCatalogEntry;
}

export const RESTORE_RESTART_REQUIRED_MESSAGE =
  "The backup was written to disk, but the app could not reload it. Quit and reopen Budget before making changes.";
