import type { BackupSnapshot } from "../../domain/backup/snapshotContract.js";
import { SNAPSHOT_VERSION } from "../../domain/backup/snapshotContract.js";
import { isMortgagePaymentScopeSetting } from "../../shared/mortgageCashEvents.js";
import { defaultHouseholdShare } from "../../domain/householdShareValidation.js";
import {
  assessMortgagePaymentDecisions,
  type MortgagePaymentDecision,
} from "../../domain/import/mortgagePaymentDecisions.js";
import {
  isMortgagePaymentGroupReviewRecord,
  type MortgagePaymentGroupReviewRecord,
} from "../../domain/import/mortgagePaymentMatching.js";
import {
  getActiveMortgageHistoricalPaymentDecisions,
  type MortgageHistoricalPaymentDecision,
} from "../../domain/import/mortgageHistoricalPaymentDecisions.js";
import type { Category } from "../../domain/types.js";
import { collectCategoryReferenceIds, validateCategoryRecord } from "../../domain/categorization/categoryCatalog.js";
import { validateRecoveryHistory } from "./snapshotHistoryValidation.js";
import {
  validateReportingPeriodRule,
  type ReportingPeriodRule,
  DEFAULT_REPORTING_PERIOD_RULE,
} from "../../shared/applicationPreferences.js";
import {
  isRecord,
  validateHousehold,
  validateCategories,
  validateAccounts,
  validateTransactions,
  validatePendingObservations,
  validateImportJobs,
  validateTargets,
  validateAccountStatementCoveragePeriods,
  validateAccountBalanceCheckpoints,
  validateExchangeRates,
  validateProperties,
  validatePropertyValuations,
  validateHoldings,
  validateHoldingValuations,
  validateLoanRecords,
  validateSourceOnlyLoanRecords,
  validateMortgageEvidenceVersions,
  validateMortgageEvidenceLifecycleEvents,
  validateMortgageBankLayoutMappings,
  validateMortgageManualTermCorrections,
  validateLoanBalanceSnapshots,
  validateLoanChangeEvents,
  validateRecurringCommitments,
  validateRecurringCommitmentPaymentLinks,
  validateRecurringCommitmentDecisions,
  validateMerchantCategoryRules,
} from "./snapshotRecordValidation.js";

const coverageCollections = ["accountStatementCoveragePeriods", "accountBalanceCheckpoints", "exchangeRates"];
const propertyCollections = ["properties", "propertyValuations"];
const loanCollections = ["loanRecords", "loanBalanceSnapshots"];
const sourceOnlyLoanCollection = ["sourceOnlyLoanRecords"];
const mortgageEvidenceCollection = ["mortgageEvidenceVersions"];
const loanChangeEventCollection = ["loanChangeEvents"];
const mortgageBankLayoutCollection = ["mortgageBankLayoutMappings"];
const holdingCollections = ["holdings", "holdingValuations"];
const recurringCollections = ["recurringCommitments", "recurringCommitmentPaymentLinks", "recurringCommitmentDecisions"];

