import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildBackupSnapshot } from "../../src/app/backup/createBackupSnapshot.js";
import { restoreBackupSnapshot } from "../../src/app/backup/restoreBackupSnapshot.js";

function snapshot(): Record<string, unknown> {
  return {
    ...buildBackupSnapshot({
      household: { id: "hh", name: "Synthetic", createdAtIso: "2026-01-01T00:00:00Z" },
      accounts: [{ id: "acc", householdId: "hh", name: "Current", currencyCode: "NOK" }],
      transactions: [],
      importJobs: [],
      monthlyCategoryTargets: [],
      createdAtIso: "2026-05-01T00:00:00Z",
    }),
  };
}

function withSnapshot(value: unknown, run: (snapshotPath: string) => void): void {
  const directory = mkdtempSync(join(tmpdir(), "budget-version-capabilities-"));
  const snapshotPath = join(directory, "snapshot.json");
  try {
    writeFileSync(snapshotPath, JSON.stringify(value), "utf8");
    run(snapshotPath);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

describe("backup version capabilities", () => {
  it("restores the current format", () => {
    withSnapshot(snapshot(), snapshotPath => {
      expect(restoreBackupSnapshot({ snapshotPath })).toMatchObject({
        household: { id: "hh", name: "Synthetic" },
        accounts: [{ id: "acc", currencyCode: "NOK" }],
        transactions: [],
        recoveryHistory: {
          merchantCorrections: [], sameMerchantPropagations: [], importOperations: [],
          transactionCategoryEdits: [],
        },
      });
    });
  });

  it("restores a version 28 backup without inventing a cash-scope decision", () => {
    const value = snapshot();
    value.metadata = { ...(value.metadata as object), version: "28" };
    delete value.mortgagePaymentScopes;
    withSnapshot(value, snapshotPath => {
      expect(restoreBackupSnapshot({ snapshotPath })).toMatchObject({
        mortgagePaymentScopes: [],
        recoveryHistory: {
          merchantCorrections: [], sameMerchantPropagations: [], importOperations: [],
          transactionCategoryEdits: [],
        },
      });

    });
  });

  it("restores a version 31 backup", () => {
    const value = snapshot();
    value.metadata = { ...(value.metadata as object), version: "31" };
    withSnapshot(value, snapshotPath => {
      expect(restoreBackupSnapshot({ snapshotPath })).toMatchObject({ mortgagePaymentScopes: [] });
    });
  });

  it.each(["wrong-account", "wrong-loan", "duplicate", "invalid-revision"])(
    "rejects malformed mortgage payment scope: %s", (invalid) => {
      const value = snapshot();
      value.loanRecords = [{
        id: "loan", householdId: "hh", label: "Mortgage", principalMinor: 100000,
        annualInterestRateBasisPoints: 500, termMonths: 12, paymentAmountMinor: 9000,
        paymentFrequency: "monthly", currencyCode: "NOK", createdAtIso: "2026-01-01T00:00:00Z",
        responsibilityShareBasisPoints: 10000,
      }];
      const scope = {
        householdId: "hh", loanId: invalid === "wrong-loan" ? "missing" : "loan",
        accountId: invalid === "wrong-account" ? "missing" : "acc", scope: "full",
        identityRevision: invalid === "invalid-revision" ? "invalid" : "a".repeat(64),
        updatedAtIso: "2026-05-01T00:00:00Z",
      };
      value.mortgagePaymentScopes = invalid === "duplicate" ? [scope, scope] : [scope];
      withSnapshot(value, snapshotPath => {
        expect(() => restoreBackupSnapshot({ snapshotPath })).toThrow(/mortgage payment scope/i);
      });
    }
  );

  it.each(Array.from({ length: 26 }, (_, index) => String(index + 1)))(
    "rejects legacy snapshot version %s",
    version => {
      const value = snapshot();
      value.metadata = { ...(value.metadata as object), version };
      withSnapshot(value, snapshotPath => {
        expect(() => restoreBackupSnapshot({ snapshotPath })).toThrow(/Unsupported snapshot version/);
      });
    }
  );

  it.each([
    "accounts", "transactions", "importJobs", "monthlyCategoryTargets", "merchantCategoryRules",
    "accountStatementCoveragePeriods", "accountBalanceCheckpoints", "exchangeRates", "properties",
    "propertyValuations", "loanRecords", "loanBalanceSnapshots", "holdings", "holdingValuations",
    "recurringCommitments", "recurringCommitmentPaymentLinks", "recurringCommitmentDecisions",
    "sourceOnlyLoanRecords", "mortgageEvidenceVersions", "loanChangeEvents",
    "mortgageBankLayoutMappings", "mortgagePaymentDecisions", "mortgageHistoricalPaymentDecisions",
    "categories", "recoveryHistory", "reportingPeriodRule", "mortgagePaymentScopes",
  ])("rejects a current snapshot missing %s", collection => {
    const value = snapshot();
    delete value[collection];
    withSnapshot(value, snapshotPath => {
      expect(() => restoreBackupSnapshot({ snapshotPath })).toThrow(/Invalid snapshot/);
    });
  });

  it("rejects a current property without its ownership share", () => {
    const value = snapshot();
    value.properties = [{ id: "property", householdId: "hh", label: "Home",
      createdAtIso: "2026-01-01T00:00:00Z" }];
    withSnapshot(value, snapshotPath => {
      expect(() => restoreBackupSnapshot({ snapshotPath })).toThrow(/Invalid snapshot properties/);
    });
  });

  it("rejects a current loan without its responsibility share", () => {
    const value = snapshot();
    value.loanRecords = [{
      id: "loan", householdId: "hh", label: "Mortgage", principalMinor: 100000,
      annualInterestRateBasisPoints: 500, termMonths: 12, paymentAmountMinor: 9000,
      paymentFrequency: "monthly", currencyCode: "NOK", createdAtIso: "2026-01-01T00:00:00Z",
    }];
    withSnapshot(value, snapshotPath => {
      expect(() => restoreBackupSnapshot({ snapshotPath })).toThrow(/Invalid snapshot loan records/);
    });
  });

  it.each(["0", "33", "01", 10, null])("rejects unsupported version %j", version => {
    const value = snapshot();
    value.metadata = { ...(value.metadata as object), version };
    withSnapshot(value, snapshotPath => {
      expect(() => restoreBackupSnapshot({ snapshotPath })).toThrow(/Unsupported snapshot version/);
    });
  });
});
