import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { _electron as electron } from "@playwright/test";
import { test, expect } from "./fixtures/electron.js";
import { LoanRegistryPage } from "./pom/LoanRegistryPage.js";
import { DashboardPage } from "./pom/DashboardPage.js";
import { LedgerPage } from "./pom/LedgerPage.js";
import { CsvImportPage } from "./pom/CsvImportPage.js";
import { AppShellPage } from "./pom/AppShellPage.js";
import { ImportHistoryPage } from "./pom/ImportHistoryPage.js";
import { ManualEntryPage } from "./pom/ManualEntryPage.js";
import { RecoveryPage } from "./pom/RecoveryPage.js";
import type { BudgetApi } from "../../src/renderer/preload.js";

test.use({ databaseSeed: "empty" });

test("opens the selected loan review from the overview and import setup reminder", async ({
  appShell,
  databasePath,
  electronApp,
  window,
}, testInfo) => {
  const accountId = await window.evaluate(async () => {
    const api = (globalThis as typeof globalThis & { budgetApi: BudgetApi }).budgetApi;
    await api.setup.create({ householdName: "Synthetic household", accountName: "Current", currencyCode: "NOK" });
    const account = (await api.accounts.getCurrent())?.accounts[0];
    if (account === undefined) throw new Error("Expected an account.");
    await api.accounts.create({ accountName: "Savings", currencyCode: "NOK" });
    return account.id;
  });
  await window.reload();
  await appShell.openWorkspace("Loans");
  const loans = new LoanRegistryPage(window);
  await loans.addLoan({
    label: "Setup reminder mortgage",
    principal: "100000",
    annualInterestRate: "5",
    termYears: "25",
    paymentAmount: "1100",
    paymentFrequency: "monthly",
    currencyCode: "NOK",
  });
  const loan = loans.loan("Setup reminder mortgage");
  const schedulePath = join(dirname(databasePath), "synthetic-setup-reminder-schedule.html");
  writeFileSync(schedulePath, `<h1>Nedbetalingsplan</h1>
    <dl><dt>Utskriftsdato</dt><dd>15.01.2026</dd><dt>Inngående saldo</dt><dd>100 000,00</dd>
      <dt>Lånenummer</dt><dd>loan-123</dd><dt>Lånevaluta</dt><dd>NOK</dd></dl>
    <table><tr><th>Termin</th><th>Forfallsdato</th><th>Avdrag</th><th>Renter</th>
      <th>Gebyr</th><th>Terminbeløp</th><th>Restgjeld</th></tr>
      <tr><td>Januar 2026</td><td>29.01.2026</td><td>1 000,00</td>
        <td>90,00</td><td>10,00</td><td>1 100,00</td><td>99 000,00</td></tr></table>`, "utf8");
  await electronApp.evaluate((_, selectedPath: string) => {
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify([selectedPath]);
  }, schedulePath);
  await loan.getByRole("button", { name: "Import mortgage evidence", exact: true }).click();
  const evidencePanel = window.getByRole("region", {
    name: "Mortgage evidence import for Setup reminder mortgage",
    exact: true,
  });
  await evidencePanel.getByRole("button", { name: "Choose mortgage HTML files", exact: true }).click();
  const evidencePreview = window.getByRole("region", {
    name: "Mortgage evidence preview for Setup reminder mortgage",
    exact: true,
  });
  await evidencePreview.getByRole("button", {
    name: "Confirm attachment to Setup reminder mortgage",
    exact: true,
  }).click();
  await evidencePreview.getByRole("button", { name: "Accept mortgage evidence", exact: true }).click();
  await expect(evidencePreview).toBeHidden();

  await loans.addLoan({
    label: "Other mortgage",
    principal: "200000",
    annualInterestRate: "5",
    termYears: "25",
    paymentAmount: "1500",
    paymentFrequency: "monthly",
    currencyCode: "NOK",
  });
  await appShell.openWorkspace("Review");
  const dashboard = new DashboardPage(window);
  await dashboard.selectMonth("2026-01");
  await window.setViewportSize({ width: 390, height: 844 });
  const overviewReviewButton = dashboard.monthlyTotalsSection.getByRole("button", {
    name: "Review payments for Setup reminder mortgage",
    exact: true,
  });
  await expect(overviewReviewButton).toBeVisible();
  const compactObligation = dashboard.monthlyTotalsSection.getByRole("list", {
    name: "Mortgage obligations", exact: true,
  }).getByRole("listitem");
  const filterToggle = dashboard.monthlyTotalsSection.getByText(/^Filter mortgages/);
  const mortgageAccount = dashboard.monthlyTotalsSection.getByRole("combobox", { name: "Mortgage account" });
  await expect(filterToggle).toBeVisible();
  await expect(mortgageAccount).toBeHidden();
  await filterToggle.focus();
  await window.keyboard.press("Enter");
  await expect(mortgageAccount).toBeVisible();
  await window.keyboard.press("Enter");
  await expect(mortgageAccount).toBeHidden();
  const plannedPrincipal = compactObligation.getByText("Planned principal 1 000,00 kr.", { exact: true });
  await expect(plannedPrincipal).toBeHidden();
  const paymentDetails = compactObligation.getByText("Payment details", { exact: true });
  await paymentDetails.focus();
  await window.keyboard.press("Enter");
  await expect(plannedPrincipal).toBeVisible();
  await window.keyboard.press("Enter");
  await expect(plannedPrincipal).toBeHidden();
  const compactSectionWidth = await dashboard.monthlyTotalsSection.evaluate((section) => ({
    scrollWidth: section.scrollWidth,
    clientWidth: section.clientWidth,
  }));
  expect(compactSectionWidth.scrollWidth).toBeLessThanOrEqual(compactSectionWidth.clientWidth + 1);
  await overviewReviewButton.focus();
  await overviewReviewButton.press("Enter");
  const review = loan.getByRole("region", { name: "Mortgage payment review", exact: true });
  await expect(review).toBeVisible();
  await expect(review.getByRole("heading", { name: "Mortgage payment review" })).toBeFocused();
  await window.setViewportSize({ width: 1280, height: 800 });
  await review.scrollIntoViewIfNeeded();
  await testInfo.attach("mortgage-payment-review-1280x800", {
    body: await window.screenshot(),
    contentType: "image/png",
  });
  await window.setViewportSize({ width: 390, height: 844 });
  await review.getByRole("button", {
    name: "Save payment account and cash scope",
    exact: true,
  }).scrollIntoViewIfNeeded();
  await testInfo.attach("mortgage-payment-review-390x844", {
    body: await window.screenshot(),
    contentType: "image/png",
  });

  await window.reload();
  const csvPath = join(dirname(databasePath), "synthetic-unconfigured-mortgage-payment.csv");
  writeFileSync(csvPath, [
    "Utført dato;Beskrivelse;Beløp ut;Valuta;Melding/KID/Fakt.nr",
    "29.01.2026;SYNTHETIC LENDER;-1100.00;NOK;9988776655",
  ].join("\n"), "utf8");
  await electronApp.evaluate((_, selectedPath: string) => {
    process.env["BUDGET_TEST_IMPORT_FILE_DIALOG"] = "csv-selected";
    process.env["BUDGET_TEST_CSV_IMPORT_PATH"] = selectedPath;
  }, csvPath);
  await appShell.openWorkspace("Import");
  const csv = new CsvImportPage(window);
  await csv.chooseFileButton.click();
  await csv.accountSelect.selectOption(accountId);
  await csv.preview(csvPath);
  await csv.confirmImportButton.click();
  await expect(csv.successStatus).toContainText("Added 1 transaction");
  const reminder = window.getByRole("region", { name: "Mortgage payment review reminder", exact: true });
  await expect(reminder).toContainText("no payment account is configured");
  await reminder.getByRole("button", {
    name: "Set up payment account for Setup reminder mortgage",
    exact: true,
  }).click();
  await expect(review).toBeVisible();
  await expect(review.getByLabel("Payment account")).toHaveValue("");
  await expect(review.getByRole("heading", { name: "Mortgage payment review" })).toBeFocused();
  await review.getByLabel("Payment account").selectOption(accountId);
  await review.getByLabel("Does this account pay the whole scheduled amount?").selectOption("full");
  await review.getByRole("button", { name: "Save payment account and cash scope", exact: true }).click();
  await expect(review).toContainText("Payment account and cash scope saved.");

  await review.getByRole("button", { name: "Find payment proposals", exact: true }).click();
  const paymentCandidate = review.getByRole("listitem").filter({ hasText: "SYNTHETIC LENDER" });
  await expect(paymentCandidate).toBeVisible();
  await paymentCandidate.getByRole("button", { name: "Link this payment", exact: true }).click();
  await expect(review).toContainText("Confirmed link");
  const detailObligation = review.getByRole("list", {
    name: "Mortgage obligations", exact: true,
  }).getByRole("listitem");
  await expect(detailObligation).toContainText("Scheduled");
  await expect(detailObligation).toContainText("Booked total");
  await expect(detailObligation).toContainText("Remaining 0,00 kr");
  await expect(detailObligation).toContainText("Difference 0,00 kr");
  await expect(detailObligation).toContainText("Unknown statement coverage");
  const compactReviewWidth = await review.evaluate((region) => ({
    scrollWidth: region.scrollWidth,
    clientWidth: region.clientWidth,
  }));
  expect(compactReviewWidth.scrollWidth).toBeLessThanOrEqual(compactReviewWidth.clientWidth + 1);

  await appShell.openWorkspace("Review");
  await dashboard.selectMonth("2026-01");
  const overviewObligation = dashboard.monthlyTotalsSection.getByRole("list", {
    name: "Mortgage obligations",
    exact: true,
  }).getByRole("listitem");
  await expect(overviewObligation).toContainText("Payment linked");
  await expect(overviewObligation).toContainText("Booked total");
  await expect(overviewObligation).toContainText("Remaining 0,00 kr");
  await expect(overviewObligation).toContainText("Difference 0,00 kr");
  await expect(overviewObligation).toContainText("Unknown statement coverage");
  await overviewObligation.scrollIntoViewIfNeeded();
  const compactOverviewWidth = await dashboard.monthlyTotalsSection.evaluate((section) => ({
    scrollWidth: section.scrollWidth,
    clientWidth: section.clientWidth,
  }));
  expect(compactOverviewWidth.scrollWidth).toBeLessThanOrEqual(compactOverviewWidth.clientWidth + 1);
  await testInfo.attach("mortgage-overview-390x844", {
    body: await window.screenshot(),
    contentType: "image/png",
  });
  await window.setViewportSize({ width: 1280, height: 800 });
  await overviewObligation.scrollIntoViewIfNeeded();
  await testInfo.attach("mortgage-overview-1280x800", {
    body: await window.screenshot(),
    contentType: "image/png",
  });
  await dashboard.filterMortgageAccount("Savings");
  await expect(dashboard.monthlyTotalsSection.getByRole("status")
    .filter({ hasText: "No mortgage obligations match" })).toBeVisible();
  await expect(dashboard.expenseValue).toContainText("1 100,00");
  await dashboard.filterMortgageAccount("Current");
  await expect(overviewObligation).toContainText("Payment linked");

  await window.getByText("Filter overview", { exact: true }).click();
  await window.getByLabel("Overview account").selectOption({ label: "Savings" });
  await expect(dashboard.expenseValue).toContainText("0,00");
  await expect(overviewObligation).toHaveCount(0);
  await dashboard.filterMortgageAccount("Savings");
  await dashboard.filterMortgageAccount("Current");
  await expect(overviewObligation).toHaveCount(0);
  await window.getByLabel("Overview account").selectOption({ label: "Current" });
  await expect(overviewObligation).toContainText("Payment linked");

  const snapshotPath = join(dirname(databasePath), "mortgage-payment-review-snapshot.json");
  await appShell.openWorkspace("Data safety");
  const recovery = new RecoveryPage(window);
  await recovery.backupPathInput.fill(snapshotPath);
  await recovery.backupCreateButton.click();
  await expect(recovery.backupSuccess).toContainText(snapshotPath);

  await appShell.openWorkspace("Import");
  const importHistory = new ImportHistoryPage(window);
  await importHistory.open();
  await importHistory.requestUndo("synthetic-unconfigured-mortgage-payment.csv");
  await importHistory.confirmUndo();
  await expect(importHistory.undoResult).toContainText("1 imported item removed.");

  await appShell.openWorkspace("Loans");
  await loans.selectLoan("Setup reminder mortgage");
  await review.getByRole("button", { name: "Find payment proposals", exact: true }).click();
  await expect(review).toContainText("needs review");
  await expect(review).toContainText("Booked transaction no longer available.");

  await electronApp.close();
  const restartedApp = await electron.launch({
    args: [
      "--lang=en-GB",
      `--user-data-dir=${join(dirname(databasePath), "electron-profile")}`,
      join(process.cwd(), "out", "main", "index.js"),
    ],
    env: {
      ...process.env,
      BUDGET_DB_PATH: databasePath,
      BUDGET_TEST_LEDGER_SEED: "empty",
      NODE_ENV: "test",
    },
  });

  try {
    const restartedWindow = await restartedApp.firstWindow();
    await restartedWindow.waitForLoadState("domcontentloaded");
    const restartedShell = new AppShellPage(restartedWindow);
    await restartedShell.openWorkspace("Data safety");
    const restartedRecovery = new RecoveryPage(restartedWindow);
    await restartedRecovery.restorePathInput.fill(snapshotPath);
    await restartedRecovery.reviewSnapshotButton.click();
    await expect(restartedRecovery.snapshotReviewSuccess).toBeVisible();
    restartedWindow.once("dialog", async (dialog) => {
      expect(dialog.type()).toBe("confirm");
      await dialog.accept();
    });
    await restartedRecovery.restoreButton.click();
    await expect(restartedRecovery.restoreSuccess).toContainText("Restore complete.");

    await restartedShell.openWorkspace("Loans");
    const restartedLoans = new LoanRegistryPage(restartedWindow);
    await restartedLoans.selectLoan("Setup reminder mortgage");
    const restoredLoan = restartedLoans.loan("Setup reminder mortgage");
    await restoredLoan.getByRole("button", { name: "Review mortgage payments", exact: true }).click();
    const restoredReview = restoredLoan.getByRole("region", {
      name: "Mortgage payment review",
      exact: true,
    });
    await expect(restoredReview.getByLabel("Payment account")).toHaveValue(accountId);
    await restoredReview.getByRole("button", { name: "Find payment proposals", exact: true }).click();
    await expect(restoredReview).toContainText("Confirmed link");
    await expect(restoredReview).toContainText("SYNTHETIC LENDER");
    await expect(restoredReview).toContainText("needs review");
    await restoredReview.getByRole("button", {
      name: "Confirm reviewed possible link",
      exact: true,
    }).click();
    await expect(restoredReview).not.toContainText("needs review");

    await restartedShell.openWorkspace("Import");
    await restartedShell.selectImportFormat("Manual transaction");
    const manualEntry = new ManualEntryPage(restartedWindow);
    await manualEntry.submitEntry({
      accountId,
      bookedAtIso: "2026-02-02",
      amountNok: "1100.00",
      merchantRaw: "SYNTHETIC MORTGAGE REFUND",
      categoryId: "",
    });
    await expect(manualEntry.successStatus).toBeVisible();
    await restartedShell.openWorkspace("Loans");
    await restartedLoans.selectLoan("Setup reminder mortgage");
    await restoredReview.getByRole("button", { name: "Find payment proposals", exact: true }).click();
    await expect(restoredReview.getByText(
      "Booked 2026-02-02: SYNTHETIC MORTGAGE REFUND, NOK 1 100,00.",
      { exact: true }
    )).toBeVisible();
    await restoredReview.getByRole("button", { name: "Link this reversal", exact: true }).click();
    await expect(restoredReview).toContainText("Explicit reversal linked");

    await restartedShell.openWorkspace("Review");
    const restoredDashboard = new DashboardPage(restartedWindow);
    await restoredDashboard.selectMonth("2026-01");
    await expect(restoredDashboard.monthlyTotalsSection.getByRole("list", {
      name: "Mortgage obligations",
      exact: true,
    })).toContainText("2026-02-02");
    await restoredDashboard.selectMonth("2026-02");
    await expect(restoredDashboard.incomeValue).toContainText(/1\s?100,00/);
    await expect(restoredDashboard.monthlyTotalsSection.getByRole("list", {
      name: "Mortgage obligations",
      exact: true,
    })).toHaveCount(0);
  } finally {
    await restartedApp.close();
  }
});

