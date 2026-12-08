import { isIsoCalendarDate } from "./date/calendarDate.js";
import { isCurrencyCode } from "./types.js";
import type { MortgageDetailFieldEvidence } from "../shared/mortgageBankEvidence.js";
import type {
  LoanBalanceInput,
  LoanPaymentFrequency,
  LoanRecordInput,
  SourceOnlyLoanRecordInput,
  ReviewedMortgageTermField,
  ReviewedMortgageTerms,
} from "./types.js";

const PAYMENT_FREQUENCIES: readonly LoanPaymentFrequency[] = [
  "weekly",
  "biweekly",
  "monthly",
  "quarterly",
  "yearly",
];

export type LoanRecordValidationField = keyof LoanRecordInput;
export type LoanBalanceValidationField = keyof LoanBalanceInput;

export class LoanRecordValidationError extends Error {
  constructor(
    readonly field: LoanRecordValidationField | LoanBalanceValidationField,
    message: string
  ) {
    super(message);
    this.name = "LoanRecordValidationError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isPaymentFrequency(value: unknown): value is LoanPaymentFrequency {
  return PAYMENT_FREQUENCIES.some((frequency) => frequency === value);
}

export function selectReviewedMortgageTerms(
  fields: readonly MortgageDetailFieldEvidence[],
  sourceVersionId: string,
  selected: readonly ReviewedMortgageTermField[]
): ReviewedMortgageTerms {
  if (!sourceVersionId || selected.length === 0 || new Set(selected).size !== selected.length) {
    throw new Error("Select at least one distinct field from a saved source.");
  }
  const result: ReviewedMortgageTerms = {};
  for (const field of selected) {
    const matches = fields.filter((evidence) => evidence.field === field);
    if (matches.length > 1) throw new Error(`The ${field} source value is ambiguous.`);
    const evidence = matches[0];
    let value: number | null = null;
    if (evidence?.field === "originalPrincipalMinor") {
      value = evidence.amountMinor === null ? null : Math.abs(evidence.amountMinor);
    } else if (evidence?.field === "nominalAnnualRateBasisPoints") {
      value = evidence.valueBasisPoints;
    }
    if (value === null || !Number.isSafeInteger(value) ||
      (field === "originalPrincipalMinor" ? value <= 0 : value < 0 || value > 10_000)) {
      throw new Error(`The ${field} source value is unavailable or invalid.`);
    }
    result[field] = { value, sourceVersionId };
  }
  return result;
}

export function validateLoanRecordInput(
  input: unknown,
  existingPropertyIds: readonly string[] = []
): LoanRecordInput {
  if (!isRecord(input)) {
    throw new LoanRecordValidationError("label", "Enter a loan label.");
  }

  const label = input["label"];
  if (typeof label !== "string" || label.trim().length === 0 || label.trim().length > 100) {
    throw new LoanRecordValidationError("label", "Enter a loan label up to 100 characters.");
  }

  const principalMinor = input["principalMinor"];
  if (!Number.isSafeInteger(principalMinor) || typeof principalMinor !== "number" || principalMinor <= 0) {
    throw new LoanRecordValidationError("principalMinor", "Enter a positive principal amount.");
  }

  const annualInterestRateBasisPoints = input["annualInterestRateBasisPoints"];
  if (
    !Number.isSafeInteger(annualInterestRateBasisPoints) ||
    typeof annualInterestRateBasisPoints !== "number" ||
    annualInterestRateBasisPoints < 0 ||
    annualInterestRateBasisPoints > 10_000
  ) {
    throw new LoanRecordValidationError("annualInterestRateBasisPoints", "Enter an annual rate from 0 to 100 percent.");
  }

  const termMonths = input["termMonths"];
  if (!Number.isSafeInteger(termMonths) || typeof termMonths !== "number" || termMonths <= 0) {
    throw new LoanRecordValidationError("termMonths", "Enter a positive loan term.");
  }

  const paymentAmountMinor = input["paymentAmountMinor"];
  if (!Number.isSafeInteger(paymentAmountMinor) || typeof paymentAmountMinor !== "number" || paymentAmountMinor <= 0) {
    throw new LoanRecordValidationError("paymentAmountMinor", "Enter a positive payment amount.");
  }

  const paymentFrequency = input["paymentFrequency"];
  if (!isPaymentFrequency(paymentFrequency)) {
    throw new LoanRecordValidationError("paymentFrequency", "Choose a supported payment frequency.");
  }

  const currencyCode = input["currencyCode"];
  if (!isCurrencyCode(currencyCode)) {
    throw new LoanRecordValidationError("currencyCode", "Enter a three-letter uppercase currency code.");
  }

  const propertyId = input["propertyId"];
  if (
    propertyId !== undefined &&
    (typeof propertyId !== "string" ||
      propertyId.trim().length === 0 ||
      !existingPropertyIds.includes(propertyId))
  ) {
    throw new LoanRecordValidationError("propertyId", "Choose an existing property or leave the property unlinked.");
  }

  return {
    label: label.trim(),
    principalMinor,
    annualInterestRateBasisPoints,
    termMonths,
    paymentAmountMinor,
    paymentFrequency,
    currencyCode,
    ...(propertyId === undefined ? {} : { propertyId }),
  };
}

export function validateSourceOnlyLoanRecordInput(
  input: unknown,
  existingPropertyIds: readonly string[] = []
): SourceOnlyLoanRecordInput {
  if (!isRecord(input)) {
    throw new LoanRecordValidationError("label", "Enter a loan label.");
  }

  const financialTermFields: readonly LoanRecordValidationField[] = [
    "principalMinor",
    "annualInterestRateBasisPoints",
    "termMonths",
    "paymentAmountMinor",
    "paymentFrequency",
  ];
  for (const field of financialTermFields) {
    if (Object.prototype.hasOwnProperty.call(input, field)) {
      throw new LoanRecordValidationError(field, "Source-only loans cannot invent or store unverified loan terms.");
    }
  }

  const label = input["label"];
  if (typeof label !== "string" || label.trim().length === 0 || label.trim().length > 100) {
    throw new LoanRecordValidationError("label", "Enter a loan label up to 100 characters.");
  }

  const currencyCode = input["currencyCode"];
  if (!isCurrencyCode(currencyCode)) {
    throw new LoanRecordValidationError("currencyCode", "Enter a three-letter uppercase currency code.");
  }

  const propertyId = input["propertyId"];
  if (
    propertyId !== undefined &&
    (typeof propertyId !== "string" ||
      propertyId.trim().length === 0 ||
      !existingPropertyIds.includes(propertyId))
  ) {
    throw new LoanRecordValidationError("propertyId", "Choose an existing property or leave the property unlinked.");
  }

  return {
    label: label.trim(),
    currencyCode,
    ...(propertyId === undefined ? {} : { propertyId }),
  };
}

export function validateLoanBalanceInput(input: unknown): LoanBalanceInput {
  if (!isRecord(input)) {
    throw new LoanRecordValidationError("loanId", "Choose an existing loan.");
  }

  const loanId = input["loanId"];
  if (typeof loanId !== "string" || loanId.trim().length === 0) {
    throw new LoanRecordValidationError("loanId", "Choose an existing loan.");
  }

  const effectiveDateIso = input["effectiveDateIso"];
  if (!isIsoCalendarDate(effectiveDateIso)) {
    throw new LoanRecordValidationError("effectiveDateIso", "Enter a valid effective date.");
  }

  const amountMinor = input["amountMinor"];
  if (!Number.isSafeInteger(amountMinor) || typeof amountMinor !== "number" || amountMinor < 0) {
    throw new LoanRecordValidationError("amountMinor", "Enter a non-negative balance amount.");
  }

  return { loanId, effectiveDateIso, amountMinor };
}
