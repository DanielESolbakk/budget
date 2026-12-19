import { writeFileSync } from "node:fs";
import { defaultHouseholdShare } from "../../domain/householdShareValidation.js";
import { validateReportingPeriodRule } from "../../shared/applicationPreferences.js";
import { seedCategoryCatalog } from "../../domain/categorization/categoryCatalog.js";
import { validateRecoveryHistory } from "./snapshotHistoryValidation.js";
import {
  SNAPSHOT_VERSION,
  type BackupSnapshot,
  type BackupSnapshotFileOutput,
  type CreateBackupSnapshotInput,
  type LedgerSnapshotData,
} from "../../domain/backup/snapshotContract.js";

function sortJsonValueRecursively(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => sortJsonValueRecursively(item));
  }

  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([leftKey], [rightKey]) => leftKey.localeCompare(rightKey))
        .map(([key, nestedValue]) => [key, sortJsonValueRecursively(nestedValue)])
    );
  }

  return value;
}

/**
 * Builds a deterministic `BackupSnapshot` from the provided ledger data.
 *
 * All collections are sorted by `id` ascending so that identical ledger state
 * produces identical JSON when serialized.
 */
export function buildBackupSnapshot(input: LedgerSnapshotData): BackupSnapshot {
  const createdAtIso = input.createdAtIso ?? new Date().toISOString();
  const categories = seedCategoryCatalog({
    householdId: input.household.id,
    categories: input.categories ?? [],
    createdAtIso,
  }).sort((left, right) => left.id.localeCompare(right.id));

  const accounts = [...input.accounts].sort((a, b) => a.id.localeCompare(b.id));
  const transactions = [...input.transactions].sort((a, b) => a.id.localeCompare(b.id));
  const pendingObservations = [...(input.pendingObservations ?? [])].sort((a, b) =>
    a.id.localeCompare(b.id)
  );
  const importJobs = [...input.importJobs].sort((a, b) => a.id.localeCompare(b.id));
  const recoveryHistory = validateRecoveryHistory(input.recoveryHistory ?? {
    merchantCorrections: [], transactionCategoryEdits: [], sameMerchantPropagations: [], importOperations: [],
  }, input.household.id, new Set(accounts.map((account) => account.id)),
  new Set(importJobs.map((job) => job.id)), categories.map((category) => category.id), "backup",
  new Set(transactions.map((transaction) => transaction.id)));
  recoveryHistory.merchantCorrections.sort((left, right) => left.id.localeCompare(right.id));
  recoveryHistory.transactionCategoryEdits.sort((left, right) => left.id.localeCompare(right.id));
  recoveryHistory.sameMerchantPropagations.sort((left, right) => left.id.localeCompare(right.id));
  recoveryHistory.importOperations.sort((left, right) => left.importJobId.localeCompare(right.importJobId));
  for (const operation of recoveryHistory.sameMerchantPropagations) {
    operation.changes.sort((left, right) => left.transactionId.localeCompare(right.transactionId));
  }
  for (const operation of recoveryHistory.importOperations) {
    operation.transactionBaselines.sort((left, right) => left.transactionId.localeCompare(right.transactionId));
  }
  const monthlyCategoryTargets = [...input.monthlyCategoryTargets].sort((a, b) => {
    const byMonth = a.yearMonth.localeCompare(b.yearMonth);
    return byMonth !== 0 ? byMonth : a.categoryId.localeCompare(b.categoryId);
  });
  const merchantCategoryRules = [...(input.merchantCategoryRules ?? [])].sort(
    (left, right) =>
      left.merchantAlias.localeCompare(right.merchantAlias) ||
      left.categoryId.localeCompare(right.categoryId)
  );
  const accountStatementCoveragePeriods = [
    ...(input.accountStatementCoveragePeriods ?? []),
  ].sort((left, right) =>
    left.accountId.localeCompare(right.accountId) ||
    left.startDateIso.localeCompare(right.startDateIso) ||
    left.id.localeCompare(right.id)
  );
  const accountBalanceCheckpoints = [...(input.accountBalanceCheckpoints ?? [])].sort(
    (left, right) =>
      left.accountId.localeCompare(right.accountId) ||
      left.dateIso.localeCompare(right.dateIso) ||
      left.recordedAtIso.localeCompare(right.recordedAtIso) ||
      left.id.localeCompare(right.id)
  );
  const exchangeRates = [...(input.exchangeRates ?? [])].sort(
    (left, right) =>
      left.currencyCode.localeCompare(right.currencyCode) ||
      left.effectiveDate.localeCompare(right.effectiveDate) ||
      left.kind.localeCompare(right.kind) ||
      left.id.localeCompare(right.id)
  );
  const properties = (input.properties ?? []).map((property) => ({
    ...property,
    ownershipShareBasisPoints: defaultHouseholdShare(property.ownershipShareBasisPoints, "Property ownership share"),
  })).sort((left, right) =>
    left.id.localeCompare(right.id)
  );
  const propertyValuations = [...(input.propertyValuations ?? [])].sort(
    (left, right) =>
      left.propertyId.localeCompare(right.propertyId) ||
      left.effectiveDateIso.localeCompare(right.effectiveDateIso) ||
      left.recordedAtIso.localeCompare(right.recordedAtIso) ||
      left.id.localeCompare(right.id)
  );
  const holdings = [...(input.holdings ?? [])].sort((left, right) =>
    left.id.localeCompare(right.id)
  );
  const holdingValuations = [...(input.holdingValuations ?? [])].sort(
    (left, right) =>
      left.holdingId.localeCompare(right.holdingId) ||
      left.effectiveDateIso.localeCompare(right.effectiveDateIso) ||
      left.recordedAtIso.localeCompare(right.recordedAtIso) ||
      left.id.localeCompare(right.id)
  );
  const loanRecords = (input.loanRecords ?? []).map((loan) => ({
    ...loan,
    responsibilityShareBasisPoints: defaultHouseholdShare(loan.responsibilityShareBasisPoints, "Loan responsibility share"),
  })).sort((left, right) =>
    left.id.localeCompare(right.id)
  );
  const sourceOnlyLoanRecords = [...(input.sourceOnlyLoanRecords ?? [])].sort((left, right) =>
    left.id.localeCompare(right.id)
  );
  const loanBalanceSnapshots = [...(input.loanBalanceSnapshots ?? [])].sort(
    (left, right) =>
      left.loanId.localeCompare(right.loanId) ||
      left.effectiveDateIso.localeCompare(right.effectiveDateIso) ||
      left.recordedAtIso.localeCompare(right.recordedAtIso) ||
      left.id.localeCompare(right.id)
  );
  const loanChangeEvents = [...(input.loanChangeEvents ?? [])].sort(
    (left, right) =>
      left.recordedAtIso.localeCompare(right.recordedAtIso) ||
      left.id.localeCompare(right.id)
  );
  const mortgageEvidenceVersions = [...(input.mortgageEvidenceVersions ?? [])].sort(
    (left, right) =>
      left.loanId.localeCompare(right.loanId) ||
      left.versionNumber - right.versionNumber ||
      left.id.localeCompare(right.id)
  );
  const mortgageEvidenceLifecycleEvents = [
    ...(input.mortgageEvidenceLifecycleEvents ?? []),
  ].sort(
    (left, right) =>
      left.recordedAtIso.localeCompare(right.recordedAtIso) ||
      left.id.localeCompare(right.id)
  );
  const mortgageManualTermCorrections = [...(input.mortgageManualTermCorrections ?? [])]
    .sort((left, right) =>
      left.recordedAtIso.localeCompare(right.recordedAtIso) || left.id.localeCompare(right.id)
    );
  const mortgageBankLayoutMappings = [
    ...(input.mortgageBankLayoutMappings ?? []),
  ].sort((left, right) =>
    left.variantName.localeCompare(right.variantName) ||
    left.id.localeCompare(right.id)
  );
  const recurringCommitments = [...(input.recurringCommitments ?? [])].sort(
    (left, right) => left.id.localeCompare(right.id)
  );
  const recurringCommitmentPaymentLinks = [
    ...(input.recurringCommitmentPaymentLinks ?? []),
  ].sort((left, right) =>
    left.commitmentId.localeCompare(right.commitmentId) ||
    left.occurrenceDateIso.localeCompare(right.occurrenceDateIso) ||
    left.id.localeCompare(right.id)
  );
  const recurringCommitmentDecisions = [
    ...(input.recurringCommitmentDecisions ?? []),
  ].sort((left, right) =>
    left.commitmentId.localeCompare(right.commitmentId) ||
    left.decidedAtIso.localeCompare(right.decidedAtIso) ||
    left.id.localeCompare(right.id)
  );
  return {
    metadata: {
      version: SNAPSHOT_VERSION,
      createdAtIso,
      transactionCount: transactions.length,
      accountCount: accounts.length,
    },
    household: input.household,
    categories,
    recoveryHistory,
    accounts,
    transactions,
    ...(pendingObservations.length === 0 ? {} : { pendingObservations }),
    importJobs,
    monthlyCategoryTargets,
    merchantCategoryRules,
    accountStatementCoveragePeriods,
    accountBalanceCheckpoints,
    exchangeRates,
    properties,
    propertyValuations,
    holdings,
    holdingValuations,
    loanRecords,
    sourceOnlyLoanRecords,
    loanBalanceSnapshots,
    loanChangeEvents,
    mortgageEvidenceVersions,
    mortgageEvidenceLifecycleEvents,
    mortgageManualTermCorrections,
    mortgageBankLayoutMappings,
    mortgagePaymentDecisions: [...(input.mortgagePaymentDecisions ?? [])]
      .sort((left, right) => left.sequence - right.sequence),
    mortgagePaymentGroupReviews: [...(input.mortgagePaymentGroupReviews ?? [])]
      .sort((left, right) =>
        left.accountId.localeCompare(right.accountId) || left.reviewId.localeCompare(right.reviewId)
      ),
    mortgagePaymentScopes: [...(input.mortgagePaymentScopes ?? [])]
      .sort((left, right) => left.loanId.localeCompare(right.loanId)),
    mortgageHistoricalPaymentDecisions: [...(input.mortgageHistoricalPaymentDecisions ?? [])]
      .sort((left, right) => left.sequence - right.sequence),
    recurringCommitments,
    recurringCommitmentPaymentLinks,
    recurringCommitmentDecisions,
    reportingPeriodRule: validateReportingPeriodRule(
      input.reportingPeriodRule ?? { type: "calendar-month" }
    ),
  };
}

/**
 * Writes a backup snapshot to disk at the given output path.
 *
 * The snapshot is serialized as deterministic JSON (sorted keys, 2-space
 * indentation) so that byte-for-byte comparison is possible across runs.
 */
export function createBackupSnapshot(input: CreateBackupSnapshotInput): BackupSnapshotFileOutput {
  const snapshot = buildBackupSnapshot(input);
  const json = JSON.stringify(sortJsonValueRecursively(snapshot), null, 2) + "\n";
  writeFileSync(input.outputPath, json, "utf8");

  return {
    outputPath: input.outputPath,
    accountCount: snapshot.metadata.accountCount,
    transactionCount: snapshot.metadata.transactionCount,
    createdAtIso: snapshot.metadata.createdAtIso,
  };
}