const snapshotCapabilities = {
  "1": { requiredCollections: [], requiresHouseholdShares: false },
  "2": { requiredCollections: [], requiresHouseholdShares: false },
  "3": { requiredCollections: coverageCollections, requiresHouseholdShares: false },
  "4": { requiredCollections: [...coverageCollections, ...propertyCollections], requiresHouseholdShares: false },
  "5": { requiredCollections: [...coverageCollections, ...propertyCollections], requiresHouseholdShares: false },
  "6": { requiredCollections: [...coverageCollections, ...propertyCollections, ...loanCollections], requiresHouseholdShares: false },
  "7": { requiredCollections: [...coverageCollections, ...propertyCollections, ...loanCollections, ...holdingCollections], requiresHouseholdShares: false },
  "8": { requiredCollections: [...coverageCollections, ...propertyCollections, ...loanCollections, ...holdingCollections], requiresHouseholdShares: false },
  "9": { requiredCollections: [...coverageCollections, ...propertyCollections, ...loanCollections, ...holdingCollections], requiresHouseholdShares: true },
  "10": { requiredCollections: [...coverageCollections, ...propertyCollections, ...loanCollections,
    ...holdingCollections, ...recurringCollections], requiresHouseholdShares: true },
  "11": { requiredCollections: [...coverageCollections, ...propertyCollections, ...loanCollections,
    ...holdingCollections, ...recurringCollections], requiresHouseholdShares: true },
  "12": { requiredCollections: [...coverageCollections, ...propertyCollections, ...loanCollections,
    ...holdingCollections, ...recurringCollections], requiresHouseholdShares: true },
  "13": { requiredCollections: [...coverageCollections, ...propertyCollections, ...loanCollections,
    ...holdingCollections, ...recurringCollections, "categories"], requiresHouseholdShares: true },
  "14": { requiredCollections: [...coverageCollections, ...propertyCollections, ...loanCollections,
    ...holdingCollections, ...recurringCollections, "categories"], requiresHouseholdShares: true },
  "15": { requiredCollections: [...coverageCollections, ...propertyCollections, ...loanCollections,
    ...holdingCollections, ...recurringCollections, ...sourceOnlyLoanCollection, "categories"],
    requiresHouseholdShares: true },
  "16": { requiredCollections: [...coverageCollections, ...propertyCollections, ...loanCollections,
    ...holdingCollections, ...recurringCollections, ...sourceOnlyLoanCollection,
    ...mortgageEvidenceCollection, "categories"], requiresHouseholdShares: true },
  "17": { requiredCollections: [...coverageCollections, ...propertyCollections, ...loanCollections,
    ...holdingCollections, ...recurringCollections, ...sourceOnlyLoanCollection,
    ...mortgageEvidenceCollection, "categories"], requiresHouseholdShares: true },
  "18": { requiredCollections: [...coverageCollections, ...propertyCollections, ...loanCollections,
    ...holdingCollections, ...recurringCollections, ...sourceOnlyLoanCollection,
    ...mortgageEvidenceCollection, "categories"], requiresHouseholdShares: true },
  "19": { requiredCollections: [...coverageCollections, ...propertyCollections, ...loanCollections,
    ...holdingCollections, ...recurringCollections, ...sourceOnlyLoanCollection,
    ...mortgageEvidenceCollection, "categories"], requiresHouseholdShares: true },
  "20": { requiredCollections: [...coverageCollections, ...propertyCollections, ...loanCollections,
    ...holdingCollections, ...recurringCollections, ...sourceOnlyLoanCollection,
    ...mortgageEvidenceCollection, ...loanChangeEventCollection, "categories"], requiresHouseholdShares: true },
  "21": { requiredCollections: [...coverageCollections, ...propertyCollections, ...loanCollections,
    ...holdingCollections, ...recurringCollections, ...sourceOnlyLoanCollection,
    ...mortgageEvidenceCollection, ...loanChangeEventCollection, ...mortgageBankLayoutCollection,
    "categories"], requiresHouseholdShares: true },
  "22": { requiredCollections: [...coverageCollections, ...propertyCollections, ...loanCollections,
    ...holdingCollections, ...recurringCollections, ...sourceOnlyLoanCollection,
    ...mortgageEvidenceCollection, ...loanChangeEventCollection, ...mortgageBankLayoutCollection,
    "categories"], requiresHouseholdShares: true },
  "23": { requiredCollections: [...coverageCollections, ...propertyCollections, ...loanCollections,
    ...holdingCollections, ...recurringCollections, ...sourceOnlyLoanCollection,
    ...mortgageEvidenceCollection, ...loanChangeEventCollection, ...mortgageBankLayoutCollection,
    "categories"], requiresHouseholdShares: true },
  "24": { requiredCollections: [...coverageCollections, ...propertyCollections, ...loanCollections,
    ...holdingCollections, ...recurringCollections, ...sourceOnlyLoanCollection,
    ...mortgageEvidenceCollection, ...loanChangeEventCollection, ...mortgageBankLayoutCollection,
    "mortgagePaymentDecisions", "categories"], requiresHouseholdShares: true },
  "25": { requiredCollections: [...coverageCollections, ...propertyCollections, ...loanCollections,
    ...holdingCollections, ...recurringCollections, ...sourceOnlyLoanCollection,
    ...mortgageEvidenceCollection, ...loanChangeEventCollection, ...mortgageBankLayoutCollection,
    "mortgagePaymentDecisions", "mortgageHistoricalPaymentDecisions", "categories"],
    requiresHouseholdShares: true },
  "27": { requiredCollections: [...coverageCollections, ...propertyCollections, ...loanCollections,
    ...holdingCollections, ...recurringCollections, ...sourceOnlyLoanCollection,
    ...mortgageEvidenceCollection, ...loanChangeEventCollection, ...mortgageBankLayoutCollection,
    "mortgagePaymentDecisions", "mortgageHistoricalPaymentDecisions", "categories"], requiresHouseholdShares: true },
  "28": { requiredCollections: [...coverageCollections, ...propertyCollections, ...loanCollections,
    ...holdingCollections, ...recurringCollections, ...sourceOnlyLoanCollection,
    ...mortgageEvidenceCollection, ...loanChangeEventCollection, ...mortgageBankLayoutCollection,
    "mortgagePaymentDecisions", "mortgageHistoricalPaymentDecisions", "mortgageManualTermCorrections",
    "categories"], requiresHouseholdShares: true },
  "29": { requiredCollections: [...coverageCollections, ...propertyCollections, ...loanCollections,
    ...holdingCollections, ...recurringCollections, ...sourceOnlyLoanCollection,
    ...mortgageEvidenceCollection, ...loanChangeEventCollection, ...mortgageBankLayoutCollection,
    "mortgagePaymentDecisions", "mortgageHistoricalPaymentDecisions", "mortgageManualTermCorrections",
    "mortgagePaymentScopes", "categories"],
    requiresHouseholdShares: true },
  "30": { requiredCollections: [...coverageCollections, ...propertyCollections, ...loanCollections,
    ...holdingCollections, ...recurringCollections, ...sourceOnlyLoanCollection,
    ...mortgageEvidenceCollection, ...loanChangeEventCollection, ...mortgageBankLayoutCollection,
    "mortgagePaymentDecisions", "mortgageHistoricalPaymentDecisions", "mortgageManualTermCorrections",
    "mortgagePaymentScopes", "mortgagePaymentGroupReviews", "categories"], requiresHouseholdShares: true },
  "31": { requiredCollections: [...coverageCollections, ...propertyCollections, ...loanCollections,
    ...holdingCollections, ...recurringCollections, ...sourceOnlyLoanCollection,
    ...mortgageEvidenceCollection, ...loanChangeEventCollection, ...mortgageBankLayoutCollection,
    "mortgagePaymentDecisions", "mortgageHistoricalPaymentDecisions", "mortgageManualTermCorrections",
    "mortgagePaymentScopes", "mortgagePaymentGroupReviews", "categories"], requiresHouseholdShares: true },
  [SNAPSHOT_VERSION]: { requiredCollections: [...coverageCollections, ...propertyCollections, ...loanCollections,
    ...holdingCollections, ...recurringCollections, ...sourceOnlyLoanCollection,
    ...mortgageEvidenceCollection, ...loanChangeEventCollection, ...mortgageBankLayoutCollection,
    "mortgagePaymentDecisions", "mortgageHistoricalPaymentDecisions", "mortgageManualTermCorrections",
    "mortgagePaymentScopes", "mortgagePaymentGroupReviews", "categories"], requiresHouseholdShares: true },
};