test("keeps a confirmed payment under review after import undo and corrected reimport", async ({
  appShell,
  databasePath,
  electronApp,
  window,
}) => {
  const accountId = await window.evaluate(async () => {
    const api = (globalThis as typeof globalThis & { budgetApi: BudgetApi }).budgetApi;
    await api.setup.create({ householdName: "Synthetic household", accountName: "Current", currencyCode: "NOK" });
    const account = (await api.accounts.getCurrent())?.accounts[0];
    if (account === undefined) throw new Error("Expected an account.");
    return account.id;
  });
  await window.reload();
  await appShell.openWorkspace("Loans");
  const loans = new LoanRegistryPage(window);
  await loans.addLoan({
    label: "Corrected import mortgage",
    principal: "100000",
    annualInterestRate: "5",
    termYears: "25",
    paymentAmount: "1100",
    paymentFrequency: "monthly",
    currencyCode: "NOK",
  });
  const loan = loans.loan("Corrected import mortgage");
  const schedulePath = join(dirname(databasePath), "synthetic-corrected-import-schedule.html");
  writeFileSync(schedulePath, `<h1>Nedbetalingsplan</h1>
    <dl><dt>Utskriftsdato</dt><dd>15.01.2026</dd><dt>Inngående saldo</dt><dd>100 000,00</dd>
      <dt>Lånenummer</dt><dd>loan-123</dd><dt>Lånevaluta</dt><dd>NOK</dd></dl>
    <table><tr><th>Termin</th><th>Forfallsdato</th><th>Avdrag</th><th>Renter</th>
      <th>Gebyr</th><th>Terminbeløp</th><th>Restgjeld</th></tr>
      <tr><td>Januar 2026</td><td>29.01.2026</td><td>1 000,00</td>
        <td>90,00</td><td>10,00</td><td>1 100,00</td><td>99 000,00</td></tr></table>`, "utf8");
  await electronApp.evaluate((_, selectedPath: string) => {
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify([selectedPath]);
  }, schedulePath);
  await loan.getByRole("button", { name: "Import mortgage evidence", exact: true }).click();
  const evidencePanel = window.getByRole("region", {
    name: "Mortgage evidence import for Corrected import mortgage", exact: true,
  });
  await evidencePanel.getByRole("button", { name: "Choose mortgage HTML files", exact: true }).click();
  const evidencePreview = window.getByRole("region", {
    name: "Mortgage evidence preview for Corrected import mortgage", exact: true,
  });
  await evidencePreview.getByRole("button", {
    name: "Confirm attachment to Corrected import mortgage", exact: true,
  }).click();
  await evidencePreview.getByRole("button", { name: "Accept mortgage evidence", exact: true }).click();
  await expect(evidencePreview).toBeHidden();
  await window.evaluate(async (selectedAccountId: string) => {
    const api = (globalThis as typeof globalThis & { budgetApi: BudgetApi }).budgetApi;
    await api.accountCoverage.savePeriod({
      id: "synthetic-corrected-import-coverage",
      accountId: selectedAccountId,
      startDateIso: "2026-01-26",
      endDateIso: "2026-02-02",
      currencyCode: "NOK",
      sourceName: "Synthetic statement",
      sourceType: "manual",
      confirmed: true,
      confirmedAtIso: "2026-02-02T00:00:00.000Z",
    });
  }, accountId);

  const originalCsvPath = join(dirname(databasePath), "synthetic-original-loan-payment.csv");
  writeFileSync(originalCsvPath, [
    "Utført dato;Beskrivelse;Beløp ut;Valuta;Melding/KID/Fakt.nr",
    "29.01.2026;Synthetic lender payment;-1100.00;NOK;loan-123",
  ].join("\n"), "utf8");
  await electronApp.evaluate((_, selectedPath: string) => {
    process.env["BUDGET_TEST_IMPORT_FILE_DIALOG"] = "csv-selected";
    process.env["BUDGET_TEST_CSV_IMPORT_PATH"] = selectedPath;
  }, originalCsvPath);
  await appShell.openWorkspace("Import");
  await appShell.selectImportFormat("CSV statement");
  const csv = new CsvImportPage(window);
  await csv.preview(originalCsvPath);
  await csv.confirmImportButton.click();
  await expect(csv.successStatus).toContainText("Added 1 transaction");
  const originalTransactionId = await window.evaluate(async () => {
    const api = (globalThis as typeof globalThis & { budgetApi: BudgetApi }).budgetApi;
    const rows = await api.review.list();
    const transaction = rows.find((row) => row.merchantRaw === "Synthetic lender payment");
    if (transaction === undefined) throw new Error("Expected the original imported mortgage payment.");
    return transaction.id;
  });

  await appShell.openWorkspace("Loans");
  const review = loan.getByRole("region", { name: "Mortgage payment review", exact: true });
  await loan.getByRole("button", { name: "Review mortgage payments", exact: true }).click();
  await review.getByLabel("Payment account").selectOption(accountId);
  await review.getByLabel("Does this account pay the whole scheduled amount?").selectOption("full");
  await review.getByRole("button", { name: "Find payment proposals", exact: true }).click();
  await review.getByRole("button", { name: "Confirm payment link", exact: true }).click();
  await expect(review).toContainText("Confirmed link");
  await review.getByRole("button", { name: "Save payment account and cash scope", exact: true }).click();

  await appShell.openWorkspace("Import");
  const importHistory = new ImportHistoryPage(window);
  await importHistory.open();
  await importHistory.requestUndo("synthetic-original-loan-payment.csv");
  await importHistory.confirmUndo();
  await expect(importHistory.undoResult).toContainText("1 imported item removed.");

  const correctedCsvPath = join(dirname(databasePath), "synthetic-corrected-loan-payment.csv");
  writeFileSync(correctedCsvPath, [
    "Utført dato;Beskrivelse;Beløp ut;Valuta;Melding/KID/Fakt.nr",
    "29.01.2026;Corrected synthetic lender payment;-1090.00;NOK;loan-123",
  ].join("\n"), "utf8");
  await electronApp.evaluate((_, selectedPath: string) => {
    process.env["BUDGET_TEST_IMPORT_FILE_DIALOG"] = "csv-selected";
    process.env["BUDGET_TEST_CSV_IMPORT_PATH"] = selectedPath;
  }, correctedCsvPath);
  await window.getByRole("button", { name: "New import", exact: true }).click();
  await csv.preview(correctedCsvPath);
  await csv.confirmImportButton.click();
  await expect(csv.successStatus).toContainText("Added 1 transaction");
  const correctedTransaction = await window.evaluate(async () => {
    const api = (globalThis as typeof globalThis & { budgetApi: BudgetApi }).budgetApi;
    const rows = await api.review.list();
    const transaction = rows.find((row) => row.merchantRaw === "Corrected synthetic lender payment");
    if (transaction === undefined) throw new Error("Expected the corrected imported mortgage payment.");
    return transaction;
  });
  expect(correctedTransaction).toMatchObject({
    accountId,
    amountMinor: -109000,
    currencyCode: "NOK",
    sourceReference: "loan-123",
  });
  expect(correctedTransaction.id).not.toBe(originalTransactionId);

  await appShell.openWorkspace("Loans");
  await loans.selectLoan("Corrected import mortgage");
  await review.getByRole("button", { name: "Find payment proposals", exact: true }).click();
  await expect(review).toContainText("needs review");
  await expect(review).toContainText("Booked transaction no longer available.");
  await expect(review).toContainText("No payment proposals are available.");
  await expect(review.getByRole("button", { name: "Confirm payment link", exact: true })).toHaveCount(0);
  await review.getByRole("button", { name: "Unlink payment", exact: true }).click();
  await expect(review).toContainText("Payment link removed.");
  await review.getByRole("button", { name: "Find payment proposals", exact: true }).click();
  await expect(review).toContainText("Corrected synthetic lender payment");
  await expect(review).toContainText(/Difference NOK \u221210,00/);
  await expect(review.getByRole("button", { name: "Confirm payment link", exact: true })).toHaveCount(0);

  await window.reload();
  await appShell.openWorkspace("Loans");
  await loans.selectLoan("Corrected import mortgage");
  await loan.getByRole("button", { name: "Review mortgage payments", exact: true }).click();
  const reloadedReview = loan.getByRole("region", { name: "Mortgage payment review", exact: true });
  await reloadedReview.getByRole("button", { name: "Find payment proposals", exact: true }).click();
  await expect(reloadedReview).toContainText("Corrected synthetic lender payment");
  await expect(reloadedReview).toContainText(/Difference NOK \u221210,00/);
  await expect(reloadedReview.getByRole("button", { name: "Confirm payment link", exact: true })).toHaveCount(0);
  const transactionsAfterReload = await window.evaluate(async () => (
    globalThis as typeof globalThis & { budgetApi: BudgetApi }
  ).budgetApi.review.list());
  expect(transactionsAfterReload.some((row) => row.id === originalTransactionId)).toBe(false);
  expect(transactionsAfterReload.find((row) => row.id === correctedTransaction.id)?.amountMinor).toBe(-109000);
});

