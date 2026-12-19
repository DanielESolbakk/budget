import React from "react";
import type {
  MortgageEvidenceAcceptanceSummary,
  MortgageManualTermCorrectionInput,
  MortgageManualTermField,
  MortgageManualTerms,
} from "../../../shared/mortgageBankEvidence.js";
import { parseCurrencyAmountMinor } from "../parseCurrencyAmountMinor.js";
import { errorMessage } from "../registryErrorMessage.js";
import { amountFormatter, formatAmount, formatRecordedAt } from "./loanFormState.js";

const fields: readonly { field: MortgageManualTermField; label: string }[] = [
  { field: "originalPrincipalMinor", label: "Original principal" },
  { field: "nominalAnnualRateBasisPoints", label: "Nominal annual rate" },
  { field: "effectiveAnnualRateBasisPoints", label: "Effective annual rate" },
];

function displayValue(field: MortgageManualTermField, value: number | null, currency: string): string {
  if (value === null) return "Not recorded";
  return field === "originalPrincipalMinor"
    ? formatAmount(value, currency)
    : `${amountFormatter.format(value / 100)}%`;
}

interface LoanManualTermsProps {
  readonly loanId: string;
  readonly currencyCode: string;
  readonly isActive: boolean;
  readonly refreshKey: string;
  readonly evidence: readonly MortgageEvidenceAcceptanceSummary[];
  readonly onSaved: () => void;
}

