import React from "react";
import type { PropertyRecord } from "../../../domain/types.js";
import { isCurrencyCode } from "../../../domain/types.js";
import type {
  MortgageBankImportPreview,
  MortgageEvidenceAcceptanceSummary,
  MortgageDocumentPairingResult,
  MortgageDetailFieldEvidence,
  MortgageImportTarget,
  MortgageSchedulePreviewDocument,
  MortgageTermComparison,
} from "../../../shared/mortgageBankEvidence.js";
import {
  summarizeFirstCoveredMortgageScheduleYear,
  type MortgageScheduleYearSummary,
} from "../../../domain/import/mortgageScheduleCoverage.js";
import { useImportPreflight } from "../../import/useImportPreflight.js";
import { errorMessage } from "../registryErrorMessage.js";
import { formatAmount } from "./loanFormState.js";

interface LoanMortgageImportPanelProps {
  readonly loanId?: string;
  readonly loanLabel?: string;
  readonly loanCurrencyCode?: string;
  readonly properties: readonly PropertyRecord[];
  readonly onAccepted: (
    summary: MortgageEvidenceAcceptanceSummary,
    createdSourceOnly: boolean
  ) => void;
}

function reviewStateMessage(reviewState: MortgageBankImportPreview["reviewState"]): string {
  switch (reviewState) {
    case "schedule-checks-passed":
      return "Schedule checks passed.";
    case "details-checks-passed":
      return "Loan details were parsed.";
    case "paired-schedule-checks-passed":
      return "Paired evidence checks passed.";
    case "review-required":
      return "Some evidence is partial. Review the available source details before accepting.";
    case "source-date-conflict":
      return "Source dates conflict. Review the conflicting dates before accepting evidence.";
    case "attachment-confirmation-required":
      return "Attachment confirmation required.";
    case "identity-check-unavailable":
      return "The saved loan identity could not be checked automatically.";
    case "identity-conflict":
      return "The document identity or currency conflicts with the selected loan.";
    case "invalid":
      return "The repayment schedule failed consistency checks and cannot be accepted.";
    case "unsupported":
      return "The selected HTML does not contain a supported mortgage document.";
  }
}

function sourceDateMessage(preview: MortgageBankImportPreview): string {
  if (preview.reviewState === "source-date-conflict") {
    const sourceValues = [...new Set(preview.documents.flatMap((document) =>
      document.parsedDocument.sourceDateEvidence.sourceValues
    ))];
    return sourceValues.length === 0
      ? "Source dates conflict; no single source date was accepted."
      : `Source dates conflict (${sourceValues.join(", ")}); no single source date was accepted.`;
  }
  return preview.sourceAsOfDateIso === null
    ? "Source date not identified."
    : `Source date: ${preview.sourceAsOfDateIso}.`;
}

function attachmentMessage(
  attachment: MortgageDocumentPairingResult | null,
  target: MortgageImportTarget
): string | null {
  if (attachment === null) return null;
  if (attachment.status === "verified") {
    return "Loan attachment verified using matching identifiers.";
  }
  if (attachment.status === "confirmed") {
    if (attachment.identityCheck === "unavailable") {
      return "You confirmed this evidence belongs to the selected loan; its saved identity could not be checked.";
    }
    return target.kind === "new-source-only"
      ? "You confirmed these documents belong to one new incomplete loan."
      : "You confirmed this evidence belongs to the selected loan.";
  }
  if (attachment.status === "confirmation-required") {
    return "Loan attachment has not been confirmed.";
  }
  if (attachment.status === "identity-check-unavailable") return null;
  return "Loan attachment cannot be verified because the identifiers conflict.";
}

function sourcePageIdentityMessage(
  pairing: MortgageDocumentPairingResult | null
): string {
  if (pairing?.status === "verified") return "references and currency match.";
  if (pairing?.status === "conflict") return "references or currency conflict.";
  if (pairing?.status === "confirmed") {
    return "a manual attachment was used because source identifiers were incomplete.";
  }
  if (pairing?.status === "identity-check-unavailable") {
    return "the source pages could not be compared.";
  }
  return "there was not enough information to verify a match.";
}

function formatEvidenceAmount(amountMinor: number | null, currencyCode: string | null): string {
  if (amountMinor === null) return "Not supplied by the source";
  if (currencyCode === null || !isCurrencyCode(currencyCode)) {
    return "Currency not identified";
  }
  return formatAmount(amountMinor, currencyCode);
}

function currencyForDocumentPreview(
  document: MortgageSchedulePreviewDocument,
  target: MortgageImportTarget,
  attachment: MortgageDocumentPairingResult | null,
  savedLoanCurrencyCode: string | undefined
): { readonly currencyCode: string | null; readonly label: string } {
  const sourceCurrencyCode = document.identityDisplay.currencyCode;
  if (sourceCurrencyCode !== null) {
    return { currencyCode: sourceCurrencyCode, label: sourceCurrencyCode };
  }
  if (target.kind === "new-source-only") {
    return {
      currencyCode: target.currencyCode,
      label: `${target.currencyCode} (selected for this incomplete loan)`,
    };
  }
  if (attachment?.status === "confirmed" && savedLoanCurrencyCode !== undefined) {
    return {
      currencyCode: savedLoanCurrencyCode,
      label: `${savedLoanCurrencyCode} (saved loan currency)`,
    };
  }
  return { currencyCode: null, label: "Not identified" };
}

