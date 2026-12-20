import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { _electron as electron } from "@playwright/test";
import { test, expect } from "./fixtures/electron.js";
import { AppShellPage } from "./pom/AppShellPage.js";
import { LoanRegistryPage } from "./pom/LoanRegistryPage.js";
import { PropertyRegistryPage } from "./pom/PropertyRegistryPage.js";
import { ManualEntryPage } from "./pom/ManualEntryPage.js";
import { RecoveryPage } from "./pom/RecoveryPage.js";
import type { BudgetApi } from "../../src/renderer/preload.js";
import { createLocalLedgerDatabase } from "../../src/app/backup/localLedgerSqlite.js";
import { mortgageObligationId } from "../../src/shared/mortgageCashEvents.js";

test("replacement refresh and dependent undo keep the loan journey and forecast truthful", async ({
  appShell, databasePath, electronApp, forecast, window,
}) => {
  await appShell.openWorkspace("Import");
  await appShell.selectImportFormat("Manual transaction");
  const manualEntry = new ManualEntryPage(window);
  await manualEntry.submitEntry({
    accountId: "sample-acc", bookedAtIso: "2026-10-15", amountNok: "-1234",
    merchantRaw: "Synthetic household expense", categoryId: "groceries",
  });
  await expect(manualEntry.successStatus).toBeVisible();
  await appShell.openWorkspace("Review");
  await window.getByText("Plan ahead", { exact: true }).click();
  await expect(forecast.projectedDescription).toBeVisible();
  const forecastBefore = await forecast.section.getByRole("listitem").allTextContents();
  expect(forecastBefore.join(" ")).toContain("2026-12");

  await appShell.openWorkspace("Loans");
  const loans = new LoanRegistryPage(window);
  for (const label of ["Original", "Replacement", "Successor"]) {
    await loans.addLoan({
      label, principal: "100000", annualInterestRate: "5", termYears: "25",
      paymentAmount: "1100", paymentFrequency: "monthly", currencyCode: "NOK",
    });
  }
  const fixtures = join(process.cwd(), "tests", "fixtures", "synthetic");
  const details = readFileSync(join(fixtures, "rogaland-2026-11-mortgage-details-dated.html"), "utf8");
  const paths = ["21", "22", "23"].map((day) => {
    const path = join(dirname(databasePath), `replacement-details-${day}.html`);
    writeFileSync(path, details.replace("21.11.2026", `${day}.11.2026`));
    return path;
  });
  const schedule = join(fixtures, "rogaland-2026-11-mortgage-schedule.html");
  async function importEvidence(label: string, day: number, decision?: "same" | "replace", replaced?: string) {
    await loans.selectLoan(label);
    const loan = loans.loan(label);
    const open = loan.getByRole("button", { name: "Import mortgage evidence", exact: true });
    if (await open.isVisible()) await open.click();
    await electronApp.evaluate((_, selectedPaths: readonly string[]) => {
      process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
      process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify(selectedPaths);
    }, [paths[day]!, schedule]);
    await loan.getByRole("button", { name: "Choose mortgage HTML files", exact: true }).click();
    const preview = loan.getByRole("region", { name: `Mortgage evidence preview for ${label}`, exact: true });
    if (decision === undefined) {
      await preview.getByRole("button", { name: `Confirm attachment to ${label}`, exact: true }).click();
      const baseline = preview.getByRole("radio", { name: "Start a new plan history for this loan", exact: true });
      if (await baseline.isVisible()) await baseline.check();
    } else if (decision === "same") {
      await preview.getByRole("radio", { name: "This updates the existing plan for this loan", exact: true }).check();
    } else {
      await expect(preview.getByText(/replaces another existing loan/i)).toBeVisible();
      await expect(preview.getByText(/borrowing alongside another existing loan/i)).toBeVisible();
      await preview.getByRole("radio", { name: "Replacement loan", exact: true }).check();
      await preview.getByLabel("Loan being replaced", { exact: true }).selectOption({ label: replaced! });
      await preview.getByLabel("Replacement effective date", { exact: true }).fill("2026-12-01");
    }
    await preview.getByRole("button", { name: "Accept mortgage evidence", exact: true }).click();
    await expect(preview).toBeHidden();
  }
  for (const label of ["Original", "Replacement", "Successor"]) await importEvidence(label, 0);
  await importEvidence("Replacement", 1, "replace", "Original");
  await loans.selectLoan("Original");
  await expect(loans.loan("Original").getByRole("region", { name: "Retired mortgage periods" }))
    .toContainText("2026-12");
  await importEvidence("Replacement", 2, "same");
  await loans.selectLoan("Original");
  await expect(loans.loan("Original").getByRole("region", { name: "Retired mortgage periods" }))
    .toContainText("2026-12");
  await window.reload();
  await appShell.openWorkspace("Loans");
  await loans.selectLoan("Original");
  await expect(loans.loan("Original").getByRole("region", { name: "Retired mortgage periods" }))
    .toContainText("2026-12");

  await loans.selectLoan("Replacement");
  await loans.loan("Replacement").getByRole("button", { name: "Review mortgage evidence undo" }).click();
  await loans.loan("Replacement").getByRole("button", { name: "Confirm mortgage evidence undo" }).click();
  await expect(loans.loan("Replacement")).toContainText("The previous mortgage evidence version is active again.");
  await importEvidence("Successor", 1, "replace", "Replacement");
  await loans.selectLoan("Replacement");
  const replacement = loans.loan("Replacement");
  await replacement.getByRole("button", { name: "Review mortgage evidence undo" }).click();
  const review = replacement.getByRole("region", { name: "Mortgage evidence undo review" });
  await expect(review).toContainText("Successor");
  await expect(review).toContainText(/review and undo its replacement evidence first/i);
  await expect(review).toContainText(/bank repayment plans are not included in the household forecast/i);
  await expect(review.getByRole("button", { name: "Confirm mortgage evidence undo" })).toBeDisabled();
  await window.setViewportSize({ width: 390, height: 844 });
  expect(await window.evaluate(() => document.documentElement.scrollWidth <= globalThis.innerWidth)).toBe(true);
  await window.setViewportSize({ width: 1280, height: 800 });
  await review.getByRole("button", { name: "Cancel undo review" }).click();
  await loans.selectLoan("Successor");
  await loans.loan("Successor").getByRole("button", { name: "Review mortgage evidence undo" }).click();
  await loans.loan("Successor").getByRole("button", { name: "Confirm mortgage evidence undo" }).click();
  await loans.selectLoan("Replacement");
  await replacement.getByRole("button", { name: "Review mortgage evidence undo" }).click();
  await expect(replacement.getByRole("button", { name: "Confirm mortgage evidence undo" })).toBeEnabled();
  await replacement.getByRole("button", { name: "Confirm mortgage evidence undo" }).click();
  await loans.selectLoan("Original");
  await expect(loans.loan("Original").getByRole("region", { name: "Retired mortgage periods" })).toHaveCount(0);
  await appShell.openWorkspace("Review");
  if (!(await forecast.projectedDescription.isVisible())) {
    await window.getByText("Plan ahead", { exact: true }).click();
  }
  await expect(forecast.projectedDescription).toBeVisible();
  await expect.poll(() => forecast.section.getByRole("listitem").allTextContents()).toEqual(forecastBefore);
});

test("loan records have a navigable heading hierarchy", async ({ appShell, window }) => {
  await appShell.openWorkspace("Loans");
  const loans = new LoanRegistryPage(window);
  await loans.addLoan({
    label: "Heading mortgage", principal: "100000", annualInterestRate: "5",
    termYears: "25", paymentAmount: "1100", paymentFrequency: "monthly", currencyCode: "NOK",
  });
  await expect(window.getByRole("heading", { name: "Loan records", level: 3 })).toBeVisible();
  await expect(loans.loan("Heading mortgage").getByRole("heading", {
    name: "Heading mortgage", level: 4, exact: true,
  })).toBeVisible();
});

test("a manual correction survives bank evidence and can be explicitly kept", async ({
  appShell, electronApp, window,
}) => {
  await appShell.openWorkspace("Loans");
  const loans = new LoanRegistryPage(window);
  await loans.addLoan({
    label: "Conflicting mortgage", principal: "105000", annualInterestRate: "5",
    termYears: "25", paymentAmount: "1100", paymentFrequency: "monthly", currencyCode: "NOK",
  });
  const fixtures = join(process.cwd(), "tests", "fixtures", "synthetic");
  await electronApp.evaluate((_, selectedPaths: readonly string[]) => {
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify(selectedPaths);
  }, [join(fixtures, "rogaland-2026-11-mortgage-details-dated.html")]);
  const loan = loans.loan("Conflicting mortgage");
  await loan.getByRole("button", { name: "Import mortgage evidence", exact: true }).click();
  await loan.getByRole("button", { name: "Choose mortgage HTML files", exact: true }).click();
  const preview = loan.getByRole("region", { name: "Mortgage evidence preview for Conflicting mortgage" });
  await preview.getByRole("button", { name: "Confirm attachment to Conflicting mortgage" }).click();
  await preview.getByLabel("I reviewed the source differences. Saved loan terms and actual balances remain unchanged.").check();
  await preview.getByRole("button", { name: "Accept mortgage evidence", exact: true }).click();
  const terms = loan.getByRole("region", { name: "Manual mortgage terms" });
  await expect(terms).toContainText(/105\s?000,00/);
  await expect(terms).toContainText(/Bank evidence version 1: NOK 100\s?000,00/);
  await terms.getByRole("button", { name: "Keep manual original principal" }).click();
  await expect(terms.getByRole("status")).toContainText("saved");
  await expect(terms.getByRole("button", { name: "Edit original principal" })).toBeFocused();
  await terms.getByText("Manual correction history").click();
  await expect(terms).toContainText("kept manual value from bank evidence version 1");
  await terms.getByRole("button", { name: "Edit original principal" }).click();
  await terms.getByLabel("Original principal").fill("107000");
  await terms.getByRole("button", { name: "Save original principal" }).click();
  await expect(terms.getByRole("button", { name: "Use bank original principal" })).toBeVisible();
  await terms.getByRole("button", { name: "Use bank original principal" }).click();
  await expect(terms).toContainText(/100\s?000,00/);
  await terms.getByRole("button", { name: "Edit original principal" }).click();
  await terms.getByLabel("Original principal").fill("107000");
  await terms.getByRole("button", { name: "Save original principal" }).click();
  await loan.getByRole("button", { name: "Review mortgage evidence undo" }).click();
  await loan.getByRole("button", { name: "Confirm mortgage evidence undo" }).click();
  await expect(terms).toContainText(/107\s?000,00/);
  await expect(terms).not.toContainText("Bank evidence version 1:");
  await appShell.openWorkspace("Properties");
  await appShell.openWorkspace("Loans");
  await expect(loans.loan("Conflicting mortgage").getByRole("region", { name: "Manual mortgage terms" }))
    .toContainText(/107\s?000,00/);
});

test("an unsupported saved page explains recovery without changing active evidence", async ({
  appShell, databasePath, electronApp, window,
}) => {
  await appShell.openWorkspace("Loans");
  const loans = new LoanRegistryPage(window);
  await loans.addLoan({
    label: "Missing schedule mortgage", principal: "100000", annualInterestRate: "5",
    termYears: "25", paymentAmount: "1100", paymentFrequency: "monthly", currencyCode: "NOK",
  });
  const fixtures = join(process.cwd(), "tests", "fixtures", "synthetic");
  const missingSchedule = join(dirname(databasePath), "missing-schedule.html");
  writeFileSync(missingSchedule, `<!doctype html><html><head><title>Nedbetalingsplan</title></head>
    <body><h1>Nedbetalingsplan</h1><p>Velg en periode for å vise nedbetalingsplanen.</p>
    <div id="schedule"></div><script>window.syntheticBankScriptExecuted = true;</script></body></html>`);
  const selectFiles = async (paths: readonly string[]) => electronApp.evaluate((_, selectedPaths) => {
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify(selectedPaths);
  }, paths);
  await selectFiles([
    join(fixtures, "rogaland-2026-11-mortgage-details-dated.html"),
    join(fixtures, "rogaland-2026-11-mortgage-schedule.html"),
  ]);
  const loan = loans.loan("Missing schedule mortgage");
  await loan.getByRole("button", { name: "Import mortgage evidence", exact: true }).click();
  const choose = loan.getByRole("button", { name: "Choose mortgage HTML files", exact: true });
  const preview = loan.getByRole("region", {
    name: "Mortgage evidence preview for Missing schedule mortgage", exact: true,
  });
  await choose.click();
  await preview.getByRole("button", {
    name: "Confirm attachment to Missing schedule mortgage", exact: true,
  }).click();
  await preview.getByRole("button", { name: "Accept mortgage evidence", exact: true }).click();
  await expect(preview).toBeHidden();

  await selectFiles([missingSchedule]);
  await choose.click();
  await expect(preview).toContainText("load or expand the details in your bank session");
  await expect(preview).toContainText("save the page again");
  await expect(preview).toContainText("format may not be supported");
  await expect(preview).not.toContainText("This evidence will be saved separately");
  await expect(preview).not.toContainText("complete the evidence continuity decision");
  await expect(preview.getByRole("group", {
    name: "How does this bank plan relate to this loan?",
  })).toHaveCount(0);
  await expect(preview.getByRole("button", { name: "Accept mortgage evidence", exact: true })).toBeDisabled();
  await preview.getByRole("button", { name: "Cancel import", exact: true }).click();
  await loan.getByText("Imported mortgage evidence", { exact: true }).click();
  await expect(loan.getByRole("listitem").filter({ hasText: /^Version 1/ }))
    .toContainText("Currently selected evidence");
  expect(await window.evaluate(() => "syntheticBankScriptExecuted" in globalThis)).toBe(false);
});

test("loan closure retires later bank periods and a correction restores their validity", async ({
  appShell,
  electronApp,
  window,
}) => {
  await window.setViewportSize({ width: 390, height: 844 });
  await appShell.openWorkspace("Loans");
  const loans = new LoanRegistryPage(window);
  await loans.addLoan({
    label: "Closure mortgage", principal: "100000", annualInterestRate: "5",
    termYears: "25", paymentAmount: "1100", paymentFrequency: "monthly", currencyCode: "NOK",
  });
  const fixtures = join(process.cwd(), "tests", "fixtures", "synthetic");
  await electronApp.evaluate((_, selectedPaths: readonly string[]) => {
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify(selectedPaths);
  }, [
    join(fixtures, "rogaland-2026-11-mortgage-details-dated.html"),
    join(fixtures, "rogaland-2026-11-mortgage-schedule.html"),
  ]);
  const loan = loans.loan("Closure mortgage");
  await loan.getByRole("button", { name: "Import mortgage evidence", exact: true }).click();
  await window.getByRole("region", {
    name: "Mortgage evidence import for Closure mortgage", exact: true,
  }).getByRole("button", { name: "Choose mortgage HTML files", exact: true }).click();
  const preview = window.getByRole("region", {
    name: "Mortgage evidence preview for Closure mortgage", exact: true,
  });
  await preview.getByRole("button", {
    name: "Confirm attachment to Closure mortgage", exact: true,
  }).click();
  await preview.getByRole("button", { name: "Accept mortgage evidence", exact: true }).click();
  await expect(preview).toBeHidden();

  const changes = loan.getByRole("region", {
    name: "Real-world loan changes for Closure mortgage", exact: true,
  });
  await changes.getByRole("button", { name: "Record real-world loan change", exact: true }).click();
  const form = changes.getByRole("form", { name: "Add real-world loan change", exact: true });
  await form.getByLabel("Effective date", { exact: true }).fill("2026-11-15");
  await form.getByLabel("Change type", { exact: true }).selectOption("early-payoff");
  await form.getByRole("button", { name: "Save loan change", exact: true }).click();
  const review = loan.getByRole("region", { name: "Mortgage periods needing reconciliation", exact: true });
  const retired = loan.getByRole("region", { name: "Retired mortgage periods", exact: true });
  await expect(review).toContainText("2026-11");
  await expect(review.getByRole("button", { name: /Confirm reviewed period/ })).toHaveCount(0);
  await expect(retired).toContainText("2026-12");
  await expect(retired).toContainText("not active obligations");

  await window.reload();
  await appShell.openWorkspace("Loans");
  await loans.selectLoan("Closure mortgage");
  const reloaded = loans.loan("Closure mortgage");
  await expect(reloaded.getByRole("region", { name: "Retired mortgage periods" })).toContainText("2026-12");
  const reloadedChanges = reloaded.getByRole("region", {
    name: "Real-world loan changes for Closure mortgage", exact: true,
  });
  await reloadedChanges.getByRole("button", {
    name: "Correct early payoff effective 2026-11-15", exact: true,
  }).click();
  const correction = reloadedChanges.getByRole("form", {
    name: "Correct real-world loan change", exact: true,
  });
  await correction.getByLabel("Correction action", { exact: true }).selectOption("void");
  await correction.getByRole("button", { name: "Append correction", exact: true }).click();
  await expect(reloaded.getByRole("region", { name: "Retired mortgage periods" })).toHaveCount(0);
  await expect(reloaded.getByRole("region", { name: "Mortgage periods needing reconciliation" })).toHaveCount(0);
  await expect(reloadedChanges).toContainText("Early payoff effective 2026-11-15");
  await expect(reloadedChanges)
    .toContainText("Early payoff effective 2026-11-15; amount unknown");
});

