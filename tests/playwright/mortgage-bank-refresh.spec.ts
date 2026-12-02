import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test, expect } from "./fixtures/electron.js";
import { LoanRegistryPage } from "./pom/LoanRegistryPage.js";

test("refresh preview compares changed periods and requires an explicit continuity decision", async ({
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
  const changedSchedulePath = join(dirname(databasePath), "changed-mortgage-schedule.html");
  const changedSchedule = readFileSync(schedulePath, "utf8")
    .replace("1 000,00</td><td>90,00", "1 100,00</td><td>90,00")
    .replace("1 100,00</td><td>99 000,00", "1 200,00</td><td>98 900,00")
    .replace("1 000,00</td><td>89,00", "900,00</td><td>89,00")
    .replace("1 099,00</td><td>98 000,00", "999,00</td><td>98 000,00");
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

  await setMortgageFiles([detailsPath, schedulePath]);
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

  await setMortgageFiles([detailsPath, changedSchedulePath]);
  const refreshPreview = await importMortgageFiles();
  const comparison = refreshPreview.getByRole("region", {
    name: "Mortgage refresh comparison",
    exact: true,
  });
  await expect(comparison).toContainText("2026-11");
  await expect(comparison).toContainText("Changed");
  const acceptButton = refreshPreview.getByRole("button", {
    name: "Accept mortgage evidence",
    exact: true,
  });
  await expect(acceptButton).toBeDisabled();
  await refreshPreview.getByRole("radio", {
    name: "Same loan refresh",
    exact: true,
  }).check();
  await expect(acceptButton).toBeEnabled();
  await acceptButton.click();
  await expect(refreshPreview).toBeHidden();
  const history = loans.loan("Refresh mortgage");
  await history.getByText("Imported mortgage evidence", { exact: true }).click();
  await expect(history.getByRole("listitem").filter({ hasText: /^Version 1/ })).toBeVisible();
  await expect(history.getByRole("listitem").filter({ hasText: /^Version 2/ })).toBeVisible();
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
    await preview.getByRole("button", { name: "Accept mortgage evidence", exact: true }).click();
    await expect(preview).toBeHidden();
  }
  await loans.selectLoan("First mortgage");
  await expect(loans.loan("First mortgage").getByRole("button", {
    name: "Review mortgage evidence undo",
    exact: true,
  })).toBeVisible();
});

test("older evidence remains separate from the active dated plan", async ({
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
        name: "Same loan refresh",
        exact: true,
      })).toBeDisabled();
      await preview.getByRole("radio", {
        name: "Start a new evidence baseline",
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
});

test("loan change corrections stay visible and invalidate only affected evidence periods after reload", async ({
  appShell,
  electronApp,
  window,
}) => {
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
  await changeForm.getByLabel("Annual interest rate (%)", { exact: true }).fill("5.25");
  await changeForm.getByRole("button", { name: "Save loan change", exact: true }).click();

  await expect(changePanel).toContainText("Rate change 5.25% effective 2026-12-01");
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
  await correctionForm.getByLabel("Annual interest rate (%)", { exact: true }).fill("5");
  await correctionForm.getByRole("button", {
    name: "Append correction",
    exact: true,
  }).click();

  await expect(changePanel).toContainText("Rate change 5.25% effective 2026-12-01");
  await expect(changePanel).toContainText("Rate change 5% effective 2026-11-15");
  await expect(loan).toContainText("Review needed for periods: 2026-11, 2026-12");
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
  await repeatPreview.getByRole("radio", { name: "Same loan refresh", exact: true }).check();
  await repeatPreview.getByRole("button", {
    name: "Accept mortgage evidence",
    exact: true,
  }).click();
  await expect(repeatPreview).toBeHidden();
  await expect(loan).toContainText("Review needed for periods: 2026-11, 2026-12");
  await window.reload();
  await appShell.openWorkspace("Loans");
  await loans.selectLoan("Change history mortgage");
  const reloadedLoan = loans.loan("Change history mortgage");
  await expect(reloadedLoan.getByRole("region", {
    name: "Real-world loan changes for Change history mortgage",
    exact: true,
  })).toContainText("Rate change 5.25% effective 2026-12-01");
  await expect(reloadedLoan).toContainText("Review needed for periods: 2026-11, 2026-12");
  await reloadedLoan.getByRole("button", {
    name: "Review mortgage evidence undo",
    exact: true,
  }).click();
  const undoReview = reloadedLoan.getByRole("region", { name: "Mortgage evidence undo review" });
  await expect(undoReview).toContainText("Later loan change effective 2026-11-15");
  await expect(undoReview.getByRole("button", {
    name: "Confirm mortgage evidence undo",
    exact: true,
  })).toBeDisabled();
});

test("undo review refreshes after a later balance entry and preserves the loan", async ({
  appShell,
  electronApp,
  window,
}) => {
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

  await loan.getByRole("button", {
    name: "Review mortgage evidence undo",
    exact: true,
  }).click();
  const undoReview = loan.getByRole("region", {
    name: "Mortgage evidence undo review",
    exact: true,
  });
  await expect(undoReview).toContainText("No prior accepted evidence version will be selected");
  await loans.addBalance("Undo review mortgage", {
    effectiveDate: "2026-11-21",
    amount: "99000",
  });
  await undoReview.getByRole("button", {
    name: "Confirm mortgage evidence undo",
    exact: true,
  }).click();
  await expect(undoReview.getByRole("alert")).toContainText("changed after undo preview");
  await undoReview.getByRole("button", {
    name: "Cancel undo review",
    exact: true,
  }).click();

  await loan.getByRole("button", {
    name: "Review mortgage evidence undo",
    exact: true,
  }).click();
  const refreshedUndoReview = loan.getByRole("region", {
    name: "Mortgage evidence undo review",
    exact: true,
  });
  await expect(refreshedUndoReview).toContainText("1 actual balance entry will remain unchanged");
  await expect(refreshedUndoReview).toContainText(
    "Only the active bank-evidence selection changes."
  );
  await expect(refreshedUndoReview).toContainText(
    "Booked transactions, account checkpoints, actual balances and loan-change history remain unchanged."
  );
  await expect(refreshedUndoReview).toContainText(
    "No payment-matching dependencies are registered in this version."
  );
  await refreshedUndoReview.getByRole("button", {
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
    globalThis as typeof globalThis & {
      budgetApi: import("../../src/renderer/preload.js").BudgetApi
    }
  ).budgetApi.mortgageImport.listEvidenceSummaries());
  expect(evidence).toHaveLength(1);
});
