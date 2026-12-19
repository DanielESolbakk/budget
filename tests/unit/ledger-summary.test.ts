import { describe, expect, it } from "vitest";
import { buildLedgerSummary, filterLedgerByNokAmount, haveSameTransactionFilters } from "../../src/shared/ledgerSummary.js";
import type { Account, ExchangeRate, Transaction } from "../../src/domain/types.js";
import { parseTransactionFilters, parseTransactionQuery } from "../../electron/ipc/validation.js";

const accounts: Account[] = [
  { id: "account", householdId: "household", name: "Brukskonto", currencyCode: "NOK" },
];
const rates: ExchangeRate[] = [
  { id: "eur", currencyCode: "EUR", rateNokPerUnit: "11.50", effectiveDate: "2026-01-01", kind: "dated", source: "Synthetic", provenance: "manual" },
  { id: "later", currencyCode: "EUR", rateNokPerUnit: "12", effectiveDate: "2026-03-01", kind: "dated", source: "Synthetic", provenance: "manual" },
];
const transactions: Transaction[] = [
  { id: "salary", householdId: "household", accountId: "account", bookedAtIso: "2026-01-25", amountMinor: 300000, currencyCode: "NOK", merchantRaw: "Synthetic salary" },
  { id: "kiwi", householdId: "household", accountId: "account", bookedAtIso: "2026-02-01", amountMinor: -50000, currencyCode: "NOK", merchantRaw: "Kiwi Stavanger" },
  { id: "rema", householdId: "household", accountId: "account", bookedAtIso: "2026-02-24", amountMinor: -10000, currencyCode: "EUR", merchantRaw: "Rema 1000" },
];