test("mapped refresh compares changed periods and requires an explicit continuity decision", async ({
  appShell,
  databasePath,
  electronApp,
  window,
}) => {
  await window.setViewportSize({ width: 1280, height: 800 });
  await window.clock.install({ time: new Date("2026-11-21T12:00:00.000Z") });
  await appShell.openWorkspace("Loans");
  const loans = new LoanRegistryPage(window);
  await loans.addLoan({
    label: "Refresh mortgage",
    principal: "100000",
    annualInterestRate: "5",
    termYears: "25",
    paymentAmount: "1100",
    paymentFrequency: "monthly",
    currencyCode: "NOK",
  });

  const fixtures = join(process.cwd(), "tests", "fixtures", "synthetic");
  const detailsPath = join(fixtures, "rogaland-2026-11-mortgage-details-dated.html");
  const schedulePath = join(fixtures, "rogaland-2026-11-mortgage-schedule.html");
  const baselineDetailsPath = join(dirname(databasePath), "baseline-mortgage-details.html");
  const changedDetailsPath = join(dirname(databasePath), "changed-mortgage-details.html");
  const details = readFileSync(detailsPath, "utf8").replace(
    "<dt>Restgjeld</dt>",
    "<dt>Effektiv rente</dt><dd>5,25 %</dd><dt>Restgjeld</dt>"
  );
  writeFileSync(baselineDetailsPath, details, "utf8");
  writeFileSync(changedDetailsPath, details.replace("5,25 %", "5,45 %")
    .replace("15.12.2050", "15.12.2051"), "utf8");
  const changedSchedulePath = join(dirname(databasePath), "changed-mortgage-schedule.html");
  const changedSchedule = readFileSync(schedulePath, "utf8")
    .replace("<th>Termin</th>", "<th>Payment month</th>")
    .replace("<th>Avdrag</th>", "<th>Principal component</th>")
    .replace("<th>Renter</th>", "<th>Interest charge</th>")
    .replace("<th>Gebyr</th>", "<th>Service charge</th>")
    .replace("<th>Terminbeløp</th>", "<th>Total due</th>")
    .replace("<th>Restgjeld</th>", "<th>Remaining amount</th>")
    .replace("1 000,00</td><td>89,00", "900,00</td><td>89,00")
    .replace("1 099,00</td><td>98 000,00", "999,00</td><td>98 100,00");
  writeFileSync(changedSchedulePath, changedSchedule, "utf8");

  const setMortgageFiles = async (paths: readonly string[]) => electronApp.evaluate(
    (_, selectedPaths: readonly string[]) => {
      process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
      process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify(selectedPaths);
    },
    paths
  );
  const importMortgageFiles = async () => {
    const loan = loans.loan("Refresh mortgage");
    const importButton = loan.getByRole("button", {
      name: "Import mortgage evidence",
      exact: true,
    });
    if (await importButton.isVisible()) await importButton.click();
    const panel = window.getByRole("region", {
      name: "Mortgage evidence import for Refresh mortgage",
      exact: true,
    });
    await panel.getByRole("button", {
      name: "Choose mortgage HTML files",
      exact: true,
    }).click();
    return window.getByRole("region", {
      name: "Mortgage evidence preview for Refresh mortgage",
      exact: true,
    });
  };

  await setMortgageFiles([baselineDetailsPath, schedulePath]);
  const baselinePreview = await importMortgageFiles();
  await baselinePreview.getByRole("button", {
    name: "Confirm attachment to Refresh mortgage",
    exact: true,
  }).click();
  await baselinePreview.getByRole("button", {
    name: "Accept mortgage evidence",
    exact: true,
  }).click();
  await expect(baselinePreview).toBeHidden();

  await setMortgageFiles([changedDetailsPath, changedSchedulePath]);
  const refreshPreview = await importMortgageFiles();
  const mapping = refreshPreview.getByRole("region", {
    name: "Mortgage schedule layout mapping",
    exact: true,
  });
  await expect(mapping).toBeVisible();
  await mapping.getByLabel("Layout name (required)", { exact: true }).fill("Synthetic mapped refresh");
  await mapping.getByLabel("Period column", { exact: true }).selectOption({ label: "Payment month" });
  await mapping.getByLabel("Principal column", { exact: true })
    .selectOption({ label: "Principal component" });
  await mapping.getByLabel("Interest column", { exact: true })
    .selectOption({ label: "Interest charge" });
  await mapping.getByText("Add an optional fee column", { exact: true }).click();
  await mapping.getByLabel("Fee column (optional)", { exact: true })
    .selectOption({ label: "Service charge" });
  await mapping.getByLabel("Payment column", { exact: true }).selectOption({ label: "Total due" });
  await mapping.getByLabel("Closing balance column", { exact: true })
    .selectOption({ label: "Remaining amount" });
  await mapping.getByRole("button", { name: "Preview mapped schedule", exact: true }).click();
  await expect(mapping).toHaveCount(0);
  const reviewSummary = refreshPreview.getByRole("region", {
    name: "Mortgage evidence review summary",
    exact: true,
  });
  await expect(reviewSummary).toContainText("1 schedule period changed");
  await expect(reviewSummary).toContainText("1 unchanged period");
  await expect(reviewSummary).toContainText("actual balances remain unchanged");
  await expect(reviewSummary).toContainText(
    "The household forecast does not include bank repayment plans, so it may not show these payments."
  );
  await expect(reviewSummary).toContainText(
    "Next: say whether this is an updated plan for the same loan or a new plan."
  );
  const comparison = refreshPreview.getByRole("region", {
    name: "Mortgage refresh comparison",
    exact: true,
  });
  const sourceDetails = refreshPreview.getByLabel("Source details and checks", { exact: true });
  await expect(sourceDetails).toHaveAttribute("open");
  await expect(sourceDetails.getByText("Schedule consistency: valid.")).toBeVisible();
  const changeComparisonLink = reviewSummary.getByRole("link", {
    name: "See what changed",
    exact: true,
  });
  await expect(changeComparisonLink).toBeVisible();
  await changeComparisonLink.click();
  await expect(comparison).toBeInViewport();
  await expect(refreshPreview.getByRole("radio", {
    name: "This updates the existing plan for this loan",
    exact: true,
  })).toBeVisible();
  const visibleChanges = comparison.getByRole("region", { name: "Key changes" });
  await expect(visibleChanges).toBeVisible();
  await expect(visibleChanges).toContainText("Effective annual rate: 5.25% → 5.45%");
  await expect(visibleChanges).toContainText(/Payment: NOK\s*1\s*099,00 → NOK\s*999,00/);
  await expect(comparison).toContainText("2026-11");
  await expect(comparison).toContainText("Changed");
  const changedPeriods = comparison.locator("details")
    .filter({ hasText: "View changed schedule periods" });
  await expect(changedPeriods).not.toHaveAttribute("open");
  await changedPeriods.locator("summary").click();
  await expect(comparison.getByRole("row", { name: /2026-12 Changed/ }))
    .toContainText(/Principal: NOK\s*1\s*000,00 → NOK\s*900,00/);
  await expect(comparison.getByRole("row").nth(1)).toContainText("2026-12");
  const unchangedPeriod = comparison.getByRole("row", { name: /2026-11 Unchanged/ });
  await expect(unchangedPeriod).toBeHidden();
  await comparison.getByText("Show 1 unchanged period", { exact: true }).click();
  await expect(unchangedPeriod).toBeVisible();
  const changedLoanDetails = comparison.locator("details")
    .filter({ hasText: "View changed loan details" });
  await expect(changedLoanDetails).not.toHaveAttribute("open");
  await changedLoanDetails.locator("summary").click();
  await expect(comparison).toContainText("Effective annual rate: 5.25% → 5.45%");
  await expect(comparison).toContainText("Payoff date: 2050-12-15 → 2051-12-15");
  const acceptButton = refreshPreview.getByRole("button", {
    name: "Accept mortgage evidence",
    exact: true,
  });
  await expect(refreshPreview.getByRole("radio", { name: "Replacement loan", exact: true })).toBeDisabled();
  await expect(refreshPreview.getByText(
    "If this is a replacement or second mortgage, cancel this review, add the other loan, then reopen the import and choose these files again.",
    { exact: true }
  )).toBeVisible();
  await expect(refreshPreview.getByText(
    "An updated plan stays connected to the existing plan history. A new history starts a separate chain for this loan. Earlier evidence is kept in either case.",
    { exact: true }
  )).toBeVisible();
  await expect(acceptButton).toBeDisabled();
  await refreshPreview.getByRole("radio", {
    name: "This updates the existing plan for this loan",
    exact: true,
  }).check();
  await expect(acceptButton).toBeEnabled();
  await acceptButton.click();
  await expect(refreshPreview).toBeHidden();
  const history = loans.loan("Refresh mortgage");
  await history.getByText("Imported mortgage evidence", { exact: true }).click();
  await expect(history.getByRole("listitem").filter({ hasText: /^Version 1/ })).toBeVisible();
  await expect(history.getByRole("listitem").filter({ hasText: /^Version 2/ })).toBeVisible();
  await expect(history.getByRole("listitem").filter({ hasText: /^Version 2/ })).toContainText("Currently selected evidence");
  await expect(history).toContainText("Evidence version 2 saved.");
  await setMortgageFiles([changedDetailsPath, changedSchedulePath]);
  const replayPreview = await importMortgageFiles();
  await expect(replayPreview.getByRole("region", {
    name: "Mortgage schedule layout mapping",
    exact: true,
  })).toHaveCount(0);
  await replayPreview.getByRole("radio", {
    name: "This updates the existing plan for this loan",
    exact: true,
  }).check();
  await replayPreview.getByRole("button", { name: "Accept mortgage evidence", exact: true }).click();
  await expect(replayPreview).toBeHidden();
  const importPanel = history.getByRole("region", {
    name: "Mortgage evidence import for Refresh mortgage",
    exact: true,
  });
  await expect(importPanel).toContainText("Evidence was already accepted. No new version was created.");
  await expect(history.getByRole("listitem").filter({ hasText: /^Version 2/ }))
    .toContainText("Currently selected evidence");
  await expect(history.getByRole("listitem").filter({ hasText: /^Version 3/ })).toHaveCount(0);
  await history.getByRole("button", { name: "Review mortgage evidence undo", exact: true }).click();
  await history.getByRole("button", { name: "Confirm mortgage evidence undo", exact: true }).click();
  await expect(history).toContainText("The previous mortgage evidence version is active again.");
  await expect(history).not.toContainText("Evidence version 2 saved.");
  await window.reload();
  await appShell.openWorkspace("Loans");
  await loans.selectLoan("Refresh mortgage");
  await history.getByText("Imported mortgage evidence", { exact: true }).click();
  await expect(history.getByRole("listitem").filter({ hasText: /^Version 1/ })).toContainText("Currently selected evidence");
  await expect(history.getByRole("listitem").filter({ hasText: /^Version 2/ })).not.toContainText("Currently selected evidence");
});

test("rolling schedule coverage is not presented as changed payments", async ({
  appShell,
  databasePath,
  electronApp,
  window,
}) => {
  await window.setViewportSize({ width: 390, height: 844 });
  await window.clock.install({ time: new Date("2026-12-21T12:00:00.000Z") });
  await appShell.openWorkspace("Loans");
  const loans = new LoanRegistryPage(window);
  await loans.addLoan({
    label: "Rolling mortgage",
    principal: "100000",
    annualInterestRate: "5",
    termYears: "25",
    paymentAmount: "1100",
    paymentFrequency: "monthly",
    currencyCode: "NOK",
  });
  const fixtures = join(process.cwd(), "tests", "fixtures", "synthetic");
  const details = join(fixtures, "rogaland-2026-11-mortgage-details-dated.html");
  const schedule = join(fixtures, "rogaland-2026-11-mortgage-schedule.html");
  const newerDetails = join(dirname(databasePath), "rolling-details.html");
  const newerSchedule = join(dirname(databasePath), "rolling-schedule.html");
  writeFileSync(newerDetails, readFileSync(details, "utf8").replace("21.11.2026", "21.12.2026"));
  writeFileSync(newerSchedule, `<h1>Nedbetalingsplan</h1>
    <dl><dt>Inngående saldo</dt><dd>99 000,00</dd>
    <dt>Lånenummer</dt><dd>loan-123</dd><dt>Lånevaluta</dt><dd>NOK</dd></dl>
    <table><tr><th>Termin</th><th>Avdrag</th><th>Renter</th><th>Gebyr</th>
    <th>Terminbeløp</th><th>Restgjeld</th></tr>
    <tr><td>Desember 2026</td><td>1 000,00</td><td>89,00</td><td>10,00</td>
    <td>1 099,00</td><td>98 000,00</td></tr>
    <tr><td>Januar 2027</td><td>1 000,00</td><td>88,00</td><td>10,00</td>
    <td>1 098,00</td><td>97 000,00</td></tr></table>`);
  const setFiles = async (paths: readonly string[]) => electronApp.evaluate((_, selectedPaths) => {
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify(selectedPaths);
  }, paths);
  const loan = loans.loan("Rolling mortgage");
  await setFiles([details, schedule]);
  await loan.getByRole("button", { name: "Import mortgage evidence", exact: true }).click();
  const panel = window.getByRole("region", {
    name: "Mortgage evidence import for Rolling mortgage", exact: true,
  });
  const preview = window.getByRole("region", {
    name: "Mortgage evidence preview for Rolling mortgage", exact: true,
  });
  await panel.getByRole("button", { name: "Choose mortgage HTML files", exact: true }).click();
  await preview.getByRole("button", { name: "Confirm attachment to Rolling mortgage", exact: true }).click();
  await preview.getByRole("button", { name: "Accept mortgage evidence", exact: true }).click();
  await expect(preview).toBeHidden();

  await setFiles([newerDetails, newerSchedule]);
  await panel.getByRole("button", { name: "Choose mortgage HTML files", exact: true }).click();
  const summary = preview.getByRole("region", { name: "Mortgage evidence review summary", exact: true });
  await expect(summary).not.toContainText(/schedule periods? changed/);
  await expect(summary).toContainText("1 unchanged period");
  await expect(summary).toContainText("1 added future period");
  await expect(summary).toContainText("1 expired past period");
  const comparison = preview.getByRole("region", { name: "Mortgage refresh comparison", exact: true });
  await comparison.locator("details").filter({ hasText: "View changed schedule periods" })
    .locator("summary").click();
  await expect(comparison.getByRole("row", { name: /2027-01 Added future coverage/ })).toBeVisible();
  const periods = comparison.getByRole("region", { name: "Mortgage refresh periods", exact: true });
  await expect(periods).toContainText("The new schedule extends beyond the previous evidence.");
  await expect(periods.getByRole("columnheader", { name: "Period", exact: true })).toHaveCount(1);
  await expect(periods.getByRole("columnheader", { name: "Details", exact: true })).toHaveCount(1);
  await expect.poll(() => periods.evaluate((element) =>
    element.scrollWidth - element.clientWidth
  )).toBeLessThanOrEqual(1);
  const expiredRow = comparison.getByRole("row", { name: /2026-11 Expired past window/, includeHidden: true });
  await expect(expiredRow).toBeHidden();
  await comparison.getByText("Show 1 expired past period", { exact: true }).click();
  await expect(expiredRow).toBeVisible();
});

