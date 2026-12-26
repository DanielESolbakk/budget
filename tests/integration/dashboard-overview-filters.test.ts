import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createLocalLedgerDatabase } from "../../src/app/backup/localLedgerSqlite.js";
import { queryHouseholdDashboardData, queryHouseholdDashboardView } from "../../src/app/dashboardApi.js";
import { buildDashboardViewContract } from "../../src/shared/dashboard.js";
import type { MortgageCashEvent } from "../../src/shared/mortgageCashEvents.js";
import type { Transaction } from "../../src/domain/types.js";

describe("scoped local dashboard", () => {
  it("uses the same account and currency scope for different months without changing ledger rows", () => {
    const household = { id: "household", name: "Synthetic household", createdAtIso: "2026-01-01T00:00:00Z" };
    const accounts = [
      { id: "current", householdId: household.id, name: "Current", currencyCode: "NOK" as const },
      { id: "savings", householdId: household.id, name: "Savings", currencyCode: "NOK" as const },
    ];
    const rows: Transaction[] = [
      { id: "may-current", householdId: household.id, accountId: "current", bookedAtIso: "2026-05-10",
        amountMinor: -1000, currencyCode: "NOK", merchantRaw: "SYNTHETIC MAY" },
      { id: "may-savings", householdId: household.id, accountId: "savings", bookedAtIso: "2026-05-11",
        amountMinor: -4000, currencyCode: "NOK", merchantRaw: "SYNTHETIC SAVINGS" },
      { id: "april-current", householdId: household.id, accountId: "current", bookedAtIso: "2026-04-10",
        amountMinor: -2000, currencyCode: "NOK", merchantRaw: "SYNTHETIC APRIL" },
      { id: "april-eur", householdId: household.id, accountId: "current", bookedAtIso: "2026-04-11",
        amountMinor: -3000, currencyCode: "EUR", merchantRaw: "SYNTHETIC EUR" },
      { id: "april-unknown", householdId: household.id, accountId: "current", bookedAtIso: "2026-04-12",
        amountMinor: -500, merchantRaw: "SYNTHETIC LEGACY" },
    ];
    const directory = mkdtempSync(join(tmpdir(), "budget-dashboard-scope-"));
    const database = createLocalLedgerDatabase({
      dbPath: join(directory, "ledger.sqlite"),
      seedData: {
        household, accounts, transactions: rows, importJobs: [],
        monthlyCategoryTargets: [{ yearMonth: "2026-04", categoryId: "groceries", targetMinor: 5000 }],
        merchantCategoryRules: [],
      },
    });
    try {
      const before = database.loadLedgerSnapshotData().transactions;
      const targetsBefore = database.loadLedgerSnapshotData().monthlyCategoryTargets;
      expect(queryHouseholdDashboardData(database, household.id).availableCurrencyCodes).toEqual(["EUR", "NOK"]);
      const scope = { accountId: "current", currencyCode: "NOK" as const };
      const may = queryHouseholdDashboardView(database, household.id, "2026-05", undefined, undefined, undefined, scope);
      const april = queryHouseholdDashboardView(database, household.id, "2026-04", undefined, undefined, undefined, scope);
      if (may.state === "loading" || april.state === "loading") throw new Error("Expected synchronous dashboard data.");
      expect(may.snapshot.monthlyTotals.expenseMinor).toBe(1000);
      expect(april.snapshot.monthlyTotals.expenseMinor).toBe(2000);
      expect(april.snapshot.currencyReport?.transactions.map((entry) => entry.transactionId))
        .toEqual(["april-current", "april-unknown"]);
      expect(april.snapshot.currencyReport?.unknownCurrencyTransactionCount).toBe(1);
      const foreign = queryHouseholdDashboardView(database, household.id, "2026-04", undefined, undefined, undefined,
        { accountId: "current", currencyCode: "EUR" });
      if (foreign.state === "loading") throw new Error("Expected synchronous dashboard data.");
      expect(foreign.snapshot.monthlyTotals.expenseMinor).toBe(0);
      expect(foreign.snapshot.currencyReport).toMatchObject({
        nativeSubtotals: [{ currencyCode: "EUR", totalMinor: -3000 }],
        incompleteCurrencies: ["EUR"], nokSubtotalMinor: null, unknownCurrencyTransactionCount: 1,
      });
      expect(() => queryHouseholdDashboardView(database, household.id, "2026-05", undefined, undefined, undefined,
        { accountId: "other-household" })).toThrow(/account.*household/i);
      expect(database.loadLedgerSnapshotData().transactions).toEqual(before);
      expect(database.loadLedgerSnapshotData().monthlyCategoryTargets).toEqual(targetsBefore);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("intersects mortgage scope without broadening known, uncertain or grouped obligations", () => {
    const householdId = "household";
    const accounts = [
      { id: "current", householdId, name: "Current", currencyCode: "NOK" as const },
      { id: "savings", householdId, name: "Savings", currencyCode: "NOK" as const },
    ];
    const event = {
      householdId,
      loanId: "loan",
      loanPartId: null,
      loanLabel: "Synthetic mortgage",
      periodStartIso: "2026-05-01",
      periodEndExclusiveIso: "2026-06-01",
      obligationId: "known-current",
      sourceVersionId: "source",
      sourceValidityRevision: "validity",
      settlementRevision: "settlement",
      precision: "month" as const,
      currencyCode: "NOK" as const,
      amountMinor: 110000,
      plannedComponents: { principalMinor: 100000, interestMinor: 9000, feeMinor: 1000 },
      cashScope: { householdId, accountIds: ["current"], status: "full" as const },
      coverage: { status: "complete" as const, accountIds: ["current"] },
      collectionDate: { kind: "unknown" as const },
      sourceValidity: "active" as const,
      settlement: {
        status: "unmatched" as const,
        transactionIds: [],
        decisionIds: [],
        reversals: [],
        bookedAmountMinor: null,
        remainingAmountMinor: null,
        differenceMinor: null,
        bookedTransactions: [],
      },
    };
    const mortgageCashEvents: MortgageCashEvent[] = [
      event,
      { ...event, obligationId: "known-savings",
        cashScope: { householdId, accountIds: ["savings"], status: "full" } },
      { ...event, obligationId: "uncertain",
        cashScope: { householdId, accountIds: [], status: "unknown" } },
      { ...event, obligationId: "grouped",
        cashScope: { householdId, accountIds: ["savings"], status: "full" },
        settlement: { ...event.settlement, status: "combined-review" } },
    ];

    const view = buildDashboardViewContract({
      transactions: [],
      selectedYearMonth: "2026-05",
      accounts,
      mortgageCashEvents,
      scope: { accountId: "current", currencyCode: "NOK" },
    });
    if (view.state === "loading") throw new Error("Expected synchronous dashboard data.");
    expect(view.snapshot.mortgageCashEvents.map((entry) => entry.obligationId))
      .toEqual(["known-current", "uncertain", "grouped"]);
  });
});
