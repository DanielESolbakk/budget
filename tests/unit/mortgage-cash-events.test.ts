import { describe, expect, it } from "vitest";
import {
  filterMortgageCashEvents,
  mortgageObligationId,
  type MortgageCashEvent,
} from "../../src/shared/mortgageCashEvents.js";

describe("mortgage obligation identity", () => {
  const january = {
    householdId: "household-a",
    loanId: "loan-a",
    loanPartId: null,
    periodStartIso: "2026-01-01",
    periodEndExclusiveIso: "2026-02-01",
  };

  it("keeps the identity stable across bank versions and distinct across parts and periods", () => {
    const first = mortgageObligationId(january);
    expect(mortgageObligationId({ ...january })).toBe(first);
    expect(mortgageObligationId({ ...january, loanPartId: "part-a" })).not.toBe(first);
    expect(mortgageObligationId({
      ...january,
      periodStartIso: "2026-02-01",
      periodEndExclusiveIso: "2026-03-01",
    })).not.toBe(first);
    expect(mortgageObligationId({ ...january, householdId: "household-b" })).not.toBe(first);
  });

  describe("mortgage overview filters", () => {
    const event: MortgageCashEvent = {
      householdId: "household-a",
      loanId: "loan-a",
      loanPartId: null,
      loanLabel: "Home",
      periodStartIso: "2026-01-01",
      periodEndExclusiveIso: "2026-02-01",
      obligationId: "full-a",
      sourceVersionId: "source-a",
      sourceValidityRevision: "validity-a",
      settlementRevision: "settlement-a",
      precision: "month",
      currencyCode: "NOK",
      amountMinor: 110000,
      plannedComponents: { principalMinor: 100000, interestMinor: 9000, feeMinor: 1000 },
      cashScope: { householdId: "household-a", accountIds: ["account-a"], status: "full" },
      coverage: { status: "complete", accountIds: ["account-a"] },
      collectionDate: { kind: "unknown" },
      sourceValidity: "active",
      settlement: {
        status: "unmatched",
        transactionIds: [],
        decisionIds: [],
        reversals: [],
        bookedAmountMinor: null,
        remainingAmountMinor: null,
        differenceMinor: null,
        bookedTransactions: [],
      },
    };
    const events: MortgageCashEvent[] = [
      event,
      { ...event, obligationId: "full-b", cashScope: { ...event.cashScope, accountIds: ["account-b"] } },
      { ...event, obligationId: "unknown", cashScope: { ...event.cashScope, accountIds: [], status: "unknown" } },
      { ...event, obligationId: "partial", cashScope: { ...event.cashScope, status: "partial" } },
      { ...event, obligationId: "split", settlement: { ...event.settlement, status: "split-review" } },
      { ...event, obligationId: "combined", settlement: { ...event.settlement, status: "combined-review" } },
      { ...event, obligationId: "missing-account", cashScope: { ...event.cashScope, accountIds: [] } },
      { ...event, obligationId: "eur", currencyCode: "EUR" },
    ];

    it("keeps unknown, partial and split scope visible when filtering another account", () => {
      expect(filterMortgageCashEvents(events, { accountId: "account-b" }).map((entry) => entry.obligationId))
        .toEqual(["full-b", "unknown", "partial", "split", "combined", "missing-account"]);
    });

    it("combines account and native-currency filters without changing the source events", () => {
      expect(filterMortgageCashEvents(events, { accountId: "account-a", currencyCode: "EUR" })
        .map((entry) => entry.obligationId)).toEqual(["eur"]);
      expect(filterMortgageCashEvents(events, {})).toEqual(events);
      expect(events).toHaveLength(8);
    });
  });

  it("rejects malformed or empty identities and invalid reporting intervals", () => {
    expect(() => mortgageObligationId({ ...january, loanId: " " })).toThrow();
    expect(() => mortgageObligationId({ ...january, loanPartId: "" })).toThrow();
    expect(() => mortgageObligationId({ ...january, periodStartIso: "2026-02-30" })).toThrow();
    expect(() => mortgageObligationId({
      ...january,
      periodEndExclusiveIso: "2026-01-01",
    })).toThrow();
  });

  it("does not collide when identifiers contain delimiters", () => {
    expect(mortgageObligationId({ ...january, loanId: "a:b", loanPartId: "c" }))
      .not.toBe(mortgageObligationId({ ...january, loanId: "a", loanPartId: "b:c" }));
  });
});