test("annual refresh shows unknown coverage instead of a monetary change", async ({
  appShell,
  databasePath,
  electronApp,
  window,
}) => {
  await appShell.openWorkspace("Loans");
  const loans = new LoanRegistryPage(window);
  await loans.addLoan({
    label: "Annual coverage mortgage",
    principal: "100000",
    annualInterestRate: "5",
    termYears: "25",
    paymentAmount: "1100",
    paymentFrequency: "monthly",
    currencyCode: "NOK",
  });
  const details = join(process.cwd(), "tests", "fixtures", "synthetic",
    "rogaland-2026-11-mortgage-details-dated.html");
  const schedule = (principal: string, interest: string, fee: string, payment: string, balance: string) => `
    <h1>Nedbetalingsplan</h1>
    <dl><dt>Inngående saldo</dt><dd>100 000,00</dd>
    <dt>Lånenummer</dt><dd>loan-123</dd><dt>Lånevaluta</dt><dd>NOK</dd></dl>
    <table><tr><th>Termin</th><th>Avdrag</th><th>Renter</th><th>Gebyr</th>
    <th>Terminbeløp</th><th>Restgjeld</th></tr>
    <tr><td>2026</td><td>${principal}</td><td>${interest}</td><td>${fee}</td>
    <td>${payment}</td><td>${balance}</td></tr></table>`;
  const baseline = join(dirname(databasePath), "annual-baseline.html");
  const updated = join(dirname(databasePath), "annual-updated.html");
  writeFileSync(baseline, schedule("1 000,00", "90,00", "10,00", "1 100,00", "99 000,00"));
  writeFileSync(updated, schedule("2 000,00", "179,00", "20,00", "2 199,00", "98 000,00"));
  const selectFiles = async (path: string) => electronApp.evaluate((_, selectedPaths: string[]) => {
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify(selectedPaths);
  }, [details, path]);
  const loan = loans.loan("Annual coverage mortgage");
  await loan.getByRole("button", { name: "Import mortgage evidence", exact: true }).click();
  const importPanel = loan.getByRole("region", {
    name: "Mortgage evidence import for Annual coverage mortgage",
    exact: true,
  });
  const preview = window.getByRole("region", {
    name: "Mortgage evidence preview for Annual coverage mortgage",
    exact: true,
  });
  await selectFiles(baseline);
  await importPanel.getByRole("button", { name: "Choose mortgage HTML files", exact: true }).click();
  await preview.getByRole("button", {
    name: "Confirm attachment to Annual coverage mortgage",
    exact: true,
  }).click();
  await preview.getByRole("button", { name: "Accept mortgage evidence", exact: true }).click();
  await expect(preview).toBeHidden();

  await selectFiles(updated);
  await importPanel.getByRole("button", { name: "Choose mortgage HTML files", exact: true }).click();
  const comparison = preview.getByRole("region", { name: "Mortgage refresh comparison", exact: true });
  await expect(comparison).toContainText("Annual coverage unknown");
  await expect(comparison).toContainText("annual amounts cannot be compared");
  await expect(comparison.getByRole("row", { name: /2026 Changed/ })).toHaveCount(0);
  await expect(preview.getByRole("radio", { name: "This updates the existing plan for this loan", exact: true })).toBeDisabled();
  await preview.getByRole("radio", { name: "Start a new plan history for this loan", exact: true }).check();
  await preview.getByRole("button", { name: "Accept mortgage evidence", exact: true }).click();
  await expect(preview).toBeHidden();
});

test("a source-only loan change survives reload and exports with its evidence", async ({
  appShell,
  databasePath,
  electronApp,
  window,
}) => {
  await appShell.openWorkspace("Loans");
  const loans = new LoanRegistryPage(window);
  const fixtures = join(process.cwd(), "tests", "fixtures", "synthetic");
  await electronApp.evaluate((_, selectedPaths: readonly string[]) => {
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify(selectedPaths);
  }, [
    join(fixtures, "rogaland-2026-11-mortgage-details-dated.html"),
    join(fixtures, "rogaland-2026-11-mortgage-schedule.html"),
  ]);
  await window.getByRole("button", { name: "Import loan from file", exact: true }).click();
  const importPanel = window.getByRole("region", {
    name: "Import loan from file",
    exact: true,
  });
  await importPanel.getByRole("button", { name: "Choose mortgage HTML files", exact: true }).click();
  await importPanel.getByLabel("Loan label", { exact: true }).fill("Source-only mortgage");
  await importPanel.getByLabel("Currency code", { exact: true }).fill("NOK");
  await importPanel.getByRole("button", { name: "Review imported loan", exact: true }).click();
  const preview = window.getByRole("region", {
    name: "Mortgage evidence preview for Source-only mortgage",
    exact: true,
  });
  await preview.getByRole("button", {
    name: "Confirm files for Source-only mortgage",
    exact: true,
  }).click();
  await preview.getByRole("button", { name: "Import loan", exact: true }).click();
  const changes = loans.loan("Source-only mortgage").getByRole("region", {
    name: "Real-world loan changes for Source-only mortgage",
    exact: true,
  });
  await changes.getByRole("button", { name: "Record real-world loan change", exact: true }).click();
  const form = changes.getByRole("form", { name: "Add real-world loan change", exact: true });
  await form.getByLabel("Effective date", { exact: true }).fill("2026-12-01");
  await form.getByLabel("Nominal annual rate (%)", { exact: true }).fill("5.25");
  await expect(form).toContainText(
    "Enter the nominal rate from your loan terms. The effective rate is recorded separately."
  );
  await form.getByRole("button", { name: "Save loan change", exact: true }).click();
  await expect(changes).toContainText("Rate change 5.25% effective 2026-12-01");
  await window.reload();
  await appShell.openWorkspace("Loans");
  await expect(changes).toContainText("Rate change 5.25% effective 2026-12-01");
  await loans.addLoan({
    label: "Related mortgage",
    principal: "100000",
    annualInterestRate: "5",
    termYears: "25",
    paymentAmount: "1100",
    paymentFrequency: "monthly",
    currencyCode: "NOK",
  });
  const relatedLoan = loans.loan("Related mortgage");
  await relatedLoan.getByRole("button", { name: "Import mortgage evidence", exact: true }).click();
  await relatedLoan.getByRole("region", {
    name: "Mortgage evidence import for Related mortgage",
    exact: true,
  }).getByRole("button", { name: "Choose mortgage HTML files", exact: true }).click();
  const relatedPreview = window.getByRole("region", {
    name: "Mortgage evidence preview for Related mortgage",
    exact: true,
  });
  await relatedPreview.getByRole("button", {
    name: "Confirm attachment to Related mortgage",
    exact: true,
  }).click();
  await relatedPreview.getByRole("radio", { name: "Additional borrowing" }).check();
  await relatedPreview.getByLabel("Related existing loan").selectOption({ label: "Source-only mortgage" });
  await relatedPreview.getByRole("button", { name: "Accept mortgage evidence", exact: true }).click();
  await expect(relatedPreview).toBeHidden();
  const relatedChanges = relatedLoan.getByRole("region", {
    name: "Real-world loan changes for Related mortgage",
    exact: true,
  });
  await relatedChanges.getByRole("button", { name: "Record real-world loan change", exact: true }).click();
  const relatedForm = relatedChanges.getByRole("form", { name: "Add real-world loan change", exact: true });
  await relatedForm.getByLabel("Effective date", { exact: true }).fill("2026-12-01");
  await relatedForm.getByLabel("Change type", { exact: true }).selectOption("refinancing");
  await relatedForm.getByLabel("Replacement loan (optional)").selectOption({ label: "Source-only mortgage" });
  await relatedForm.getByRole("button", { name: "Save loan change", exact: true }).click();
  await expect(relatedChanges).toContainText("Refinancing effective 2026-12-01");
  await loans.selectLoan("Source-only mortgage");
  await expect(changes).toContainText("Rate change 5.25% effective 2026-12-01");
  await expect(loans.loan("Source-only mortgage"))
    .toContainText("No actual balance or complete loan terms are recorded.");
  await loans.selectLoan("Related mortgage");
  await expect(relatedChanges).toContainText("Refinancing effective 2026-12-01");
  await appShell.openWorkspace("Data safety");
  const exportSection = window.getByRole("region", { name: "Loan and mortgage history export" });
  const outputPath = join(dirname(databasePath), "loan-history.json");
  await exportSection.getByLabel("Destination path", { exact: true }).fill(outputPath);
  await exportSection.getByRole("button", { name: "Export loan history JSON", exact: true }).click();
  await expect(exportSection.getByRole("status")).toContainText("Loan history exported");
  const exported: unknown = JSON.parse(readFileSync(outputPath, "utf8"));
  expect(exported).toMatchObject({
    sourceOnlyLoanRecords: [{ label: "Source-only mortgage" }],
    loanChangeEvents: expect.arrayContaining([expect.objectContaining({
      change: { kind: "rate-change", annualInterestRateBasisPoints: 525 },
    })]),
    mortgageEvidenceVersions: expect.arrayContaining([expect.objectContaining({ documents: expect.arrayContaining([
      expect.objectContaining({ role: "details", parsedDocument: expect.any(Object) }),
    ]) })]),
  });
  expect(exported).not.toHaveProperty("transactions");
  writeFileSync(outputPath, "synthetic existing file", "utf8");
  await exportSection.getByRole("button", { name: "Export loan history JSON", exact: true }).click();
  await expect(exportSection.getByRole("group", { name: "Replace existing file" })).toBeVisible();
  expect(readFileSync(outputPath, "utf8")).toBe("synthetic existing file");
  await exportSection.getByRole("button", { name: "Cancel replacement", exact: true }).click();
  expect(readFileSync(outputPath, "utf8")).toBe("synthetic existing file");
  await exportSection.getByRole("button", { name: "Export loan history JSON", exact: true }).click();
  await exportSection.getByRole("button", { name: "Replace existing file", exact: true }).click();
  await expect(exportSection.getByRole("status")).toContainText("Loan history exported");
  expect(JSON.parse(readFileSync(outputPath, "utf8"))).toMatchObject({ format: "budget-loan-history" });

  await exportSection.getByLabel("Destination path", { exact: true }).fill(databasePath);
  await exportSection.getByRole("button", { name: "Export loan history JSON", exact: true }).click();
  await expect(exportSection.getByRole("alert")).toContainText("active database");
  await appShell.openWorkspace("Loans");
  await loans.selectLoan("Source-only mortgage");
  await expect(changes).toContainText("Rate change 5.25% effective 2026-12-01");
});

test("refresh blocks a different loan part without allowing a same-loan decision", async ({
  appShell,
  databasePath,
  electronApp,
  window,
}) => {
  await window.setViewportSize({ width: 390, height: 844 });
  await appShell.openWorkspace("Loans");
  const loans = new LoanRegistryPage(window);
  await loans.addLoan({
    label: "Split mortgage",
    principal: "100000",
    annualInterestRate: "5",
    termYears: "25",
    paymentAmount: "1100",
    paymentFrequency: "monthly",
    currencyCode: "NOK",
  });
  const fixtures = join(process.cwd(), "tests", "fixtures", "synthetic");
  const directory = dirname(databasePath);
  const withPart = (source: string, part: string) =>
    source.replace(
      /(<dt>Lånenummer<\/dt><dd>loan-123<\/dd>)/,
      `$1<dt>Lånedel</dt><dd>${part}</dd>`
    );
  const detailsPartA = join(directory, "split-mortgage-details-a.html");
  const schedulePartA = join(directory, "split-mortgage-schedule-a.html");
  const detailsPartB = join(directory, "split-mortgage-details-b.html");
  const schedulePartB = join(directory, "split-mortgage-schedule-b.html");
  const details = readFileSync(
    join(fixtures, "rogaland-2026-11-mortgage-details-dated.html"),
    "utf8"
  );
  const schedule = readFileSync(
    join(fixtures, "rogaland-2026-11-mortgage-schedule.html"),
    "utf8"
  );
  writeFileSync(detailsPartA, withPart(details, "part-a"), "utf8");
  writeFileSync(schedulePartA, withPart(schedule, "part-a"), "utf8");
  writeFileSync(detailsPartB, withPart(details, "part-b"), "utf8");
  writeFileSync(schedulePartB, withPart(schedule, "part-b"), "utf8");

  const selectFiles = async (paths: readonly string[]) => electronApp.evaluate(
    (_, selectedPaths: readonly string[]) => {
      process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
      process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify(selectedPaths);
    },
    paths
  );
  const loan = loans.loan("Split mortgage");
  await loan.getByRole("button", { name: "Import mortgage evidence", exact: true }).click();
  const panel = loan.getByRole("region", {
    name: "Mortgage evidence import for Split mortgage",
    exact: true,
  });
  await selectFiles([detailsPartA, schedulePartA]);
  await panel.getByRole("button", {
    name: "Choose mortgage HTML files",
    exact: true,
  }).click();
  let preview = window.getByRole("region", {
    name: "Mortgage evidence preview for Split mortgage",
    exact: true,
  });
  await expect(preview.getByText("Loan part reference", { exact: true })).toHaveCount(2);
  const confirmAttachment = preview.getByRole("button", {
    name: "Confirm attachment to Split mortgage",
    exact: true,
  });
  await confirmAttachment.focus();
  await window.keyboard.press("Enter");
  await preview.getByRole("button", {
    name: "Accept mortgage evidence",
    exact: true,
  }).click();
  await expect(preview).toBeHidden();

  await selectFiles([detailsPartB, schedulePartB]);
  await panel.getByRole("button", {
    name: "Choose mortgage HTML files",
    exact: true,
  }).click();
  preview = window.getByRole("region", {
    name: "Mortgage evidence preview for Split mortgage",
    exact: true,
  });
  await expect(preview).toContainText(
    "The document identity or currency conflicts with the selected loan."
  );
  await expect(preview.getByLabel("Source details and checks", { exact: true }))
    .toHaveAttribute("open");
  await expect(preview.getByRole("radio", {
    name: "This updates the existing plan for this loan",
    exact: true,
  })).toBeDisabled();
  await expect(preview.getByRole("radio", {
    name: "Start a new plan history for this loan",
    exact: true,
  })).toBeDisabled();
  await expect(preview).not.toContainText("Comparable overlap is unavailable. Start a new plan history instead");
  await expect(preview).not.toContainText("No comparable schedule periods");
  await expect(preview).toContainText("Comparison is unavailable until the source conflict is resolved.");
  await expect(preview).toContainText("Choose files for the selected loan");
  await expect(preview.getByRole("button", {
    name: "Accept mortgage evidence",
    exact: true,
  })).toBeDisabled();
  const chooseDifferentFiles = preview.getByRole("region", {
    name: "Mortgage evidence review summary",
    exact: true,
  }).getByRole("button", {
    name: "Cancel review and return to file selection",
    exact: true,
  });
  await expect(chooseDifferentFiles).toBeVisible();
  await chooseDifferentFiles.click();
  await expect(preview).toBeHidden();
  await expect(panel.getByRole("button", {
    name: "Choose mortgage HTML files",
    exact: true,
  })).toBeVisible();
});