function formatTermComparison(comparison: MortgageTermComparison): string {
  if ("sourceValueMinor" in comparison) {
    const savedDate = "savedEffectiveDateIso" in comparison
      ? ` on ${comparison.savedEffectiveDateIso}`
      : "";
    return `${comparison.sourceLabel}: source ${
      formatEvidenceAmount(comparison.sourceValueMinor, comparison.currencyCode)
    }; saved ${
      formatEvidenceAmount(comparison.savedValueMinor, comparison.currencyCode)
    }${savedDate}. ${
      comparison.status === "differs" ? "Different from saved value." : "Matches saved value."
    }`;
  }
  const percent = new Intl.NumberFormat("nb-NO", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${comparison.sourceLabel}: source ${
    percent.format(comparison.sourceValueBasisPoints / 100)
 }%; saved ${
    percent.format(comparison.savedValueBasisPoints / 100)
 }%. ${
    comparison.status === "differs" ? "Different from saved value." : "Matches saved value."
  }`;
}

function displaySchedulePeriod(
  row: MortgageSchedulePreviewDocument["scheduleRows"][number] | undefined
): string {
  if (row === undefined) return "Not identified";
  if (row.period.granularity !== "monthly" || /\b\d{4}\b/.test(row.periodLabel)) {
    return row.periodLabel;
  }
  return `${row.periodLabel} ${row.period.year}`;
}

function checkpointForMonth(
  document: MortgageSchedulePreviewDocument,
  year: number,
  month: number
): MortgageSchedulePreviewDocument["scheduleRows"][number] | undefined {
  return document.scheduleRows.find((row) => (
    row.period.granularity === "monthly" &&
    row.period.year === year &&
    row.period.month === month
  ));
}

function firstYearMonthlyComparisonMessage(summary: MortgageScheduleYearSummary): string {
  if (summary.monthlyRowIndexes.length === 0) {
    return `No monthly detail is supplied for ${summary.year}; no monthly sum is available for comparison.`;
  }
  if (summary.hasDuplicateMonths) {
    return "Monthly detail contains repeated periods; no comparable full-year monthly sum is available.";
  }
  if (!summary.hasFullMonthlyCoverage) {
    return summary.annualSummaryRowIndex === null
      ? `Monthly detail covers ${summary.coveredMonths.length} of 12 months; no full-year monthly sum is available for comparison.`
      : `Monthly detail covers ${summary.coveredMonths.length} of 12 months; partial coverage is not comparable to the annual summary.`;
  }
  if (summary.monthlyTotals === null) {
    return "Monthly coverage spans all 12 months, but some values are missing or exceed safe calculation limits; no full-year monthly sum is available.";
  }
  return summary.annualSummaryRowIndex === null
    ? "Monthly detail covers all 12 months; full-year monthly sums are available, but this source has no annual summary for comparison."
    : "Monthly detail covers all 12 months; full-year monthly sums are available for comparison with the annual summary.";
}

function sourceRowsAroundCheckpoint(
  scheduleRows: MortgageSchedulePreviewDocument["scheduleRows"],
  checkpoint: MortgageSchedulePreviewDocument["scheduleRows"][number] | undefined
): MortgageSchedulePreviewDocument["scheduleRows"] {
  if (checkpoint === undefined) return [];
  const index = scheduleRows.indexOf(checkpoint);
  if (index < 0) return [];
  return scheduleRows
    .slice(Math.max(0, index - 1), index + 2)
    .filter((row) => row.period.granularity !== "unknown" && row.sourceExcerpt.cells.length > 0);
}

function MortgageScheduleCheckpoint({
  name,
  row,
  scheduleRows,
  currencyCode,
  missingMessage,
  firstYearSummary,
  payoffDates,
}: {
  readonly name: string;
  readonly row: MortgageSchedulePreviewDocument["scheduleRows"][number] | undefined;
  readonly scheduleRows: MortgageSchedulePreviewDocument["scheduleRows"];
  readonly currencyCode: string | null;
  readonly missingMessage: string;
  readonly firstYearSummary?: MortgageScheduleYearSummary | null;
  readonly payoffDates?: readonly Extract<MortgageDetailFieldEvidence, { readonly field: "payoffDate" }>[];
}): React.JSX.Element {
  const sourceRows = sourceRowsAroundCheckpoint(scheduleRows, row);
  return (
    <details
      className="loan-mortgage-checkpoint"
      aria-label={`${name} source checkpoint`}
    >
      <summary
        className="loan-mortgage-checkpoint-summary"
        role="button"
      >
        <span className="loan-mortgage-checkpoint-summary-grid">
          <strong>{name} source checkpoint</strong>
          {row === undefined ? (
            <span>{missingMessage}</span>
          ) : (
            <>
              <span>
                Source period: {displaySchedulePeriod(row)} · {
                  row.period.granularity === "annual"
                    ? "annual"
                    : row.period.granularity === "monthly"
                      ? "monthly"
                      : "period not identified"
                }
              </span>
              <span>Payment: {formatEvidenceAmount(row.paymentMinor, currencyCode)}</span>
              <span>
                Projected closing balance: {
                  formatEvidenceAmount(row.projectedClosingBalanceMinor, currencyCode)
                }
              </span>
            </>
          )}
          {firstYearSummary !== undefined && firstYearSummary !== null && (
            <span className="loan-mortgage-checkpoint-coverage">
              {firstYearMonthlyComparisonMessage(firstYearSummary)}
            </span>
          )}
          {payoffDates !== undefined && (
            payoffDates.length === 0 ? (
              <span>Loan-details payoff date: Not supplied.</span>
            ) : (
              <>
                {payoffDates.map((date, index) => (
                  <span key={`${date.sourceLabel}-${index}`}>
                    Loan-details source: {date.sourceLabel}: {date.sourceValue}
                    {date.dateIso === null ? " (unrecognized date)" : ""}
                  </span>
                ))}
                <span>Source dates do not confirm payment.</span>
              </>
            )
          )}
        </span>
      </summary>
      {(row !== undefined || (firstYearSummary !== undefined && firstYearSummary !== null)) && (
        <div className="loan-mortgage-checkpoint-details">
          {row !== undefined && (
            <>
              <dl className="loan-terms">
                <div>
                  <dt>Principal</dt>
                  <dd>{formatEvidenceAmount(row.principalMinor, currencyCode)}</dd>
                </div>
                <div>
                  <dt>Interest</dt>
                  <dd>{formatEvidenceAmount(row.interestMinor, currencyCode)}</dd>
                </div>
                <div>
                  <dt>Fee</dt>
                  <dd>{formatEvidenceAmount(row.feeMinor, currencyCode)}</dd>
                </div>
              </dl>
              {sourceRows.length > 0 && (
                <details className="loan-mortgage-source-excerpt">
                  <summary>Show in source</summary>
                  <div
                    role="group"
                    aria-label={`Original source excerpt around ${displaySchedulePeriod(row)}`}
                  >
                    {sourceRows.map((sourceRow, index) => (
                      <div key={`${sourceRow.periodLabel}-${index}`}>
                        <p><strong>Source row {index + 1}</strong></p>
                        {sourceRow.sourceExcerpt.yearGroupLabel !== null && (
                          <p>Source year grouping: {sourceRow.sourceExcerpt.yearGroupLabel}</p>
                        )}
                        <dl className="loan-terms">
                          {sourceRow.sourceExcerpt.cells.map((cell, cellIndex) => (
                            <div key={`${cell.sourceLabel}-${cellIndex}`}>
                              <dt>{cell.sourceLabel}</dt>
                              <dd>{cell.sourceValue}</dd>
                            </div>
                          ))}
                        </dl>
                      </div>
                    ))}
                  </div>
                </details>
              )}
            </>
          )}
          {firstYearSummary !== undefined &&
            firstYearSummary !== null &&
            firstYearSummary.monthlyTotals !== null && (
              <div role="group" aria-label="Full-year monthly sums">
                <h6>Full-year monthly sums</h6>
                <dl className="loan-terms">
                  <div>
                    <dt>Payment sum</dt>
                    <dd>{formatEvidenceAmount(
                      firstYearSummary.monthlyTotals.paymentMinor,
                      currencyCode
                    )}</dd>
                  </div>
                  <div>
                    <dt>Principal sum</dt>
                    <dd>{formatEvidenceAmount(
                      firstYearSummary.monthlyTotals.principalMinor,
                      currencyCode
                    )}</dd>
                  </div>
                  <div>
                    <dt>Interest sum</dt>
                    <dd>{formatEvidenceAmount(
                      firstYearSummary.monthlyTotals.interestMinor,
                      currencyCode
                    )}</dd>
                  </div>
                  <div>
                    <dt>Fee sum</dt>
                    <dd>{formatEvidenceAmount(
                      firstYearSummary.monthlyTotals.feeMinor,
                      currencyCode
                    )}</dd>
                  </div>
                  <div>
                    <dt>December projected closing balance</dt>
                    <dd>{formatEvidenceAmount(
                      firstYearSummary.monthlyTotals.yearEndBalanceMinor,
                      currencyCode
                    )}</dd>
                  </div>
                </dl>
              </div>
            )}
        </div>
      )}
    </details>
  );
}

function MortgageDocumentPreview({
  document,
  currency,
  payoffDates,
}: {
  readonly document: MortgageSchedulePreviewDocument;
  readonly currency: { readonly currencyCode: string | null; readonly label: string };
  readonly payoffDates: readonly Extract<MortgageDetailFieldEvidence, { readonly field: "payoffDate" }>[];
}): React.JSX.Element {
  const isDetails = document.role === "details";
  const sourceRows = document.scheduleRows;
  const now = new Date();
  const currentMonth = now.getMonth() + 1;
  const nextMonth = currentMonth === 12 ? 1 : currentMonth + 1;
  const nextMonthYear = currentMonth === 12 ? now.getFullYear() + 1 : now.getFullYear();
  const currentMonthRow = checkpointForMonth(document, now.getFullYear(), currentMonth);
  const nextMonthRow = checkpointForMonth(document, nextMonthYear, nextMonth);
  const firstYearSummary = summarizeFirstCoveredMortgageScheduleYear(sourceRows);
  const yearEndRowIndex = firstYearSummary?.yearEndRowIndex;
  const yearEndRow = yearEndRowIndex === null || yearEndRowIndex === undefined
    ? undefined
    : sourceRows[yearEndRowIndex];
  const finalRow = sourceRows.at(-1);
  return (
    <div
      role="group"
      className="loan-mortgage-import-document"
      aria-label={isDetails ? "Loan details evidence" : "Repayment schedule evidence"}
    >
      <h5>{isDetails ? "Loan details" : "Repayment schedule"}</h5>
      <dl className="loan-terms">
        <div>
          <dt>Loan reference</dt>
          <dd>{document.identityDisplay.maskedLoanReference ?? "Not present in the source"}</dd>
        </div>
        <div>
          <dt>Currency</dt>
          <dd>{currency.label}</dd>
        </div>
        {isDetails ? document.detailsFields.map((field, index) => (
          <div key={`${field.field}-${index}`}>
            <dt>{field.sourceLabel}</dt>
            <dd>{field.sourceValue}</dd>
          </div>
        )) : (
          <>
            <div>
              <dt>Schedule coverage</dt>
              <dd>
                {displaySchedulePeriod(sourceRows[0])}
                {" - "}
                {displaySchedulePeriod(finalRow)}
              </dd>
            </div>
            <div>
              <dt>Schedule rows</dt>
              <dd>{sourceRows.length}</dd>
            </div>
          </>
        )}
      </dl>
      {!isDetails && (
        <div className="loan-mortgage-import-checkpoints">
          <MortgageScheduleCheckpoint
            name="Current month"
            row={currentMonthRow}
            scheduleRows={sourceRows}
            currencyCode={currency.currencyCode}
            missingMessage="Not covered by this source."
          />
          <MortgageScheduleCheckpoint
            name="Next month"
            row={nextMonthRow}
            scheduleRows={sourceRows}
            currencyCode={currency.currencyCode}
            missingMessage="Not covered by this source."
          />
          <MortgageScheduleCheckpoint
            name="First year-end"
            row={yearEndRow}
            scheduleRows={sourceRows}
            currencyCode={currency.currencyCode}
            missingMessage="No annual summary or December installment is supplied for the first covered year."
            firstYearSummary={firstYearSummary}
          />
          <MortgageScheduleCheckpoint
            name="Final available"
            row={finalRow}
            scheduleRows={sourceRows}
            currencyCode={currency.currencyCode}
            missingMessage="Not supplied by this source."
            payoffDates={payoffDates}
          />
        </div>
      )}
      {!isDetails && (
        <p className="loan-mortgage-import-note">
          Repayment-plan balances are projections, not actual loan balances.
        </p>
      )}
    </div>
  );
}

export function LoanMortgageImportPanel({
  loanId,
  loanLabel,
  loanCurrencyCode,
  properties,
  onAccepted,
}: LoanMortgageImportPanelProps): React.JSX.Element {
  const isNewSourceOnlyTarget = loanId === undefined;
  const [isOpen, setIsOpen] = React.useState(false);
  const [sourceOnlyLabel, setSourceOnlyLabel] = React.useState("");
  const [sourceOnlyCurrencyCode, setSourceOnlyCurrencyCode] = React.useState("");
  const [propertyId, setPropertyId] = React.useState("");
  const [preview, setPreview] = React.useState<MortgageBankImportPreview | null>(null);
  const [acceptPartial, setAcceptPartial] = React.useState(false);
  const [acknowledgeTermDifferences, setAcknowledgeTermDifferences] = React.useState(false);
  const [acknowledgeUnavailableIdentity, setAcknowledgeUnavailableIdentity] =
    React.useState(false);
  const [isWorking, setIsWorking] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [status, setStatus] = React.useState<string | null>(null);
  const contextKey = JSON.stringify([
    loanId ?? null,
    loanLabel ?? null,
    sourceOnlyLabel,
    sourceOnlyCurrencyCode,
    propertyId,
    properties.map((property) => property.id),
  ]);
  const cancelMortgagePreview = React.useCallback(
    (requestId: string) => window.budgetApi.mortgageImport.cancelPreview(requestId),
    []
  );
  const preflight = useImportPreflight("mortgage", contextKey, cancelMortgagePreview);
  const cancelledRequestIdRef = React.useRef<string | null>(null);
  const attachmentStatusRef = React.useRef<HTMLParagraphElement>(null);
  const identityReferencesRef = React.useRef<HTMLElement>(null);
  const previousIdentityDisclosureRef = React.useRef(false);
  const previousAttachmentStatusRef =
    React.useRef<MortgageDocumentPairingResult["status"] | null>(null);

  React.useEffect(() => {
    if (preflight.requestId === undefined && preview === null && isWorking) {
      setIsWorking(false);
    }
  }, [isWorking, preflight.requestId, preview]);

  React.useEffect(() => {
    const attachmentStatus = preview?.attachment?.status ?? null;
    if (
      (previousAttachmentStatusRef.current === "confirmation-required" ||
        previousAttachmentStatusRef.current === "identity-check-unavailable") &&
      attachmentStatus === "confirmed"
    ) {
      attachmentStatusRef.current?.focus();
    }
    previousAttachmentStatusRef.current = attachmentStatus;
  }, [preview?.attachment?.status]);

  React.useEffect(() => {
    const hasDisclosure = preview?.identityReferenceDisclosure !== undefined;
    if (!previousIdentityDisclosureRef.current && hasDisclosure) {
      identityReferencesRef.current?.focus();
    }
    previousIdentityDisclosureRef.current = hasDisclosure;
  }, [preview?.identityReferenceDisclosure]);

  function currentTarget(): MortgageImportTarget | null {
    if (loanId !== undefined) return { kind: "existing", loanId };
    const label = sourceOnlyLabel.trim();
    const currencyCode = sourceOnlyCurrencyCode.trim().toUpperCase();
    if (label.length === 0 || label.length > 100 || !isCurrencyCode(currencyCode)) return null;
    return {
      kind: "new-source-only",
      label,
      currencyCode,
      ...(propertyId.length === 0 ? {} : { propertyId }),
    };
  }

  async function loadPreview(target: MortgageImportTarget): Promise<void> {
    const requestId = preflight.begin();
    let keepPreviewOpen = false;
    let wasCancelled = false;
    cancelledRequestIdRef.current = null;
    setIsWorking(true);
    setError(null);
    setStatus(null);
    try {
      const result = await window.budgetApi.mortgageImport.previewFiles({ target, requestId });
      if (!preflight.isCurrent(requestId)) {
        if (result !== null) {
          await window.budgetApi.mortgageImport.cancelPreview(result.previewId);
        }
        return;
      }
      if (result === null) {
        setPreview(null);
        setStatus("Import canceled. No loan data was changed.");
        wasCancelled = true;
        return;
      }
      setPreview(result);
      setAcceptPartial(false);
      setAcknowledgeTermDifferences(false);
      setAcknowledgeUnavailableIdentity(false);
      keepPreviewOpen = true;
    } catch (failure: unknown) {
      if (!preflight.isCurrent(requestId)) return;
      if (cancelledRequestIdRef.current === requestId) {
        setStatus("Import canceled. No loan data was changed.");
        wasCancelled = true;
      } else {
        setError(errorMessage(failure, "Unable to preview mortgage evidence."));
      }
    } finally {
      if (preflight.isCurrent(requestId)) {
        if (!keepPreviewOpen) preflight.finish(requestId, wasCancelled);
        setIsWorking(false);
      }
      if (cancelledRequestIdRef.current === requestId) {
        cancelledRequestIdRef.current = null;
      }
    }
  }

  async function chooseFiles(): Promise<void> {
    const target = currentTarget();
    if (target === null) {
      setError(
        "Enter a loan label and a valid three-letter currency code before importing evidence for an incomplete loan."
      );
      return;
    }
    await loadPreview(target);
  }

  async function confirmAttachment(): Promise<void> {
    if (preview === null) return;
    setIsWorking(true);
    setError(null);
    try {
      const confirmed = await window.budgetApi.mortgageImport.confirmAttachment(
        preview.previewId,
        acknowledgeUnavailableIdentity
      );
      setPreview(confirmed);
      setAcceptPartial(false);
      setAcknowledgeTermDifferences(false);
    } catch (failure: unknown) {
      setError(errorMessage(failure, "Unable to confirm the mortgage evidence attachment."));
    } finally {
      setIsWorking(false);
    }
  }

  async function revealAttachmentIdentity(): Promise<void> {
    if (preview === null) return;
    setIsWorking(true);
    setError(null);
    try {
      const disclosed = await window.budgetApi.mortgageImport.revealAttachmentIdentity(
        preview.previewId
      );
      setPreview(disclosed);
    } catch (failure: unknown) {
      setError(errorMessage(failure, "Unable to reveal source loan references."));
    } finally {
      setIsWorking(false);
    }
  }

  async function acceptEvidence(): Promise<void> {
    if (preview === null) return;
    setIsWorking(true);
    setError(null);
    try {
      const accepted = await window.budgetApi.mortgageImport.acceptPreview(
        preview.previewId,
        acceptPartial,
        acknowledgeTermDifferences
      );
      onAccepted(accepted, isNewSourceOnlyTarget);
      if (preflight.isCurrent(preview.previewId)) {
        preflight.finish(preview.previewId, false);
      }
      if (isNewSourceOnlyTarget) {
        setIsOpen(false);
        setSourceOnlyLabel("");
        setSourceOnlyCurrencyCode("");
        setPropertyId("");
        setStatus(null);
      } else {
        setStatus(`Evidence version ${accepted.versionNumber} saved. No actual balance was inferred.`);
      }
      setPreview(null);
      setAcceptPartial(false);
      setAcknowledgeTermDifferences(false);
      setAcknowledgeUnavailableIdentity(false);
    } catch (failure: unknown) {
      setError(errorMessage(failure, "Unable to accept mortgage evidence."));
    } finally {
      setIsWorking(false);
    }
  }

  async function cancelCurrentPreview(): Promise<void> {
    const requestId = preflight.requestId;
    if (requestId !== undefined) {
      cancelledRequestIdRef.current = requestId;
      await window.budgetApi.mortgageImport.cancelPreview(requestId);
      if (preflight.isCurrent(requestId)) preflight.finish(requestId, true);
      return;
    }
    if (preview !== null) {
      await window.budgetApi.mortgageImport.cancelPreview(preview.previewId);
    }
  }

  async function cancelImport(): Promise<void> {
    setIsWorking(true);
    setError(null);
    try {
      await cancelCurrentPreview();
      setPreview(null);
      setAcceptPartial(false);
      setAcknowledgeTermDifferences(false);
      setAcknowledgeUnavailableIdentity(false);
      setStatus("Import canceled. No loan data was changed.");
    } catch (failure: unknown) {
      setError(errorMessage(failure, "Unable to cancel the mortgage import."));
    } finally {
      setIsWorking(false);
    }
  }

  async function closePanel(): Promise<void> {
    setIsWorking(true);
    setError(null);
    try {
      await cancelCurrentPreview();
      setPreview(null);
      setAcceptPartial(false);
      setAcknowledgeTermDifferences(false);
      setAcknowledgeUnavailableIdentity(false);
      setIsOpen(false);
    } catch (failure: unknown) {
      setError(errorMessage(failure, "Unable to close the mortgage import."));
    } finally {
      setIsWorking(false);
    }
  }

  const hasTermDifferences = preview?.termComparisons.some((comparison) =>
    comparison.status === "differs"
  ) ?? false;
  const canAccept = preview !== null && (
    [
      "schedule-checks-passed",
      "details-checks-passed",
      "paired-schedule-checks-passed",
    ].includes(preview.reviewState) ||
    (preview.reviewState === "review-required" && acceptPartial)
  ) && (!hasTermDifferences || acknowledgeTermDifferences);
  const targetName = isNewSourceOnlyTarget ? "an incomplete loan" : loanLabel ?? "this loan";
  const hasUnidentifiedSourceCurrency = preview?.documents.some((document) =>
    document.parsedDocument.identityDisplay.currencyCode === null
  ) ?? false;
  let currencyBasisMessage: string | null = null;
  if (preview !== null && hasUnidentifiedSourceCurrency) {
    if (preview.target.kind === "new-source-only") {
      currencyBasisMessage = `Source currency is not identified in one or more pages; figures are displayed using ${
        preview.target.currencyCode
      }, selected for this incomplete loan. Source evidence remains currency-unknown where omitted.`;
    } else if (preview.attachment?.status === "confirmed" && loanCurrencyCode !== undefined) {
      currencyBasisMessage = `Source currency is not identified in one or more pages; figures are displayed using ${
        loanCurrencyCode
      }, the saved loan currency you confirmed. Source evidence remains currency-unknown where omitted.`;
    }
  }
  const confirmAttachmentLabel = preview?.target.kind === "existing" &&
    preview.attachment?.status === "confirmation-required" &&
    hasUnidentifiedSourceCurrency &&
    loanCurrencyCode !== undefined
    ? `Confirm attachment to ${targetName} using ${loanCurrencyCode}`
    : `Confirm attachment to ${targetName}`;
  const unavailableIdentityNeedsConfirmation =
    preview?.reviewState === "identity-check-unavailable" &&
    preview.attachment?.status === "identity-check-unavailable";
  const showUnavailableIdentityReview =
    unavailableIdentityNeedsConfirmation ||
    preview?.identityReferenceDisclosure !== undefined;

  return (
    <div className="loan-mortgage-import">
      {!isOpen ? (
        <button
          type="button"
          disabled={isWorking}
          onClick={() => setIsOpen(true)}
        >
          {isNewSourceOnlyTarget ? "Import as incomplete loan" : "Import mortgage evidence"}
        </button>
      ) : (
        <div
          className="loan-mortgage-import-panel"
          role="region"
          aria-label={`Mortgage evidence import for ${targetName}`}
        >
          <h5>{isNewSourceOnlyTarget ? "Import as incomplete loan" : "Import mortgage evidence"}</h5>
          {isNewSourceOnlyTarget && preview === null && (
            <fieldset className="loan-create-group">
              <legend>Incomplete loan identity</legend>
              <div className="loan-create-fields">
                <div className="loan-field">
                  <label htmlFor="mortgage-import-source-only-label">Loan label</label>
                  <input
                    id="mortgage-import-source-only-label"
                    maxLength={100}
                    onChange={(event) => setSourceOnlyLabel(event.currentTarget.value)}
                    value={sourceOnlyLabel}
                  />
                </div>
                <div className="loan-field">
                  <label htmlFor="mortgage-import-source-only-currency">Currency code</label>
                  <input
                    id="mortgage-import-source-only-currency"
                    maxLength={3}
                    onChange={(event) => setSourceOnlyCurrencyCode(
                      event.currentTarget.value.toUpperCase()
                    )}
                    required
                    value={sourceOnlyCurrencyCode}
                  />
                </div>
                <div className="loan-field">
                  <label htmlFor="mortgage-import-source-only-property">Property (optional)</label>
                  <select
                    id="mortgage-import-source-only-property"
                    onChange={(event) => setPropertyId(event.currentTarget.value)}
                    value={propertyId}
                  >
                    <option value="">No property linked</option>
                    {properties.map((property) => (
                      <option key={property.id} value={property.id}>{property.label}</option>
                    ))}
                  </select>
                </div>
              </div>
              <p className="loan-required-note">
                The imported evidence creates this record; no principal, rate, term, payment, or
                actual balance is entered.
              </p>
              <p className="loan-required-note">
                Enter the three-letter currency code for this incomplete loan. The source may omit
                currency; this selection does not change the source evidence.
              </p>
            </fieldset>
          )}
          {preview === null ? (
            <>
              <p className="loan-required-note">
                Select the saved loan-details page, repayment-plan page, or both. A single
                supported page can be reviewed as partial evidence.
              </p>
              <button
                disabled={isWorking || currentTarget() === null}
                onClick={() => void chooseFiles()}
                type="button"
              >
                {isWorking ? "Reading mortgage evidence..." : "Choose mortgage HTML files"}
              </button>
              {isWorking && preflight.requestId !== undefined && (
                <button
                  className="action-secondary"
                  onClick={() => void cancelImport()}
                  type="button"
                >
                  Cancel reading mortgage evidence
                </button>
              )}
            </>
          ) : (
            <div
              role="region"
              className="loan-mortgage-import-preview"
              aria-label={`Mortgage evidence preview for ${loanLabel ?? sourceOnlyLabel}`}
            >
              <h6>Mortgage evidence preview</h6>
              <p
                className="loan-mortgage-import-status"
                role={preview.reviewState === "invalid" ||
                  preview.reviewState === "identity-conflict"
                  ? "alert"
                  : "status"}
              >
                {reviewStateMessage(preview.reviewState)}
              </p>
              <p className="loan-mortgage-import-note">
                {sourceDateMessage(preview)}
              </p>
              <p className="loan-mortgage-import-note">
                Import time: {preview.importedAtIso}.
              </p>
              <p className="loan-mortgage-import-note">
                Imported figures remain evidence; they do not replace manually recorded terms or
                actual balances.
              </p>
              {currencyBasisMessage !== null && (
                <p className="loan-mortgage-import-note" role="status">
                  {currencyBasisMessage}
                </p>
              )}
              <a
                className="loan-mortgage-import-review-link"
                href={`#mortgage-import-actions-${preview.previewId}`}
              >
                Jump to review actions
              </a>
              {attachmentMessage(preview.attachment, preview.target) !== null && (
                <p
                  ref={attachmentStatusRef}
                  className="loan-mortgage-import-note"
                  role="status"
                  tabIndex={-1}
                >
                  {attachmentMessage(preview.attachment, preview.target)}
                </p>
              )}
              {showUnavailableIdentityReview && (
                <section
                  className="loan-mortgage-identity-check"
                  aria-label="Mortgage identity check results"
                >
                  <h6>Saved loan identity could not be checked</h6>
                  <p>
                    Source pages: {sourcePageIdentityMessage(preview.pairing)}
                  </p>
                  <p>
                    Saved loan reference: not checked; this evidence uses another installation&apos;s
                    identity key.
                  </p>
                  {preview.identityReferenceDisclosure === undefined ? (
                    <button
                      disabled={isWorking}
                      onClick={() => void revealAttachmentIdentity()}
                      type="button"
                    >
                      Reveal source loan references
                    </button>
                  ) : (
                    <section
                      ref={identityReferencesRef}
                      className="loan-mortgage-identity-references"
                      aria-label="Revealed source loan references"
                      tabIndex={-1}
                    >
                      <h6>Revealed source loan references</h6>
                      <ul>
                        {preview.identityReferenceDisclosure.documents.map((document, index) => (
                          <li key={`${document.role}-${index}`}>
                            {document.role === "details" ? "Loan details" : "Repayment plan"}:{" "}
                            {document.references.length === 0
                              ? "No loan reference was supplied."
                              : document.references.join(", ")}
                          </li>
                        ))}
                      </ul>
                    </section>
                  )}
                  {unavailableIdentityNeedsConfirmation && (
                    <>
                      {preview.identityReferenceDisclosure !== undefined && (
                        <label className="loan-mortgage-import-acknowledgement">
                          <input
                            checked={acknowledgeUnavailableIdentity}
                            onChange={(event) => setAcknowledgeUnavailableIdentity(
                              event.currentTarget.checked
                            )}
                            type="checkbox"
                          />
                          I reviewed these references and understand that the saved loan identity
                          could not be verified.
                        </label>
                      )}
                      <button
                        disabled={
                          isWorking ||
                          preview.identityReferenceDisclosure === undefined ||
                          !acknowledgeUnavailableIdentity
                        }
                        onClick={() => void confirmAttachment()}
                        type="button"
                      >
                        I understand; confirm attachment to {targetName}
                      </button>
                    </>
                  )}
                </section>
              )}
              {preview.documents.map((document, index) => (
                <MortgageDocumentPreview
                  currency={currencyForDocumentPreview(
                    document.parsedDocument,
                    preview.target,
                    preview.attachment,
                    loanCurrencyCode
                  )}
                  document={document.parsedDocument}
                  payoffDates={preview.documents.flatMap(({ parsedDocument }) =>
                    parsedDocument.role === "details"
                      ? parsedDocument.detailsFields.filter(
                        (field): field is Extract<MortgageDetailFieldEvidence, { readonly field: "payoffDate" }> =>
                          field.field === "payoffDate"
                      )
                      : []
                  )}
                  key={`${document.role}-${index}`}
                />
              ))}
              {preview.validation !== null && (
                <p className="loan-mortgage-import-note" role="status">
                  Schedule consistency: {preview.validation.status}.
                  {preview.validation.issues.length > 0 &&
                    ` ${preview.validation.issues.length} source rows need review.`}
                </p>
              )}
              <p className="loan-mortgage-import-note">
                {preview.payoffConsistency.status === "mismatch"
                  ? "The projected closing balance in the bank-stated payoff month is nonzero. Review the source evidence before accepting."
                  : preview.payoffConsistency.status === "consistent"
                    ? "The projected closing balance in the bank-stated payoff month is zero. This does not confirm payment."
                    : "Payoff-date comparison is unverified: the available evidence does not establish a comparable monthly closing balance."}
              </p>
              {preview.termComparisons.length > 0 && (
                <section
                  className="loan-mortgage-import-comparisons"
                  aria-label="Source comparison with saved loan terms"
                >
                  <h6>Source comparison with saved loan terms</h6>
                  <ul className="loan-mortgage-import-comparison-list">
                    {preview.termComparisons.map((comparison, index) => (
                      <li key={`${comparison.field}-${index}`}>
                        {formatTermComparison(comparison)}
                      </li>
                    ))}
                  </ul>
                </section>
              )}
              {preview.reviewState === "attachment-confirmation-required" && (
                <button
                  disabled={isWorking}
                  onClick={() => void confirmAttachment()}
                  type="button"
                >
                  {confirmAttachmentLabel}
                </button>
              )}
              {preview.reviewState === "review-required" && (
                <label className="loan-mortgage-import-partial">
                  <input
                    checked={acceptPartial}
                    onChange={(event) => setAcceptPartial(event.currentTarget.checked)}
                    type="checkbox"
                  />
                  Accept this partial evidence version; unsupported values remain unknown.
                </label>
              )}
              {hasTermDifferences && (
                <label className="loan-mortgage-import-acknowledgement">
                  <input
                    checked={acknowledgeTermDifferences}
                    onChange={(event) => setAcknowledgeTermDifferences(
                      event.currentTarget.checked
                    )}
                    type="checkbox"
                  />
                  I reviewed the source differences. Saved loan terms and actual balances remain
                  unchanged.
                </label>
              )}
              <div
                id={`mortgage-import-actions-${preview.previewId}`}
                className="loan-mortgage-import-actions"
                role="group"
                aria-label="Mortgage evidence review actions"
                tabIndex={-1}
              >
                <button
                  disabled={isWorking || !canAccept}
                  onClick={() => void acceptEvidence()}
                  type="button"
                >
                  {isWorking ? "Saving evidence..." : "Accept mortgage evidence"}
                </button>
                <button
                  className="action-secondary"
                  disabled={isWorking}
                  onClick={() => void cancelImport()}
                  type="button"
                >
                  Cancel import
                </button>
              </div>
            </div>
          )}
          {error !== null && <p className="loan-form-errors" role="alert">{error}</p>}
          {preflight.cancellationError !== null && (
            <p className="loan-form-errors" role="alert">{preflight.cancellationError}</p>
          )}
          {status !== null && <p className="property-registry-message" role="status">{status}</p>}
          <button
            className="action-secondary"
            disabled={isWorking}
            onClick={() => void closePanel()}
            type="button"
          >
            Close
          </button>
        </div>
      )}
    </div>
  );
}
