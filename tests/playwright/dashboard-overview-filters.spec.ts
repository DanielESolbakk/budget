import { test as base, expect } from "./fixtures/electron.js";
import { createLocalLedgerDatabase } from "../../src/app/backup/localLedgerSqlite.js";
import { dirname, join } from "node:path";

const test = base.extend({
  databasePath: async ({ databasePath }, use) => {
    const householdId = "sample-hh";
    const database = createLocalLedgerDatabase({
      dbPath: databasePath,
      seedData: {
        household: { id: householdId, name: "Synthetic household", createdAtIso: "2026-01-01T00:00:00Z" },
        accounts: [
          { id: "current", householdId, name: "Current", currencyCode: "NOK" },
          { id: "savings", householdId, name: "Savings", currencyCode: "NOK" },
        ],
        transactions: [
          { id: "may-current", householdId, accountId: "current", bookedAtIso: "2026-05-10",
            amountMinor: -1000, currencyCode: "NOK", merchantRaw: "SYNTHETIC KIWI", categoryId: "groceries" },
          { id: "may-savings", householdId, accountId: "savings", bookedAtIso: "2026-05-11",
            amountMinor: -4000, currencyCode: "NOK", merchantRaw: "SYNTHETIC SHOP", categoryId: "transport" },
          { id: "april-current", householdId, accountId: "current", bookedAtIso: "2026-04-10",
            amountMinor: -2000, currencyCode: "NOK", merchantRaw: "SYNTHETIC APRIL", categoryId: "groceries" },
          { id: "march-eur", householdId, accountId: "current", bookedAtIso: "2026-03-10",
            amountMinor: -1500, currencyCode: "EUR", merchantRaw: "SYNTHETIC EURO" },
          { id: "march-unknown", householdId, accountId: "current", bookedAtIso: "2026-03-11",
            amountMinor: -500, merchantRaw: "SYNTHETIC LEGACY" },
        ],
        importJobs: [],
        monthlyCategoryTargets: [{ yearMonth: "2026-05", categoryId: "groceries", targetMinor: 5000 }],
      },
    });
    database.close();
    await use(databasePath);
  },
});

test("filters the monthly overview without changing the household target", async ({ window, dashboard }) => {
  await window.clock.setFixedTime(new Date("2026-06-15T12:00:00Z"));
  await dashboard.selectMonth("2026-05");
  await expect(dashboard.expenseValue).toContainText("50,00");
  await expect(dashboard.monthlyComparison).toContainText("increased by 30,00");
  await window.getByText("Filter overview", { exact: true }).focus();
  await window.keyboard.press("Enter");
  await expect(window.getByLabel("Overview currency").getByRole("option", { name: "EUR" })).toHaveCount(1);
  await window.getByLabel("Overview account").selectOption("current");
  await expect(dashboard.expenseValue).toContainText("10,00");
  await expect(dashboard.monthlyComparison).toContainText("decreased by 10,00");
  await window.locator("summary").filter({ hasText: "Filter overview" }).click();
  await expect(window.locator("summary").filter({ hasText: "Filter overview" })).toContainText("Current");
  await window.locator("summary").filter({ hasText: "Filter overview" }).click();
  await expect(window.getByRole("region", { name: "Target vs Actual" })).toHaveCount(0);
  await expect(window.getByText(/target comparisons.*household/i)).toBeVisible();
  await dashboard.selectMonth("2026-04");
  await expect(window.getByLabel("Overview account")).toHaveValue("current");
  await expect(dashboard.expenseValue).toContainText("20,00");
  await window.getByLabel("Overview account").selectOption("");
  await dashboard.selectMonth("2026-05");
  await expect(dashboard.expenseValue).toContainText("50,00");
  await expect(window.getByRole("region", { name: "Target vs Actual" })).toBeVisible();
  await window.getByLabel("Overview currency").selectOption("EUR");
  await expect(dashboard.monthlyTotalsSection.getByRole("status", { name: "Monthly activity" }))
    .toContainText("No activity matches the overview filters for this month.");
});

