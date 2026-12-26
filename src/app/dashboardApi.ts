import { assessAccountCoverage } from "../domain/ledger/accountCoverage.js";
import { getForecastHistoryWindow } from "../domain/forecast/simpleForecast.js";
import type { AccountCoverageAssessment, AccountCoverageAssessmentInput } from "../domain/types.js";
import {
  resolveReportingPeriod,
  resolveReportingPeriodStartingOn,
} from "../domain/date/reportingPeriods.js";
import { validateReportingPeriodRule, type ReportingPeriodRule } from "../shared/applicationPreferences.js";
import {
  buildDashboardData,
  buildNokValuationReport,
  buildDashboardViewContract,
  createMonthlyCategoryTargetStore,
  queryMonthlyDashboardSnapshot,
  type DashboardData,
  type DashboardOverviewScope,
  type DashboardViewContract,
  type MonthlyCategoryTargetStore,
  type NokValuationReport,
} from "../shared/dashboard.js";
import type { MortgageCashEvent } from "../shared/mortgageCashEvents.js";
import type { LocalLedgerDatabase } from "./backup/localLedgerSqlite.js";
import {
  createMortgageReconciliationService,
  type MortgageReconciliationDatabase,
} from "./mortgageReconciliationService.js";
export * from "../shared/dashboard.js";

type HouseholdDashboardViewSource = MortgageReconciliationDatabase & Pick<LocalLedgerDatabase,
  | "getReportingPeriodRule"
  | "getTransactionsForDateRange"
  | "listExchangeRates"
>;

type AccountCoverageQuerySource = Pick<
  LocalLedgerDatabase,
  | "loadLedgerSnapshotData"
  | "listAccountStatementCoveragePeriods"
  | "listAccountBalanceCheckpoints"
  | "getTransactionsForAccount"
  | "listPendingTransactionObservations"
>;

export function queryAccountCoverageAssessment(
  database: AccountCoverageQuerySource,
  periodId: string,
  evaluatedAtIso: string
): AccountCoverageAssessment {
  const snapshot = database.loadLedgerSnapshotData();
  const period = (snapshot.accountStatementCoveragePeriods ?? [])
    .find((candidate) => candidate.id === periodId);
  if (period === undefined) {
    throw new Error(`Account statement coverage period not found: ${periodId}`);
  }
  const account = snapshot.accounts.find((candidate) => candidate.id === period.accountId);
  if (account === undefined) {
    throw new Error(`Account not found: ${period.accountId}`);
  }

  const input: AccountCoverageAssessmentInput = {
    period,
    relatedPeriods: database.listAccountStatementCoveragePeriods(period.accountId),
    checkpoints: database.listAccountBalanceCheckpoints(period.accountId),
    transactions: database.getTransactionsForAccount(period.accountId),
    pendingObservations: database.listPendingTransactionObservations(account.householdId),
    importJobs: snapshot.importJobs,
    evaluatedAtIso,
  };
  return assessAccountCoverage(input);
}

export function queryHouseholdDashboardData(
  database: Pick<LocalLedgerDatabase,
    "getAccountsForHousehold" | "listExchangeRates" | "listMonthlyTotals" | "getTransactionsForMonth">,
  householdId: string,
): DashboardData {
  const currencyContext = {
    accounts: database.getAccountsForHousehold(householdId),
    rates: database.listExchangeRates(),
  };
  const snapshots = database.listMonthlyTotals(householdId).map(({ yearMonth }) =>
    queryMonthlyDashboardSnapshot(
      database.getTransactionsForMonth(householdId, yearMonth),
      yearMonth,
      undefined,
      currencyContext,
    )
  );
  const monthlyTotals = snapshots.map((snapshot) => ({
    yearMonth: snapshot.selectedYearMonth,
    totalMinor: snapshot.monthlyTotals.netMinor,
  }));
  const incompleteCurrencyMonths = snapshots
    .filter((snapshot) => snapshot.currencyReport?.nokSubtotalMinor === null)
    .map((snapshot) => snapshot.selectedYearMonth);
  const availableCurrencyCodes = [...new Set(snapshots.flatMap((snapshot) =>
    snapshot.currencyReport?.nativeSubtotals.map((subtotal) => subtotal.currencyCode) ?? []
  ))].sort();
  const missingRateMonths = getForecastHistoryWindow(monthlyTotals)
    .map(({ yearMonth }) => yearMonth)
    .filter((yearMonth) => incompleteCurrencyMonths.includes(yearMonth));
  if (missingRateMonths.length > 0) {
    return { monthlyTotals, incompleteCurrencyMonths, availableCurrencyCodes, forecast: { state: "incomplete", missingRateMonths } };
  }
  return { ...buildDashboardData({ monthlyTotals }), incompleteCurrencyMonths, availableCurrencyCodes };
}