test("currency conflict does not claim matching loan identifiers conflict", async ({
  appShell,
  databasePath,
  electronApp,
  window,
}) => {
  await appShell.openWorkspace("Loans");
  const loans = new LoanRegistryPage(window);
  await loans.addLoan({
    label: "Currency conflict mortgage",
    principal: "100000",
    annualInterestRate: "5",
    termYears: "25",
    paymentAmount: "1100",
    paymentFrequency: "monthly",
    currencyCode: "NOK",
  });
  const fixtures = join(process.cwd(), "tests", "fixtures", "synthetic");
  const files = [
    "rogaland-2026-11-mortgage-details-dated.html",
    "rogaland-2026-11-mortgage-schedule.html",
  ].map((name) => {
    const path = join(dirname(databasePath), `euro-${name}`);
    writeFileSync(path, readFileSync(join(fixtures, name), "utf8").replace("<dd>NOK</dd>", "<dd>EUR</dd>"));
    return path;
  });
  await electronApp.evaluate((_, selectedPaths: readonly string[]) => {
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify(selectedPaths);
  }, files);
  const loan = loans.loan("Currency conflict mortgage");
  await loan.getByRole("button", { name: "Import mortgage evidence", exact: true }).click();
  await loan.getByRole("region", {
    name: "Mortgage evidence import for Currency conflict mortgage",
  }).getByRole("button", { name: "Choose mortgage HTML files", exact: true }).click();
  const preview = loan.getByRole("region", {
    name: "Mortgage evidence preview for Currency conflict mortgage",
  });
  await expect(preview).toContainText("identity or currency conflicts");
  await expect(preview).not.toContainText("identifiers conflict");
  await expect(preview.getByRole("button", { name: "Accept mortgage evidence", exact: true })).toBeDisabled();
});

test("accepting evidence for another loan keeps the first loan's evidence active", async ({
  appShell,
  electronApp,
  window,
}) => {
  await appShell.openWorkspace("Loans");
  const loans = new LoanRegistryPage(window);
  const fixtures = join(process.cwd(), "tests", "fixtures", "synthetic");
  await electronApp.evaluate((_, selectedPaths: readonly string[]) => {
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify(selectedPaths);
  }, [
    join(fixtures, "rogaland-2026-11-mortgage-details-dated.html"),
    join(fixtures, "rogaland-2026-11-mortgage-schedule.html"),
  ]);
  for (const label of ["First mortgage", "Second mortgage"]) {
    await loans.addLoan({
      label,
      principal: "100000",
      annualInterestRate: "5",
      termYears: "25",
      paymentAmount: "1100",
      paymentFrequency: "monthly",
      currencyCode: "NOK",
    });
    const loan = loans.loan(label);
    await loan.getByRole("button", { name: "Import mortgage evidence", exact: true }).click();
    const panel = loan.getByRole("region", {
      name: `Mortgage evidence import for ${label}`,
      exact: true,
    });
    await panel.getByRole("button", { name: "Choose mortgage HTML files", exact: true }).click();
    const preview = window.getByRole("region", {
      name: `Mortgage evidence preview for ${label}`,
      exact: true,
    });
    await preview.getByRole("button", {
      name: `Confirm attachment to ${label}`,
      exact: true,
    }).click();
    if (label === "Second mortgage") {
      await expect(preview.getByRole("button", {
        name: "Accept mortgage evidence",
        exact: true,
      })).toBeDisabled();
      await preview.getByRole("radio", { name: "Additional borrowing" }).check();
      await preview.getByLabel("Related existing loan").selectOption({ label: "First mortgage" });
    }
    await preview.getByRole("button", { name: "Accept mortgage evidence", exact: true }).click();
    await expect(preview).toBeHidden();
  }
  await loans.selectLoan("First mortgage");
  await expect(loans.loan("First mortgage").getByRole("button", {
    name: "Review mortgage evidence undo",
    exact: true,
  })).toBeVisible();
});

test("older evidence remains separate from the active dated plan after restart and replay", async ({
  appShell,
  databasePath,
  electronApp,
  window,
}) => {
  await appShell.openWorkspace("Loans");
  const loans = new LoanRegistryPage(window);
  await loans.addLoan({
    label: "Dated mortgage",
    principal: "100000",
    annualInterestRate: "5",
    termYears: "25",
    paymentAmount: "1100",
    paymentFrequency: "monthly",
    currencyCode: "NOK",
  });
  const fixture = join(process.cwd(), "tests", "fixtures", "synthetic",
    "rogaland-2026-11-mortgage-details-dated.html");
  const newer = join(dirname(databasePath), "newer-mortgage-details.html");
  writeFileSync(newer, readFileSync(fixture, "utf8").replace("21.11.2026", "23.11.2026"), "utf8");
  const loan = loans.loan("Dated mortgage");
  await loan.getByRole("button", { name: "Import mortgage evidence", exact: true }).click();
  const panel = loan.getByRole("region", {
    name: "Mortgage evidence import for Dated mortgage",
    exact: true,
  });
  for (const [index, path] of [newer, fixture, fixture].entries()) {
    await electronApp.evaluate((_, selectedPath: string) => {
      process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
      process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify([selectedPath]);
    }, path);
    await panel.getByRole("button", { name: "Choose mortgage HTML files", exact: true }).click();
    const preview = window.getByRole("region", {
      name: "Mortgage evidence preview for Dated mortgage",
      exact: true,
    });
    if (index === 0) {
      await preview.getByRole("button", {
        name: "Confirm attachment to Dated mortgage",
        exact: true,
      }).click();
    } else {
      await expect(preview.getByRole("radio", {
        name: "This updates the existing plan for this loan",
        exact: true,
      })).toBeDisabled();
      await preview.getByRole("radio", {
        name: "Start a new plan history for this loan",
        exact: true,
      }).check();
      await expect(preview).toContainText(
        "This evidence will be saved separately; the newer dated evidence will remain active."
      );
    }
    await preview.getByRole("button", { name: "Accept mortgage evidence", exact: true }).click();
    await expect(preview).toBeHidden();
    if (index === 1) {
      await expect(panel).toContainText(
        "Evidence version 2 saved separately. The newer dated evidence remains active."
      );
    }
  }
  await expect(panel).toContainText("Evidence was already accepted. No new version was created.");
  const evidence = loan.getByRole("region", { name: "Mortgage evidence for Dated mortgage" });
  await evidence.getByRole("button", { name: "Review mortgage evidence undo", exact: true }).click();
  await expect(evidence.getByRole("region", { name: "Mortgage evidence undo review" }))
    .toContainText("Evidence version 1 will no longer be selected.");

  const beforeRestart = await window.evaluate(() => (
    globalThis as typeof globalThis & { budgetApi: BudgetApi }
  ).budgetApi.mortgageImport.listEvidenceSummaries());
  expect(beforeRestart.map(({ versionNumber, isActive }) => ({ versionNumber, isActive })))
    .toEqual(expect.arrayContaining([
      { versionNumber: 1, isActive: true },
      { versionNumber: 2, isActive: false },
    ]));
  expect(beforeRestart).toHaveLength(2);
  expect(beforeRestart).toEqual(expect.arrayContaining([
    expect.objectContaining({ versionNumber: 1, documentRoles: ["details"], scheduleValidationStatus: null }),
    expect.objectContaining({ versionNumber: 2, documentRoles: ["details"], scheduleValidationStatus: null }),
  ]));
  await electronApp.close();
  const restartedApp = await electron.launch({
    args: [
      "--lang=en-GB",
      `--user-data-dir=${join(dirname(databasePath), "electron-profile")}`,
      join(process.cwd(), "out", "main", "index.js"),
    ],
    env: { ...process.env, BUDGET_DB_PATH: databasePath, BUDGET_TEST_LEDGER_SEED: "empty", NODE_ENV: "test" },
  });
  try {
    const restartedWindow = await restartedApp.firstWindow();
    await restartedWindow.waitForLoadState("domcontentloaded");
    const restartedShell = new AppShellPage(restartedWindow);
    await restartedShell.openWorkspace("Loans");
    const restartedLoans = new LoanRegistryPage(restartedWindow);
    await restartedLoans.selectLoan("Dated mortgage");
    const restartedLoan = restartedLoans.loan("Dated mortgage");
    await restartedApp.evaluate((_, selectedPath: string) => {
      process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
      process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify([selectedPath]);
    }, fixture);
    await restartedLoan.getByRole("button", { name: "Import mortgage evidence", exact: true }).click();
    const restartedPanel = restartedLoan.getByRole("region", {
      name: "Mortgage evidence import for Dated mortgage",
      exact: true,
    });
    await restartedPanel.getByRole("button", { name: "Choose mortgage HTML files", exact: true }).click();
    const restartedPreview = restartedLoan.getByRole("region", {
      name: "Mortgage evidence preview for Dated mortgage",
      exact: true,
    });
    await restartedPreview.getByRole("radio", { name: "Start a new plan history for this loan", exact: true }).check();
    await restartedPreview.getByRole("button", { name: "Accept mortgage evidence", exact: true }).click();
    await expect(restartedPreview).toBeHidden();
    await expect(restartedPanel).toContainText("Evidence was already accepted. No new version was created.");
    const afterReplay = await restartedWindow.evaluate(() => (
      globalThis as typeof globalThis & { budgetApi: BudgetApi }
    ).budgetApi.mortgageImport.listEvidenceSummaries());
    expect(afterReplay).toEqual(beforeRestart);
  } finally {
    await restartedApp.close();
  }
});

test("contradictory paired source dates cannot replace accepted evidence", async ({
  appShell,
  databasePath,
  electronApp,
  window,
}) => {
  await window.setViewportSize({ width: 390, height: 844 });
  await appShell.openWorkspace("Loans");
  const loans = new LoanRegistryPage(window);
  await loans.addLoan({
    label: "Source date conflict mortgage",
    principal: "100000",
    annualInterestRate: "5",
    termYears: "25",
    paymentAmount: "1100",
    paymentFrequency: "monthly",
    currencyCode: "NOK",
  });
  const fixtures = join(process.cwd(), "tests", "fixtures", "synthetic");
  const detailsPath = join(
    fixtures,
    "rogaland-2026-11-mortgage-details-dated.html"
  );
  const schedulePath = join(fixtures, "rogaland-2026-11-mortgage-schedule.html");
  const conflictingSchedulePath = join(
    dirname(databasePath),
    "source-date-conflict-schedule.html"
  );
  writeFileSync(
    conflictingSchedulePath,
    readFileSync(schedulePath, "utf8").replace(
      "<dt>Inngående saldo</dt><dd>100 000,00</dd>",
      "<dt>Utskriftsdato</dt><dd>22.11.2026</dd>" +
        "<dt>Inngående saldo</dt><dd>100 000,00</dd>"
    ),
    "utf8"
  );
  const setFiles = async (paths: readonly string[]) => electronApp.evaluate(
    (_, selectedPaths: readonly string[]) => {
      process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
      process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify(selectedPaths);
    },
    paths
  );
  const loan = loans.loan("Source date conflict mortgage");
  await loan.getByRole("button", {
    name: "Import mortgage evidence",
    exact: true,
  }).click();
  const importPanel = window.getByRole("region", {
    name: "Mortgage evidence import for Source date conflict mortgage",
    exact: true,
  });
  await setFiles([detailsPath, schedulePath]);
  await importPanel.getByRole("button", {
    name: "Choose mortgage HTML files",
    exact: true,
  }).click();
  let preview = window.getByRole("region", {
    name: "Mortgage evidence preview for Source date conflict mortgage",
    exact: true,
  });
  await preview.getByRole("button", {
    name: "Confirm attachment to Source date conflict mortgage",
    exact: true,
  }).click();
  await preview.getByRole("button", {
    name: "Accept mortgage evidence",
    exact: true,
  }).click();
  await expect(preview).toBeHidden();

  await setFiles([detailsPath, conflictingSchedulePath]);
  await importPanel.getByRole("button", {
    name: "Choose mortgage HTML files",
    exact: true,
  }).click();
  preview = window.getByRole("region", {
    name: "Mortgage evidence preview for Source date conflict mortgage",
    exact: true,
  });
  await expect(preview).toContainText(
    "Source dates conflict. Review the conflicting dates before accepting evidence."
  );
  await expect(preview).not.toContainText("No comparable schedule periods");
  await expect(preview).not.toContainText("a source date is missing");
  await expect(preview).toContainText("Comparison is unavailable until the source conflict is resolved.");
  await expect(preview.getByRole("radio", {
    name: "Start a new plan history for this loan",
    exact: true,
  })).toBeDisabled();
  await expect(preview).not.toContainText("This evidence will be saved separately");
  await expect(preview.getByRole("button", {
    name: "Accept mortgage evidence",
    exact: true,
  })).toBeDisabled();
  await preview.getByRole("button", { name: "Cancel import", exact: true }).click();
  const evidenceAfterConflict = await window.evaluate(() => (
    globalThis as typeof globalThis & { budgetApi: BudgetApi }
  ).budgetApi.mortgageImport.listEvidenceSummaries());
  expect(evidenceAfterConflict).toMatchObject([
    { versionNumber: 1, isActive: true },
  ]);
});

test("confirming the last affected period leaves the result visible", async ({
  appShell, electronApp, window,
}) => {
  await appShell.openWorkspace("Loans");
  const loans = new LoanRegistryPage(window);
  const label = "Last reviewed period mortgage";
  await loans.addLoan({
    label, principal: "100000", annualInterestRate: "5", termYears: "25",
    paymentAmount: "1100", paymentFrequency: "monthly", currencyCode: "NOK",
  });
  const fixtures = join(process.cwd(), "tests", "fixtures", "synthetic");
  await electronApp.evaluate((_, selectedPaths: readonly string[]) => {
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify(selectedPaths);
  }, [
    join(fixtures, "rogaland-2026-11-mortgage-details-dated.html"),
    join(fixtures, "rogaland-2026-11-mortgage-schedule.html"),
  ]);
  const loan = loans.loan(label);
  const changes = loan.getByRole("region", { name: `Real-world loan changes for ${label}`, exact: true });
  await changes.getByRole("button", { name: "Record real-world loan change", exact: true }).click();
  const change = changes.getByRole("form", { name: "Add real-world loan change", exact: true });
  await change.getByLabel("Effective date", { exact: true }).fill("2026-11-15");
  await change.getByLabel("Change type", { exact: true }).selectOption("rate-change");
  await change.getByLabel("Nominal annual rate (%)", { exact: true }).fill("5.25");
  await change.getByRole("button", { name: "Save loan change", exact: true }).click();

  await loan.getByRole("button", { name: "Import mortgage evidence", exact: true }).click();
  await loan.getByRole("button", { name: "Choose mortgage HTML files", exact: true }).click();
  const preview = loan.getByRole("region", { name: `Mortgage evidence preview for ${label}`, exact: true });
  await preview.getByRole("button", { name: `Confirm attachment to ${label}`, exact: true }).click();
  await preview.getByRole("button", { name: "Accept mortgage evidence", exact: true }).click();
  await expect(preview).toBeHidden();

  const evidence = loan.getByRole("region", { name: `Mortgage evidence for ${label}`, exact: true });
  const review = evidence.getByRole("region", { name: "Mortgage periods needing reconciliation", exact: true });
  await review.getByRole("button", { name: "Confirm reviewed period 2026-11", exact: true }).click();
  await expect(review).toContainText("Bank period 2026-12 needs review");
  const confirmLast = review.getByRole("button", { name: "Confirm reviewed period 2026-12", exact: true });
  await confirmLast.focus();
  await window.keyboard.press("Enter");
  await expect(review).toHaveCount(0);
  const status = evidence.getByRole("status");
  await expect(status).toContainText(
    "Bank period 2026-12 is available for payment review. No payment was confirmed."
  );
  await expect(status).toBeFocused();
  await window.keyboard.press("Tab");
  await expect(evidence.getByRole("button", { name: "Review mortgage evidence undo", exact: true })).toBeFocused();
  await changes.getByRole("button", { name: "Record real-world loan change", exact: true }).click();
  await change.getByLabel("Effective date", { exact: true }).fill("2026-12-10");
  await change.getByLabel("Change type", { exact: true }).selectOption("rate-change");
  await change.getByLabel("Nominal annual rate (%)", { exact: true }).fill("5.5");
  await change.getByRole("button", { name: "Save loan change", exact: true }).click();
  await expect(review).toContainText("Bank period 2026-12 needs review");
  await expect(evidence.getByRole("status")).toHaveCount(0);
});