function validateMortgagePaymentDecisions(
  values: readonly unknown[],
  householdId: string,
  accountIds: ReadonlySet<string>,
  versions: ReadonlyMap<string, string>,
  snapshotPath: string,
  allowsReview: boolean
): MortgagePaymentDecision[] {
  const decisions = values.map((value): MortgagePaymentDecision => {
    const reversalOfDecisionId = isRecord(value) ? value["reversalOfDecisionId"] : undefined;
    const reversalTransactionId = isRecord(value) ? value["reversalTransactionId"] : undefined;
    const reversalTransactionRevision = isRecord(value) ? value["reversalTransactionRevision"] : undefined;
    const isReversal = isRecord(value) && value["action"] === "reverse";
    if (!isRecord(value) ||
        typeof value.id !== "string" || typeof value.sequence !== "number" ||
        typeof value.householdId !== "string" || typeof value.loanId !== "string" ||
        (value.loanPartId !== null && typeof value.loanPartId !== "string") ||
        typeof value.periodStartIso !== "string" || typeof value.periodEndExclusiveIso !== "string" ||
        typeof value.accountId !== "string" || typeof value.obligationId !== "string" ||
        typeof value.sourceVersionId !== "string" || typeof value.transactionId !== "string" ||
        typeof value.obligationRevision !== "string" || typeof value.transactionRevision !== "string" ||
        (value.action !== "confirm" && value.action !== "reconfirm" &&
          !(allowsReview && value.action === "review") &&
          value.action !== "reject" && value.action !== "unlink" && value.action !== "reverse") ||
        (isReversal
          ? typeof reversalOfDecisionId !== "string" || typeof reversalTransactionId !== "string" ||
            typeof reversalTransactionRevision !== "string"
          : reversalOfDecisionId !== undefined || reversalTransactionId !== undefined ||
            reversalTransactionRevision !== undefined) ||
        (value.matchMethod !== undefined && value.matchMethod !== "manual" &&
          value.matchMethod !== "automatic") ||
        (value.decisionOrigin !== undefined && value.decisionOrigin !== "user" &&
          value.decisionOrigin !== "automatic") ||
        typeof value.recordedAtIso !== "string" || value.householdId !== householdId ||
        !accountIds.has(value.accountId) || versions.get(value.sourceVersionId) !== value.loanId) {
      throw new Error(`Invalid snapshot mortgage payment decisions: ${snapshotPath}`);
    }
    return {
      id: value.id,
      sequence: value.sequence,
      householdId: value.householdId,
      loanId: value.loanId,
      loanPartId: value.loanPartId,
      periodStartIso: value.periodStartIso,
      periodEndExclusiveIso: value.periodEndExclusiveIso,
      accountId: value.accountId,
      obligationId: value.obligationId,
      sourceVersionId: value.sourceVersionId,
      transactionId: value.transactionId,
      obligationRevision: value.obligationRevision,
      transactionRevision: value.transactionRevision,
      action: value.action,
      ...(typeof reversalOfDecisionId !== "string"
        ? {}
        : { reversalOfDecisionId }),
      ...(typeof reversalTransactionId !== "string"
        ? {}
        : { reversalTransactionId }),
      ...(typeof reversalTransactionRevision !== "string"
        ? {}
        : { reversalTransactionRevision }),
      ...(value.matchMethod === undefined ? {} : { matchMethod: value.matchMethod }),
      ...(value.decisionOrigin === undefined ? {} : { decisionOrigin: value.decisionOrigin }),
      recordedAtIso: value.recordedAtIso,
    };
  });
  try {
    assessMortgagePaymentDecisions(decisions);
  } catch (error) {
    throw new Error(`Invalid snapshot mortgage payment decisions: ${snapshotPath}`, { cause: error });
  }
  return decisions;
}

