import { describe, expect, it } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buildDashboardViewContract } from "../../src/shared/dashboard.js";
import type { Account, ExchangeRate, Transaction } from "../../src/domain/types.js";
import { filterMortgageCashEvents, type MortgageCashEvent } from "../../src/shared/mortgageCashEvents.js";
import { MonthlyTotalsSection } from "../../src/renderer/dashboard/MonthlyTotalsSection.js";

const accounts: Account[] = [
  { id: "current", householdId: "household", name: "Current", currencyCode: "NOK" },
  { id: "savings", householdId: "household", name: "Savings", currencyCode: "NOK" },
];

const transactions: Transaction[] = [
  {
    id: "nok", householdId: "household", accountId: "current",
    bookedAtIso: "2026-05-10T00:00:00Z", amountMinor: -1000,
    merchantRaw: "SYNTHETIC GROCERIES", currencyCode: "NOK", categoryId: "food",
  },
  {
    id: "eur", householdId: "household", accountId: "current",
    bookedAtIso: "2026-05-11T00:00:00Z", amountMinor: -2000,
    merchantRaw: "SYNTHETIC TRAVEL", currencyCode: "EUR", categoryId: "travel",
  },
  {
    id: "unknown", householdId: "household", accountId: "current",
    bookedAtIso: "2026-05-12T00:00:00Z", amountMinor: -3000,
    merchantRaw: "SYNTHETIC LEGACY",
  },
  {
    id: "other-account", householdId: "household", accountId: "savings",
    bookedAtIso: "2026-05-13T00:00:00Z", amountMinor: -4000,
    merchantRaw: "SYNTHETIC OTHER", currencyCode: "NOK", categoryId: "other",
  },
];