test("a stale period confirmation keeps keyboard focus on the error", async ({
  appShell, electronApp, window,
}) => {
  await appShell.openWorkspace("Loans");
  const loans = new LoanRegistryPage(window);
  const label = "Stale period mortgage";
  await loans.addLoan({
    label, principal: "100000", annualInterestRate: "5", termYears: "25",
    paymentAmount: "1100", paymentFrequency: "monthly", currencyCode: "NOK",
  });
  const fixtures = join(process.cwd(), "tests", "fixtures", "synthetic");
  await electronApp.evaluate((_, selectedPaths: readonly string[]) => {
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify(selectedPaths);
  }, [
    join(fixtures, "rogaland-2026-11-mortgage-details-dated.html"),
    join(fixtures, "rogaland-2026-11-mortgage-schedule.html"),
  ]);
  const loan = loans.loan(label);
  const changes = loan.getByRole("region", { name: `Real-world loan changes for ${label}`, exact: true });
  await changes.getByRole("button", { name: "Record real-world loan change", exact: true }).click();
  const change = changes.getByRole("form", { name: "Add real-world loan change", exact: true });
  await change.getByLabel("Effective date", { exact: true }).fill("2026-11-15");
  await change.getByLabel("Change type", { exact: true }).selectOption("rate-change");
  await change.getByLabel("Nominal annual rate (%)", { exact: true }).fill("5.25");
  await change.getByRole("button", { name: "Save loan change", exact: true }).click();
  await loan.getByRole("button", { name: "Import mortgage evidence", exact: true }).click();
  await loan.getByRole("button", { name: "Choose mortgage HTML files", exact: true }).click();
  const preview = loan.getByRole("region", { name: `Mortgage evidence preview for ${label}`, exact: true });
  await preview.getByRole("button", { name: `Confirm attachment to ${label}`, exact: true }).click();
  await preview.getByRole("button", { name: "Accept mortgage evidence", exact: true }).click();
  await expect(preview).toBeHidden();
  const evidence = loan.getByRole("region", { name: `Mortgage evidence for ${label}`, exact: true });
  const confirm = evidence.getByRole("button", { name: "Confirm reviewed period 2026-11", exact: true });
  await expect(confirm).toBeVisible();
  await window.evaluate(async () => {
    const api = (globalThis as typeof globalThis & { budgetApi: BudgetApi }).budgetApi;
    const summary = (await api.mortgageImport.listEvidenceSummaries()).find((item) => item.isActive);
    const candidate = summary?.reconciliationCandidates.find((item) => item.schedulePeriodKey === "2026-11");
    if (summary === undefined || candidate === undefined) throw new Error("Expected a reconcilable period.");
    await api.mortgageImport.reconcileInvalidatedPeriod({ loanId: summary.loanId, ...candidate });
  });
  await confirm.focus();
  await window.keyboard.press("Enter");
  const alert = evidence.getByRole("alert");
  await expect(alert).toContainText("Mortgage period changed or is not eligible");
  await expect(alert).toBeFocused();

  const next = evidence.getByRole("button", { name: "Confirm reviewed period 2026-12", exact: true });
  const undo = evidence.getByRole("button", { name: "Review mortgage evidence undo", exact: true });
  await next.focus();
  await next.evaluate((button) => {
    if (!(button instanceof HTMLButtonElement)) throw new Error("Expected a period confirmation button.");
    const region = button.closest('section[aria-label^="Mortgage evidence for"]');
    const undoButton = Array.from(region?.querySelectorAll("button") ?? [])
      .find((item) => item.textContent?.trim() === "Review mortgage evidence undo");
    if (undoButton === undefined) throw new Error("Expected the undo review button.");
    button.click();
    undoButton.focus();
  });
  await expect(evidence.getByRole("status")).toContainText("Bank period 2026-12 is available");
  await expect(undo).toBeFocused();
});

test("loan change corrections stay visible and invalidate only affected evidence periods after reload", async ({
  appShell,
  databasePath,
  electronApp,
  window,
}) => {
  await window.setViewportSize({ width: 390, height: 844 });
  await appShell.openWorkspace("Loans");
  const loans = new LoanRegistryPage(window);
  await loans.addLoan({
    label: "Change history mortgage",
    principal: "100000",
    annualInterestRate: "5",
    termYears: "25",
    paymentAmount: "1100",
    paymentFrequency: "monthly",
    currencyCode: "NOK",
  });

  const fixtures = join(process.cwd(), "tests", "fixtures", "synthetic");
  const files = [
    join(fixtures, "rogaland-2026-11-mortgage-details-dated.html"),
    join(fixtures, "rogaland-2026-11-mortgage-schedule.html"),
  ];
  await electronApp.evaluate((_, selectedPaths: readonly string[]) => {
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify(selectedPaths);
  }, files);
  const loan = loans.loan("Change history mortgage");
  await loan.getByRole("button", {
    name: "Import mortgage evidence",
    exact: true,
  }).click();
  const importPanel = window.getByRole("region", {
    name: "Mortgage evidence import for Change history mortgage",
    exact: true,
  });
  await importPanel.getByRole("button", {
    name: "Choose mortgage HTML files",
    exact: true,
  }).click();
  const preview = window.getByRole("region", {
    name: "Mortgage evidence preview for Change history mortgage",
    exact: true,
  });
  await preview.getByRole("button", {
    name: "Confirm attachment to Change history mortgage",
    exact: true,
  }).click();
  await preview.getByRole("button", {
    name: "Accept mortgage evidence",
    exact: true,
  }).click();
  await expect(preview).toBeHidden();

  const protectedTransactionId = await window.evaluate(async () => {
    const api = (globalThis as typeof globalThis & { budgetApi: BudgetApi }).budgetApi;
    const context = await api.accounts.getCurrent();
    const account = context?.accounts[0];
    if (context === null || account === undefined) throw new Error("Expected a local account.");
    const result = await api.import.addManualTransaction({
      householdId: context.householdId,
      accountId: account.id,
      bookedAtIso: "2026-11-20",
      amountMinor: -110_000,
      merchantRaw: "Synthetic protected mortgage payment",
    });
    if (!result.ok) throw new Error(`Manual transaction was not added: ${result.reason}`);
    return result.transaction.id;
  });
  const readProtectedTransaction = () => window.evaluate(async (transactionId) => {
    const api = (globalThis as typeof globalThis & { budgetApi: BudgetApi }).budgetApi;
    return (await api.review.list()).find((entry) => entry.id === transactionId);
  }, protectedTransactionId);
  const protectedTransaction = await readProtectedTransaction();
  expect(protectedTransaction).toMatchObject({
    id: protectedTransactionId,
    amountMinor: -110_000,
    merchantRaw: "Synthetic protected mortgage payment",
  });
  const readOriginalSchedule = () => {
    const database = createLocalLedgerDatabase({ dbPath: databasePath });
    try {
      return database.loadLedgerSnapshotData().mortgageEvidenceVersions
        ?.find((version) => version.versionNumber === 1)?.documents
        .find((document) => document.role === "schedule")?.parsedDocument.scheduleRows;
    } finally {
      database.close();
    }
  };
  const originalSchedule = readOriginalSchedule();
  expect(originalSchedule).toMatchObject([
    {
      period: { granularity: "monthly", year: 2026, month: 11 },
      principalMinor: 100_000, interestMinor: 9_000, feeMinor: 1_000,
      paymentMinor: 110_000, projectedClosingBalanceMinor: 9_900_000,
    },
    {
      period: { granularity: "monthly", year: 2026, month: 12 },
      principalMinor: 100_000, interestMinor: 8_900, feeMinor: 1_000,
      paymentMinor: 109_900, projectedClosingBalanceMinor: 9_800_000,
    },
  ]);

  const changePanel = loan.getByRole("region", {
    name: "Real-world loan changes for Change history mortgage",
    exact: true,
  });
  await changePanel.getByRole("button", {
    name: "Record real-world loan change",
    exact: true,
  }).click();
  const changeForm = changePanel.getByRole("form", {
    name: "Add real-world loan change",
    exact: true,
  });
  await changeForm.getByLabel("Effective date", { exact: true }).fill("2026-12-01");
  await changeForm.getByLabel("Change type", { exact: true }).selectOption("rate-change");
  await changeForm.getByLabel("Nominal annual rate (%)", { exact: true }).fill("5.25");
  await changeForm.getByRole("button", { name: "Save loan change", exact: true }).click();

  await expect(changePanel).toContainText("Rate change 5.25% effective 2026-12-01");
  await expect(loan).toContainText("Review needed for periods: 2026-12");
  expect(await readProtectedTransaction()).toEqual(protectedTransaction);
  const recordedTime = changePanel.locator("time").filter({ hasText: /\d/ });
  await expect(recordedTime).toHaveCount(2);
  await expect(recordedTime.nth(1)).toHaveText(/\d{2}\.\d{2}\.\d{4}.*\d{2}:\d{2}/);
  for (const time of await recordedTime.all()) {
    expect(await time.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return range.getClientRects().length;
    })).toBe(1);
  }
  await changePanel.getByRole("button", {
    name: "Correct rate change effective 2026-12-01",
    exact: true,
  }).click();
  const correctionForm = changePanel.getByRole("form", {
    name: "Correct real-world loan change",
    exact: true,
  });
  await correctionForm.getByLabel("Correction action", { exact: true })
    .selectOption("supersede");
  await correctionForm.getByLabel("Effective date", { exact: true }).fill("2026-11-15");
  await correctionForm.getByLabel("Nominal annual rate (%)", { exact: true }).fill("5");
  await correctionForm.getByRole("button", {
    name: "Append correction",
    exact: true,
  }).click();

  await expect(changePanel).toContainText("Rate change 5.25% effective 2026-12-01");
  await expect(changePanel).toContainText("Rate change 5% effective 2026-11-15");
  await expect(loan).toContainText("Review needed for periods: 2026-11, 2026-12");
  expect(await readProtectedTransaction()).toEqual(protectedTransaction);
  expect(readOriginalSchedule()).toEqual(originalSchedule);
  await expect(loan).toContainText(
    "A newer download alone does not verify a recorded loan change."
  );
  await importPanel.getByRole("button", {
    name: "Choose mortgage HTML files",
    exact: true,
  }).click();
  const repeatPreview = window.getByRole("region", {
    name: "Mortgage evidence preview for Change history mortgage",
    exact: true,
  });
  await repeatPreview.getByRole("radio", { name: "This updates the existing plan for this loan", exact: true }).check();
  await repeatPreview.getByRole("button", {
    name: "Accept mortgage evidence",
    exact: true,
  }).click();
  await expect(repeatPreview).toBeHidden();
  await expect(loan).toContainText("Review needed for periods: 2026-11, 2026-12");
  const evidencePanel = loan.getByRole("region", {
    name: "Mortgage evidence for Change history mortgage",
    exact: true,
  });
  const periodReview = evidencePanel.getByRole("region", {
    name: "Mortgage periods needing reconciliation",
    exact: true,
  });
  await expect(periodReview).toContainText("Review refreshed bank evidence for each affected period");
  await expect(periodReview.getByRole("button", {
    name: "Confirm reviewed period 2026-11",
    exact: true,
  })).toBeVisible();
  await expect(periodReview.getByRole("button", {
    name: "Confirm reviewed period 2026-12",
    exact: true,
  })).toBeVisible();
  await periodReview.getByRole("button", {
    name: "Confirm reviewed period 2026-11",
    exact: true,
  }).click();
  await expect(evidencePanel.getByRole("status"))
    .toContainText("Bank period 2026-11 is available for payment review. No payment was confirmed.");
  await expect(loan).toContainText("Review needed for periods: 2026-12");
  await expect(periodReview.getByRole("button", {
    name: "Confirm reviewed period 2026-11",
    exact: true,
  })).toHaveCount(0);

  await window.reload();
  await appShell.openWorkspace("Loans");
  await loans.selectLoan("Change history mortgage");
  const periodReloadedLoan = loans.loan("Change history mortgage");
  await expect(periodReloadedLoan).toContainText("Review needed for periods: 2026-12");
  await expect(periodReloadedLoan).toContainText("Rate change 5.25% effective 2026-12-01");
  await expect(periodReloadedLoan).toContainText("Rate change 5% effective 2026-11-15");
  expect(await readProtectedTransaction()).toEqual(protectedTransaction);
  expect(readOriginalSchedule()).toEqual(originalSchedule);
  const reloadedPeriodReview = periodReloadedLoan.getByRole("region", {
    name: "Mortgage periods needing reconciliation",
    exact: true,
  });
  await expect(reloadedPeriodReview).toContainText("Bank period 2026-12 needs review");
  await expect(reloadedPeriodReview.getByRole("button", {
    name: "Confirm reviewed period 2026-11",
    exact: true,
  })).toHaveCount(0);

  await appShell.openWorkspace("Data safety");
  const recovery = new RecoveryPage(window);
  const snapshotPath = join(dirname(databasePath), "mortgage-changes-backup.json");
  await recovery.backupPathInput.fill(snapshotPath);
  await recovery.backupCreateButton.click();
  await expect(recovery.backupSuccess).toContainText(snapshotPath);
  await appShell.openWorkspace("Loans");
  await loans.selectLoan("Change history mortgage");

  await loans.addBalance("Change history mortgage", {
    effectiveDate: "2026-11-21",
    amount: "99000",
  });
  await window.reload();
  await appShell.openWorkspace("Loans");
  await loans.selectLoan("Change history mortgage");
  const reloadedLoan = loans.loan("Change history mortgage");
  await expect(reloadedLoan.getByRole("region", {
    name: "Real-world loan changes for Change history mortgage",
    exact: true,
  })).toContainText("Rate change 5.25% effective 2026-12-01");
  await expect(reloadedLoan).toContainText("Review needed for periods: 2026-12");
  await reloadedLoan.getByRole("button", {
    name: "Review mortgage evidence undo",
    exact: true,
  }).click();
  const undoReview = reloadedLoan.getByRole("region", { name: "Mortgage evidence undo review" });
  await expect(undoReview).toContainText("Later loan change effective 2026-11-15");
  await expect(undoReview).toContainText("1 actual balance entry will remain unchanged");
  await expect(undoReview.getByRole("button", {
    name: "Confirm mortgage evidence undo",
    exact: true,
  })).toBeDisabled();
  await undoReview.getByRole("button", {
    name: "Cancel undo review",
    exact: true,
  }).click();

  const reloadedChangePanel = reloadedLoan.getByRole("region", {
    name: "Real-world loan changes for Change history mortgage",
    exact: true,
  });
  for (const effectiveDate of ["2026-11-15", "2026-12-01"]) {
    await reloadedChangePanel.getByRole("button", {
      name: `Correct rate change effective ${effectiveDate}`,
      exact: true,
    }).click();
    const correction = reloadedChangePanel.getByRole("form", {
      name: "Correct real-world loan change",
      exact: true,
    });
    await correction.getByLabel("Correction action", { exact: true }).selectOption("void");
    await correction.getByRole("button", {
      name: "Append correction",
      exact: true,
    }).click();
  }
  await expect(reloadedLoan).not.toContainText("Review needed for periods:");
  await reloadedLoan.getByRole("button", {
    name: "Review mortgage evidence undo",
    exact: true,
  }).click();
  const refreshedUndo = reloadedLoan.getByRole("region", {
    name: "Mortgage evidence undo review",
    exact: true,
  });
  await expect(refreshedUndo.getByRole("button", {
    name: "Confirm mortgage evidence undo",
    exact: true,
  })).toBeEnabled();
  await refreshedUndo.getByRole("button", {
    name: "Confirm mortgage evidence undo",
    exact: true,
  }).focus();
  await window.keyboard.press("Enter");
  await expect(reloadedLoan).toContainText("No active bank plan is selected");
  await expect(reloadedChangePanel).toContainText("Rate change 5.25% effective 2026-12-01");
  await expect(reloadedChangePanel).toContainText("Rate change 5% effective 2026-11-15");
  await window.reload();
  await appShell.openWorkspace("Loans");
  await loans.selectLoan("Change history mortgage");
  const persisted = await window.evaluate(async (transactionId) => {
    const api = (globalThis as typeof globalThis & { budgetApi: BudgetApi }).budgetApi;
    return {
      loans: await api.loanRegistry.list(),
      transaction: (await api.review.list()).find((entry) => entry.id === transactionId),
    };
  }, protectedTransactionId);
  expect(persisted.loans.find((entry) => entry.label === "Change history mortgage")?.balances)
    .toMatchObject([{ effectiveDateIso: "2026-11-21", amountMinor: 9_900_000 }]);
  expect(persisted.transaction).toMatchObject({ id: protectedTransactionId, amountMinor: -110_000 });
  await expect(loans.loan("Change history mortgage")).toContainText("No active bank plan is selected");

  await appShell.openWorkspace("Data safety");
  await recovery.restorePathInput.fill(snapshotPath);
  await recovery.reviewSnapshotButton.click();
  await expect(recovery.snapshotReviewSuccess).toBeVisible();
  window.once("dialog", async (dialog) => await dialog.accept());
  await recovery.restoreButton.click();
  await expect(recovery.restoreSuccess).toContainText("Restore complete.");
  await window.reload();
  await appShell.openWorkspace("Loans");
  await loans.selectLoan("Change history mortgage");
  const restoredLoan = loans.loan("Change history mortgage");
  await expect(restoredLoan).toContainText("Rate change 5.25% effective 2026-12-01");
  await expect(restoredLoan).toContainText("Rate change 5% effective 2026-11-15");
  await expect(restoredLoan).toContainText("Review needed for periods: 2026-12");
  await expect(restoredLoan).not.toContainText("No active bank plan is selected");
  expect(await readProtectedTransaction()).toEqual(protectedTransaction);
  expect(readOriginalSchedule()).toEqual(originalSchedule);
});