function validateHistoricalMortgagePaymentDecisions(
  values: readonly unknown[],
  householdId: string,
  accountIds: ReadonlySet<string>,
  loanIds: ReadonlySet<string>,
  scheduled: readonly MortgagePaymentDecision[],
  snapshotPath: string
): MortgageHistoricalPaymentDecision[] {
  const decisions = values.map((value): MortgageHistoricalPaymentDecision => {
    if (!isRecord(value) || typeof value.id !== "string" || typeof value.sequence !== "number" ||
        typeof value.householdId !== "string" || typeof value.loanId !== "string" ||
        typeof value.accountId !== "string" || typeof value.transactionId !== "string" ||
        typeof value.loanRevision !== "string" || typeof value.transactionRevision !== "string" ||
        (value.action !== "confirm" && value.action !== "unlink") ||
        typeof value.recordedAtIso !== "string" || value.householdId !== householdId ||
        !accountIds.has(value.accountId) || !loanIds.has(value.loanId)) {
      throw new Error(`Invalid snapshot historical mortgage payment decisions: ${snapshotPath}`);
    }
    return {
      id: value.id, sequence: value.sequence, householdId: value.householdId, loanId: value.loanId,
      accountId: value.accountId, transactionId: value.transactionId, loanRevision: value.loanRevision,
      transactionRevision: value.transactionRevision, action: value.action, recordedAtIso: value.recordedAtIso,
    };
  });
  try {
    const active = getActiveMortgageHistoricalPaymentDecisions(decisions);
    const scheduledTransactions = new Set(assessMortgagePaymentDecisions(scheduled).unavailableTransactionIds);
    if (active.some((decision) => scheduledTransactions.has(decision.transactionId))) {
      throw new Error("Mortgage payment has multiple active associations.");
    }
  } catch (error) {
    throw new Error(`Invalid snapshot historical mortgage payment decisions: ${snapshotPath}`, { cause: error });
  }
  return decisions;
}

function isSupportedSnapshotVersion(value: unknown): value is keyof typeof snapshotCapabilities {
  return value === "27" || value === "28" || value === "29" || value === "30" || value === "31" || value === SNAPSHOT_VERSION;
}

