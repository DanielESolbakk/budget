import { describe, expect, it } from "vitest";
import { runMortgageAssociationBenchmark } from "../../src/tooling/performance/runMortgageAssociationBenchmark.js";

// This covers fixture setup and cleanup, not just the timed association workflow.
const benchmarkTestTimeoutMs = 15_000;

describe("mortgage association benchmark", () => {
  it("measures a correct 10K synthetic Norwegian mortgage association run", async () => {
    const result = await runMortgageAssociationBenchmark();

    expect(result.metadata.noNetworkByDefault).toBe(true);
    expect(result.metadata.syntheticOnly).toBe(true);
    expect(result.metadata.targetAccountTransactionCount).toBe(10_000);
    expect(result.metadata.totalHouseholdTransactionCount).toBe(11_000);
    expect(result.metadata.accountCount).toBe(5);
    expect(result.metadata.scheduledPaymentCount).toBe(24);
    expect(result.metadata.hostProfile.logicalCpuCount).toBeGreaterThan(0);
    expect(result.metadata.hostProfile.totalMemoryBytes).toBeGreaterThan(0);
    expect(result.metadata.hostProfile).not.toHaveProperty("hostname");

    expect(result.metrics.correctness).toEqual({
      previewMatchCount: 24,
      previewCashEventCount: 24,
      confirmedAssociationCount: 24,
      linkedAssociationCount: 24,
      allConfirmedLinksUseExpectedSyntheticTransactions: true,
      });
    expect(result.metrics.timings.databaseSeedMs).toBeGreaterThanOrEqual(0);
    expect(result.metrics.timings.evidenceImportMs).toBeGreaterThanOrEqual(0);
    expect(result.metrics.timings.initialPreviewMs).toBeGreaterThanOrEqual(0);
    expect(result.metrics.timings.confirmationsMs).toBeGreaterThanOrEqual(0);
    expect(result.metrics.timings.finalPreviewMs).toBeGreaterThanOrEqual(0);
    expect(result.metrics.timings.totalAssociationWorkflowMs).toBeGreaterThan(0);
    expect(result.metrics.processPeakRssKiB).toBeGreaterThan(0);
    expect(result.metrics).toMatchObject({
      automaticAssociation: {
        linkedCount: 24,
        allLinksUseExpectedSyntheticTransactions: true,
        workflowMs: expect.any(Number),
      },
    });
    expect(result.metadata.serviceSourceStableDuringRun).toBe(true);

    const output = JSON.stringify(result);
    expect(output).not.toContain("synthetic-household");
    expect(output).not.toContain("Fjordbank");
    expect(output).not.toMatch(/[A-Z]:\\/i);
  }, benchmarkTestTimeoutMs);

  it("rejects a target account transaction count below 10,000", async () => {
    await expect(runMortgageAssociationBenchmark({
      targetAccountTransactionCount: 9_999,
    })).rejects.toThrow("at least 10,000");
  });
});