test("hypothetical cashflow and linked property label changes leave mortgage evidence valid", async ({
  appShell,
  databasePath,
  electronApp,
  window,
}) => {
  const evaluatedAt = new Date();
  const evaluatedAtIso = evaluatedAt.toISOString();
  const evaluatedDateIso = evaluatedAtIso.slice(0, 10);
  const evaluatedYearMonth = evaluatedDateIso.slice(0, 7);
  await appShell.openPlanningTools();
  await expect(window.getByRole("region", {
    name: "Review workspace",
    exact: true,
  })).toHaveAttribute("aria-busy", "false");
  await expect(window.getByRole("region", {
    name: "Recurring commitments",
    exact: true,
    includeHidden: true,
  })).toHaveAttribute("aria-busy", "false");
  const ledger = createLocalLedgerDatabase({ dbPath: databasePath });
  try {
    const metadata = ledger.loadRuntimeMetadata();
    const account = metadata?.accounts[0];
    if (metadata === null || account === undefined) {
      throw new Error("Expected the synthetic household and account.");
    }
    ledger.saveAccountStatementCoveragePeriod({
      id: "mortgage-scenario-coverage",
      accountId: account.id,
      startDateIso: `${evaluatedYearMonth}-01`,
      endDateIso: evaluatedDateIso,
      currencyCode: "NOK",
      sourceName: "synthetic-mortgage-scenario.csv",
      sourceType: "manual",
      confirmed: true,
      confirmedAtIso: evaluatedAtIso,
    });
    ledger.appendAccountBalanceCheckpoint({
      id: "mortgage-scenario-opening",
      accountId: account.id,
      dateIso: `${evaluatedYearMonth}-01`,
      currencyCode: "NOK",
      balanceMinor: 160_000,
      source: "Synthetic mortgage scenario statement",
      recordedAtIso: evaluatedAtIso,
    });
    ledger.appendAccountBalanceCheckpoint({
      id: "mortgage-scenario-closing",
      accountId: account.id,
      dateIso: evaluatedDateIso,
      currencyCode: "NOK",
      balanceMinor: 190_000,
      source: "Synthetic mortgage scenario statement",
      recordedAtIso: evaluatedAtIso,
    });
    const snapshot = ledger.loadLedgerSnapshotData();
    ledger.replaceLedgerSnapshotData({
      ...snapshot,
      transactions: [
        ...snapshot.transactions,
        {
          id: "mortgage-scenario-current-actual",
          householdId: metadata.household.id,
          accountId: account.id,
          bookedAtIso: `${evaluatedDateIso}T12:00:00.000Z`,
          amountMinor: 30_000,
          merchantRaw: "Synthetic mortgage scenario balance movement",
          currencyCode: "NOK",
          sourceType: "manual",
        },
      ],
    });
  } finally {
    ledger.close();
  }
  await window.reload();

  const propertyLabel = "Mortgage home";
  const loanLabel = "Scenario mortgage";
  await appShell.openWorkspace("Properties");
  const properties = new PropertyRegistryPage(window);
  await properties.addProperty(propertyLabel);

  await appShell.openWorkspace("Loans");
  const loans = new LoanRegistryPage(window);
  await loans.addLoan({
    label: loanLabel,
    principal: "100000",
    annualInterestRate: "5",
    termYears: "25",
    paymentAmount: "1100",
    paymentFrequency: "monthly",
    currencyCode: "NOK",
    propertyLabel,
  });

  const fixtures = join(process.cwd(), "tests", "fixtures", "synthetic");
  const files = [
    join(fixtures, "rogaland-2026-11-mortgage-details-dated.html"),
    join(fixtures, "rogaland-2026-11-mortgage-schedule.html"),
  ];
  await electronApp.evaluate((_, selectedPaths: readonly string[]) => {
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify(selectedPaths);
  }, files);

  const loan = loans.loan(loanLabel);
  await loan.getByRole("button", {
    name: "Import mortgage evidence",
    exact: true,
  }).click();
  const importPanel = window.getByRole("region", {
    name: `Mortgage evidence import for ${loanLabel}`,
    exact: true,
  });
  await importPanel.getByRole("button", {
    name: "Choose mortgage HTML files",
    exact: true,
  }).click();
  const preview = window.getByRole("region", {
    name: `Mortgage evidence preview for ${loanLabel}`,
    exact: true,
  });
  await preview.getByRole("button", {
    name: `Confirm attachment to ${loanLabel}`,
    exact: true,
  }).click();
  await preview.getByRole("button", {
    name: "Accept mortgage evidence",
    exact: true,
  }).click();
  await expect(preview).toBeHidden();

  const evidence = loan.getByRole("region", {
    name: `Mortgage evidence for ${loanLabel}`,
    exact: true,
  });
  await expect(loan).not.toContainText("Review needed for periods:");
  const evidenceBeforeUnrelatedChanges = await evidence.innerText();

  await appShell.openPlanningTools();
  const scenario = window.getByRole("region", {
    name: "Cashflow scenarios",
    exact: true,
  });
  await scenario.getByLabel("Scenario adjustment type").selectOption("one-time-expense");
  await scenario.getByLabel("Scenario amount").fill("750");
  await scenario.getByLabel("Scenario currency").fill("NOK");
  const scenarioDate = new Date(Date.UTC(
    evaluatedAt.getUTCFullYear(),
    evaluatedAt.getUTCMonth() + 1,
    15
  )).toISOString().slice(0, 10);
  await scenario.getByLabel("Scenario expense date").fill(scenarioDate);
  await scenario.getByRole("button", { name: "Add adjustment", exact: true }).click();
  await scenario.getByRole("button", { name: "Compare scenario", exact: true }).click();
  const comparison = scenario.getByRole("status", {
    name: "Scenario comparison",
    exact: true,
  });
  await expect(comparison).toContainText("Scenario comparison complete");

  await appShell.openWorkspace("Properties");
  await properties.changePropertyLabel(propertyLabel, "Primary home");
  await expect(properties.property("Primary home")).toBeVisible();
  await appShell.openWorkspace("Loans");
  await loans.selectLoan(loanLabel);
  await loans.expandLoanDetails(loanLabel);

  const updatedLoan = loans.loan(loanLabel);
  await expect(updatedLoan).toContainText("Primary home");
  await expect(updatedLoan).not.toContainText("Review needed for periods:");
  await expect(updatedLoan.getByRole("region", {
    name: `Mortgage evidence for ${loanLabel}`,
    exact: true,
  })).toHaveText(evidenceBeforeUnrelatedChanges);

  await window.reload();
  await appShell.openWorkspace("Loans");
  await loans.selectLoan(loanLabel);
  await expect(loans.loan(loanLabel)).toContainText("Primary home");
  await expect(loans.loan(loanLabel)).not.toContainText("Review needed for periods:");
});

test("the loan workspace records every supported effective-dated change type and survives reload", async ({
  appShell,
  electronApp,
  window,
}) => {
  await window.setViewportSize({ width: 390, height: 844 });
  await appShell.openWorkspace("Loans");
  const loans = new LoanRegistryPage(window);
  await loans.addLoan({
    label: "All change types mortgage",
    principal: "100000",
    annualInterestRate: "5",
    termYears: "25",
    paymentAmount: "1100",
    paymentFrequency: "monthly",
    currencyCode: "NOK",
  });
  const fixtures = join(process.cwd(), "tests", "fixtures", "synthetic");
  await electronApp.evaluate((_, selectedPaths: readonly string[]) => {
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify(selectedPaths);
  }, [
    join(fixtures, "rogaland-2026-11-mortgage-details-dated.html"),
    join(fixtures, "rogaland-2026-11-mortgage-schedule.html"),
  ]);
  const loan = loans.loan("All change types mortgage");
  await loan.getByRole("button", {
    name: "Import mortgage evidence",
    exact: true,
  }).click();
  const importPanel = window.getByRole("region", {
    name: "Mortgage evidence import for All change types mortgage",
    exact: true,
  });
  await importPanel.getByRole("button", {
    name: "Choose mortgage HTML files",
    exact: true,
  }).click();
  const preview = window.getByRole("region", {
    name: "Mortgage evidence preview for All change types mortgage",
    exact: true,
  });
  await preview.getByRole("button", {
    name: "Confirm attachment to All change types mortgage",
    exact: true,
  }).click();
  await preview.getByRole("button", {
    name: "Accept mortgage evidence",
    exact: true,
  }).click();
  await expect(preview).toBeHidden();

  const changePanel = loan.getByRole("region", {
    name: "Real-world loan changes for All change types mortgage",
    exact: true,
  });
  const recordChange = async (
    kind: "rate-change" | "extra-repayment" | "refinancing" | "early-payoff",
    effectiveDate: string
  ) => {
    await changePanel.getByRole("button", {
      name: "Record real-world loan change",
      exact: true,
    }).click();
    const form = changePanel.getByRole("form", {
      name: "Add real-world loan change",
      exact: true,
    });
    await form.getByLabel("Effective date", { exact: true }).fill(effectiveDate);
    await form.getByLabel("Change type", { exact: true }).selectOption(kind);
    if (kind === "rate-change") {
      await form.getByLabel("Nominal annual rate (%)", { exact: true }).fill("5.25");
    } else if (kind === "extra-repayment") {
      await form.getByLabel("Extra repayment amount (NOK)", { exact: true }).fill("1000");
    } else if (kind === "refinancing") {
      await form.getByLabel("Settlement amount (NOK, optional)", { exact: true }).fill("75000");
    } else {
      await form.getByLabel("Payoff amount (NOK, optional)", { exact: true }).fill("0");
    }
    const saveChange = form.getByRole("button", {
      name: "Save loan change",
      exact: true,
    });
    await saveChange.focus();
    await window.keyboard.press("Enter");
  };

  await recordChange("rate-change", "2026-12-01");
  await recordChange("extra-repayment", "2026-11-15");
  await recordChange("refinancing", "2027-01-01");
  await recordChange("early-payoff", "2027-02-01");
  await expect(changePanel).toContainText(
    "Rate change 5.25% effective 2026-12-01"
  );
  await expect(changePanel).toContainText(
    "Extra repayment NOK 1 000,00 effective 2026-11-15"
  );
  await expect(changePanel).toContainText(
    "Refinancing effective 2027-01-01; settlement NOK 75 000,00"
  );
  await expect(changePanel).toContainText(
    "Early payoff effective 2027-02-01; amount NOK 0,00"
  );
  await expect(loan).toContainText("Review needed for periods: 2026-11, 2026-12");

  await window.reload();
  await appShell.openWorkspace("Loans");
  await loans.selectLoan("All change types mortgage");
  const reloadedPanel = loans.loan("All change types mortgage").getByRole("region", {
    name: "Real-world loan changes for All change types mortgage",
    exact: true,
  });
  await expect(reloadedPanel).toContainText("Rate change 5.25% effective 2026-12-01");
  await expect(reloadedPanel).toContainText(
    "Extra repayment NOK 1 000,00 effective 2026-11-15"
  );
  await expect(reloadedPanel).toContainText(
    "Refinancing effective 2027-01-01; settlement NOK 75 000,00"
  );
  await expect(reloadedPanel).toContainText(
    "Early payoff effective 2027-02-01; amount NOK 0,00"
  );
});

