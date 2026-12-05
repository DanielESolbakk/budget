export interface MortgageHistoricalPaymentDecision {
  readonly id: string;
  readonly sequence: number;
  readonly householdId: string;
  readonly loanId: string;
  readonly accountId: string;
  readonly transactionId: string;
  readonly loanRevision: string;
  readonly transactionRevision: string;
  readonly action: "confirm" | "unlink";
  readonly recordedAtIso: string;
}

export function getActiveMortgageHistoricalPaymentDecisions(
  decisions: readonly MortgageHistoricalPaymentDecision[]
): MortgageHistoricalPaymentDecision[] {
  const active = new Map<string, MortgageHistoricalPaymentDecision>();
  const ids = new Set<string>();
  const sequences = new Set<number>();
  let householdId: string | undefined;
  for (const decision of [...decisions].sort((left, right) => left.sequence - right.sequence)) {
    if ([decision.id, decision.householdId, decision.loanId, decision.accountId, decision.transactionId,
      decision.loanRevision, decision.transactionRevision]
      .some((value) => typeof value !== "string" || value.trim() === "") ||
      !Number.isSafeInteger(decision.sequence) || decision.sequence <= 0 ||
      typeof decision.recordedAtIso !== "string" || !decision.recordedAtIso.includes("T") ||
      Number.isNaN(Date.parse(decision.recordedAtIso)) ||
      (decision.action !== "confirm" && decision.action !== "unlink") ||
      ids.has(decision.id) || sequences.has(decision.sequence) ||
      (householdId !== undefined && householdId !== decision.householdId)) {
      throw new Error("Invalid historical mortgage payment decision history.");
    }
    ids.add(decision.id);
    sequences.add(decision.sequence);
    householdId = decision.householdId;
    const previous = active.get(decision.transactionId);
    if (decision.action === "confirm") {
      if (previous !== undefined) throw new Error("Mortgage payment already has a confirmed association.");
      active.set(decision.transactionId, decision);
    } else {
      if (previous === undefined || previous.loanId !== decision.loanId ||
          previous.accountId !== decision.accountId || previous.loanRevision !== decision.loanRevision ||
          previous.transactionRevision !== decision.transactionRevision) {
        throw new Error("Historical mortgage payment unlink does not reference an active association.");
      }
      active.delete(decision.transactionId);
    }
  }
  return [...active.values()];
}