describe("filtered ledger summaries", () => {
  it("excludes unknown currency from NOK totals and amount filters", () => {
    const unknown = { ...transactions[0]! };
    delete unknown.currencyCode;
    expect(buildLedgerSummary([unknown], accounts, rates)).toMatchObject({
      state: "partial",
      knownTotals: { incomeMinor: 0, expenseMinor: 0, netMinor: 0 },
      unknownCurrencyTransactionCount: 1,
      nativeSubtotals: [],
    });
    expect(filterLedgerByNokAmount([unknown], accounts, rates, { amountMinor: 300000 }))
      .toEqual({ transactions: [], amountFilterExclusions: { transactionCount: 1, currencies: ["Unknown currency"] } });
  });
  it("uses rounded signed dated NOK amounts for matching while retaining order and exclusion evidence", () => {
    const input = [
      { ...transactions[2]!, id: "rounded", amountMinor: -1 },
      { ...transactions[2]!, id: "unknown", currencyCode: "SEK" as const },
      transactions[0]!,
    ];
    expect(filterLedgerByNokAmount(input, accounts, rates, { amountMinor: -12 })).toEqual({
      transactions: [input[0]],
      amountFilterExclusions: { transactionCount: 1, currencies: ["SEK"] },
    });
    expect(filterLedgerByNokAmount(input, accounts, rates, {})).toEqual({
      transactions: input,
      amountFilterExclusions: { transactionCount: 0, currencies: [] },
    });
    expect(filterLedgerByNokAmount(transactions, accounts, rates, {
      amountFromMinor: -115000, amountToMinor: -115000,
    }).transactions).toEqual([transactions[2]]);
  });

  it("preserves report date basis across query and saved-filter validation and rejects unsupported bases", () => {
    const filters = { bookedFromIso: "2026-01-25", bookedToIso: "2026-02-24", dateBasis: "booking-date" };
    expect(parseTransactionQuery(filters)).toEqual(filters);
    expect(parseTransactionFilters(filters)).toEqual(filters);
    expect(() => parseTransactionQuery({ dateBasis: "unknown" })).toThrow("dateBasis");
  });

  it("does not aggregate nonmatching candidates before applying NOK limits", () => {
    const input = [
      { ...transactions[0]!, id: "large-a", amountMinor: Number.MAX_SAFE_INTEGER },
      { ...transactions[0]!, id: "large-b", amountMinor: Number.MAX_SAFE_INTEGER },
      { ...transactions[0]!, id: "small", amountMinor: 1 },
    ];
    expect(filterLedgerByNokAmount(input, accounts, [], { amountMinor: 1 }).transactions).toEqual([input[2]]);
  });

  it("uses dated conversion across months without changing native amounts or input order", () => {
    const before = structuredClone(transactions);
    for (const input of [transactions, [...transactions].reverse()]) {
      expect(buildLedgerSummary(input, accounts, rates)).toMatchObject({
        state: "complete", totals: { incomeMinor: 300000, expenseMinor: 165000, netMinor: 135000 },
        nativeSubtotals: [
          { currencyCode: "EUR", totalMinor: -10000 },
          { currencyCode: "NOK", totalMinor: 250000 },
        ],
      });
    }
    expect(transactions).toEqual(before);
  });

  it("excludes missing-rate currencies from NOK amounts and preserves their native subtotal", () => {
    expect(buildLedgerSummary([
      ...transactions,
      { ...transactions[2]!, id: "sek", currencyCode: "SEK" },
    ], accounts, rates)).toMatchObject({
      state: "partial", knownTotals: { incomeMinor: 300000, expenseMinor: 165000, netMinor: 135000 },
      incompleteCurrencies: ["SEK"],
      nativeSubtotals: expect.arrayContaining([{ currencyCode: "SEK", totalMinor: -10000 }]),
    });
    expect(buildLedgerSummary([], accounts, rates)).toMatchObject({
      state: "complete", totals: { incomeMinor: 0, expenseMinor: 0, netMinor: 0 },
    });
  });

  it("rounds each converted transaction and ignores future rates", () => {
    expect(buildLedgerSummary([
      { ...transactions[2]!, amountMinor: -1 },
      { ...transactions[2]!, id: "second", amountMinor: -1 },
    ], accounts, rates)).toMatchObject({ state: "complete", totals: { incomeMinor: 0, expenseMinor: 24, netMinor: -24 } });
    expect(buildLedgerSummary(transactions, accounts, [rates[1]!])).toMatchObject({
      state: "partial", knownTotals: { incomeMinor: 300000, expenseMinor: 50000, netMinor: 250000 },
      incompleteCurrencies: ["EUR"],
    });
  });

  it("rejects unsafe income or expense aggregates even when the native net is safe", () => {
    for (const sign of [-1, 1]) {
      expect(() => buildLedgerSummary([
        { ...transactions[0]!, id: "a", amountMinor: -sign * Number.MAX_SAFE_INTEGER },
        { ...transactions[0]!, id: "b", amountMinor: sign * Number.MAX_SAFE_INTEGER },
        { ...transactions[0]!, id: "c", amountMinor: sign },
      ], accounts, [])).toThrow("Ledger NOK totals exceed the safe integer range.");
    }
  });

  it("compares every active filter independent of property order and query-only pagination", () => {
    const original = { bookedFromIso: "2026-01-25", bookedToIso: "2026-02-24" };
    const sorted = { ...original, page: 2, sortBy: "amountMinor" as const };
    expect(haveSameTransactionFilters(original, sorted)).toBe(true);
    expect(haveSameTransactionFilters(original, { bookedToIso: original.bookedToIso, bookedFromIso: original.bookedFromIso })).toBe(true);
    for (const change of [
      { merchant: "Kiwi" }, { categoryId: "groceries" }, { amountFromMinor: 0 },
      { accountId: "other" }, { datePreset: "thisMonth" as const }, { uncategorizedOnly: true },
      { transactionType: "income" as const }, { largeTransactionsOnly: true }, { bookedToIso: "2026-02-23" },
      { dateBasis: "booking-date" as const },
    ]) {
      expect(haveSameTransactionFilters(original, { ...original, ...change })).toBe(false);
    }
  });
});