test("blocked mortgage evidence undo recovery explains safe cancellation and fresh correction review", async ({
  appShell, databasePath, electronApp, window,
}) => {
  await appShell.openWorkspace("Loans");
  const loans = new LoanRegistryPage(window);
  const label = "Undo conflict mortgage";
  await loans.addLoan({
    label, principal: "100000", annualInterestRate: "5", termYears: "25",
    paymentAmount: "1100", paymentFrequency: "monthly", currencyCode: "NOK",
  });
  const fixtures = join(process.cwd(), "tests", "fixtures", "synthetic");
  const details = join(fixtures, "rogaland-2026-11-mortgage-details-dated.html");
  const laterDetails = join(dirname(databasePath), "later-undo-details.html");
  writeFileSync(laterDetails, readFileSync(details, "utf8").replace("21.11.2026", "23.11.2026"));
  const schedule = join(fixtures, "rogaland-2026-11-mortgage-schedule.html");
  const loan = loans.loan(label);
  const changes = loan.getByRole("region", { name: `Real-world loan changes for ${label}`, exact: true });
  await loan.getByRole("button", { name: "Import mortgage evidence", exact: true }).click();
  const choose = loan.getByRole("button", { name: "Choose mortgage HTML files", exact: true });
  const preview = loan.getByRole("region", { name: `Mortgage evidence preview for ${label}`, exact: true });
  for (const [index, path] of [details, laterDetails].entries()) {
    await electronApp.evaluate((_, selectedPaths: readonly string[]) => {
      process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
      process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify(selectedPaths);
    }, [path, schedule]);
    await choose.click();
    if (index === 0) {
      await preview.getByRole("button", { name: `Confirm attachment to ${label}`, exact: true }).click();
    } else {
      await preview.getByRole("radio", { name: "This updates the existing plan for this loan", exact: true }).check();
    }
    await preview.getByRole("button", { name: "Accept mortgage evidence", exact: true }).click();
    await expect(preview).toBeHidden();
  }

  const terms = loan.getByRole("region", { name: "Manual mortgage terms", exact: true });
  await terms.getByRole("button", { name: "Edit original principal", exact: true }).click();
  await terms.getByLabel("Original principal", { exact: true }).fill("105000");
  await terms.getByRole("button", { name: "Save original principal", exact: true }).click();
  await expect(terms).toContainText(/105\s?000,00/);
  await window.evaluate(async (loanLabel) => {
    const api = (globalThis as typeof globalThis & { budgetApi: BudgetApi }).budgetApi;
    const loan = (await api.loanRegistry.list()).find(({ label: currentLabel }) => (
      currentLabel === loanLabel
    ));
    if (loan === undefined) throw new Error("Expected the mortgage loan.");
    await api.loanRegistry.appendBalance({
      loanId: loan.id,
      effectiveDateIso: "2026-10-31",
      amountMinor: 9_900_000,
    });
  }, label);
  const protectedRecords = await window.evaluate(async () => {
    const api = (globalThis as typeof globalThis & { budgetApi: BudgetApi }).budgetApi;
    const context = await api.accounts.getCurrent();
    const account = context?.accounts[0];
    if (context === null || account === undefined) throw new Error("Expected the local account fixture.");
    const result = await api.import.addManualTransaction({
      householdId: context.householdId, accountId: account.id, bookedAtIso: "2026-11-20",
      amountMinor: -110_000, merchantRaw: "Synthetic protected undo payment",
    });
    if (!result.ok) throw new Error(`Could not create the protected transaction: ${result.reason}`);
    const checkpoint = await api.accountCoverage.appendCheckpoint({
      id: "undo-conflict-preserved-account-checkpoint",
      accountId: account.id,
      dateIso: "2026-10-31",
      currencyCode: account.currencyCode,
      balanceMinor: 9_000_000,
      source: "Synthetic protected checkpoint",
      recordedAtIso: "2026-11-01T12:00:00.000Z",
    });
    return {
      accountId: account.id,
      checkpointId: checkpoint.id,
      transactionId: result.transaction.id,
    };
  });
  const transactionId = protectedRecords.transactionId;

  await changes.getByRole("button", { name: "Record real-world loan change", exact: true }).click();
  const changeForm = changes.getByRole("form", { name: "Add real-world loan change", exact: true });
  await changeForm.getByLabel("Effective date", { exact: true }).fill("2026-12-01");
  await changeForm.getByLabel("Change type", { exact: true }).selectOption("rate-change");
  await changeForm.getByLabel("Nominal annual rate (%)", { exact: true }).fill("5.25");
  await changeForm.getByRole("button", { name: "Save loan change", exact: true }).click();
  await expect(changeForm).toBeHidden();

  const captureProtectedState = async () => window.evaluate(async (recordIds) => {
    const api = (globalThis as typeof globalThis & { budgetApi: BudgetApi }).budgetApi;
    const loan = (await api.loanRegistry.list()).find(({ label: loanLabel }) => (
      loanLabel === recordIds.loanLabel
    ));
    if (loan === undefined) throw new Error("Expected the mortgage loan.");
    const ledger = await api.ledger.list({ pageSize: 100 });
    const transaction = ledger.transactions.find(({ id }) => id === recordIds.transactionId);
    if (transaction === undefined) throw new Error("Expected the protected booked transaction.");
    const [checkpoints, changes, evidence, manualTerms] = await Promise.all([
      api.accountCoverage.listCheckpoints(recordIds.accountId),
      api.loanRegistry.listChanges(loan.id),
      api.mortgageImport.listEvidenceSummaries(),
      api.mortgageImport.getManualTerms(loan.id),
    ]);
    return {
      loan,
      transaction,
      checkpoints,
      changes,
      manualTerms,
      evidence: evidence.filter(({ loanId }) => loanId === loan.id)
        .map(({ versionNumber, isActive }) => ({ versionNumber, isActive })),
    };
  }, {
    accountId: protectedRecords.accountId,
    loanLabel: label,
    transactionId,
  });

  const review = loan.getByRole("region", { name: "Mortgage evidence undo review", exact: true });
  const reviewButton = loan.getByRole("button", { name: "Review mortgage evidence undo", exact: true });
  await reviewButton.click();
  const conflicts = review.getByRole("region", { name: "Undo conflicts", exact: true });
  await expect(conflicts).toContainText("Later loan change effective 2026-12-01");
  await expect(conflicts.getByText(/correct a loan-change record only if it is inaccurate/i)).toBeVisible();
  const changeLink = conflicts.getByRole("link", { name: "Review recorded loan changes" });
  await expect(changeLink).toBeVisible();
  await changeLink.click();
  await expect(changes).toBeFocused();
  await expect(conflicts).toContainText("Undo cannot continue while any conflict remains.");
  await expect(conflicts).toContainText("Cancel to keep the current evidence selected.");
  await expect(conflicts).toContainText("Keep valid loan changes.");
  await expect(conflicts).toContainText("Correct a loan-change record only if it is inaccurate.");
  await expect(conflicts).toContainText("A correction does not guarantee that undo will be safe.");
  await expect(conflicts).toContainText("The previous evidence cannot be restored safely.");
  await expect(review.getByRole("button", { name: "Confirm mortgage evidence undo", exact: true }))
    .toBeDisabled();
  await expect(review.getByRole("button", { name: "Confirm mortgage evidence undo", exact: true }))
    .toHaveCSS("cursor", "not-allowed");
  const outcome = review.getByRole("region", { name: "Undo outcome summary", exact: true });
  await expect(outcome).toBeVisible();
  await expect(outcome).toContainText("Undo changes which bank evidence is selected.");
  const impactDetails = outcome.locator("details").filter({ hasText: "Detailed undo impact" });
  await expect(impactDetails).toBeVisible();
  await expect(impactDetails).not.toHaveAttribute("open");
  await impactDetails.locator("summary").click();
  await expect(impactDetails).toContainText("booked transactions");
  await expect(outcome).not.toContainText("If confirmed:");
  await expect(outcome).not.toContainText("will be selected again.");
  for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 800 }]) {
    await window.setViewportSize(viewport);
    await expect(conflicts).toBeVisible();
    await expect.poll(() => window.evaluate(() => (
      document.documentElement.scrollWidth > document.documentElement.clientWidth
    ))).toBe(false);
  }
  await electronApp.evaluate(({ BrowserWindow }) => {
    const mainWindow = BrowserWindow.getAllWindows()[0];
    if (mainWindow === undefined) throw new Error("Expected an Electron window.");
    mainWindow.webContents.setZoomFactor(2);
  });
  await expect.poll(() => window.evaluate(() => (
    document.documentElement.scrollWidth > document.documentElement.clientWidth
  ))).toBe(false);
  await expect(conflicts).toBeVisible();
  await electronApp.evaluate(({ BrowserWindow }) => {
    const mainWindow = BrowserWindow.getAllWindows()[0];
    if (mainWindow === undefined) throw new Error("Expected an Electron window.");
    mainWindow.webContents.setZoomFactor(1);
  });
  const protectedStateBeforeCancel = await captureProtectedState();
  expect(protectedStateBeforeCancel.manualTerms.fields.originalPrincipalMinor.manualValue)
    .toBe(10_500_000);
  expect(protectedStateBeforeCancel.loan.balances).toContainEqual(expect.objectContaining({
    effectiveDateIso: "2026-10-31",
    amountMinor: 9_900_000,
  }));
  expect(protectedStateBeforeCancel.transaction.id).toBe(transactionId);
  expect(protectedStateBeforeCancel.checkpoints).toContainEqual(expect.objectContaining({
    id: protectedRecords.checkpointId,
    balanceMinor: 9_000_000,
  }));
  expect(protectedStateBeforeCancel.changes).toMatchObject([{
    effectiveDateIso: "2026-12-01",
    change: { kind: "rate-change", annualInterestRateBasisPoints: 525 },
  }]);
  expect(protectedStateBeforeCancel.evidence).toEqual(expect.arrayContaining([
    { versionNumber: 1, isActive: false },
    { versionNumber: 2, isActive: true },
  ]));
  await review.getByRole("button", { name: "Cancel undo review", exact: true }).click();
  await expect(review).toHaveCount(0);
  expect(await captureProtectedState()).toEqual(protectedStateBeforeCancel);
  const evidenceHistory = loan.locator("details.loan-record-details")
    .filter({ hasText: "Imported mortgage evidence" });
  await evidenceHistory.locator("summary").click();
  await expect(evidenceHistory).toHaveAttribute("open", "");
  await expect(evidenceHistory.getByRole("listitem").filter({ hasText: /^Version 2/ }))
    .toContainText("Currently selected evidence");

  await changes.getByRole("button", { name: "Correct rate change effective 2026-12-01", exact: true }).click();
  const correction = changes.getByRole("form", { name: "Correct real-world loan change", exact: true });
  await correction.getByLabel("Correction action", { exact: true }).selectOption("supersede");
  await correction.getByLabel("Effective date", { exact: true }).fill("2026-11-15");
  await correction.getByLabel("Nominal annual rate (%)", { exact: true }).fill("5");
  await correction.getByRole("button", { name: "Append correction", exact: true }).click();
  await expect(correction).toBeHidden();

  await reviewButton.click();
  await expect(conflicts).toContainText("A correction does not guarantee that undo will be safe.");
  await expect(review).toContainText("Later loan change effective 2026-11-15");
  await expect(review).toContainText("Previous evidence needs review for periods: 2026-11, 2026-12");
  await expect(review.getByRole("button", { name: "Confirm mortgage evidence undo", exact: true }))
    .toBeDisabled();
  const protectedStateBeforeCorrectedCancel = await captureProtectedState();
  await review.getByRole("button", { name: "Cancel undo review", exact: true }).click();
  await expect(review).toHaveCount(0);
  expect(await captureProtectedState()).toEqual(protectedStateBeforeCorrectedCancel);
  if (await evidenceHistory.getAttribute("open") === null) {
    await evidenceHistory.locator("summary").click();
  }
  await expect(evidenceHistory).toHaveAttribute("open", "");
  await expect(evidenceHistory.getByRole("listitem").filter({ hasText: /^Version 2/ }))
    .toContainText("Currently selected evidence");
  await changes.getByRole("button", { name: "Correct rate change effective 2026-11-15", exact: true }).click();
  await correction.getByLabel("Correction action", { exact: true }).selectOption("void");
  await correction.getByRole("button", { name: "Append correction", exact: true }).click();
  await expect(correction).toBeHidden();
  await reviewButton.click();
  const confirm = review.getByRole("button", { name: "Confirm mortgage evidence undo", exact: true });
  await expect(review).toContainText("Previous evidence needs review for periods: 2026-12");
  await expect(confirm).toBeDisabled();
  const protectedStateBeforeRemainingConflictCancel = await captureProtectedState();
  await review.getByRole("button", { name: "Cancel undo review", exact: true }).click();
  await expect(review).toHaveCount(0);
  expect(await captureProtectedState()).toEqual(protectedStateBeforeRemainingConflictCancel);
  await changes.getByRole("button", { name: "Correct rate change effective 2026-12-01", exact: true }).click();
  await correction.getByLabel("Correction action", { exact: true }).selectOption("void");
  await correction.getByRole("button", { name: "Append correction", exact: true }).click();
  await expect(correction).toBeHidden();
  await reviewButton.click();
  await expect(confirm).toBeEnabled();
  await expect(outcome).toContainText("If confirmed: Evidence version 2 will no longer be selected.");
  await expect(outcome).toContainText("Evidence version 1 will be selected again.");
  await confirm.click();
  await expect(loan).toContainText("The previous mortgage evidence version is active again.");

  await window.reload();
  await appShell.openWorkspace("Loans");
  await expect(terms).toContainText(/105\s?000,00/);
  await expect(changes).toContainText("Rate change 5.25% effective 2026-12-01");
  await expect(changes).toContainText("Rate change 5% effective 2026-11-15");
  if (await evidenceHistory.getAttribute("open") === null) {
    await evidenceHistory.locator("summary").click();
  }
  await expect(evidenceHistory).toHaveAttribute("open", "");
  await expect(evidenceHistory.getByRole("listitem").filter({ hasText: /^Version 1/ }))
    .toContainText("Currently selected evidence");
  const retained = await window.evaluate(async (id) => {
    const api = (globalThis as typeof globalThis & { budgetApi: BudgetApi }).budgetApi;
    return (await api.review.list()).some((transaction) => transaction.id === id);
  }, transactionId);
  expect(retained).toBe(true);

  await electronApp.close();
  const restartedApp = await electron.launch({
    args: [
      "--lang=en-GB",
      `--user-data-dir=${join(dirname(databasePath), "electron-profile")}`,
      join(process.cwd(), "out", "main", "index.js"),
    ],
    env: { ...process.env, BUDGET_DB_PATH: databasePath, BUDGET_TEST_LEDGER_SEED: "empty", NODE_ENV: "test" },
  });
  try {
    const restartedWindow = await restartedApp.firstWindow();
    await restartedWindow.waitForLoadState("domcontentloaded");
    const restartedShell = new AppShellPage(restartedWindow);
    await restartedShell.openWorkspace("Loans");
    const restartedLoans = new LoanRegistryPage(restartedWindow);
    await restartedLoans.selectLoan(label);
    const restartedLoan = restartedLoans.loan(label);
    const restartedEvidenceHistory = restartedLoan.locator("details.loan-record-details")
      .filter({ hasText: "Imported mortgage evidence" });
    await expect(restartedLoan.getByRole("region", { name: "Manual mortgage terms", exact: true }))
      .toContainText(/105\s?000,00/);
    await expect(restartedLoan.getByRole("region", { name: `Real-world loan changes for ${label}`, exact: true }))
      .toContainText("Rate change 5.25% effective 2026-12-01");
    if (await restartedEvidenceHistory.getAttribute("open") === null) {
      await restartedEvidenceHistory.locator("summary").click();
    }
    await expect(restartedEvidenceHistory).toHaveAttribute("open", "");
    await expect(restartedEvidenceHistory.getByRole("listitem").filter({ hasText: /^Version 1/ }))
      .toContainText("Currently selected evidence");
    const retainedAfterRestart = await restartedWindow.evaluate(async (id) => {
      const api = (globalThis as typeof globalThis & { budgetApi: BudgetApi }).budgetApi;
      return (await api.review.list()).some((transaction) => transaction.id === id);
    }, transactionId);
    expect(retainedAfterRestart).toBe(true);

    const beforeReplay = await restartedWindow.evaluate(() => (
      globalThis as typeof globalThis & { budgetApi: BudgetApi }
    ).budgetApi.mortgageImport.listEvidenceSummaries());
    expect(beforeReplay).toEqual(expect.arrayContaining([
      expect.objectContaining({
        versionNumber: 1,
        isActive: true,
        documentRoles: expect.arrayContaining(["details", "schedule"]),
        scheduleValidationStatus: "valid",
      }),
    ]));
    await restartedApp.evaluate((_, selectedPaths: readonly string[]) => {
      process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
      process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify(selectedPaths);
    }, [details, schedule]);
    await restartedLoan.getByRole("button", { name: "Import mortgage evidence", exact: true }).click();
    const restartedPanel = restartedLoan.getByRole("region", {
      name: `Mortgage evidence import for ${label}`, exact: true,
    });
    await restartedPanel.getByRole("button", { name: "Choose mortgage HTML files", exact: true }).click();
    const restartedPreview = restartedLoan.getByRole("region", {
      name: `Mortgage evidence preview for ${label}`, exact: true,
    });
    await restartedPreview.getByRole("radio", { name: "This updates the existing plan for this loan", exact: true }).check();
    await restartedPreview.getByRole("checkbox", {
      name: "I reviewed the source differences. Saved loan terms and actual balances remain unchanged.",
      exact: true,
    }).check();
    await restartedPreview.getByRole("button", { name: "Accept mortgage evidence", exact: true }).click();
    await expect(restartedPreview).toBeHidden();
    await expect(restartedPanel).toContainText("Evidence was already accepted. No new version was created.");
    const afterReplay = await restartedWindow.evaluate(() => (
      globalThis as typeof globalThis & { budgetApi: BudgetApi }
    ).budgetApi.mortgageImport.listEvidenceSummaries());
    expect(afterReplay).toEqual(beforeReplay);
    await expect(restartedLoan.getByRole("region", { name: "Manual mortgage terms", exact: true }))
      .toContainText(/105\s?000,00/);
    expect(await restartedWindow.evaluate(async (id) => {
      const api = (globalThis as typeof globalThis & { budgetApi: BudgetApi }).budgetApi;
      return (await api.review.list()).some((transaction) => transaction.id === id);
    }, transactionId)).toBe(true);
  } finally {
    await restartedApp.close();
  }
});

