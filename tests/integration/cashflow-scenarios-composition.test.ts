import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildNokMonthlyReport, queryHouseholdDashboardData, queryHouseholdDashboardView } from "../../src/app/dashboardApi.js";
import { createLocalLedgerDatabase } from "../../src/app/backup/localLedgerSqlite.js";
import { createCashflowScenarioService } from "../../src/app/cashflowScenarioService.js";
import { exportLedgerCsvToFile } from "../../src/app/exportCsv.js";
import { createLoanRegistry } from "../../src/app/loanRegistry.js";
import { createMortgageBankImportService } from "../../src/app/mortgageBankImportService.js";
import { createPropertyRegistry } from "../../src/app/propertyRegistry.js";
import { createRecurringCommitmentService } from "../../src/app/recurringCommitmentService.js";
import type {
  AccountBalanceCheckpoint,
  AccountStatementCoveragePeriod,
  Household,
  Transaction,
} from "../../src/domain/types.js";

const household: Household = {
  id: "household-cashflow-scenarios",
  name: "Synthetic household",
  createdAtIso: "2026-01-01T00:00:00.000Z",
};

const account = {
  id: "account-nok",
  householdId: household.id,
  name: "Synthetic current account",
  currencyCode: "NOK",
};

const transactions: Transaction[] = [
  {
    id: "income-january",
    householdId: household.id,
    accountId: account.id,
    bookedAtIso: "2026-01-15T12:00:00.000Z",
    amountMinor: 50_000,
    merchantRaw: "Synthetic January income",
    currencyCode: "NOK",
    sourceType: "manual",
  },
  {
    id: "income-february",
    householdId: household.id,
    accountId: account.id,
    bookedAtIso: "2026-02-15T12:00:00.000Z",
    amountMinor: 40_000,
    merchantRaw: "Synthetic February income",
    currencyCode: "NOK",
    sourceType: "manual",
  },
  {
    id: "income-march",
    householdId: household.id,
    accountId: account.id,
    bookedAtIso: "2026-03-10T12:00:00.000Z",
    amountMinor: 30_000,
    merchantRaw: "Synthetic March income",
    currencyCode: "NOK",
    sourceType: "manual",
  },
];

const period: AccountStatementCoveragePeriod = {
  id: "coverage-february",
  accountId: account.id,
  startDateIso: "2026-02-01",
  endDateIso: "2026-02-28",
  currencyCode: "NOK",
  sourceName: "Synthetic February statement",
  sourceType: "manual",
  confirmed: true,
  confirmedAtIso: "2026-03-01T08:00:00.000Z",
};

const openingBalance: AccountBalanceCheckpoint = {
  id: "balance-opening",
  accountId: account.id,
  dateIso: "2026-02-01",
  currencyCode: "NOK",
  balanceMinor: 160_000,
  source: "Synthetic statement",
  recordedAtIso: "2026-03-01T08:00:00.000Z",
};

const closingBalance: AccountBalanceCheckpoint = {
  id: "balance-closing",
  accountId: account.id,
  dateIso: "2026-02-28",
  currencyCode: "NOK",
  balanceMinor: 200_000,
  source: "Synthetic statement",
  recordedAtIso: "2026-03-01T08:00:00.000Z",
};

const networkFetch = vi.fn(() => {
  throw new Error("Network access is not allowed in cashflow scenario tests.");
});

function openLedger(dbPath: string, ledgerTransactions: Transaction[] = transactions) {
  return createLocalLedgerDatabase({
    dbPath,
    seedData: {
      household,
      accounts: [account],
      transactions: ledgerTransactions,
      importJobs: [],
      monthlyCategoryTargets: [],
    },
  });
}

function verifyFebruaryBalance(
  ledger: ReturnType<typeof openLedger>,
  closingBalanceMinor = closingBalance.balanceMinor
): void {
  ledger.saveAccountStatementCoveragePeriod(period);
  ledger.appendAccountBalanceCheckpoint(openingBalance);
  ledger.appendAccountBalanceCheckpoint({ ...closingBalance, balanceMinor: closingBalanceMinor });
}

function addConfirmedRent(ledger: ReturnType<typeof openLedger>): void {
  const service = createRecurringCommitmentService(ledger, {
    createId: () => "commitment-rent",
    now: () => new Date("2026-03-15T08:00:00.000Z"),
  });
  const commitment = service.create({
    description: "Synthetic rent",
    currencyCode: "NOK",
    amountMinor: 20_000,
    isVariable: false,
    cadence: "monthly",
    firstDueDateIso: "2026-04-15",
    activeFromIso: "2026-03-15",
  });
  service.confirm(commitment.id);
}

