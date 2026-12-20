import { validateBackupSnapshot } from "./validateBackupSnapshot.js";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { BackupSnapshot } from "../../domain/backup/snapshotContract.js";
import { SNAPSHOT_VERSION } from "../../domain/backup/snapshotContract.js";
import {
  type BackupSnapshotSummary,
  type RestoreSnapshotInput,
  type RestoreSnapshotOutput,
} from "../../domain/backup/snapshotContract.js";

function readValidatedBackupSnapshot(
  snapshotPath: string,
  expectedContentHashSha256?: string
): { snapshot: BackupSnapshot; contentHashSha256: string } {
  const raw = readFileSync(snapshotPath);
  const contentHashSha256 = createHash("sha256").update(raw).digest("hex");
  if (
    expectedContentHashSha256 !== undefined &&
    contentHashSha256 !== expectedContentHashSha256
  ) {
    throw new Error("Snapshot changed since it was reviewed. Review it again before restoring.");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.toString("utf8")) as unknown;
  } catch {
    throw new Error(`Failed to parse snapshot file: ${snapshotPath}`);
  }

  return {
    snapshot: validateBackupSnapshot(parsed, snapshotPath),
    contentHashSha256,
  };
}

export function inspectBackupSnapshot(input: RestoreSnapshotInput): BackupSnapshotSummary {
  const { snapshot, contentHashSha256 } = readValidatedBackupSnapshot(input.snapshotPath);

  return {
    version: snapshot.metadata.version,
    householdName: snapshot.household.name,
    createdAtIso: snapshot.metadata.createdAtIso,
    accountCount: snapshot.metadata.accountCount,
    transactionCount: snapshot.metadata.transactionCount,
    contentHashSha256,
  };
}

/**
 * Reads a backup snapshot file and returns the equivalent ledger state.
 *
 * Throws when the snapshot file is missing, cannot be parsed, or was
 * produced by an incompatible snapshot version.
 */
export function restoreBackupSnapshot(input: RestoreSnapshotInput): RestoreSnapshotOutput {
  const { snapshot } = readValidatedBackupSnapshot(
    input.snapshotPath,
    input.expectedContentHashSha256
  );

  return {
    household: snapshot.household,
    ...(snapshot.metadata.version === "13" || snapshot.metadata.version === "14" ||
    snapshot.metadata.version === "15" ||
    snapshot.metadata.version === "16" ||
    snapshot.metadata.version === "17" ||
    snapshot.metadata.version === "18" ||
    snapshot.metadata.version === "19" ||
    snapshot.metadata.version === "20" ||
    snapshot.metadata.version === "21" ||
    snapshot.metadata.version === "22" ||
    snapshot.metadata.version === "23" ||
    snapshot.metadata.version === "24" ||
    snapshot.metadata.version === "25" ||
    snapshot.metadata.version === "27" ||
    snapshot.metadata.version === "28" ||
    snapshot.metadata.version === "29" ||
    snapshot.metadata.version === "30" ||
    snapshot.metadata.version === "31" ||
    snapshot.metadata.version === SNAPSHOT_VERSION
      ? { categories: snapshot.categories }
      : {}),
    ...(snapshot.metadata.version === "13" || snapshot.metadata.version === "14" ||
    snapshot.metadata.version === "15" ||
    snapshot.metadata.version === "16" ||
    snapshot.metadata.version === "17" ||
    snapshot.metadata.version === "18" ||
    snapshot.metadata.version === "19" ||
    snapshot.metadata.version === "20" ||
    snapshot.metadata.version === "21" ||
    snapshot.metadata.version === "22" ||
    snapshot.metadata.version === "23" ||
    snapshot.metadata.version === "24" ||
    snapshot.metadata.version === "25" ||
    snapshot.metadata.version === "27" ||
    snapshot.metadata.version === "28" ||
    snapshot.metadata.version === "29" ||
    snapshot.metadata.version === "30" ||
    snapshot.metadata.version === "31" ||
    snapshot.metadata.version === SNAPSHOT_VERSION
      ? { recoveryHistory: snapshot.recoveryHistory }
      : {}),
    accounts: snapshot.accounts,
    transactions: snapshot.transactions,
    ...(snapshot.pendingObservations === undefined
      ? {}
      : { pendingObservations: snapshot.pendingObservations }),
    importJobs: snapshot.importJobs,
    monthlyCategoryTargets: snapshot.monthlyCategoryTargets,
    merchantCategoryRules:
      snapshot.metadata.version === "1" ? [] : snapshot.merchantCategoryRules,
    accountStatementCoveragePeriods: snapshot.accountStatementCoveragePeriods,
    accountBalanceCheckpoints: snapshot.accountBalanceCheckpoints,
    exchangeRates: snapshot.exchangeRates,
    properties: snapshot.properties,
    propertyValuations: snapshot.propertyValuations,
    holdings: snapshot.holdings,
    holdingValuations: snapshot.holdingValuations,
    loanRecords: snapshot.loanRecords,
    sourceOnlyLoanRecords: snapshot.sourceOnlyLoanRecords,
    loanBalanceSnapshots: snapshot.loanBalanceSnapshots,
    loanChangeEvents: snapshot.loanChangeEvents,
    mortgageEvidenceVersions: snapshot.mortgageEvidenceVersions,
    mortgageEvidenceLifecycleEvents: snapshot.mortgageEvidenceLifecycleEvents,
    mortgageManualTermCorrections: snapshot.mortgageManualTermCorrections,
    mortgageBankLayoutMappings: snapshot.mortgageBankLayoutMappings,
    mortgagePaymentDecisions: snapshot.mortgagePaymentDecisions,
    mortgagePaymentGroupReviews: snapshot.mortgagePaymentGroupReviews,
    mortgagePaymentScopes: snapshot.mortgagePaymentScopes,
    mortgageHistoricalPaymentDecisions: snapshot.mortgageHistoricalPaymentDecisions,
    recurringCommitments: snapshot.recurringCommitments,
    recurringCommitmentPaymentLinks: snapshot.recurringCommitmentPaymentLinks,
    recurringCommitmentDecisions: snapshot.recurringCommitmentDecisions,
    reportingPeriodRule: snapshot.reportingPeriodRule,
    transactionCount: snapshot.transactions.length,
  };
}
