import { describe, expect, it } from "vitest";
import { mortgageObligationId } from "../../src/shared/mortgageCashEvents.js";

describe("mortgage obligation identity", () => {
  const january = {
    householdId: "household-a",
    loanId: "loan-a",
    loanPartId: null,
    periodStartIso: "2026-01-01",
    periodEndExclusiveIso: "2026-02-01",
  };

  it("keeps the identity stable across bank versions and distinct across parts and periods", () => {
    const first = mortgageObligationId(january);
    expect(mortgageObligationId({ ...january })).toBe(first);
    expect(mortgageObligationId({ ...january, loanPartId: "part-a" })).not.toBe(first);
    expect(mortgageObligationId({
      ...january,
      periodStartIso: "2026-02-01",
      periodEndExclusiveIso: "2026-03-01",
    })).not.toBe(first);
    expect(mortgageObligationId({ ...january, householdId: "household-b" })).not.toBe(first);
  });

  it("rejects malformed or empty identities and invalid reporting intervals", () => {
    expect(() => mortgageObligationId({ ...january, loanId: " " })).toThrow();
    expect(() => mortgageObligationId({ ...january, loanPartId: "" })).toThrow();
    expect(() => mortgageObligationId({ ...january, periodStartIso: "2026-02-30" })).toThrow();
    expect(() => mortgageObligationId({
      ...january,
      periodEndExclusiveIso: "2026-01-01",
    })).toThrow();
  });

  it("does not collide when identifiers contain delimiters", () => {
    expect(mortgageObligationId({ ...january, loanId: "a:b", loanPartId: "c" }))
      .not.toBe(mortgageObligationId({ ...january, loanId: "a", loanPartId: "b:c" }));
  });
});
