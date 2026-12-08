import { describe, expect, it } from "vitest";
import { buildBackupSnapshot } from "../../src/app/backup/createBackupSnapshot.js";
import { validateBackupSnapshot } from "../../src/app/backup/validateBackupSnapshot.js";
import { isCurrencyCode } from "../../src/domain/types.js";
import { getCurrencyMinorUnitScale } from "../../src/domain/money/currencyScales.js";

describe("currency-scale validation", () => {
  it("rejects unknown codes and ISO entries without a numeric minor-unit scale", () => {
    expect(isCurrencyCode("ZZZ")).toBe(false);
    expect(isCurrencyCode("XAU")).toBe(false);
    expect(isCurrencyCode("JPY")).toBe(true);
    expect(isCurrencyCode("NOK")).toBe(true);
    expect(isCurrencyCode("KWD")).toBe(true);
  });

  it("uses the ISO minor-unit scale rather than locale defaults", () => {
    expect(getCurrencyMinorUnitScale("JPY")).toBe(0);
    expect(getCurrencyMinorUnitScale("NOK")).toBe(2);
    expect(getCurrencyMinorUnitScale("KWD")).toBe(3);
    expect(getCurrencyMinorUnitScale("CLF")).toBe(4);
    expect(getCurrencyMinorUnitScale("AFN")).toBe(2);
    expect(() => getCurrencyMinorUnitScale("XAU")).toThrow(/unsupported/i);
    expect(() => getCurrencyMinorUnitScale("ZZZ")).toThrow(/unsupported/i);
  });
});

describe("currency-scale snapshot boundary", () => {
  it("accepts native-scale versions 27 through 29 and rejects unsupported version 30 snapshots", () => {
    const snapshot = buildBackupSnapshot({
      household: { id: "hh", name: "Synthetic", createdAtIso: "2026-01-01T00:00:00Z" },
      accounts: [{ id: "acc", householdId: "hh", name: "Current", currencyCode: "NOK" }],
      transactions: [],
      importJobs: [],
      monthlyCategoryTargets: [],
      createdAtIso: "2026-05-01T00:00:00Z",
    });

    expect(snapshot.metadata.version).toBe("29");
    expect(validateBackupSnapshot(snapshot, "synthetic-v29.json")).toMatchObject({
      metadata: { version: "29" },
    });
    const previousSnapshot = { ...snapshot, metadata: { ...snapshot.metadata, version: "27" } };
    expect(validateBackupSnapshot(previousSnapshot, "synthetic-v27.json").metadata.version).toBe("27");
    const lastSnapshot = { ...snapshot, metadata: { ...snapshot.metadata, version: "28" } };
    expect(validateBackupSnapshot(lastSnapshot, "synthetic-v28.json").metadata.version).toBe("28");

    const unsupportedSnapshot = { ...snapshot, metadata: { ...snapshot.metadata, version: "30" } };
    expect(() => validateBackupSnapshot(unsupportedSnapshot, "synthetic-v30.json")).toThrow(
      /unsupported snapshot version/i
    );
  });

  it.each(["1", "26"] as const)(
    "rejects a fixed-two-decimal version %s snapshot before interpreting it",
    (version) => {
      const snapshot = buildBackupSnapshot({
        household: { id: "hh", name: "Synthetic", createdAtIso: "2026-01-01T00:00:00Z" },
        accounts: [{ id: "acc", householdId: "hh", name: "Current", currencyCode: "NOK" }],
        transactions: [],
        importJobs: [],
        monthlyCategoryTargets: [],
        createdAtIso: "2026-05-01T00:00:00Z",
      });
      snapshot.metadata.version = version;

      expect(() => validateBackupSnapshot(snapshot, "synthetic.json")).toThrow(
        /unsupported snapshot version/i
      );
    }
  );
});