for (const { currency, bookingDate, widerSearch, label } of [
  { currency: "NOK", bookingDate: "29.01.2026", widerSearch: false, label: "with currency" },
  { currency: "", bookingDate: "29.01.2026", widerSearch: false, label: "with missing currency" },
  { currency: "NOK", bookingDate: "10.02.2026", widerSearch: true, label: "with a later booking date" },
  { currency: "", bookingDate: "10.02.2026", widerSearch: true, label: "with a later date and missing currency" },
] as const) {
test(`reviews an imported statement payment with a different KID ${label}`, async ({
  appShell, databasePath, electronApp, window,
}) => {
  const accountId = await window.evaluate(async () => {
    const api = (globalThis as typeof globalThis & { budgetApi: BudgetApi }).budgetApi;
    await api.setup.create({ householdName: "Synthetic household", accountName: "Current", currencyCode: "NOK" });
    const account = (await api.accounts.getCurrent())?.accounts[0];
    if (account === undefined) throw new Error("Expected an account.");
    return account.id;
  });
  await window.reload();
  const csvPath = join(dirname(databasePath), "synthetic-mortgage-payment.csv");
  writeFileSync(csvPath, [
    "Utført dato;Beskrivelse;Beløp ut;Valuta;Melding/KID/Fakt.nr",
    `${bookingDate};SYNTETISK BANK;-1050.00;${currency};9988776655`,
  ].join("\n"), "utf8");
  await electronApp.evaluate((_, selectedPath: string) => {
    process.env["BUDGET_TEST_IMPORT_FILE_DIALOG"] = "csv-selected";
    process.env["BUDGET_TEST_CSV_IMPORT_PATH"] = selectedPath;
  }, csvPath);
  await appShell.openWorkspace("Import");
  const csv = new CsvImportPage(window);
  await csv.chooseFileButton.click();
  await csv.preview(csvPath);
  await expect(csv.previewRegion).toBeVisible();
  if (currency === "") {
    await expect(csv.previewRegion.getByRole("row").filter({ hasText: "SYNTETISK BANK" }))
      .toContainText("Unknown");
  }
  await csv.confirmImportButton.click();
  await expect(csv.successStatus).toContainText("Added 1 transaction");
  if (currency === "") {
    await expect(csv.reconciliationRegion).toContainText("Currency is unknown");
    await appShell.openWorkspace("Transactions");
    const workspace = window.getByRole("region", { name: "Transactions workspace", exact: true });
    await workspace.getByRole("button", { name: /^Review category decisions \(/ }).click();
    const item = workspace.getByRole("region", { name: "Categorization Review" })
      .getByRole("listitem").filter({ hasText: "SYNTETISK BANK" });
    await expect(item).toContainText("currency unknown");
  }

  await appShell.openWorkspace("Loans");
  const loans = new LoanRegistryPage(window);
  await loans.addLoan({
    label: "Mortgage KID review", principal: "100000", annualInterestRate: "5", termYears: "25",
    paymentAmount: "1100", paymentFrequency: "monthly", currencyCode: "NOK",
  });
  const loan = loans.loan("Mortgage KID review");
  const schedulePath = join(dirname(databasePath), "synthetic-kid-schedule.html");
  writeFileSync(schedulePath, `<h1>Nedbetalingsplan</h1>
    <dl><dt>Utskriftsdato</dt><dd>15.01.2026</dd><dt>Inngående saldo</dt><dd>100 000,00</dd>
      <dt>Lånenummer</dt><dd>loan-123</dd><dt>Lånevaluta</dt><dd>NOK</dd></dl>
    <table><tr><th>Termin</th><th>Forfallsdato</th><th>Avdrag</th><th>Renter</th>
      <th>Gebyr</th><th>Terminbeløp</th><th>Restgjeld</th></tr>
      <tr><td>Januar 2026</td><td>29.01.2026</td><td>1 000,00</td>
        <td>90,00</td><td>10,00</td><td>1 100,00</td><td>99 000,00</td></tr></table>`, "utf8");
  await electronApp.evaluate((_, selectedPath: string) => {
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify([selectedPath]);
  }, schedulePath);
  await loan.getByRole("button", { name: "Import mortgage evidence", exact: true }).click();
  const panel = window.getByRole("region", { name: "Mortgage evidence import for Mortgage KID review", exact: true });
  await panel.getByRole("button", { name: "Choose mortgage HTML files", exact: true }).click();
  const preview = window.getByRole("region", { name: "Mortgage evidence preview for Mortgage KID review", exact: true });
  await preview.getByRole("button", { name: "Confirm attachment to Mortgage KID review", exact: true }).click();
  await preview.getByRole("button", { name: "Accept mortgage evidence", exact: true }).click();
  await expect(preview).toBeHidden();
  await loan.getByRole("button", { name: "Review mortgage payments", exact: true }).click();
  const review = loan.getByRole("region", { name: "Mortgage payment review", exact: true });
  await review.getByLabel("Payment account").selectOption(accountId);
  if (label === "with currency") {
    await review.getByLabel("Does this account pay the whole scheduled amount?").selectOption("full");
    await review.getByRole("button", { name: "Save payment account and cash scope", exact: true }).click();
    await expect(review).toContainText("Payment account and cash scope saved");
    await window.reload();
    await appShell.openWorkspace("Loans");
    await loan.getByRole("button", { name: "Review mortgage payments", exact: true }).click();
    await expect(review.getByLabel("Payment account")).toHaveValue(accountId);
    await expect(review.getByLabel("Does this account pay the whole scheduled amount?")).toHaveValue("full");
    await appShell.openWorkspace("Import");
    await appShell.selectImportFormat("CSV statement");
    await csv.preview(csvPath);
    await csv.skipAllDuplicates();
    await csv.confirmImportButton.click();
    await expect(csv.successStatus).toContainText("No new transactions");
    await expect(window.getByRole("region", { name: "Mortgage payment review reminder" })).toContainText(
      "may need review"
    );
    await window.getByRole("button", { name: "New import", exact: true }).click();
    const nextStatementPath = join(dirname(databasePath), "synthetic-next-statement.csv");
    writeFileSync(nextStatementPath, [
      "Utført dato;Beskrivelse;Beløp ut;Valuta;Melding/KID/Fakt.nr",
      "01.02.2026;SYNTHETIC PURCHASE;-20.00;NOK;11111",
    ].join("\n"), "utf8");
    await csv.preview(nextStatementPath);
    await csv.confirmImportButton.click();
    await expect(csv.successStatus).toContainText("Added 1 transaction");
    await expect(window.getByRole("region", { name: "Mortgage payment review reminder" })).toContainText(
      "may need review"
    );
    await window.getByRole("button", {
      name: "Review mortgage payments for Mortgage KID review",
      exact: true,
    }).click();
    await expect(loan).toBeVisible();
    await expect(review).toBeVisible();
  }
  await review.getByRole("button", { name: "Find payment proposals", exact: true }).click();
  if (widerSearch) {
    await expect(review.getByText("SYNTETISK BANK", { exact: false })).toHaveCount(0);
    await review.getByRole("button", { name: "Search within 14 days", exact: true }).click();
    await expect(review).toContainText("may be unrelated");
  }
  if (currency === "") {
    const unknown = review.getByRole("listitem").filter({ hasText: "SYNTETISK BANK" });
    await expect(unknown).toContainText("Currency unknown");
    await expect(unknown).toContainText("9988776655");
    await unknown.getByLabel("Currency code for SYNTETISK BANK").fill("NOK");
    await unknown.getByRole("button", { name: "Confirm currency", exact: true }).click();
    await expect(review).toContainText("Currency confirmed for this transaction");
  }
  const candidate = review.getByRole("listitem").filter({ hasText: "SYNTETISK BANK" });
  await expect(candidate).toContainText("9988776655");
  await expect(candidate).toContainText("differs from the bank plan");
  await candidate.getByRole("button", { name: "Link this payment", exact: true }).click();
  await expect(review).toContainText("Confirmed link");
  await expect(review).toContainText("bank plan may be outdated");
});
}

test("reviews a different mortgage payment without changing the booked transaction or plan", async ({
  appShell,
  databasePath,
  electronApp,
  window,
}) => {
  const accountId = await window.evaluate(async () => {
    const api = (globalThis as typeof globalThis & { budgetApi: BudgetApi }).budgetApi;
    await api.setup.create({ householdName: "Synthetic household", accountName: "Current", currencyCode: "NOK" });
    const context = await api.accounts.getCurrent();
    const account = context?.accounts[0];
    if (context === null || account === undefined) throw new Error("Expected an account.");
    const result = await api.import.addManualTransaction({
      householdId: context.householdId, accountId: account.id, bookedAtIso: "2026-02-01",
      amountMinor: -105000, merchantRaw: "Synthetic lender payment",
    });
    if (!result.ok) throw new Error(`Manual payment failed: ${result.reason}`);
    return { accountId: account.id, transactionId: result.transaction.id };
  });
  await window.reload();
  await appShell.openWorkspace("Loans");
  const loans = new LoanRegistryPage(window);
  await loans.addLoan({
    label: "Mortgage amount review", principal: "100000", annualInterestRate: "5", termYears: "25",
    paymentAmount: "1100", paymentFrequency: "monthly", currencyCode: "NOK",
  });
  const loan = loans.loan("Mortgage amount review");
  const path = join(dirname(databasePath), "synthetic-amount-review.html");
  writeFileSync(path, `<h1>Nedbetalingsplan</h1>
    <dl><dt>Utskriftsdato</dt><dd>15.01.2026</dd><dt>Inngående saldo</dt><dd>100 000,00</dd>
      <dt>Lånenummer</dt><dd>loan-123</dd><dt>Lånevaluta</dt><dd>NOK</dd></dl>
    <table><tr><th>Termin</th><th>Forfallsdato</th><th>Avdrag</th><th>Renter</th>
      <th>Gebyr</th><th>Terminbeløp</th><th>Restgjeld</th></tr>
      <tr><td>Januar 2026</td><td>29.01.2026</td><td>1 000,00</td>
        <td>90,00</td><td>10,00</td><td>1 100,00</td><td>99 000,00</td></tr></table>`, "utf8");
  await electronApp.evaluate((_, selectedPath: string) => {
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify([selectedPath]);
  }, path);
  await loan.getByRole("button", { name: "Import mortgage evidence", exact: true }).click();
  const panel = window.getByRole("region", {
    name: "Mortgage evidence import for Mortgage amount review", exact: true,
  });
  await panel.getByRole("button", { name: "Choose mortgage HTML files", exact: true }).click();
  const preview = window.getByRole("region", {
    name: "Mortgage evidence preview for Mortgage amount review", exact: true,
  });
  await preview.getByRole("button", { name: "Confirm attachment to Mortgage amount review", exact: true }).click();
  await preview.getByRole("button", { name: "Accept mortgage evidence", exact: true }).click();
  await expect(preview).toBeHidden();
  await loan.getByRole("button", { name: "Review mortgage payments", exact: true }).click();
  const review = loan.getByRole("region", { name: "Mortgage payment review", exact: true });
  await review.getByLabel("Payment account").selectOption(accountId.accountId);
  await review.getByRole("button", { name: "Find payment proposals", exact: true }).click();
  const currencyReview = review.getByRole("listitem").filter({ hasText: "Synthetic lender payment" });
  await expect(currencyReview).toContainText("Currency unknown");
  await expect(currencyReview).toContainText("Current");
  await expect(currencyReview).toContainText("NOK");
  await currencyReview.getByLabel("Currency code for Synthetic lender payment").fill("NOK");
  await currencyReview.getByRole("button", { name: "Confirm currency", exact: true }).click();
  await expect(review).toContainText("Currency confirmed for this transaction");
  await expect(review.getByText("Review confirmed currencies", { exact: true })).toBeVisible();
  await review.getByText("Review confirmed currencies", { exact: true }).click();
  const confirmedCurrency = review.getByRole("listitem").filter({ hasText: "Synthetic lender payment" })
    .filter({ hasText: "Confirmed currency" });
  await confirmedCurrency.getByLabel("Change currency code for Synthetic lender payment").fill("EUR");
  await confirmedCurrency.getByRole("button", { name: "Change currency", exact: true }).click();
  await expect(confirmedCurrency).toContainText("EUR");
  await confirmedCurrency.getByLabel("Change currency code for Synthetic lender payment").fill("NOK");
  await confirmedCurrency.getByRole("button", { name: "Change currency", exact: true }).click();
  await expect(confirmedCurrency).toContainText("NOK");
  await review.getByText("Hide confirmed currencies", { exact: true }).click();
  await expect(review).toContainText("may be unrelated");
  const candidate = review.getByRole("listitem").filter({ hasText: "Synthetic lender payment" });
  await expect(candidate).toContainText("Difference");
  await candidate.getByRole("button", { name: "Not this payment", exact: true }).click();
  await expect(candidate).toHaveCount(0);
  await review.getByRole("button", { name: "Show rejected payments", exact: true }).click();
  await expect(candidate).toContainText("previously rejected");
  await candidate.getByRole("button", { name: "Relink this payment", exact: true }).click();
  await expect(review).toContainText("bank plan may be outdated");
  await expect(review).toContainText("Confirmed link");
  const obligation = review.getByRole("list", { name: "Mortgage obligations", exact: true });
  await expect(obligation).toContainText("Difference");
  await expect(obligation).toContainText("50,00");
  await window.reload();
  await appShell.openWorkspace("Loans");
  await loans.selectLoan("Mortgage amount review");
  const reloadedLoan = loans.loan("Mortgage amount review");
  await reloadedLoan.getByRole("button", { name: "Review mortgage payments", exact: true }).click();
  const reloadedReview = reloadedLoan.getByRole("region", { name: "Mortgage payment review", exact: true });
  await reloadedReview.getByLabel("Payment account").selectOption(accountId.accountId);
  await reloadedReview.getByRole("button", { name: "Find payment proposals", exact: true }).click();
  await expect(reloadedReview).toContainText("bank plan may be outdated");
  await expect(reloadedReview).toContainText("Confirmed link");
  const transactions = await window.evaluate(async () => (
    globalThis as typeof globalThis & { budgetApi: BudgetApi }
  ).budgetApi.review.list());
  expect(transactions.find((transaction) => transaction.id === accountId.transactionId)?.amountMinor).toBe(-105000);
});

for (const lastEvidence of ["scope", "coverage", "statement"] as const) {
test(`automatically links an exact-date referenced payment when ${lastEvidence} is saved and keeps a four-day payment review-only`, async ({
  appShell,
  databasePath,
  electronApp,
  window,
}) => {
  await window.getByLabel("Household name").fill("Synthetic household");
  await window.getByLabel("Account name").fill("Current");
  await window.getByRole("button", { name: "Create local ledger", exact: true }).click();
  await expect(window.getByRole("heading", { name: "Budget Planner", exact: true })).toBeVisible();

  const csvPath = join(dirname(databasePath), "synthetic-date-window-payments.csv");
  writeFileSync(csvPath, [
    "Utført dato;Beskrivelse;Beløp ut;Valuta;Melding/KID/Fakt.nr",
    "01.02.2026;Synthetic within-window payment;-1100.00;NOK;9988776655",
    "04.03.2026;Synthetic outside-window payment;-1100.00;NOK;9988776655",
    "05.03.2026;Synthetic unreferenced CSV payment;-1000.00;NOK;",
  ].join("\n"), "utf8");
  await electronApp.evaluate((_, selectedPath: string) => {
    process.env["BUDGET_TEST_IMPORT_FILE_DIALOG"] = "csv-selected";
    process.env["BUDGET_TEST_CSV_IMPORT_PATH"] = selectedPath;
  }, csvPath);
  const importStatement = async () => {
    await appShell.openWorkspace("Import");
    const csv = new CsvImportPage(window);
    await csv.chooseFileButton.click();
    await csv.preview(csvPath);
    await csv.confirmImportButton.click();
    await expect(csv.successStatus).toContainText("Added 3 transaction");
  };
  if (lastEvidence !== "statement") await importStatement();

  const schedulePath = join(dirname(databasePath), "synthetic-date-window-schedule.html");
  writeFileSync(schedulePath, `<h1>Nedbetalingsplan</h1>
    <dl><dt>Utskriftsdato</dt><dd>15.01.2026</dd><dt>Inngående saldo</dt><dd>100 000,00</dd>
      <dt>Lånenummer</dt><dd>9988776655</dd><dt>Lånevaluta</dt><dd>NOK</dd></dl>
    <table><tr><th>Termin</th><th>Forfallsdato</th><th>Avdrag</th><th>Renter</th>
      <th>Gebyr</th><th>Terminbeløp</th><th>Restgjeld</th></tr>
      <tr><td>Januar 2026</td><td>29.01.2026</td><td>1 000,00</td>
        <td>90,00</td><td>10,00</td><td>1 100,00</td><td>99 000,00</td></tr>
      <tr><td>Februar 2026</td><td>28.02.2026</td><td>1 000,00</td>
        <td>90,00</td><td>10,00</td><td>1 100,00</td><td>98 000,00</td></tr></table>`, "utf8");
  await appShell.openWorkspace("Loans");
  const loans = new LoanRegistryPage(window);
  await loans.addLoan({
    label: "Date window mortgage",
    principal: "100000",
    annualInterestRate: "5",
    termYears: "25",
    paymentAmount: "1100",
    paymentFrequency: "monthly",
    currencyCode: "NOK",
  });
  const loan = loans.loan("Date window mortgage");
  await electronApp.evaluate((_, selectedPath: string) => {
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify([selectedPath]);
  }, schedulePath);
  await loan.getByRole("button", { name: "Import mortgage evidence", exact: true }).click();
  const panel = window.getByRole("region", {
    name: "Mortgage evidence import for Date window mortgage", exact: true,
  });
  await panel.getByRole("button", { name: "Choose mortgage HTML files", exact: true }).click();
  const preview = window.getByRole("region", {
    name: "Mortgage evidence preview for Date window mortgage", exact: true,
  });
  await preview.getByRole("button", {
    name: "Confirm attachment to Date window mortgage", exact: true,
  }).click();
  await preview.getByRole("button", { name: "Accept mortgage evidence", exact: true }).click();
  await expect(preview).toBeHidden();

  const saveCoverage = async () => {
    await appShell.openWorkspace("Accounts");
    const coverage = window.getByRole("region", { name: "Account statement coverage", exact: true });
    await coverage.getByLabel("Statement start date").fill("2026-01-26");
    await coverage.getByLabel("Statement end date").fill("2026-03-05");
    await coverage.getByLabel("Statement source").fill("Synthetic statement");
    await coverage.getByRole("button", { name: "Save statement period", exact: true }).click();
    const period = coverage.getByRole("group", { name: "Coverage period 2026-01-26 to 2026-03-05", exact: true });
    await period.getByRole("button", { name: "Confirm coverage", exact: true }).click();
    await expect(period.getByRole("button", { name: "Confirm coverage", exact: true })).toHaveCount(0);
    await appShell.openWorkspace("Loans");
    await loans.selectLoan("Date window mortgage");
  };
  if (lastEvidence !== "coverage") await saveCoverage();

  await loan.getByRole("button", { name: "Review mortgage payments", exact: true }).click();
  const review = loan.getByRole("region", { name: "Mortgage payment review", exact: true });
  await review.getByLabel("Payment account").selectOption({ label: "Current" });
  await review.getByLabel("Does this account pay the whole scheduled amount?").selectOption("full");
  await review.getByRole("button", { name: "Save payment account and cash scope", exact: true }).click();
  if (lastEvidence === "coverage") {
    await review.getByRole("button", { name: "Find payment proposals", exact: true }).click();
    await expect(review).not.toContainText("Confirmed link for period");
    await saveCoverage();
    if (!await review.isVisible()) {
      await loan.getByRole("button", { name: "Review mortgage payments", exact: true }).click();
    }
  }
  if (lastEvidence === "statement") {
    await importStatement();
    await appShell.openWorkspace("Loans");
    if (!await review.isVisible()) {
      await loan.getByRole("button", { name: "Review mortgage payments", exact: true }).click();
    }
  }
  const bookedRowsBefore = await window.evaluate(async () => {
    const api = (globalThis as typeof globalThis & { budgetApi: BudgetApi }).budgetApi;
    return (await api.review.list())
      .filter((transaction) => transaction.merchantRaw.startsWith("Synthetic "))
      .map((transaction) => ({
        id: transaction.id,
        accountId: transaction.accountId,
        bookedAtIso: transaction.bookedAtIso,
        amountMinor: transaction.amountMinor,
        currencyCode: transaction.currencyCode,
        sourceReference: transaction.sourceReference,
      }))
      .sort((left, right) => left.id.localeCompare(right.id));
  });
  await review.getByRole("button", { name: "Find payment proposals", exact: true }).click();
  await expect(review).toContainText("Confirmed link");
  await expect(review).toContainText("Automatically linked");
  await expect(review).toContainText("Synthetic within-window payment");
  await expect(review).toContainText("period starting 2026-01-01");
  await expect(review).toContainText("Collection date 2026-01-29");
  await expect(review).toContainText("2026-02-01");

  await review.getByRole("button", { name: "Find payment proposals", exact: true }).click();
  await expect(review.getByRole("button", { name: "Confirm payment link", exact: true })).toHaveCount(0);
  await review.getByRole("button", { name: "Search within 14 days", exact: true }).click();
  const outsideWindow = review.getByRole("listitem").filter({
    hasText: "Synthetic outside-window payment",
  });
  await expect(outsideWindow).toContainText("due 2026-02-28");
  await expect(outsideWindow).toContainText("Booked 2026-03-04");
  await expect(outsideWindow.getByRole("button", { name: "Link this payment", exact: true })).toBeVisible();
  await expect(outsideWindow.getByRole("button", { name: "Confirm payment link", exact: true })).toHaveCount(0);
  const unreferenced = review.getByRole("listitem").filter({ hasText: "Synthetic unreferenced CSV payment" });
  await expect(unreferenced.getByRole("button", { name: "Link this payment", exact: true })).toBeVisible();

  const bookedRowsAfter = await window.evaluate(async () => {
    const api = (globalThis as typeof globalThis & { budgetApi: BudgetApi }).budgetApi;
    return (await api.review.list())
      .filter((transaction) => transaction.merchantRaw.startsWith("Synthetic "))
      .map((transaction) => ({
        id: transaction.id,
        accountId: transaction.accountId,
        bookedAtIso: transaction.bookedAtIso,
        amountMinor: transaction.amountMinor,
        currencyCode: transaction.currencyCode,
        sourceReference: transaction.sourceReference,
      }))
      .sort((left, right) => left.id.localeCompare(right.id));
  });
  expect(bookedRowsAfter).toEqual(bookedRowsBefore);

  if (lastEvidence === "scope") {
    const competingPath = join(dirname(databasePath), "synthetic-competing-payment.csv");
    writeFileSync(competingPath, [
      "Utført dato;Beskrivelse;Beløp ut;Valuta;Melding/KID/Fakt.nr",
      "01.02.2026;Synthetic competing payment;-1100.00;NOK;9988776655",
    ].join("\n"), "utf8");
    await electronApp.evaluate((_, selectedPath: string) => {
      process.env["BUDGET_TEST_CSV_IMPORT_PATH"] = selectedPath;
    }, competingPath);
    await appShell.openWorkspace("Import");
    const csv = new CsvImportPage(window);
    await csv.chooseFileButton.click();
    await csv.preview(competingPath);
    await csv.confirmImportButton.click();
    await expect(csv.successStatus).toContainText("Added 1 transaction");

    await appShell.openWorkspace("Loans");
    await loans.selectLoan("Date window mortgage");
    if (!await review.isVisible()) {
      await loan.getByRole("button", { name: "Review mortgage payments", exact: true }).click();
    }
    await review.getByRole("button", { name: "Find payment proposals", exact: true }).click();
    await expect(review).toContainText("needs review");

    await appShell.openWorkspace("Import");
    const history = new ImportHistoryPage(window);
    await history.open();
    await history.requestUndo("synthetic-competing-payment.csv");
    await history.confirmUndo();
    await expect(history.undoResult).toContainText("1 imported item removed.");

    await appShell.openWorkspace("Loans");
    await loans.selectLoan("Date window mortgage");
    if (!await review.isVisible()) {
      await loan.getByRole("button", { name: "Review mortgage payments", exact: true }).click();
    }
    await review.getByRole("button", { name: "Find payment proposals", exact: true }).click();
    await expect(review).toContainText("needs review");
    await review.getByRole("button", { name: "Confirm reviewed link", exact: true }).click();
    await expect(review).toContainText("Payment link confirmed.");
    await expect(review).not.toContainText("needs review");
  }
});
}

test("reviews mortgage payments through undo, restart and unlink without changing booked transactions", async ({
  appShell,
  databasePath,
  electronApp,
  window,
}) => {
  await window.evaluate(async () => {
    const api = (globalThis as typeof globalThis & { budgetApi: BudgetApi }).budgetApi;
    await api.setup.create({ householdName: "Synthetic household", accountName: "Current", currencyCode: "NOK" });
  });
  await window.reload();
  await window.setViewportSize({ width: 390, height: 844 });
  const dashboard = new DashboardPage(window);
  await dashboard.selectMonth("2026-01");
  await appShell.openWorkspace("Loans");
  const loans = new LoanRegistryPage(window);
  await loans.addLoan({
    label: "Payment review mortgage",
    principal: "100000",
    annualInterestRate: "5",
    termYears: "25",
    paymentAmount: "1100",
    paymentFrequency: "monthly",
    currencyCode: "NOK",
  });
  const loan = loans.loan("Payment review mortgage");
  const openPaymentReview = async () => {
    const review = loan.getByRole("region", { name: "Mortgage payment review", exact: true });
    if (!(await review.isVisible())) {
      await loan.getByRole("button", { name: "Review mortgage payments", exact: true }).click();
    }
    await expect(review).toBeVisible();
    const historicalHeading = review.getByRole("heading", { name: "Historical loan payments", exact: true });
    await expect.poll(() => historicalHeading.evaluate((heading) =>
      Number.parseFloat(getComputedStyle(heading).fontSize)
    )).toBeGreaterThanOrEqual(14);
    return review;
  };
  const importCsvPayment = async (
    fileName: string,
    bookedDate: string,
    merchant: string,
    amount: string,
    expectedAmountMinor: number,
    reference = ""
  ): Promise<{ transactionId: string; accountId: string }> => {
    const csvPath = join(dirname(databasePath), fileName);
    writeFileSync(csvPath, [
      "Utført dato;Beskrivelse;Beløp ut;Valuta;Melding/KID/Fakt.nr",
      `${bookedDate};${merchant};${amount};NOK;${reference}`,
    ].join("\n"), "utf8");
    await electronApp.evaluate((_, selectedPath: string) => {
      process.env["BUDGET_TEST_IMPORT_FILE_DIALOG"] = "csv-selected";
      process.env["BUDGET_TEST_CSV_IMPORT_PATH"] = selectedPath;
    }, csvPath);
    await appShell.openWorkspace("Import");
    const csv = new CsvImportPage(window);
    await csv.chooseFileButton.click();
    await csv.preview(csvPath);
    await csv.confirmImportButton.click();
    await expect(csv.successStatus).toContainText("Added 1 transaction");
    const imported = await window.evaluate(async (expected: {
      merchant: string;
      amountMinor: number;
      reference: string;
    }) => {
      const api = (globalThis as typeof globalThis & { budgetApi: BudgetApi }).budgetApi;
      const matches = (await api.review.list()).filter((transaction) =>
        transaction.merchantRaw === expected.merchant
      );
      if (matches.length !== 1) throw new Error("Expected one imported synthetic payment.");
      const transaction = matches[0];
      if (transaction === undefined || transaction.amountMinor !== expected.amountMinor ||
          transaction.currencyCode !== "NOK" ||
          (expected.reference !== "" && transaction.sourceReference !== expected.reference)) {
        throw new Error("The imported synthetic payment does not match its CSV row.");
      }
      return { transactionId: transaction.id, accountId: transaction.accountId };
    }, { merchant, amountMinor: expectedAmountMinor, reference });
    return imported;
  };
  const olderPayment = await importCsvPayment(
    "synthetic-older-mortgage-payment.csv", "31.01.2025",
    "Older synthetic lender payment", "-1050.00", -105000
  );
  await appShell.openWorkspace("Loans");
  await loans.selectLoan("Payment review mortgage");
  await expect(loan.getByRole("button", { name: "Review mortgage payments", exact: true })).toBeVisible();
  await loan.getByRole("button", { name: "Review mortgage payments", exact: true }).click();
  const olderReview = loan.getByRole("region", { name: "Mortgage payment review", exact: true });
  await olderReview.getByLabel("Payment account").selectOption(olderPayment.accountId);
  await olderReview.getByLabel("Historical payment month").fill("2025-01");
  await olderReview.getByRole("button", { name: "Find booked payments", exact: true }).click();
  const olderCandidate = olderReview.getByRole("listitem").filter({ hasText: "Older synthetic lender payment" });
  await olderCandidate.getByRole("button", { name: "Link to loan", exact: true }).click();
  await expect(olderReview).toContainText("Historical loan link");
  const path = join(dirname(databasePath), "synthetic-payment-schedule.html");
  const schedule = `<h1>Nedbetalingsplan</h1>
    <dl><dt>Utskriftsdato</dt><dd>15.01.2026</dd><dt>Inngående saldo</dt><dd>100 000,00</dd><dt>Lånenummer</dt><dd>9988776655</dd>
      <dt>Lånevaluta</dt><dd>NOK</dd></dl>
    <table><tr><th>Termin</th><th>Forfallsdato</th><th>Avdrag</th><th>Renter</th>
      <th>Gebyr</th><th>Terminbeløp</th><th>Restgjeld</th></tr>
      <tr><td>Januar 2026</td><td>29.01.2026</td><td>1 000,00</td>
        <td>90,00</td><td>10,00</td><td>1 100,00</td><td>99 000,00</td></tr></table>`;
  writeFileSync(path, schedule, "utf8");
  await electronApp.evaluate((_, selectedPath: string) => {
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify([selectedPath]);
  }, path);
  await loan.getByRole("button", { name: "Import mortgage evidence", exact: true }).click();
  const panel = window.getByRole("region", {
    name: "Mortgage evidence import for Payment review mortgage", exact: true,
  });
  await panel.getByRole("button", { name: "Choose mortgage HTML files", exact: true }).click();
  const importPreview = window.getByRole("region", {
    name: "Mortgage evidence preview for Payment review mortgage", exact: true,
  });
  await importPreview.getByRole("button", {
    name: "Confirm attachment to Payment review mortgage", exact: true,
  }).click();
  await importPreview.getByRole("button", { name: "Accept mortgage evidence", exact: true }).click();
  await expect(importPreview).toBeHidden();
  await appShell.openWorkspace("Review");
  await expect(dashboard.monthlyTotalsSection.getByRole("list", {
    name: "Mortgage obligations", exact: true,
  })).toContainText("Scheduled");
  await appShell.openWorkspace("Loans");
  await loans.selectLoan("Payment review mortgage");

  const payment = await importCsvPayment(
    "synthetic-mortgage-payment.csv", "01.02.2026",
    "Synthetic lender payment", "-1100.00", -110000, "9988776655"
  );
  await window.evaluate(async (accountId: string) => {
    const api = (globalThis as typeof globalThis & { budgetApi: BudgetApi }).budgetApi;
    await api.accountCoverage.savePeriod({
      id: "synthetic-coverage", accountId, startDateIso: "2026-01-26",
      endDateIso: "2026-02-02", currencyCode: "NOK", sourceName: "Synthetic statement",
      sourceType: "manual", confirmed: true, confirmedAtIso: "2026-02-02T00:00:00.000Z",
    });
  }, payment.accountId);

  await appShell.openWorkspace("Loans");
  await loans.selectLoan("Payment review mortgage");
  let review = await openPaymentReview();
  await review.getByLabel("Payment account").selectOption(payment.accountId);
  await review.getByRole("button", { name: "Find payment proposals", exact: true }).click();
  await expect(review).toContainText("2026-01-29");
  await expect(review).toContainText("2026-02-01");
  await expect(review).toContainText("Synthetic lender payment");
  const loanObligation = review.getByRole("list", {
    name: "Mortgage obligations", exact: true,
  }).getByRole("listitem");
  await expect(loanObligation).toContainText("2026-01");
  await expect(loanObligation).toContainText("Planned principal");
  await expect(loanObligation).toContainText("Planned interest");
  await expect(loanObligation).toContainText("Planned fee");
  const obligationWidths = await loanObligation.evaluate((item) => {
    const value = item.querySelector(".mortgage-cash-event-values");
    if (value === null) throw new Error("Expected the mortgage obligation amounts.");
    return {
      row: item.getBoundingClientRect().width,
      amounts: value.getBoundingClientRect().width,
    };
  });
  expect(obligationWidths.amounts).toBeGreaterThanOrEqual(obligationWidths.row * 0.9);
  expect(await window.evaluate(() =>
    document.documentElement.scrollWidth <= document.documentElement.clientWidth
  )).toBe(true);
  await window.setViewportSize({ width: 1280, height: 1000 });
  await expect.poll(() => window.evaluate(() => globalThis.innerWidth)).toBe(1280);
  await electronApp.evaluate(({ BrowserWindow }) => {
    const browser = BrowserWindow.getAllWindows()[0];
    if (browser === undefined) throw new Error("Electron window is unavailable.");
    browser.webContents.setZoomFactor(2);
  });
  await expect.poll(() => window.evaluate(() => globalThis.innerWidth))
    .toBeGreaterThanOrEqual(600);
  await expect.poll(() => window.evaluate(() => globalThis.innerWidth))
    .toBeLessThanOrEqual(680);
  const zoomedAmounts = loanObligation.locator(".mortgage-cash-event-values");
  await expect(zoomedAmounts).toBeVisible();
  await expect(zoomedAmounts).toContainText("Scheduled 1 100,00 kr");
  await expect(zoomedAmounts).toContainText("Planned principal 1 000,00 kr.");
  await expect(zoomedAmounts).toContainText("Planned interest 90,00 kr.");
  await expect(zoomedAmounts).toContainText("Planned fee 10,00 kr.");
  await expect.poll(() => zoomedAmounts.evaluate((node) =>
    Number.parseFloat(getComputedStyle(node).fontSize)
  )).toBeGreaterThanOrEqual(14);
  await expect.poll(() => window.evaluate(() =>
    document.documentElement.scrollWidth - document.documentElement.clientWidth
  )).toBeLessThanOrEqual(0);
  await electronApp.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.webContents.setZoomFactor(1);
  });
  await review.getByRole("button", { name: "Reject payment proposal", exact: true }).click();
  await expect(review.getByRole("status")).toContainText("Payment proposal rejected.");
  await expect(review.getByRole("button", { name: "Confirm payment link", exact: true })).toHaveCount(0);
  await review.getByRole("button", { name: "Show rejected payments", exact: true }).click();
  await expect(review).toContainText("You previously rejected or unlinked this payment.");
  await appShell.openWorkspace("Import");
  await appShell.selectImportFormat("Manual transaction");
  const manualEntry = new ManualEntryPage(window);
  await manualEntry.submitEntry({
    accountId: payment.accountId,
    bookedAtIso: "2026-01-29",
    amountNok: "-1100.00",
    merchantRaw: "Unreferenced lender payment",
    categoryId: "",
  });
  await expect(manualEntry.successStatus).toBeVisible();
  const manualId = await window.evaluate(async () => {
    const api = (globalThis as typeof globalThis & { budgetApi: BudgetApi }).budgetApi;
    const matches = (await api.review.list()).filter((transaction) =>
      transaction.merchantRaw === "Unreferenced lender payment"
    );
    if (matches.length !== 1 || matches[0]?.amountMinor !== -110000 ||
        matches[0].currencyCode !== "NOK") {
      throw new Error("Expected one manually entered NOK mortgage payment.");
    }
    return matches[0].id;
  });
  await window.getByRole("button", { name: "Back to statement imports", exact: true }).click();
  await appShell.openWorkspace("Loans");
  await loans.selectLoan("Payment review mortgage");
  review = await openPaymentReview();
  await review.getByLabel("Payment account").selectOption(payment.accountId);
  await review.getByRole("button", { name: "Find payment proposals", exact: true }).click();
  const manualCandidate = review.getByRole("listitem").filter({ hasText: "Unreferenced lender payment" });
  await expect(manualCandidate).toBeVisible();
  const rawStaleManual = new DatabaseSync(databasePath);
  try {
    rawStaleManual.prepare("UPDATE transactions SET merchant_raw = ? WHERE id = ?")
      .run("Unreferenced lender payment changed before confirmation", manualId);
  } finally {
    rawStaleManual.close();
  }
  await manualCandidate.getByRole("button", { name: "Link this payment", exact: true }).click();
  await expect(review.getByRole("alert"))
    .toContainText("Mortgage payment evidence changed; review it again.");
  await review.getByRole("button", { name: "Find payment proposals", exact: true }).click();
  await expect(manualCandidate).toContainText("Unreferenced lender payment changed before confirmation");
  await manualCandidate.getByRole("button", { name: "Link this payment", exact: true }).click();
  await expect(review).toContainText("Confirmed link");
  await expect(window.getByLabel("Application status")).toContainText("Ready for review");
  const rawCorrectedManual = new DatabaseSync(databasePath);
  try {
    rawCorrectedManual.prepare("UPDATE transactions SET merchant_raw = ? WHERE id = ?")
      .run("Unreferenced lender payment corrected", manualId);
  } finally {
    rawCorrectedManual.close();
  }
  await review.getByRole("button", { name: "Find payment proposals", exact: true }).click();
  await expect(review).toContainText("needs review");
  await review.getByRole("button", { name: "Confirm reviewed possible link", exact: true }).click();
  await expect(review).not.toContainText("needs review");
  await review.getByRole("button", { name: "Unlink payment", exact: true }).click();
  await expect(review).not.toContainText("Confirmed link");
  await review.getByRole("button", { name: "Show rejected payments", exact: true }).click();
  await expect(manualCandidate).toContainText("You previously rejected or unlinked this payment.");
  await manualCandidate.getByRole("button", { name: "Relink this payment", exact: true }).click();
  await expect(review).toContainText("Confirmed link");
  await review.getByRole("button", { name: "Unlink payment", exact: true }).click();
  await expect(window.getByLabel("Application status")).toContainText("Ready for review");
  const secondPayment = await importCsvPayment(
    "synthetic-second-mortgage-payment.csv", "01.02.2026",
    "Second synthetic lender payment", "-1100.00", -110000, "9988776655"
  );
  const secondId = secondPayment.transactionId;
  await appShell.openWorkspace("Loans");
  await loans.selectLoan("Payment review mortgage");
  review = await openPaymentReview();
  await review.getByLabel("Payment account").selectOption(payment.accountId);
  await review.getByRole("button", { name: "Find payment proposals", exact: true }).click();
  await expect(review).toContainText("Second synthetic lender payment");
  await review.getByRole("button", { name: "Confirm payment link", exact: true }).click();
  await expect(review).toContainText("Confirmed link");
  const changes = loan.getByRole("region", {
    name: "Real-world loan changes for Payment review mortgage", exact: true,
  });
  await changes.getByRole("button", { name: "Record real-world loan change", exact: true }).click();
  const changeForm = changes.getByRole("form", { name: "Add real-world loan change", exact: true });
  await changeForm.getByLabel("Effective date", { exact: true }).fill("2026-02-15");
  await changeForm.getByLabel("Change type", { exact: true }).selectOption("early-payoff");
  await changeForm.getByRole("button", { name: "Save loan change", exact: true }).click();
  await expect(changes).toContainText("Early payoff effective 2026-02-15");
  await review.getByRole("button", { name: "Find payment proposals", exact: true }).click();
  await expect(review).toContainText("Confirmed link");
  await expect(review).not.toContainText("needs review");
  await changes.getByRole("button", {
    name: "Correct early payoff effective 2026-02-15", exact: true,
  }).click();
  const correction = changes.getByRole("form", { name: "Correct real-world loan change", exact: true });
  await correction.getByLabel("Correction action", { exact: true }).selectOption("void");
  await correction.getByRole("button", { name: "Append correction", exact: true }).click();
  await review.getByRole("button", { name: "Find payment proposals", exact: true }).click();
  await expect(review).not.toContainText("needs review");
  const refreshPath = join(dirname(databasePath), "synthetic-refreshed-schedule.html");
  writeFileSync(refreshPath, schedule.replace("15.01.2026", "16.01.2026")
    .replace("29.01.2026", "30.01.2026"), "utf8");
  await electronApp.evaluate((_, selectedPath: string) => {
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify([selectedPath]);
  }, refreshPath);
  const importButton = loan.getByRole("button", { name: "Import mortgage evidence", exact: true });
  if (await importButton.isVisible()) await importButton.click();
  await panel.getByRole("button", { name: "Choose mortgage HTML files", exact: true }).click();
  await importPreview.getByRole("radio", { name: "This updates the existing plan for this loan", exact: true }).check();
  await importPreview.getByRole("button", { name: "Accept mortgage evidence", exact: true }).click();
  await expect(importPreview).toBeHidden();
  const refreshedReview = await openPaymentReview();
  await refreshedReview.getByLabel("Payment account").selectOption(payment.accountId);
  await refreshedReview.getByRole("button", { name: "Find payment proposals", exact: true }).click();
  await expect(refreshedReview).toContainText("needs review");
  await expect(refreshedReview).toContainText("2026-01-30");
  const confirmReviewedLink = refreshedReview.getByRole("button", {
    name: "Confirm reviewed link",
    exact: true,
  });
  await confirmReviewedLink.focus();
  await expect(confirmReviewedLink).toBeFocused();
  await window.keyboard.press("Enter");
  await expect(refreshedReview).not.toContainText("needs review");
  expect(await window.evaluate(() =>
    document.documentElement.scrollWidth <= document.documentElement.clientWidth
  )).toBe(true);

  await appShell.openWorkspace("Review");
  await dashboard.selectMonth("2026-01");
  const januaryObligations = dashboard.monthlyTotalsSection.getByRole("list", {
    name: "Mortgage obligations",
    exact: true,
  });
  const januaryObligation = januaryObligations.getByRole("listitem");
  await expect(januaryObligation).toContainText("Payment review mortgage");
  await expect(januaryObligation).toContainText("Payment linked");
  await expect(januaryObligation).toContainText("Scheduled");
  await expect(januaryObligation).toContainText("Booked");
  await expect(januaryObligation).toContainText("Planned principal");
  await expect(januaryObligation).toContainText("Planned interest");
  await expect(januaryObligation).toContainText("Planned fee");
  await expect(januaryObligation).toContainText("2026-02-01");
  await expect(dashboard.expenseValue).toContainText(/1\s?100,00/);
  expect(await window.evaluate(() =>
    document.documentElement.scrollWidth <= document.documentElement.clientWidth
  )).toBe(true);
  await dashboard.selectMonth("2026-02");
  await expect(dashboard.expenseValue).toContainText(/2\s?200,00/);
  await expect(dashboard.monthlyTotalsSection.getByRole("list", {
    name: "Mortgage obligations",
    exact: true,
  })).toHaveCount(0);

  await dashboard.selectMonth("2026-01");
  await appShell.openWorkspace("Loans");
  await loans.selectLoan("Payment review mortgage");
  const reviewedLoan = loans.loan("Payment review mortgage");
  await reviewedLoan.getByRole("button", { name: "Review mortgage evidence undo", exact: true }).click();
  const undoReview = reviewedLoan.getByRole("region", { name: "Mortgage evidence undo review", exact: true });
  await expect(undoReview.getByText(/linked payments? will need review after undo/i)).toBeVisible();
  await expect(undoReview).toContainText("Second synthetic lender payment");
  await undoReview.getByRole("button", { name: "Confirm mortgage evidence undo", exact: true }).click();
  const affectedPayments = reviewedLoan.getByRole("region", { name: "Payments to review after undo" });
  await expect(affectedPayments).toContainText("Second synthetic lender payment");
  await expect(affectedPayments).toContainText("1 February 2026");
  await expect(affectedPayments).not.toContainText("T00:00:00");
  await affectedPayments.getByRole("button", { name: "Review payments in Current" }).click();
  const afterUndoReview = reviewedLoan.getByRole("region", { name: "Mortgage payment review", exact: true });
  await expect(afterUndoReview.getByLabel("Payment account")).toHaveValue(payment.accountId);
  await afterUndoReview.getByRole("button", { name: "Find payment proposals", exact: true }).click();
  await expect(afterUndoReview).toContainText("Second synthetic lender payment");
  await expect(afterUndoReview).toContainText("needs review");
  await reviewedLoan.getByRole("button", { name: "Review mortgage evidence undo", exact: true }).click();
  await reviewedLoan.getByRole("region", { name: "Mortgage evidence undo review", exact: true })
    .getByRole("button", { name: "Confirm mortgage evidence undo", exact: true }).click();
  await expect(reviewedLoan).toContainText("No active bank plan is selected.");
  await appShell.openWorkspace("Review");
  await expect(januaryObligation).toContainText("Source invalidated");
  await appShell.openWorkspace("Loans");
  await loans.selectLoan("Payment review mortgage");
  await expect(window.getByLabel("Application status")).toContainText("Ready for review");
  const corrected = new DatabaseSync(databasePath);
  try {
    corrected.prepare("UPDATE transactions SET amount_minor = ? WHERE id = ?").run(-109000, secondId);
  } finally {
    corrected.close();
  }
  await window.reload();
  await appShell.openWorkspace("Loans");
  await loans.selectLoan("Payment review mortgage");
  const reloadedLoan = loans.loan("Payment review mortgage");
  const reloadedReminder = reloadedLoan.getByRole("region", { name: "Payments to review after undo" });
  await expect(reloadedReminder).toContainText("Second synthetic lender payment");
  await reloadedReminder.getByRole("button", { name: "Review payments in Current" }).click();
  const reloadedReview = reloadedLoan.getByRole("region", { name: "Mortgage payment review", exact: true });
  await expect(reloadedReview.getByLabel("Payment account")).toHaveValue(payment.accountId);
  await reloadedReview.getByRole("button", { name: "Find payment proposals", exact: true }).click();
  await expect(reloadedReview).toContainText("Confirmed link");
  await expect(reloadedReview).toContainText("needs review");
  await expect(reloadedReview).toContainText("No bank plan is currently selected for this loan.");
  await reloadedReview.getByRole("button", { name: "Unlink payment", exact: true }).click();
  await expect(reloadedReview).not.toContainText("Confirmed link");
  await expect(reloadedReview).not.toContainText("Second synthetic lender payment");
  await expect(reloadedReminder).toHaveCount(0);
  await reloadedReview.getByLabel("Historical payment month").fill("2025-01");
  await reloadedReview.getByRole("button", { name: "Find booked payments", exact: true }).click();
  await expect(reloadedReview).toContainText("Historical loan link");
  await expect(reloadedReview).toContainText("Older synthetic lender payment");
  await reloadedReview.getByRole("button", { name: "Unlink loan payment", exact: true }).click();
  await expect(reloadedReview).not.toContainText("Historical loan link");
  const transactions = await window.evaluate(async () => (
    globalThis as typeof globalThis & { budgetApi: BudgetApi }
  ).budgetApi.review.list());
  expect(transactions.find((transaction) => transaction.id === payment.transactionId)?.amountMinor).toBe(-110000);
  expect(transactions.find((transaction) => transaction.id === olderPayment.transactionId)?.amountMinor).toBe(-105000);
  expect(transactions.find((transaction) => transaction.id === manualId)?.amountMinor).toBe(-110000);
  expect(transactions.find((transaction) => transaction.id === secondId)?.amountMinor).toBe(-109000);
});

