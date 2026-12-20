import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cpus, arch, release, totalmem } from "node:os";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import type { Transaction } from "../../domain/types.js";
import { createMortgageIdentityFingerprinter } from "../../domain/import/mortgageIdentityFingerprint.js";
import { createLocalLedgerDatabase } from "../../app/backup/localLedgerSqlite.js";
import { createMortgageBankImportService } from "../../app/mortgageBankImportService.js";
import { createMortgageReconciliationService } from "../../app/mortgageReconciliationService.js";
import {
  MORTGAGE_ASSOCIATION_BENCHMARK_NAME,
  MORTGAGE_ASSOCIATION_BENCHMARK_VERSION,
  MORTGAGE_ASSOCIATION_MIN_TRANSACTION_COUNT,
  type MortgageAssociationBenchmarkHostProfile,
  type MortgageAssociationBenchmarkResult,
} from "./mortgageAssociationBenchmarkContract.js";

const ADDITIONAL_ACCOUNT_COUNT = 4;
const ADDITIONAL_TRANSACTIONS_PER_ACCOUNT = 250;
const MONTHLY_PAYMENT_COUNT = 24;
const HOUSEHOLD_ID = "synthetic-benchmark-household";
const LOAN_REFERENCE = "synthetic-loan-reference-2025";
const PAYMENT_MINOR = 1_100_000;
const PAYMENT_MONTHS = [
  "Januar", "Februar", "Mars", "April", "Mai", "Juni",
  "Juli", "August", "September", "Oktober", "November", "Desember",
] as const;
const NORWEGIAN_MERCHANTS = [
  "KIWI", "REMA 1000", "Coop Extra", "Ruter", "Vy",
  "Telenor", "Fjordkraft", "Apotek 1", "Vinmonopolet", "Norsk Tipping",
] as const;

export interface MortgageAssociationBenchmarkOptions {
  targetAccountTransactionCount?: number;
  projectRoot?: string;
}

interface SyntheticTransactionSet {
  accounts: Array<{ id: string; householdId: string; name: string; currencyCode: "NOK" }>;
  transactions: Transaction[];
  mortgageTransactionIds: Set<string>;
}

function assertTransactionCount(count: number): void {
  if (!Number.isInteger(count) || count < MORTGAGE_ASSOCIATION_MIN_TRANSACTION_COUNT) {
    throw new RangeError(
      `Mortgage association benchmark requires a target account transaction count of at least ${MORTGAGE_ASSOCIATION_MIN_TRANSACTION_COUNT.toLocaleString("en-US")}.`
    );
  }
}

function monthPeriod(index: number): { year: number; month: number; yearMonth: string } {
  const year = 2025 + Math.floor(index / 12);
  const month = (index % 12) + 1;
  return {
    year,
    month,
    yearMonth: `${year}-${String(month).padStart(2, "0")}`,
  };
}

function makeTransaction(
  id: string,
  accountId: string,
  bookedAtIso: string,
  amountMinor: number,
  merchantRaw: string,
  sourceReference?: string
): Transaction {
  return {
    id,
    householdId: HOUSEHOLD_ID,
    accountId,
    bookedAtIso,
    amountMinor,
    currencyCode: "NOK",
    merchantRaw,
    ...(sourceReference !== undefined ? { sourceReference } : {}),
    sourceType: "manual",
  };
}

