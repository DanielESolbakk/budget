import React from "react";
import {
  getEffectiveLoanChangeRecords,
} from "../../../domain/loanChangeEvents.js";
import type {
  LoanChangeCorrectionInput,
  LoanChangeDetails,
  LoanChangeHistoryEntry,
  LoanChangeRecord,
} from "../../../domain/types.js";
import { errorMessage } from "../registryErrorMessage.js";
import { parseCurrencyAmountMinor } from "../parseCurrencyAmountMinor.js";
import { formatAmount, formatRecordedAt } from "./loanFormState.js";

type LoanChangeKind = LoanChangeDetails["kind"];
type CorrectionAction = "supersede" | "void";

interface LoanChangeHistoryPanelProps {
  readonly loanId: string;
  readonly loanLabel: string;
  readonly currencyCode: string;
  readonly relatedLoans: readonly { readonly id: string; readonly label: string }[];
  readonly onChangeSaved: () => Promise<void>;
}

function parseRateBasisPoints(value: string): number | null {
  const normalized = value.trim().replace(",", ".");
  if (!/^\d+(?:\.\d{1,2})?$/.test(normalized)) return null;
  const percentage = Number(normalized);
  return percentage <= 100 ? Math.round(percentage * 100) : null;
}

function parseOptionalAmount(value: string): number | null {
  if (value.trim() === "") return null;
  const amountMinor = parseCurrencyAmountMinor(value);
  if (amountMinor === null) {
    throw new Error("Enter an amount with up to two decimal places.");
  }
  return amountMinor;
}

function changeDescription(
  event: LoanChangeHistoryEntry,
  currencyCode: string
): React.ReactNode {
  if (!("change" in event)) return "Reversal recorded.";
  const effectiveDate = <time dateTime={event.effectiveDateIso}>{event.effectiveDateIso}</time>;
  switch (event.change.kind) {
    case "rate-change":
      return <>Rate change {event.change.annualInterestRateBasisPoints / 100}% effective {effectiveDate}</>;
    case "extra-repayment":
      return <>Extra repayment {formatAmount(event.change.amountMinor, currencyCode)} effective {effectiveDate}</>;
    case "refinancing":
      return <>Refinancing effective {effectiveDate}; settlement {
        event.change.settlementAmountMinor === null
          ? "unknown"
          : formatAmount(event.change.settlementAmountMinor, currencyCode)
      }</>;
    case "early-payoff":
      return <>Early payoff effective {effectiveDate}; amount {
        event.change.payoffAmountMinor === null
          ? "unknown"
          : formatAmount(event.change.payoffAmountMinor, currencyCode)
      }</>;
  }
}

function changeKindLabel(kind: LoanChangeKind): string {
  switch (kind) {
    case "rate-change":
      return "Rate change";
    case "extra-repayment":
      return "Extra repayment";
    case "refinancing":
      return "Refinancing";
    case "early-payoff":
      return "Early payoff";
  }
}

function parseLoanChangeKind(value: string): LoanChangeKind | null {
  switch (value) {
    case "rate-change":
    case "extra-repayment":
    case "refinancing":
    case "early-payoff":
      return value;
    default:
      return null;
  }
}

function parseCorrectionAction(value: string): CorrectionAction | null {
  return value === "supersede" || value === "void" ? value : null;
}

export async function saveAndRefreshLoanChange<T>(
  save: () => Promise<T>,
  refresh: () => Promise<void>
): Promise<
  | { saved: T; refreshFailed: false }
  | { saved: T; refreshFailed: true; refreshError: unknown }
> {
  const saved = await save();
  try {
    await refresh();
    return { saved, refreshFailed: false };
  } catch (refreshError: unknown) {
    return { saved, refreshFailed: true, refreshError };
  }
}