test("shows split mortgage debits across accounts for review without recording an allocation", async ({
  appShell,
  databasePath,
  electronApp,
  window,
}) => {
  await window.evaluate(async () => {
    const api = (globalThis as typeof globalThis & { budgetApi: BudgetApi }).budgetApi;
    await api.setup.create({ householdName: "Synthetic household", accountName: "Current", currencyCode: "NOK" });
  });
  await window.reload();
  await appShell.openWorkspace("Loans");
  const loans = new LoanRegistryPage(window);
  await loans.addLoan({
    label: "Split review mortgage",
    principal: "100000",
    annualInterestRate: "5",
    termYears: "25",
    paymentAmount: "1100",
    paymentFrequency: "monthly",
    currencyCode: "NOK",
  });
  const loan = loans.loan("Split review mortgage");
  const path = join(dirname(databasePath), "synthetic-split-schedule.html");
  writeFileSync(path, `<h1>Nedbetalingsplan</h1>
    <dl><dt>Utskriftsdato</dt><dd>15.01.2026</dd><dt>Inngående saldo</dt><dd>100 000,00</dd>
      <dt>Lånenummer</dt><dd>loan-123</dd><dt>Lånevaluta</dt><dd>NOK</dd></dl>
    <table><tr><th>Termin</th><th>Forfallsdato</th><th>Avdrag</th><th>Renter</th>
      <th>Gebyr</th><th>Terminbeløp</th><th>Restgjeld</th></tr>
      <tr><td>Januar 2026</td><td>29.01.2026</td><td>1 000,00</td>
        <td>90,00</td><td>10,00</td><td>1 100,00</td><td>99 000,00</td></tr></table>`, "utf8");
  await electronApp.evaluate((_, selectedPath: string) => {
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify([selectedPath]);
  }, path);
  await loan.getByRole("button", { name: "Import mortgage evidence", exact: true }).click();
  const importPanel = window.getByRole("region", {
    name: "Mortgage evidence import for Split review mortgage", exact: true,
  });
  await importPanel.getByRole("button", { name: "Choose mortgage HTML files", exact: true }).click();
  const importPreview = window.getByRole("region", {
    name: "Mortgage evidence preview for Split review mortgage", exact: true,
  });
  await importPreview.getByRole("button", {
    name: "Confirm attachment to Split review mortgage", exact: true,
  }).click();
  await importPreview.getByRole("button", { name: "Accept mortgage evidence", exact: true }).click();
  await expect(importPreview).toBeHidden();

  const { accountId, otherAccountId } = await window.evaluate(async () => {
    const api = (globalThis as typeof globalThis & { budgetApi: BudgetApi }).budgetApi;
    const context = await api.accounts.getCurrent();
    const account = context?.accounts[0];
    if (context === null || account === undefined) throw new Error("Expected an account.");
    const otherAccount = await api.accounts.create({ accountName: "Savings", currencyCode: "NOK" });
    await api.accountCoverage.savePeriod({
      id: "synthetic-split-coverage",
      accountId: account.id,
      startDateIso: "2026-01-26",
      endDateIso: "2026-02-01",
      currencyCode: "NOK",
      sourceName: "Synthetic statement",
      sourceType: "manual",
      confirmed: true,
      confirmedAtIso: "2026-02-02T00:00:00.000Z",
    });
    return { accountId: account.id, otherAccountId: otherAccount.id };
  });
  const principalCsvPath = join(dirname(databasePath), "synthetic-split-principal.csv");
  const feeCsvPath = join(dirname(databasePath), "synthetic-split-fee.csv");
  writeFileSync(principalCsvPath, [
    "Utført dato;Beskrivelse;Beløp ut;Valuta;Melding/KID/Fakt.nr",
    "29.01.2026;Synthetic principal payment;-1090.00;NOK;loan-123",
  ].join("\n"), "utf8");
  writeFileSync(feeCsvPath, [
    "Utført dato;Beskrivelse;Beløp ut;Valuta;Melding/KID/Fakt.nr",
    "29.01.2026;Separate synthetic fee;-10.00;NOK;loan-123",
  ].join("\n"), "utf8");
  const importPayment = async (
    filePath: string,
    targetAccountId: string,
    firstImport: boolean,
  ): Promise<void> => {
    await electronApp.evaluate((_, selectedPath: string) => {
      process.env["BUDGET_TEST_IMPORT_FILE_DIALOG"] = "csv-selected";
      process.env["BUDGET_TEST_CSV_IMPORT_PATH"] = selectedPath;
    }, filePath);
    await appShell.openWorkspace("Import");
    const csv = new CsvImportPage(window);
    if (firstImport) {
      await appShell.selectImportFormat("CSV statement");
    } else {
      await csv.chooseFileButton.click();
    }
    await csv.accountSelect.selectOption(targetAccountId);
    await csv.preview(filePath);
    await csv.confirmImportButton.click();
    await expect(csv.successStatus).toContainText("Added 1 transaction");
  };
  await importPayment(principalCsvPath, accountId, true);
  await importPayment(feeCsvPath, otherAccountId, false);

  await appShell.openWorkspace("Loans");
  await loan.getByRole("button", { name: "Review mortgage payments", exact: true }).click();
  const review = loan.getByRole("region", { name: "Mortgage payment review", exact: true });
  await review.getByLabel("Payment account").selectOption(accountId);
  await review.getByLabel("Does this account pay the whole scheduled amount?").selectOption("full");
  await review.getByRole("button", { name: "Save payment account and cash scope", exact: true }).click();
  await expect(review).toContainText("Payment account and cash scope saved.");
  await review.getByRole("button", { name: "Find payment proposals", exact: true }).click();
  const groupReview = review.getByRole("region", { name: "Grouped mortgage payments", exact: true });
  await expect(groupReview).toContainText("Potential split payment");
  await expect(groupReview).toContainText("Synthetic principal payment");
  await expect(groupReview).toContainText("Separate synthetic fee");
  await expect(groupReview).toContainText("Account Current");
  await expect(groupReview).toContainText("Account Savings");
  await expect(groupReview).toContainText("No payment allocation has been recorded.");
  await expect(review.getByRole("button", { name: "Confirm payment link", exact: true })).toHaveCount(0);

  await appShell.openWorkspace("Review");
  const dashboard = new DashboardPage(window);
  await dashboard.selectMonth("2026-01");
  const obligation = dashboard.monthlyTotalsSection.getByRole("list", {
    name: "Mortgage obligations", exact: true,
  }).getByRole("listitem");
  await expect(obligation).toContainText("Split payment needs review");
  await expect(dashboard.expenseValue).toContainText("1 100,00");
  await dashboard.filterMortgageAccount("Savings");
  await dashboard.filterMortgageCurrency("NOK");
  await dashboard.monthlyTotalsSection.getByText(/^Filter mortgages/).click();
  await expect(dashboard.monthlyTotalsSection.getByText(/Filter mortgages.*2 active/))
    .toBeVisible();
  await dashboard.monthlyTotalsSection.getByText(/^Filter mortgages/).click();
  await expect(obligation).toContainText("Split payment needs review");
  await expect(dashboard.expenseValue).toContainText("1 100,00");
  await window.getByText("Filter overview", { exact: true }).click();
  await window.getByLabel("Overview account").selectOption(otherAccountId);
  await expect(dashboard.expenseValue).toContainText("10,00");
  await expect(obligation).toContainText("Split payment needs review");
  await window.getByLabel("Overview account").selectOption(accountId);
  await expect(dashboard.expenseValue).toContainText("1 090,00");
  await expect(obligation).toContainText("Split payment needs review");
  await window.getByLabel("Overview account").selectOption("");
  await expect(dashboard.expenseValue).toContainText("1 100,00");
  const reviewButtonBox = await obligation.getByRole("button", {
    name: "Review payments for Split review mortgage",
  }).boundingBox();
  const amountsBox = await obligation.locator(".mortgage-cash-event-values").boundingBox();
  if (reviewButtonBox === null || amountsBox === null) throw new Error("Expected visible mortgage controls.");
  expect(reviewButtonBox.height).toBeLessThan(80);
  expect(amountsBox.width).toBeGreaterThanOrEqual(180);
  await window.setViewportSize({ width: 390, height: 844 });
  expect(await window.evaluate(() =>
    document.documentElement.scrollWidth <= document.documentElement.clientWidth
  )).toBe(true);
  await window.setViewportSize({ width: 1280, height: 800 });
  await dashboard.selectMonth("2026-02");
  await expect(dashboard.monthlyTotalsSection.getByRole("combobox", { name: "Mortgage account" }))
    .toHaveValue(otherAccountId);
  await expect(dashboard.monthlyTotalsSection.getByRole("status")
    .filter({ hasText: "No mortgage obligations match" })).toBeVisible();
  await dashboard.selectMonth("2026-01");
  await expect(obligation).toContainText("Split payment needs review");
  await appShell.openWorkspace("Transactions");
  const ledger = new LedgerPage(window);
  await ledger.openMoreFilters();
  await expect(ledger.accountInput).toHaveValue("");
  await ledger.accountInput.selectOption(accountId);
  await appShell.openWorkspace("Review");
  await expect(dashboard.monthlyTotalsSection.getByRole("combobox", { name: "Mortgage account" }))
    .toHaveValue(otherAccountId);
  await dashboard.filterMortgageAccount("All accounts");
  await dashboard.filterMortgageCurrency("All currencies");

  await appShell.openWorkspace("Loans");
  await loans.selectLoan("Split review mortgage");
  await review.getByLabel("Historical payment month").fill("2026-01");
  await review.getByRole("button", { name: "Find booked payments", exact: true }).click();
  await review.getByRole("listitem").filter({ hasText: "Synthetic principal payment" })
    .getByRole("button", { name: "Link to loan", exact: true }).click();
  await expect(review).toContainText("Historical loan link saved.");
  await appShell.openWorkspace("Review");
  await expect(obligation).toContainText("Payment not confirmed");

  await appShell.openWorkspace("Loans");
  await loans.selectLoan("Split review mortgage");
  await review.getByRole("button", { name: "Unlink loan payment", exact: true }).click();
  await expect(review).toContainText("Loan payment unlinked.");
  await appShell.openWorkspace("Review");
  await expect(obligation).toContainText("Split payment needs review");

  await appShell.openWorkspace("Import");
  const importHistory = new ImportHistoryPage(window);
  await importHistory.open();
  await importHistory.requestUndo("synthetic-split-principal.csv");
  await importHistory.confirmUndo();
  await expect(importHistory.undoResult).toContainText("1 imported item removed.");
  await importHistory.requestUndo("synthetic-split-fee.csv");
  await importHistory.confirmUndo();
  await expect(importHistory.section.getByRole("status", {
    name: "Import undo result", exact: true,
  }).last()).toContainText("1 imported item removed.");

  await appShell.openWorkspace("Loans");
  await loans.selectLoan("Split review mortgage");
  await review.getByRole("button", { name: "Find payment proposals", exact: true }).click();
  await expect(groupReview).toContainText("Original transaction evidence is unavailable");
  await appShell.openWorkspace("Review");
  await expect(obligation).toContainText("Split payment needs review");
  await dashboard.monthlyTotalsSection.getByRole("button", {
    name: "Review payments for Split review mortgage", exact: true,
  }).click();
  await expect(groupReview).toContainText("Original transaction evidence is unavailable");

  const snapshotPath = join(dirname(databasePath), "synthetic-split-review-without-evidence.json");
  await appShell.openWorkspace("Data safety");
  const recovery = new RecoveryPage(window);
  await recovery.backupPathInput.fill(snapshotPath);
  await recovery.backupCreateButton.click();
  await expect(recovery.backupSuccess).toContainText(snapshotPath);

  await electronApp.close();
  const restartedApp = await electron.launch({
    args: [
      "--lang=en-GB",
      `--user-data-dir=${join(dirname(databasePath), "electron-profile")}`,
      join(process.cwd(), "out", "main", "index.js"),
    ],
    env: {
      ...process.env,
      BUDGET_DB_PATH: databasePath,
      BUDGET_TEST_LEDGER_SEED: "empty",
      NODE_ENV: "test",
    },
  });
  try {
    const restartedWindow = await restartedApp.firstWindow();
    await restartedWindow.waitForLoadState("domcontentloaded");
    const restartedShell = new AppShellPage(restartedWindow);
    await restartedShell.openWorkspace("Loans");
    const restartedLoans = new LoanRegistryPage(restartedWindow);
    await restartedLoans.selectLoan("Split review mortgage");
    const restartedLoan = restartedLoans.loan("Split review mortgage");
    await restartedLoan.getByRole("button", { name: "Review mortgage payments", exact: true }).click();
    const restartedReview = restartedLoan.getByRole("region", {
      name: "Mortgage payment review", exact: true,
    });
    await expect(restartedReview.getByLabel("Payment account")).toHaveValue(accountId);
    await restartedReview.getByRole("button", { name: "Find payment proposals", exact: true }).click();
    const restartedGroupReview = restartedReview.getByRole("region", {
      name: "Grouped mortgage payments", exact: true,
    });
    await expect(restartedGroupReview).toContainText("Original transaction evidence is unavailable");

    await restartedShell.openWorkspace("Review");
    const restartedDashboard = new DashboardPage(restartedWindow);
    await restartedDashboard.selectMonth("2026-01");
    await restartedDashboard.filterMortgageAccount("Savings");
    await restartedDashboard.filterMortgageCurrency("NOK");
    await restartedShell.openWorkspace("Data safety");
    const restartedRecovery = new RecoveryPage(restartedWindow);
    await restartedRecovery.restorePathInput.fill(snapshotPath);
    await restartedRecovery.reviewSnapshotButton.click();
    await expect(restartedRecovery.snapshotReviewSuccess).toBeVisible();
    restartedWindow.once("dialog", async (dialog) => {
      expect(dialog.type()).toBe("confirm");
      await dialog.accept();
    });
    await restartedRecovery.restoreButton.click();
    await expect(restartedRecovery.restoreSuccess).toContainText("Restore complete.");

    await restartedShell.openWorkspace("Review");
    await restartedDashboard.selectMonth("2026-01");
    await restartedDashboard.openMortgageFilters();
    await expect(restartedDashboard.monthlyTotalsSection.getByRole("combobox", { name: "Mortgage account" }))
      .toHaveValue("");
    await expect(restartedDashboard.monthlyTotalsSection.getByRole("combobox", { name: "Mortgage currency" }))
      .toHaveValue("");
    await restartedShell.openWorkspace("Loans");
    await restartedLoans.selectLoan("Split review mortgage");
    if (!(await restartedReview.isVisible())) {
      await restartedLoan.getByRole("button", { name: "Review mortgage payments", exact: true }).click();
    }
    await expect(restartedReview.getByLabel("Payment account")).toHaveValue(accountId);
    await restartedReview.getByRole("button", { name: "Find payment proposals", exact: true }).click();
    await expect(restartedReview.getByRole("region", {
      name: "Grouped mortgage payments", exact: true,
    })).toContainText("Original transaction evidence is unavailable");
  } finally {
    await restartedApp.close();
  }
});

