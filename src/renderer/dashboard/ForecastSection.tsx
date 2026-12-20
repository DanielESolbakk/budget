import React from "react";
import type { DashboardData } from "../../shared/dashboard.js";

const MINOR_UNITS_PER_NOK = 100;
const nokCurrencyFormatter = new Intl.NumberFormat("nb-NO", {
  style: "currency",
  currency: "NOK",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export interface ForecastSectionProps {
  dashboardData: DashboardData;
}

function formatProjectedMinor(projectedMinor: number): string {
  return nokCurrencyFormatter.format(projectedMinor / MINOR_UNITS_PER_NOK);
}

export function ForecastSection({ dashboardData }: ForecastSectionProps): React.JSX.Element {
  const latestMonth = dashboardData.monthlyTotals.at(-1)?.yearMonth;
  const { forecast } = dashboardData;
  return (
    <section aria-label="Forecast">
      <h2>Forecast</h2>
      <p className="field-help">
        Monthly net outlook: income minus expenses, not an account balance.
        {latestMonth === undefined ? " No recorded history yet." : ` Based on recorded history through ${latestMonth}.`}
        {" "}This outlook does not follow the review month selector.
      </p>
      <p className="field-help">
        Bank repayment plans are not included. Upcoming mortgage payments may differ from this historical outlook.
      </p>
      {forecast.state === "incomplete" ? (
        <p className="currency-warning" role="status">
          Forecast unavailable: incomplete NOK history. Some transaction currencies or dated exchange rates are missing.
        </p>
      ) : forecast.usedFallback ? (
        <p role="status">Not enough history for an outlook. Record booked transactions to build monthly history.</p>
      ) : (
        <>
          <p>Estimated from the average of up to three recent monthly totals.</p>
          <ul className="financial-rows">
            {forecast.entries.map((entry) => (
              <li key={entry.yearMonth}>
                <strong>{entry.yearMonth}</strong>
                <span className="financial-row-value" aria-label={`Projected amount ${formatProjectedMinor(entry.projectedMinor)}`}>
                  {formatProjectedMinor(entry.projectedMinor)}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