export function LoanChangeHistoryPanel({
  loanId,
  loanLabel,
  currencyCode,
  relatedLoans,
  onChangeSaved,
}: LoanChangeHistoryPanelProps): React.JSX.Element {
  const [history, setHistory] = React.useState<LoanChangeHistoryEntry[]>([]);
  const [isLoading, setIsLoading] = React.useState(true);
  const [isSaving, setIsSaving] = React.useState(false);
  const [isNewFormOpen, setIsNewFormOpen] = React.useState(false);
  const [correctionTarget, setCorrectionTarget] = React.useState<LoanChangeRecord | null>(null);
  const [changeKind, setChangeKind] = React.useState<LoanChangeKind>("rate-change");
  const [effectiveDateIso, setEffectiveDateIso] = React.useState("");
  const [ratePercent, setRatePercent] = React.useState("");
  const [amount, setAmount] = React.useState("");
  const [replacementLoanId, setReplacementLoanId] = React.useState("");
  const [settlementAmount, setSettlementAmount] = React.useState("");
  const [payoffAmount, setPayoffAmount] = React.useState("");
  const [correctionAction, setCorrectionAction] = React.useState<CorrectionAction>("supersede");
  const [error, setError] = React.useState<string | null>(null);
  const [status, setStatus] = React.useState<string | null>(null);

  React.useEffect(() => {
    let active = true;
    setIsLoading(true);
    setError(null);
    window.budgetApi.loanRegistry.listChanges(loanId)
      .then((loadedHistory) => {
        if (active) setHistory(loadedHistory);
      })
      .catch((failure: unknown) => {
        if (active) setError(errorMessage(failure, "Unable to load real-world loan changes."));
      })
      .finally(() => {
        if (active) setIsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [loanId]);

  function resetDraft(): void {
    setChangeKind("rate-change");
    setEffectiveDateIso("");
    setRatePercent("");
    setAmount("");
    setReplacementLoanId("");
    setSettlementAmount("");
    setPayoffAmount("");
  }

  function buildChangeDetails(): LoanChangeDetails {
    switch (changeKind) {
      case "rate-change": {
        const annualInterestRateBasisPoints = parseRateBasisPoints(ratePercent);
        if (annualInterestRateBasisPoints === null) {
          throw new Error("Enter an annual rate from 0 to 100 percent, with up to two decimals.");
        }
        return { kind: "rate-change", annualInterestRateBasisPoints };
      }
      case "extra-repayment": {
        const amountMinor = parseOptionalAmount(amount);
        if (amountMinor === null || amountMinor <= 0) {
          throw new Error("Enter a positive extra repayment amount.");
        }
        return { kind: "extra-repayment", amountMinor };
      }
      case "refinancing":
        return {
          kind: "refinancing",
          replacementLoanId: replacementLoanId || null,
          settlementAmountMinor: parseOptionalAmount(settlementAmount),
        };
      case "early-payoff":
        return {
          kind: "early-payoff",
          payoffAmountMinor: parseOptionalAmount(payoffAmount),
        };
    }
  }

  async function reloadHistory(): Promise<void> {
    setHistory(await window.budgetApi.loanRegistry.listChanges(loanId));
  }

  async function refreshEvidenceValidity(): Promise<string | null> {
    try {
      await onChangeSaved();
      return null;
    } catch (failure: unknown) {
      return `The loan change was saved, but mortgage evidence review status could not be refreshed. ${
        errorMessage(failure, "Try reopening the loan.")
      }`;
    }
  }

  async function saveNewChange(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setIsSaving(true);
    setError(null);
    setStatus(null);
    try {
      const change = buildChangeDetails();
      const result = await saveAndRefreshLoanChange(
        () => window.budgetApi.loanRegistry.recordChange({ loanId, effectiveDateIso, change }),
        reloadHistory
      );
      if (result.refreshFailed) setHistory((current) => [...current, result.saved]);
      setIsNewFormOpen(false);
      resetDraft();
      setStatus("Real-world loan change recorded. The original terms and balance history remain unchanged.");
      const evidenceError = await refreshEvidenceValidity();
      const errors = [
        result.refreshFailed
          ? `The loan change was saved, but its history could not be refreshed. ${errorMessage(result.refreshError, "Try reopening the loan.")}`
          : null,
        evidenceError,
      ].filter((message): message is string => message !== null);
      if (errors.length > 0) setError(errors.join(" "));
    } catch (failure: unknown) {
      setError(errorMessage(failure, "Unable to record the real-world loan change."));
    } finally {
      setIsSaving(false);
    }
  }

  async function saveCorrection(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (correctionTarget === null) return;
    setIsSaving(true);
    setError(null);
    setStatus(null);
    try {
      const input: LoanChangeCorrectionInput = correctionAction === "void"
        ? {
            action: "void",
            loanId,
            targetEventId: correctionTarget.id,
          }
        : {
            action: "supersede",
            loanId,
            targetEventId: correctionTarget.id,
            effectiveDateIso,
            change: buildChangeDetails(),
          };
      const result = await saveAndRefreshLoanChange(
        () => window.budgetApi.loanRegistry.correctChange(input),
        reloadHistory
      );
      if (result.refreshFailed) setHistory((current) => [...current, result.saved]);
      setCorrectionTarget(null);
      resetDraft();
      setStatus("Correction appended. Earlier loan-change records remain in history.");
      const evidenceError = await refreshEvidenceValidity();
      const errors = [
        result.refreshFailed
          ? `The correction was saved, but its history could not be refreshed. ${errorMessage(result.refreshError, "Try reopening the loan.")}`
          : null,
        evidenceError,
      ].filter((message): message is string => message !== null);
      if (errors.length > 0) setError(errors.join(" "));
    } catch (failure: unknown) {
      setError(errorMessage(failure, "Unable to append the loan-change correction."));
    } finally {
      setIsSaving(false);
    }
  }

  function beginCorrection(record: LoanChangeRecord): void {
    setCorrectionTarget(record);
    setCorrectionAction("supersede");
    setChangeKind(record.change.kind);
    setEffectiveDateIso(record.effectiveDateIso);
    setRatePercent(record.change.kind === "rate-change"
      ? String(record.change.annualInterestRateBasisPoints / 100)
      : "");
    setAmount(record.change.kind === "extra-repayment"
      ? String(record.change.amountMinor / 100)
      : "");
    setReplacementLoanId(record.change.kind === "refinancing"
      ? record.change.replacementLoanId ?? ""
      : "");
    setSettlementAmount(
      record.change.kind === "refinancing" && record.change.settlementAmountMinor !== null
        ? String(record.change.settlementAmountMinor / 100)
        : ""
    );
    setPayoffAmount(
      record.change.kind === "early-payoff" && record.change.payoffAmountMinor !== null
        ? String(record.change.payoffAmountMinor / 100)
        : ""
    );
    setError(null);
    setStatus(null);
  }

  function renderChangeFields(prefix: string): React.JSX.Element {
    return (
      <>
        <div className="loan-field">
          <label htmlFor={`${prefix}-effective-date`}>Effective date</label>
          <input
            id={`${prefix}-effective-date`}
            onChange={(event) => setEffectiveDateIso(event.currentTarget.value)}
            required
            type="date"
            value={effectiveDateIso}
          />
        </div>
        <div className="loan-field">
          <label htmlFor={`${prefix}-kind`}>Change type</label>
          <select
            id={`${prefix}-kind`}
            onChange={(event) => {
              const nextKind = parseLoanChangeKind(event.currentTarget.value);
              if (nextKind === null) {
                setError("Choose a supported real-world loan change.");
                return;
              }
              setChangeKind(nextKind);
            }}
            value={changeKind}
          >
            <option value="rate-change">Rate change</option>
            <option value="extra-repayment">Extra repayment</option>
            <option value="refinancing">Refinancing</option>
            <option value="early-payoff">Early payoff</option>
          </select>
        </div>
        {changeKind === "rate-change" && (
          <div className="loan-field">
            <label htmlFor={`${prefix}-rate`}>Nominal annual rate (%)</label>
            <input
              id={`${prefix}-rate`}
              aria-describedby={`${prefix}-rate-help`}
              inputMode="decimal"
              onChange={(event) => setRatePercent(event.currentTarget.value)}
              required
              value={ratePercent}
            />
            <p className="loan-required-note" id={`${prefix}-rate-help`}>
              Enter the nominal rate from your loan terms. The effective rate is recorded separately.
            </p>
          </div>
        )}
        {changeKind === "extra-repayment" && (
          <div className="loan-field">
            <label htmlFor={`${prefix}-amount`}>Extra repayment amount ({currencyCode})</label>
            <input
              id={`${prefix}-amount`}
              inputMode="decimal"
              onChange={(event) => setAmount(event.currentTarget.value)}
              required
              value={amount}
            />
          </div>
        )}
        {changeKind === "refinancing" && (
          <>
            <div className="loan-field">
              <label htmlFor={`${prefix}-replacement-loan`}>Replacement loan (optional)</label>
              <select
                id={`${prefix}-replacement-loan`}
                onChange={(event) => setReplacementLoanId(event.currentTarget.value)}
                value={replacementLoanId}
              >
                <option value="">Not recorded</option>
                {relatedLoans.filter((loan) => loan.id !== loanId).map((loan) => (
                  <option key={loan.id} value={loan.id}>{loan.label}</option>
                ))}
              </select>
            </div>
            <div className="loan-field">
              <label htmlFor={`${prefix}-settlement`}>Settlement amount ({currencyCode}, optional)</label>
              <input
                id={`${prefix}-settlement`}
                inputMode="decimal"
                onChange={(event) => setSettlementAmount(event.currentTarget.value)}
                value={settlementAmount}
              />
            </div>
          </>
        )}
        {changeKind === "early-payoff" && (
          <div className="loan-field">
            <label htmlFor={`${prefix}-payoff`}>Payoff amount ({currencyCode}, optional)</label>
            <input
              id={`${prefix}-payoff`}
              inputMode="decimal"
              onChange={(event) => setPayoffAmount(event.currentTarget.value)}
              value={payoffAmount}
            />
          </div>
        )}
      </>
    );
  }

  const activeChangeIds = new Set(
    getEffectiveLoanChangeRecords(history).map((record) => record.id)
  );
  const formPrefix = `loan-change-${loanId}`;

  return (
    <section
      className="loan-change-history-panel"
      id={`loan-changes-${loanId}`}
      role="region"
      aria-label={`Real-world loan changes for ${loanLabel}`}
      tabIndex={-1}
    >
      <h5>Real-world loan changes</h5>
      {isLoading ? (
        <p role="status">Loading real-world loan changes...</p>
      ) : history.length === 0 ? (
        <p>No real-world loan changes recorded.</p>
      ) : (
        <ol className="loan-change-history">
          {history.map((event) => {
            const description = changeDescription(event, currencyCode);
            const isActive = activeChangeIds.has(event.id);
            const isCorrectable = isActive && "change" in event;
            return (
              <li key={event.id}>
                <p>{description}</p>
                <p>Recorded at <time dateTime={event.recordedAtIso}>{formatRecordedAt(event.recordedAtIso)}</time>.</p>
                {!isActive && "change" in event && (
                  <p>This record was corrected or reversed; it remains in history.</p>
                )}
                {isCorrectable && (
                  <button
                    className="action-secondary"
                    disabled={isSaving}
                    onClick={() => beginCorrection(event)}
                    type="button"
                    aria-label={`Correct ${changeKindLabel(event.change.kind).toLowerCase()} effective ${event.effectiveDateIso}`}
                  >
                    Correct or reverse
                  </button>
                )}
              </li>
            );
          })}
        </ol>
      )}
      {!isNewFormOpen && correctionTarget === null && (
        <button
          disabled={isLoading || isSaving}
          onClick={() => {
            setIsNewFormOpen(true);
            setError(null);
            setStatus(null);
          }}
          type="button"
        >
          Record real-world loan change
        </button>
      )}
      {isNewFormOpen && (
        <form
          className="loan-change-form"
          aria-label="Add real-world loan change"
          onSubmit={(event) => void saveNewChange(event)}
        >
          {renderChangeFields(`${formPrefix}-new`)}
          <button disabled={isSaving} type="submit">
            {isSaving ? "Saving loan change..." : "Save loan change"}
          </button>
          <button
            className="action-secondary"
            disabled={isSaving}
            onClick={() => {
              setIsNewFormOpen(false);
              resetDraft();
            }}
            type="button"
          >
            Cancel
          </button>
        </form>
      )}
      {correctionTarget !== null && (
        <form
          className="loan-change-form"
          aria-label="Correct real-world loan change"
          onSubmit={(event) => void saveCorrection(event)}
        >
          <div className="loan-field">
            <label htmlFor={`${formPrefix}-correction-action`}>Correction action</label>
            <select
              id={`${formPrefix}-correction-action`}
              onChange={(event) => {
                const nextAction = parseCorrectionAction(event.currentTarget.value);
                if (nextAction === null) {
                  setError("Choose a correction or reversal action.");
                  return;
                }
                setCorrectionAction(nextAction);
              }}
              value={correctionAction}
            >
              <option value="supersede">Replace with a corrected change</option>
              <option value="void">Reverse this change</option>
            </select>
          </div>
          {correctionAction === "supersede" &&
            renderChangeFields(`${formPrefix}-correction`)}
          <p>Earlier records are retained; this action appends a linked correction.</p>
          <button disabled={isSaving} type="submit">
            {isSaving ? "Appending correction..." : "Append correction"}
          </button>
          <button
            className="action-secondary"
            disabled={isSaving}
            onClick={() => {
              setCorrectionTarget(null);
              resetDraft();
            }}
            type="button"
          >
            Cancel correction
          </button>
        </form>
      )}
      {error !== null && <p className="loan-form-errors" role="alert">{error}</p>}
      {status !== null && <p className="property-registry-message" role="status">{status}</p>}
    </section>
  );
}