test("requires explicit review when a mortgage schedule omits the exact due date", async ({
  appShell,
  databasePath,
  electronApp,
  window,
}) => {
  await window.getByLabel("Household name").fill("Synthetic household");
  await window.getByLabel("Account name").fill("Current");
  await window.getByRole("button", { name: "Create local ledger", exact: true }).click();
  await appShell.openWorkspace("Loans");
  const loans = new LoanRegistryPage(window);
  await loans.addLoan({
    label: "Unknown date mortgage",
    principal: "100000",
    annualInterestRate: "5",
    termYears: "25",
    paymentAmount: "1100",
    paymentFrequency: "monthly",
    currencyCode: "NOK",
  });
  const loan = loans.loan("Unknown date mortgage");
  const schedulePath = join(dirname(databasePath), "synthetic-unknown-date-schedule.html");
  writeFileSync(schedulePath, `<h1>Nedbetalingsplan</h1>
    <dl><dt>Utskriftsdato</dt><dd>15.01.2026</dd><dt>Inngående saldo</dt><dd>100 000,00</dd>
      <dt>Lånenummer</dt><dd>loan-123</dd><dt>Lånevaluta</dt><dd>NOK</dd>
      <dt>Trekkdato</dt><dd>29.</dd></dl>
    <table><tr><th>Termin</th><th>Avdrag</th><th>Renter</th>
      <th>Gebyr</th><th>Terminbeløp</th><th>Restgjeld</th></tr>
      <tr><td>Januar 2026</td><td>1 000,00</td>
        <td>90,00</td><td>10,00</td><td>1 100,00</td><td>99 000,00</td></tr></table>`, "utf8");
  await electronApp.evaluate((_, selectedPath: string) => {
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify([selectedPath]);
  }, schedulePath);
  await loan.getByRole("button", { name: "Import mortgage evidence", exact: true }).click();
  const panel = window.getByRole("region", {
    name: "Mortgage evidence import for Unknown date mortgage", exact: true,
  });
  await panel.getByRole("button", { name: "Choose mortgage HTML files", exact: true }).click();
  const preview = window.getByRole("region", {
    name: "Mortgage evidence preview for Unknown date mortgage", exact: true,
  });
  await preview.getByRole("button", { name: "Confirm attachment to Unknown date mortgage", exact: true }).click();
  await preview.getByRole("button", { name: "Accept mortgage evidence", exact: true }).click();
  await expect(preview).toBeHidden();

  const csvPath = join(dirname(databasePath), "synthetic-unknown-date-payment.csv");
  writeFileSync(csvPath, [
    "Utført dato;Beskrivelse;Beløp ut;Valuta;Melding/KID/Fakt.nr",
    "29.01.2026;Synthetic lender without due date;-1100.00;NOK;loan-123",
  ].join("\n"), "utf8");
  await electronApp.evaluate((_, selectedPath: string) => {
    process.env["BUDGET_TEST_IMPORT_FILE_DIALOG"] = "csv-selected";
    process.env["BUDGET_TEST_CSV_IMPORT_PATH"] = selectedPath;
  }, csvPath);
  await appShell.openWorkspace("Import");
  const csv = new CsvImportPage(window);
  await csv.chooseFileButton.click();
  await csv.preview(csvPath);
  await csv.confirmImportButton.click();
  await expect(csv.successStatus).toContainText("Added 1 transaction");
  const before = await window.evaluate(async () => (
    globalThis as typeof globalThis & { budgetApi: BudgetApi }
  ).budgetApi.review.list());

  await appShell.openWorkspace("Loans");
  await loans.selectLoan("Unknown date mortgage");
  await loan.getByRole("button", { name: "Review mortgage payments", exact: true }).click();
  const review = loan.getByRole("region", { name: "Mortgage payment review", exact: true });
  await review.getByLabel("Payment account").selectOption({ label: "Current" });
  await review.getByLabel("Does this account pay the whole scheduled amount?").selectOption("full");
  await review.getByRole("button", { name: "Save payment account and cash scope", exact: true }).click();
  await review.getByRole("button", { name: "Find payment proposals", exact: true }).click();
  await expect(review).toContainText("The bank did not supply an exact due date");
  await expect(review).not.toContainText("Automatically linked");
  const candidate = review.getByRole("listitem").filter({ hasText: "Synthetic lender without due date" });
  await expect(candidate).toContainText("due date unknown");
  await candidate.getByRole("button", { name: "Link this payment", exact: true }).click();
  await expect(review).toContainText("Confirmed link");
  const after = await window.evaluate(async () => (
    globalThis as typeof globalThis & { budgetApi: BudgetApi }
  ).budgetApi.review.list());
  expect(after).toEqual(before);
});