describe("monthly overview account and currency scope", () => {
  it("keeps unknown currency separate while excluding nonmatching accounts and known currencies", () => {
    const input = {
      transactions,
      selectedYearMonth: "2026-05",
      accounts,
      rates: [],
      scope: { accountId: "current", currencyCode: "NOK" as const },
    };
    const view = buildDashboardViewContract(input);
    if (view.state === "loading") throw new Error("Expected synchronous dashboard data.");

    expect(view.snapshot.monthlyTotals).toEqual({
      yearMonth: "2026-05", incomeMinor: 0, expenseMinor: 1000, netMinor: -1000,
    });

    expect(view.snapshot.currencyReport?.transactions.map((entry) => entry.transactionId))
      .toEqual(["nok", "unknown"]);
    expect(view.snapshot.currencyReport?.unknownCurrencyTransactionCount).toBe(1);
    expect(view.snapshot.currencyReport?.nativeSubtotals)
      .toEqual([{ currencyCode: "NOK", totalMinor: -1000 }]);
    expect(view.snapshot.categoryBreakdown.entries.map((entry) => entry.categoryId)).toEqual(["food"]);
    expect(transactions[2]?.currencyCode).toBeUndefined();
  });

  it("shows unknown-currency transactions separately when filtering a currency", () => {
    const scope = { accountId: "current", currencyCode: "NOK" };
    const view = buildDashboardViewContract({
      transactions, selectedYearMonth: "2026-05", accounts, rates: [], scope,
    });
    const markup = renderToStaticMarkup(React.createElement(MonthlyTotalsSection, {
      viewContract: view, refreshKey: 0, overviewScope: scope,
    }));

    expect(markup).toContain("Unclassified currency transactions");
    expect(markup).toContain("SYNTHETIC LEGACY");
    expect(markup).toContain("-30.00 (currency unknown)");
    expect(markup).not.toContain("SYNTHETIC TRAVEL");
  });

  it("describes an empty filtered result without claiming the whole month has no activity", () => {
    const scope = { accountId: "savings", currencyCode: "EUR" };
    const view = buildDashboardViewContract({
      transactions, selectedYearMonth: "2026-05", accounts, rates: [], scope,
    });
    expect(view.state).toBe("empty");
    const markup = renderToStaticMarkup(React.createElement(MonthlyTotalsSection, {
      viewContract: view, refreshKey: 0, overviewScope: scope,
    }));

    expect(markup).toContain("No activity matches the overview filters for this month.");
    expect(markup).not.toContain("No activity has been recorded for this month.");
  });

  it("preserves the unfiltered result for all accounts and currencies", () => {
    const input = { transactions, selectedYearMonth: "2026-05", accounts, rates: [] };
    expect(buildDashboardViewContract({ ...input, scope: {} }))
      .toEqual(buildDashboardViewContract(input));
  });

  it("rejects an account outside the household account list", () => {
    expect(() => buildDashboardViewContract({
      transactions, selectedYearMonth: "2026-05", accounts, rates: [],
      scope: { accountId: "another-household" },
    })).toThrow(/account.*household/i);
  });

  it("requires currency context for a filtered report instead of treating unknown currency as NOK", () => {
    expect(() => buildDashboardViewContract({
      transactions, selectedYearMonth: "2026-05", scope: { currencyCode: "NOK" },
    })).toThrow(/account.*context/i);
  });

  it("preserves native EUR and missing-rate evidence before applying a dated conversion", () => {
    const input = {
      transactions, selectedYearMonth: "2026-05", accounts,
      scope: { accountId: "current", currencyCode: "EUR" as const },
    };
    const missing = buildDashboardViewContract({ ...input, rates: [] });
    if (missing.state === "loading") throw new Error("Expected synchronous dashboard data.");
    expect(missing.snapshot.currencyReport).toMatchObject({
      nativeSubtotals: [{ currencyCode: "EUR", totalMinor: -2000 }],
      incompleteCurrencies: ["EUR"],
      nokSubtotalMinor: null,
      unknownCurrencyTransactionCount: 1,
    });

    const rate: ExchangeRate = {
      id: "eur-rate", currencyCode: "EUR", rateNokPerUnit: "11.5",
      effectiveDate: "2026-05-10", kind: "dated",
      source: "Synthetic rate", provenance: "manual",
    };
    const converted = buildDashboardViewContract({ ...input, rates: [rate] });
    if (converted.state === "loading") throw new Error("Expected synchronous dashboard data.");
    expect(converted.snapshot.monthlyTotals.expenseMinor).toBe(23_000);
    expect(converted.snapshot.currencyReport?.transactions.find((entry) => entry.transactionId === "eur"))
      .toMatchObject({ nativeAmountMinor: -2000, nokAmountMinor: -23_000, exchangeRate: rate });
  });

  it("intersects mortgage scope conservatively, retaining uncertain and grouped events", () => {
    const event: MortgageCashEvent = {
      householdId: "household", loanId: "loan", loanPartId: null, loanLabel: "Home",
      periodStartIso: "2026-05-01", periodEndExclusiveIso: "2026-06-01",
      obligationId: "current", sourceVersionId: "source", sourceValidityRevision: "validity",
      settlementRevision: "settlement", precision: "month", currencyCode: "NOK", amountMinor: 1000,
      plannedComponents: { principalMinor: 900, interestMinor: 100, feeMinor: 0 },
      cashScope: { householdId: "household", accountIds: ["current"], status: "full" },
      coverage: { status: "complete", accountIds: ["current"] },
      collectionDate: { kind: "unknown" }, sourceValidity: "active",
      settlement: {
        status: "unmatched", transactionIds: [], decisionIds: [], reversals: [],
        bookedAmountMinor: null, remainingAmountMinor: null, differenceMinor: null,
        bookedTransactions: [],
      },
    };
    const mortgageCashEvents: MortgageCashEvent[] = [
      event,
      { ...event, obligationId: "savings", cashScope: { ...event.cashScope, accountIds: ["savings"] } },
      { ...event, obligationId: "uncertain", cashScope: { ...event.cashScope, accountIds: [], status: "unknown" } },
      { ...event, obligationId: "grouped", cashScope: { ...event.cashScope, accountIds: ["savings"] },
        settlement: { ...event.settlement, status: "combined-review" } },
      { ...event, obligationId: "eur", currencyCode: "EUR" },
    ];
    const view = buildDashboardViewContract({
      transactions, selectedYearMonth: "2026-05", accounts, rates: [], mortgageCashEvents,
      scope: { accountId: "current", currencyCode: "NOK" },
    });
    if (view.state === "loading") throw new Error("Expected synchronous dashboard data.");
    expect(view.snapshot.mortgageCashEvents.map((entry) => entry.obligationId))
      .toEqual(["current", "uncertain", "grouped"]);
    expect(filterMortgageCashEvents(view.snapshot.mortgageCashEvents, { accountId: "savings" })
      .map((entry) => entry.obligationId)).toEqual(["uncertain", "grouped"]);
    expect(filterMortgageCashEvents(view.snapshot.mortgageCashEvents, { currencyCode: "EUR" })).toEqual([]);
    expect(mortgageCashEvents).toHaveLength(5);
  });
});
