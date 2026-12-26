import React from "react";
import { MortgageCashEventsList } from "../../MortgageCashEventsList.js";
import { isCurrencyCode, type Account } from "../../../domain/types.js";
import { minorUnitsToDecimal } from "../../../domain/money/minorUnits.js";
import type {
  MortgageAutomaticMatchPreview,
  MortgageCurrencyUnknownCandidate,
  MortgageManualMatchPreview,
  MortgageHistoricalPaymentCandidate,
  MortgageHistoricalPaymentPreview,
  MortgageReconciliationIncompleteReason,
  MortgageReconciliationPreview,
  MortgagePaymentReversalCandidate,
  MortgagePaymentScopeSetting,
} from "../../../shared/mortgageCashEvents.js";
import { errorMessage } from "../registryErrorMessage.js";
import { formatAmount } from "./loanFormState.js";

const incompleteMessages: Record<MortgageReconciliationIncompleteReason, string> = {
  "coverage-unknown": "Statement coverage around a bank due date is not confirmed.",
  "competing-source-unknown": "Another bank plan has incomplete evidence that could affect matching.",
  "currency-unknown": "Currency is unknown for a bank period or an account transaction.",
  "due-date-unknown": "The bank did not supply an exact due date for a period.",
  "reference-unknown": "A strong bank loan reference is unavailable.",
  "source-inactive": "No bank plan is currently selected for this loan.",
  "source-invalidated": "Bank periods need review after a recorded loan change.",
  "too-many-candidates": "Some bank periods have more possible payments than fit on one page.",
  "unsupported-period": "Some bank periods cannot be matched with the available evidence.",
  "unresolved-match": "At least one bank period has no confirmed or proposed link.",
};

