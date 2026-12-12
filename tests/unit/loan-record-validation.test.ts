import { describe, expect, it } from "vitest";
import {
  LoanRecordValidationError,
  validateLoanBalanceInput,
  validateLoanRecordInput,
  validateSourceOnlyLoanRecordInput,
  selectReviewedMortgageTerms,
} from "../../src/domain/loanRecordValidation.js";
import type { MortgageDetailFieldEvidence } from "../../src/shared/mortgageBankEvidence.js";

const MORTGAGE = {
  label: "Home mortgage",
  principalMinor: 300_000_000,
  annualInterestRateBasisPoints: 500,
  termMonths: 300,
  paymentAmountMinor: 1_750_000,
  paymentFrequency: "monthly",
  currencyCode: "NOK",
  propertyId: "property-home",
};

describe("reviewed mortgage terms", () => {
  const fields: MortgageDetailFieldEvidence[] = [
    { field: "originalPrincipalMinor", amountMinor: -10_000_000,
      sourceLabel: "Opprinnelig lånebeløp", sourceValue: "-100 000,00" },
    { field: "nominalAnnualRateBasisPoints", valueBasisPoints: 525,
      sourceLabel: "Nominell rente", sourceValue: "5,25 %" },
  ];

  it("uses only explicitly selected, unambiguous fields and preserves their source", () => {
    expect(selectReviewedMortgageTerms(fields, "version-1", ["originalPrincipalMinor"])).toEqual({
      originalPrincipalMinor: { value: 10_000_000, sourceVersionId: "version-1" },
    });
  });

  it("rejects duplicate, unreadable and out-of-range values", () => {
    expect(() => selectReviewedMortgageTerms([...fields, fields[1]!], "version-1",
      ["nominalAnnualRateBasisPoints"])).toThrow(/ambiguous/i);
    expect(() => selectReviewedMortgageTerms([{
      field: "nominalAnnualRateBasisPoints", valueBasisPoints: null,
      sourceLabel: "Nominell rente", sourceValue: "ukjent",
    }], "version-1", ["nominalAnnualRateBasisPoints"])).toThrow(/unavailable/i);
    expect(() => selectReviewedMortgageTerms([{
      field: "nominalAnnualRateBasisPoints", valueBasisPoints: 10_001,
      sourceLabel: "Nominell rente", sourceValue: "100,01 %",
    }], "version-1", ["nominalAnnualRateBasisPoints"])).toThrow(/unavailable/i);
  });
});

function fieldErrorFor(action: () => unknown): LoanRecordValidationError {
  try {
    action();
  } catch (error: unknown) {
    if (error instanceof LoanRecordValidationError) return error;
    throw error;
  }
  throw new Error("Expected a loan field validation error.");
}

describe("loan record validation", () => {
  it("retains every entered term for a property-linked mortgage", () => {
    expect(validateLoanRecordInput(MORTGAGE, ["property-home"])).toEqual(MORTGAGE);
  });

  it("accepts an unsecured foreign-currency loan without a property", () => {
    const loan = {
      label: "Personal loan",
      principalMinor: 1_000_000,
      annualInterestRateBasisPoints: 400,
      termMonths: 36,
      paymentAmountMinor: 30_000,
      paymentFrequency: "monthly",
      currencyCode: "EUR",
    };

    expect(validateLoanRecordInput(loan, [])).toEqual(loan);
  });

  it.each([
    ["label", { ...MORTGAGE, label: " " }, ["property-home"]],
    ["principalMinor", { ...MORTGAGE, principalMinor: -1 }, ["property-home"]],
    ["annualInterestRateBasisPoints", { ...MORTGAGE, annualInterestRateBasisPoints: 10_001 }, ["property-home"]],
    ["termMonths", { ...MORTGAGE, termMonths: 0 }, ["property-home"]],
    ["paymentAmountMinor", { ...MORTGAGE, paymentAmountMinor: -1 }, ["property-home"]],
    ["paymentFrequency", { ...MORTGAGE, paymentFrequency: "daily" }, ["property-home"]],
    ["currencyCode", { ...MORTGAGE, currencyCode: "NOKK" }, ["property-home"]],
    ["propertyId", { ...MORTGAGE, propertyId: "property-missing" }, ["property-home"]],
  ])("rejects invalid %s with a field-specific error", (field, input, propertyIds) => {
    expect(fieldErrorFor(() => validateLoanRecordInput(input, propertyIds)).field).toBe(field);
  });
});

describe("source-only loan record validation", () => {
  it("retains supplied identity and currency without inventing missing loan terms", () => {
    const input = {
      label: "Imported mortgage",
      currencyCode: "NOK",
      propertyId: "property-home",
    };

    expect(validateSourceOnlyLoanRecordInput(input, ["property-home"])).toEqual(input);
  });

  it("rejects loan terms instead of substituting them into a source-only record", () => {
    const input = {
      label: "Imported mortgage",
      currencyCode: "NOK",
      principalMinor: 0,
    };

    expect(fieldErrorFor(() => validateSourceOnlyLoanRecordInput(input)).field)
      .toBe("principalMinor");
  });

  it("rejects an invalid currency code for a source-only record", () => {
    const input = { label: "Imported mortgage", currencyCode: "NOKK" };

    expect(fieldErrorFor(() => validateSourceOnlyLoanRecordInput(input)).field)
      .toBe("currencyCode");
  });
});

describe("loan balance validation", () => {
  it("retains the effective date and entered balance", () => {
    const input = {
      loanId: "loan-home",
      effectiveDateIso: "2026-10-01",
      amountMinor: 300_000_000,
    };

    expect(validateLoanBalanceInput(input)).toEqual(input);
  });

  it.each([
    ["loanId", { loanId: " ", effectiveDateIso: "2026-10-01", amountMinor: 1 }],
    ["effectiveDateIso", { loanId: "loan-home", effectiveDateIso: "2026-02-30", amountMinor: 1 }],
    ["amountMinor", { loanId: "loan-home", effectiveDateIso: "2026-10-01", amountMinor: -1 }],
  ])("rejects invalid dated balance %s with a field-specific error", (field, input) => {
    expect(fieldErrorFor(() => validateLoanBalanceInput(input)).field).toBe(field);
  });
});
