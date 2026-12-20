import type { MortgageAutomaticMatchState } from "./mortgagePaymentMatching.js";
import {
  mortgageObligationId,
  type MortgageObligationIdentity,
} from "../../shared/mortgageCashEvents.js";

export interface MortgagePaymentDecision extends MortgageObligationIdentity {
  readonly id: string;
  readonly sequence: number;
  readonly accountId: string;
  readonly obligationId: string;
  readonly sourceVersionId: string;
  readonly transactionId: string;
  readonly obligationRevision: string;
  readonly transactionRevision: string;
  readonly action: "confirm" | "reconfirm" | "review" | "reject" | "unlink" | "reverse";
  readonly reversalOfDecisionId?: string;
  readonly reversalTransactionId?: string;
  readonly reversalTransactionRevision?: string;
  readonly matchMethod?: "manual" | "automatic";
  readonly decisionOrigin?: "user" | "automatic";
  readonly recordedAtIso: string;
}

export function getActiveMortgagePaymentDecisions(
  decisions: readonly MortgagePaymentDecision[]
): MortgagePaymentDecision[] {
  assessMortgagePaymentDecisions(decisions);
  const active = new Map<string, MortgagePaymentDecision>();
  for (const decision of [...decisions].sort((left, right) => left.sequence - right.sequence)) {
    if (decision.action === "confirm" || decision.action === "reconfirm" ||
        decision.action === "review" || decision.action === "reverse") {
      active.set(decision.obligationId, decision);
    }
    if (decision.action === "unlink") active.delete(decision.obligationId);
  }
  return [...active.values()];
}