test("shows both original obligations beside an unresolved combined payment from the overview", async ({
  appShell,
  databasePath,
  electronApp,
  window,
}) => {
  await window.evaluate(async () => {
    const api = (globalThis as typeof globalThis & { budgetApi: BudgetApi }).budgetApi;
    await api.setup.create({ householdName: "Synthetic household", accountName: "Current", currencyCode: "NOK" });
  });
  await window.reload();
  await appShell.openWorkspace("Loans");
  const loans = new LoanRegistryPage(window);
  await loans.addLoan({
    label: "Combined loan one",
    principal: "100000",
    annualInterestRate: "5",
    termYears: "25",
    paymentAmount: "700",
    paymentFrequency: "monthly",
    currencyCode: "NOK",
  });
  await loans.addLoan({
    label: "Combined loan two",
    principal: "100000",
    annualInterestRate: "5",
    termYears: "25",
    paymentAmount: "400",
    paymentFrequency: "monthly",
    currencyCode: "NOK",
  });

  const sharedReference = "9988776655";
  const baseSchedule = `<h1>Nedbetalingsplan</h1>
    <dl><dt>Utskriftsdato</dt><dd>15.01.2026</dd><dt>Inngående saldo</dt><dd>100 000,00</dd>
      <dt>Lånenummer</dt><dd>${sharedReference}</dd><dt>Lånevaluta</dt><dd>NOK</dd></dl>
    <table><tr><th>Termin</th><th>Forfallsdato</th><th>Avdrag</th><th>Renter</th>
      <th>Gebyr</th><th>Terminbeløp</th><th>Restgjeld</th></tr>
      <tr><td>Januar 2026</td><td>29.01.2026</td><td>1 000,00</td>
        <td>90,00</td><td>10,00</td><td>1 100,00</td><td>99 000,00</td></tr></table>`;
  const firstSchedulePath = join(dirname(databasePath), "synthetic-combined-first-schedule.html");
  const secondSchedulePath = join(dirname(databasePath), "synthetic-combined-second-schedule.html");
  writeFileSync(firstSchedulePath, baseSchedule
    .replace("1 000,00", "600,00")
    .replace("1 100,00", "700,00")
    .replace("99 000,00", "99 400,00"), "utf8");
  writeFileSync(secondSchedulePath, baseSchedule
    .replace("1 000,00", "300,00")
    .replace("1 100,00", "400,00")
    .replace("99 000,00", "99 700,00"), "utf8");

  const importSchedule = async (loanLabel: string, schedulePath: string): Promise<void> => {
    await loans.selectLoan(loanLabel);
    const loan = loans.loan(loanLabel);
    await electronApp.evaluate((_, selectedPath: string) => {
      process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
      process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify([selectedPath]);
    }, schedulePath);
    await loan.getByRole("button", { name: "Import mortgage evidence", exact: true }).click();
    const importPanel = window.getByRole("region", {
      name: `Mortgage evidence import for ${loanLabel}`, exact: true,
    });
    await importPanel.getByRole("button", { name: "Choose mortgage HTML files", exact: true }).click();
    const preview = window.getByRole("region", {
      name: `Mortgage evidence preview for ${loanLabel}`, exact: true,
    });
    await preview.getByRole("button", {
      name: `Confirm attachment to ${loanLabel}`, exact: true,
    }).click();
    await preview.getByRole("radio", { name: "Start a new plan history for this loan", exact: true }).check();
    await preview.getByRole("button", { name: "Accept mortgage evidence", exact: true }).click();
    await expect(preview).toBeHidden();
  };
  await importSchedule("Combined loan one", firstSchedulePath);
  await importSchedule("Combined loan two", secondSchedulePath);

  const accountId = await window.evaluate(async () => {
    const api = (globalThis as typeof globalThis & { budgetApi: BudgetApi }).budgetApi;
    const context = await api.accounts.getCurrent();
    const account = context?.accounts[0];
    if (context === null || account === undefined) throw new Error("Expected an account.");
    await api.accountCoverage.savePeriod({
      id: "synthetic-combined-coverage",
      accountId: account.id,
      startDateIso: "2026-01-26",
      endDateIso: "2026-02-01",
      currencyCode: "NOK",
      sourceName: "Synthetic statement",
      sourceType: "manual",
      confirmed: true,
      confirmedAtIso: "2026-02-02T00:00:00.000Z",
    });
    return account.id;
  });
  const csvPath = join(dirname(databasePath), "synthetic-combined-payment.csv");
  writeFileSync(csvPath, [
    "Utført dato;Beskrivelse;Beløp ut;Valuta;Melding/KID/Fakt.nr",
    `29.01.2026;Synthetic combined mortgage payment;-1100.00;NOK;${sharedReference}`,
  ].join("\n"), "utf8");
  await electronApp.evaluate((_, selectedPath: string) => {
    process.env["BUDGET_TEST_IMPORT_FILE_DIALOG"] = "csv-selected";
    process.env["BUDGET_TEST_CSV_IMPORT_PATH"] = selectedPath;
  }, csvPath);
  await appShell.openWorkspace("Import");
  await appShell.selectImportFormat("CSV statement");
  const csv = new CsvImportPage(window);
  await csv.preview(csvPath);
  await csv.confirmImportButton.click();
  await expect(csv.successStatus).toContainText("Added 1 transaction");

  await appShell.openWorkspace("Review");
  const dashboard = new DashboardPage(window);
  await dashboard.selectMonth("2026-01");
  const mortgageObligations = dashboard.monthlyTotalsSection.getByRole("list", {
    name: "Mortgage obligations", exact: true,
  });
  for (const loanLabel of ["Combined loan one", "Combined loan two"]) {
    await expect(mortgageObligations.getByRole("listitem").filter({ hasText: loanLabel }))
      .toContainText("Combined payment needs review");
  }
  await mortgageObligations.getByRole("button", {
    name: "Review payments for Combined loan one", exact: true,
  }).click();
  const loan = loans.loan("Combined loan one");
  const review = loan.getByRole("region", { name: "Mortgage payment review", exact: true });
  await expect(review).toBeVisible();
  await review.getByLabel("Payment account").selectOption(accountId);
  await review.getByRole("button", { name: "Find payment proposals", exact: true }).click();
  const groupReview = review.getByRole("region", { name: "Grouped mortgage payments", exact: true });
  await expect(groupReview).toContainText("Potential combined payment");
  await expect(groupReview).toContainText("Booked 2026-01-29");
  await expect(groupReview).toContainText("Synthetic combined mortgage payment");
  await expect(groupReview).toContainText("1 100,00");
  await expect(groupReview).toContainText("No payment allocation has been recorded.");
  await expect(review.getByRole("button", { name: "Confirm payment link", exact: true })).toHaveCount(0);
  const originalObligations = groupReview.getByRole("list", {
    name: "Original mortgage obligations", exact: true,
  });
  await expect(originalObligations).toContainText("Combined loan one");
  await expect(originalObligations).toContainText("Combined loan two");
  await expect(originalObligations).toContainText("Scheduled");
  await expect(originalObligations).toContainText("700,00");
  await expect(originalObligations).toContainText("400,00");
  await expect(originalObligations).toContainText("Planned principal");
  await expect(originalObligations).toContainText("Planned interest");
  await expect(originalObligations).toContainText("Planned fee");
  await window.setViewportSize({ width: 390, height: 844 });
  expect(await window.evaluate(() =>
    document.documentElement.scrollWidth <= document.documentElement.clientWidth
  )).toBe(true);

  await appShell.openWorkspace("Review");
  await dashboard.selectMonth("2026-02");
  await expect(dashboard.monthlyTotalsSection.getByRole("list", {
    name: "Mortgage obligations", exact: true,
  })).toHaveCount(0);
  await dashboard.selectMonth("2026-01");
  for (const loanLabel of ["Combined loan one", "Combined loan two"]) {
    await expect(mortgageObligations.getByRole("listitem").filter({ hasText: loanLabel }))
      .toContainText("Combined payment needs review");
  }
  await window.getByText("Filter overview", { exact: true }).click();
  await window.getByLabel("Overview account").selectOption(accountId);
  await window.getByLabel("Overview currency").selectOption("NOK");
  await expect(dashboard.expenseValue).toContainText("0,00");
  for (const loanLabel of ["Combined loan one", "Combined loan two"]) {
    await expect(mortgageObligations.getByRole("listitem").filter({ hasText: loanLabel }))
      .toContainText("Combined payment needs review");
  }
  await dashboard.monthlyTotalsSection.getByText(/^Filter mortgages/).click();
  await window.getByLabel("Mortgage account").selectOption(accountId);
  await window.getByLabel("Mortgage currency").selectOption("NOK");
  for (const loanLabel of ["Combined loan one", "Combined loan two"]) {
    await expect(mortgageObligations.getByRole("listitem").filter({ hasText: loanLabel }))
      .toContainText("Combined payment needs review");
  }
  await window.getByLabel("Mortgage account").selectOption({ label: "Current" });
  await window.getByLabel("Overview account").selectOption({ label: "Current" });

  const snapshotPath = join(dirname(databasePath), "synthetic-combined-review.json");
  await appShell.openWorkspace("Data safety");
  const recovery = new RecoveryPage(window);
  await recovery.backupPathInput.fill(snapshotPath);
  await recovery.backupCreateButton.click();
  await expect(recovery.backupSuccess).toContainText(snapshotPath);

  await appShell.openWorkspace("Import");
  const history = new ImportHistoryPage(window);
  await history.open();
  await history.requestUndo("synthetic-combined-payment.csv");
  await history.confirmUndo();
  await expect(history.undoResult).toContainText("1 imported item removed.");

  await electronApp.close();
  const restartedApp = await electron.launch({
    args: [
      "--lang=en-GB",
      `--user-data-dir=${join(dirname(databasePath), "electron-profile")}`,
      join(process.cwd(), "out", "main", "index.js"),
    ],
    env: {
      ...process.env,
      BUDGET_DB_PATH: databasePath,
      BUDGET_TEST_LEDGER_SEED: "empty",
      NODE_ENV: "test",
    },
  });
  try {
    const restartedWindow = await restartedApp.firstWindow();
    await restartedWindow.waitForLoadState("domcontentloaded");
    const restartedShell = new AppShellPage(restartedWindow);
    await restartedShell.openWorkspace("Loans");
    const restartedLoans = new LoanRegistryPage(restartedWindow);
    await restartedLoans.selectLoan("Combined loan one");
    const restartedLoan = restartedLoans.loan("Combined loan one");
    await restartedLoan.getByRole("button", { name: "Review mortgage payments", exact: true }).click();
    const restartedReview = restartedLoan.getByRole("region", {
      name: "Mortgage payment review", exact: true,
    });
    await restartedReview.getByLabel("Payment account").selectOption(accountId);
    await restartedReview.getByRole("button", { name: "Find payment proposals", exact: true }).click();
    await expect(restartedReview.getByRole("region", {
      name: "Grouped mortgage payments", exact: true,
    })).toContainText("Original transaction evidence is unavailable");

    await restartedShell.openWorkspace("Data safety");
    const restartedRecovery = new RecoveryPage(restartedWindow);
    await restartedRecovery.restorePathInput.fill(snapshotPath);
    await restartedRecovery.reviewSnapshotButton.click();
    await expect(restartedRecovery.snapshotReviewSuccess).toBeVisible();
    restartedWindow.once("dialog", async (dialog) => {
      expect(dialog.type()).toBe("confirm");
      await dialog.accept();
    });
    await restartedRecovery.restoreButton.click();
    await expect(restartedRecovery.restoreSuccess).toContainText("Restore complete.");

    await restartedShell.openWorkspace("Review");
    const restoredDashboard = new DashboardPage(restartedWindow);
    await restoredDashboard.selectMonth("2026-01");
    const restoredObligations = restoredDashboard.monthlyTotalsSection.getByRole("list", {
      name: "Mortgage obligations", exact: true,
    });
    for (const loanLabel of ["Combined loan one", "Combined loan two"]) {
      await expect(restoredObligations.getByRole("listitem").filter({ hasText: loanLabel }))
        .toContainText("Combined payment needs review");
    }
    await restoredObligations.getByRole("button", {
      name: "Review payments for Combined loan one", exact: true,
    }).click();
    await restartedReview.getByLabel("Payment account").selectOption(accountId);
    await restartedReview.getByRole("button", { name: "Find payment proposals", exact: true }).click();
    const restoredGroup = restartedReview.getByRole("region", {
      name: "Grouped mortgage payments", exact: true,
    });
    await expect(restoredGroup).toContainText("Potential combined payment");
    await expect(restoredGroup).toContainText("Synthetic combined mortgage payment");
    await expect(restoredGroup).toContainText("Combined loan one");
    await expect(restoredGroup).toContainText("Combined loan two");
    await expect(restoredGroup).toContainText("No payment allocation has been recorded.");
  } finally {
    await restartedApp.close();
  }
});

