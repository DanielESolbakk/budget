import React from "react";
import type { LoanRecord, PropertyRecord } from "../../../domain/types.js";
import { isCurrencyCode } from "../../../domain/types.js";
import type {
  MortgageBankImportPreview,
  MortgageBankRefreshComparison,
  MortgageEvidenceAcceptanceSummary,
  MortgageEvidenceContinuityDecision,
  MortgageEvidenceUndoPreview,
  MortgageDocumentPairingResult,
  MortgageDetailFieldEvidence,
  MortgageImportTarget,
  MortgageImportPreviewTarget,
  MortgageSchedulePreviewDocument,
  MortgageScheduleHeaderMapping,
  MortgageScheduleValidationIssue,
  MortgageImportMappingCandidate,
  MortgageTermComparison,
} from "../../../shared/mortgageBankEvidence.js";
import type { MortgageUndoPaymentReview } from "../../../shared/mortgageCashEvents.js";
import {
  summarizeFirstCoveredMortgageScheduleYear,
  type MortgageScheduleYearSummary,
} from "../../../domain/import/mortgageScheduleCoverage.js";
import { useImportPreflight } from "../../import/useImportPreflight.js";
import { formatReportingDate } from "../../reportingPeriodDisplay.js";
import { errorMessage } from "../registryErrorMessage.js";
import { formatAmount } from "./loanFormState.js";
import { MortgagePaymentReview } from "./MortgagePaymentReview.js";

interface LoanMortgageImportPanelProps {
  readonly loanId?: string;
  readonly loanLabel?: string;
  readonly loanCurrencyCode?: string;
  readonly openPaymentReviewRequestId?: number | null;
  readonly onPaymentReviewRequestHandled?: (requestId: number) => void;
  readonly relatedLoans: readonly Pick<LoanRecord, "id" | "label">[];
  readonly properties: readonly PropertyRecord[];
  readonly evidenceSummaries: readonly MortgageEvidenceAcceptanceSummary[];
  readonly actualBalanceCount: number;
  readonly onAccepted: (
    summary: MortgageEvidenceAcceptanceSummary,
    createdSourceOnly: boolean
  ) => void;
  readonly onEvidenceSummariesChanged: (
    summaries: readonly MortgageEvidenceAcceptanceSummary[]
  ) => void;
  readonly onMortgageDataChanged: () => void;
}

type ScheduleMappingField = keyof MortgageScheduleHeaderMapping["fieldHeaders"];

const staleUndoMessage =
  "Mortgage evidence changed. Review mortgage evidence undo again before confirming.";

const scheduleMappingFieldDefinitions: readonly {
  readonly field: ScheduleMappingField;
  readonly label: string;
  readonly description: string;
  readonly required: boolean;
}[] = [
  { field: "period", label: "Period column", description: "When the payment is due.", required: true },
  { field: "principal", label: "Principal column", description: "The part that reduces the loan.", required: true },
  { field: "interest", label: "Interest column", description: "The cost of borrowing for this period.", required: true },
  { field: "fee", label: "Fee column (optional)", description: "Any separate charge for this payment.", required: false },
  { field: "payment", label: "Payment column", description: "The total amount due.", required: true },
  { field: "closingBalance", label: "Closing balance column", description: "The projected loan balance after payment.", required: true },
];

function scheduleMappingCandidateKey(candidate: MortgageImportMappingCandidate): string {
  return `${candidate.sourceIndex}:${candidate.candidate.tableIndex}`;
}

function scheduleMappingFieldKey(
  candidate: MortgageImportMappingCandidate,
  field: ScheduleMappingField
): string {
  return `${scheduleMappingCandidateKey(candidate)}:${field}`;
}

function mortgageRefreshMessage(
  comparison: MortgageBankRefreshComparison
): string {
  switch (comparison.status) {
    case "comparable":
      return "Confirmed identity and source dates allow period comparison.";
    case "no-comparable-overlap":
      return "No equivalent periods overlap. Review the separate coverage changes below.";
    case "identity-unavailable":
      return "Comparison is unavailable because identity, currency, or a source date is missing.";
    case "identity-conflict":
      return "Comparison is blocked because source identity or currency conflicts.";
  }
}

function mortgageRefreshFieldName(field: string): string {
  switch (field) {
    case "principalMinor":
      return "Principal";
    case "interestMinor":
      return "Interest";
    case "feeMinor":
      return "Fee";
    case "paymentMinor":
      return "Payment";
    case "projectedClosingBalanceMinor":
      return "Projected closing balance";
    default:
      return field;
  }
}

function mortgageRefreshDetailText(
  change: NonNullable<MortgageBankRefreshComparison["detailChanges"]>[number]
): string {
  const label = change.field === "payoffDate"
    ? "Payoff date"
    : change.field === "nominalAnnualRateBasisPoints"
      ? "Nominal annual rate"
      : "Effective annual rate";
  const display = (value: string | number | null): string =>
    value === null ? "unknown" : typeof value === "number" ? `${value / 100}%` : value;
  return `${label}: ${display(change.previous)} → ${display(change.current)}`;
}

function mortgageRefreshRows(
  comparison: MortgageBankRefreshComparison
): { readonly period: string; readonly change: string; readonly details: string }[] {
  const rows = [
    ...comparison.unchangedPeriods.map((period) => ({
      period,
      change: "Unchanged",
      details: "All comparable schedule values match.",
    })),
    ...comparison.changedPeriods.map(({ period, values, currencyCode }) => ({
      period,
      change: "Changed",
      details: values.map(({ field, previous, current }) =>
        `${mortgageRefreshFieldName(field)}: ${
          previous === null ? "unknown" : formatAmount(previous, currencyCode)
        } → ${current === null ? "unknown" : formatAmount(current, currencyCode)}`
      ).join("; "),
    })),
    ...comparison.addedFutureCoverage.map((period) => ({
      period,
      change: "Added future coverage",
      details: "The new schedule extends beyond the previous evidence.",
    })),
    ...comparison.expiredPriorCoverage.map((period) => ({
      period,
      change: "Expired past window",
      details: "A previously covered period is now in the past.",
    })),
    ...comparison.missingFutureCoverage.map((period) => ({
      period,
      change: "Missing future coverage",
      details: "A future period in the previous schedule is absent.",
    })),
    ...(comparison.uncertainAnnualPeriods ?? []).map((period) => ({
      period,
      change: "Annual coverage unknown",
      details: "The covered intervals are unknown, so annual amounts cannot be compared.",
    })),
    ...comparison.granularityChanges.map(({ year, previous, current }) => ({
      period: String(year),
      change: "Schedule precision changed",
      details: `${previous} detail replaced by ${current} detail.`,
    })),
  ];
  return rows.sort((left, right) =>
    Number(left.change === "Unchanged") - Number(right.change === "Unchanged") ||
    left.period.localeCompare(right.period) || left.change.localeCompare(right.change)
  );
}

type MortgageRefreshRow = ReturnType<typeof mortgageRefreshRows>[number];