export function validateBackupSnapshot(value: unknown, snapshotPath: string): BackupSnapshot {
  if (!isRecord(value) || !isRecord(value.metadata)) {
    throw new Error(`Invalid snapshot structure: ${snapshotPath}`);
  }

  const metadata = value.metadata;
  if (!isSupportedSnapshotVersion(metadata.version)) {
    throw new Error(
      `Unsupported snapshot version: ${String(metadata.version ?? "unknown")}. Supported: 27, ${SNAPSHOT_VERSION}`
    );
  }
  const capabilities = snapshotCapabilities[metadata.version];
  const hasCategoryCatalog = capabilities.requiredCollections.some((collection) => collection === "categories");
  if (hasCategoryCatalog && !Array.isArray(value.categories)) {
    throw new Error(`Invalid snapshot categories: ${snapshotPath}`);
  }
  if (
    (metadata.version === "16" || metadata.version === "17" || metadata.version === "18" ||
      metadata.version === "19" || metadata.version === "20" || metadata.version === "21" ||
      metadata.version === "22" || metadata.version === "23" || metadata.version === "24" ||
      metadata.version === "25" || metadata.version === "27" || metadata.version === "28" ||
      metadata.version === "29" || metadata.version === "30" || metadata.version === "31" ||
      metadata.version === SNAPSHOT_VERSION) &&
    (!isRecord(value.recoveryHistory) || !Array.isArray(value.recoveryHistory.transactionCategoryEdits))
  ) {
    throw new Error(`Invalid snapshot transaction category edit history: ${snapshotPath}`);
  }
  if ((metadata.version === "11" || metadata.version === "12" || metadata.version === "14" ||
      metadata.version === "16" ||
      metadata.version === "17" ||
      metadata.version === "18" ||
      metadata.version === "19" ||
      metadata.version === "20" ||
      metadata.version === "21" ||
      metadata.version === "22" || metadata.version === "23" || metadata.version === "24" ||
      metadata.version === "25" || metadata.version === "27" || metadata.version === "28" ||
      metadata.version === "29" || metadata.version === "30" || metadata.version === "31" ||
      metadata.version === SNAPSHOT_VERSION) &&
    value.reportingPeriodRule === undefined) {
    throw new Error(`Invalid snapshot reportingPeriodRule: ${snapshotPath}`);
  }
  let reportingPeriodRule: ReportingPeriodRule;
  try {
    reportingPeriodRule = value.reportingPeriodRule === undefined
      ? DEFAULT_REPORTING_PERIOD_RULE
      : validateReportingPeriodRule(value.reportingPeriodRule);
  } catch (error) {
    throw new Error(`Invalid snapshot reportingPeriodRule: ${snapshotPath}`, { cause: error });
  }

  if (
    typeof metadata.createdAtIso !== "string" ||
    Number.isNaN(Date.parse(metadata.createdAtIso))
  ) {
    throw new Error(`Invalid snapshot creation timestamp: ${snapshotPath}`);
  }

  const collections = ["accounts", "transactions", "importJobs", "monthlyCategoryTargets"] as const;
  for (const collectionName of collections) {
    if (!Array.isArray(value[collectionName])) {
      throw new Error(`Invalid snapshot ${collectionName} collection: ${snapshotPath}`);
    }
  }

  const accounts = value.accounts as unknown[];
  const transactions = value.transactions as unknown[];
  const importJobs = value.importJobs as unknown[];
  const monthlyCategoryTargets = value.monthlyCategoryTargets as unknown[];
  const pendingObservations = value.pendingObservations === undefined
    ? []
    : value.pendingObservations;
  if (!Array.isArray(pendingObservations)) {
    throw new Error(`Invalid snapshot pendingObservations collection: ${snapshotPath}`);
  }
  const accountStatementCoveragePeriods = value.accountStatementCoveragePeriods === undefined
    ? []
    : value.accountStatementCoveragePeriods;
  const accountBalanceCheckpoints = value.accountBalanceCheckpoints === undefined
    ? []
    : value.accountBalanceCheckpoints;
  const exchangeRates = value.exchangeRates === undefined ? [] : value.exchangeRates;
  const properties = value.properties === undefined ? [] : value.properties;
  const propertyValuations = value.propertyValuations === undefined
    ? []
    : value.propertyValuations;
  const holdings = value.holdings === undefined ? [] : value.holdings;
  const holdingValuations = value.holdingValuations === undefined
    ? []
    : value.holdingValuations;
  const loanRecords = value.loanRecords === undefined ? [] : value.loanRecords;
  const sourceOnlyLoanRecords = value.sourceOnlyLoanRecords === undefined ? [] : value.sourceOnlyLoanRecords;
  const mortgageEvidenceVersions = value.mortgageEvidenceVersions === undefined
    ? []
    : value.mortgageEvidenceVersions;
  const mortgageEvidenceLifecycleEvents = value.mortgageEvidenceLifecycleEvents === undefined
    ? []
    : value.mortgageEvidenceLifecycleEvents;
  const mortgageManualTermCorrections = value.mortgageManualTermCorrections === undefined
    ? []
    : value.mortgageManualTermCorrections;
  const mortgageBankLayoutMappings = value.mortgageBankLayoutMappings === undefined
    ? []
    : value.mortgageBankLayoutMappings;
  const mortgagePaymentDecisionValues = value.mortgagePaymentDecisions === undefined
    ? []
    : value.mortgagePaymentDecisions;
  const mortgagePaymentGroupReviewValues = value.mortgagePaymentGroupReviews === undefined
    ? []
    : value.mortgagePaymentGroupReviews;
  const historicalMortgagePaymentDecisionValues = value.mortgageHistoricalPaymentDecisions === undefined
    ? []
    : value.mortgageHistoricalPaymentDecisions;
  const paymentScopeValues = value.mortgagePaymentScopes === undefined ? [] : value.mortgagePaymentScopes;
  const loanBalanceSnapshots = value.loanBalanceSnapshots === undefined
    ? []
    : value.loanBalanceSnapshots;
  const loanChangeEvents = value.loanChangeEvents === undefined ? [] : value.loanChangeEvents;
  const recurringCommitments = value.recurringCommitments === undefined
    ? []
    : value.recurringCommitments;
  const recurringCommitmentPaymentLinks = value.recurringCommitmentPaymentLinks === undefined
    ? []
    : value.recurringCommitmentPaymentLinks;
  const recurringCommitmentDecisions = value.recurringCommitmentDecisions === undefined
    ? []
    : value.recurringCommitmentDecisions;
  if (
    !Array.isArray(accountStatementCoveragePeriods) ||
    !Array.isArray(accountBalanceCheckpoints) ||
    !Array.isArray(exchangeRates) ||
    !Array.isArray(properties) ||
    !Array.isArray(propertyValuations) ||
    !Array.isArray(holdings) ||
    !Array.isArray(holdingValuations) ||
    !Array.isArray(loanRecords) ||
    !Array.isArray(sourceOnlyLoanRecords) ||
    !Array.isArray(mortgageEvidenceVersions) ||
    !Array.isArray(mortgageEvidenceLifecycleEvents) ||
    !Array.isArray(mortgageManualTermCorrections) ||
    !Array.isArray(mortgageBankLayoutMappings) ||
    !Array.isArray(mortgagePaymentDecisionValues) ||
    !Array.isArray(mortgagePaymentGroupReviewValues) ||
    !Array.isArray(historicalMortgagePaymentDecisionValues) ||
    !Array.isArray(paymentScopeValues) ||
    !Array.isArray(loanBalanceSnapshots) ||
    !Array.isArray(loanChangeEvents) ||
    !Array.isArray(recurringCommitments) ||
    !Array.isArray(recurringCommitmentPaymentLinks) ||
    !Array.isArray(recurringCommitmentDecisions) ||
    capabilities.requiredCollections.some(collection => value[collection] === undefined)
  ) {
    throw new Error(
      `Invalid snapshot registry, account coverage, exchange-rate, or holding collections: ${snapshotPath}`
    );
  }

  if (
    !Number.isInteger(metadata.transactionCount) ||
    metadata.transactionCount !== transactions.length
  ) {
    throw new Error(`Snapshot transaction count does not match its transaction collection: ${snapshotPath}`);
  }

  if (!Number.isInteger(metadata.accountCount) || metadata.accountCount !== accounts.length) {
    throw new Error(`Snapshot account count does not match its account collection: ${snapshotPath}`);
  }

  validateHousehold(value.household, snapshotPath);
  let categories: Category[] = [];
  if (hasCategoryCatalog) {
    const collection = value.categories;
    validateCategories(collection, value.household.id, snapshotPath);
    categories = collection.map(validateCategoryRecord);
  }
  validateImportJobs(importJobs, value.household.id, snapshotPath);
  validateAccounts(accounts, value.household.id, snapshotPath);
  const accountIds = new Set(accounts.map((account) => account.id));
  const accountCurrencies = new Map(
    accounts.map((account) => [account.id, account.currencyCode] as const)
  );
  const recoveryHistory = hasCategoryCatalog
    ? validateRecoveryHistory(value.recoveryHistory, value.household.id, accountIds,
      new Set(importJobs.map((job) => job.id)), categories.map((category) => category.id), snapshotPath,
      new Set(transactions.flatMap((transaction) =>
        isRecord(transaction) && typeof transaction.id === "string" ? [transaction.id] : []
      )))
    : { merchantCorrections: [], transactionCategoryEdits: [], sameMerchantPropagations: [], importOperations: [] };
  const { requiresHouseholdShares } = capabilities;
  validateProperties(properties, value.household.id, snapshotPath, requiresHouseholdShares);
  validatePropertyValuations(
    propertyValuations,
    new Set(properties.map((property) => property.id)),
    snapshotPath
  );
  validateHoldings(holdings, value.household.id, snapshotPath);
  validateHoldingValuations(
    holdingValuations,
    new Set(holdings.map((holding) => holding.id)),
    snapshotPath
  );
  validateLoanRecords(
    loanRecords,
    value.household.id,
    new Set(properties.map((property) => property.id)),
    snapshotPath,
    requiresHouseholdShares
  );
  validateSourceOnlyLoanRecords(
    sourceOnlyLoanRecords,
    value.household.id,
    new Set(properties.map((property) => property.id)),
    snapshotPath,
    requiresHouseholdShares,
    new Set(loanRecords.map((loan) => loan.id))
  );
  const validLoanIds = new Set([...loanRecords, ...sourceOnlyLoanRecords].map((loan) => loan.id));
  const householdId = value.household.id;
  const scopeLoanIds = new Set<string>();
  const mortgagePaymentScopes = paymentScopeValues.map((setting) => {
    if (!isMortgagePaymentScopeSetting(setting) || setting.householdId !== householdId ||
        !accountIds.has(setting.accountId) || !validLoanIds.has(setting.loanId) || scopeLoanIds.has(setting.loanId)) {
      throw new Error(`Invalid snapshot mortgage payment scope: ${snapshotPath}`);
    }
    scopeLoanIds.add(setting.loanId);
    return setting;
  });
  validateMortgageEvidenceVersions(
    mortgageEvidenceVersions,
    value.household.id,
    new Set([...loanRecords, ...sourceOnlyLoanRecords].map((loan) => loan.id)),
    snapshotPath
  );
  if (metadata.version !== "30" && metadata.version !== "31" && metadata.version !== SNAPSHOT_VERSION && mortgageEvidenceVersions.some((version) =>
    version.termComparisons.some((comparison) => comparison.field === "effectiveAnnualRateBasisPoints")
  )) {
    throw new Error(`Invalid snapshot mortgage evidence versions: ${snapshotPath}`);
  }
  if (metadata.version !== "30" && metadata.version !== "31" && metadata.version !== SNAPSHOT_VERSION && mortgageManualTermCorrections.length > 0) {
    throw new Error(`Invalid snapshot mortgage manual term corrections: ${snapshotPath}`);
  }
  const mortgagePaymentDecisions = validateMortgagePaymentDecisions(
    mortgagePaymentDecisionValues,
    value.household.id,
    accountIds,
    new Map(mortgageEvidenceVersions.map((version) => [version.id, version.loanId])),
    snapshotPath,
    metadata.version === SNAPSHOT_VERSION
  );
  const mortgagePaymentGroupReviews = mortgagePaymentGroupReviewValues.map(
    (review): MortgagePaymentGroupReviewRecord => {
      if (!isMortgagePaymentGroupReviewRecord(review) ||
          review.householdId !== householdId || !accountIds.has(review.accountId)) {
        throw new Error(`Invalid snapshot mortgage payment group review: ${snapshotPath}`);
      }
      return review;
    }
  );
  const groupReviewKeys = mortgagePaymentGroupReviews.map((review) =>
    JSON.stringify([review.accountId, review.reviewId])
  );
  if (new Set(groupReviewKeys).size !== groupReviewKeys.length) {
    throw new Error(`Duplicate snapshot mortgage payment group review: ${snapshotPath}`);
  }
  const mortgageHistoricalPaymentDecisions = validateHistoricalMortgagePaymentDecisions(
    historicalMortgagePaymentDecisionValues, value.household.id, accountIds,
    new Set([...loanRecords, ...sourceOnlyLoanRecords].map((loan) => loan.id)),
    mortgagePaymentDecisions, snapshotPath
  );
  validateMortgageEvidenceLifecycleEvents(
    mortgageEvidenceLifecycleEvents,
    value.household.id,
    new Set([...loanRecords, ...sourceOnlyLoanRecords].map((loan) => loan.id)),
    mortgageEvidenceVersions,
    snapshotPath,
    metadata.version === "22" || metadata.version === "23" || metadata.version === "24" ||
    metadata.version === "25" || metadata.version === "27" || metadata.version === "28" ||
    metadata.version === "29" || metadata.version === "30" || metadata.version === "31" ||
      metadata.version === SNAPSHOT_VERSION
  );
  validateMortgageManualTermCorrections(
    mortgageManualTermCorrections,
    value.household.id,
    [...loanRecords, ...sourceOnlyLoanRecords],
    mortgageEvidenceVersions,
    mortgageEvidenceLifecycleEvents,
    snapshotPath
  );
  validateMortgageBankLayoutMappings(
    mortgageBankLayoutMappings,
    value.household.id,
    snapshotPath
  );
  validateLoanBalanceSnapshots(
    loanBalanceSnapshots,
    metadata.version === "30" || metadata.version === "31" || metadata.version === SNAPSHOT_VERSION
      ? [...loanRecords, ...sourceOnlyLoanRecords] : loanRecords,
    snapshotPath
  );
  validateLoanChangeEvents(
    loanChangeEvents,
    value.household.id,
    new Set((metadata.version === "23" || metadata.version === "24" || metadata.version === "25" ||
      metadata.version === "27" || metadata.version === "28" || metadata.version === "29" || metadata.version === "30" || metadata.version === "31" ||
      metadata.version === SNAPSHOT_VERSION
      ? [...loanRecords, ...sourceOnlyLoanRecords]
      : loanRecords).map((loan) => loan.id)),
    snapshotPath
  );
  validateTargets(monthlyCategoryTargets, snapshotPath);
  if (metadata.version !== "1") {
    validateMerchantCategoryRules(value.merchantCategoryRules, snapshotPath);
  }
  validateTransactions(
    transactions,
    value.household.id,
    accountIds,
    new Set(importJobs.map((importJob) => importJob.id)),
    snapshotPath,
    hasCategoryCatalog ? categories.map((category) => category.id) : undefined,
  );
  validatePendingObservations(
    pendingObservations,
    value.household.id,
    accountIds,
    new Set(importJobs.map((importJob) => importJob.id)),
    new Set(transactions.map((transaction) => transaction.id)),
    snapshotPath
  );
  validateRecurringCommitments(recurringCommitments, value.household.id, snapshotPath);
  validateRecurringCommitmentPaymentLinks(
    recurringCommitmentPaymentLinks,
    recurringCommitments,
    transactions,
    pendingObservations,
    accounts,
    snapshotPath
  );
  validateRecurringCommitmentDecisions(
    recurringCommitmentDecisions,
    recurringCommitments,
    snapshotPath
  );
  validateAccountStatementCoveragePeriods(
    accountStatementCoveragePeriods,
    accountCurrencies,
    new Set(importJobs.map((importJob) => importJob.id)),
    snapshotPath
  );
  validateAccountBalanceCheckpoints(
    accountBalanceCheckpoints,
    accountCurrencies,
    snapshotPath
  );
  validateExchangeRates(exchangeRates, snapshotPath);
  if (hasCategoryCatalog) {
    const categoryIds = new Set(categories.map((category) => category.id));
    let referencedIds: string[];
    try {
      referencedIds = collectCategoryReferenceIds(value);
    } catch (error) {
      throw new Error(`Invalid snapshot categories: ${snapshotPath}`, { cause: error });
    }
    if (referencedIds.some((id) => !categoryIds.has(id))) {
      throw new Error(`Invalid snapshot categories: a referenced category is missing: ${snapshotPath}`);
    }
  }

  return {
    ...(value as unknown as BackupSnapshot),
    categories,
    recoveryHistory,
    accountStatementCoveragePeriods,
    accountBalanceCheckpoints,
    exchangeRates,
    properties: properties.map((property) => ({
      ...property,
      ownershipShareBasisPoints: defaultHouseholdShare(property.ownershipShareBasisPoints, "Property ownership share"),
    })),
    propertyValuations,
    holdings,
    holdingValuations,
    loanRecords: loanRecords.map((loan) => ({
      ...loan,
      responsibilityShareBasisPoints: defaultHouseholdShare(loan.responsibilityShareBasisPoints, "Loan responsibility share"),
    })),
    sourceOnlyLoanRecords,
    loanBalanceSnapshots,
    loanChangeEvents,
    mortgageEvidenceVersions,
    mortgageEvidenceLifecycleEvents,
    mortgageManualTermCorrections,
    mortgageBankLayoutMappings,
    mortgagePaymentDecisions,
    mortgagePaymentGroupReviews,
    mortgagePaymentScopes,
    mortgageHistoricalPaymentDecisions,
    recurringCommitments,
    recurringCommitmentPaymentLinks,
    recurringCommitmentDecisions,
    reportingPeriodRule,
  };
}
