import React from "react";
import type { DashboardOverviewScope, DashboardViewContract } from "../../shared/dashboard.js";
import { filterMortgageCashEvents, type MortgageCashEvent } from "../../shared/mortgageCashEvents.js";
import type { Account } from "../../domain/types.js";
import { MortgageCashEventsList } from "../MortgageCashEventsList.js";
import {
  getAdjacentReportingPeriod,
  type ReportingPeriodRange,
} from "../../domain/date/reportingPeriods.js";
import { formatCurrencyAmount, formatRecordedCurrencyAmount } from "../formatCurrencyAmount.js";
import { formatReportingPeriodRange } from "../reportingPeriodDisplay.js";
import { toLocalIsoDate } from "../../domain/date/localDateDefaults.js";

const MINOR_UNITS_PER_NOK = 100;
const nokCurrencyFormatter = new Intl.NumberFormat("nb-NO", {
  style: "currency",
  currency: "NOK",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function formatMinor(minor: number): string {
  return nokCurrencyFormatter.format(minor / MINOR_UNITS_PER_NOK);
}

export interface MonthlyTotalsSectionProps {
  viewContract: DashboardViewContract;
  refreshKey: number;
  periodControls?: React.ReactNode;
  onOpenTransactions?: () => void;
  onOpenMortgageReview?: (loanId: string) => void;
  isChangingPeriod?: boolean;
  isReportStale?: boolean;
  ledgerReplacementRevision?: number;
  overviewScope?: DashboardOverviewScope;
}

type LoadedDashboardViewContract = Exclude<DashboardViewContract, { state: "loading" }>;

export function MonthlyTotalsSection({
  viewContract,
  refreshKey,
  periodControls,
  onOpenTransactions,
  onOpenMortgageReview,
  isChangingPeriod = false,
  isReportStale = false,
  ledgerReplacementRevision = 0,
  overviewScope = {},
}: MonthlyTotalsSectionProps): React.JSX.Element {
  const isPaydayPeriod = viewContract.state !== "loading" &&
    viewContract.snapshot.reportingPeriodRule.type !== "calendar-month";
  const sectionLabel = isPaydayPeriod ? "Payday-period totals" : "Monthly Totals";
  const heading = (
    <header className="monthly-totals-header">
      <h2>{sectionLabel}</h2>
      {periodControls}
    </header>
  );
  if (viewContract.state === "loading") {
    return (
      <section aria-label="Monthly Totals">
        {heading}
        <p>Loading...</p>
      </section>
    );
  }

  const { monthlyTotals, currencyReport, mortgageCashEvents } = viewContract.snapshot;
  const unknownCurrencyTransactions = overviewScope.currencyCode === undefined
    ? []
    : currencyReport?.transactions.filter((transaction) => transaction.nativeCurrencyCode === null) ?? [];
  const isIncomplete = currencyReport?.nokSubtotalMinor === null;
  const netLabel = isPaydayPeriod ? "Period net" : "Monthly net";
  const isOverviewFiltered = overviewScope.accountId !== undefined || overviewScope.currencyCode !== undefined;

  return (
    <section aria-label={sectionLabel}>
      {heading}
      {viewContract.state === "empty" && (
        <p className="rail-status is-empty-month" role="status" aria-label="Monthly activity">
          {isOverviewFiltered
            ? `No activity matches the overview filters for this ${isPaydayPeriod ? "period" : "month"}.`
            : `No activity has been recorded for this ${isPaydayPeriod ? "period" : "month"}.`}
          {" "}Zero recorded totals do not establish that there was no spending.
        </p>
      )}
      {isIncomplete && (
        <p className="currency-warning" role="status">
          <strong>Incomplete NOK subtotal.</strong>
          {(currencyReport?.unknownCurrencyTransactionCount ?? 0) > 0 && (
            <> Currency is unknown for {currencyReport?.unknownCurrencyTransactionCount} transaction(s).</>
          )}
          {(currencyReport?.incompleteCurrencies.length ?? 0) > 0 && (
            <> Missing dated rates: {currencyReport?.incompleteCurrencies.join(", ")}. Record local rates in Household &gt; Settings &gt; Exchange rates.</>
          )}
          {" "}Income, expenses and net include only amounts convertible to NOK.
        </p>
      )}
      {unknownCurrencyTransactions.length > 0 && (
        <details className="reporting-basis-disclosure overview-unclassified">
          <summary>Unclassified currency transactions ({unknownCurrencyTransactions.length})</summary>
          <p>These recorded amounts are excluded from the selected currency and NOK totals.</p>
          <ul>
            {unknownCurrencyTransactions.map((transaction) => (
              <li key={transaction.transactionId}>
                {transaction.bookedAtIso.slice(0, 10)} · {transaction.merchantRaw} ·{" "}
                {formatRecordedCurrencyAmount(transaction.nativeAmountMinor, undefined)}
              </li>
            ))}
          </ul>
        </details>
      )}
      <dl>
        <div className="monthly-total" role="group" aria-label="Income total">
          <dt>Income</dt>
          <dd aria-label="Income">{formatMinor(monthlyTotals.incomeMinor)}</dd>
        </div>
        <div className="monthly-total" role="group" aria-label="Expenses total">
          <dt>Expenses</dt>
          <dd aria-label="Expenses">{formatMinor(monthlyTotals.expenseMinor)}</dd>
        </div>
        <div className="monthly-total" role="group" aria-label={`${netLabel} total`}>
          <dt>{netLabel}</dt>
          <dd aria-label={netLabel}>{formatMinor(monthlyTotals.netMinor)}</dd>
        </div>
      </dl>
      <p className="monthly-net-meaning">
        Income minus expenses; not spendable cash until your next income.
      </p>
      <MonthlyComparisonSummary viewContract={viewContract} refreshKey={refreshKey} overviewScope={overviewScope} />
      <MortgageOverview
        key={ledgerReplacementRevision}
        events={mortgageCashEvents}
        refreshKey={refreshKey}
        {...(onOpenMortgageReview === undefined ? {} : { onOpenMortgageReview })}
      />
      <div className="monthly-report-actions">
        {onOpenTransactions !== undefined && (
          <button
            type="button"
            className="action-secondary"
            disabled={isChangingPeriod || isReportStale}
            aria-describedby={isReportStale ? "report-refresh-required" : undefined}
            onClick={onOpenTransactions}
          >
            View transactions for this period
          </button>
        )}
        {isReportStale && (
          <p id="report-refresh-required" className="field-help">
            Refresh the report before opening its contributing transactions.
          </p>
        )}
      </div>
      <p className="comparison-basis-note">Recorded transactions only. Statement coverage may be incomplete.</p>
      {currencyReport?.nativeSubtotals.some((subtotal) => subtotal.currencyCode !== "NOK") && (
        <div className="native-currency-subtotals">
          <h3>Native net subtotals</h3>
          <p>Original amounts, kept separate by currency. Never added across currencies.</p>
          <ul className="financial-rows" aria-label="Native currency subtotals">
            {currencyReport.nativeSubtotals.map((subtotal) => (
              <li key={subtotal.currencyCode}>
                <span>{subtotal.currencyCode}</span>
                <span className="financial-row-value">
                  {formatCurrencyAmount(subtotal.totalMinor, subtotal.currencyCode)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function MortgageOverview({
  events,
  refreshKey,
  onOpenMortgageReview,
}: {
  events: readonly MortgageCashEvent[];
  refreshKey: number;
  onOpenMortgageReview?: (loanId: string) => void;
}): React.JSX.Element | null {
  const [accountId, setAccountId] = React.useState("");
  const [currencyCode, setCurrencyCode] = React.useState("");
  const [accounts, setAccounts] = React.useState<Account[]>([]);
  const [accountState, setAccountState] = React.useState<"loading" | "ready" | "error">("loading");
  const [retryCount, setRetryCount] = React.useState(0);
  const hasEvents = events.length > 0;
  const shouldLoadAccounts = hasEvents || accountId !== "" || currencyCode !== "";

  React.useEffect(() => {
    if (!shouldLoadAccounts) return;
    let active = true;
    setAccountState("loading");
    window.budgetApi.accounts.getCurrent()
      .then((context) => {
        if (!active) return;
        if (context === null) throw new Error("Household accounts are unavailable.");
        setAccounts(context.accounts);
        setAccountState("ready");
      })
      .catch(() => {
        if (active) setAccountState("error");
      });
    return () => { active = false; };
  }, [shouldLoadAccounts, refreshKey, retryCount]);

  if (!shouldLoadAccounts) return null;

  const currencies = [...new Set([
    ...events.map((event) => event.currencyCode),
    ...(currencyCode === "" ? [] : [currencyCode]),
  ])].sort();
  const visibleEvents = filterMortgageCashEvents(events, {
    ...(accountId === "" ? {} : { accountId }),
    ...(currencyCode === "" ? {} : { currencyCode }),
  });
  const selectedAccountUnavailable = accountId !== "" && !accounts.some((account) => account.id === accountId);
  const activeFilterCount = Number(accountId !== "") + Number(currencyCode !== "");

  return (
    <div className="mortgage-cash-events">
      <div className="mortgage-overview-header">
        <h3>Mortgage payments</h3>
        <details className="mortgage-filter-disclosure">
          <summary>
            Filter mortgages {activeFilterCount > 0 && <span>{activeFilterCount} active</span>}
          </summary>
          <div className="mortgage-overview-filters" role="group" aria-label="Mortgage obligation filters">
            <label>
              Mortgage account
              <select value={accountId} disabled={accountState !== "ready"} onChange={(event) => setAccountId(event.target.value)}>
                <option value="">All accounts</option>
                {selectedAccountUnavailable && <option value={accountId}>Previously selected account unavailable</option>}
                {accounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}
              </select>
            </label>
            <label>
              Mortgage currency
              <select value={currencyCode} onChange={(event) => setCurrencyCode(event.target.value)}>
                <option value="">All currencies</option>
                {currencies.map((currency) => <option key={currency} value={currency}>{currency}</option>)}
              </select>
            </label>
            {activeFilterCount > 0 && (
              <button type="button" className="action-secondary" onClick={() => {
                setAccountId("");
                setCurrencyCode("");
              }}>Clear mortgage filters</button>
            )}
          </div>
          <p className="field-help">
            Mortgage filters do not change income or expenses. Uncertain account matches stay visible.
          </p>
          <p className="field-help">
            Scheduled obligations are separate from recorded transaction totals. A missing payment link does not establish arrears.
          </p>
        </details>
      </div>
      {accountState === "loading" && <p role="status">Loading mortgage accounts...</p>}
      {accountState === "error" && (
        <p role="alert">
          Unable to load household accounts.{" "}
          <button type="button" onClick={() => setRetryCount((count) => count + 1)}>Try again</button>
        </p>
      )}
      {accountState === "ready" && selectedAccountUnavailable && (
        <p role="status">Previously selected mortgage account unavailable. Open filters to change it.</p>
      )}
      {visibleEvents.length === 0
        ? <p role="status">No mortgage obligations match these filters for this period.</p>
        : <MortgageCashEventsList
            events={visibleEvents}
            {...(onOpenMortgageReview === undefined ? {} : { onOpenMortgageReview })}
          />}
    </div>
  );
}

type MonthlyComparisonState =
  | { status: "loading"; previousYearMonth: string; scopeKey: string }
  | { status: "ready"; previousYearMonth: string; scopeKey: string; previousExpenseMinor: number; isIncomplete: boolean; isEmpty: boolean }
  | { status: "error"; previousYearMonth: string; scopeKey: string };

function MonthlyComparisonSummary({
  viewContract,
  refreshKey,
  overviewScope,
}: {
  viewContract: LoadedDashboardViewContract;
  refreshKey: number;
  overviewScope: DashboardOverviewScope;
}): React.JSX.Element | null {
  const selectedYearMonth = viewContract.snapshot.selectedYearMonth;
  const reportingPeriodRule = viewContract.snapshot.reportingPeriodRule;
  const currentRange = viewContract.snapshot.reportingPeriodRange;
  const previousRange: ReportingPeriodRange | null = currentRange.startDateIso.startsWith("0000-01")
    ? null
    : getAdjacentReportingPeriod(reportingPeriodRule, currentRange.startDateIso, "previous");
  const isPaydayPeriod = reportingPeriodRule.type !== "calendar-month";
  const previousYearMonth = previousRange?.startDateIso.slice(0, 7) ?? null;
  const previousPeriodStartDateIso = isPaydayPeriod ? previousRange?.startDateIso : undefined;
  const previousMonthLabel = previousRange === null ? null : new Intl.DateTimeFormat("en-GB", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${previousRange.startDateIso}T00:00:00.000Z`));
  const previousPeriodLabel = previousRange === null
    ? null
    : isPaydayPeriod
      ? formatReportingPeriodRange(previousRange)
      : previousMonthLabel;
  const currentExpenseMinor = viewContract.snapshot.monthlyTotals.expenseMinor;
  const today = toLocalIsoDate(new Date());
  const isFuturePeriod = currentRange.startDateIso > today;
  const isInProgress = currentRange.startDateIso <= today && today < currentRange.endDateExclusiveIso;
  const currentIsIncomplete = viewContract.snapshot.currencyReport?.nokSubtotalMinor === null;
  const { accountId, currencyCode } = overviewScope;
  const scopeKey = JSON.stringify([accountId ?? null, currencyCode ?? null]);
  const [retryCount, setRetryCount] = React.useState(0);
  const [comparison, setComparison] = React.useState<MonthlyComparisonState>({
    status: "loading",
    previousYearMonth: previousYearMonth ?? selectedYearMonth,
    scopeKey,
  });

  React.useEffect(() => {
    let isActive = true;
    if (previousYearMonth === null || viewContract.state === "empty" || isFuturePeriod) {
      return () => {
        isActive = false;
      };
    }

    setComparison({ status: "loading", previousYearMonth, scopeKey });

    window.budgetApi.dashboard
      .getViewData(previousYearMonth, reportingPeriodRule, previousPeriodStartDateIso, {
        ...(accountId === undefined ? {} : { accountId }),
        ...(currencyCode === undefined ? {} : { currencyCode }),
      })
      .then((previousView) => {
        if (!isActive) return;
        if (previousView.state === "loading") {
          setComparison({ status: "error", previousYearMonth, scopeKey });
          return;
        }
        setComparison({
          status: "ready",
          previousYearMonth,
          scopeKey,
          previousExpenseMinor: previousView.snapshot.monthlyTotals.expenseMinor,
          isIncomplete: previousView.snapshot.currencyReport?.nokSubtotalMinor === null,
          isEmpty: previousView.state === "empty",
        });
      })
      .catch(() => {
        if (isActive) setComparison({ status: "error", previousYearMonth, scopeKey });
      });

    return () => {
      isActive = false;
    };
  }, [previousPeriodStartDateIso, previousYearMonth, reportingPeriodRule, refreshKey, retryCount, viewContract.state, isFuturePeriod, accountId, currencyCode, scopeKey]);
  const comparisonIsCurrent = previousYearMonth !== null &&
    comparison.previousYearMonth === previousYearMonth && comparison.scopeKey === scopeKey;
  const isLoading = previousYearMonth !== null &&
    (!comparisonIsCurrent || comparison.status === "loading");

  if (viewContract.state === "empty" && !isFuturePeriod) return null;

  return (
    <div
      className="monthly-comparison"
      role="group"
      aria-label={isPaydayPeriod ? "Payday period comparison" : "Monthly comparison"}
      aria-busy={!isFuturePeriod && isLoading}
    >
      {isFuturePeriod ? (
        <p role="status">These dates are in the future. Totals show recorded transactions only, not a forecast.</p>
      ) : previousPeriodLabel === null ? (
        <p role="status">No previous reporting period is available.</p>
      ) : isLoading ? (
        <p role="status">Loading {isPaydayPeriod ? "previous-period" : "previous-month"} comparison...</p>
      ) : comparison.status === "error" ? (
        <div role="alert">
          <p>Unable to load the {isPaydayPeriod ? "previous-period" : "previous-month"} comparison.</p>
          <button type="button" onClick={() => setRetryCount((count) => count + 1)}>
            Retry comparison
          </button>
        </div>
      ) : comparison.status === "ready" ? (
        currentIsIncomplete || comparison.isIncomplete ? (
          <p role="status">Spending comparison is incomplete while currencies or dated exchange rates are missing.</p>
        ) : viewContract.state === "empty" || comparison.isEmpty ? (
          <p role="status">
            No recorded activity {viewContract.state === "empty" ? "in the selected period" : `for ${previousPeriodLabel}`}.
            {" "}A spending change cannot be established from missing activity.
          </p>
        ) : (
          <>
            <p role="status">
              {isInProgress
                ? "This period is still in progress; it is not a like-for-like comparison with an ended period."
                : currentExpenseMinor === comparison.previousExpenseMinor
              ? `Spending was unchanged at ${formatCurrencyAmount(currentExpenseMinor, "NOK")} compared with ${previousPeriodLabel}.`
              : `Spending ${currentExpenseMinor > comparison.previousExpenseMinor ? "increased" : "decreased"} by ${
                formatCurrencyAmount(Math.abs(currentExpenseMinor - comparison.previousExpenseMinor), "NOK")
              } compared with ${previousPeriodLabel}.`}
            </p>
            <details className="comparison-details">
              <summary>Comparison details</summary>
              <dl className="period-spending-comparison">
                <div role="group" aria-label="Selected period spending">
                  <dt>Selected period · {isInProgress ? "In progress" : "Ended"}</dt>
                  <dd className="comparison-amount">{formatCurrencyAmount(currentExpenseMinor, "NOK")}</dd>
                  <dd className="comparison-dates">{formatReportingPeriodRange(currentRange)}</dd>
                </div>
                <div role="group" aria-label="Previous period spending">
                  <dt>Previous period · Ended</dt>
                  <dd className="comparison-amount">{formatCurrencyAmount(comparison.previousExpenseMinor, "NOK")}</dd>
                  <dd className="comparison-dates">{previousRange === null ? "" : formatReportingPeriodRange(previousRange)}</dd>
                </div>
              </dl>
            </details>
          </>
        )
      ) : (
        <p role="status">Loading {isPaydayPeriod ? "previous-period" : "previous-month"} comparison...</p>
      )}
    </div>
  );
}