export function queryHouseholdDashboardView(
  database: HouseholdDashboardViewSource,
  householdId: string,
  selectedYearMonth: string,
  reportingPeriodRule?: ReportingPeriodRule,
  monthlyCategoryTargetStore: MonthlyCategoryTargetStore = createMonthlyCategoryTargetStore(),
  selectedPeriodStartDateIso?: string,
  scope?: DashboardOverviewScope,
): DashboardViewContract {
  const rule = validateReportingPeriodRule(
    reportingPeriodRule ?? database.getReportingPeriodRule(householdId)
  );
  if (
    selectedPeriodStartDateIso !== undefined &&
    selectedPeriodStartDateIso.slice(0, 7) !== selectedYearMonth
  ) {
    throw new RangeError("Reporting period start must belong to the selected month.");
  }
  const range = selectedPeriodStartDateIso === undefined
    ? resolveReportingPeriod(rule, selectedYearMonth)
    : resolveReportingPeriodStartingOn(rule, selectedPeriodStartDateIso);
  const accounts = database.getAccountsForHousehold(householdId);
  const mortgageService = createMortgageReconciliationService(database);
  const mortgageCashEventsById = new Map<string, MortgageCashEvent>();
  const loanIds = new Set([
    ...database.listLoanRecords(householdId).map((loan) => loan.id),
    ...database.listSourceOnlyLoanRecords(householdId).map((loan) => loan.id),
  ]);
  const settlementPriority = {
    unknown: 0,
    unmatched: 1,
    pending: 2,
    booked: 3,
    "split-review": 4,
    "combined-review": 4,
    "needs-review": 5,
  } as const;
  for (const loanId of loanIds) {
    for (const account of accounts) {
      for (const event of mortgageService.listCashEvents({ householdId, loanId, accountId: account.id })) {
        if (event.periodStartIso >= range.endDateExclusiveIso ||
            event.periodEndExclusiveIso <= range.startDateIso) continue;
        const previous = mortgageCashEventsById.get(event.obligationId);
        const eventPriority = settlementPriority[event.settlement.status] * 8 +
          (event.coverage.status === "complete" ? 4 : event.coverage.status === "partial" ? 2 : 0) +
          (event.cashScope.accountIds.includes(account.id) ? 1 : 0);
        const previousPriority = previous === undefined ? -1 :
          settlementPriority[previous.settlement.status] * 8 +
          (previous.coverage.status === "complete" ? 4 : previous.coverage.status === "partial" ? 2 : 0) +
          (previous.cashScope.accountIds.length > 0 ? 1 : 0);
        if (eventPriority > previousPriority) mortgageCashEventsById.set(event.obligationId, event);
      }
    }
  }
  const mortgageCashEvents = [...mortgageCashEventsById.values()]
    .sort((left, right) => left.periodStartIso.localeCompare(right.periodStartIso) ||
      left.loanId.localeCompare(right.loanId));
  return buildDashboardViewContract({
    transactions: database.getTransactionsForDateRange(
      householdId,
      range.startDateIso,
      range.endDateExclusiveIso
    ),
    selectedYearMonth,
    ...(selectedPeriodStartDateIso === undefined ? {} : { selectedPeriodStartDateIso }),
    reportingPeriodRule: rule,
    accounts,
    rates: database.listExchangeRates(),
    monthlyCategoryTargetStore,
    mortgageCashEvents,
    ...(scope === undefined ? {} : { scope }),
  });
}

export function queryNokValuationReport(
  database: Pick<LocalLedgerDatabase, "loadLedgerSnapshotData" | "listExchangeRates">,
  valuationDateIso: string,
  monthlyReferenceRateIds?: Readonly<Record<string, string>>
): NokValuationReport {
  const snapshot = database.loadLedgerSnapshotData();
  return buildNokValuationReport({
    valuationDateIso,
    properties: snapshot.properties ?? [],
    propertyValuations: snapshot.propertyValuations ?? [],
    holdings: snapshot.holdings ?? [],
    holdingValuations: snapshot.holdingValuations ?? [],
    loans: snapshot.loanRecords ?? [],
    loanBalanceSnapshots: snapshot.loanBalanceSnapshots ?? [],
    rates: database.listExchangeRates(),
    ...(monthlyReferenceRateIds === undefined ? {} : { monthlyReferenceRateIds }),
  });
}
