import React from "react";
import type { MortgageImportReviewHint } from "../../shared/mortgageCashEvents.js";

export function MortgageImportReviewReminder({
  importJobId,
  onOpenLoans,
}: {
  readonly importJobId: string;
  readonly onOpenLoans: (loanId: string) => void;
}): React.JSX.Element | null {
  const [hints, setHints] = React.useState<readonly MortgageImportReviewHint[]>([]);
  const [error, setError] = React.useState(false);

  React.useEffect(() => {
    let active = true;
    setHints([]);
    setError(false);
    Promise.resolve()
      .then(() => window.budgetApi.mortgageImport.reviewImportedPayments(importJobId))
      .then((result) => { if (active) setHints(result); })
      .catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [importJobId]);

  if (error) {
    return <p role="status">Mortgage payment review could not be checked. You can review it in Loans.</p>;
  }
  if (hints.length === 0) return null;
  return (
    <section role="region" aria-label="Mortgage payment review reminder">
      <p>Possible payments may need review. They could be unrelated; this does not establish a problem with the statement or bank plan.</p>
      <ul>
        {hints.map((hint) => (
          <li key={hint.loanId}>
            {hint.loanLabel}
            {hint.paymentAccountConfigured
              ? hint.differentAccount ? " — possible payment from another account" : ""
              : " — no payment account is configured; setup is needed before reviewing possible payments"}
            <button type="button" onClick={() => onOpenLoans(hint.loanId)}>
              {hint.paymentAccountConfigured
                ? `Review mortgage payments for ${hint.loanLabel}`
                : `Set up payment account for ${hint.loanLabel}`}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
