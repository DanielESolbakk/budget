export const MORTGAGE_ASSOCIATION_BENCHMARK_VERSION = 1 as const;
export const MORTGAGE_ASSOCIATION_BENCHMARK_NAME = "mortgage-association-synthetic-10k" as const;
export const MORTGAGE_ASSOCIATION_MIN_TRANSACTION_COUNT = 10_000;

export interface MortgageAssociationBenchmarkHostProfile {
  platform: NodeJS.Platform;
  osRelease: string;
  architecture: string;
  cpuModel: string;
  logicalCpuCount: number;
  totalMemoryBytes: number;
}

export interface MortgageAssociationBenchmarkResult {
  metadata: {
    contractVersion: typeof MORTGAGE_ASSOCIATION_BENCHMARK_VERSION;
    benchmarkName: typeof MORTGAGE_ASSOCIATION_BENCHMARK_NAME;
    syntheticOnly: true;
    noNetworkByDefault: true;
    referenceProfile: {
      selectedByOwner: "current-windows-pc";
      minimumSupportedWindows: "Windows 11 Home or Pro 25H2 or newer";
      priorHardwareProxy: "2-vCPU/4-GiB Windows VM; not used for this run";
      performanceThresholdPolicy: "measurement-only";
    };
    targetAccountTransactionCount: number;
    totalHouseholdTransactionCount: number;
    accountCount: number;
    scheduledPaymentCount: number;
    fixtureSha256: string;
    serviceSourceSha256: string;
    serviceSourceStableDuringRun: boolean;
    hostProfile: MortgageAssociationBenchmarkHostProfile;
  };
  metrics: {
    automaticAssociation: {
      linkedCount: number;
      allLinksUseExpectedSyntheticTransactions: boolean;
      workflowMs: number;
    };
    correctness: {
      previewMatchCount: number;
      previewCashEventCount: number;
      confirmedAssociationCount: number;
      linkedAssociationCount: number;
      allConfirmedLinksUseExpectedSyntheticTransactions: boolean;
    };
    timings: {
      fixtureGenerationMs: number;
      databaseSeedMs: number;
      evidenceImportMs: number;
      initialPreviewMs: number;
      confirmationsMs: number;
      confirmationMinMs: number;
      confirmationMedianMs: number;
      confirmationMaxMs: number;
      finalPreviewMs: number;
      totalAssociationWorkflowMs: number;
      totalRunMs: number;
    };
    processPeakRssKiB: number;
    processPeakRssScope: "whole-process-including-module-load-and-setup";
  };
}
