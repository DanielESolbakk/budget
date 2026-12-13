import { describe, expect, it } from "vitest";
import {
  findAutomaticMortgagePaymentMatches,
  findMortgagePaymentGroupReviews,
  type MortgageAutomaticMatchObligation,
  type MortgageAutomaticMatchState,
  type MortgageAutomaticMatchTransaction,
} from "../../src/domain/import/mortgagePaymentMatching.js";
import { mortgageObligationId } from "../../src/shared/mortgageCashEvents.js";

const identity = {
  householdId: "household-a",
  loanId: "loan-a",
  loanPartId: null,
  periodStartIso: "2026-01-01",
  periodEndExclusiveIso: "2026-02-01",
};
const obligation: MortgageAutomaticMatchObligation = {
  ...identity,
  obligationId: mortgageObligationId(identity),
  debitAccountId: "account-a",
  currencyCode: "NOK",
  amountMinor: 1100,
  dueDate: { kind: "lender", dateIso: "2026-01-29" },
  loanReferenceFingerprint: { keyId: "key-a", digest: "fingerprint-a" },
  statementCoverageConfirmed: true,
  revision: "obligation-revision-1",
};

const otherObligation = {
  ...obligation,
  loanId: "loan-b",
  obligationId: mortgageObligationId({ ...identity, loanId: "loan-b" }),
};

const transaction: MortgageAutomaticMatchTransaction = {
  transactionId: "payment-a",
  householdId: "household-a",
  accountId: "account-a",
  currencyCode: "NOK",
  amountMinor: -1100,
  bookedDateIso: "2026-02-01",
  loanReferenceFingerprint: { keyId: "key-a", digest: "fingerprint-a" },
  revision: "transaction-revision-1",
};

const emptyState: MortgageAutomaticMatchState = {
  unavailableObligationIds: [],
  unavailableTransactionIds: [],
  rejectedPairs: [],
};

