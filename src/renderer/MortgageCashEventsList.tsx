import React from "react";
import type { MortgageCashEvent } from "../shared/mortgageCashEvents.js";
import { formatCurrencyAmount } from "./formatCurrencyAmount.js";

export function MortgageCashEventsList({
  events,
  showPeriod = false,
  onOpenMortgageReview,
}: {
  events: readonly MortgageCashEvent[];
  showPeriod?: boolean;
  onOpenMortgageReview?: (loanId: string) => void;
}): React.JSX.Element {
  return (
    <ul className="financial-rows" aria-label="Mortgage obligations">
      {events.map((event) => (
        <li key={event.obligationId}>
          <span>
            {event.loanLabel} ·{" "}
            {showPeriod && `Bank period ${event.periodStartIso.slice(0, 7)} · `}
            {event.collectionDate.kind === "unknown"
              ? "Collection date unknown"
              : `Collection date ${event.collectionDate.dateIso}`}
            {` · ${mortgageSettlementLabel(event.settlement.status)}`}
            {` · ${mortgageCoverageLabel(event.coverage.status)}`}
            {` · ${mortgageCashScopeLabel(event.cashScope.status)} cash scope`}
            {event.sourceValidity === "invalidated" ? " · Source invalidated" : ""}
            {event.sourceValidity === "superseded" ? " · Source superseded or retired" : ""}
          </span>
          {onOpenMortgageReview !== undefined && (
            <button type="button" onClick={() => onOpenMortgageReview(event.loanId)}>
              Review payments for {event.loanLabel}
            </button>
          )}
          <span className="financial-row-value mortgage-cash-event-values">
            {event.sourceValidity === "active" ? "Scheduled" : "Original plan"}{" "}
            {formatCurrencyAmount(event.amountMinor, event.currencyCode)}
            {event.plannedComponents.principalMinor !== null && (
              <span>
                {" "}Planned principal {formatCurrencyAmount(event.plannedComponents.principalMinor, event.currencyCode)}.
              </span>
            )}
            {event.plannedComponents.interestMinor !== null && (
              <span>
                {" "}Planned interest {formatCurrencyAmount(event.plannedComponents.interestMinor, event.currencyCode)}.
              </span>
            )}
            {event.plannedComponents.feeMinor !== null && (
              <span>
                {" "}Planned fee {formatCurrencyAmount(event.plannedComponents.feeMinor, event.currencyCode)}.
              </span>
            )}
            {event.settlement.bookedTransactions
              .filter((transaction) => !event.settlement.reversals.some(
                (reversal) => reversal.transactionId === transaction.transactionId
              ))
              .map((transaction) => {
                const paymentLabel = event.settlement.status === "booked" && transaction.isCurrentAssociation
                  ? "Booked"
                  : "Previously linked";
                return (
                  <span key={transaction.transactionId}>
                    {transaction.currencyCode === null
                      ? ` ${paymentLabel} transaction with unknown currency on ${transaction.bookedAtIso}.`
                      : ` ${paymentLabel} ${formatCurrencyAmount(transaction.amountMinor, transaction.currencyCode)} on ${transaction.bookedAtIso}.`}
                  </span>
                );
              })}
            {event.settlement.reversals.map((reversal) => (
              <span key={reversal.decisionId}>
                {reversal.bookedTransaction === null
                  ? ` ${reversal.isCurrentAssociation ? "Explicit" : "Previously linked"} reversal transaction is no longer available.`
                  : ` ${reversal.isCurrentAssociation ? "Explicit reversal linked" : "Previously linked reversal"}: ${
                    reversal.bookedTransaction.merchantRaw
                  } on ${reversal.bookedTransaction.bookedAtIso}, ${
                    reversal.bookedTransaction.currencyCode === null
                      ? "currency unknown"
                      : formatCurrencyAmount(
                        reversal.bookedTransaction.amountMinor, reversal.bookedTransaction.currencyCode
                      )
                  }.${reversal.isCurrentAssociation ? " Payment review remains open." : ""}`}
              </span>
            ))}
            <span>
              {event.settlement.bookedAmountMinor === null
                ? " Booked amount unknown."
                : ` Booked total ${formatCurrencyAmount(event.settlement.bookedAmountMinor, event.currencyCode)}.`}
            </span>
            <span>
              {event.settlement.remainingAmountMinor === null
                ? " Remaining unknown."
                : ` Remaining ${formatCurrencyAmount(event.settlement.remainingAmountMinor, event.currencyCode)}.`}
            </span>
            <span>
              {event.settlement.differenceMinor === null
                ? " Difference unknown."
                : ` Difference ${formatCurrencyAmount(event.settlement.differenceMinor, event.currencyCode)}.`}
            </span>
          </span>
        </li>
      ))}
    </ul>
  );
}

function mortgageSettlementLabel(status: MortgageCashEvent["settlement"]["status"]): string {
  const labels: Record<MortgageCashEvent["settlement"]["status"], string> = {
    unknown: "Payment match unknown",
    unmatched: "No confirmed payment link",
    pending: "Pending bank observation (not booked)",
    booked: "Payment linked",
    "split-review": "Split payment needs review",
    "combined-review": "Combined payment needs review",
    "needs-review": "Payment link needs review",
  };
  return labels[status];
}

function mortgageCoverageLabel(status: MortgageCashEvent["coverage"]["status"]): string {
  const labels = {
    complete: "Complete statement coverage",
    partial: "Partial statement coverage",
    unknown: "Unknown statement coverage",
  } as const;
  return labels[status];
}

function mortgageCashScopeLabel(status: MortgageCashEvent["cashScope"]["status"]): string {
  const labels = {
    full: "Full",
    partial: "Partial",
    unknown: "Unknown",
  } as const;
  return labels[status];
}