function historicalMarchReport(ledger: ReturnType<typeof openLedger>) {
  return buildNokMonthlyReport({
    transactions: ledger.getTransactionsForMonth(household.id, "2026-03"),
    accounts: ledger.getAccountsForHousehold(household.id),
    rates: ledger.listExchangeRates(),
    yearMonth: "2026-03",
  });
}

beforeEach(() => {
  networkFetch.mockClear();
  vi.stubGlobal("fetch", networkFetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("cashflow scenario composition", () => {
  it("keeps accepted mortgage evidence valid after a hypothetical expense and property rename", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-scenario-control-"));
    const ledger = openLedger(join(directory, "ledger.sqlite"));
    try {
      verifyFebruaryBalance(ledger);
      const propertyRegistry = createPropertyRegistry(ledger, {
        createId: () => "property-home",
        now: () => new Date("2026-03-15T08:00:00.000Z"),
      });
      const property = propertyRegistry.create({ label: "Synthetic home" });
      const loans = createLoanRegistry(ledger, {
        createId: () => "loan-scenario-control",
        now: () => new Date("2026-03-15T08:00:00.000Z"),
      });
      const loan = loans.create({
        label: "Synthetic mortgage",
        propertyId: property.id,
        principalMinor: 10_000_000,
        annualInterestRateBasisPoints: 500,
        termMonths: 300,
        paymentAmountMinor: 110_000,
        paymentFrequency: "monthly",
        currencyCode: "NOK",
      });
      const importer = createMortgageBankImportService(ledger, {
        now: () => new Date("2026-03-05T12:00:00.000Z"),
      });
      const fixtures = join(process.cwd(), "tests", "fixtures", "synthetic");
      const detailsPath = join(directory, "details.html");
      const schedulePath = join(directory, "schedule.html");
      writeFileSync(detailsPath, readFileSync(
        join(fixtures, "rogaland-2026-11-mortgage-details-dated.html"), "utf8"
      ).replace("21.11.2026", "01.03.2026"), "utf8");
      writeFileSync(schedulePath, readFileSync(
        join(fixtures, "rogaland-2026-11-mortgage-schedule.html"), "utf8"
      ).replace("November 2026", "Mars 2026").replace("Desember 2026", "April 2026"), "utf8");
      const preview = await importer.previewFiles({
        filePaths: [detailsPath, schedulePath],
        target: { kind: "existing", loanId: loan.id },
        attachmentConfirmed: true,
      });
      const accepted = importer.acceptPreview(preview.previewId);
      const before = ledger.listMortgageEvidenceVersions(household.id, loan.id);
      expect(importer.listEvidenceSummaries()).toMatchObject([{
        id: accepted.id, isActive: true, invalidatedSchedulePeriodKeys: [],
      }]);

      const scenario = createCashflowScenarioService(ledger, {
        now: () => new Date("2026-03-15T12:00:00.000Z"),
      }).getScenario({
        assumptions: [{
          id: "hypothetical-expense",
          kind: "one-time-expense",
          amountMinor: 75_000,
          currencyCode: "NOK",
          occurrenceDateIso: "2026-05-15",
        }],
        useLatestRateScenario: false,
      });
      expect(scenario).toMatchObject({
        state: "complete",
        months: expect.arrayContaining([expect.objectContaining({
          yearMonth: "2026-05",
          differenceNokMinor: -75_000,
        })]),
      });
      expect(ledger.listMortgageEvidenceVersions(household.id, loan.id)).toEqual(before);
      expect(importer.listEvidenceSummaries()).toMatchObject([{
        id: accepted.id, isActive: true, invalidatedSchedulePeriodKeys: [],
      }]);

      propertyRegistry.renameProperty({ propertyId: property.id, label: "Primary home" });
      expect(propertyRegistry.list()[0]?.label).toBe("Primary home");
      expect(ledger.listMortgageEvidenceVersions(household.id, loan.id)).toEqual(before);
      expect(importer.listEvidenceSummaries()).toMatchObject([{
        id: accepted.id, isActive: true, invalidatedSchedulePeriodKeys: [],
      }]);
      expect(loans.listChanges(loan.id)).toEqual([]);
    } finally {
      ledger.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  const staleScenario = {
    state: "incomplete", baseline: null, scenario: null, months: [],
    incompleteReasons: [{ code: "forecast-horizon-not-current" }],
  };
  it.each([
    ["2026-04-30", {
      state: "complete",
      baseline: {
        monthlyCashflows: [
          { yearMonth: "2026-04", netCashflowNokMinor: 40_000 },
          { yearMonth: "2026-05", netCashflowNokMinor: 40_000 },
          { yearMonth: "2026-06", netCashflowNokMinor: 40_000 },
        ],
      },
    }],
    ["2026-05-01", staleScenario],
    ["2026-07-02", staleScenario],
  ] as const)("returns a qualified scenario for an April-starting horizon on %s", (date, expected) => {
    const directory = mkdtempSync(join(tmpdir(), "budget-cashflow-scenario-horizon-"));
    const ledger = openLedger(join(directory, "ledger.sqlite"));

    try {
      verifyFebruaryBalance(ledger);
      const before = ledger.loadLedgerSnapshotData();
      const result = createCashflowScenarioService(ledger, {
        now: () => new Date(`${date}T12:00:00.000Z`),
      }).getScenario({ assumptions: [], useLatestRateScenario: false });

      expect(result).toMatchObject(expected);
      expect(ledger.loadLedgerSnapshotData()).toEqual(before);
    } finally {
      ledger.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("withholds projections for missing FX in the input window, not for older history", () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-cashflow-scenario-history-fx-"));
    const outputPath = join(directory, "booked.csv");
    const ledger = openLedger(join(directory, "ledger.sqlite"), [
      ...transactions,
      { ...transactions[0]!, id: "older-sek", bookedAtIso: "2025-12-25", amountMinor: -1000, currencyCode: "SEK" },
      { ...transactions[0]!, id: "recent-eur", bookedAtIso: "2026-01-24", amountMinor: -1000, currencyCode: "EUR" },
    ]);

    try {
      verifyFebruaryBalance(ledger);
      ledger.upsertExchangeRate({
        id: "eur-recent", currencyCode: "EUR", rateNokPerUnit: "12",
        effectiveDate: "2026-01-25", kind: "dated", source: "Synthetic rate", provenance: "manual",
      });
      const request = { assumptions: [], useLatestRateScenario: true };
      const scenario = createCashflowScenarioService(ledger, {
        now: () => new Date("2026-03-15T12:00:00.000Z"),
      });
      const history = () => queryHouseholdDashboardData(ledger, household.id);
      expect(history().forecast).toMatchObject({ state: "incomplete", missingRateMonths: ["2026-01"] });
      expect(history().forecast).not.toHaveProperty("entries");
      expect(scenario.getScenario(request)).toMatchObject({
        state: "incomplete", baseline: null, scenario: null, months: [],
        incompleteReasons: [{
          code: "baseline-currency-history-incomplete",
          message: expect.stringMatching(/2026-01/),
        }],
      });

      ledger.upsertExchangeRate({
        id: "eur-backfill", currencyCode: "EUR", rateNokPerUnit: "10",
        effectiveDate: "2026-01-24", kind: "dated", source: "Synthetic rate", provenance: "manual",
      });
      expect(history().incompleteCurrencyMonths).toEqual(["2025-12"]);
      expect(history().forecast).toMatchObject({
        state: "available",
        entries: [
          { yearMonth: "2026-04", projectedMinor: 36_667 },
          { yearMonth: "2026-05", projectedMinor: 36_667 },
          { yearMonth: "2026-06", projectedMinor: 36_667 },
        ],
      });
      exportLedgerCsvToFile({ ledger, outputPath });
      const bookedCsv = readFileSync(outputPath, "utf8");
      const bookedTransactions = ledger.loadLedgerSnapshotData().transactions;
      ledger.saveReportingPeriodRule(household.id, { type: "fixed-day", dayOfMonth: 25 });
      expect(queryHouseholdDashboardView(ledger, household.id, "2026-01")).toMatchObject({
        snapshot: { monthlyTotals: { netMinor: 40_000 } },
      });
      expect(scenario.getScenario(request)).toMatchObject({
        state: "complete",
        baseline: {
          startingCashNokMinor: 230_000,
          monthlyCashflows: [
            { yearMonth: "2026-04", netCashflowNokMinor: 36_667, endingCashNokMinor: 266_667 },
            { yearMonth: "2026-05", netCashflowNokMinor: 36_667, endingCashNokMinor: 303_334 },
            { yearMonth: "2026-06", netCashflowNokMinor: 36_667, endingCashNokMinor: 340_001 },
          ],
        },
      });
      expect(ledger.loadLedgerSnapshotData().transactions).toEqual(bookedTransactions);
      exportLedgerCsvToFile({ ledger, outputPath });
      expect(readFileSync(outputPath, "utf8")).toBe(bookedCsv);
    } finally {
      ledger.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("compares a dated expense with the same verified balance and confirmed commitments without writes", () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-cashflow-scenario-"));
    const ledger = openLedger(join(directory, "ledger.sqlite"));

    try {
      verifyFebruaryBalance(ledger);
      addConfirmedRent(ledger);
      let loanId = 0;
      const loans = createLoanRegistry(ledger, {
        createId: () => `synthetic-loan-${++loanId}`,
        now: () => new Date("2026-03-15T08:00:00.000Z"),
      });
      const loan = loans.create({
        label: "Synthetic mortgage",
        principalMinor: 30_000_000,
        annualInterestRateBasisPoints: 500,
        termMonths: 300,
        paymentAmountMinor: 1_000_000,
        paymentFrequency: "monthly",
        currencyCode: "NOK",
      });
      loans.appendBalance({
        loanId: loan.id,
        effectiveDateIso: "2026-03-01",
        amountMinor: 29_900_000,
      });

      const beforeScenario = ledger.loadLedgerSnapshotData();
      const service = createCashflowScenarioService(ledger, {
        now: () => new Date("2026-03-15T12:00:00.000Z"),
      });
      const result = service.getScenario({
        assumptions: [{
          id: "one-time-cost",
          kind: "one-time-expense",
          amountMinor: 75_000,
          currencyCode: "NOK",
          occurrenceDateIso: "2026-05-15",
        }],
        useLatestRateScenario: false,
      });

      expect(result.state).toBe("complete");
      if (result.state !== "complete") return;
      expect(result.baseline.startingCashNokMinor).toBe(230_000);
      expect(result.baseline.monthlyCashflows).toEqual([
        { yearMonth: "2026-04", netCashflowNokMinor: 20_000, endingCashNokMinor: 250_000 },
        { yearMonth: "2026-05", netCashflowNokMinor: 20_000, endingCashNokMinor: 270_000 },
        { yearMonth: "2026-06", netCashflowNokMinor: 20_000, endingCashNokMinor: 290_000 },
      ]);
      expect(result.months[1]).toMatchObject({
        yearMonth: "2026-05",
        baselineCashflowNokMinor: 20_000,
        scenarioCashflowNokMinor: -55_000,
        differenceNokMinor: -75_000,
        baselineEndingCashNokMinor: 270_000,
        scenarioEndingCashNokMinor: 195_000,
      });
      expect(result.baseline.minimumProjectedCashNokMinor).toBe(210_000);
      expect(result.scenario.minimumProjectedCashNokMinor).toBe(155_000);
      expect(ledger.loadLedgerSnapshotData()).toEqual(beforeScenario);
      expect(networkFetch).not.toHaveBeenCalled();
    } finally {
      ledger.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("removes linked historical commitment payments before projecting future occurrences", () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-cashflow-scenario-linked-payment-"));
    const historicalRentPayment: Transaction = {
      id: "rent-payment-february",
      householdId: household.id,
      accountId: account.id,
      bookedAtIso: "2026-02-15T12:00:00.000Z",
      amountMinor: -20_000,
      merchantRaw: "Synthetic rent",
      currencyCode: "NOK",
      sourceType: "manual",
    };
    const historicalUtilityPayment: Transaction = {
      id: "utility-payment-february",
      householdId: household.id,
      accountId: account.id,
      bookedAtIso: "2026-02-20T12:00:00.000Z",
      amountMinor: -5_000,
      merchantRaw: "Synthetic utilities",
      currencyCode: "NOK",
      sourceType: "manual",
    };
    const ledger = openLedger(join(directory, "ledger.sqlite"), [
      ...transactions,
      historicalRentPayment,
      historicalUtilityPayment,
    ]);

    try {
      verifyFebruaryBalance(ledger, 175_000);
      let id = 0;
      const commitments = createRecurringCommitmentService(ledger, {
        createId: () => `linked-rent-${++id}`,
        now: () => new Date("2026-03-16T08:00:00.000Z"),
      });
      const rent = commitments.create({
        description: "Synthetic rent",
        currencyCode: "NOK",
        amountMinor: 20_000,
        isVariable: false,
        cadence: "monthly",
        firstDueDateIso: "2026-02-15",
        activeFromIso: "2026-02-01",
      });
      commitments.confirm(rent.id);
      commitments.linkPayment({
        commitmentId: rent.id,
        transactionId: historicalRentPayment.id,
        occurrenceDateIso: "2026-02-15",
      });

      const beforeScenario = ledger.loadLedgerSnapshotData();
      const result = createCashflowScenarioService(ledger, {
        now: () => new Date("2026-03-16T12:00:00.000Z"),
      }).getScenario({
        assumptions: [],
        useLatestRateScenario: false,
      });

      expect(result.state).toBe("complete");
      if (result.state !== "complete") return;
      expect(result.baseline.startingCashNokMinor).toBe(205_000);
      expect(result.baseline.monthlyCashflows).toEqual([
        { yearMonth: "2026-04", netCashflowNokMinor: 18_333, endingCashNokMinor: 223_333 },
        { yearMonth: "2026-05", netCashflowNokMinor: 18_333, endingCashNokMinor: 241_666 },
        { yearMonth: "2026-06", netCashflowNokMinor: 18_333, endingCashNokMinor: 259_999 },
      ]);
      expect(ledger.loadLedgerSnapshotData()).toEqual(beforeScenario);
      expect(networkFetch).not.toHaveBeenCalled();
    } finally {
      ledger.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("keeps linked historical payments in the baseline when no future commitment occurrence is projected", () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-cashflow-scenario-expired-link-"));
    const historicalRentPayment: Transaction = {
      id: "rent-payment-february",
      householdId: household.id,
      accountId: account.id,
      bookedAtIso: "2026-02-15T12:00:00.000Z",
      amountMinor: -20_000,
      merchantRaw: "Synthetic rent",
      currencyCode: "NOK",
      sourceType: "manual",
    };
    const ledger = openLedger(join(directory, "ledger.sqlite"), [
      ...transactions,
      historicalRentPayment,
    ]);

    try {
      verifyFebruaryBalance(ledger, 180_000);
      let id = 0;
      const commitments = createRecurringCommitmentService(ledger, {
        createId: () => `expired-rent-${++id}`,
        now: () => new Date("2026-03-16T08:00:00.000Z"),
      });
      const rent = commitments.create({
        description: "Synthetic rent",
        currencyCode: "NOK",
        amountMinor: 20_000,
        isVariable: false,
        cadence: "monthly",
        firstDueDateIso: "2026-02-15",
        activeFromIso: "2026-02-01",
        activeUntilIso: "2026-03-01",
      });
      commitments.confirm(rent.id);
      commitments.linkPayment({
        commitmentId: rent.id,
        transactionId: historicalRentPayment.id,
        occurrenceDateIso: "2026-02-15",
      });

      const result = createCashflowScenarioService(ledger, {
        now: () => new Date("2026-03-16T12:00:00.000Z"),
      }).getScenario({
        assumptions: [],
        useLatestRateScenario: false,
      });

      expect(result.state).toBe("complete");
      if (result.state !== "complete") return;
      expect(result.baseline.monthlyCashflows).toEqual([
        { yearMonth: "2026-04", netCashflowNokMinor: 33_333, endingCashNokMinor: 243_333 },
        { yearMonth: "2026-05", netCashflowNokMinor: 33_333, endingCashNokMinor: 276_666 },
        { yearMonth: "2026-06", netCashflowNokMinor: 33_333, endingCashNokMinor: 309_999 },
      ]);
    } finally {
      ledger.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("uses a selected latest rate only for scenario inputs and leaves historical reports unchanged", () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-cashflow-scenario-fx-"));
    const ledger = openLedger(join(directory, "ledger.sqlite"));

    try {
      verifyFebruaryBalance(ledger);
      addConfirmedRent(ledger);
      ledger.upsertExchangeRate({
        id: "eur-latest",
        currencyCode: "EUR",
        rateNokPerUnit: "11.5",
        effectiveDate: "2026-07-01",
        kind: "dated",
        source: "Synthetic scenario rate",
        provenance: "manual",
      });
      const historicalReportBefore = historicalMarchReport(ledger);
      const beforeScenario = ledger.loadLedgerSnapshotData();
      const ratesBefore = ledger.listExchangeRates();

      const result = createCashflowScenarioService(ledger, {
        now: () => new Date("2026-03-15T12:00:00.000Z"),
      }).getScenario({
        assumptions: [{
          id: "foreign-expense",
          kind: "one-time-expense",
          amountMinor: 10_000,
          currencyCode: "EUR",
          occurrenceDateIso: "2026-05-15",
        }],
        useLatestRateScenario: true,
      });

      expect(result.state).toBe("complete");
      if (result.state !== "complete") return;
      expect(result.appliedAssumptions).toEqual([expect.objectContaining({
        id: "foreign-expense",
        amountNokMinor: -115_000,
        isScenarioRestatement: true,
        exchangeRate: expect.objectContaining({ id: "eur-latest" }),
      })]);
      expect(result.months[1]).toMatchObject({
        baselineCashflowNokMinor: 20_000,
        scenarioCashflowNokMinor: -95_000,
        differenceNokMinor: -115_000,
      });
      expect(ledger.loadLedgerSnapshotData()).toEqual(beforeScenario);
      expect(ledger.listExchangeRates()).toEqual(ratesBefore);
      expect(historicalMarchReport(ledger)).toEqual(historicalReportBefore);
      expect(networkFetch).not.toHaveBeenCalled();
    } finally {
      ledger.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("returns an incomplete scenario when an account has no verified balance", () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-cashflow-scenario-balance-"));
    const ledger = openLedger(join(directory, "ledger.sqlite"));

    try {
      const result = createCashflowScenarioService(ledger, {
        now: () => new Date("2026-03-15T12:00:00.000Z"),
      }).getScenario({
        assumptions: [],
        useLatestRateScenario: false,
      });

      expect(result).toMatchObject({
        state: "incomplete",
        baseline: null,
        scenario: null,
        incompleteReasons: [expect.objectContaining({
          code: "missing-balance",
        })],
      });
      expect(networkFetch).not.toHaveBeenCalled();
    } finally {
      ledger.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("returns an incomplete scenario for a confirmed variable commitment with no known amount", () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-cashflow-scenario-variable-"));
    const ledger = openLedger(join(directory, "ledger.sqlite"));

    try {
      verifyFebruaryBalance(ledger);
      const service = createRecurringCommitmentService(ledger, {
        createId: () => "commitment-variable",
        now: () => new Date("2026-03-15T08:00:00.000Z"),
      });
      const commitment = service.create({
        description: "Synthetic variable bill",
        currencyCode: "NOK",
        amountMinor: null,
        isVariable: true,
        cadence: "monthly",
        firstDueDateIso: "2026-04-15",
        activeFromIso: "2026-03-15",
      });
      service.confirm(commitment.id);

      const result = createCashflowScenarioService(ledger, {
        now: () => new Date("2026-03-15T12:00:00.000Z"),
      }).getScenario({
        assumptions: [],
        useLatestRateScenario: false,
      });

      expect(result).toMatchObject({
        state: "incomplete",
        baseline: null,
        scenario: null,
        incompleteReasons: [expect.objectContaining({
          code: "unknown-variable-commitment",
          dateIso: "2026-04-15",
        })],
      });
      expect(networkFetch).not.toHaveBeenCalled();
    } finally {
      ledger.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("returns an incomplete scenario when a confirmed commitment has no eligible local rate", () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-cashflow-scenario-missing-rate-"));
    const ledger = openLedger(join(directory, "ledger.sqlite"));

    try {
      verifyFebruaryBalance(ledger);
      const commitments = createRecurringCommitmentService(ledger, {
        createId: () => "commitment-eur",
        now: () => new Date("2026-03-15T08:00:00.000Z"),
      });
      const commitment = commitments.create({
        description: "Synthetic euro rent",
        currencyCode: "EUR",
        amountMinor: 10_000,
        isVariable: false,
        cadence: "monthly",
        firstDueDateIso: "2026-04-15",
        activeFromIso: "2026-03-15",
      });
      commitments.confirm(commitment.id);

      const result = createCashflowScenarioService(ledger, {
        now: () => new Date("2026-03-15T12:00:00.000Z"),
      }).getScenario({
        assumptions: [],
        useLatestRateScenario: false,
      });

      expect(result).toMatchObject({
        state: "incomplete",
        baseline: null,
        scenario: null,
        incompleteReasons: [expect.objectContaining({
          code: "missing-exchange-rate",
          currencyCode: "EUR",
          dateIso: "2026-04-15",
        })],
      });
      expect(networkFetch).not.toHaveBeenCalled();
    } finally {
      ledger.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