describe("automatic mortgage payment matching", () => {
  it("reports exactly two strongly referenced split debits for review without allocating them", () => {
    const splitTransactions = [
      { ...transaction, transactionId: "principal-payment", amountMinor: -1090 },
      { ...transaction, transactionId: "separate-fee", amountMinor: -10 },
    ];

    expect(findMortgagePaymentGroupReviews([obligation], splitTransactions, emptyState)).toMatchObject([{
      reviewId: expect.any(String),
      status: "split-review",
      obligationIds: [obligation.obligationId],
      transactionIds: ["principal-payment", "separate-fee"],
    }]);
  });

  it("keeps a strongly referenced split across household accounts unresolved", () => {
    const splitTransactions = [
      { ...transaction, transactionId: "account-a-payment", amountMinor: -1090 },
      {
        ...transaction, transactionId: "account-b-fee", accountId: "account-b", amountMinor: -10,
      },
    ];

    expect(findAutomaticMortgagePaymentMatches([obligation], splitTransactions, emptyState)).toEqual([]);
    expect(findMortgagePaymentGroupReviews([obligation], splitTransactions, emptyState)).toMatchObject([{
      reviewId: expect.any(String),
      status: "split-review",
      obligationIds: [obligation.obligationId],
      transactionIds: ["account-a-payment", "account-b-fee"],
    }]);
  });

  it("keeps a split review identity when its transactions are replaced after undo and reimport", () => {
    const originalReview = findMortgagePaymentGroupReviews([obligation], [
      { ...transaction, transactionId: "principal-payment", amountMinor: -1090 },
      { ...transaction, transactionId: "separate-fee", amountMinor: -10 },
    ], emptyState)[0];
    const correctedReview = findMortgagePaymentGroupReviews([obligation], [
      { ...transaction, transactionId: "corrected-payment", amountMinor: -1090 },
      { ...transaction, transactionId: "corrected-fee", amountMinor: -10 },
    ], emptyState)[0];

    expect(originalReview?.reviewId).toBeDefined();
    expect(correctedReview?.reviewId).toBe(originalReview?.reviewId);
  });

  it("reports one exact combined debit for two obligations without assigning the cash", () => {
    const secondIdentity = { ...identity, loanId: "loan-b" };
    const secondObligation: MortgageAutomaticMatchObligation = {
      ...obligation,
      ...secondIdentity,
      obligationId: mortgageObligationId(secondIdentity),
      amountMinor: 400,
      revision: "obligation-revision-2",
    };
    const firstObligation = { ...obligation, amountMinor: 700 };

    expect(findMortgagePaymentGroupReviews([firstObligation, secondObligation], [
      { ...transaction, amountMinor: -1100 },
    ], emptyState)).toMatchObject([{
      reviewId: expect.any(String),
      status: "combined-review",
      obligationIds: [firstObligation.obligationId, secondObligation.obligationId].sort(),
      transactionIds: ["payment-a"],
    }]);
  });

  it("keeps a combined review identity when its transaction is replaced after undo and reimport", () => {
    const firstObligation = { ...obligation, amountMinor: 700 };
    const secondObligation = { ...otherObligation, amountMinor: 400, revision: "obligation-revision-2" };
    const originalReview = findMortgagePaymentGroupReviews([firstObligation, secondObligation], [
      { ...transaction, transactionId: "combined-payment", amountMinor: -1100 },
    ], emptyState)[0];
    const correctedReview = findMortgagePaymentGroupReviews([firstObligation, secondObligation], [
      { ...transaction, transactionId: "corrected-combined-payment", amountMinor: -1100 },
    ], emptyState)[0];

    expect(originalReview?.reviewId).toBeDefined();
    expect(correctedReview?.reviewId).toBe(originalReview?.reviewId);
  });

  it("does not reuse an automatically matched debit in a combined review", () => {
    const firstIdentity = { ...identity, loanId: "loan-b" };
    const firstCombinedObligation: MortgageAutomaticMatchObligation = {
      ...obligation,
      ...firstIdentity,
      obligationId: mortgageObligationId(firstIdentity),
      amountMinor: 700,
      revision: "obligation-revision-2",
    };
    const secondIdentity = { ...identity, loanId: "loan-c" };
    const secondCombinedObligation: MortgageAutomaticMatchObligation = {
      ...obligation,
      ...secondIdentity,
      obligationId: mortgageObligationId(secondIdentity),
      amountMinor: 400,
      revision: "obligation-revision-3",
    };
    const obligations = [obligation, firstCombinedObligation, secondCombinedObligation];

    expect(findAutomaticMortgagePaymentMatches(obligations, [transaction], emptyState)).toHaveLength(1);
    expect(findMortgagePaymentGroupReviews(obligations, [transaction], emptyState)).toEqual([]);
  });

  it("does not propose split or combined review for unreferenced or competing equal-sum evidence", () => {
    const otherReference = { keyId: "key-a", digest: "different-loan" };
    const splitCandidates = [
      { ...transaction, transactionId: "principal-payment", amountMinor: -1090 },
      { ...transaction, transactionId: "unrelated-fee", amountMinor: -10, loanReferenceFingerprint: null },
    ];
    const secondIdentity = { ...identity, loanId: "loan-b" };
    const secondObligation = {
      ...obligation,
      ...secondIdentity,
      obligationId: mortgageObligationId(secondIdentity),
      amountMinor: 400,
      loanReferenceFingerprint: otherReference,
      revision: "obligation-revision-2",
    };

    expect(findMortgagePaymentGroupReviews([obligation], splitCandidates, emptyState)).toEqual([]);
    expect(findMortgagePaymentGroupReviews([obligation, secondObligation], [
      { ...transaction, amountMinor: -1500 },
    ], emptyState)).toEqual([]);
  });

  it("matches a uniquely referenced booked debit within the inclusive three-day window", () => {
    expect(() => findAutomaticMortgagePaymentMatches([obligation], [transaction], emptyState)).not.toThrow();
    expect(findAutomaticMortgagePaymentMatches([obligation], [transaction], emptyState)).toEqual([{
      obligationId: obligation.obligationId,
      transactionId: "payment-a",
      obligationRevision: "obligation-revision-1",
      transactionRevision: "transaction-revision-1",
    }]);
  });

  it("does not automatically match uncertain or incompatible payment evidence", () => {
    const candidates: MortgageAutomaticMatchTransaction[] = [
      { ...transaction, bookedDateIso: "2026-02-02" },
      { ...transaction, accountId: "account-b" },
      { ...transaction, currencyCode: "EUR" },
      { ...transaction, loanReferenceFingerprint: null },
      { ...transaction, loanReferenceFingerprint: { keyId: "key-b", digest: "fingerprint-a" } },
      { ...transaction, amountMinor: 1100 },
    ];
    for (const candidate of candidates) {
      expect(findAutomaticMortgagePaymentMatches([obligation], [candidate], emptyState)).toEqual([]);
    }
    expect(findAutomaticMortgagePaymentMatches([{
      ...obligation,
      dueDate: { kind: "derived", dateIso: "2026-01-29" },
    }], [transaction], emptyState)).toEqual([]);
  });

  it("does not use zero-value payments or obligations as settlement evidence", () => {
    const zeroObligation = { ...obligation, amountMinor: 0 };
    const zeroPayment = { ...transaction, amountMinor: 0 };

    expect(findAutomaticMortgagePaymentMatches([obligation], [zeroPayment], emptyState)).toEqual([]);
    expect(findAutomaticMortgagePaymentMatches([zeroObligation], [transaction], emptyState)).toEqual([]);
    expect(findMortgagePaymentGroupReviews([zeroObligation], [transaction], emptyState)).toEqual([]);
  });

  it("does not automatically associate ambiguous transactions or competing obligations", () => {
    expect(findAutomaticMortgagePaymentMatches([obligation], [
      transaction,
      { ...transaction, transactionId: "payment-b" },
    ], emptyState)).toEqual([]);
    expect(findAutomaticMortgagePaymentMatches([
      obligation,
      otherObligation,
    ], [transaction], emptyState)).toEqual([]);
  });

  it("does not auto-match a debit that could also settle an obligation with a derived date", () => {
    expect(findAutomaticMortgagePaymentMatches([
      obligation,
      {
        ...otherObligation,
        dueDate: { kind: "derived", dateIso: "2026-01-29" },
      },
    ], [transaction], emptyState)).toEqual([]);
  });

  it("does not auto-match when another equal obligation has unknown timing", () => {
    expect(findAutomaticMortgagePaymentMatches([
      obligation,
      {
        ...otherObligation,
        dueDate: { kind: "unknown" },
      },
    ], [transaction], emptyState)).toEqual([]);
  });

  it("treats a nearby obligation with an unknown debit account as competing", () => {
    const other = {
      ...otherObligation,
      debitAccountId: null,
    };
    expect(findAutomaticMortgagePaymentMatches([obligation, other], [transaction], emptyState)).toEqual([]);
    expect(findAutomaticMortgagePaymentMatches([
      obligation,
      { ...other, dueDate: { kind: "lender", dateIso: "2026-01-01" } },
    ], [transaction], emptyState)).toHaveLength(1);
  });

  it("counts an obligation with unknown statement coverage when assessing ambiguity", () => {
    expect(findAutomaticMortgagePaymentMatches([
      obligation,
      { ...otherObligation, statementCoverageConfirmed: false },
    ], [transaction], emptyState)).toEqual([]);
  });

  it("does not match an obligation whose whole due-date window lacks confirmed statement coverage", () => {
    const uncovered = { ...obligation, statementCoverageConfirmed: false };
    expect(findAutomaticMortgagePaymentMatches([uncovered], [transaction], emptyState)).toEqual([]);
  });

  it("does not hide an equal candidate merely because its loan reference is missing", () => {
    expect(findAutomaticMortgagePaymentMatches([obligation], [
      transaction,
      { ...transaction, transactionId: "payment-b", loanReferenceFingerprint: null },
    ], emptyState)).toEqual([]);
  });

  it("matches the negative edge of the date window and excludes the next day", () => {
    expect(findAutomaticMortgagePaymentMatches([obligation], [
      { ...transaction, bookedDateIso: "2026-01-26" },
    ], emptyState)).toHaveLength(1);
    expect(findAutomaticMortgagePaymentMatches([obligation], [
      { ...transaction, bookedDateIso: "2026-01-25" },
    ], emptyState)).toEqual([]);
  });

  it("rejects malformed or duplicate evidence instead of making an association", () => {
    expect(() => findAutomaticMortgagePaymentMatches([obligation], [
      { ...transaction, bookedDateIso: "2026-02-30" },
    ], emptyState)).toThrow(/invalid/i);
    expect(() => findAutomaticMortgagePaymentMatches([obligation], [
      transaction, transaction,
    ], emptyState)).toThrow(/duplicate/i);
  });

  it("rejects an obligation ID that does not match its loan and period", () => {
    const alteredIdentity = { ...obligation, ...identity, loanId: "different-loan" };
    expect(() => findAutomaticMortgagePaymentMatches([alteredIdentity], [transaction], emptyState))
      .toThrow(/identity/i);
  });

  it("does not rematch a rejected pair at the same revisions or reuse associated records", () => {
    const rejection = {
      obligationId: obligation.obligationId,
      transactionId: transaction.transactionId,
      obligationRevision: obligation.revision,
      transactionRevision: transaction.revision,
    };
    expect(findAutomaticMortgagePaymentMatches([obligation], [transaction], {
      ...emptyState, rejectedPairs: [rejection],
    })).toEqual([]);
    expect(findAutomaticMortgagePaymentMatches([obligation], [transaction], {
      ...emptyState, unavailableTransactionIds: [transaction.transactionId],
    })).toEqual([]);
    expect(findAutomaticMortgagePaymentMatches([obligation], [transaction], {
      ...emptyState, unavailableObligationIds: [obligation.obligationId],
    })).toEqual([]);
    expect(findAutomaticMortgagePaymentMatches([obligation], [
      { ...transaction, revision: "transaction-revision-2" },
    ], { ...emptyState, rejectedPairs: [rejection] })).toEqual([]);
  });
});