function createSyntheticTransactions(targetAccountTransactionCount: number): SyntheticTransactionSet {
  const accountIds = [
    "synthetic-current-account",
    ...Array.from({ length: ADDITIONAL_ACCOUNT_COUNT }, (_, index) =>
      `synthetic-savings-account-${index + 1}`
    ),
  ];
  const accounts = accountIds.map((id, index) => ({
    id,
    householdId: HOUSEHOLD_ID,
    name: index === 0 ? "Synthetic brukskonto" : `Synthetic sparekonto ${index}`,
    currencyCode: "NOK" as const,
  }));
  const transactions: Transaction[] = [];
  const mortgageTransactionIds = new Set<string>();

  for (let index = 0; index < MONTHLY_PAYMENT_COUNT; index += 1) {
    const { yearMonth } = monthPeriod(index);
    const id = `synthetic-mortgage-payment-${String(index + 1).padStart(2, "0")}`;
    mortgageTransactionIds.add(id);
    transactions.push(makeTransaction(
      id,
      accountIds[0]!,
      `${yearMonth}-15`,
      -PAYMENT_MINOR,
      "Fjordbank boliglån",
      LOAN_REFERENCE
    ));
  }

  for (let index = 0; transactions.length < targetAccountTransactionCount; index += 1) {
    const { yearMonth } = monthPeriod(index % MONTHLY_PAYMENT_COUNT);
    const bookedDay = String((index * 7) % 27 + 1).padStart(2, "0");
    const amountMagnitudeMinor = 5_000 + ((index * 7_919) % 850_000);
    const amountMinor = index % 11 === 0
      ? 75_000 + (index % 8) * 10_000
      : -amountMagnitudeMinor;
    const merchant = NORWEGIAN_MERCHANTS[index % NORWEGIAN_MERCHANTS.length]!;
    transactions.push(makeTransaction(
      `synthetic-household-transaction-${String(index + 1).padStart(5, "0")}`,
      accountIds[0]!,
      `${yearMonth}-${bookedDay}`,
      amountMinor,
      `${merchant} ${index % 97 + 1}`
    ));
  }

  for (let accountIndex = 1; accountIndex < accountIds.length; accountIndex += 1) {
    for (let index = 0; index < ADDITIONAL_TRANSACTIONS_PER_ACCOUNT; index += 1) {
      const { yearMonth } = monthPeriod(index % MONTHLY_PAYMENT_COUNT);
      const bookedDay = String((index * 11) % 27 + 1).padStart(2, "0");
      const amountMagnitudeMinor = 8_000 + ((index * 4_997) % 400_000);
      const amountMinor = index % 13 === 0 ? amountMagnitudeMinor : -amountMagnitudeMinor;
      const merchant = NORWEGIAN_MERCHANTS[(index + accountIndex) % NORWEGIAN_MERCHANTS.length]!;
      transactions.push(makeTransaction(
        `synthetic-other-account-${accountIndex}-${String(index + 1).padStart(4, "0")}`,
        accountIds[accountIndex]!,
        `${yearMonth}-${bookedDay}`,
        amountMinor,
        `${merchant} ${index % 83 + 1}`
      ));
    }
  }

  return { accounts, transactions, mortgageTransactionIds };
}

function createSyntheticScheduleHtml(): string {
  const rows = Array.from({ length: MONTHLY_PAYMENT_COUNT }, (_, index) => {
    const { year, month } = monthPeriod(index);
    const balanceMinor = 5_000_000 - (index + 1) * 9_000;
    const balance = `${String(balanceMinor).replace(/\B(?=(\d{3})+(?!\d))/g, " ")},00`;
    return `<tr><td>${PAYMENT_MONTHS[index % PAYMENT_MONTHS.length]} ${year}</td>` +
      `<td>15.${String(month).padStart(2, "0")}.${year}</td><td>9 000,00</td>` +
      `<td>1 980,00</td><td>20,00</td><td>11 000,00</td><td>${balance}</td></tr>`;
  }).join("");

  return `<h1>Nedbetalingsplan</h1>` +
    `<dl><dt>Utskriftsdato</dt><dd>02.01.2027</dd>` +
    `<dt>Inngående saldo</dt><dd>5000000,00</dd>` +
    `<dt>Lånenummer</dt><dd>${LOAN_REFERENCE}</dd>` +
    `<dt>Lånevaluta</dt><dd>NOK</dd></dl>` +
    `<table><tr><th>Termin</th><th>Forfallsdato</th><th>Avdrag</th>` +
    `<th>Renter</th><th>Gebyr</th><th>Terminbeløp</th><th>Restgjeld</th></tr>${rows}</table>`;
}

function median(values: readonly number[]): number {
  const ordered = [...values].sort((left, right) => left - right);
  const middle = Math.floor(ordered.length / 2);
  return ordered.length % 2 === 0
    ? (ordered[middle - 1]! + ordered[middle]!) / 2
    : ordered[middle]!;
}

function getHostProfile(): MortgageAssociationBenchmarkHostProfile {
  const processors = cpus();
  return {
    platform: process.platform,
    osRelease: release(),
    architecture: arch(),
    cpuModel: processors[0]?.model ?? "unknown",
    logicalCpuCount: processors.length,
    totalMemoryBytes: totalmem(),
  };
}

function getServiceSourceDigest(servicePath: string): string {
  return createHash("sha256").update(readFileSync(servicePath)).digest("hex");
}