export function MortgagePaymentReview({
  loanId,
  onPaymentChanged,
  openRequestId,
  onOpenRequestHandled,
  accountReviewRequest,
  onAccountReviewRequestHandled,
}: {
  readonly loanId: string;
  readonly onPaymentChanged: () => void;
  readonly openRequestId?: number | null;
  readonly onOpenRequestHandled?: (requestId: number) => void;
  readonly accountReviewRequest?: { readonly accountId: string; readonly requestId: number } | null;
  readonly onAccountReviewRequestHandled?: (requestId: number) => void;
}): React.JSX.Element {
  const [isOpen, setIsOpen] = React.useState(false);
  const [accounts, setAccounts] = React.useState<readonly Account[]>([]);
  const [accountId, setAccountId] = React.useState("");
  const [cashScope, setCashScope] = React.useState<MortgagePaymentScopeSetting["scope"]>("unknown");
  const [scopeNeedsReview, setScopeNeedsReview] = React.useState(false);
  const [preview, setPreview] = React.useState<MortgageReconciliationPreview | null>(null);
  const [manualPage, setManualPage] = React.useState(0);
  const [showRejected, setShowRejected] = React.useState(false);
  const [searchWindowDays, setSearchWindowDays] = React.useState<3 | 14>(3);
  const [currencyDrafts, setCurrencyDrafts] = React.useState<Record<string, string>>({});
  const [showConfirmedCurrencies, setShowConfirmedCurrencies] = React.useState(false);
  const [historicalMonth, setHistoricalMonth] = React.useState("");
  const [historicalPage, setHistoricalPage] = React.useState(0);
  const [historical, setHistorical] = React.useState<MortgageHistoricalPaymentPreview | null>(null);
  const [isWorking, setIsWorking] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [status, setStatus] = React.useState<string | null>(null);
  const generation = React.useRef(0);
  const handledOpenRequestId = React.useRef<number | null>(null);
  const handledAccountReviewRequestId = React.useRef<number | null>(null);
  const reviewHeading = React.useRef<HTMLHeadingElement>(null);

  React.useEffect(() => () => { generation.current += 1; }, []);

  const openReview = React.useCallback(async (requestedAccountId?: string): Promise<void> => {
    const request = ++generation.current;
    setIsOpen(true);
    setIsWorking(true);
    setError(null);
    if (requestedAccountId !== undefined) {
      setAccountId("");
      setPreview(null);
      setHistorical(null);
      setStatus(null);
    }
    try {
      const [context, savedScope] = await Promise.all([
        window.budgetApi.accounts.getCurrent(),
        window.budgetApi.mortgageImport.getPaymentScope(loanId),
      ]);
      if (context === null) throw new Error("The household is not available.");
      if (request === generation.current) {
        setAccounts(context.accounts);
        if (requestedAccountId !== undefined) {
          if (!context.accounts.some((account) => account.id === requestedAccountId)) {
            setAccountId("");
            throw new Error("The affected payment account is no longer available. Choose an available account.");
          }
          setAccountId(requestedAccountId);
          setCashScope(savedScope?.accountId === requestedAccountId && !savedScope.requiresReconfirmation
            ? savedScope.scope : "unknown");
          setScopeNeedsReview(savedScope?.accountId === requestedAccountId && savedScope.requiresReconfirmation);
          setStatus("Find payment proposals to review the affected links using current evidence.");
        } else if (savedScope !== null) {
          setAccountId(savedScope.accountId);
          setCashScope(savedScope.requiresReconfirmation ? "unknown" : savedScope.scope);
          setScopeNeedsReview(savedScope.requiresReconfirmation);
        }
      }
    } catch (failure: unknown) {
      if (request === generation.current) setError(errorMessage(failure, "Unable to load payment accounts."));
    } finally {
      if (request === generation.current) setIsWorking(false);
    }
  }, [loanId]);

  React.useEffect(() => {
    if (openRequestId == null || handledOpenRequestId.current === openRequestId) return;
    handledOpenRequestId.current = openRequestId;
    void openReview();
    onOpenRequestHandled?.(openRequestId);
  }, [onOpenRequestHandled, openRequestId, openReview]);

  React.useEffect(() => {
    if (accountReviewRequest == null || handledAccountReviewRequestId.current === accountReviewRequest.requestId) return;
    handledAccountReviewRequestId.current = accountReviewRequest.requestId;
    void openReview(accountReviewRequest.accountId);
    reviewHeading.current?.focus();
    onAccountReviewRequestHandled?.(accountReviewRequest.requestId);
  }, [accountReviewRequest, onAccountReviewRequestHandled, openReview]);

  React.useEffect(() => {
    if (isOpen) reviewHeading.current?.focus();
  }, [isOpen]);

  async function savePaymentScope(): Promise<void> {
    if (accountId === "") return;
    const request = ++generation.current;
    setIsWorking(true);
    setError(null);
    setStatus(null);
    try {
      await window.budgetApi.mortgageImport.savePaymentScope({ loanId, accountId, scope: cashScope });
      onPaymentChanged();
      if (request === generation.current) {
        setScopeNeedsReview(false);
        setPreview(null);
        setStatus("Payment account and cash scope saved.");
      }
    } catch (failure: unknown) {
      if (request === generation.current) setError(errorMessage(failure, "Unable to save the payment account and cash scope."));
    } finally {
      if (request === generation.current) setIsWorking(false);
    }
  }

  async function confirmCurrency(candidate: MortgageCurrencyUnknownCandidate): Promise<void> {
    const request = ++generation.current;
    setIsWorking(true);
    setError(null);
    setStatus(null);
    let saved = false;
    try {
      await window.budgetApi.mortgageImport.confirmPaymentCurrency({
        loanId, accountId, candidate, currencyCode: currencyDrafts[candidate.transactionId] ?? "", searchWindowDays,
      });
      saved = true;
      onPaymentChanged();
      if (request !== generation.current) return;
      setPreview(null);
      setHistorical(null);
      setStatus("Currency confirmed for this transaction throughout the app.");
      const result = await window.budgetApi.mortgageImport.previewPayments({
        loanId, accountId, manualPage, showRejected, searchWindowDays,
      });
      if (request === generation.current) setPreview(result);
    } catch (failure: unknown) {
      if (request === generation.current) {
        setError(errorMessage(failure, saved
          ? "Currency was saved, but payment review could not be refreshed."
          : "Unable to confirm this currency."));
      }
    } finally {
      if (request === generation.current) setIsWorking(false);
    }
  }

  async function findProposals(
    page: number, rejectedView = showRejected, windowDays = searchWindowDays
  ): Promise<void> {
    if (accountId === "") return;
    const request = ++generation.current;
    setIsWorking(true);
    setError(null);
    setStatus(null);
    try {
      const result = await window.budgetApi.mortgageImport.previewPayments({
        loanId, accountId, manualPage: page, showRejected: rejectedView, searchWindowDays: windowDays,
      });
      if (request === generation.current) {
        setPreview(result);
        setManualPage(page);
        setShowRejected(rejectedView);
        setSearchWindowDays(windowDays);
      }
    } catch (failure: unknown) {
      if (request === generation.current) {
        setPreview(null);
        setError(errorMessage(failure, "Unable to review mortgage payments."));
      }
    } finally {
      if (request === generation.current) setIsWorking(false);
    }
  }

  async function changeLink(
    action: "confirm" | "manual" | "reject" | "manual-reject" | "reconfirm" | "manual-reconfirm" | "unlink" | "reverse",
    value: MortgageAutomaticMatchPreview | MortgageManualMatchPreview | MortgagePaymentReversalCandidate | string,
    decisionId?: string
  ): Promise<void> {
    const request = ++generation.current;
    setIsWorking(true);
    setError(null);
    setStatus(null);
    let saved = false;
    try {
      if (action === "unlink" && typeof value === "string") {
        await window.budgetApi.mortgageImport.unlinkPayment({ loanId, decisionId: value });
      } else if (action === "manual" && typeof value !== "string" && "previouslyRejected" in value) {
        await window.budgetApi.mortgageImport.confirmManualPayment({
          loanId, accountId, proposal: value, manualPage, showRejected, searchWindowDays,
        });
      } else if (action === "manual-reject" && typeof value !== "string" && "previouslyRejected" in value) {
        await window.budgetApi.mortgageImport.rejectManualPayment({
          loanId, accountId, proposal: value, manualPage, showRejected, searchWindowDays,
        });
      } else if (action === "manual-reconfirm" && typeof value !== "string" &&
                 "previouslyRejected" in value && decisionId !== undefined) {
        await window.budgetApi.mortgageImport.reconfirmManualPayment({ loanId, accountId, proposal: value, decisionId });
      } else if (action === "reverse" && typeof value !== "string" &&
                 "bookedAtIso" in value && decisionId !== undefined) {
        await window.budgetApi.mortgageImport.linkPaymentReversal({
          loanId, accountId, decisionId, candidate: value,
        });
      } else if (action === "reconfirm" && typeof value !== "string" &&
                 "dueDateIso" in value && value.dueDateIso !== null && decisionId !== undefined) {
        const proposal = { ...value, dueDateIso: value.dueDateIso };
        await window.budgetApi.mortgageImport.reconfirmPayment({ loanId, accountId, proposal, decisionId });
      } else if ((action === "confirm" || action === "reject") &&
                 typeof value !== "string" && "dueDateIso" in value && value.dueDateIso !== null) {
        const input = { loanId, accountId, proposal: { ...value, dueDateIso: value.dueDateIso } };
        if (action === "confirm") await window.budgetApi.mortgageImport.confirmPayment(input);
        else await window.budgetApi.mortgageImport.rejectPayment(input);
      } else {
        throw new Error("Invalid mortgage payment action.");
      }
      saved = true;
      onPaymentChanged();
      if (request !== generation.current) return;
      setPreview(null);
      setHistorical(null);
      setStatus(action === "confirm" || action === "manual" || action === "reconfirm" ||
        action === "manual-reconfirm" ? "Payment link confirmed."
        : action === "reverse" ? "Explicit reversal linked; this payment needs review."
        : action === "reject" || action === "manual-reject" ? "Payment proposal rejected." : "Payment link removed.");
      const result = await window.budgetApi.mortgageImport.previewPayments({
        loanId, accountId, manualPage, showRejected, searchWindowDays,
      });
      if (request === generation.current) setPreview(result);
    } catch (failure: unknown) {
      if (request === generation.current) {
        setPreview(null);
        setManualPage(0);
        setError(errorMessage(failure, saved
          ? "The decision was saved, but payment review could not be refreshed."
          : "Unable to save the payment decision."));
      }
    } finally {
      if (request === generation.current) setIsWorking(false);
    }
  }

  async function findHistoricalPayments(page: number): Promise<void> {
    if (accountId === "" || historicalMonth === "") return;
    const request = ++generation.current;
    setIsWorking(true);
    setError(null);
    setStatus(null);
    try {
      const result = await window.budgetApi.mortgageImport.previewHistoricalPayments({
        loanId, accountId, yearMonth: historicalMonth, page,
      });
      if (request === generation.current) {
        setHistorical(result);
        setHistoricalPage(page);
      }
    } catch (failure: unknown) {
      if (request === generation.current) {
        setHistorical(null);
        setError(errorMessage(failure, "Unable to load booked payments."));
      }
    } finally {
      if (request === generation.current) setIsWorking(false);
    }
  }

  async function changeHistoricalPayment(
    action: "confirm" | "unlink",
    value: MortgageHistoricalPaymentCandidate | string
  ): Promise<void> {
    const request = ++generation.current;
    setIsWorking(true);
    setError(null);
    setStatus(null);
    let saved = false;
    try {
      if (action === "confirm" && typeof value !== "string") {
        await window.budgetApi.mortgageImport.confirmHistoricalPayment({
          loanId, accountId, yearMonth: historicalMonth, page: historicalPage, candidate: value,
        });
      } else if (action === "unlink" && typeof value === "string") {
        await window.budgetApi.mortgageImport.unlinkHistoricalPayment({ loanId, decisionId: value });
      } else {
        throw new Error("Invalid historical mortgage payment action.");
      }
      saved = true;
      onPaymentChanged();
      if (request !== generation.current) return;
      setPreview(null);
      setHistorical(null);
      setStatus(action === "confirm" ? "Historical loan link saved." : "Loan payment unlinked.");
      const result = await window.budgetApi.mortgageImport.previewHistoricalPayments({
        loanId, accountId, yearMonth: historicalMonth, page: historicalPage,
      });
      if (request === generation.current) setHistorical(result);
    } catch (failure: unknown) {
      if (request === generation.current) {
        setHistorical(null);
        setHistoricalPage(0);
        setError(errorMessage(failure, saved
          ? "The decision was saved, but booked payments could not be refreshed."
          : "Unable to save the loan payment decision."));
      }
    } finally {
      if (request === generation.current) setIsWorking(false);
    }
  }

  if (!isOpen) {
    return <button type="button" onClick={() => void openReview()}>Review mortgage payments</button>;
  }

  return (
    <section className="mortgage-payment-review" role="region" aria-label="Mortgage payment review" aria-busy={isWorking}>
      <h5 ref={reviewHeading} tabIndex={-1}>Mortgage payment review</h5>
      <p>Links do not prove payment or arrears. You can review or unlink them.</p>
      <label>
        Payment account
        <select
          value={accountId}
          disabled={isWorking}
          onChange={(event) => {
            setAccountId(event.target.value);
            setCashScope("unknown");
            setScopeNeedsReview(false);
            setCurrencyDrafts({});
            setShowConfirmedCurrencies(false);
            setShowRejected(false);
            setSearchWindowDays(3);
            setPreview(null);
            setHistorical(null);
            setError(null);
            setStatus(null);
          }}
        >
          <option value="">Choose an account</option>
          {accounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}
        </select>
      </label>
      <label>
        Does this account pay the whole scheduled amount?
        <select
          value={cashScope}
          disabled={isWorking || accountId === ""}
          onChange={(event) => {
            const value = event.target.value;
            if (value === "full" || value === "partial" || value === "unknown") setCashScope(value);
          }}
        >
          <option value="unknown">Not sure</option>
          <option value="full">Yes, the whole amount</option>
          <option value="partial">No, only part of it</option>
        </select>
      </label>
      <p>Cash payment scope is separate from your share of the debt. Save a new choice when the payment account changes.</p>
      {scopeNeedsReview && <p role="status">The account or loan identity changed. Please confirm the payment scope again.</p>}
      <div className="loan-mortgage-payment-actions">
        <button type="button" disabled={isWorking || accountId === ""} onClick={() => void savePaymentScope()}>
          Save payment account and cash scope
        </button>
        <button type="button" disabled={isWorking || accountId === ""} onClick={() => void findProposals(0, false)}>
          Find payment proposals
        </button>
      </div>
      {status !== null && <p role="status">{status}</p>}
      {error !== null && <p role="alert">{error}</p>}
      <section aria-label="Historical loan payments">
        <h6>Historical loan payments</h6>
        <p>Choose an existing booked debit to link to this loan without assigning a bank period or payment split.</p>
        <label>
          Historical payment month
          <input
            type="month"
            value={historicalMonth}
            disabled={isWorking}
            onChange={(event) => {
              setHistoricalMonth(event.target.value);
              setHistorical(null);
              setHistoricalPage(0);
            }}
          />
        </label>
        <button
          type="button"
          disabled={isWorking || accountId === "" || historicalMonth === ""}
          onClick={() => void findHistoricalPayments(0)}
        >
          Find booked payments
        </button>
        {historical !== null && (
          <>
            {historical.currencyUnknownCount > 0 && <p>Some debits have an unknown currency and cannot be linked.</p>}
            {historical.candidates.length === 0 && <p>No available booked payments were found for this month.</p>}
            {historical.candidates.length > 0 && (
              <ul>
                {historical.candidates.map((candidate) => (
                  <li key={candidate.transactionId}>
                    <p>
                      Booked {candidate.bookedDateIso}: {candidate.merchantRaw},{" "}
                      {formatAmount(candidate.amountMinor, candidate.currencyCode)}.
                    </p>
                    {candidate.referenceMatchesLinkedPayment && (
                      <p>Reference matches another linked payment; review before linking.</p>
                    )}
                    <button type="button" disabled={isWorking} onClick={() => void changeHistoricalPayment("confirm", candidate)}>
                      Link to loan
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {(historical.hasPrevious || historical.hasNext) && (
              <p>
                <button
                  type="button"
                  disabled={isWorking || !historical.hasPrevious}
                  onClick={() => void findHistoricalPayments(historicalPage - 1)}
                >
                  Previous booked payments
                </button>{" "}
                <button
                  type="button"
                  disabled={isWorking || !historical.hasNext}
                  onClick={() => void findHistoricalPayments(historicalPage + 1)}
                >
                  Next booked payments
                </button>
              </p>
            )}
            {historical.associations.length > 0 && (
              <ul>
                {historical.associations.map((association) => (
                  <li key={association.decisionId}>
                    <p>
                      Historical loan link{association.status === "needs-review" ? " — needs review" : ""}.{" "}
                      {association.bookedTransaction === null
                        ? "Booked transaction no longer available."
                        : `${association.bookedTransaction.bookedAtIso}, ${association.bookedTransaction.merchantRaw}, ${
                          association.bookedTransaction.currencyCode !== null &&
                          isCurrencyCode(association.bookedTransaction.currencyCode)
                            ? formatAmount(
                              association.bookedTransaction.amountMinor, association.bookedTransaction.currencyCode
                            ) : "currency unknown"
                        }.`}
                    </p>
                    <button
                      type="button"
                      disabled={isWorking}
                      onClick={() => void changeHistoricalPayment("unlink", association.decisionId)}
                    >
                      Unlink loan payment
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </section>
      {preview !== null && (
        <>
          {preview.currencyUnknownCandidates.length > 0 && (
            <section aria-label="Transactions with unknown currency">
              <h6>Currency needs confirmation</h6>
              <p>
                These debits may be unrelated to the mortgage. Check the statement before confirming a
                currency. Confirmation updates the transaction throughout the app, including reports and exports.
                Only two-decimal currencies are currently supported.
              </p>
              <ul>
                {preview.currencyUnknownCandidates.map((candidate) => (
                  <li key={candidate.transactionId}>
                    <p>
                      Currency unknown: {candidate.bookedDateIso}, {candidate.merchantRaw},{" "}
                      {minorUnitsToDecimal(candidate.amountMinor)}. Account: {candidate.accountName}{" "}
                      (account currency {candidate.accountCurrencyCode}).
                    </p>
                    <p>
                      Source: {candidate.sourceName ?? "Not recorded"}.
                      {candidate.statementReference !== null && ` Reference: ${candidate.statementReference}.`}
                    </p>
                    <label>
                      Currency code for {candidate.merchantRaw}
                      <input
                        value={currencyDrafts[candidate.transactionId] ?? ""}
                        disabled={isWorking}
                        maxLength={3}
                        onChange={(event) => setCurrencyDrafts((drafts) => ({
                          ...drafts, [candidate.transactionId]: event.target.value.toUpperCase(),
                        }))}
                      />
                    </label>{" "}
                    <button
                      type="button"
                      disabled={isWorking || (currencyDrafts[candidate.transactionId] ?? "") === ""}
                      onClick={() => void confirmCurrency(candidate)}
                    >
                      Confirm currency
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {preview.confirmedCurrencyCandidates.length > 0 && (
            <section aria-label="Confirmed transaction currencies">
              <button
                type="button"
                aria-expanded={showConfirmedCurrencies}
                onClick={() => setShowConfirmedCurrencies((shown) => !shown)}
              >
                {showConfirmedCurrencies ? "Hide confirmed currencies" : "Review confirmed currencies"}
              </button>
              {showConfirmedCurrencies && (
                <>
                  <p>Changes apply throughout the app. Previous confirmations remain in the local backup.</p>
                  <ul>
                    {preview.confirmedCurrencyCandidates.map((candidate) => (
                      <li key={candidate.transactionId}>
                        <p>
                          Confirmed currency {candidate.currencyCode}: {candidate.bookedDateIso},{" "}
                          {candidate.merchantRaw}, {minorUnitsToDecimal(candidate.amountMinor)}.
                        </p>
                        <label>
                          Change currency code for {candidate.merchantRaw}
                          <input
                            value={currencyDrafts[candidate.transactionId] ?? ""}
                            disabled={isWorking}
                            maxLength={3}
                            onChange={(event) => setCurrencyDrafts((drafts) => ({
                              ...drafts, [candidate.transactionId]: event.target.value.toUpperCase(),
                            }))}
                          />
                        </label>{" "}
                        <button
                          type="button"
                          disabled={isWorking || (currencyDrafts[candidate.transactionId] ?? "") === ""}
                          onClick={() => void confirmCurrency(candidate)}
                        >
                          Change currency
                        </button>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </section>
          )}
          {preview.cashEvents.length > 0 && (
            <section className="mortgage-cash-events" aria-label="Mortgage obligations review">
              <h6>Mortgage obligations</h6>
              <p className="field-help">
                Scheduled amounts are separate from recorded transactions. A missing link does not establish arrears.
              </p>
              <MortgageCashEventsList events={preview.cashEvents} showPeriod />
              {preview.cashEvents.some((event) => event.settlement.differenceMinor !== null &&
                event.settlement.differenceMinor !== 0) && (
                <p role="status">
                  A linked payment differs from the bank plan. The bank plan may be outdated; review a
                  newer bank download if the agreement has changed. A difference does not establish its cause.
                </p>
              )}
            </section>
          )}
          {preview.status === "incomplete" && (
            <>
              <p>Review is incomplete:</p>
              <ul>{preview.reasons.map((reason) => <li key={reason}>{incompleteMessages[reason]}</li>)}</ul>
            </>
          )}
          <button type="button" disabled={isWorking} onClick={() => void findProposals(0, !showRejected)}>
            {showRejected ? "Show possible payments" : "Show rejected payments"}
          </button>
          <button
            type="button"
            disabled={isWorking}
            onClick={() => void findProposals(0, showRejected, searchWindowDays === 3 ? 14 : 3)}
          >
            {searchWindowDays === 3 ? "Search within 14 days" : "Search within 3 days"}
          </button>
          {searchWindowDays === 14 && (
            <p>Wider search includes possible payments up to 14 days away. They may be unrelated.</p>
          )}
          {showRejected && preview.manualCandidates.length === 0 && <p>No rejected payments are available.</p>}
          {!showRejected && preview.matches.length === 0 && preview.manualCandidates.length === 0 &&
            preview.groupReviews.length === 0 && <p>No payment proposals are available.</p>}
          {!showRejected && preview.groupReviews.length > 0 && (
            <section role="region" aria-label="Grouped mortgage payments">
              <h6>Grouped mortgage payments</h6>
              <p>
                These possible split or combined payments need review. Similar amounts do not prove a link.
                No payment allocation has been recorded.
              </p>
              <ul>
                {preview.groupReviews.map((group) => {
                  const groupPeriods = preview.cashEvents
                    .filter((event) => group.obligationIds.includes(event.obligationId))
                    .map((event) => event.periodStartIso);
                  return (
                    <li key={group.reviewId}>
                      <p>
                        {group.status === "split-review" ? "Potential split payment" : "Potential combined payment"}.
                        {groupPeriods.length > 0 ? ` Bank period${groupPeriods.length === 1 ? "" : "s"} starting ${
                          groupPeriods.join(", ")
                        }.` : ""}
                      </p>
                      <ul aria-label="Original mortgage obligations">
                        {group.obligations.map((obligation) => (
                          <li key={obligation.obligationId}>
                            {obligation.status === "unavailable" ? (
                              <p>
                                Original bank obligation evidence is unavailable for {obligation.loanId}
                                {" "}({obligation.obligationId}).
                              </p>
                            ) : (
                              <>
                                <p>
                                  {obligation.loanLabel} — Bank period {obligation.periodStartIso.slice(0, 7)}.
                                  {" "}Scheduled {formatAmount(obligation.amountMinor, obligation.currencyCode)}.
                                </p>
                                <p>
                                  {obligation.plannedComponents.principalMinor === null ? null :
                                    `Planned principal ${formatAmount(
                                      obligation.plannedComponents.principalMinor, obligation.currencyCode
                                    )}. `}
                                  {obligation.plannedComponents.interestMinor === null ? null :
                                    `Planned interest ${formatAmount(
                                      obligation.plannedComponents.interestMinor, obligation.currencyCode
                                    )}. `}
                                  {obligation.plannedComponents.feeMinor === null ? null :
                                    `Planned fee ${formatAmount(
                                      obligation.plannedComponents.feeMinor, obligation.currencyCode
                                    )}.`}
                                </p>
                              </>
                            )}
                          </li>
                        ))}
                      </ul>
                      {(group.obligations.some((obligation) => obligation.status === "unavailable") ||
                        group.transactions.some((transaction) => transaction.status === "unavailable")) && (
                        <p role="status">
                          {group.transactions.some((transaction) => transaction.status === "unavailable")
                            ? "Original transaction evidence is unavailable. " : ""}
                          {group.obligations.some((obligation) => obligation.status === "unavailable")
                            ? "Original bank obligation evidence is unavailable. " : ""}
                          This case remains unresolved; no payment allocation has been recorded.
                        </p>
                      )}
                      <ul>
                        {group.transactions.map((transaction) => (
                          <li key={transaction.transactionId}>
                            {transaction.status === "unavailable" ? (
                              <p>
                                Transaction {transaction.transactionId}: original transaction evidence is unavailable.
                              </p>
                            ) : (
                              <p>
                                Booked {transaction.bookedAtIso}: {transaction.merchantRaw} from Account{" "}
                                {transaction.accountName},{" "}
                                {transaction.currencyCode !== null && isCurrencyCode(transaction.currencyCode)
                                  ? formatAmount(transaction.amountMinor, transaction.currencyCode)
                                  : "currency unknown"}.
                              </p>
                            )}
                          </li>
                        ))}
                      </ul>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
          {!showRejected && preview.matches.length > 0 && (
            <ul>
              {preview.matches.map((proposal) => (
                <li key={`${proposal.obligationId}:${proposal.transactionId}`}>
                  <p>
                    Bank due {proposal.dueDateIso}: {formatAmount(proposal.scheduledAmountMinor, proposal.currencyCode)}.
                    {" "}Booked {proposal.bookedDateIso}: {proposal.merchantRaw},{" "}
                    {formatAmount(proposal.bookedAmountMinor, proposal.currencyCode)}.
                  </p>
                  <button type="button" disabled={isWorking} onClick={() => void changeLink("confirm", proposal)}>
                    Confirm payment link
                  </button>
                  <button type="button" disabled={isWorking} onClick={() => void changeLink("reject", proposal)}>
                    Reject payment proposal
                  </button>
                </li>
              ))}
            </ul>
          )}
          {preview.manualCandidates.length > 0 && (
            <>
              <h6>{showRejected ? "Previously rejected payments" : "Possible payments requiring your review"}</h6>
              <p>These are not automatic matches. Payments shown may be unrelated; check each one before linking.</p>
              <ul>
                {preview.manualCandidates.map((candidate) => (
                  <li key={`${candidate.obligationId}:${candidate.transactionId}`}>
                    <p>
                      Bank period starting {candidate.periodStartIso}
                      {candidate.dueDateIso === null ? ", due date unknown" : `, due ${candidate.dueDateIso}`}:{" "}
                      {formatAmount(candidate.scheduledAmountMinor, candidate.currencyCode)}.
                      {" "}Booked {candidate.bookedDateIso}: {candidate.merchantRaw},{" "}
                      {formatAmount(candidate.bookedAmountMinor, candidate.currencyCode)}.
                    </p>
                    {-candidate.bookedAmountMinor !== candidate.scheduledAmountMinor && (
                      <p>
                        Difference {formatAmount(
                          -candidate.bookedAmountMinor - candidate.scheduledAmountMinor, candidate.currencyCode
                        )}. Check whether this is the mortgage payment; the bank plan may be outdated.
                      </p>
                    )}
                    {candidate.statementReference !== null && (
                      <p>
                        Statement reference: {candidate.statementReference}.{" "}
                        {candidate.referenceComparison === "different"
                          ? "This differs from the bank plan's loan reference; a KID may be a different identifier."
                          : candidate.referenceComparison === "same"
                            ? "This matches the bank plan's loan reference."
                            : "The bank plan reference cannot be compared."}
                      </p>
                    )}
                    {candidate.previouslyRejected && (
                      <p>You previously rejected or unlinked this payment.{!showRejected && " Its evidence has changed."}</p>
                    )}
                    <button type="button" disabled={isWorking} onClick={() => void changeLink("manual", candidate)}>
                      {candidate.previouslyRejected ? "Relink this payment" : "Link this payment"}
                    </button>
                    {!candidate.previouslyRejected && (
                      <button type="button" disabled={isWorking} onClick={() => void changeLink("manual-reject", candidate)}>
                        Not this payment
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
          {(preview.manualCandidateHasPrevious || preview.manualCandidateHasNext) && (
            <p>
              <button
                type="button"
                disabled={isWorking || !preview.manualCandidateHasPrevious}
                onClick={() => void findProposals(manualPage - 1)}
              >
                Previous possible payments
              </button>{" "}
              <button
                type="button"
                disabled={isWorking || !preview.manualCandidateHasNext}
                onClick={() => void findProposals(manualPage + 1)}
              >
                Next possible payments
              </button>
            </p>
          )}
          {preview.associations.length > 0 && (
            <ul>
              {preview.associations.map((association) => (
                <li key={association.decisionId}>
                  <p>
                    Confirmed link for period starting {association.periodStartIso}
                    {association.status === "needs-review" ? " — needs review" : ""}.{" "}
                    {association.decisionOrigin === "automatic" && "Automatically linked. "}
                    {association.bookedTransaction === null
                      ? "Booked transaction no longer available."
                      : `${association.bookedTransaction.bookedAtIso}, ${association.bookedTransaction.merchantRaw}, ${
                        association.bookedTransaction.currencyCode !== null &&
                        isCurrencyCode(association.bookedTransaction.currencyCode)
                          ? formatAmount(
                            association.bookedTransaction.amountMinor, association.bookedTransaction.currencyCode
                          ) : "currency unknown"
                      }.`}
                  </p>
                  {association.reversal !== null && (
                    <p>
                      Explicit reversal linked: {association.reversal.bookedTransaction === null
                        ? "the booked credit is no longer available."
                        : `Booked ${association.reversal.bookedTransaction.bookedAtIso}: ${
                          association.reversal.bookedTransaction.merchantRaw
                        }, ${association.reversal.bookedTransaction.currencyCode !== null &&
                          isCurrencyCode(association.reversal.bookedTransaction.currencyCode)
                          ? formatAmount(
                            association.reversal.bookedTransaction.amountMinor,
                            association.reversal.bookedTransaction.currencyCode
                          )
                          : "currency unknown"}.`}
                    </p>
                  )}
                  {association.reversalCandidates.length > 0 && (
                    <>
                      <p>
                        Possible equal-and-opposite credits are not automatically linked. Select only a credit
                        that the bank identifies as reversing this payment.
                      </p>
                      <ul>
                        {association.reversalCandidates.map((candidate) => (
                          <li key={candidate.transactionId}>
                            <p>
                              Booked {candidate.bookedAtIso}: {candidate.merchantRaw},{" "}
                              {formatAmount(candidate.amountMinor, candidate.currencyCode)}.
                            </p>
                            <button
                              type="button"
                              disabled={isWorking}
                              onClick={() => void changeLink("reverse", candidate, association.decisionId)}
                            >
                              Link this reversal
                            </button>
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                  {association.reviewProposal !== null && (
                    <>
                      <p>
                        Current bank due {association.reviewProposal.dueDateIso}:{" "}
                        {formatAmount(
                          association.reviewProposal.scheduledAmountMinor, association.reviewProposal.currencyCode
                        )}. Booked {association.reviewProposal.bookedDateIso}:{" "}
                        {association.reviewProposal.merchantRaw},{" "}
                        {formatAmount(
                          association.reviewProposal.bookedAmountMinor, association.reviewProposal.currencyCode
                        )}.
                      </p>
                      <button
                        type="button"
                        disabled={isWorking}
                        onClick={() => {
                          if (association.reviewProposal !== null) {
                            void changeLink("reconfirm", association.reviewProposal, association.decisionId);
                          }
                        }}
                      >
                        Confirm reviewed link
                      </button>
                    </>
                  )}
                  {association.manualReviewProposal !== null && (
                    <>
                      <p>
                        Current bank period starting {association.manualReviewProposal.periodStartIso}
                        {association.manualReviewProposal.dueDateIso === null
                          ? ", due date unknown" : `, due ${association.manualReviewProposal.dueDateIso}`}:{" "}
                        {formatAmount(
                          association.manualReviewProposal.scheduledAmountMinor,
                          association.manualReviewProposal.currencyCode
                        )}. Booked {association.manualReviewProposal.bookedDateIso}:{" "}
                        {association.manualReviewProposal.merchantRaw},{" "}
                        {formatAmount(
                          association.manualReviewProposal.bookedAmountMinor,
                          association.manualReviewProposal.currencyCode
                        )}.
                      </p>
                      <p>This is not an automatic match. A similar date and amount do not prove a link.</p>
                      <button
                        type="button"
                        disabled={isWorking}
                        onClick={() => {
                          if (association.manualReviewProposal !== null) {
                            void changeLink("manual-reconfirm", association.manualReviewProposal, association.decisionId);
                          }
                        }}
                      >
                        Confirm reviewed possible link
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    disabled={isWorking}
                    onClick={() => void changeLink("unlink", association.decisionId)}
                  >
                    Unlink payment
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