export function assessMortgagePaymentDecisions(
  decisions: readonly MortgagePaymentDecision[]
): MortgageAutomaticMatchState {
  const activeByObligation = new Map<string, MortgagePaymentDecision>();
  const activeByTransaction = new Map<string, MortgagePaymentDecision>();
  const rejectedPairs = new Map<string, MortgageAutomaticMatchState["rejectedPairs"][number]>();
  const reversalTransactionIds = new Set<string>();
  const ids = new Set<string>();
  const sequences = new Set<number>();
  let householdId: string | undefined;

  for (const decision of [...decisions].sort((left, right) => left.sequence - right.sequence)) {
    if (
      [decision.id, decision.householdId, decision.loanId, decision.accountId, decision.obligationId,
        decision.sourceVersionId, decision.transactionId, decision.obligationRevision,
        decision.transactionRevision].some((value) => typeof value !== "string" || value.trim() === "") ||
      !Number.isSafeInteger(decision.sequence) || decision.sequence <= 0 ||
      !decision.recordedAtIso.includes("T") || Number.isNaN(Date.parse(decision.recordedAtIso)) ||
      !["confirm", "reconfirm", "review", "reject", "unlink", "reverse"].includes(decision.action) ||
      (decision.action === "reverse"
        ? typeof decision.reversalOfDecisionId !== "string" ||
          decision.reversalOfDecisionId.trim() === "" ||
          typeof decision.reversalTransactionId !== "string" ||
          decision.reversalTransactionId.trim() === "" ||
          decision.reversalTransactionId === decision.transactionId ||
          typeof decision.reversalTransactionRevision !== "string" ||
          decision.reversalTransactionRevision.trim() === ""
        : decision.reversalOfDecisionId !== undefined || decision.reversalTransactionId !== undefined ||
          decision.reversalTransactionRevision !== undefined) ||
      (decision.matchMethod !== undefined && decision.matchMethod !== "manual" &&
        decision.matchMethod !== "automatic") ||
      (decision.decisionOrigin !== undefined && decision.decisionOrigin !== "user" &&
        decision.decisionOrigin !== "automatic") ||
      (decision.decisionOrigin === "automatic" &&
        ((decision.action !== "confirm" && decision.action !== "review") || decision.matchMethod === "manual")) ||
      ids.has(decision.id) || sequences.has(decision.sequence) ||
      (householdId !== undefined && householdId !== decision.householdId)
    ) {
      throw new Error("Invalid mortgage payment decision history.");
    }
    ids.add(decision.id);
    sequences.add(decision.sequence);
    householdId = decision.householdId;
    if (mortgageObligationId(decision) !== decision.obligationId) {
      throw new Error("Mortgage payment decision identity does not match its loan and period.");
    }
    const active = activeByObligation.get(decision.obligationId);
    const pair = JSON.stringify([decision.obligationId, decision.transactionId]);
    if (decision.action === "confirm") {
      if (active !== undefined || activeByTransaction.has(decision.transactionId) ||
          reversalTransactionIds.has(decision.transactionId)) {
        throw new Error("Mortgage obligation or payment already has a confirmed association.");
      }
      activeByObligation.set(decision.obligationId, decision);
      activeByTransaction.set(decision.transactionId, decision);
      continue;
    }
    if (decision.action === "review") {
      if (decision.decisionOrigin !== "automatic" || active === undefined || active.action !== "confirm" ||
          active.decisionOrigin !== "automatic" || active.transactionId !== decision.transactionId ||
          active.accountId !== decision.accountId || active.sourceVersionId !== decision.sourceVersionId ||
          active.obligationRevision !== decision.obligationRevision ||
          active.transactionRevision !== decision.transactionRevision ||
          (active.matchMethod ?? "automatic") !== (decision.matchMethod ?? "automatic")) {
        throw new Error("Mortgage payment review does not reference an automatic association.");
      }
      activeByObligation.set(decision.obligationId, decision);
      activeByTransaction.set(decision.transactionId, decision);
      continue;
    }
    if (decision.action === "reverse") {
      const reversalTransactionId = decision.reversalTransactionId;
      if (active === undefined || (active.action !== "confirm" && active.action !== "reconfirm") ||
          active.id !== decision.reversalOfDecisionId ||
          active.transactionId !== decision.transactionId || active.loanId !== decision.loanId ||
          active.accountId !== decision.accountId || active.sourceVersionId !== decision.sourceVersionId ||
          active.obligationRevision !== decision.obligationRevision ||
          active.transactionRevision !== decision.transactionRevision ||
          (active.matchMethod ?? "automatic") !== (decision.matchMethod ?? "automatic") ||
          reversalTransactionId === undefined || reversalTransactionIds.has(reversalTransactionId) ||
          activeByTransaction.has(reversalTransactionId)) {
        throw new Error("Mortgage payment reversal does not reference an active association.");
      }
      reversalTransactionIds.add(reversalTransactionId);
      rejectedPairs.set(pair, {
        obligationId: decision.obligationId,
        transactionId: decision.transactionId,
        obligationRevision: decision.obligationRevision,
        transactionRevision: decision.transactionRevision,
      });
      activeByObligation.set(decision.obligationId, decision);
      activeByTransaction.set(decision.transactionId, decision);
      continue;
    }
    if (decision.action === "reconfirm") {
      if (active === undefined || active.action === "reverse" || active.transactionId !== decision.transactionId ||
          active.accountId !== decision.accountId) {
        throw new Error("Mortgage payment review does not reference an active association.");
      }
      activeByObligation.set(decision.obligationId, decision);
      activeByTransaction.set(decision.transactionId, decision);
      continue;
    }
    if (decision.action === "unlink") {
      if (active === undefined || active.transactionId !== decision.transactionId ||
          active.loanId !== decision.loanId || active.accountId !== decision.accountId ||
          active.sourceVersionId !== decision.sourceVersionId ||
          active.obligationRevision !== decision.obligationRevision ||
          active.transactionRevision !== decision.transactionRevision ||
          (active.matchMethod ?? "automatic") !== (decision.matchMethod ?? "automatic")) {
        throw new Error("Mortgage payment unlink does not reference an active association.");
      }
      activeByObligation.delete(decision.obligationId);
      activeByTransaction.delete(decision.transactionId);
    } else if (active?.transactionId === decision.transactionId) {
      throw new Error("An active mortgage payment association cannot be rejected.");
    }
    rejectedPairs.set(pair, {
      obligationId: decision.obligationId,
      transactionId: decision.transactionId,
      obligationRevision: decision.obligationRevision,
      transactionRevision: decision.transactionRevision,
    });
  }
  return {
    unavailableObligationIds: [...activeByObligation.keys()].sort(),
    unavailableTransactionIds: [...new Set([...activeByTransaction.keys(), ...reversalTransactionIds])].sort(),
    rejectedPairs: [...rejectedPairs.values()],
  };
}
