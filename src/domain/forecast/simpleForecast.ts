import { nextYearMonth as addOneMonth } from "../date/calendarDate.js";
import type { ForecastEntry, ForecastMethod, ForecastResult, MonthlyTotal } from "../types.js";

const MOVING_AVERAGE_WINDOW = 3;

export function getForecastHistoryWindow(history: readonly MonthlyTotal[]): MonthlyTotal[] {
  return history.slice(-MOVING_AVERAGE_WINDOW);
}

export function getForecastMonths(
  history: readonly MonthlyTotal[],
  periods = 3,
  fallbackStartYearMonth?: string
): string[] {
  const months: string[] = [];
  let cursor = history.at(-1)?.yearMonth;
  for (let index = 0; index < periods; index += 1) {
    cursor = cursor === undefined ? fallbackStartYearMonth ?? currentYearMonth() : addOneMonth(cursor);
    months.push(cursor);
  }
  return months;
}

/**
 * Computes a deterministic near-term forecast using a 3-month simple moving
 * average of historical monthly totals.
 *
 * Method: moving-average-3m
 *   - Uses up to the last 3 months of actuals as the window.
 *   - If fewer than 3 months are available, uses whatever months exist.
 *
 * Fallback (usedFallback: true, method: "fallback-zero"):
 *   - Applied when the history array is empty; all projected values are zero.
 *   - Starts from `fallbackStartYearMonth` when provided, otherwise from the
 *     current calendar month, keeping callers deterministic in tests.
 *
 * @param history               Monthly totals in ascending chronological order.
 * @param periods               Number of future months to forecast (default 3).
 * @param fallbackStartYearMonth  YYYY-MM month to begin fallback entries from.
 *                              Defaults to the current UTC month when omitted.
 */
export function simpleForecast(
  history: MonthlyTotal[],
  periods = 3,
  fallbackStartYearMonth?: string
): ForecastResult {
  const months = getForecastMonths(history, periods, fallbackStartYearMonth);
  if (history.length === 0) {
    const entries: ForecastEntry[] = months.map((yearMonth) => ({
      yearMonth, projectedMinor: 0, method: "fallback-zero",
    }));
    return { entries, usedFallback: true };
  }

  const window = getForecastHistoryWindow(history);
  const average = Math.round(
    window.reduce((sum, m) => sum + m.totalMinor, 0) / window.length
  );
  const method: ForecastMethod = "moving-average-3m";

  const entries: ForecastEntry[] = months.map((yearMonth) => ({ yearMonth, projectedMinor: average, method }));

  return { entries, usedFallback: false };
}

function currentYearMonth(): string {
  const now = new Date();
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth() + 1;
  return `${year}-${String(month).padStart(2, "0")}`;
}