export function LoanManualTerms({
  loanId, currencyCode, isActive, refreshKey, evidence, onSaved,
}: LoanManualTermsProps): React.JSX.Element {
  const [terms, setTerms] = React.useState<MortgageManualTerms | null>(null);
  const [editing, setEditing] = React.useState<MortgageManualTermField | null>(null);
  const [editingRevision, setEditingRevision] = React.useState("");
  const [draft, setDraft] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [status, setStatus] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState(false);
  const [reloadCount, setReloadCount] = React.useState(0);
  const inputRef = React.useRef<HTMLInputElement | null>(null);
  const editRefs = React.useRef<Partial<Record<MortgageManualTermField, HTMLButtonElement | null>>>({});
  const returnFocus = React.useRef<MortgageManualTermField | null>(null);
  const activeRef = React.useRef(isActive);
  activeRef.current = isActive;

  React.useEffect(() => {
    let active = true;
    window.budgetApi.mortgageImport.getManualTerms(loanId)
      .then((result) => {
        if (active) {
          setTerms(result);
          setError(null);
        }
      })
      .catch((failure: unknown) => {
        if (active) setError(errorMessage(failure, "Unable to load manual mortgage terms."));
      });
    return () => { active = false; };
  }, [loanId, refreshKey, reloadCount]);

  React.useEffect(() => {
    if (editing !== null && activeRef.current) inputRef.current?.focus();
  }, [editing]);

  React.useEffect(() => {
    if (!saving && editing === null && returnFocus.current !== null) {
      if (activeRef.current) {
        editRefs.current[returnFocus.current]?.focus();
      }
      returnFocus.current = null;
    }
  }, [editing, saving, terms]);

  function startEditing(field: MortgageManualTermField): void {
    if (terms === null) return;
    const value = terms.fields[field].manualValue;
    setDraft(value === null ? "" : String(value / 100));
    setEditingRevision(terms.revision);
    setError(null);
    setStatus(null);
    setEditing(field);
  }

  async function save(input: MortgageManualTermCorrectionInput): Promise<void> {
    setSaving(true);
    setError(null);
    setStatus(null);
    try {
      const updated = await window.budgetApi.mortgageImport.saveManualTermCorrection(input);
      setTerms(updated);
      returnFocus.current = input.field;
      setEditing(null);
      setStatus("Manual mortgage terms saved.");
      onSaved();
    } catch (failure: unknown) {
      setError(errorMessage(failure, "Unable to save the correction. Review the current terms and try again."));
    } finally {
      setSaving(false);
    }
  }

  function submit(event: React.FormEvent, field: MortgageManualTermField): void {
    event.preventDefault();
    const value = parseCurrencyAmountMinor(draft);
    if (value === null || (field === "originalPrincipalMinor" ? value <= 0 : value > 10_000)) {
      setError(field === "originalPrincipalMinor"
        ? "Enter a positive amount with up to two decimal places."
        : "Enter a rate from 0 to 100 percent, with up to two decimal places.");
      inputRef.current?.focus();
      return;
    }
    void save({ loanId, field, decision: "manual", value, expectedRevision: editingRevision });
  }

  return (
    <section className="loan-manual-terms" aria-label="Manual mortgage terms" id={`manual-terms-${loanId}`} tabIndex={-1}>
      <h5>Manual mortgage terms</h5>
      <p>Correct an entered value here. Record actual balances and real-world changes separately below.</p>
      {error !== null && (
        <div>
          <p className="property-registry-message" role="alert">{error}</p>
          {terms !== null && <button className="action-secondary" type="button" onClick={() => {
            setReloadCount((count) => count + 1);
            setStatus(null);
          }}>Reload terms</button>}
        </div>
      )}
      {status !== null && <p className="property-registry-message" role="status">{status}</p>}
      {terms === null ? error === null ? <p>Loading manual terms...</p> : (
        <button type="button" onClick={() => setReloadCount((count) => count + 1)}>Retry loading terms</button>
      ) : (
        <>
          <dl className="loan-terms">
            {fields.map(({ field, label }) => {
              const entry = terms.fields[field];
              const sourceVersionId = entry.sourceVersionId;
              const version = evidence.find((item) => item.id === entry.sourceVersionId);
              return (
                <div key={field}>
                  <dt>{label}</dt>
                  <dd>
                    <span>{displayValue(field, entry.manualValue, currencyCode)}</span>{" "}
                    {editing === field ? (
                      <form onSubmit={(event) => submit(event, field)}>
                        <label htmlFor={`manual-term-${loanId}-${field}`}>{label}</label>
                        <input
                          id={`manual-term-${loanId}-${field}`}
                          ref={inputRef}
                          inputMode="decimal"
                          value={draft}
                          onChange={(event) => setDraft(event.currentTarget.value)}
                          disabled={saving}
                        />
                        <button type="submit" disabled={saving}>Save {label.toLowerCase()}</button>{" "}
                        <button className="action-secondary" type="button" disabled={saving} onClick={() => {
                          returnFocus.current = field;
                          setEditing(null);
                          setError(null);
                        }}>Cancel</button>
                      </form>
                    ) : (
                      <button
                        type="button"
                        className="action-secondary"
                        ref={(element) => { editRefs.current[field] = element; }}
                        disabled={saving || editing !== null}
                        onClick={() => startEditing(field)}
                      >Edit {label.toLowerCase()}</button>
                    )}
                    {entry.sourceValue !== null && (
                      <p>
                        Bank evidence{version === undefined ? "" : ` version ${version.versionNumber}`}:{" "}
                        {displayValue(field, entry.sourceValue, currencyCode)}
                        {version === undefined ? "" : ` (imported ${formatRecordedAt(version.importedAtIso)})`}.
                      </p>
                    )}
                    {entry.conflict && sourceVersionId !== null && (
                      <div>
                        <p>These values differ. Choose which manual value to keep; bank evidence stays unchanged.</p>
                        <button className="action-secondary" type="button" disabled={saving || editing !== null} onClick={() => void save({
                          loanId, field, expectedRevision: terms.revision,
                          decision: "keep-manual", sourceVersionId,
                        })}>Keep manual {label.toLowerCase()}</button>{" "}
                        <button className="action-secondary" type="button" disabled={saving || editing !== null} onClick={() => void save({
                          loanId, field, expectedRevision: terms.revision,
                          decision: "use-bank", sourceVersionId,
                        })}>Use bank {label.toLowerCase()}</button>
                      </div>
                    )}
                    {entry.manualValue === null && entry.sourceValue !== null && sourceVersionId !== null && (
                      <button className="action-secondary" type="button" disabled={saving || editing !== null}
                        onClick={() => void save({
                          loanId, field, expectedRevision: terms.revision, decision: "use-bank", sourceVersionId,
                        })}>Use bank {label.toLowerCase()}</button>
                    )}
                  </dd>
                </div>
              );
            })}
          </dl>
          {terms.history.length > 0 && (
            <details>
              <summary>Manual correction history</summary>
              <ul>
                {terms.history.map((item) => {
                  const source = evidence.find((version) => version.id === item.sourceVersionId);
                  return (
                    <li key={item.id}>
                      {fields.find(({ field }) => field === item.field)?.label}:{" "}
                      {displayValue(item.field, item.value, currencyCode)} ·{" "}
                      {item.decision === "manual" ? "manually corrected" :
                        item.decision === "keep-manual" ? "kept manual value" : "used bank value"}
                      {source === undefined ? "" : ` from bank evidence version ${source.versionNumber}`} ·{" "}
                      {formatRecordedAt(item.recordedAtIso)}
                    </li>
                  );
                })}
              </ul>
            </details>
          )}
        </>
      )}
    </section>
  );
}
