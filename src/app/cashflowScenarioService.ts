import { addMinorUnits as addSafeMinorUnits } from "../domain/money/minorUnits.js";
import { nextYearMonth } from "../domain/date/calendarDate.js";
import { queryHouseholdDashboardData } from "./dashboardApi.js";
import { getForecastHistoryWindow, getForecastMonths, simpleForecast } from "../domain/forecast/simpleForecast.js";
import { createRecurringCommitmentService } from "./recurringCommitmentService.js";
import { createSpendableCashService } from "./spendableCashService.js";
import type { LocalLedgerDatabase } from "./backup/localLedgerSqlite.js";
import { convertCurrencyAmount } from "../domain/money/convertCurrencyAmount.js";
import { selectActiveAccounts } from "../shared/accountLifecycle.js";
import {
  calculateCashflowScenario,
  createIncompleteCashflowScenarioResult,
  getCashflowScenarioHorizonProblem,
  validateCashflowScenarioRequest,
  type CashflowScenarioIncompleteReason,
  type CashflowScenarioRequest,
  type CashflowScenarioResult,
} from "../domain/forecast/cashflowScenarios.js";

export interface CashflowScenarioServiceOptions {
  now?: () => Date;
}

export interface CashflowScenarioService {
  getScenario: (input: CashflowScenarioRequest) => CashflowScenarioResult;
}

function addMinorUnits(total: number, amountMinor: number): number {
  return addSafeMinorUnits(total, amountMinor, "Cashflow scenario exceeds the safe integer range.");
}

function removeLinkedCommitmentPaymentsFromHistory(
  database: LocalLedgerDatabase,
  householdId: string,
  monthlyTotals: readonly { yearMonth: string; totalMinor: number }[],
  includedCommitmentIds: ReadonlySet<string>,
  rates: ReturnType<LocalLedgerDatabase["listExchangeRates"]>
): Array<{ yearMonth: string; totalMinor: number }> {
  const historyMonths = new Set(getForecastHistoryWindow(monthlyTotals).map(({ yearMonth }) => yearMonth));
  if (historyMonths.size === 0 || includedCommitmentIds.size === 0) {
    return [...monthlyTotals];
  }

  const accountsById = new Map(
    database.getAccountsForHousehold(householdId).map((account) => [account.id, account])
  );
  const adjustmentsByMonth = new Map<string, number>();
  for (const link of database.listRecurringCommitmentPaymentLinks(householdId)) {
    if (!includedCommitmentIds.has(link.commitmentId) || link.transactionId === undefined) {
      continue;
    }

    const transaction = database.getTransactionById(link.transactionId);
    if (transaction === undefined || transaction.householdId !== householdId) {
      throw new Error(`Linked commitment payment ${link.id} has no household transaction.`);
    }
    if (transaction.amountMinor >= 0) {
      throw new Error(`Linked commitment payment ${link.id} is not an outgoing transaction.`);
    }

    const yearMonth = transaction.bookedAtIso.slice(0, 7);
    if (!historyMonths.has(yearMonth)) continue;

    const account = accountsById.get(transaction.accountId);
    if (account === undefined) {
      throw new Error(`Linked commitment payment ${link.id} has no household account.`);
    }
    const conversion = convertCurrencyAmount({
      amountMinor: transaction.amountMinor,
      currencyCode: transaction.currencyCode ?? account.currencyCode,
      asOfDateIso: transaction.bookedAtIso.slice(0, 10),
      rates,
    });
    if (conversion.state === "incomplete") {
      throw new Error(`Forecast history has no dated rate for linked payment ${link.id}.`);
    }

    adjustmentsByMonth.set(
      yearMonth,
      addMinorUnits(adjustmentsByMonth.get(yearMonth) ?? 0, conversion.nokAmountMinor)
    );
  }

  return monthlyTotals.map((month) => {
    const linkedPaymentAmount = adjustmentsByMonth.get(month.yearMonth);
    return linkedPaymentAmount === undefined
      ? month
      : {
          ...month,
          totalMinor: addMinorUnits(month.totalMinor, -linkedPaymentAmount),
        };
  });
}

function mapBaselineReason(
  reason: {
    code: string;
    message: string;
    currencyCode?: string;
    dateIso?: string;
  }
): CashflowScenarioIncompleteReason {
  switch (reason.code) {
    case "no-accounts-selected":
    case "unknown-account":
    case "missing-balance":
    case "stale-balance":
    case "unverified-balance":
    case "missing-exchange-rate":
    case "unknown-currency":
    case "unknown-variable-commitment":
    case "missing-reconciled-transaction":
    case "invalid-reconciled-transaction":
      return {
        code: reason.code,
        message: reason.message,
        ...(reason.currencyCode === undefined ? {} : { currencyCode: reason.currencyCode }),
        ...(reason.dateIso === undefined ? {} : { dateIso: reason.dateIso }),
      };
    default:
      return {
        code: "missing-balance",
        message: reason.message,
      };
  }
}

