import { getCurrencyMinorUnitScale } from "../domain/money/currencyScales.js";

export function assertCurrencyAvailable(currencyCode: string): void {
  if (getCurrencyMinorUnitScale(currencyCode) !== 2) {
    throw new Error(`Currency ${currencyCode} is unavailable until native-scale workflows are ready.`);
  }
}

export function assertStoredCurrenciesAvailable(value: unknown): void {
  if (Array.isArray(value)) {
    for (const item of value) assertStoredCurrenciesAvailable(item);
  } else if (typeof value === "object" && value !== null) {
    for (const [key, item] of Object.entries(value)) {
      if ((key === "currencyCode" || key.endsWith("CurrencyCode")) && item != null) {
        if (typeof item !== "string") throw new Error("Stored currency code is invalid.");
        assertCurrencyAvailable(item);
      } else if (key === "serializedTransaction" && typeof item === "string") {
        assertStoredCurrenciesAvailable(JSON.parse(item));
      } else {
        assertStoredCurrenciesAvailable(item);
      }
    }
  }
}