test("links an explicit mortgage reversal and preserves both booked transactions after restart", async ({
  appShell,
  databasePath,
  electronApp,
  window,
}) => {
  await window.evaluate(async () => {
    const api = (globalThis as typeof globalThis & { budgetApi: BudgetApi }).budgetApi;
    await api.setup.create({ householdName: "Synthetic household", accountName: "Current", currencyCode: "NOK" });
  });
  await window.reload();
  await appShell.openWorkspace("Loans");
  const loans = new LoanRegistryPage(window);
  await loans.addLoan({
    label: "Reversal review mortgage",
    principal: "100000",
    annualInterestRate: "5",
    termYears: "25",
    paymentAmount: "1100",
    paymentFrequency: "monthly",
    currencyCode: "NOK",
  });
  const loan = loans.loan("Reversal review mortgage");
  const path = join(dirname(databasePath), "synthetic-reversal-schedule.html");
  writeFileSync(path, `<h1>Nedbetalingsplan</h1>
    <dl><dt>Utskriftsdato</dt><dd>15.01.2026</dd><dt>Inngående saldo</dt><dd>100 000,00</dd>
      <dt>Lånenummer</dt><dd>loan-123</dd><dt>Lånevaluta</dt><dd>NOK</dd></dl>
    <table><tr><th>Termin</th><th>Forfallsdato</th><th>Avdrag</th><th>Renter</th>
      <th>Gebyr</th><th>Terminbeløp</th><th>Restgjeld</th></tr>
      <tr><td>Januar 2026</td><td>29.01.2026</td><td>1 000,00</td>
        <td>90,00</td><td>10,00</td><td>1 100,00</td><td>99 000,00</td></tr></table>`, "utf8");
  await electronApp.evaluate((_, selectedPath: string) => {
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify([selectedPath]);
  }, path);
  await loan.getByRole("button", { name: "Import mortgage evidence", exact: true }).click();
  const importPanel = window.getByRole("region", {
    name: "Mortgage evidence import for Reversal review mortgage", exact: true,
  });
  await importPanel.getByRole("button", { name: "Choose mortgage HTML files", exact: true }).click();
  const importPreview = window.getByRole("region", {
    name: "Mortgage evidence preview for Reversal review mortgage", exact: true,
  });
  await importPreview.getByRole("button", {
    name: "Confirm attachment to Reversal review mortgage", exact: true,
  }).click();
  await importPreview.getByRole("button", { name: "Accept mortgage evidence", exact: true }).click();
  await expect(importPreview).toBeHidden();

  const accountId = await window.evaluate(async () => {
    const api = (globalThis as typeof globalThis & { budgetApi: BudgetApi }).budgetApi;
    const context = await api.accounts.getCurrent();
    const account = context?.accounts[0];
    if (context === null || account === undefined) throw new Error("Expected an account.");
    await api.accountCoverage.savePeriod({
      id: "synthetic-reversal-coverage", accountId: account.id, startDateIso: "2026-01-26",
      endDateIso: "2026-02-03", currencyCode: "NOK", sourceName: "Synthetic statement",
      sourceType: "manual", confirmed: true, confirmedAtIso: "2026-02-03T00:00:00.000Z",
    });
    return account.id;
  });
  const csvPath = join(dirname(databasePath), "synthetic-reversal-transactions.csv");
  writeFileSync(csvPath, [
    "Utført dato;Beskrivelse;Beløp inn;Beløp ut;Valuta;Melding/KID/Fakt.nr",
    "29.01.2026;Synthetic mortgage payment;;-1100.00;NOK;loan-123",
    "02.02.2026;Synthetic mortgage refund;1100.00;;NOK;",
  ].join("\n"), "utf8");
  await electronApp.evaluate((_, selectedPath: string) => {
    process.env["BUDGET_TEST_IMPORT_FILE_DIALOG"] = "csv-selected";
    process.env["BUDGET_TEST_CSV_IMPORT_PATH"] = selectedPath;
  }, csvPath);
  await appShell.openWorkspace("Import");
  await appShell.selectImportFormat("CSV statement");
  const csv = new CsvImportPage(window);
  await csv.preview(csvPath);
  await csv.confirmImportButton.click();
  await expect(csv.successStatus).toContainText("Added 2 transactions");
  await appShell.openWorkspace("Loans");
  const entries = await window.evaluate(async () => {
    const api = (globalThis as typeof globalThis & { budgetApi: BudgetApi }).budgetApi;
    const transactions = await api.review.list();
    const debit = transactions.find((transaction) => transaction.merchantRaw === "Synthetic mortgage payment");
    const credit = transactions.find((transaction) => transaction.merchantRaw === "Synthetic mortgage refund");
    if (debit === undefined || credit === undefined) throw new Error("Expected imported mortgage transactions.");
    return { debitId: debit.id, creditId: credit.id };
  });

  await loan.getByRole("button", { name: "Review mortgage payments", exact: true }).click();
  const review = loan.getByRole("region", { name: "Mortgage payment review", exact: true });
  await review.getByLabel("Payment account").selectOption(accountId);
  await review.getByRole("button", { name: "Find payment proposals", exact: true }).click();
  await review.getByRole("button", { name: "Confirm payment link", exact: true }).click();
  await expect(review).toContainText("Confirmed link");
  await expect(review).toContainText("Synthetic mortgage refund");
  await expect(review.getByRole("button", { name: "Link this reversal", exact: true })).toHaveCount(1);
  await review.getByRole("button", { name: "Link this reversal", exact: true }).click();
  await expect(review).toContainText("Explicit reversal linked");
  await expect(review).toContainText("needs review");

  await window.reload();
  await appShell.openWorkspace("Loans");
  await loans.selectLoan("Reversal review mortgage");
  const reloadedLoan = loans.loan("Reversal review mortgage");
  await reloadedLoan.getByRole("button", { name: "Review mortgage payments", exact: true }).click();
  const reloadedReview = reloadedLoan.getByRole("region", { name: "Mortgage payment review", exact: true });
  await reloadedReview.getByLabel("Payment account").selectOption(accountId);
  await reloadedReview.getByRole("button", { name: "Find payment proposals", exact: true }).click();
  await expect(reloadedReview).toContainText("Explicit reversal linked");
  await expect(reloadedReview).toContainText("Synthetic mortgage refund");
  const transactions = await window.evaluate(async () => (
    globalThis as typeof globalThis & { budgetApi: BudgetApi }
  ).budgetApi.review.list());
  expect(transactions.find((transaction) => transaction.id === entries.debitId)?.amountMinor).toBe(-110000);
  expect(transactions.find((transaction) => transaction.id === entries.creditId)?.amountMinor).toBe(110000);

  await appShell.openWorkspace("Review");
  const dashboard = new DashboardPage(window);
  await dashboard.selectMonth("2026-01");
  const obligation = dashboard.monthlyTotalsSection.getByRole("list", {
    name: "Mortgage obligations", exact: true,
  }).getByRole("listitem");
  await expect(obligation.getByText("Explicit reversal linked. Payment review remains open.", { exact: true }))
    .toBeVisible();
  await expect(obligation).toContainText("Explicit reversal linked: Synthetic mortgage refund");
  await expect(obligation).toContainText(/Previously linked\s+−1\s?100,00/);
  await expect(obligation).not.toContainText(/Previously linked\s+1\s?100,00/);

  await appShell.openWorkspace("Loans");
  await loans.selectLoan("Reversal review mortgage");
  const correctionLoan = loans.loan("Reversal review mortgage");
  const correctionReview = correctionLoan.getByRole("region", { name: "Mortgage payment review", exact: true });
  await correctionReview.getByLabel("Payment account").selectOption(accountId);
  await correctionReview.getByRole("button", { name: "Find payment proposals", exact: true }).click();
  await correctionReview.getByRole("button", { name: "Unlink payment", exact: true }).click();
  await expect(correctionReview).toContainText("Payment link removed.");
  await correctionReview.getByRole("button", { name: "Show rejected payments", exact: true }).click();
  await expect(correctionReview.getByRole("button", { name: "Relink this payment", exact: true })).toBeVisible();
  await correctionReview.getByRole("button", { name: "Relink this payment", exact: true }).click();
  await expect(correctionReview).toContainText("Confirmed link");
  await appShell.openWorkspace("Review");
  await dashboard.selectMonth("2026-01");
  await expect(obligation).toContainText("Previously linked reversal: Synthetic mortgage refund");
  await expect(obligation).not.toContainText("Explicit reversal linked: Synthetic mortgage refund");
  await expect(obligation).toContainText(/Booked\s+−1\s?100,00/);
});