test("keeps ledger filters independent and resets overview filters after restore", async ({
  window, dashboard, appShell, ledger, recovery, databasePath, electronApp,
}) => {
  const captureFinancialState = () => window.evaluate(async () => {
    const api = (globalThis as typeof globalThis & {
      budgetApi: {
        ledger: { list: (query: Record<string, unknown>) => Promise<{ transactions: unknown[] }> };
        categoryTargets: { listByMonth: (yearMonth: string) => Promise<unknown[]> };
      };
    }).budgetApi;
    const [ledger, targets] = await Promise.all([
      api.ledger.list({}),
      api.categoryTargets.listByMonth("2026-05"),
    ]);
    return {
      transactions: ledger.transactions,
      targets,
    };
  });
  const stateBeforeFilters = await captureFinancialState();

  await appShell.openWorkspace("Transactions");
  await ledger.openMoreFilters();
  await ledger.accountInput.selectOption("savings");
  await expect(ledger.transaction("SYNTHETIC SHOP")).toBeVisible();
  await expect(ledger.transaction("SYNTHETIC KIWI")).toHaveCount(0);

  await appShell.openWorkspace("Review");
  await dashboard.selectMonth("2026-05");
  await window.getByText("Filter overview", { exact: true }).click();
  await window.getByLabel("Overview account").selectOption("current");
  await expect(dashboard.expenseValue).toContainText("10,00");

  await appShell.openWorkspace("Transactions");
  await expect(ledger.accountInput).toHaveValue("savings");
  await expect(ledger.transaction("SYNTHETIC SHOP")).toBeVisible();
  await expect(ledger.transaction("SYNTHETIC KIWI")).toHaveCount(0);

  await appShell.openWorkspace("Data safety");
  const snapshotPath = join(dirname(databasePath), "overview-restore.json");
  await recovery.backupPathInput.fill(snapshotPath);
  await recovery.backupCreateButton.click();
  await expect(recovery.backupSuccess).toBeVisible();
  await recovery.restorePathInput.fill(snapshotPath);
  await recovery.reviewSnapshotButton.click();
  await expect(recovery.snapshotReviewSuccess).toBeVisible();
  await electronApp.evaluate(() => {
    process.env["BUDGET_TEST_DASHBOARD_REFRESH_FAILURE"] = "1";
  });
  window.once("dialog", async (dialog) => await dialog.accept());
  await recovery.restoreButton.click();
  await expect(recovery.restoreSuccess).toBeVisible();
  await appShell.openWorkspace("Review");
  await expect(window.getByText("Household ledger unavailable")).toBeVisible();
  await expect(dashboard.monthlyTotalsSection).toHaveCount(0);
  await electronApp.evaluate(() => {
    delete process.env["BUDGET_TEST_DASHBOARD_REFRESH_FAILURE"];
  });
  await window.getByRole("button", { name: "Try again" }).click();
  await expect(dashboard.expenseValue).toContainText("50,00");
  await window.getByText("Filter overview", { exact: true }).click();
  await expect(window.getByLabel("Overview account")).toHaveValue("");
  await expect(window.getByLabel("Overview currency")).toHaveValue("");
  await expect(dashboard.targetVsActualSection).toBeVisible();
  expect(await captureFinancialState()).toEqual(stateBeforeFilters);
});

test("keeps unknown currency visible outside filtered totals at compact width", async ({ window, dashboard, electronApp }) => {
  await window.setViewportSize({ width: 390, height: 844 });
  await dashboard.selectMonth("2026-03");
  await window.getByText("Filter overview", { exact: true }).click();
  await window.getByLabel("Overview currency").selectOption("NOK");
  await expect(dashboard.monthlyTotalsSection.getByRole("status").filter({ hasText: "Incomplete NOK subtotal" }))
    .toContainText("Currency is unknown");
  await expect(dashboard.expenseValue).toContainText("0,00");
  await window.getByText(/Unclassified currency transactions/).click();
  await expect(dashboard.monthlyTotalsSection.getByText(/SYNTHETIC LEGACY/)).toContainText("-5.00 (currency unknown)");
  await expect(dashboard.monthlyTotalsSection.getByText(/SYNTHETIC EURO/)).toHaveCount(0);
  expect(await window.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth))
    .toBe(true);
  await window.setViewportSize({ width: 1280, height: 800 });
  await electronApp.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.webContents.setZoomFactor(2);
  });
  await expect(window.getByLabel("Overview currency")).toBeVisible();
  await expect.poll(() => window.evaluate(() =>
    document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});
