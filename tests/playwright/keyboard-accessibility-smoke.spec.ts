import { test, expect } from "./fixtures/electron.js";
import { writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { buildBackupSnapshot } from "../../src/app/backup/createBackupSnapshot.js";
import { LoanRegistryPage } from "./pom/LoanRegistryPage.js";
import { PropertyRegistryPage } from "./pom/PropertyRegistryPage.js";

const CSV_FIXTURE_PATH = resolve(process.cwd(), "tests/fixtures/synthetic/rogaland-2026-05-synthetic.csv");
const PDF_FIXTURE_PATH = resolve(process.cwd(), "tests/fixtures/synthetic/rogaland-2026-05-statement.txt");

test.describe("Keyboard accessibility smoke", () => {
  test("manual entry follows form order and submits from the keyboard", async ({
    manualEntry,
    window,
  }) => {
    await expect(manualEntry.entrySection).toBeVisible();

    await expect(manualEntry.accountInput).toBeEnabled();
    await manualEntry.accountInput.focus();
    await expect(manualEntry.accountInput).toBeFocused();
    await window.keyboard.press("Tab");
    await expect(manualEntry.bookedDateInput).toBeFocused();
    await manualEntry.amountInput.focus();
    await expect(manualEntry.amountInput).toBeFocused();
    await manualEntry.merchantInput.focus();
    await expect(manualEntry.merchantInput).toBeFocused();

    await manualEntry.accountInput.selectOption("sample-acc");
    await manualEntry.bookedDateInput.fill("2026-05-23");
    await manualEntry.amountInput.fill("-1250");
    await manualEntry.merchantInput.fill("Keyboard accessibility entry");
    await manualEntry.categoryInput.selectOption("groceries");
    await manualEntry.submitButton.focus();
    await window.keyboard.press("Enter");

    await expect(manualEntry.successStatus).toContainText(
      "Added Keyboard accessibility entry to your ledger."
    );
  });

  test("CSV mapping controls follow a keyboard focus order", async ({ csvImport, window }) => {
    await csvImport.enterFilePath(CSV_FIXTURE_PATH);
    await csvImport.importButton.click();
    await expect(csvImport.previewRegion).toBeVisible();

    await csvImport.openColumnMapping();
    const executionDateMapping = csvImport.mappingSelect("Execution date");
    const bookedDateMapping = csvImport.mappingSelect("Booked date");
    await executionDateMapping.focus();
    await expect(executionDateMapping).toBeFocused();
    await window.keyboard.press("Tab");
    await expect(bookedDateMapping).toBeFocused();
  });

  test("category review can be completed from the keyboard", async ({
    appShell,
    csvImport,
    reviewQueue,
    window,
  }) => {
    await appShell.openWorkspace("Import");
    await csvImport.submitImport(CSV_FIXTURE_PATH);
    await appShell.openWorkspace("Transactions");
    const categorySelect = reviewQueue.categorySelect("MERCHANT-005");
    await expect(categorySelect).toBeVisible();
    await categorySelect.focus();
    await window.keyboard.press("g");
    await window.keyboard.press("Enter");
    await expect(categorySelect).toHaveValue("groceries");

    const saveButton = reviewQueue.saveButton("MERCHANT-005");
    await saveButton.focus();
    await window.keyboard.press("Enter");
    await expect(reviewQueue.reviewItem("MERCHANT-005")).not.toBeVisible();
  });

  test("PDF preview and confirmation can be triggered from the keyboard", async ({
    pdfImport,
    window,
  }) => {
    await pdfImport.enterFilePath(PDF_FIXTURE_PATH);
    await pdfImport.importButton.focus();
    await window.keyboard.press("Enter");
    await expect(pdfImport.previewRegion).toBeVisible();

    await pdfImport.confirmImportButton.focus();
    await window.keyboard.press("Enter");
    await expect(pdfImport.successStatus).toContainText("transactions to your ledger");
  });

  test("month selector responds to keyboard selection", async ({ dashboard, window }) => {
    await dashboard.selectMonth("2026-05");
    const initialMonth = await dashboard.monthSelector.inputValue();
    await expect(dashboard.monthSelector).toBeEnabled();
    await dashboard.monthSelector.focus();
    await expect(dashboard.monthSelector).toBeFocused();
    await window.keyboard.press("ArrowUp");
    await window.keyboard.press("Enter");
    await expect(dashboard.monthSelector).not.toHaveValue(initialMonth);
  });

  test("primary navigation and monthly attention actions follow a predictable tab order", async ({
    appShell,
    categoryTarget,
    dashboard,
    window,
  }) => {
    await dashboard.selectMonth("2026-05");
    const changePeriod = dashboard.monthlyTotalsSection.getByText("Change period", { exact: true });
    await changePeriod.click();
    await appShell.destination("Review").focus();
    await expect(appShell.destination("Review")).toBeFocused();

    await window.keyboard.press("Tab");
    await expect(appShell.destination("Activity")).toBeFocused();
    await window.keyboard.press("Tab");
    await expect(appShell.destination("Accounts")).toBeFocused();
    await window.keyboard.press("Tab");
    await expect(appShell.destination("Household")).toBeFocused();
    await window.keyboard.press("Tab");
    await expect(window.getByText("Filter overview", { exact: true })).toBeFocused();
    await window.keyboard.press("Tab");
    await expect(changePeriod).toBeFocused();
    await window.keyboard.press("Tab");
    await expect(dashboard.monthlyComparison.getByText("Comparison details", { exact: true })).toBeFocused();
    await window.keyboard.press("Tab");
    await expect(dashboard.monthlyTotalsSection.getByRole("button", {
      name: "View transactions for this period",
    })).toBeFocused();
    await expect(dashboard.reviewQueueAction).toHaveCount(0);
    await expect(dashboard.targetVsActualSection).toHaveAttribute("tabindex", "0");
    await window.keyboard.press("Tab");
    await expect(window.getByRole("button", { name: "Review account coverage", exact: true }))
      .toBeFocused();
    await window.keyboard.press("Tab");
    await expect(dashboard.targetVsActualSection).toBeFocused();
    const focusOutlineWidth = await dashboard.targetVsActualSection.evaluate((element) =>
      getComputedStyle(element).outlineWidth
    );
    expect(focusOutlineWidth).toBe("3px");
    await window.keyboard.press("Tab");
    await expect(window.getByText("Manage category targets", { exact: true })).toBeFocused();
    await window.keyboard.press("Tab");
    await expect(categoryTarget.editTargetButton("groceries")).toBeFocused();
    await window.keyboard.press("Tab");
    await expect(categoryTarget.addTargetButton).toBeFocused();
    await window.keyboard.press("Enter");
    await expect(categoryTarget.categorySelect).toBeFocused();
  });

  test("Household property creation remains keyboard-operable from navigation", async ({
    appShell,
    window,
  }) => {
    await appShell.destination("Household").focus();
    await window.keyboard.press("Enter");
    const householdTools = window.getByRole("navigation", { name: "Household tools" });
    const propertiesTab = householdTools.getByRole("button", { name: "Properties" });
    await window.keyboard.press("Tab");
    await expect(propertiesTab).toBeFocused();
    await window.keyboard.press("Enter");

    await window.keyboard.press("Tab");
    await expect(householdTools.getByRole("button", { name: "Loans" })).toBeFocused();
    await window.keyboard.press("Tab");
    await expect(householdTools.getByRole("button", { name: "Investments" })).toBeFocused();
    await window.keyboard.press("Tab");
    await expect(householdTools.getByRole("button", { name: "Settings" })).toBeFocused();
    await window.keyboard.press("Tab");
    await expect(householdTools.getByRole("button", { name: "Data safety" })).toBeFocused();
    const properties = new PropertyRegistryPage(window);
    await expect(properties.addPropertyAction).toBeEnabled();
    await window.keyboard.press("Tab");
    await expect(properties.addPropertyAction).toBeFocused();
    await window.keyboard.press("Enter");
    await expect(properties.propertyLabelInput).toBeFocused();
    await window.keyboard.type("Home");
    await window.keyboard.press("Tab");
    await expect(properties.addPropertyButton).toBeFocused();
    await window.keyboard.press("Enter");
    await expect(properties.property("Home")).toBeFocused();
    await window.setViewportSize({ width: 390, height: 844 });
    await expect(properties.backToPropertyListButton).toBeVisible();
    await properties.backToPropertyListButton.focus();
    await window.keyboard.press("Enter");
    await expect(properties.propertyNavigation).toBeVisible();
    const homePropertyButton = properties.propertyNavigation.getByRole("button", {
      name: "Select property Home",
      exact: true,
    });
    await homePropertyButton.focus();
    await window.keyboard.press("Enter");
    await expect(properties.property("Home")).toBeVisible();
  });

  test("Household loan creation moves keyboard focus to the first field", async ({
    appShell,
    window,
  }) => {
    await appShell.destination("Household").focus();
    await window.keyboard.press("Enter");
    const householdTools = window.getByRole("navigation", { name: "Household tools" });
    await window.keyboard.press("Tab");
    await window.keyboard.press("Tab");
    const loansTab = householdTools.getByRole("button", { name: "Loans" });
    await expect(loansTab).toBeFocused();
    await window.keyboard.press("Enter");

    await window.keyboard.press("Tab");
    await expect(householdTools.getByRole("button", { name: "Investments" })).toBeFocused();
    await window.keyboard.press("Tab");
    await expect(householdTools.getByRole("button", { name: "Settings" })).toBeFocused();
    await window.keyboard.press("Tab");
    await expect(householdTools.getByRole("button", { name: "Data safety" })).toBeFocused();
    const loans = new LoanRegistryPage(window);
    await expect(loans.addLoanButton).toBeEnabled();
    for (let tabCount = 0; tabCount < 20; tabCount += 1) {
      await window.keyboard.press("Tab");
      if (await loans.addLoanButton.evaluate((button) =>
        button === document.activeElement
      )) {
        break;
      }
    }
    await expect(loans.addLoanButton).toBeFocused();
    await window.keyboard.press("Enter");
    await expect(loans.labelInput).toBeFocused();
    await window.keyboard.type("Keyboard mortgage");
    await window.keyboard.press("Tab");
    await expect(loans.principalInput).toBeFocused();
    await window.keyboard.type("3000000");
    await window.keyboard.press("Tab");
    await window.keyboard.type("5");
    await window.keyboard.press("Tab");
    await window.keyboard.type("25");
    await window.keyboard.press("Tab");
    await window.keyboard.type("17500");
    await window.keyboard.press("Tab");
    await expect(loans.paymentFrequencySelect).toBeFocused();
    await window.keyboard.press("Home");
    await expect(loans.paymentFrequencySelect).toHaveValue("weekly");
    await window.keyboard.press("Tab");
    await expect(loans.currencyCodeInput).toBeFocused();
    await window.keyboard.type("NOK");
    await window.keyboard.press("Tab");
    await expect(loans.propertySelect).toBeFocused();
    await expect(loans.propertySelect).toHaveValue("");
    await window.keyboard.press("Tab");
    await expect(loans.createButton).toBeFocused();
    await window.keyboard.press("Enter");
    await expect(loans.loan("Keyboard mortgage")).toBeFocused();

    await window.setViewportSize({ width: 390, height: 844 });
    await expect(loans.backToLoanListButton).toHaveCount(0);
    await loans.addLoan({
      label: "Second mortgage",
      principal: "100000",
      annualInterestRate: "5",
      termYears: "5",
      paymentAmount: "2000",
      paymentFrequency: "monthly",
      currencyCode: "NOK",
    });
    const switchLoan = loans.section.getByRole("combobox", { name: "Switch loan", exact: true });
    await expect(switchLoan).toBeVisible();
    await switchLoan.focus();
    await window.keyboard.press("Home");
    await expect(switchLoan).toBeFocused();
    await expect(loans.loan("Keyboard mortgage")).toBeVisible();
  });

  test("Data Safety backup, export, and restore expose keyboard actions and text outcomes", async ({
    appShell,
    databasePath,
    recovery,
    window,
  }) => {
    const backupPath = join(dirname(databasePath), "keyboard-backup.json");
    const exportPath = join(dirname(databasePath), "keyboard-export.csv");
    const loanExportPath = join(dirname(databasePath), "keyboard-loan-history.json");
    const snapshotPath = join(dirname(databasePath), "keyboard-restore.json");
    const snapshot = buildBackupSnapshot({
      household: {
        id: "keyboard-restore-household",
        name: "Keyboard Restore Household",
        createdAtIso: "2026-01-01T00:00:00Z",
      },
      accounts: [
        {
          id: "keyboard-restore-account",
          householdId: "keyboard-restore-household",
          name: "Everyday account",
          currencyCode: "NOK",
        },
      ],
      transactions: [],
      importJobs: [],
      monthlyCategoryTargets: [],
      createdAtIso: "2026-09-30T12:15:00.000Z",
    });
    writeFileSync(snapshotPath, JSON.stringify(snapshot), "utf8");

    await appShell.destination("Household").focus();
    await window.keyboard.press("Enter");
    await window.keyboard.press("Tab");
    const householdTools = window.getByRole("navigation", { name: "Household tools" });
    const propertiesTab = householdTools.getByRole("button", { name: "Properties" });
    await expect(propertiesTab).toBeFocused();
    await window.keyboard.press("Tab");
    await expect(householdTools.getByRole("button", { name: "Loans" })).toBeFocused();
    await window.keyboard.press("Tab");
    await expect(householdTools.getByRole("button", { name: "Investments" })).toBeFocused();
    await window.keyboard.press("Tab");
    await expect(householdTools.getByRole("button", { name: "Settings" })).toBeFocused();
    await window.keyboard.press("Tab");
    const dataSafetyTab = householdTools.getByRole("button", { name: "Data safety" });
    await expect(dataSafetyTab).toBeFocused();
    await window.keyboard.press("Enter");
    await expect(window.getByRole("region", { name: "Property registry" })).toHaveCount(0);
    await expect(window.getByRole("region", { name: "Loan registry" })).toHaveCount(0);
    await window.keyboard.press("Tab");
    await expect(recovery.backupPathInput).toBeFocused();
    await recovery.backupPathInput.fill(backupPath);
    await window.keyboard.press("Tab");
    await expect(recovery.backupBrowseButton).toBeFocused();
    await window.keyboard.press("Tab");
    await expect(recovery.backupCreateButton).toBeFocused();
    await window.keyboard.press("Enter");
    await expect(recovery.backupSuccess).toContainText(backupPath);

    await window.keyboard.press("Tab");
    await expect(recovery.exportPathInput).toBeFocused();
    await recovery.exportPathInput.fill(exportPath);
    await window.keyboard.press("Tab");
    await expect(recovery.browseButton).toBeFocused();
    await window.keyboard.press("Tab");
    await expect(recovery.exportButton).toBeFocused();
    await window.keyboard.press("Enter");
    await expect(recovery.exportSuccess).toContainText(exportPath);

    const loanExport = window.getByRole("region", { name: "Loan and mortgage history export" });
    await window.keyboard.press("Tab");
    const loanExportPathInput = loanExport.getByLabel("Destination path");
    await expect(loanExportPathInput).toBeFocused();
    await loanExportPathInput.fill(loanExportPath);
    await window.keyboard.press("Tab");
    await expect(loanExport.getByRole("button", { name: "Choose destination" })).toBeFocused();
    await window.keyboard.press("Tab");
    await expect(loanExport.getByRole("button", { name: "Export loan history JSON" })).toBeFocused();
    await window.keyboard.press("Enter");
    await expect(loanExport.getByRole("status")).toContainText(loanExportPath);
    await window.keyboard.press("Tab");
    await expect(recovery.recentSnapshotsSummary).toBeFocused();
    await window.keyboard.press("Tab");
    await expect(recovery.restorePathInput).toBeFocused();
    await recovery.restorePathInput.fill(snapshotPath);
    await window.keyboard.press("Tab");
    await expect(recovery.chooseSnapshotButton).toBeFocused();
    await window.keyboard.press("Tab");
    await expect(recovery.reviewSnapshotButton).toBeFocused();
    await window.keyboard.press("Enter");
    await expect(recovery.snapshotReviewSuccess).toBeVisible();
    await window.keyboard.press("Tab");
    await expect(recovery.restoreButton).toBeFocused();
    window.once("dialog", async (dialog) => await dialog.accept());
    await window.keyboard.press("Enter");
    await expect(recovery.restoreSuccess).toContainText("Restore complete.");
  });
});
