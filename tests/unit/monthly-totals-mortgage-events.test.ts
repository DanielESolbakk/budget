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
          loanLabel: "Home mortgage",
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
          plannedComponents: { principalMinor: 100000, interestMinor: 24000, feeMinor: 1000 },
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
              isCurrentAssociation: true,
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

    expect(markup).toContain("Mortgage payments");
    expect(markup).toContain('</details></div><p role="status">Loading mortgage accounts...</p>');
    expect(markup).toContain("Home mortgage");
    expect(markup).toContain("1 250,00 kr");
    expect(markup).toContain("Booked −1 250,00 kr on 2026-02-02");
    expect(markup).toContain("Planned principal 1 000,00 kr");
    expect(markup).toContain("Planned interest 240,00 kr");
    expect(markup).toContain("Planned fee 10,00 kr");
    expect(markup).toContain("Partial statement coverage");
    expect(markup).toContain("Scheduled obligations are separate from recorded transaction totals.");
    expect(markup).toContain("Booked total −1 250,00 kr.");
    expect(markup).toContain("Remaining 0,00 kr.");
    expect(markup).toContain("Difference 0,00 kr.");
    expect(markup).toContain("0,00 kr");

    const event = viewContract.snapshot.mortgageCashEvents[0]!;
    const multipleLoans: ReadyDashboardViewContract = {
      ...viewContract,
      snapshot: {
        ...viewContract.snapshot,
        mortgageCashEvents: [
          event,
          { ...event, loanId: "loan-b", loanLabel: "Cabin mortgage", obligationId: "obligation-b" },
        ],
      },
    };
    const multipleLoansMarkup = renderToStaticMarkup(React.createElement(MonthlyTotalsSection, {
      viewContract: multipleLoans,
      refreshKey: 0,
    }));
    expect(multipleLoansMarkup).toContain("Home mortgage");
    expect(multipleLoansMarkup).toContain("Cabin mortgage");

    const unknownComponents: ReadyDashboardViewContract = {
      ...viewContract,
      snapshot: {
        ...viewContract.snapshot,
        mortgageCashEvents: [{
          ...event,
          plannedComponents: { principalMinor: null, interestMinor: null, feeMinor: null },
        }],
      },
    };
    const unknownMarkup = renderToStaticMarkup(React.createElement(MonthlyTotalsSection, {
      viewContract: unknownComponents,
      refreshKey: 0,
    }));
    expect(unknownMarkup).not.toContain("Planned principal");
    expect(unknownMarkup).not.toContain("Planned interest");
    expect(unknownMarkup).not.toContain("Planned fee");

    const pending: ReadyDashboardViewContract = {
      ...viewContract,
      snapshot: {
        ...viewContract.snapshot,
        mortgageCashEvents: [{
          ...event,
          settlement: {
            ...event.settlement,
            status: "pending",
            transactionIds: [],
            decisionIds: [],
            bookedAmountMinor: null,
            bookedTransactions: [],
            remainingAmountMinor: null,
            differenceMinor: null,
          },
        }],
      },
    };
    const pendingMarkup = renderToStaticMarkup(React.createElement(MonthlyTotalsSection, {
      viewContract: pending,
      refreshKey: 0,
    }));
    expect(pendingMarkup).toContain("Pending bank observation (not booked)");
    expect(pendingMarkup).toContain("Booked amount unknown.");
    expect(pendingMarkup).toContain("Remaining unknown.");
    expect(pendingMarkup).toContain("Difference unknown.");
    expect(pendingMarkup).not.toContain("Booked −1");

    const relinked: ReadyDashboardViewContract = {
      ...viewContract,
      snapshot: {
        ...viewContract.snapshot,
        mortgageCashEvents: [{
          ...event,
          settlement: {
            ...event.settlement,
            bookedTransactions: [
              { ...event.settlement.bookedTransactions[0]!, isCurrentAssociation: false },
              {
                transactionId: "transaction-b", bookedAtIso: "2026-02-03",
                amountMinor: -125000, currencyCode: "NOK",
                isCurrentAssociation: true,
              },
            ],
          },
        }],
      },
    };
    const relinkedMarkup = renderToStaticMarkup(React.createElement(MonthlyTotalsSection, {
      viewContract: relinked,
      refreshKey: 0,
    })).replace(/\s/g, " ");
    expect(relinkedMarkup).toContain("Previously linked −1 250,00 kr on 2026-02-02");
    expect(relinkedMarkup).toContain("Booked −1 250,00 kr on 2026-02-03");

    const retired: ReadyDashboardViewContract = {
      ...viewContract,
      snapshot: {
        ...viewContract.snapshot,
        mortgageCashEvents: [{
          ...event,
          sourceValidity: "superseded",
          settlement: { ...event.settlement, status: "needs-review" },
        }],
      },
    };
    const retiredMarkup = renderToStaticMarkup(React.createElement(MonthlyTotalsSection, {
      viewContract: retired,
      refreshKey: 0,
    })).replace(/\s/g, " ");
    expect(retiredMarkup).toContain("Source superseded or retired");
    expect(retiredMarkup).toContain("Original plan 1 250,00 kr");
    expect(retiredMarkup).toContain("Previously linked");
    expect(retiredMarkup).not.toContain("Scheduled 1 250,00 kr");

    const invalidated: ReadyDashboardViewContract = {
      ...retired,
      snapshot: {
        ...retired.snapshot,
        mortgageCashEvents: [{ ...retired.snapshot.mortgageCashEvents[0]!, sourceValidity: "invalidated" }],
      },
    };
    const invalidatedMarkup = renderToStaticMarkup(React.createElement(MonthlyTotalsSection, {
      viewContract: invalidated,
      refreshKey: 0,
    })).replace(/\s/g, " ");
    expect(invalidatedMarkup).toContain("Source invalidated");
    expect(invalidatedMarkup).toContain("Original plan 1 250,00 kr");
    expect(invalidatedMarkup).not.toContain("Scheduled 1 250,00 kr");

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
              isCurrentAssociation: true,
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
                isCurrentAssociation: false,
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
    expect(reversedMarkup).not.toContain("Previously linked 1 250,00 kr on 2026-02-02");
    expect(reversedMarkup).toContain("Previously linked −1 250,00 kr on 2026-02-02");
    expect(reversedMarkup).not.toContain("Booked −1 250,00 kr on 2026-02-02");

    const historicalReversal: ReadyDashboardViewContract = {
      ...reversed,
      snapshot: {
        ...reversed.snapshot,
        mortgageCashEvents: reversed.snapshot.mortgageCashEvents.map((cashEvent) => ({
          ...cashEvent,
          settlement: {
            ...cashEvent.settlement,
            reversals: cashEvent.settlement.reversals.map((reversal) => ({
              ...reversal, isCurrentAssociation: false,
            })),
          },
        })),
      },
    };
    const historicalMarkup = renderToStaticMarkup(React.createElement(MonthlyTotalsSection, {
      viewContract: historicalReversal, refreshKey: 0,
    })).replace(/\s/g, " ");
    expect(historicalMarkup).toContain("Previously linked reversal: Synthetic mortgage refund");
    expect(historicalMarkup).not.toContain("Explicit reversal linked: Synthetic mortgage refund");
  });
});
