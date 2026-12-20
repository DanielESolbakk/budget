import { describe, expect, it } from "vitest";
import {
  assessMortgagePaymentDecisions,
  getActiveMortgagePaymentDecisions,
  type MortgagePaymentDecision,
} from "../../src/domain/import/mortgagePaymentDecisions.js";
import { mortgageObligationId } from "../../src/shared/mortgageCashEvents.js";

const identity = {
  householdId: "household-a",
  loanId: "loan-a",
  loanPartId: null,
  periodStartIso: "2026-01-01",
  periodEndExclusiveIso: "2026-02-01",
};
const rejected: MortgagePaymentDecision = {
  ...identity,
  id: "decision-1",
  sequence: 1,
  accountId: "account-a",
  obligationId: mortgageObligationId(identity),
  sourceVersionId: "version-a",
  transactionId: "payment-a",
  obligationRevision: "obligation-revision-a",
  transactionRevision: "transaction-revision-a",
  action: "reject",
  recordedAtIso: "2026-02-02T00:00:00.000Z",
};

describe("mortgage payment decisions", () => {
  it("retains rejected pairs and prevents an active payment from being reused", () => {
    const confirmed: MortgagePaymentDecision = {
      ...rejected, id: "decision-2", sequence: 2, transactionId: "payment-b", action: "confirm",
    };
    expect(assessMortgagePaymentDecisions([confirmed, rejected])).toEqual({
      unavailableObligationIds: [rejected.obligationId],
      unavailableTransactionIds: ["payment-b"],
      rejectedPairs: [{
        obligationId: rejected.obligationId,
        transactionId: "payment-a",
        obligationRevision: "obligation-revision-a",
        transactionRevision: "transaction-revision-a",
      }],
    });
  });

  it("retains an unlink as a rejection so it cannot silently relink the same payment", () => {
    const confirmed: MortgagePaymentDecision = { ...rejected, action: "confirm" };
    const unlinked: MortgagePaymentDecision = {
      ...confirmed, id: "decision-2", sequence: 2, action: "unlink",
    };
    const state = assessMortgagePaymentDecisions([confirmed, unlinked]);
    expect(state.unavailableObligationIds).toEqual([]);
    expect(state.unavailableTransactionIds).toEqual([]);
    expect(state.rejectedPairs).toContainEqual({
      obligationId: rejected.obligationId,
      transactionId: "payment-a",
      obligationRevision: "obligation-revision-a",
      transactionRevision: "transaction-revision-a",
    });
  });

  it("rejects conflicting confirmations and invalid unlinks rather than discarding history", () => {
    const confirmed: MortgagePaymentDecision = { ...rejected, action: "confirm" };
    const february = { ...identity, periodStartIso: "2026-02-01", periodEndExclusiveIso: "2026-03-01" };
    expect(() => assessMortgagePaymentDecisions([
      confirmed,
      { ...confirmed, ...february, id: "decision-2", sequence: 2, obligationId: mortgageObligationId(february) },
    ])).toThrow(/already/i);
    expect(() => assessMortgagePaymentDecisions([
      { ...rejected, action: "unlink" },
    ])).toThrow(/unlink/i);
  });

  it("rejects history that assigns an obligation to another loan", () => {
    expect(() => assessMortgagePaymentDecisions([
      { ...rejected, loanId: "different-loan" },
    ])).toThrow(/identity/i);
  });

  it("keeps a reviewed association active and rejects review of a different payment", () => {
    const confirmed: MortgagePaymentDecision = { ...rejected, action: "confirm" };
    const reviewed: MortgagePaymentDecision = {
      ...confirmed, id: "decision-2", sequence: 2, action: "reconfirm",
      sourceVersionId: "version-b", obligationRevision: "new-obligation-revision",
      transactionRevision: "new-transaction-revision",
    };
    expect(getActiveMortgagePaymentDecisions([confirmed, reviewed])).toEqual([reviewed]);
    expect(() => assessMortgagePaymentDecisions([
      confirmed, { ...reviewed, transactionId: "different-payment" },
    ])).toThrow(/active association/i);
    expect(() => assessMortgagePaymentDecisions([reviewed])).toThrow(/active association/i);
  });

  it("keeps an explicitly linked reversal unavailable for future matching", () => {
    const confirmed: MortgagePaymentDecision = { ...rejected, action: "confirm" };
    const reversed: MortgagePaymentDecision = {
      ...confirmed,
      id: "decision-2",
      sequence: 2,
      action: "reverse",
      reversalOfDecisionId: confirmed.id,
      reversalTransactionId: "refund-a",
      reversalTransactionRevision: "refund-revision-a",
    };

    expect(assessMortgagePaymentDecisions([confirmed, reversed]).unavailableTransactionIds)
      .toEqual(["payment-a", "refund-a"]);
  });

  it("rejects a reversal tied to an outdated payment revision or account", () => {
    const confirmed: MortgagePaymentDecision = { ...rejected, action: "confirm" };
    const reversal: MortgagePaymentDecision = {
      ...confirmed,
      id: "decision-2",
      sequence: 2,
      action: "reverse",
      reversalOfDecisionId: confirmed.id,
      reversalTransactionId: "refund-a",
      reversalTransactionRevision: "refund-revision-a",
    };

    expect(() => assessMortgagePaymentDecisions([
      confirmed, { ...reversal, transactionRevision: "corrected-transaction-revision" },
    ])).toThrow(/reversal/i);
    expect(() => assessMortgagePaymentDecisions([
      confirmed, { ...reversal, accountId: "account-b" },
    ])).toThrow(/reversal/i);
  });

  it("rejects an unlink that claims different account or accepted evidence", () => {
    const confirmed: MortgagePaymentDecision = { ...rejected, action: "confirm", matchMethod: "manual" };
    const unlink: MortgagePaymentDecision = {
      ...confirmed, id: "decision-2", sequence: 2, action: "unlink",
    };
    for (const change of [
      { accountId: "another-account" },
      { sourceVersionId: "another-version" },
      { obligationRevision: "another-obligation-revision" },
      { transactionRevision: "another-transaction-revision" },
      { matchMethod: "automatic" as const },
    ]) {
      expect(() => assessMortgagePaymentDecisions([confirmed, { ...unlink, ...change }]))
        .toThrow(/unlink/i);
    }
  });

  it("rejects an automatically created decision that claims a manual match", () => {
    const decision: MortgagePaymentDecision = {
      ...rejected, action: "confirm", decisionOrigin: "automatic", matchMethod: "manual",
    };
    expect(() => assessMortgagePaymentDecisions([decision])).toThrow(/invalid/i);
  });

  it("preserves automatic evidence when marking an association for review", () => {
    const confirmed: MortgagePaymentDecision = {
      ...rejected, action: "confirm", decisionOrigin: "automatic",
    };
    const review: MortgagePaymentDecision = { ...confirmed, id: "review", sequence: 2, action: "review" };
    expect(getActiveMortgagePaymentDecisions([confirmed, review])).toEqual([review]);
    for (const change of [
      { transactionId: "different-payment" },
      { sourceVersionId: "different-source" },
      { obligationRevision: "different-revision" },
      { decisionOrigin: "user" as const },
    ]) {
      expect(() => assessMortgagePaymentDecisions([confirmed, { ...review, ...change }]))
        .toThrow(/review/i);
    }
    expect(() => assessMortgagePaymentDecisions([review])).toThrow(/review/i);
  });
});