function MortgageRefreshPeriodTable({
  rows,
  label,
}: {
  readonly rows: readonly MortgageRefreshRow[];
  readonly label: string;
}): React.JSX.Element {
  return (
    <div
      className="loan-mortgage-refresh-table-wrap"
      role="region"
      aria-label={label}
      tabIndex={0}
    >
      <table>
        <thead>
          <tr>
            <th scope="col">Period</th>
            <th scope="col">Change</th>
            <th scope="col">Details</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={`${row.period}-${row.change}`}>
              <th scope="row">{row.period}</th>
              <td>{row.change}</td>
              <td>{row.details}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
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

const scheduleIssueDescriptions: Record<MortgageScheduleValidationIssue["code"], string> = {
  "incomplete-row": "Required amounts or a reliable period are missing",
  "payment-total-mismatch": "Principal, interest and fees do not add up to the payment",
  "closing-balance-mismatch": "The closing balance does not match the previous balance minus principal",
  "payoff-date-closing-balance-mismatch": "The projected balance is not zero in the bank's payoff month",
  "unreconciled-balance-increase": "The projected balance increases without an explained adjustment",
  "opening-balance-unknown": "An opening balance is not supplied for the start of this sequence",
  "opening-balance-period-mismatch": "The opening balance belongs to a different period",
  "opening-balance-unsupported-source": "The opening balance could not be verified from its source",
  "period-gap": "There is a gap between source periods",
  "duplicate-period": "The same period appears more than once",
  "out-of-order-period": "Periods move backward in the source",
  "mixed-period-granularity": "The saved validation marked different period lengths for review",
  "unsupported-sign": "A source amount has an unsupported negative sign",
};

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
  target: MortgageImportPreviewTarget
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
      ? "You confirmed these documents belong to one new loan."
      : "You confirmed this evidence belongs to the selected loan.";
  }
  if (attachment.status === "confirmation-required") {
    return "Loan attachment has not been confirmed.";
  }
  if (attachment.status === "identity-check-unavailable") return null;
  return "Loan attachment cannot be verified because the identity or currency conflicts.";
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
  target: MortgageImportPreviewTarget,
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
      label: `${target.currencyCode} (selected for this loan)`,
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

function MortgageSelectedFiles({
  preview,
  disabled,
  onChooseFiles,
}: {
  readonly preview: MortgageBankImportPreview;
  readonly disabled: boolean;
  readonly onChooseFiles: () => void;
}): React.JSX.Element {
  return (
    <div className="loan-import-selected-files" role="group" aria-label="Selected loan files">
      <div>
        <p><strong>{preview.documents.length > 0
          ? `${preview.documents.length} file${preview.documents.length === 1 ? "" : "s"} read`
          : "File layout needs checking"}</strong></p>
        <ul>
          <li>Loan details: {preview.documents.some((document) => document.role === "details")
            ? "found" : "not included"}</li>
          <li>Repayment plan: {preview.documents.some((document) => document.role === "schedule")
            ? "found" : "not included"}</li>
        </ul>
        {preview.documents.length === 1 && (
          <p>One page is enough to continue. To include both, select both saved files together.</p>
        )}
      </div>
      <button
        type="button"
        className="action-secondary"
        disabled={disabled}
        onClick={onChooseFiles}
      >
        Choose different files
      </button>
    </div>
  );
}

function MortgageNewLoanOverview({
  preview,
}: {
  readonly preview: MortgageBankImportPreview;
}): React.JSX.Element {
  const details = preview.documents.find((document) => document.role === "details")?.parsedDocument;
  const schedule = preview.documents.find((document) => document.role === "schedule")?.parsedDocument;
  const currencyCode = preview.target.kind === "new-source-only" ? preview.target.currencyCode : null;
  const now = new Date();
  const nextMonth = now.getMonth() === 11 ? 1 : now.getMonth() + 2;
  const nextYear = nextMonth === 1 ? now.getFullYear() + 1 : now.getFullYear();
  const nextPayment = schedule === undefined ? undefined : checkpointForMonth(schedule, nextYear, nextMonth);
  const firstPayment = schedule?.scheduleRows.find((row) => row.period.granularity === "monthly");
  const payment = nextPayment ?? firstPayment;
  const originalAmounts = details?.detailsFields.filter((field) => field.field === "originalPrincipalMinor") ?? [];
  const rates = details?.detailsFields.filter((field) => field.field === "nominalAnnualRateBasisPoints") ?? [];
  const payoffDates = details?.detailsFields.filter((field) => field.field === "payoffDate") ?? [];
  const originalAmount = originalAmounts.length === 1 ? originalAmounts[0] : undefined;
  const rate = rates.length === 1 ? rates[0] : undefined;
  const payoffDate = payoffDates.length === 1 ? payoffDates[0] : undefined;
  const monthlyCount = preview.acceptedSchedulePeriodKeys.filter((period) => period.length === 7).length;
  const annualCount = preview.acceptedSchedulePeriodKeys.filter((period) => period.length === 4).length;
  const foundMonthlyCount = schedule?.scheduleRows.filter((row) => row.period.granularity === "monthly").length ?? 0;
  const foundAnnualCount = schedule?.scheduleRows.filter((row) => row.period.granularity === "annual").length ?? 0;
  const excludedCount = preview.excludedSchedulePeriodKeys.length;
  return (
    <section className="loan-import-overview" aria-label="Imported loan overview">
      <dl className="loan-import-overview-figures">
        <div>
          <dt>{nextPayment === undefined ? "First available monthly payment" : "Next planned monthly payment"}</dt>
          <dd>{payment === undefined
            ? "No monthly payment identified"
            : formatEvidenceAmount(payment.paymentMinor, currencyCode)}</dd>
          {payment !== undefined && <dd className="loan-import-figure-context">{displaySchedulePeriod(payment)} · projected, not paid</dd>}
        </div>
        <div>
          <dt>Original loan amount</dt>
          <dd>{originalAmount?.field === "originalPrincipalMinor"
            ? formatEvidenceAmount(originalAmount.amountMinor, currencyCode)
            : "Not established"}</dd>
          <dd className="loan-import-figure-context">Not your current debt</dd>
        </div>
        <div>
          <dt>Nominal interest rate</dt>
          <dd>{rate?.field === "nominalAnnualRateBasisPoints" && rate.valueBasisPoints !== null
            ? rate.sourceValue : "Not established"}</dd>
        </div>
        <div>
          <dt>Bank&apos;s payoff information</dt>
          <dd>{payoffDate?.sourceValue ?? "Not supplied"}</dd>
          {payoffDate?.field === "payoffDate" && payoffDate.dateIso === null && (
            <dd className="loan-import-figure-context">As supplied; no exact date established</dd>
          )}
        </div>
      </dl>
      {schedule !== undefined && (
        <p className="loan-import-usable-scope">
          {preview.validation === null ? (
            <>
              {foundMonthlyCount} monthly instalment{foundMonthlyCount === 1 ? "" : "s"} and{" "}
              {foundAnnualCount} annual summar{foundAnnualCount === 1 ? "y" : "ies"} found.
              {" "}Confirm the loan below to check which periods can be used.
            </>
          ) : (
            <>
              {monthlyCount > 0 && <strong>{monthlyCount} monthly instalment{monthlyCount === 1 ? "" : "s"}</strong>}
              {monthlyCount > 0 && annualCount > 0 && " and "}
              {annualCount > 0 && <strong>{annualCount} annual summar{annualCount === 1 ? "y" : "ies"}</strong>}
              {monthlyCount === 0 && annualCount === 0 ? "No schedule periods can be imported." : " can be imported."}
              {annualCount > 0 && " Annual summaries are not extra payments."}
            </>
          )}
        </p>
      )}
      {preview.documents.some((document) => document.parsedDocument.identityDisplay.currencyCode === null) && (
        <p className="loan-import-figure-context">
          Currency: {currencyCode}, selected by you; not stated in every file.
        </p>
      )}
      {(preview.validation !== null && excludedCount > 0 ||
        preview.documents.some((document) => document.parsedDocument.parseStatus === "partial")) && (
        <p className="loan-import-review-warning" role="status">
          {preview.validation !== null && excludedCount > 0 && (
            <><strong>{excludedCount} period{excludedCount === 1 ? "" : "s"} will stay excluded.</strong>{" "}</>
          )}
          {preview.validation?.issues.some((issue) => issue.code === "opening-balance-unknown")
            ? "The first periods lack an opening balance. "
            : ""}
          Review the source details for incomplete or unverified figures. Missing values stay unknown.
        </p>
      )}
    </section>
  );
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
  expanded,
}: {
  readonly name: string;
  readonly row: MortgageSchedulePreviewDocument["scheduleRows"][number] | undefined;
  readonly scheduleRows: MortgageSchedulePreviewDocument["scheduleRows"];
  readonly currencyCode: string | null;
  readonly missingMessage: string;
  readonly firstYearSummary?: MortgageScheduleYearSummary | null;
  readonly payoffDates?: readonly Extract<MortgageDetailFieldEvidence, { readonly field: "payoffDate" }>[];
  readonly expanded: boolean;
}): React.JSX.Element {
  const sourceRows = sourceRowsAroundCheckpoint(scheduleRows, row);
  return (
    <details
      className="loan-mortgage-checkpoint"
      aria-label={`${name} source checkpoint`}
      open={expanded}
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
                    {date.dateIso === null ? " (no exact date established)" : ""}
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
  expandCheckpoints,
}: {
  readonly document: MortgageSchedulePreviewDocument;
  readonly currency: { readonly currencyCode: string | null; readonly label: string };
  readonly payoffDates: readonly Extract<MortgageDetailFieldEvidence, { readonly field: "payoffDate" }>[];
  readonly expandCheckpoints: boolean;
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
          <dt>Loan part reference</dt>
          <dd>{
            document.identityDisplay.maskedLoanPartReference ??
            "Not present in the source"
          }</dd>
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
            expanded={expandCheckpoints}
          />
          <MortgageScheduleCheckpoint
            name="Next month"
            row={nextMonthRow}
            scheduleRows={sourceRows}
            currencyCode={currency.currencyCode}
            missingMessage="Not covered by this source."
            expanded={expandCheckpoints}
          />
          <MortgageScheduleCheckpoint
            name="First year-end"
            row={yearEndRow}
            scheduleRows={sourceRows}
            currencyCode={currency.currencyCode}
            missingMessage="No annual summary or December installment is supplied for the first covered year."
            firstYearSummary={firstYearSummary}
            expanded={expandCheckpoints}
          />
          <MortgageScheduleCheckpoint
            name="Final available"
            row={finalRow}
            scheduleRows={sourceRows}
            currencyCode={currency.currencyCode}
            missingMessage="Not supplied by this source."
            payoffDates={payoffDates}
            expanded={expandCheckpoints}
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
  openPaymentReviewRequestId,
  onPaymentReviewRequestHandled,
  relatedLoans,
  properties,
  evidenceSummaries,
  actualBalanceCount,
  onAccepted,
  onEvidenceSummariesChanged,
  onMortgageDataChanged,
}: LoanMortgageImportPanelProps): React.JSX.Element {
  const isNewSourceOnlyTarget = loanId === undefined;
  const [isOpen, setIsOpen] = React.useState(false);
  const [sourceOnlyLabel, setSourceOnlyLabel] = React.useState("");
  const [sourceOnlyCurrencyCode, setSourceOnlyCurrencyCode] = React.useState("");
  const [propertyId, setPropertyId] = React.useState("");
  const [setupError, setSetupError] = React.useState<string | null>(null);
  const [setupErrorField, setSetupErrorField] = React.useState<"label" | "currencyCode" | null>(null);
  const loanLabelRef = React.useRef<HTMLInputElement>(null);
  const currencyCodeRef = React.useRef<HTMLInputElement>(null);
  const setupRef = React.useRef<HTMLFieldSetElement>(null);
  const reviewHeadingRef = React.useRef<HTMLHeadingElement>(null);
  const [preview, setPreview] = React.useState<MortgageBankImportPreview | null>(null);
  const [newMappingPreviewId, setNewMappingPreviewId] = React.useState<string | null>(null);
  const [scheduleMappingFields, setScheduleMappingFields] =
    React.useState<Record<string, string>>({});
  const [scheduleMappingName, setScheduleMappingName] = React.useState("");
  const [selectedMappingCandidateKey, setSelectedMappingCandidateKey] =
    React.useState<string | null>(null);
  const [acceptPartial, setAcceptPartial] = React.useState(false);
  const [acknowledgeTermDifferences, setAcknowledgeTermDifferences] = React.useState(false);
  const [acknowledgeUnavailableIdentity, setAcknowledgeUnavailableIdentity] =
    React.useState(false);
  const [continuityKind, setContinuityKind] =
    React.useState<MortgageEvidenceContinuityDecision["kind"] | null>(null);
  const [replacedLoanId, setReplacedLoanId] = React.useState("");
  const [replacementEffectiveDateIso, setReplacementEffectiveDateIso] = React.useState("");
  const [relatedLoanId, setRelatedLoanId] = React.useState("");
  const [isWorking, setIsWorking] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [status, setStatus] = React.useState<string | null>(null);
  const [undoPreview, setUndoPreview] = React.useState<MortgageEvidenceUndoPreview | null>(null);
  const [undoError, setUndoError] = React.useState<string | null>(null);
  const undoReviewButtonRef = React.useRef<HTMLButtonElement>(null);
  const [undoStatus, setUndoStatus] = React.useState<string | null>(null);
  const [undoReviewPayments, setUndoReviewPayments] =
    React.useState<readonly MortgageUndoPaymentReview[]>([]);
  const [undoPaymentReviewError, setUndoPaymentReviewError] = React.useState<string | null>(null);
  const [undoPaymentReviewRevision, setUndoPaymentReviewRevision] = React.useState(0);
  const [undoPaymentReviewRequest, setUndoPaymentReviewRequest] = React.useState<{
    accountId: string;
    requestId: number;
  } | null>(null);
  const undoPaymentReviewRequestId = React.useRef(0);
  const [isUndoWorking, setIsUndoWorking] = React.useState(false);
  const [periodReconciliationError, setPeriodReconciliationError] = React.useState<string | null>(null);
  const [periodReconciliationStatus, setPeriodReconciliationStatus] = React.useState<{
    sourceVersionId: string;
    schedulePeriodKey: string;
  } | null>(null);
  const periodReconciliationTriggerRef = React.useRef<HTMLButtonElement | null>(null);
  const periodReconciliationStatusRef = React.useRef<HTMLParagraphElement>(null);
  const periodReconciliationErrorRef = React.useRef<HTMLParagraphElement>(null);
  const [isReconcilingPeriod, setIsReconcilingPeriod] = React.useState(false);
  const [locallyUndoneVersionId, setLocallyUndoneVersionId] = React.useState<string | null>(null);
  const contextKey = JSON.stringify([
    loanId ?? null,
    loanLabel ?? null,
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
  const activeEvidence = evidenceSummaries.find((summary) =>
    summary.isActive && summary.id !== locallyUndoneVersionId
  );
  const restoredEvidence = undoPreview?.restoredVersionId === null || undoPreview === null
    ? undefined
    : evidenceSummaries.find((summary) => summary.id === undoPreview.restoredVersionId);
  const hasEvidenceHistory = evidenceSummaries.length > 0;

  React.useEffect(() => {
    let active = true;
    setUndoReviewPayments([]);
    setUndoPaymentReviewError(null);
    if (loanId !== undefined && hasEvidenceHistory) {
      window.budgetApi.mortgageImport.listPaymentsNeedingReview(loanId)
        .then((payments) => {
          if (active) setUndoReviewPayments(payments);
        })
        .catch((failure: unknown) => {
          if (active) setUndoPaymentReviewError(errorMessage(
            failure, "Unable to load mortgage payments needing review."
          ));
        });
    }
    return () => { active = false; };
  }, [loanId, hasEvidenceHistory, evidenceSummaries, undoPaymentReviewRevision]);

  async function reconcileSchedulePeriod(
    candidate: MortgageEvidenceAcceptanceSummary["reconciliationCandidates"][number],
    trigger: HTMLButtonElement
  ): Promise<void> {
    if (loanId === undefined || isReconcilingPeriod) return;
    periodReconciliationTriggerRef.current = document.activeElement === trigger ? trigger : null;
    setIsReconcilingPeriod(true);
    setPeriodReconciliationError(null);
    setPeriodReconciliationStatus(null);
    let saved = false;
    try {
      await window.budgetApi.mortgageImport.reconcileInvalidatedPeriod({ loanId, ...candidate });
      saved = true;
      onMortgageDataChanged();
      setPeriodReconciliationStatus(candidate);
      const summaries = await window.budgetApi.mortgageImport.listEvidenceSummaries();
      onEvidenceSummariesChanged(summaries);
    } catch (failure: unknown) {
      setPeriodReconciliationError(errorMessage(
        failure,
        saved
          ? "The period was reconciled, but mortgage evidence history could not be refreshed."
          : "Unable to reconcile the affected bank period."
      ));
    } finally {
      setIsReconcilingPeriod(false);
    }
  }

  async function reviewEvidenceUndo(): Promise<void> {
    if (loanId === undefined || isUndoWorking) return;
    setIsUndoWorking(true);
    setUndoError(null);
    setUndoStatus(null);
    try {
      const nextPreview = await window.budgetApi.mortgageImport.previewUndo(loanId);
      setUndoPreview(nextPreview);
    } catch (failure: unknown) {
      setUndoError(errorMessage(failure, "Unable to review mortgage evidence undo."));
    } finally {
      setIsUndoWorking(false);
    }
  }

  async function cancelEvidenceUndo(): Promise<void> {
    if (undoPreview === null || isUndoWorking) return;
    setIsUndoWorking(true);
    setUndoError(null);
    try {
      await window.budgetApi.mortgageImport.cancelUndoPreview(undoPreview.previewId);
      setUndoPreview(null);
      setUndoStatus(null);
    } catch (failure: unknown) {
      setUndoError(errorMessage(failure, "Unable to cancel mortgage evidence undo review."));
    } finally {
      setIsUndoWorking(false);
    }
  }

  async function confirmEvidenceUndo(): Promise<void> {
    if (undoPreview === null || isUndoWorking) return;
    setIsUndoWorking(true);
    setUndoError(null);
    try {
      const result = await window.budgetApi.mortgageImport.confirmUndo(undoPreview.previewId);
      onMortgageDataChanged();
      setStatus(null);
      setUndoPreview(null);
      setLocallyUndoneVersionId(undoPreview.selectedVersionId);
      setUndoPaymentReviewRevision((current) => current + 1);
      setUndoStatus(
        result.restoredVersionId === null
          ? "No active bank plan is selected."
          : "The previous mortgage evidence version is active again."
      );
      try {
        const summaries = await window.budgetApi.mortgageImport.listEvidenceSummaries();
        onEvidenceSummariesChanged(summaries);
      } catch (failure: unknown) {
        setUndoError(errorMessage(
          failure,
          "Undo completed, but mortgage evidence history could not be refreshed."
        ));
      }
    } catch (failure: unknown) {
      if (failure instanceof Error && failure.message.endsWith("Mortgage evidence changed after undo preview.")) {
        setUndoPreview(null);
        setUndoError(staleUndoMessage);
      } else {
        setUndoError(errorMessage(failure, "Unable to undo mortgage evidence."));
      }
    } finally {
      setIsUndoWorking(false);
    }
  }

  React.useEffect(() => {
    const trigger = periodReconciliationTriggerRef.current;
    if (isReconcilingPeriod || trigger === null) return;
    if (document.activeElement === document.body || document.activeElement === trigger) {
      (periodReconciliationErrorRef.current ?? periodReconciliationStatusRef.current)?.focus();
    }
    periodReconciliationTriggerRef.current = null;
  }, [isReconcilingPeriod, periodReconciliationError, periodReconciliationStatus, evidenceSummaries]);

  React.useEffect(() => {
    if (undoPreview === null && undoError === staleUndoMessage && !isUndoWorking) {
      undoReviewButtonRef.current?.focus();
    }
  }, [undoError, undoPreview, isUndoWorking]);

  React.useEffect(() => {
    if (preflight.requestId === undefined && preview === null && isWorking) {
      setIsWorking(false);
    }
  }, [isWorking, preflight.requestId, preview]);

  const previewTargetKind = preview?.target.kind;
  React.useEffect(() => {
    if (previewTargetKind === "unassigned") setupRef.current?.focus();
    if (previewTargetKind === "new-source-only") reviewHeadingRef.current?.focus();
  }, [previewTargetKind]);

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

  async function loadPreview(target: MortgageImportPreviewTarget): Promise<void> {
    const requestId = preflight.begin();
    let keepPreviewOpen = false;
    let wasCancelled = false;
    cancelledRequestIdRef.current = null;
    setPreview(null);
    setNewMappingPreviewId(null);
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
      setSetupError(null);
      setSetupErrorField(null);
      if (result.target.kind === "unassigned") {
        const currencies = [...new Set(result.documents.flatMap((document) =>
          document.parsedDocument.identityDisplay.currencyCode === null
            ? []
            : [document.parsedDocument.identityDisplay.currencyCode]
        ))];
        setSourceOnlyCurrencyCode(currencies.length === 1 ? currencies[0]! : "");
      }
      setScheduleMappingFields({});
      setScheduleMappingName("");
      setSelectedMappingCandidateKey(result.mappingCandidates?.[0] === undefined
        ? null
        : scheduleMappingCandidateKey(result.mappingCandidates[0]));
      setAcceptPartial(false);
      setAcknowledgeTermDifferences(false);
      setAcknowledgeUnavailableIdentity(false);
      setContinuityKind(null);
      setReplacedLoanId("");
      setReplacementEffectiveDateIso("");
      setRelatedLoanId("");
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

  async function applyScheduleMapping(candidate: MortgageImportMappingCandidate): Promise<void> {
    if (preview === null || isWorking) return;
    const fieldHeader = (field: ScheduleMappingField): string =>
      scheduleMappingFields[scheduleMappingFieldKey(candidate, field)] ?? "";
    const period = fieldHeader("period");
    const principal = fieldHeader("principal");
    const interest = fieldHeader("interest");
    const payment = fieldHeader("payment");
    const closingBalance = fieldHeader("closingBalance");
    const fee = fieldHeader("fee");
    const variantName = scheduleMappingName.trim();
    if (
      variantName === "" ||
      period === "" ||
      principal === "" ||
      interest === "" ||
      payment === "" ||
      closingBalance === ""
    ) {
      setError("Choose a layout name and a source column for each required schedule field.");
      return;
    }

    const mapping: MortgageScheduleHeaderMapping = {
      role: "schedule",
      periodGrouping: candidate.candidate.periodGrouping,
      sourceHeaders: candidate.candidate.sourceHeaders,
      fieldHeaders: {
        period,
        principal,
        interest,
        payment,
        closingBalance,
        ...(fee === "" ? {} : { fee }),
      },
    };
    setIsWorking(true);
    setError(null);
    setStatus(null);
    try {
      const mappedPreview = await window.budgetApi.mortgageImport.applyScheduleMapping({
        previewId: preview.previewId,
        sourceIndex: candidate.sourceIndex,
        variantName,
        mapping,
      });
      setPreview(mappedPreview);
      setNewMappingPreviewId(mappedPreview.previewId);
      setAcceptPartial(false);
      setAcknowledgeTermDifferences(false);
      setStatus("The layout was saved locally and the repayment schedule was previewed again.");
    } catch (failure: unknown) {
      const duplicateHeaderError =
        "Mortgage schedule mapping must assign each field to one unique source header.";
      setError(
        failure instanceof Error && failure.message.endsWith(duplicateHeaderError)
          ? `${duplicateHeaderError} Check your selections; if the file has duplicate column names, choose a file with unique column names.`
          : errorMessage(failure, "Unable to apply the repayment schedule layout.")
      );
    } finally {
      setIsWorking(false);
    }
  }

  async function chooseFiles(): Promise<void> {
    await loadPreview(loanId === undefined ? { kind: "unassigned" } : { kind: "existing", loanId });
  }

  async function reviewImportedLoan(): Promise<void> {
    if (preview === null || preview.target.kind !== "unassigned") return;
    const target = currentTarget();
    if (target === null) {
      if (sourceOnlyLabel.trim().length === 0 || sourceOnlyLabel.trim().length > 100) {
        setSetupError("Enter a name for this loan, up to 100 characters.");
        setSetupErrorField("label");
        loanLabelRef.current?.focus();
      } else {
        setSetupError("Enter a three-letter currency code, such as NOK or EUR.");
        setSetupErrorField("currencyCode");
        currencyCodeRef.current?.focus();
      }
      return;
    }
    const previewId = preview.previewId;
    setIsWorking(true);
    setSetupError(null);
    setSetupErrorField(null);
    try {
      const result = await window.budgetApi.mortgageImport.assignTarget({ previewId, target });
      if (!preflight.isCurrent(previewId)) {
        await window.budgetApi.mortgageImport.cancelPreview(result.previewId);
        return;
      }
      setPreview(result);
    } catch (failure: unknown) {
      if (preflight.isCurrent(previewId)) {
        setSetupError(errorMessage(failure, "Unable to prepare the loan. Choose the files again to retry."));
      }
    } finally {
      if (preflight.isCurrent(previewId)) setIsWorking(false);
    }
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
        acknowledgeTermDifferences,
        continuityDecision ?? undefined
      );
      const alreadyAccepted = accepted.id === preview.previousAcceptedVersionId ||
        evidenceSummaries.some((summary) => summary.id === accepted.id);
      let evidenceRefreshFailed = false;
      if (!alreadyAccepted) {
        onAccepted(accepted, isNewSourceOnlyTarget);
        try {
          const summaries = await window.budgetApi.mortgageImport.listEvidenceSummaries();
          onEvidenceSummariesChanged(summaries);
        } catch (failure: unknown) {
          evidenceRefreshFailed = true;
          setError(`Evidence was saved, but mortgage history could not be refreshed. Reload the Loans workspace before continuing. ${
            errorMessage(failure, "The refresh failed.")
          }`);
        }
      }
      setUndoStatus(null);
      setUndoError(null);
      setLocallyUndoneVersionId(null);
      if (preflight.isCurrent(preview.previewId)) {
        preflight.finish(preview.previewId, false);
      }
      if (isNewSourceOnlyTarget) {
        setIsOpen(evidenceRefreshFailed);
        setSourceOnlyLabel("");
        setSourceOnlyCurrencyCode("");
        setPropertyId("");
        setStatus(null);
      } else {
        setStatus(alreadyAccepted
          ? "Evidence was already accepted. No new version was created."
          : !accepted.isActive
            ? `Evidence version ${accepted.versionNumber} saved separately. The newer dated evidence remains active.`
          : `Evidence version ${accepted.versionNumber} saved. No actual balance was inferred.`);
      }
      setPreview(null);
      setAcceptPartial(false);
      setAcknowledgeTermDifferences(false);
      setAcknowledgeUnavailableIdentity(false);
      setContinuityKind(null);
      setReplacedLoanId("");
      setReplacementEffectiveDateIso("");
      setRelatedLoanId("");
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
  const continuityDecision: MortgageEvidenceContinuityDecision | null =
    continuityKind === "new-baseline"
      ? { kind: "new-baseline" }
      : continuityKind === "same-loan"
        ? { kind: "same-loan" }
        : continuityKind === "replacement" &&
            replacedLoanId !== "" &&
            replacementEffectiveDateIso !== ""
          ? {
              kind: "replacement",
              replacedLoanId,
              effectiveDateIso: replacementEffectiveDateIso,
            }
          : continuityKind === "additional-borrowing" && relatedLoanId !== ""
            ? { kind: "additional-borrowing", relatedLoanId }
            : null;
  const canAccept = preview !== null && preview.target.kind !== "unassigned" && (
    [
      "schedule-checks-passed",
      "details-checks-passed",
      "paired-schedule-checks-passed",
    ].includes(preview.reviewState) ||
    (preview.reviewState === "review-required" && acceptPartial)
  ) && (!hasTermDifferences || acknowledgeTermDifferences) &&
    (!preview.continuityDecisionRequired || continuityDecision !== null) &&
    (continuityKind !== "same-loan" || preview.refreshComparison?.status === "comparable");
  const availableRelatedLoans = relatedLoans.filter((loan) => loan.id !== loanId);
  const mappingCandidates = preview?.mappingCandidates ?? [];
  const expandSourceChecks = preview !== null && (
    activeEvidence === undefined ||
    preview.previousAcceptedVersionId === null ||
    preview.previewId === newMappingPreviewId ||
    !["schedule-checks-passed", "details-checks-passed", "paired-schedule-checks-passed"]
      .includes(preview.reviewState) ||
    (preview.validation !== null &&
      preview.validation.status !== activeEvidence.scheduleValidationStatus) ||
    preview.excludedSchedulePeriodKeys.length > 0 ||
    preview.missingSchedulePeriodKeys.length > 0 ||
    preview.unidentifiedScheduleRowCount > 0
  );
  const selectedMappingCandidate = mappingCandidates.find((candidate) =>
    scheduleMappingCandidateKey(candidate) === selectedMappingCandidateKey
  ) ?? mappingCandidates[0];
  const targetName = isNewSourceOnlyTarget ? "this new loan" : loanLabel ?? "this loan";
  const hasBlockingSourceConflict = preview?.reviewState === "identity-conflict" ||
    preview?.reviewState === "source-date-conflict";
  const isUnsupported = preview?.reviewState === "unsupported";
  const requiredReviewSteps: {
    readonly message: string;
    readonly target: "continuity" | "mapping" | "actions";
  }[] = [];
  if (preview?.reviewState === "identity-conflict") {
    requiredReviewSteps.push({
      message: "Cancel this review. Choose files for the selected loan, or select a different loan before importing.",
      target: "actions",
    });
  } else if (preview?.reviewState === "source-date-conflict") {
    requiredReviewSteps.push({
      message: "Cancel this review, then choose files with matching source dates.",
      target: "actions",
    });
  }
  if (preview?.reviewState === "unsupported" && mappingCandidates.length > 0) {
    requiredReviewSteps.push({
      message: "Next: map the repayment schedule columns.",
      target: "mapping",
    });
  }
  if (preview?.reviewState === "attachment-confirmation-required") {
    requiredReviewSteps.push({
      message: `Next: confirm that this evidence belongs to ${targetName}.`,
      target: "actions",
    });
  }
  if (
    preview?.reviewState === "identity-check-unavailable" &&
    preview.attachment?.status === "identity-check-unavailable"
  ) {
    requiredReviewSteps.push({
      message: "Next: review the source references and confirm the attachment.",
      target: "actions",
    });
  }
  if (preview?.reviewState === "review-required" && !acceptPartial) {
    requiredReviewSteps.push({
      message: "Next: review and accept only the validated scope.",
      target: "actions",
    });
  }
  if (!hasBlockingSourceConflict && !isUnsupported && hasTermDifferences && !acknowledgeTermDifferences) {
    requiredReviewSteps.push({
      message: "Next: review and acknowledge differences from saved loan terms.",
      target: "actions",
    });
  }
  if (!hasBlockingSourceConflict && !isUnsupported && preview?.continuityDecisionRequired && continuityDecision === null) {
    requiredReviewSteps.push({
      message: "Next: say whether this is an updated plan for the same loan or a new plan.",
      target: "continuity",
    });
  }
  const nextReviewStep = requiredReviewSteps[0];
  const nextReviewAction = nextReviewStep?.message ??
    (canAccept ? "Review the evidence details below, then accept the evidence." : null);
  const selectedMappingFields = selectedMappingCandidate === undefined
    ? undefined
    : {
        period: scheduleMappingFields[
          scheduleMappingFieldKey(selectedMappingCandidate, "period")
        ] ?? "",
        principal: scheduleMappingFields[
          scheduleMappingFieldKey(selectedMappingCandidate, "principal")
        ] ?? "",
        interest: scheduleMappingFields[
          scheduleMappingFieldKey(selectedMappingCandidate, "interest")
        ] ?? "",
        fee: scheduleMappingFields[
          scheduleMappingFieldKey(selectedMappingCandidate, "fee")
        ] ?? "",
        payment: scheduleMappingFields[
          scheduleMappingFieldKey(selectedMappingCandidate, "payment")
        ] ?? "",
        closingBalance: scheduleMappingFields[
          scheduleMappingFieldKey(selectedMappingCandidate, "closingBalance")
        ] ?? "",
      };
  const isScheduleMappingReady = selectedMappingFields !== undefined &&
    scheduleMappingName.trim() !== "" &&
    selectedMappingFields.period !== "" &&
    selectedMappingFields.principal !== "" &&
    selectedMappingFields.interest !== "" &&
    selectedMappingFields.payment !== "" &&
    selectedMappingFields.closingBalance !== "";
  const renderScheduleMappingField = ({
    field,
    label,
    description,
    required,
  }: (typeof scheduleMappingFieldDefinitions)[number]) => {
    if (selectedMappingCandidate === undefined) return null;
    const key = scheduleMappingFieldKey(selectedMappingCandidate, field);
    const selectedHeader = scheduleMappingFields[key] ?? "";
    const headers = selectedMappingCandidate.candidate.sourceHeaders;
    const matchingIndexes = headers.flatMap((header, index) => header === selectedHeader ? [index] : []);
    const sampleIndex = matchingIndexes.length === 1 ? matchingIndexes[0] : undefined;
    const sampleId = `mortgage-mapping-${preview?.previewId ?? ""}-${field}-sample`;
    return (
      <label key={field}>
        {label}
        <select
          aria-label={label}
          aria-describedby={`mortgage-mapping-${preview?.previewId ?? ""}-${field}-hint${
            selectedHeader === "" ? "" : ` ${sampleId}`
          }`}
          aria-required={required}
          value={scheduleMappingFields[key] ?? ""}
          onChange={(event) => {
            const value = event.currentTarget.value;
            setScheduleMappingFields((current) => ({
              ...current,
              [key]: value,
            }));
          }}
        >
          <option value="">Choose a column</option>
          {selectedMappingCandidate.candidate.sourceHeaders.map((header, index) => (
            <option key={`${index}:${header}`} value={header}>
              {header}
            </option>
          ))}
        </select>
        <span id={`mortgage-mapping-${preview?.previewId ?? ""}-${field}-hint`}>{description}</span>
        {selectedHeader !== "" && (
          <span id={sampleId}>
            {sampleIndex === undefined
              ? "More than one column has this name; check the source table."
              : `Sample for ${selectedHeader}: ${
                selectedMappingCandidate.candidate.sampleRows
                  .map((row) => row[sampleIndex] || "Empty")
                  .join("; ") || "No sample values"
              }`}
          </span>
        )}
      </label>
    );
  };
  const refreshRows = preview?.refreshComparison === null ||
    preview?.refreshComparison === undefined
    ? []
    : mortgageRefreshRows(preview.refreshComparison);
  const changedRefreshRows = refreshRows.filter((row) =>
    row.change !== "Unchanged" && row.change !== "Expired past window"
  );
  const changedPaymentRows = changedRefreshRows.filter((row) => row.change === "Changed");
  const expiredRefreshRows = refreshRows.filter((row) => row.change === "Expired past window");
  const unchangedRefreshRows = refreshRows.filter((row) => row.change === "Unchanged");
  const countRefreshPeriods = (change: string): number =>
    new Set(refreshRows.filter((row) => row.change === change).map((row) => row.period)).size;
  const changedPeriodCount = countRefreshPeriods("Changed");
  const unchangedPeriodCount = new Set(unchangedRefreshRows.map((row) => row.period)).size;
  const addedPeriodCount = countRefreshPeriods("Added future coverage");
  const expiredPeriodCount = countRefreshPeriods("Expired past window");
  const missingPeriodCount = countRefreshPeriods("Missing future coverage");
  const uncertainAnnualCount = countRefreshPeriods("Annual coverage unknown");
  const precisionChangeCount = countRefreshPeriods("Schedule precision changed");
  const refreshSummary = hasBlockingSourceConflict || isUnsupported || preview?.refreshComparison == null
    ? null
    : refreshRows.length === 0
      ? "No comparable schedule periods are available."
      : [
          changedPeriodCount > 0
            ? `${changedPeriodCount} schedule period${changedPeriodCount === 1 ? "" : "s"} changed`
            : null,
          unchangedPeriodCount > 0
            ? `${unchangedPeriodCount} unchanged period${unchangedPeriodCount === 1 ? "" : "s"}`
            : null,
          addedPeriodCount > 0
            ? `${addedPeriodCount} added future period${addedPeriodCount === 1 ? "" : "s"}`
            : null,
          expiredPeriodCount > 0
            ? `${expiredPeriodCount} expired past period${expiredPeriodCount === 1 ? "" : "s"}`
            : null,
          missingPeriodCount > 0
            ? `${missingPeriodCount} missing future period${missingPeriodCount === 1 ? "" : "s"}`
            : null,
          uncertainAnnualCount > 0
            ? `${uncertainAnnualCount} annual coverage period${uncertainAnnualCount === 1 ? "" : "s"} unknown`
            : null,
          precisionChangeCount > 0
            ? `${precisionChangeCount} schedule precision change${precisionChangeCount === 1 ? "" : "s"}`
            : null,
        ].filter((part): part is string => part !== null).join("; ");
  const hasUnidentifiedSourceCurrency = preview?.documents.some((document) =>
    document.parsedDocument.identityDisplay.currencyCode === null
  ) ?? false;
  let currencyBasisMessage: string | null = null;
  if (preview !== null && hasUnidentifiedSourceCurrency) {
    if (preview.target.kind === "new-source-only") {
      currencyBasisMessage = `Source currency is not identified in one or more pages; figures are displayed using ${
        preview.target.currencyCode
      }, selected for this loan. Source evidence remains currency-unknown where omitted.`;
    } else if (preview.attachment?.status === "confirmed" && loanCurrencyCode !== undefined) {
      currencyBasisMessage = `Source currency is not identified in one or more pages; figures are displayed using ${
        loanCurrencyCode
      }, the saved loan currency you confirmed. Source evidence remains currency-unknown where omitted.`;
    }
  }
  const confirmAttachmentLabel = isNewSourceOnlyTarget
    ? `Confirm files for ${sourceOnlyLabel}`
    : preview?.target.kind === "existing" &&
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
  const reviewNextStepHref = nextReviewStep?.target === "continuity"
    ? `#mortgage-refresh-comparison-${preview?.previewId ?? ""}`
    : nextReviewStep?.target === "mapping"
      ? `#mortgage-layout-mapping-${preview?.previewId ?? ""}`
      : `#mortgage-import-actions-${preview?.previewId ?? ""}`;
  const reviewActions = preview === null ? null : (
    <section className={isNewSourceOnlyTarget ? "loan-import-decision" : undefined}>
      {isNewSourceOnlyTarget && (
        <>
          <h6>{preview.reviewState === "attachment-confirmation-required"
            ? "Check this is the right loan" : "Finish importing"}</h6>
          {preview.reviewState === "attachment-confirmation-required" ? (
            <p>Confirm these files belong to {sourceOnlyLabel} before creating the loan.</p>
          ) : !["schedule-checks-passed", "details-checks-passed", "paired-schedule-checks-passed", "review-required"]
            .includes(preview.reviewState) && <p role="status">{reviewStateMessage(preview.reviewState)}</p>}
          {attachmentMessage(preview.attachment, preview.target) !== null && (
            <p ref={attachmentStatusRef} role="status" tabIndex={-1}>
              {preview.attachment?.status === "confirmed" || preview.attachment?.status === "verified"
                ? `Files confirmed for ${sourceOnlyLabel}.`
                : attachmentMessage(preview.attachment, preview.target)}
            </p>
          )}
        </>
      )}
      {preview.reviewState === "attachment-confirmation-required" && (
        <button
          className={isNewSourceOnlyTarget ? "action-secondary" : undefined}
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
            disabled={isWorking}
            onChange={(event) => setAcceptPartial(event.currentTarget.checked)}
            type="checkbox"
          />
          {isNewSourceOnlyTarget
            ? "Import only the verified figures; leave the rest unknown."
            : "Accept only the listed validated periods and details; excluded or missing periods remain unknown."}
        </label>
      )}
      {hasTermDifferences && (
        <label className="loan-mortgage-import-acknowledgement">
          <input
            checked={acknowledgeTermDifferences}
            disabled={isWorking}
            onChange={(event) => setAcknowledgeTermDifferences(event.currentTarget.checked)}
            type="checkbox"
          />
          I reviewed the source differences. Saved loan terms and actual balances remain unchanged.
        </label>
      )}
      {isNewSourceOnlyTarget && (
        <p>
          Creates this loan with the verified bank figures.
          No transactions or actual balance are added; missing loan terms stay unknown.
        </p>
      )}
      <div
        id={`mortgage-import-actions-${preview.previewId}`}
        className="loan-mortgage-import-actions"
        role="group"
        aria-label="Mortgage evidence review actions"
        tabIndex={-1}
      >
        <button disabled={isWorking || !canAccept} onClick={() => void acceptEvidence()} type="button">
          {isWorking ? "Saving evidence..." : isNewSourceOnlyTarget ? "Import loan" : "Accept mortgage evidence"}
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
      {isNewSourceOnlyTarget && (
        <p className="loan-import-figure-context">
          Undo keeps the loan and later manual entries. Without a previous version, no bank plan remains active.
        </p>
      )}
    </section>
  );

  return (
    <div className="loan-mortgage-import">
      {hasEvidenceHistory && (
        <section
          className="loan-mortgage-evidence-undo"
          aria-label={`Mortgage evidence for ${loanLabel ?? sourceOnlyLabel}`}
        >
          {activeEvidence === undefined ? (
            <p role="status">{undoStatus ?? "No active bank plan is selected."}</p>
          ) : (
            <>
              {periodReconciliationStatus !== null &&
                periodReconciliationStatus.sourceVersionId === activeEvidence.id &&
                !activeEvidence.invalidatedSchedulePeriodKeys.includes(periodReconciliationStatus.schedulePeriodKey) &&
                !activeEvidence.retiredSchedulePeriodKeys.includes(periodReconciliationStatus.schedulePeriodKey) && (
                  <p ref={periodReconciliationStatusRef} role="status" tabIndex={-1}>
                    Bank period {periodReconciliationStatus.schedulePeriodKey} is available for payment review.
                    {" "}No payment was confirmed.
                  </p>
                )}
              {periodReconciliationError !== null && (
                <p ref={periodReconciliationErrorRef} role="alert" tabIndex={-1}>
                  {periodReconciliationError}
                </p>
              )}
              {activeEvidence.invalidatedSchedulePeriodKeys.length > 0 && (
                <section aria-label="Mortgage periods needing reconciliation">
                  <h5>Mortgage periods affected by recorded changes</h5>
                  <p>
                    Review refreshed bank evidence for each affected period before using it for payment review.
                    This confirms the plan period only; it does not confirm a payment.
                  </p>
                  <ul>
                    {activeEvidence.invalidatedSchedulePeriodKeys.map((schedulePeriodKey) => {
                      const candidate = activeEvidence.reconciliationCandidates.find((entry) =>
                        entry.schedulePeriodKey === schedulePeriodKey
                      );
                      return (
                        <li key={schedulePeriodKey}>
                          <p>Bank period {schedulePeriodKey} needs review.</p>
                          {candidate === undefined ? (
                            <p>This period cannot currently be confirmed. Review the loan change and bank evidence.</p>
                          ) : (
                            <button
                              type="button"
                              disabled={isReconcilingPeriod}
                              onClick={(event) => void reconcileSchedulePeriod(candidate, event.currentTarget)}
                            >
                              Confirm reviewed period {schedulePeriodKey}
                            </button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </section>
              )}
              {activeEvidence.retiredSchedulePeriodKeys.length > 0 && (
                <section aria-label="Retired mortgage periods">
                  <h5>Retired bank periods</h5>
                  <p>
                    These periods follow a recorded loan closure or replacement and are not active
                    obligations: {activeEvidence.retiredSchedulePeriodKeys.join(", ")}.
                    Recorded payments and bank evidence are preserved.
                  </p>
                </section>
              )}
              {undoStatus !== null && <p role="status">{undoStatus}</p>}
              {undoPreview === null ? (
                <button
                    ref={undoReviewButtonRef}
                    type="button"
                    disabled={isUndoWorking}
                    onClick={() => void reviewEvidenceUndo()}
                >
                    Review mortgage evidence undo
                </button>
              ) : (
                <section
                    className="loan-mortgage-evidence-undo-review"
                    role="region"
                    aria-label="Mortgage evidence undo review"
                    aria-busy={isUndoWorking}
                >
                    <h5>Review mortgage evidence undo</h5>
                    {undoPreview.conflicts.length > 0 && (
                      <section className="loan-mortgage-evidence-undo-summary" aria-label="Undo conflicts">
                        <p role="status">
                          <strong>Undo is blocked.</strong> Undo cannot continue while any conflict remains.
                        </p>
                        <ul>
                          {undoPreview.conflicts.map((conflict) => (
                            <li key={conflict.kind === "loan-change"
                              ? conflict.eventId
                              : conflict.kind === "dependent-replacement" ? conflict.loanId : conflict.kind}>
                              {conflict.kind === "loan-change"
                                ? `Later loan change effective ${conflict.effectiveDateIso}.`
                                : conflict.kind === "predecessor-invalid"
                                  ? `Previous evidence needs review for periods: ${conflict.periodKeys.join(", ")}.`
                                  : `A later replacement depends on this loan: ${
                                    relatedLoans.find((loan) => loan.id === conflict.loanId)?.label ?? "another loan"
                                  }. In Loans, select that loan, then review and undo its replacement evidence first, including later refreshes if needed. Return here and review this undo again.`}
                            </li>
                          ))}
                        </ul>
                        {undoPreview.conflicts.some((conflict) => conflict.kind === "loan-change") && (
                          <>
                            <p>
                              Keep valid loan changes. Correct a loan-change record only if it is inaccurate.
                              After a correction, review undo again. A correction does not guarantee that undo
                              will be safe.
                            </p>
                            <a href={`#loan-changes-${loanId}`}>Review recorded loan changes</a>
                          </>
                        )}
                        {undoPreview.conflicts.some((conflict) => conflict.kind === "predecessor-invalid") && (
                          <p>
                            The previous evidence cannot be restored safely. Cancel this review and check the
                            listed periods against your earlier bank plan. Keep the current evidence selected
                            if the conflict remains unresolved.
                          </p>
                        )}
                        <p>No changes are made unless you confirm. Cancel to keep the current evidence selected.</p>
                        <details className="loan-mortgage-undo-details">
                          <summary>What stays unchanged if I cancel?</summary>
                          <p>
                            Cancel to keep the current evidence selected. The loan, actual balances, booked
                            transactions, account checkpoints and recorded loan changes will remain unchanged.
                          </p>
                        </details>
                      </section>
                    )}
                    <div
                      className="loan-mortgage-evidence-undo-summary"
                      role="region"
                      aria-label="Undo outcome summary"
                    >
                      {undoPreview.conflicts.length === 0 && (
                        <>
                          <p>
                            If confirmed: Evidence version {activeEvidence.versionNumber} will no longer be selected.
                          </p>
                          {undoPreview.restoredVersionId === null ? (
                            <p>No active bank plan will remain.</p>
                          ) : restoredEvidence === undefined ? (
                            <p>A prior accepted evidence version will be selected again.</p>
                          ) : (
                            <p>Evidence version {restoredEvidence.versionNumber} will be selected again.</p>
                          )}
                        </>
                      )}
                      <p>
                        Undo changes which bank evidence is selected. The loan, its terms, actual balances,
                        booked transactions, account checkpoints and recorded loan changes stay unchanged.
                      </p>
                      {undoPreview.linkedPayments.length > 0 && (
                        <p>
                          {undoPreview.linkedPayments.length} linked payment{
                            undoPreview.linkedPayments.length === 1 ? "" : "s"
                          } will need review after undo.
                        </p>
                      )}
                      <p role="status">
                        Bank repayment plans are not included in the household forecast, so upcoming payments may not appear there.
                      </p>
                      <details className="loan-mortgage-undo-details">
                        <summary>Detailed undo impact</summary>
                        <p>
                          {actualBalanceCount === 0
                            ? "No actual balance entries will be changed; repayment plans remain projections."
                            : `${actualBalanceCount} actual balance ${
                              actualBalanceCount === 1 ? "entry" : "entries"
                            } will remain unchanged.`}
                        </p>
                        {undoPreview.linkedPayments.length === 0 && (
                          <p>No active linked payments are recorded for this loan.</p>
                        )}
                        <p>
                          Protected records in the household: {
                            undoPreview.protectedRecordCounts.bookedTransactions
                          } booked transaction{
                            undoPreview.protectedRecordCounts.bookedTransactions === 1 ? "" : "s"
                          } and {
                            undoPreview.protectedRecordCounts.accountCheckpoints
                          } account checkpoint{
                            undoPreview.protectedRecordCounts.accountCheckpoints === 1 ? "" : "s"
                          }.
                        </p>
                        <p>
                          Evidence roles in scope: {undoPreview.documentRoles.length === 0
                            ? "none"
                            : undoPreview.documentRoles.join(", ")}.
                        </p>
                        <p>
                          Schedule periods in scope: {undoPreview.schedulePeriodKeys.length === 0
                            ? "none"
                            : undoPreview.schedulePeriodKeys.join(", ")}.
                        </p>
                        {undoPreview.linkedPayments.length > 0 && (
                          <>
                            <p>These linked payments need review after undo:</p>
                            <ul>
                              {undoPreview.linkedPayments.map((payment) => (
                                <li key={payment.decisionId}>
                                  Bank period starting {payment.periodStartIso} (ends before{" "}
                                  {payment.periodEndExclusiveIso}), account {payment.accountName}:{" "}
                                  {payment.bookedTransaction === null
                                    ? "booked transaction no longer available"
                                    : `${payment.bookedTransaction.bookedAtIso}, ${
                                      payment.bookedTransaction.merchantRaw
                                    }, ${formatEvidenceAmount(
                                      payment.bookedTransaction.amountMinor, payment.bookedTransaction.currencyCode
                                    )}`}
                                  {payment.reversal !== null && (
                                    <>
                                      {" "}Explicit reversal: {payment.reversal.bookedTransaction === null
                                        ? "booked credit no longer available"
                                        : `${payment.reversal.bookedTransaction.bookedAtIso}, ${
                                          payment.reversal.bookedTransaction.merchantRaw
                                        }, ${formatEvidenceAmount(
                                          payment.reversal.bookedTransaction.amountMinor,
                                          payment.reversal.bookedTransaction.currencyCode
                                        )}`}
                                    </>)}
                                </li>
                              ))}
                            </ul>
                          </>
                        )}
                      </details>
                    </div>
                    {undoError !== null && <p role="alert">{undoError}</p>}
                    <div className="loan-mortgage-evidence-undo-actions">
                      <button
                        type="button"
                        className={undoPreview.conflicts.length > 0 && !isUndoWorking ? "undo-blocked" : undefined}
                        disabled={isUndoWorking || undoPreview.conflicts.length > 0}
                        onClick={() => void confirmEvidenceUndo()}
                      >
                        Confirm mortgage evidence undo
                      </button>
                      <button
                        type="button"
                        className="action-secondary"
                        disabled={isUndoWorking}
                        onClick={() => void cancelEvidenceUndo()}
                      >
                        Cancel undo review
                      </button>
                    </div>
                </section>
              )}
            </>
          )}
          {undoPaymentReviewError !== null && (
            <div role="alert">
              <p>Unable to check payments needing review after undo. {undoPaymentReviewError}</p>
              <button type="button" onClick={() => setUndoPaymentReviewRevision((current) => current + 1)}>
                Retry payment review check
              </button>
            </div>
          )}
          {undoReviewPayments.length > 0 && (
            <div role="region" aria-label="Payments to review after undo">
              <h5>Payments to review after undo</h5>
              <p>These links may need review. Find the payments again to check their current status.</p>
              <ul>
                {undoReviewPayments.map((payment) => (
                  <li key={payment.decisionId}>
                    {payment.bookedTransaction === null
                      ? "Booked transaction unavailable"
                      : `${formatReportingDate(payment.bookedTransaction.bookedAtIso.slice(0, 10))}: ${
                        payment.bookedTransaction.merchantRaw
                      }, ${formatEvidenceAmount(
                        payment.bookedTransaction.amountMinor, payment.bookedTransaction.currencyCode
                      )}`}
                    {" "}({payment.accountName}; bank period {formatReportingDate(payment.periodStartIso)})
                  </li>
                ))}
              </ul>
              {[...new Map(undoReviewPayments.map((payment) => [
                payment.accountId, payment.accountName,
              ])).entries()].map(([accountId, accountName]) => (
                <button
                  key={accountId}
                  type="button"
                  disabled={isUndoWorking}
                  onClick={() => setUndoPaymentReviewRequest({
                    accountId,
                    requestId: ++undoPaymentReviewRequestId.current,
                  })}
                >
                  Review payments in {accountName}
                </button>
              ))}
            </div>
          )}
          {undoPreview === null && undoError !== null && <p role="alert">{undoError}</p>}
        </section>
      )}
      {loanId !== undefined && (
        <MortgagePaymentReview key={`${loanId}:${activeEvidence?.id ?? "none"}`} loanId={loanId}
          onPaymentChanged={() => {
            onMortgageDataChanged();
            setUndoPaymentReviewRevision((current) => current + 1);
          }}
          openRequestId={openPaymentReviewRequestId ?? null}
          accountReviewRequest={undoPaymentReviewRequest}
          onAccountReviewRequestHandled={(requestId) => setUndoPaymentReviewRequest((request) =>
            request?.requestId === requestId ? null : request
          )}
          {...(onPaymentReviewRequestHandled === undefined
            ? {}
            : { onOpenRequestHandled: onPaymentReviewRequestHandled })} />
      )}
      {!isOpen ? (
        <button
          type="button"
          disabled={isWorking}
          onClick={() => setIsOpen(true)}
        >
          {isNewSourceOnlyTarget ? "Import loan from file" : "Import mortgage evidence"}
        </button>
      ) : (
        <div
          className="loan-mortgage-import-panel"
          role="region"
          aria-label={isNewSourceOnlyTarget ? "Import loan from file" : `Mortgage evidence import for ${targetName}`}
        >
          {!(isNewSourceOnlyTarget && preview?.target.kind === "new-source-only") && (
            <h5>{isNewSourceOnlyTarget ? "Import loan from file" : "Import mortgage evidence"}</h5>
          )}
          {preview?.target.kind === "unassigned" && (
            <fieldset className="loan-create-group" ref={setupRef} tabIndex={-1} disabled={isWorking}>
              <legend>Name your loan</legend>
              <MortgageSelectedFiles preview={preview} disabled={isWorking} onChooseFiles={() => void chooseFiles()} />
              <p className="loan-import-introduction">
                {preview.documents.length === 0
                  ? "The file needs a repayment-column mapping, which you can review next."
                  : `Found ${preview.documents.map((document) =>
                    document.role === "details" ? "loan details" : "a repayment plan").join(" and ")}.`}
                {" "}Nothing has been saved. Give this loan a name, then review the imported figures.
              </p>
              <div className="loan-create-fields">
                <div className="loan-field">
                  <label htmlFor="mortgage-import-source-only-label">Loan label</label>
                  <input
                    id="mortgage-import-source-only-label"
                    ref={loanLabelRef}
                    aria-required="true"
                    aria-invalid={setupErrorField === "label" || undefined}
                    aria-describedby={setupErrorField === "label" ? "mortgage-import-setup-error" : undefined}
                    maxLength={100}
                    onChange={(event) => setSourceOnlyLabel(event.currentTarget.value)}
                    value={sourceOnlyLabel}
                  />
                </div>
                <div className="loan-field">
                  <label htmlFor="mortgage-import-source-only-currency">Currency code</label>
                  <input
                    id="mortgage-import-source-only-currency"
                    ref={currencyCodeRef}
                    aria-required="true"
                    aria-invalid={setupErrorField === "currencyCode" || undefined}
                    aria-describedby={setupErrorField === "currencyCode"
                      ? "mortgage-import-currency-help mortgage-import-setup-error"
                      : "mortgage-import-currency-help"}
                    maxLength={3}
                    onChange={(event) => setSourceOnlyCurrencyCode(
                      event.currentTarget.value.toUpperCase()
                    )}
                    required
                    value={sourceOnlyCurrencyCode}
                  />
                  <p className="loan-required-note" id="mortgage-import-currency-help">
                    {preview.documents.some((document) => document.parsedDocument.identityDisplay.currencyCode !== null)
                      ? "Read from the file. Check it before continuing."
                      : "Not identified in the file. Enter a three-letter code, such as NOK or EUR; we will not assume one."}
                  </p>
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
                You do not need to enter financial figures. Missing loan terms and actual balances stay unknown.
              </p>
              {setupError !== null && <p className="loan-form-errors" id="mortgage-import-setup-error" role="alert">{setupError}</p>}
              <div className="loan-import-setup-actions">
                <button type="button" onClick={() => void reviewImportedLoan()}>
                  {isWorking ? "Preparing review..." : "Review imported loan"}
                </button>
                <button className="action-secondary" type="button" onClick={() => void cancelImport()}>
                  Cancel import
                </button>
              </div>
            </fieldset>
          )}
          {preview === null ? (
            <>
              <p className="loan-required-note">
                {isNewSourceOnlyTarget
                  ? "Choose saved Rogaland loan-details or repayment-plan HTML files, or both. We will read the figures for you to review before anything is saved. PDF and CSV loan files are not supported here."
                  : "Choose saved Rogaland loan-details and/or repayment-plan HTML files. One supported page can be reviewed as partial evidence. PDF and CSV files are not supported here."}
              </p>
              <button
                disabled={isWorking}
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
          ) : preview.target.kind === "unassigned" ? null : (
            <div
              role="region"
              className={`loan-mortgage-import-preview${isNewSourceOnlyTarget ? " is-new-loan" : ""}`}
              aria-label={`Mortgage evidence preview for ${loanLabel ?? sourceOnlyLabel}`}
            >
              {isNewSourceOnlyTarget ? (
                <>
                  <h5 ref={reviewHeadingRef} tabIndex={-1}>Review {sourceOnlyLabel}</h5>
                  <MortgageSelectedFiles preview={preview} disabled={isWorking} onChooseFiles={() => void chooseFiles()} />
                  <MortgageNewLoanOverview preview={preview} />
                </>
              ) : <h6>Mortgage evidence preview</h6>}
              {!isNewSourceOnlyTarget && <section
                className="loan-mortgage-review-summary"
                aria-label="Mortgage evidence review summary"
              >
                <h6>Review before accepting</h6>
                <p
                  className="loan-mortgage-import-status"
                  role={preview.reviewState === "invalid" ||
                    preview.reviewState === "identity-conflict"
                    ? "alert"
                    : "status"}
                >
                  {preview.reviewState === "unsupported" && mappingCandidates.length > 0
                    ? "This repayment schedule uses an unfamiliar layout. Map its columns before reviewing the evidence."
                    : reviewStateMessage(preview.reviewState)}
                </p>
                {isUnsupported && mappingCandidates.length === 0 && (
                  <p className="loan-mortgage-import-note">
                    If the page loads information interactively, load or expand the details in your bank session,
                    save the page again, and select the new file. The format may not be supported.
                  </p>
                )}
                <p className="loan-mortgage-import-note">{sourceDateMessage(preview)}</p>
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
                {refreshSummary !== null && (
                  <p className="loan-mortgage-review-counts">{refreshSummary}</p>
                )}
                {preview.documents.some((document) => document.role === "schedule") && (
                  <p className="loan-mortgage-forecast-note">
                    The household forecast does not include bank repayment plans, so it may not show these payments.
                  </p>
                )}
                {nextReviewAction !== null && (
                  <p className="loan-mortgage-review-next-step" role="status">
                    {nextReviewAction}
                  </p>
                )}
                {hasBlockingSourceConflict && (
                  <button
                    className="action-secondary"
                    disabled={isWorking}
                    onClick={() => void cancelImport()}
                    type="button"
                  >
                    Cancel review and return to file selection
                  </button>
                )}
                {!hasBlockingSourceConflict && !isUnsupported && activeEvidence?.sourceAsOfDateIso != null &&
                  (preview.sourceAsOfDateIso === null ||
                    preview.sourceAsOfDateIso < activeEvidence.sourceAsOfDateIso) && (
                  <p className="loan-mortgage-import-note">
                    This evidence will be saved separately; the newer dated evidence will remain active.
                  </p>
                )}
                <p>
                  Acceptance saves bank figures as evidence; manual loan terms and actual balances
                  remain unchanged.
                </p>
                <details className="loan-mortgage-import-metadata">
                  <summary>Show import time</summary>
                  <p>Import time: {preview.importedAtIso}.</p>
                </details>
                <a
                  className="loan-mortgage-import-review-link"
                  href={reviewNextStepHref}
                >
                  {nextReviewStep?.target === "continuity"
                    ? "See what changed"
                    : nextReviewStep?.target === "mapping"
                      ? "Jump to column mapping"
                      : "Jump to review actions"}
                </a>
              </section>}
              {selectedMappingCandidate !== undefined && (
                <section
                  className="loan-mortgage-layout-mapping"
                  aria-label="Mortgage schedule layout mapping"
                  id={`mortgage-layout-mapping-${preview.previewId}`}
                  tabIndex={-1}
                >
                  <h6>Help the app read this schedule</h6>
                  <p className="loan-mortgage-import-note">
                    Use the sample rows to match each field with the column that contains it.
                  </p>
                  {mappingCandidates.length > 1 && (
                    <label>
                      Schedule table
                      <select
                        aria-label="Schedule table"
                        value={scheduleMappingCandidateKey(selectedMappingCandidate)}
                        onChange={(event) => setSelectedMappingCandidateKey(
                          event.currentTarget.value
                        )}
                      >
                        {mappingCandidates.map((candidate) => (
                          <option
                            key={scheduleMappingCandidateKey(candidate)}
                            value={scheduleMappingCandidateKey(candidate)}
                          >
                            Table {candidate.candidate.tableIndex + 1} (
                            {candidate.candidate.recordCount} rows)
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <p className="loan-mortgage-import-note">
                    {selectedMappingCandidate.candidate.recordCount} schedule rows found in table{" "}
                    {selectedMappingCandidate.candidate.tableIndex + 1}.
                  </p>
                  <div className="loan-mortgage-mapping-sample-details">
                    <strong>Sample rows</strong>
                    <p className="loan-mortgage-import-note">Scroll sideways to see all columns when needed.</p>
                    <div
                      className="loan-mortgage-mapping-sample"
                      role="region"
                      aria-label="Scroll source table sample"
                      tabIndex={0}
                    >
                      <table aria-label="Source table sample">
                        <thead>
                          <tr>
                            {selectedMappingCandidate.candidate.sourceHeaders.map((header, index) => (
                              <th key={`${index}:${header}`} scope="col">{header}</th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {selectedMappingCandidate.candidate.sampleRows.map((row, rowIndex) => (
                            <tr key={rowIndex}>
                              {row.map((value, cellIndex) => <td key={cellIndex}>{value}</td>)}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                  <label>
                    Layout name (required)
                    <input
                      aria-required="true"
                      maxLength={100}
                      required
                      value={scheduleMappingName}
                      onChange={(event) => setScheduleMappingName(event.currentTarget.value)}
                    />
                  </label>
                  <p className="loan-mortgage-import-note">
                    Name this layout so you can recognize the format next time.
                  </p>
                  <fieldset className="loan-mortgage-layout-mapping-fields">
                    <legend>Required columns</legend>
                    {scheduleMappingFieldDefinitions
                      .filter(({ required }) => required)
                      .map(renderScheduleMappingField)}
                  </fieldset>
                  <details className="loan-mortgage-optional-mapping">
                    <summary>Add an optional fee column</summary>
                    {scheduleMappingFieldDefinitions
                      .filter(({ required }) => !required)
                      .map(renderScheduleMappingField)}
                  </details>
                  <button
                    disabled={isWorking || !isScheduleMappingReady}
                    onClick={() => void applyScheduleMapping(selectedMappingCandidate)}
                    type="button"
                  >
                    {isWorking ? "Checking mapped schedule..." : "Preview mapped schedule"}
                  </button>
                </section>
              )}
              {isNewSourceOnlyTarget && reviewActions}
              {!isNewSourceOnlyTarget && currencyBasisMessage !== null && (
                <p className="loan-mortgage-import-note" role="status">
                  {currencyBasisMessage}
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
              <details
                className="loan-mortgage-source-review"
                aria-label="Source details and checks"
                open={expandSourceChecks}
              >
                <summary role="button">View source details and checks</summary>
                {isNewSourceOnlyTarget && (
                  <div className="loan-mortgage-import-metadata">
                    <p>{sourceDateMessage(preview)}</p>
                    <p>Import time: {preview.importedAtIso}.</p>
                    {currencyBasisMessage !== null && <p>{currencyBasisMessage}</p>}
                  </div>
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
                  expandCheckpoints={expandSourceChecks}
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
                <div className="loan-mortgage-import-note">
                  <p role="status">
                    Schedule consistency: {preview.validation.status}.
                    {preview.validation.issues.length > 0 &&
                      ` ${new Set(preview.validation.issues.map((issue) => issue.rowIndex)).size} source rows need review.`}
                  </p>
                  {preview.validation.issues.length > 0 && (
                    <ul>
                      {[...new Set(preview.validation.issues.map((issue) => issue.code))].map((code) => (
                        <li key={code}>{scheduleIssueDescriptions[code]}.</li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
              {preview.validation !== null &&
                preview.documents.some((document) => document.role === "schedule") && (
                  <section
                    className="loan-mortgage-accepted-scope"
                    aria-label="Accepted schedule scope"
                  >
                    <h6>Accepted schedule scope</h6>
                    <p>
                      Periods eligible for acceptance: {
                        preview.acceptedSchedulePeriodKeys.length === 0
                          ? "none"
                          : preview.acceptedSchedulePeriodKeys.join(", ")
                      }.
                    </p>
                    <p>
                      Excluded source periods: {
                        preview.excludedSchedulePeriodKeys.length === 0
                          ? "none"
                          : preview.excludedSchedulePeriodKeys.join(", ")
                      }.
                    </p>
                    {preview.missingSchedulePeriodKeys.length > 0 && (
                      <p>
                        Missing periods: {preview.missingSchedulePeriodKeys.join(", ")}.
                        Missing periods are not treated as zero payments.
                      </p>
                    )}
                    {preview.unidentifiedScheduleRowCount > 0 && (
                      <p>
                        {preview.unidentifiedScheduleRowCount} source rows have no reliable period
                        and are excluded from accepted scope.
                      </p>
                    )}
                  </section>
                )}
                <p className="loan-mortgage-import-note">
                  {preview.payoffConsistency.status === "mismatch"
                    ? "The projected closing balance in the bank-stated payoff month is nonzero. Review the source evidence before accepting."
                    : preview.payoffConsistency.status === "consistent"
                      ? "The projected closing balance in the bank-stated payoff month is zero. This does not confirm payment."
                      : "Payoff-date comparison is unverified: the available evidence does not establish a comparable monthly closing balance."}
                </p>
              </details>
              {!isUnsupported && preview.refreshComparison !== null && (
                <section
                  id={`mortgage-refresh-comparison-${preview.previewId}`}
                  className="loan-mortgage-refresh-comparison"
                  aria-label="Mortgage refresh comparison"
                >
                  <h6>Mortgage refresh comparison</h6>
                  <p role="status">
                    {hasBlockingSourceConflict
                      ? "Comparison is unavailable until the source conflict is resolved."
                      : mortgageRefreshMessage(preview.refreshComparison)}
                  </p>
                  {!hasBlockingSourceConflict &&
                    ((preview.refreshComparison.detailChanges?.length ?? 0) > 0 || changedPaymentRows.length > 0) && (
                    <div role="region" aria-label="Key changes">
                      <h6>Key changes</h6>
                      <ul>
                        {preview.refreshComparison.detailChanges?.map((change) => (
                          <li key={change.field}>{mortgageRefreshDetailText(change)}</li>
                        ))}
                        {changedPaymentRows.slice(0, 1).flatMap((row) =>
                          row.details.split("; ").map((detail) => (
                            <li key={`${row.period}:${detail}`}>{row.period}: {detail}</li>
                          ))
                        )}
                      </ul>
                      {changedPaymentRows.length > 1 && (
                        <p>See all {changedPaymentRows.length} changed periods below.</p>
                      )}
                    </div>
                  )}
                  {preview.refreshComparison.detailChanges !== undefined && (
                    <details className="loan-mortgage-comparison-details">
                      <summary>View changed loan details</summary>
                      <ul>
                        {preview.refreshComparison.detailChanges.map((change) => (
                          <li key={change.field}>
                            {mortgageRefreshDetailText(change)}
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                  {changedRefreshRows.length > 0 && (
                    <details className="loan-mortgage-comparison-details">
                      <summary>View changed schedule periods</summary>
                      <MortgageRefreshPeriodTable
                        rows={changedRefreshRows}
                        label="Mortgage refresh periods"
                      />
                    </details>
                  )}
                  {expiredRefreshRows.length > 0 && (
                    <details className="loan-mortgage-unchanged-periods">
                      <summary>
                        Show {expiredPeriodCount} expired past period{
                          expiredPeriodCount === 1 ? "" : "s"
                        }
                      </summary>
                      <MortgageRefreshPeriodTable
                        rows={expiredRefreshRows}
                        label="Expired mortgage periods"
                      />
                    </details>
                  )}
                  {unchangedRefreshRows.length > 0 && (
                    <details className="loan-mortgage-unchanged-periods">
                      <summary>
                        Show {unchangedPeriodCount} unchanged period{
                          unchangedPeriodCount === 1 ? "" : "s"
                        }
                      </summary>
                      <MortgageRefreshPeriodTable
                        rows={unchangedRefreshRows}
                        label="Unchanged mortgage periods"
                      />
                    </details>
                  )}
                  {!hasBlockingSourceConflict && refreshRows.length === 0 && (
                    <p className="loan-mortgage-import-note">
                      No comparable schedule periods were found.
                    </p>
                  )}
                </section>
              )}
              {!isUnsupported && preview.continuityDecisionRequired && (
                <fieldset
                  id={`mortgage-continuity-decision-${preview.previewId}`}
                  className="loan-mortgage-continuity-decision"
                  disabled={isWorking || hasBlockingSourceConflict}
                >
                  <legend>How does this bank plan relate to this loan?</legend>
                  <p className="loan-mortgage-import-note">
                    An updated plan stays connected to the existing plan history. A new history starts
                    a separate chain for this loan. Earlier evidence is kept in either case.
                  </p>
                  <label>
                    <input
                      checked={continuityKind === "same-loan"}
                      disabled={isWorking || preview.refreshComparison?.status !== "comparable"}
                      name={`mortgage-continuity-${preview.previewId}`}
                      onChange={() => setContinuityKind("same-loan")}
                      type="radio"
                    />
                    This updates the existing plan for this loan
                  </label>
                  <label>
                    <input
                      checked={continuityKind === "new-baseline"}
                      disabled={isWorking}
                      name={`mortgage-continuity-${preview.previewId}`}
                      onChange={() => setContinuityKind("new-baseline")}
                      type="radio"
                    />
                    Start a new plan history for this loan
                  </label>
                  <label>
                    <input
                      checked={continuityKind === "replacement"}
                      aria-describedby={`mortgage-replacement-hint-${preview.previewId}`}
                      disabled={isWorking || availableRelatedLoans.length === 0}
                      name={`mortgage-continuity-${preview.previewId}`}
                      onChange={() => setContinuityKind("replacement")}
                      type="radio"
                    />
                    Replacement loan
                  </label>
                  <p id={`mortgage-replacement-hint-${preview.previewId}`} className="loan-mortgage-import-note">
                    This loan replaces another existing loan; choose which one and when.
                  </p>
                  {continuityKind === "replacement" && (
                    <div className="loan-mortgage-continuity-fields">
                      <label htmlFor={`mortgage-replaced-loan-${preview.previewId}`}>
                        Loan being replaced
                      </label>
                      <select
                        id={`mortgage-replaced-loan-${preview.previewId}`}
                        disabled={isWorking}
                        onChange={(event) => setReplacedLoanId(event.currentTarget.value)}
                        value={replacedLoanId}
                      >
                        <option value="">Choose a loan</option>
                        {availableRelatedLoans.map((loan) => (
                          <option key={loan.id} value={loan.id}>{loan.label}</option>
                        ))}
                      </select>
                      <label htmlFor={`mortgage-replacement-date-${preview.previewId}`}>
                        Replacement effective date
                      </label>
                      <input
                        id={`mortgage-replacement-date-${preview.previewId}`}
                        type="date"
                        disabled={isWorking}
                        onChange={(event) =>
                          setReplacementEffectiveDateIso(event.currentTarget.value)}
                        value={replacementEffectiveDateIso}
                      />
                    </div>
                  )}
                  <label>
                    <input
                      checked={continuityKind === "additional-borrowing"}
                      aria-describedby={`mortgage-additional-hint-${preview.previewId}`}
                      disabled={isWorking || availableRelatedLoans.length === 0}
                      name={`mortgage-continuity-${preview.previewId}`}
                      onChange={() => setContinuityKind("additional-borrowing")}
                      type="radio"
                    />
                    Additional borrowing
                  </label>
                  <p id={`mortgage-additional-hint-${preview.previewId}`} className="loan-mortgage-import-note">
                    This loan adds borrowing alongside another existing loan; neither loan is replaced.
                  </p>
                  {continuityKind === "additional-borrowing" && (
                    <div className="loan-mortgage-continuity-fields">
                      <label htmlFor={`mortgage-related-loan-${preview.previewId}`}>
                        Related existing loan
                      </label>
                      <select
                        id={`mortgage-related-loan-${preview.previewId}`}
                        disabled={isWorking}
                        onChange={(event) => setRelatedLoanId(event.currentTarget.value)}
                        value={relatedLoanId}
                      >
                        <option value="">Choose a loan</option>
                        {availableRelatedLoans.map((loan) => (
                          <option key={loan.id} value={loan.id}>{loan.label}</option>
                        ))}
                      </select>
                    </div>
                  )}
                  {!hasBlockingSourceConflict && availableRelatedLoans.length === 0 && (
                    <p className="loan-mortgage-import-note">
                      If this is a replacement or second mortgage, cancel this review, add the other loan, then reopen the import and choose these files again.
                    </p>
                  )}
                  {!hasBlockingSourceConflict && (
                    <p className="loan-mortgage-import-note">
                      This decision is recorded with the evidence; it does not rewrite loan terms
                      or delete prior versions.
                    </p>
                  )}
                  {!hasBlockingSourceConflict && preview.refreshComparison?.status !== "comparable" && (
                    <p className="loan-mortgage-import-note">
                      Comparable overlap is unavailable. Start a new plan history instead
                      of connecting this to the existing plan.
                    </p>
                  )}
                </fieldset>
              )}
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
              {!isNewSourceOnlyTarget && reviewActions}
            </div>
          )}
          {error !== null && <p className="loan-form-errors" role="alert">{error}</p>}
          {preflight.cancellationError !== null && (
            <p className="loan-form-errors" role="alert">{preflight.cancellationError}</p>
          )}
          {status !== null && <p className="property-registry-message" role="status">{status}</p>}
          {preview === null && <button
            className="action-secondary"
            disabled={isWorking}
            onClick={() => void closePanel()}
            type="button"
          >
            Close
          </button>}
        </div>
      )}
    </div>
  );
}
