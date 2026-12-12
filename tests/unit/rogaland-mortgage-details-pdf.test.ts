import { describe, expect, it } from "vitest";
import { parseRogalandMortgageDetailsPdfText } from "../../src/domain/import/rogalandMortgageDetailsPdf.js";
import { PROVISIONAL_MORTGAGE_HTML_PARSE_LIMITS as limits } from "../../src/shared/mortgageBankEvidence.js";

describe("Rogaland mortgage details PDF text", () => {
  it("extracts labelled figures and preserves a month-only payoff without guessing an exact date", () => {
    const result = parseRogalandMortgageDetailsPdfText([
      "Rogaland Sparebank",
      "Lånedetaljer",
      "Nominell rente",
      "5.25 %",
      "Opprinnelig lånebeløp −100 000,00 k r",
      "Nedbetalt dato August 2051",
    ].join("\n"), limits);
    expect(result.role).toBe("details");
    expect(result.parseStatus).toBe("partial");
    expect(result.detailsFields).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: "nominalAnnualRateBasisPoints", valueBasisPoints: 525 }),
      expect.objectContaining({ field: "originalPrincipalMinor", amountMinor: -10_000_000 }),
      expect.objectContaining({ field: "payoffDate", dateIso: null, sourceValue: "August 2051" }),
    ]));
  });

  it("does not mistake another line for an unreadable rate or accept another bank", () => {
    const result = parseRogalandMortgageDetailsPdfText(
      "Rogaland Sparebank\nLånedetaljer\nNominell rente\nKontonummer 1111 22 33333",
      limits
    );
    expect(result.detailsFields).toEqual([{
      field: "nominalAnnualRateBasisPoints",
      sourceLabel: "Nominell rente",
      sourceValue: "",
      valueBasisPoints: null,
    }]);
    expect(parseRogalandMortgageDetailsPdfText(
      "Another Bank\nLånedetaljer\nNominell rente 5,25 %", limits
    ).role).toBe("unknown");
  });

  it("rejects invalid parser limits rather than bypassing text bounds", () => {
    expect(() => parseRogalandMortgageDetailsPdfText("Rogaland Sparebank\nLånedetaljer", {
      ...limits, maxSourceCharacters: Number.NaN,
    })).toThrow(/limit/i);
  });
});
