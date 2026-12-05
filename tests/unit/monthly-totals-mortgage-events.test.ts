import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ReadyDashboardViewContract } from "../../src/shared/dashboard.js";
import { MonthlyTotalsSection } from "../../src/renderer/dashboard/MonthlyTotalsSection.js";

describe("MonthlyTotalsSection mortgage events", () => {
  it("shows a scheduled obligation and its later booked transaction without changing period totals", () => {
    const viewContract: ReadyDashboardViewContract = {
      state: "ready",
      snapshot: {
        selectedYearMonth: "2026-01",
        reportingPeriodRule: { type: "calendar-month" },
        reportingPeriodRange: {
          startDateIso: "2026-01-01",
          endDateExclusiveIso: "2026-02-01",
        },
        categoryReviewCount: 0,
        monthlyTotals: {
          yearMonth: "2026-01",
          incomeMinor: 0,
          expenseMinor: 0,
          netMinor: 0,
        },
        categoryBreakdown: { yearMonth: "2026-01", entries: [] },
        categoryBreakdownByFlow: {
          inflows: { yearMonth: "2026-01", entries: [] },
          spending: { yearMonth: "2026-01", entries: [] },
        },
        targetVsActualCategoryRows: { yearMonth: "2026-01", rows: [] },
        mortgageCashEvents: [{
          householdId: "household-a",
          loanId: "loan-a",
          loanPartId: null,
          periodStartIso: "2026-01-01",
          periodEndExclusiveIso: "2026-02-01",
          obligationId: "obligation-a",
          sourceVersionId: "source-a",
          sourceValidityRevision: "validity-a",
          settlementRevision: "settlement-a",
          precision: "month",
          currencyCode: "NOK",
          amountMinor: 125000,
          cashScope: {
            householdId: "household-a",
            accountIds: ["account-a"],
            status: "partial",
          },
          coverage: { status: "partial", accountIds: ["account-a"] },
          collectionDate: {
            kind: "lender",
            dateIso: "2026-01-15",
            sourceVersionId: "source-a",
          },
          sourceValidity: "active",
          settlement: {
            status: "booked",
            transactionIds: ["transaction-a"],
            decisionIds: ["decision-a"],
            bookedAmountMinor: -125000,
            remainingAmountMinor: 0,
            differenceMinor: 0,
            bookedTransactions: [{
              transactionId: "transaction-a",
              bookedAtIso: "2026-02-02",
              amountMinor: -125000,
              currencyCode: "NOK",
            }],
            reversals: [],
          },
        }],
      },
    };

    const markup = renderToStaticMarkup(React.createElement(MonthlyTotalsSection, {
      viewContract,
      refreshKey: 0,
    })).replace(/\s/g, " ");

    expect(markup).toContain("Scheduled mortgage obligations");
    expect(markup).toContain("1 250,00 kr");
    expect(markup).toContain("Booked −1 250,00 kr on 2026-02-02");
    expect(markup).toContain("Partial statement coverage");
    expect(markup).toContain("Scheduled obligations are separate from recorded transaction totals.");
    expect(markup).toContain("0,00 kr");

    const event = viewContract.snapshot.mortgageCashEvents[0]!;
    const retired: ReadyDashboardViewContract = {
      ...viewContract,
      snapshot: {
        ...viewContract.snapshot,
        mortgageCashEvents: [{
          ...event,
          sourceValidity: "retired",
          settlement: { ...event.settlement, status: "needs-review" },
        }],
      },
    };
    const retiredMarkup = renderToStaticMarkup(React.createElement(MonthlyTotalsSection, {
      viewContract: retired,
      refreshKey: 0,
    })).replace(/\s/g, " ");
    expect(retiredMarkup).toContain("Retired after loan closure or replacement");
    expect(retiredMarkup).toContain("Original plan 1 250,00 kr");
    expect(retiredMarkup).toContain("Previously linked");
    expect(retiredMarkup).not.toContain("Scheduled 1 250,00 kr");

    const needsReview: ReadyDashboardViewContract = {
      ...viewContract,
      snapshot: {
        ...viewContract.snapshot,
        mortgageCashEvents: [{
          ...event,
          settlement: { ...event.settlement, status: "needs-review" },
        }],
      },
    };
    const reviewMarkup = renderToStaticMarkup(React.createElement(MonthlyTotalsSection, {
      viewContract: needsReview,
      refreshKey: 0,
    })).replace(/\s/g, " ");
    expect(reviewMarkup).toContain("Previously linked");
    expect(reviewMarkup).not.toContain("Booked −1 250,00 kr on 2026-02-02");

    const reversed: ReadyDashboardViewContract = {
      ...viewContract,
      snapshot: {
        ...viewContract.snapshot,
        mortgageCashEvents: [{
          ...event,
          settlement: {
            ...event.settlement,
            status: "needs-review",
            transactionIds: ["transaction-a", "refund-a"],
            decisionIds: ["decision-a", "reversal-decision"],
            bookedAmountMinor: null,
            remainingAmountMinor: null,
            differenceMinor: null,
            reversals: [{
              decisionId: "reversal-decision",
              reversalOfDecisionId: "decision-a",
              transactionId: "refund-a",
              transactionRevision: "refund-revision",
              bookedTransaction: {
                bookedAtIso: "2026-02-02",
                amountMinor: 125000,
                currencyCode: "NOK",
                merchantRaw: "Synthetic mortgage refund",
              },
            }],
            bookedTransactions: [
              ...event.settlement.bookedTransactions,
              {
                transactionId: "refund-a",
                bookedAtIso: "2026-02-02",
                amountMinor: 125000,
                currencyCode: "NOK",
              },
            ],
          },
        }],
      },
    };
    const reversedMarkup = renderToStaticMarkup(React.createElement(MonthlyTotalsSection, {
      viewContract: reversed,
      refreshKey: 0,
    })).replace(/\s/g, " ");
    expect(reversedMarkup).toContain("Explicit reversal linked");
    expect(reversedMarkup).toContain("Synthetic mortgage refund");
    expect(reversedMarkup).toContain("on 2026-02-02, 1 250,00 kr");
    expect(reversedMarkup).not.toContain("Booked −1 250,00 kr on 2026-02-02");
  });
});