test("undo review refreshes after a later balance entry and preserves the loan", async ({
  appShell,
  databasePath,
  electronApp,
  window,
}) => {
  await window.setViewportSize({ width: 390, height: 844 });
  await window.clock.install({ time: new Date("2026-11-21T12:00:00.000Z") });
  await appShell.openWorkspace("Loans");
  const loans = new LoanRegistryPage(window);
  await loans.addLoan({
    label: "Undo review mortgage",
    principal: "100000",
    annualInterestRate: "5",
    termYears: "25",
    paymentAmount: "1100",
    paymentFrequency: "monthly",
    currencyCode: "NOK",
  });

  const fixtures = join(process.cwd(), "tests", "fixtures", "synthetic");
  const files = [
    join(fixtures, "rogaland-2026-11-mortgage-details-dated.html"),
    join(fixtures, "rogaland-2026-11-mortgage-schedule.html"),
  ];
  await electronApp.evaluate((_, selectedPaths: readonly string[]) => {
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify(selectedPaths);
  }, files);
  const loan = loans.loan("Undo review mortgage");
  await loan.getByRole("button", {
    name: "Import mortgage evidence",
    exact: true,
  }).click();
  const importPanel = window.getByRole("region", {
    name: "Mortgage evidence import for Undo review mortgage",
    exact: true,
  });
  await importPanel.getByRole("button", {
    name: "Choose mortgage HTML files",
    exact: true,
  }).click();
  const preview = window.getByRole("region", {
    name: "Mortgage evidence preview for Undo review mortgage",
    exact: true,
  });
  await preview.getByRole("button", {
    name: "Confirm attachment to Undo review mortgage",
    exact: true,
  }).click();
  await preview.getByRole("button", {
    name: "Accept mortgage evidence",
    exact: true,
  }).click();
  await expect(preview).toBeHidden();

  const protectedRecords = await window.evaluate(async () => {
    const api = (globalThis as typeof globalThis & { budgetApi: BudgetApi }).budgetApi;
    const context = await api.accounts.getCurrent();
    const account = context?.accounts[0];
    if (context === null || account === undefined) {
      throw new Error("Expected the local account fixture.");
    }
    const transaction = await api.import.addManualTransaction({
      householdId: context.householdId,
      accountId: account.id,
      bookedAtIso: "2026-11-20",
      amountMinor: -110_000,
      merchantRaw: "Synthetic protected mortgage payment",
    });
    if (!transaction.ok) {
      throw new Error(`Protected mortgage transaction was not added: ${transaction.reason}`);
    }
    const checkpoint = await api.accountCoverage.appendCheckpoint({
      id: "protected-mortgage-checkpoint",
      accountId: account.id,
      dateIso: "2026-11-20",
      currencyCode: account.currencyCode,
      balanceMinor: 9_000_000,
      source: "Synthetic protected checkpoint",
      recordedAtIso: "2026-11-21T12:00:00.000Z",
    });
    const ledger = await api.ledger.list({ pageSize: 100 });
    const checkpoints = await api.accountCoverage.listCheckpoints(account.id);
    return {
      accountId: account.id,
      transactionId: transaction.transaction.id,
      checkpointId: checkpoint.id,
      bookedTransactions: ledger.totalCount,
      accountCheckpoints: checkpoints.length,
    };
  });

  await loan.getByRole("button", {
    name: "Review mortgage evidence undo",
    exact: true,
  }).click();
  const undoReview = loan.getByRole("region", {
    name: "Mortgage evidence undo review",
    exact: true,
  });
  await expect(undoReview).toContainText("No active bank plan will remain");
  await loans.addBalance("Undo review mortgage", {
    effectiveDate: "2026-11-21",
    amount: "99000",
  });
  const staleConfirm = undoReview.getByRole("button", {
    name: "Confirm mortgage evidence undo",
    exact: true,
  });
  await staleConfirm.focus();
  await window.keyboard.press("Enter");
  await expect(undoReview).toHaveCount(0);
  await expect(loan.getByRole("alert")).toContainText("Review mortgage evidence undo again");
  await expect(loan.getByRole("button", {
    name: "Review mortgage evidence undo",
    exact: true,
  })).toBeFocused();

  await loan.getByRole("button", {
    name: "Review mortgage evidence undo",
    exact: true,
  }).click();
  const refreshedUndoReview = loan.getByRole("region", {
    name: "Mortgage evidence undo review",
    exact: true,
  });
  const undoOutcome = refreshedUndoReview.getByRole("region", {
    name: "Undo outcome summary",
    exact: true,
  });
  await expect(undoOutcome).toContainText("No active bank plan will remain");
  await expect(undoOutcome).toContainText(
    "Undo changes which bank evidence is selected. The loan, its terms, actual balances, booked transactions, account checkpoints and recorded loan changes stay unchanged."
  );
  await expect(undoOutcome).toContainText("1 actual balance entry will remain unchanged");
  await expect(refreshedUndoReview).toContainText(
    "No active linked payments are recorded for this loan."
  );
  const forecastDisclosure = undoOutcome.getByRole("status");
  await expect(forecastDisclosure).toContainText(
    "Bank repayment plans are not included in the household forecast, so upcoming payments may not appear there."
  );
  await expect(refreshedUndoReview).toContainText(
    `Protected records in the household: ${protectedRecords.bookedTransactions} booked transaction${
      protectedRecords.bookedTransactions === 1 ? "" : "s"
    } and ${protectedRecords.accountCheckpoints} account checkpoint${
      protectedRecords.accountCheckpoints === 1 ? "" : "s"
    }.`
  );
  const ledger = createLocalLedgerDatabase({ dbPath: databasePath });
  try {
    const householdId = ledger.loadRuntimeMetadata()?.household.id;
    if (householdId === undefined) throw new Error("Expected the local household.");
    const loanRecord = ledger.listLoanRecords(householdId).find((entry) => entry.label === "Undo review mortgage");
    if (loanRecord === undefined) throw new Error("Expected the mortgage loan.");
    const version = ledger.listMortgageEvidenceVersions(householdId, loanRecord.id)[0];
    if (version === undefined) throw new Error("Expected accepted mortgage evidence.");
    const identity = {
      householdId,
      loanId: loanRecord.id,
      loanPartId: null,
      periodStartIso: "2026-11-01",
      periodEndExclusiveIso: "2026-12-01",
    };
    ledger.appendMortgagePaymentDecision({
      ...identity,
      id: "synthetic-confirmation",
      accountId: protectedRecords.accountId,
      obligationId: mortgageObligationId(identity),
      sourceVersionId: version.id,
      transactionId: protectedRecords.transactionId,
      obligationRevision: "synthetic-obligation-revision",
      transactionRevision: "synthetic-transaction-revision",
      action: "confirm",
      recordedAtIso: "2026-11-21T12:00:00.000Z",
    }, () => {});
  } finally {
    ledger.close();
  }
  await refreshedUndoReview.getByRole("button", {
    name: "Confirm mortgage evidence undo",
    exact: true,
  }).click();
  await expect(refreshedUndoReview).toHaveCount(0);
  await expect(loan.getByRole("alert")).toContainText("Review mortgage evidence undo again");
  await loan.getByRole("button", { name: "Review mortgage evidence undo", exact: true }).click();
  const linkedUndoReview = loan.getByRole("region", { name: "Mortgage evidence undo review", exact: true });
  await expect(linkedUndoReview.getByRole("region", {
    name: "Undo outcome summary",
    exact: true,
  })).toContainText("1 linked payment will need review");
  await expect(linkedUndoReview).toContainText("These linked payments need review after undo:");
  await expect(linkedUndoReview).toContainText("2026-11-01");
  await expect(linkedUndoReview).toContainText("Synthetic protected mortgage payment");
  await expect(linkedUndoReview).toContainText("2026-11-20");
  await linkedUndoReview.getByRole("button", {
    name: "Confirm mortgage evidence undo",
    exact: true,
  }).click();
  await expect(loan.getByRole("region", {
    name: "Mortgage evidence for Undo review mortgage",
    exact: true,
  }).getByRole("status")).toContainText("No active bank plan is selected");
  await loan.getByText(/Loan terms and balance history/).click();
  await expect(loans.balanceRow("Undo review mortgage", "2026-11-21")).toBeVisible();
  await window.reload();
  await appShell.openWorkspace("Loans");
  await loans.selectLoan("Undo review mortgage");
  const reloadedLoan = loans.loan("Undo review mortgage");
  await reloadedLoan.getByText(/Loan terms and balance history/).click();
  await expect(loans.balanceRow("Undo review mortgage", "2026-11-21")).toBeVisible();
  await expect(reloadedLoan).toContainText("No active bank plan is selected");
  const evidence = await window.evaluate(() => (
    globalThis as typeof globalThis & { budgetApi: BudgetApi }
  ).budgetApi.mortgageImport.listEvidenceSummaries());
  expect(evidence).toHaveLength(1);
  const protectedAfterUndo = await window.evaluate(async (recordIds) => {
    const api = (globalThis as typeof globalThis & { budgetApi: BudgetApi }).budgetApi;
    return {
      transactions: await api.review.list(),
      checkpoints: await api.accountCoverage.listCheckpoints(recordIds.accountId),
    };
  }, protectedRecords);
  expect(protectedAfterUndo.transactions.some(
    (transaction) => transaction.id === protectedRecords.transactionId
  )).toBe(true);
  expect(protectedAfterUndo.checkpoints.some(
    (checkpoint) => checkpoint.id === protectedRecords.checkpointId
  )).toBe(true);
  const afterUndo = createLocalLedgerDatabase({ dbPath: databasePath });
  try {
    const householdId = afterUndo.loadRuntimeMetadata()?.household.id;
    if (householdId === undefined) throw new Error("Expected the local household.");
    expect(afterUndo.listMortgagePaymentDecisions(householdId)).toMatchObject([{
      id: "synthetic-confirmation", transactionId: protectedRecords.transactionId, action: "confirm",
    }]);
  } finally {
    afterUndo.close();
  }
});

test("undoing a source-only first import preserves the loan and later protected data", async ({
  appShell,
  electronApp,
  window,
}) => {
  await window.setViewportSize({ width: 390, height: 844 });
  await appShell.openWorkspace("Loans");
  const loans = new LoanRegistryPage(window);
  const fixtures = join(process.cwd(), "tests", "fixtures", "synthetic");
  await electronApp.evaluate((_, paths: readonly string[]) => {
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify(paths);
  }, [
    join(fixtures, "rogaland-2026-11-mortgage-details.html"),
    join(fixtures, "rogaland-2026-11-mortgage-schedule.html"),
  ]);
  const importPanel = window.getByRole("region", {
    name: "Import loan from file",
    exact: true,
  });
  await window.getByRole("button", {
    name: "Import loan from file",
    exact: true,
  }).click();
  await importPanel.getByRole("button", {
    name: "Choose mortgage HTML files",
    exact: true,
  }).click();
  await importPanel.getByLabel("Loan label", { exact: true })
    .fill("Source-only undo mortgage");
  await importPanel.getByLabel("Currency code", { exact: true }).fill("NOK");
  await importPanel.getByRole("button", { name: "Review imported loan", exact: true }).click();
  const preview = window.getByRole("region", {
    name: "Mortgage evidence preview for Source-only undo mortgage",
    exact: true,
  });
  await preview.getByRole("button", {
    name: "Confirm files for Source-only undo mortgage",
    exact: true,
  }).click();
  await preview.getByRole("button", {
    name: "Import loan",
    exact: true,
  }).click();
  await expect(preview).toBeHidden();

  const protectedRecords = await window.evaluate(async () => {
    const api = (globalThis as typeof globalThis & { budgetApi: BudgetApi }).budgetApi;
    const context = await api.accounts.getCurrent();
    const account = context?.accounts[0];
    if (context === null || account === undefined) {
      throw new Error("Expected the local account fixture.");
    }
    const transaction = await api.import.addManualTransaction({
      householdId: context.householdId,
      accountId: account.id,
      bookedAtIso: "2026-11-20",
      amountMinor: -110_000,
      merchantRaw: "Source-only protected payment",
    });
    if (!transaction.ok) {
      throw new Error(`Protected transaction was not added: ${transaction.reason}`);
    }
    const checkpoint = await api.accountCoverage.appendCheckpoint({
      id: "source-only-protected-checkpoint",
      accountId: account.id,
      dateIso: "2026-11-20",
      currencyCode: account.currencyCode,
      balanceMinor: 9_000_000,
      source: "Synthetic protected checkpoint",
      recordedAtIso: "2026-11-21T12:00:00.000Z",
    });
    const ledger = await api.ledger.list({ pageSize: 100 });
    const checkpoints = await api.accountCoverage.listCheckpoints(account.id);
    return {
      accountId: account.id,
      transactionId: transaction.transaction.id,
      checkpointId: checkpoint.id,
      bookedTransactions: ledger.totalCount,
      accountCheckpoints: checkpoints.length,
    };
  });
  const sourceOnly = loans.loan("Source-only undo mortgage");
  const evidencePanel = sourceOnly.getByRole("region", {
    name: "Mortgage evidence for Source-only undo mortgage",
    exact: true,
  });
  const reviewUndo = evidencePanel.getByRole("button", {
    name: "Review mortgage evidence undo",
    exact: true,
  });
  await reviewUndo.focus();
  await window.keyboard.press("Enter");
  const undoReview = evidencePanel.getByRole("region", {
    name: "Mortgage evidence undo review",
    exact: true,
  });
  await expect(undoReview).toContainText(
    "No active bank plan will remain."
  );
  await expect(undoReview).toContainText(
    `Protected records in the household: ${protectedRecords.bookedTransactions} booked transaction${
      protectedRecords.bookedTransactions === 1 ? "" : "s"
    } and ${protectedRecords.accountCheckpoints} account checkpoint${
      protectedRecords.accountCheckpoints === 1 ? "" : "s"
    }.`
  );
  await loans.addBalance("Source-only undo mortgage", {
    effectiveDate: "2026-11-21",
    amount: "99000",
  });
  await undoReview.getByRole("button", {
    name: "Confirm mortgage evidence undo",
    exact: true,
  }).click();
  await expect(sourceOnly.getByRole("alert")).toContainText("Review mortgage evidence undo again");
  await reviewUndo.click();
  await expect(undoReview).toContainText("1 actual balance entry will remain unchanged");
  await undoReview.getByRole("button", {
    name: "Confirm mortgage evidence undo",
    exact: true,
  }).click();
  await expect(evidencePanel.getByRole("status")).toContainText(
    "No active bank plan is selected"
  );
  await expect(sourceOnly).toContainText("Source-only undo mortgage");
  const persisted = await window.evaluate(async (recordIds) => {
    const api = (globalThis as typeof globalThis & { budgetApi: BudgetApi }).budgetApi;
    const sourceOnlyLoans = await api.loanRegistry.listSourceOnly();
    return {
      evidence: await api.mortgageImport.listEvidenceSummaries(),
      sourceOnlyLoans,
      transactions: await api.review.list(),
      checkpoints: await api.accountCoverage.listCheckpoints(recordIds.accountId),
    };
  }, protectedRecords);
  expect(persisted.sourceOnlyLoans).toMatchObject([{
    label: "Source-only undo mortgage",
    recordStatus: "source-only",
    balances: [{ effectiveDateIso: "2026-11-21", amountMinor: 9_900_000 }],
  }]);
  expect(persisted.evidence).toMatchObject([{ isActive: false }]);
  expect(persisted.transactions.some(
    (transaction) => transaction.id === protectedRecords.transactionId
  )).toBe(true);
  expect(persisted.checkpoints.some(
    (checkpoint) => checkpoint.id === protectedRecords.checkpointId
  )).toBe(true);
});