export function createCashflowScenarioService(
  database: LocalLedgerDatabase,
  options: CashflowScenarioServiceOptions = {}
): CashflowScenarioService {
  const now = options.now ?? (() => new Date());

  function getScenario(input: CashflowScenarioRequest): CashflowScenarioResult {
    const request = validateCashflowScenarioRequest(input);
    const evaluatedAt = now();
    const evaluatedAtIso = evaluatedAt.toISOString();
    const runtimeMetadata = database.loadRuntimeMetadata();
    if (runtimeMetadata === null) {
      throw new Error("Local household is not available for a cashflow scenario.");
    }

    const dashboard = queryHouseholdDashboardData(database, runtimeMetadata.household.id);
    const evaluatedDateIso = evaluatedAtIso.slice(0, 10);
    const fallbackMonth = evaluatedDateIso.slice(0, 7);
    const forecastMonths = getForecastMonths(dashboard.monthlyTotals, 3, fallbackMonth);
    const horizonProblem = getCashflowScenarioHorizonProblem(forecastMonths[0]!, evaluatedAtIso);
    if (horizonProblem !== null) {
      return createIncompleteCashflowScenarioResult(
        { evaluatedAtIso, useLatestRateScenario: request.useLatestRateScenario },
        [horizonProblem]
      );
    }
    const rates = database.listExchangeRates();
    const horizonEndExclusive = `${nextYearMonth(forecastMonths.at(-1)!)}-01`;
    const estimate = createSpendableCashService(database, {
      now: () => evaluatedAt,
    }).getEstimate({
      selectedAccountIds: selectActiveAccounts(
        database.getAccountsForHousehold(runtimeMetadata.household.id)
      )
        .map((account) => account.id),
      nextIncomeDateIso: horizonEndExclusive,
      reserveMinor: 0,
    });

    const baselineIncompleteReasons: CashflowScenarioIncompleteReason[] = [];
    if (dashboard.forecast.state === "incomplete") {
      baselineIncompleteReasons.push({
        code: "baseline-currency-history-incomplete",
        message: `NOK history is incomplete for ${dashboard.forecast.missingRateMonths.join(", ")}.`,
      });
    }
    if (estimate.state === "incomplete") {
      baselineIncompleteReasons.push(...estimate.incompleteReasons.map(mapBaselineReason));
    }
    if (estimate.state === "incomplete" || baselineIncompleteReasons.length > 0) {
      return createIncompleteCashflowScenarioResult(
        { evaluatedAtIso, useLatestRateScenario: request.useLatestRateScenario },
        baselineIncompleteReasons
      );
    }

    const scheduledCommitments = createRecurringCommitmentService(database, {
      now: () => evaluatedAt,
    }).getSchedule(evaluatedAtIso, horizonEndExclusive);
    const includedCommitmentIds = new Set(
      scheduledCommitments.occurrences
        .filter((occurrence) =>
          occurrence.dueDateIso >= evaluatedDateIso &&
          occurrence.dueDateIso < horizonEndExclusive
        )
        .map(({ commitmentId }) => commitmentId)
    );
    const baselineMonthlyTotals = removeLinkedCommitmentPaymentsFromHistory(
      database, runtimeMetadata.household.id, dashboard.monthlyTotals, includedCommitmentIds, rates
    );
    const baselineMonthlyCashflows = simpleForecast(baselineMonthlyTotals, 3, fallbackMonth).entries
      .map(({ yearMonth, projectedMinor }) => ({ yearMonth, netCashflowNokMinor: projectedMinor }));
    if (baselineMonthlyCashflows.length !== forecastMonths.length ||
      baselineMonthlyCashflows.some((entry, index) => entry.yearMonth !== forecastMonths[index])) {
      throw new Error("The household forecast horizon changed while adjusting linked payments.");
    }

    let startingCashNokMinor = estimate.selectedAccounts.reduce(
      (total, account) => addMinorUnits(total, account.balanceNokMinor),
      0
    );
    for (const lineItem of estimate.lineItems) {
      if (lineItem.dateIso <= evaluatedDateIso) {
        startingCashNokMinor = addMinorUnits(startingCashNokMinor, lineItem.amountNokMinor);
      }
    }
    const baselineCashEvents = estimate.lineItems
      .filter((lineItem) => lineItem.dateIso > evaluatedDateIso)
      .map(({ id, dateIso, description, amountNokMinor }) => ({
        id, dateIso, description, amountNokMinor,
      }));

    return calculateCashflowScenario({
      evaluatedAtIso,
      startingCashNokMinor,
      baselineMonthlyCashflows,
      baselineCashEvents,
      assumptions: request.assumptions,
      rates,
      useLatestRateScenario: request.useLatestRateScenario,
    });
  }

  return { getScenario };
}