export async function runMortgageAssociationBenchmark(
  options: MortgageAssociationBenchmarkOptions = {}
): Promise<MortgageAssociationBenchmarkResult> {
  const targetAccountTransactionCount = options.targetAccountTransactionCount ?? 10_000;
  assertTransactionCount(targetAccountTransactionCount);

  const projectRoot = resolve(options.projectRoot ?? process.cwd());
  const localRoot = join(projectRoot, "local");
  mkdirSync(localRoot, { recursive: true });
  const scratchDirectory = mkdtempSync(join(localRoot, "mortgage-association-benchmark-"));
  const schedulePath = join(scratchDirectory, "synthetic-mortgage-schedule.html");
  const serviceSourcePath = join(projectRoot, "src", "app", "mortgageReconciliationService.ts");
  const serviceSourceSha256 = getServiceSourceDigest(serviceSourcePath);
  const runStartedAt = performance.now();
  const fixtureStartedAt = performance.now();
  const syntheticData = createSyntheticTransactions(targetAccountTransactionCount);
  const scheduleHtml = createSyntheticScheduleHtml();
  const fixtureSha256 = createHash("sha256")
    .update(JSON.stringify(syntheticData.transactions))
    .update(scheduleHtml)
    .digest("hex");
  const fixtureGenerationMs = performance.now() - fixtureStartedAt;
  writeFileSync(schedulePath, scheduleHtml, "utf8");

  let database: ReturnType<typeof createLocalLedgerDatabase> | undefined;

  try {
    const databaseStartedAt = performance.now();
    database = createLocalLedgerDatabase({
      dbPath: join(scratchDirectory, "synthetic-ledger.sqlite"),
      seedData: {
        household: {
          id: HOUSEHOLD_ID,
          name: "Synthetic Norwegian household",
          createdAtIso: "2025-01-01T00:00:00.000Z",
        },
        accounts: syntheticData.accounts,
        transactions: syntheticData.transactions,
        importJobs: [],
        monthlyCategoryTargets: [],
      },
      mortgageIdentityFingerprinter: createMortgageIdentityFingerprinter(
        new Uint8Array(32).fill(0x5a)
      ),
    });
    const databaseSeedMs = performance.now() - databaseStartedAt;

    const evidenceImportStartedAt = performance.now();
    const coverage = {
      startDateIso: "2025-01-01",
      endDateIso: "2027-01-31",
      currencyCode: "NOK",
      sourceName: "Synthetic Norwegian bank statement",
      sourceType: "manual" as const,
      confirmed: true,
      confirmedAtIso: "2027-02-01T00:00:00.000Z",
    };
    for (const [index, account] of syntheticData.accounts.entries()) {
      database.saveAccountStatementCoveragePeriod({
        ...coverage,
        id: `synthetic-coverage-${index + 1}`,
        accountId: account.id,
      });
    }
    const importer = createMortgageBankImportService(database);
    const evidencePreview = await importer.previewFiles({
      filePaths: [schedulePath],
      target: {
        kind: "new-source-only",
        label: "Synthetic mortgage",
        currencyCode: "NOK",
      },
      attachmentConfirmed: true,
    });
    const acceptedEvidence = importer.acceptPreview(evidencePreview.previewId, true);
    const evidenceImportMs = performance.now() - evidenceImportStartedAt;

    const reconciliation = createMortgageReconciliationService(database);
    const context = {
      householdId: HOUSEHOLD_ID,
      loanId: acceptedEvidence.loanId,
      accountId: syntheticData.accounts[0]!.id,
    };
    const snapshotBeforeAutomatic = database.loadLedgerSnapshotData();
    const automaticStartedAt = performance.now();
    reconciliation.savePaymentScope({ ...context, scope: "full" });
    const automaticDecisions = reconciliation.associateAutomaticPayments(context);
    const automaticPreview = reconciliation.previewAutomaticMatches(context);
    const automaticWorkflowMs = performance.now() - automaticStartedAt;
    const automaticLinks = automaticPreview.associations.filter((association) => association.status === "linked");
    const automaticIds = new Set(automaticLinks.map((association) => association.transactionId));
    const allAutomaticLinksUseExpectedSyntheticTransactions =
      automaticDecisions.length === MONTHLY_PAYMENT_COUNT && automaticLinks.length === MONTHLY_PAYMENT_COUNT &&
      automaticIds.size === MONTHLY_PAYMENT_COUNT &&
      [...automaticIds].every((id) => syntheticData.mortgageTransactionIds.has(id));
    if (!allAutomaticLinksUseExpectedSyntheticTransactions) {
      throw new Error("Synthetic automatic mortgage association did not preserve the expected links.");
    }
    database.replaceLedgerSnapshotData(snapshotBeforeAutomatic);
    const associationWorkflowStartedAt = performance.now();
    const initialPreviewStartedAt = performance.now();
    const initialPreview = reconciliation.previewAutomaticMatches(context);
    const initialPreviewMs = performance.now() - initialPreviewStartedAt;

    if (initialPreview.matches.length !== MONTHLY_PAYMENT_COUNT ||
        initialPreview.cashEvents.length !== MONTHLY_PAYMENT_COUNT) {
      throw new Error(
        `Synthetic mortgage preview correctness failed: expected ${MONTHLY_PAYMENT_COUNT} matches and cash events, received ${initialPreview.matches.length} and ${initialPreview.cashEvents.length}.`
      );
    }
    const initialTransactionIds = initialPreview.matches.map((match) => match.transactionId);
    if (new Set(initialTransactionIds).size !== MONTHLY_PAYMENT_COUNT ||
        initialPreview.matches.some((match) =>
          !syntheticData.mortgageTransactionIds.has(match.transactionId) ||
          match.currencyCode !== "NOK" ||
          match.scheduledAmountMinor !== PAYMENT_MINOR ||
          match.bookedAmountMinor !== -PAYMENT_MINOR
        )) {
      throw new Error("Synthetic mortgage preview did not uniquely match the expected NOK payments.");
    }

    const confirmationDurations: number[] = [];
    for (const proposal of initialPreview.matches) {
      const confirmationStartedAt = performance.now();
      const decision = reconciliation.confirmAutomaticMatch({ ...context, proposal });
      confirmationDurations.push(performance.now() - confirmationStartedAt);
      if (decision.action !== "confirm" || decision.transactionId !== proposal.transactionId) {
        throw new Error("Synthetic mortgage confirmation did not preserve its expected transaction link.");
      }
    }
    const confirmationsMs = confirmationDurations.reduce((total, duration) => total + duration, 0);

    const finalPreviewStartedAt = performance.now();
    const finalPreview = reconciliation.previewAutomaticMatches(context);
    const finalPreviewMs = performance.now() - finalPreviewStartedAt;
    const linkedAssociations = finalPreview.associations
      .filter((association) => association.status === "linked");
    const linkedTransactionIds = linkedAssociations.map((association) => association.transactionId);
    const allConfirmedLinksUseExpectedSyntheticTransactions =
      linkedAssociations.length === MONTHLY_PAYMENT_COUNT &&
      new Set(linkedTransactionIds).size === MONTHLY_PAYMENT_COUNT &&
      linkedTransactionIds.every((transactionId) =>
        syntheticData.mortgageTransactionIds.has(transactionId)
      );

    if (!allConfirmedLinksUseExpectedSyntheticTransactions) {
      throw new Error(
        `Synthetic mortgage association correctness failed: expected ${MONTHLY_PAYMENT_COUNT} unique linked synthetic payments, received ${linkedAssociations.length}.`
      );
    }

    const totalAssociationWorkflowMs = performance.now() - associationWorkflowStartedAt;
    const totalRunMs = performance.now() - runStartedAt;
    const serviceSourceSha256After = getServiceSourceDigest(serviceSourcePath);
    return {
      metadata: {
        contractVersion: MORTGAGE_ASSOCIATION_BENCHMARK_VERSION,
        benchmarkName: MORTGAGE_ASSOCIATION_BENCHMARK_NAME,
        syntheticOnly: true,
        noNetworkByDefault: true,
        referenceProfile: {
          selectedByOwner: "current-windows-pc",
          minimumSupportedWindows: "Windows 11 Home or Pro 25H2 or newer",
          priorHardwareProxy: "2-vCPU/4-GiB Windows VM; not used for this run",
          performanceThresholdPolicy: "measurement-only",
        },
        targetAccountTransactionCount,
        totalHouseholdTransactionCount: syntheticData.transactions.length,
        accountCount: syntheticData.accounts.length,
        scheduledPaymentCount: MONTHLY_PAYMENT_COUNT,
        fixtureSha256,
        serviceSourceSha256,
        serviceSourceStableDuringRun: serviceSourceSha256 === serviceSourceSha256After,
        hostProfile: getHostProfile(),
      },
      metrics: {
        automaticAssociation: {
          linkedCount: automaticLinks.length,
          allLinksUseExpectedSyntheticTransactions: allAutomaticLinksUseExpectedSyntheticTransactions,
          workflowMs: automaticWorkflowMs,
        },
        correctness: {
          previewMatchCount: initialPreview.matches.length,
          previewCashEventCount: initialPreview.cashEvents.length,
          confirmedAssociationCount: confirmationDurations.length,
          linkedAssociationCount: linkedAssociations.length,
          allConfirmedLinksUseExpectedSyntheticTransactions,
        },
        timings: {
          fixtureGenerationMs,
          databaseSeedMs,
          evidenceImportMs,
          initialPreviewMs,
          confirmationsMs,
          confirmationMinMs: Math.min(...confirmationDurations),
          confirmationMedianMs: median(confirmationDurations),
          confirmationMaxMs: Math.max(...confirmationDurations),
          finalPreviewMs,
          totalAssociationWorkflowMs,
          totalRunMs,
        },
        processPeakRssKiB: process.resourceUsage().maxRSS,
        processPeakRssScope: "whole-process-including-module-load-and-setup",
      },
    };
  } finally {
    database?.close();
    rmSync(scratchDirectory, { recursive: true, force: true });
  }
}
