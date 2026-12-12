import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, expect } from "./fixtures/electron.js";
import { LoanRegistryPage } from "./pom/LoanRegistryPage.js";
import type { BudgetApi } from "../../src/renderer/preload.js";
import { createSyntheticPdfWithText } from "../helpers/createSyntheticPdf.js";

function getRecord(value: unknown, name: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`Expected ${name} to be an object.`);
  }
  return value as Record<string, unknown>;
}

test("stores the local mortgage identity key using Electron safe storage", async ({
  electronApp,
}) => {
  const userDataPath = await electronApp.evaluate(({ app }) => app.getPath("userData"));
  const keyFilePath = join(userDataPath, "mortgage-identity-key.bin");
  expect(existsSync(keyFilePath)).toBe(true);

  const result = await electronApp.evaluate(({ safeStorage }, ciphertextBase64: string) => {
    const ciphertext = Buffer.from(ciphertextBase64, "base64");
    const encodedKey = safeStorage.decryptString(ciphertext);
    const key = Buffer.from(encodedKey, "base64");
    return {
      keyByteLength: key.byteLength,
      encryptedFileContainsPlaintextKey: ciphertext.includes(key),
    };
  }, readFileSync(keyFilePath).toString("base64"));
  expect(result).toEqual({
    keyByteLength: 32,
    encryptedFileContainsPlaintextKey: false,
  });
});

test("loan workflow previews and accepts paired mortgage evidence without changing the loan", async ({
  appShell,
  electronApp,
  window,
}, testInfo) => {
  await window.setViewportSize({ width: 390, height: 844 });
  await window.clock.install({ time: new Date("2026-11-21T12:00:00.000Z") });
  await appShell.openWorkspace("Loans");
  const loans = new LoanRegistryPage(window);
  await loans.addLoan({
    label: "Rogaland mortgage",
    principal: "3000000",
    annualInterestRate: "5",
    termYears: "25",
    paymentAmount: "17500",
    paymentFrequency: "monthly",
    currencyCode: "NOK",
  });

  const schedulePath = testInfo.outputPath("schedule-with-due-dates.html");
  const schedule = readFileSync(join(
    process.cwd(), "tests", "fixtures", "synthetic", "rogaland-2026-11-mortgage-schedule.html"
  ), "utf8")
    .replace("<th>Termin</th>", "<th>Termin</th><th>Forfallsdato</th>")
    .replace("<td>November 2026</td>", "<td>November 2026</td><td>29.11.2026</td>")
    .replace("<td>Desember 2026</td>", "<td>Desember 2026</td><td>29.12.2026</td>");
  writeFileSync(schedulePath, schedule, "utf8");
  const filePaths = [
    join(process.cwd(), "tests", "fixtures", "synthetic", "rogaland-2026-11-mortgage-details-dated.html"),
    schedulePath,
  ];
  await electronApp.evaluate((_, paths: string[]) => {
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify(paths);
  }, filePaths);

  const loan = loans.loan("Rogaland mortgage");
  await expect(loan.getByRole("button", {
    name: "Import mortgage evidence",
    exact: true,
  })).toBeVisible();
  await loan.getByRole("button", {
    name: "Import mortgage evidence",
    exact: true,
  }).click();

  const importPanel = window.getByRole("region", {
    name: "Mortgage evidence import for Rogaland mortgage",
    exact: true,
  });
  const preview = window.getByRole("region", {
    name: "Mortgage evidence preview for Rogaland mortgage",
    exact: true,
  });
  await expect(importPanel.getByText(
    "Choose a loan-details PDF or HTML page, a repayment-plan HTML page, or both. One supported file can be reviewed as partial evidence.",
    { exact: true }
  )).toBeVisible();
  const chooseFilesButton = importPanel.getByRole("button", {
    name: "Choose mortgage files",
    exact: true,
  });
  await expect(chooseFilesButton).toBeEnabled();
  await chooseFilesButton.click();
  await expect(preview).toBeVisible();
  const currentCheckpoint = preview.getByRole("group", {
    name: "Current month source checkpoint",
    exact: true,
  });
  const currentCheckpointSummary = currentCheckpoint.getByRole("button", {
    name: /Current month source checkpoint/,
  });
  await expect(currentCheckpointSummary).toContainText("November 2026");
  await expect(currentCheckpointSummary).toContainText("1 100,00");
  await expect(currentCheckpointSummary).toContainText("99 000,00");
  await expect(currentCheckpoint.getByText("Principal", { exact: true })).toBeHidden();
  await currentCheckpointSummary.click();
  await expect(currentCheckpoint.getByText("Principal", { exact: true })).toBeVisible();
  await expect(currentCheckpoint).toContainText("November 2026");
  await expect(currentCheckpoint).toContainText("1 100,00");
  await expect(currentCheckpoint).toContainText("1 000,00");
  await expect(currentCheckpoint).toContainText("90,00");
  await expect(currentCheckpoint).toContainText("10,00");
  await expect(currentCheckpoint).toContainText("99 000,00");
  const showCurrentSource = currentCheckpoint.getByText("Show in source", { exact: true });
  await showCurrentSource.focus();
  await window.keyboard.press("Enter");
  const currentSourceExcerpt = currentCheckpoint.getByRole("group", {
    name: "Original source excerpt around November 2026",
    exact: true,
  });
  await expect(currentSourceExcerpt).toBeVisible();
  await expect(currentSourceExcerpt).toContainText("Source year grouping: 2026");
  await expect(currentSourceExcerpt).toContainText("Termin");
  await expect(currentSourceExcerpt).toContainText("Forfallsdato");
  await expect(currentSourceExcerpt).toContainText("29.11.2026");
  await expect(currentSourceExcerpt).toContainText("November 2026");
  await expect(currentSourceExcerpt).toContainText("Desember 2026");
  await expect(currentSourceExcerpt.getByText(/^Source row/)).toHaveCount(2);
  await expect(currentSourceExcerpt).toContainText("Restgjeld");
  await expect(currentSourceExcerpt).toContainText("99 000,00");
  await expect(currentSourceExcerpt).not.toContainText("loan-123");
  await expect(currentSourceExcerpt.getByRole("link")).toHaveCount(0);
  const nextCheckpoint = preview.getByRole("group", {
    name: "Next month source checkpoint",
    exact: true,
  });
  await expect(nextCheckpoint).toContainText("Desember 2026");
  await expect(nextCheckpoint).toContainText("1 099,00");
  const yearEndCheckpoint = preview.getByRole("group", {
    name: "First year-end source checkpoint",
    exact: true,
  });
  const yearEndSummary = yearEndCheckpoint.getByRole("button", {
    name: /First year-end source checkpoint/,
  });
  await expect(yearEndSummary).toContainText("Desember 2026");
  await expect(yearEndSummary).toContainText("98 000,00");
  await expect(yearEndSummary).toContainText(
    "Monthly detail covers 2 of 12 months; no full-year monthly sum is available for comparison."
  );
  const finalCheckpoint = preview.getByRole("group", {
    name: "Final available source checkpoint",
    exact: true,
  });
  await expect(finalCheckpoint).toContainText("Desember 2026");
  await expect(finalCheckpoint).toContainText("1 099,00");
  await expect(finalCheckpoint).toContainText("98 000,00");
  await expect(finalCheckpoint).toContainText("Nedbetalt dato");
  await expect(finalCheckpoint).toContainText("15.12.2050");
  await expect(preview).toContainText(
    "Payoff-date comparison is unverified: the available evidence does not establish a comparable monthly closing balance."
  );
  await expect(preview).toContainText("****-123");
  await expect(preview).not.toContainText("loan-123");
  await expect(preview).toContainText(
    "Acceptance saves bank figures as evidence; manual loan terms and actual balances remain unchanged."
  );
  await expect(preview).toContainText("Source date: 2026-11-21");
  await expect(preview).toContainText("Attachment confirmation required");
  const confirmAttachmentButton = preview.getByRole("button", {
    name: "Confirm attachment to Rogaland mortgage",
    exact: true,
  });
  await window.clock.setFixedTime(new Date("2027-01-21T12:00:00.000Z"));
  await confirmAttachmentButton.focus();
  await window.keyboard.press("Enter");
  const attachmentConfirmationStatus = preview.getByText(
    "You confirmed this evidence belongs to the selected loan.",
    { exact: true }
  );
  await expect(attachmentConfirmationStatus).toBeFocused();
  await expect(yearEndCheckpoint).toContainText("Desember 2026");
  await expect(preview).toContainText("Source comparison with saved loan terms");
  await expect(preview).toContainText("Opprinnelig lånebeløp");
  const reviewActions = preview.getByRole("group", {
    name: "Mortgage evidence review actions",
    exact: true,
  });
  await preview.getByRole("link", {
    name: "Jump to review actions",
    exact: true,
  }).click();
  await expect(reviewActions).toBeFocused();
  await window.setViewportSize({ width: 1280, height: 800 });
  await electronApp.evaluate(({ BrowserWindow }) => {
    const mainWindow = BrowserWindow.getAllWindows()[0];
    if (mainWindow === undefined) throw new Error("Expected an Electron window.");
    mainWindow.webContents.setZoomFactor(2);
  });
  await expect.poll(() => window.evaluate(() => (
    document.documentElement.scrollWidth > document.documentElement.clientWidth
  ))).toBe(false);
  await expect(preview.getByRole("group", {
    name: "Current month source checkpoint",
    exact: true,
  })).toBeVisible();
  await electronApp.evaluate(({ BrowserWindow }) => {
    const mainWindow = BrowserWindow.getAllWindows()[0];
    if (mainWindow === undefined) throw new Error("Expected an Electron window.");
    mainWindow.webContents.setZoomFactor(1);
  });
  await window.setViewportSize({ width: 390, height: 844 });
  const acceptButton = preview.getByRole("button", {
    name: "Accept mortgage evidence",
    exact: true,
  });
  await expect(acceptButton).toBeDisabled();
  const differenceAcknowledgement = preview.getByRole("checkbox", {
    name: "I reviewed the source differences. Saved loan terms and actual balances remain unchanged.",
    exact: true,
  });
  await differenceAcknowledgement.focus();
  await window.keyboard.press("Space");
  await expect(differenceAcknowledgement).toBeChecked();
  await expect(acceptButton).toBeEnabled();
  await acceptButton.focus();
  await window.keyboard.press("Enter");
  await expect(importPanel.getByText(
    "Evidence version 1 saved. No actual balance was inferred.",
    { exact: true }
  )).toBeVisible();
  await loan.getByText("Imported mortgage evidence", { exact: true }).click();
  await expect(loan).toContainText("1 source difference acknowledged");
  await window.reload();
  await appShell.openWorkspace("Loans");
  await loans.selectLoan("Rogaland mortgage");
  const reloadedLoan = loans.loan("Rogaland mortgage");
  await reloadedLoan.getByText("Imported mortgage evidence", { exact: true }).click();
  await expect(reloadedLoan).toContainText("1 source difference acknowledged");

  await electronApp.evaluate((_, paths: string[]) => {
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify(paths);
  }, [...filePaths].reverse());
  await reloadedLoan.getByRole("button", {
    name: "Import mortgage evidence",
    exact: true,
  }).click();
  await window.getByRole("region", {
    name: "Mortgage evidence import for Rogaland mortgage",
    exact: true,
  }).getByRole("button", {
    name: "Choose mortgage files",
    exact: true,
  }).click();
  const replayPreview = window.getByRole("region", {
    name: "Mortgage evidence preview for Rogaland mortgage",
    exact: true,
  });
  await expect(replayPreview).toContainText("Paired evidence checks passed.");
  const replayAcceptButton = replayPreview.getByRole("button", {
    name: "Accept mortgage evidence",
    exact: true,
  });
  await expect(replayAcceptButton).toBeDisabled();
  await replayPreview.getByRole("checkbox", {
    name: "I reviewed the source differences. Saved loan terms and actual balances remain unchanged.",
    exact: true,
  }).check();
  await replayPreview.getByRole("radio", {
    name: "Same loan refresh",
    exact: true,
  }).check();
  await replayAcceptButton.click();
  await expect(replayPreview).toBeHidden();
  await expect(reloadedLoan.getByRole("region", {
    name: "Mortgage evidence import for Rogaland mortgage",
    exact: true,
  }).getByRole("status")).toContainText(
    "Evidence was already accepted. No new version was created."
  );

  const evidence = await window.evaluate(() => (
    globalThis as typeof globalThis & { budgetApi: BudgetApi }
  ).budgetApi.mortgageImport.listEvidenceSummaries());
  expect(evidence.map((version) => version.versionNumber)).toEqual([1]);
  expect(evidence).toMatchObject([
    {
      loanId: expect.any(String),
      sourceAsOfDateIso: "2026-11-21",
      documentRoles: ["details", "schedule"],
      termDifferenceCount: 1,
      termDifferencesAcknowledged: true,
      scheduleValidationStatus: "valid",
    },
  ]);

  const persistedLoans = await window.evaluate(() => (
    globalThis as typeof globalThis & { budgetApi: BudgetApi }
  ).budgetApi.loanRegistry.list());
  expect(persistedLoans).toMatchObject([{
    label: "Rogaland mortgage",
    principalMinor: 300_000_000,
    annualInterestRateBasisPoints: 500,
    balances: [],
  }]);
  expect(await window.evaluate(() => (
    document.documentElement.scrollWidth > document.documentElement.clientWidth
  ))).toBe(false);
});

test("requires review when the payoff month has a nonzero projected balance", async ({
  appShell,
  electronApp,
  window,
}, testInfo) => {
  await appShell.openWorkspace("Loans");
  const loans = new LoanRegistryPage(window);
  await loans.addLoan({
    label: "Payoff review",
    principal: "100000",
    annualInterestRate: "5",
    termYears: "25",
    paymentAmount: "1100",
    paymentFrequency: "monthly",
    currencyCode: "NOK",
  });
  const fixtureDirectory = join(process.cwd(), "tests", "fixtures", "synthetic");
  const detailsPath = testInfo.outputPath("payoff-review-details.html");
  writeFileSync(detailsPath, readFileSync(
    join(fixtureDirectory, "rogaland-2026-11-mortgage-details-dated.html"),
    "utf8"
  ).replace("15.12.2050", "15.12.2026"), "utf8");
  await electronApp.evaluate((_, paths: string[]) => {
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify(paths);
  }, [detailsPath, join(fixtureDirectory, "rogaland-2026-11-mortgage-schedule.html")]);

  const loan = loans.loan("Payoff review");
  await loan.getByRole("button", { name: "Import mortgage evidence", exact: true }).click();
  const panel = window.getByRole("region", {
    name: "Mortgage evidence import for Payoff review",
    exact: true,
  });
  await panel.getByRole("button", { name: "Choose mortgage files", exact: true }).click();
  const preview = window.getByRole("region", {
    name: "Mortgage evidence preview for Payoff review",
    exact: true,
  });
  await preview.getByRole("button", {
    name: "Confirm attachment to Payoff review",
    exact: true,
  }).click();
  await expect(preview).toContainText(
    "The projected closing balance in the bank-stated payoff month is nonzero. Review the source evidence before accepting."
  );
  const accept = preview.getByRole("button", { name: "Accept mortgage evidence", exact: true });
  await expect(accept).toBeDisabled();
  await preview.getByRole("checkbox", {
    name: "Accept only the listed validated periods and details; excluded or missing periods remain unknown.",
    exact: true,
  }).check();
  await expect(accept).toBeEnabled();
  await accept.click();
  await expect(panel).toContainText("Evidence version 1 saved. No actual balance was inferred.");
});

test("requires disclosure before confirming an identity check from another installation", async ({
  appShell,
  databasePath,
  electronApp,
  window,
}) => {
  await window.clock.install({ time: new Date("2026-11-21T12:00:00.000Z") });
  await window.setViewportSize({ width: 390, height: 844 });
  await appShell.openWorkspace("Loans");
  const loans = new LoanRegistryPage(window);
  await loans.addLoan({
    label: "Rogaland mortgage",
    principal: "3000000",
    annualInterestRate: "5",
    termYears: "25",
    paymentAmount: "17500",
    paymentFrequency: "monthly",
    currencyCode: "NOK",
  });

  const filePaths = [
    join(process.cwd(), "tests", "fixtures", "synthetic", "rogaland-2026-11-mortgage-details-dated.html"),
    join(process.cwd(), "tests", "fixtures", "synthetic", "rogaland-2026-11-mortgage-schedule.html"),
  ];
  await electronApp.evaluate((_, paths: string[]) => {
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify(paths);
  }, filePaths);

  const loan = loans.loan("Rogaland mortgage");
  const openImport = loan.getByRole("button", {
    name: "Import mortgage evidence",
    exact: true,
  });
  await openImport.click();
  const importPanel = window.getByRole("region", {
    name: "Mortgage evidence import for Rogaland mortgage",
    exact: true,
  });
  await importPanel.getByRole("button", {
    name: "Choose mortgage files",
    exact: true,
  }).click();
  let preview = window.getByRole("region", {
    name: "Mortgage evidence preview for Rogaland mortgage",
    exact: true,
  });
  await preview.getByRole("button", {
    name: "Confirm attachment to Rogaland mortgage",
    exact: true,
  }).click();
  await preview.getByRole("checkbox", {
    name: "I reviewed the source differences. Saved loan terms and actual balances remain unchanged.",
    exact: true,
  }).check();
  await preview.getByRole("button", {
    name: "Accept mortgage evidence",
    exact: true,
  }).click();
  await expect(loan).toContainText("Evidence version 1 saved.");

  const identityDatabase = new DatabaseSync(databasePath);
  try {
    const row = identityDatabase.prepare(`
      SELECT id, documents_json FROM mortgage_evidence_versions
      ORDER BY version_number DESC LIMIT 1
    `).get() as { id: string; documents_json: string };
    const documents: unknown = JSON.parse(row.documents_json);
    if (!Array.isArray(documents)) throw new Error("Expected mortgage evidence documents.");
    for (const document of documents) {
      const evidenceDocument = getRecord(document, "mortgage evidence document");
      const identityFingerprint = getRecord(
        evidenceDocument["identityFingerprint"],
        "mortgage identity fingerprint"
      );
      const currentKeyId = identityFingerprint["keyId"];
      if (typeof currentKeyId !== "string") {
        throw new Error("Expected a mortgage identity fingerprint.");
      }
      identityFingerprint["keyId"] = currentKeyId === "0000000000000000"
        ? "1111111111111111"
        : "0000000000000000";
    }
    identityDatabase.prepare(
      "UPDATE mortgage_evidence_versions SET documents_json = ? WHERE id = ?"
    ).run(JSON.stringify(documents), row.id);
  } finally {
    identityDatabase.close();
  }

  await electronApp.evaluate((_, paths: string[]) => {
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify(paths);
  }, filePaths);
  await importPanel.getByRole("button", {
    name: "Choose mortgage files",
    exact: true,
  }).click();
  preview = window.getByRole("region", {
    name: "Mortgage evidence preview for Rogaland mortgage",
    exact: true,
  });

  const identityCheckResults = preview.getByRole("region", {
    name: "Mortgage identity check results",
    exact: true,
  });
  await expect(identityCheckResults).toContainText(
    "Source pages: references and currency match."
  );
  await expect(identityCheckResults).toContainText(
    "Saved loan reference: not checked; this evidence uses another installation's identity key."
  );
  await expect(preview).toContainText("Schedule consistency: valid.");
  await expect(preview).not.toContainText("loan-123");

  const revealReferences = preview.getByRole("button", {
    name: "Reveal source loan references",
    exact: true,
  });
  const confirmUnavailableIdentity = preview.getByRole("button", {
    name: "I understand; confirm attachment to Rogaland mortgage",
    exact: true,
  });
  await expect(confirmUnavailableIdentity).toBeDisabled();
  await revealReferences.focus();
  await window.keyboard.press("Enter");
  const revealedReferences = preview.getByRole("region", {
    name: "Revealed source loan references",
    exact: true,
  });
  await expect(revealedReferences).toBeFocused();
  await expect(revealedReferences).toContainText("Loan details: loan-123");
  await expect(revealedReferences).toContainText("Repayment plan: loan-123");
  expect(await window.evaluate(() => (
    document.documentElement.scrollWidth > document.documentElement.clientWidth
  ))).toBe(false);
  const identityAcknowledgement = preview.getByRole("checkbox", {
    name: "I reviewed these references and understand that the saved loan identity could not be verified.",
    exact: true,
  });
  await expect(confirmUnavailableIdentity).toBeDisabled();
  await identityAcknowledgement.focus();
  await window.keyboard.press("Space");
  await expect(confirmUnavailableIdentity).toBeEnabled();
  await confirmUnavailableIdentity.focus();
  await window.keyboard.press("Enter");
  await expect(preview.getByText(
    "You confirmed this evidence belongs to the selected loan; its saved identity could not be checked.",
    { exact: true }
  )).toBeFocused();
  await expect(identityCheckResults).toContainText(
    "Saved loan reference: not checked; this evidence uses another installation's identity key."
  );

  await preview.getByRole("checkbox", {
    name: "I reviewed the source differences. Saved loan terms and actual balances remain unchanged.",
    exact: true,
  }).check();
  await expect(preview.getByRole("radio", {
    name: "Same loan refresh",
    exact: true,
  })).toBeDisabled();
  await preview.getByRole("radio", {
    name: "Start a new evidence baseline",
    exact: true,
  }).check();
  await preview.getByRole("button", {
    name: "Accept mortgage evidence",
    exact: true,
  }).click();
  await expect(loan).toContainText("Evidence version 2 saved.");
  const evidence = await window.evaluate(() => (
    globalThis as typeof globalThis & { budgetApi: BudgetApi }
  ).budgetApi.mortgageImport.listEvidenceSummaries());
  expect(evidence[1]?.attachment).toMatchObject({
    status: "confirmed",
    identityCheck: "unavailable",
  });
});

test("shows full-year monthly sums beside the annual mortgage summary", async ({
  appShell,
  electronApp,
  window,
}) => {
  await window.clock.install({ time: new Date("2027-01-21T12:00:00.000Z") });
  await appShell.openWorkspace("Loans");
  const loans = new LoanRegistryPage(window);
  await loans.addLoan({
    label: "Rogaland mortgage",
    principal: "100000",
    annualInterestRate: "5",
    termYears: "25",
    paymentAmount: "1000",
    paymentFrequency: "monthly",
    currencyCode: "NOK",
  });
  const filePaths = [
    join(process.cwd(), "tests", "fixtures", "synthetic", "rogaland-2026-full-year-mortgage-schedule.html"),
  ];
  await electronApp.evaluate((_, paths: string[]) => {
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify(paths);
  }, filePaths);

  const loan = loans.loan("Rogaland mortgage");
  await loan.getByRole("button", { name: "Import mortgage evidence", exact: true }).click();
  const importPanel = window.getByRole("region", {
    name: "Mortgage evidence import for Rogaland mortgage",
    exact: true,
  });
  await importPanel.getByRole("button", {
    name: "Choose mortgage files",
    exact: true,
  }).click();

  const preview = window.getByRole("region", {
    name: "Mortgage evidence preview for Rogaland mortgage",
    exact: true,
  });
  const yearEndCheckpoint = preview.getByRole("group", {
    name: "First year-end source checkpoint",
    exact: true,
  });
  const yearEndSummary = yearEndCheckpoint.getByRole("button", {
    name: /First year-end source checkpoint/,
  });
  await expect(yearEndSummary).toContainText("Source period: 2026");
  await expect(yearEndSummary).toContainText("annual");
  await expect(yearEndSummary).toContainText("2 400,00");
  const monthlySums = yearEndCheckpoint.getByRole("group", {
    name: "Full-year monthly sums",
    exact: true,
  });
  await expect(monthlySums).toBeHidden();
  await yearEndSummary.click();
  await expect(monthlySums).toBeVisible();
  await expect(monthlySums).toContainText("Payment sum");
  await expect(monthlySums).toContainText("Principal sum");
  await expect(monthlySums).toContainText("2 400,00");
  await expect(monthlySums).toContainText("1 200,00");
  await expect(monthlySums).toContainText("December projected closing balance");
  await expect(monthlySums).toContainText("998 800,00");
});

test("uses saved currency only after confirming the sanitized Rogaland bank layout", async ({
  appShell,
  electronApp,
  window,
}) => {
  await window.clock.install({ time: new Date("2026-11-21T12:00:00.000Z") });
  await appShell.openWorkspace("Loans");
  const loans = new LoanRegistryPage(window);
  await loans.addLoan({
    label: "Rogaland mortgage",
    principal: "100000",
    annualInterestRate: "5",
    termYears: "25",
    paymentAmount: "1000",
    paymentFrequency: "monthly",
    currencyCode: "NOK",
  });
  const filePaths = [
    join(process.cwd(), "tests", "fixtures", "synthetic", "rogaland-2026-11-mortgage-details-bank-layout.html"),
    join(process.cwd(), "tests", "fixtures", "synthetic", "rogaland-2026-11-mortgage-schedule-bank-layout.html"),
  ];
  await electronApp.evaluate((_, paths: string[]) => {
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify(paths);
  }, filePaths);

  const loan = loans.loan("Rogaland mortgage");
  await loan.getByRole("button", { name: "Import mortgage evidence", exact: true }).click();
  const importPanel = window.getByRole("region", {
    name: "Mortgage evidence import for Rogaland mortgage",
    exact: true,
  });
  await importPanel.getByRole("button", {
    name: "Choose mortgage files",
    exact: true,
  }).click();
  const preview = window.getByRole("region", {
    name: "Mortgage evidence preview for Rogaland mortgage",
    exact: true,
  });
  const details = preview.getByRole("group", { name: "Loan details evidence", exact: true });

  await expect(preview).toContainText("Attachment confirmation required.");
  await expect(details).toContainText("Not identified");
  await expect(preview).not.toContainText("Matches saved value.");
  await preview.getByRole("button", {
    name: "Confirm attachment to Rogaland mortgage using NOK",
    exact: true,
  }).click();

  await expect(details).toContainText("NOK (saved loan currency)");
  await expect(preview).toContainText("Matches saved value.");
  const schedule = preview.getByRole("group", {
    name: "Repayment schedule evidence",
    exact: true,
  });
  await expect(schedule).toContainText(/Schedule rows\s*3/);
  await expect(preview.getByRole("group", {
    name: "Current month source checkpoint",
    exact: true,
  })).toContainText("November 2026");
  await expect(preview.getByRole("group", {
    name: "First year-end source checkpoint",
    exact: true,
  })).toContainText(
    "Monthly detail covers 2 of 12 months; partial coverage is not comparable to the annual summary."
  );
  await expect(preview).toContainText("Source date not identified.");

  const partialAcceptance = preview.getByRole("checkbox", {
    name: "Accept only the listed validated periods and details; excluded or missing periods remain unknown.",
    exact: true,
  });
  await partialAcceptance.check();
  await preview.getByRole("button", {
    name: "Accept mortgage evidence",
    exact: true,
  }).click();
  await expect(importPanel.getByRole("status").filter({ hasText: "Evidence version 1 saved." }))
    .toBeVisible();
});

test("shows and requires review of an unsupported source loan type", async ({
  appShell,
  electronApp,
  window,
}) => {
  await appShell.openWorkspace("Loans");
  const loans = new LoanRegistryPage(window);
  await loans.addLoan({
    label: "Rogaland mortgage",
    principal: "100000",
    annualInterestRate: "5",
    termYears: "25",
    paymentAmount: "1000",
    paymentFrequency: "monthly",
    currencyCode: "NOK",
  });
  const filePaths = [
    join(process.cwd(), "tests", "fixtures", "synthetic", "rogaland-2026-11-mortgage-details-product-type.html"),
    join(process.cwd(), "tests", "fixtures", "synthetic", "rogaland-2026-11-mortgage-schedule.html"),
  ];
  await electronApp.evaluate((_, paths: string[]) => {
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify(paths);
  }, filePaths);

  const loan = loans.loan("Rogaland mortgage");
  await loan.getByRole("button", { name: "Import mortgage evidence", exact: true }).click();
  const importPanel = window.getByRole("region", {
    name: "Mortgage evidence import for Rogaland mortgage",
    exact: true,
  });
  await importPanel.getByRole("button", {
    name: "Choose mortgage files",
    exact: true,
  }).click();
  const preview = window.getByRole("region", {
    name: "Mortgage evidence preview for Rogaland mortgage",
    exact: true,
  });
  await expect(preview).toContainText("Lånetype");
  await expect(preview).toContainText("Rammelån");
  await preview.getByRole("button", {
    name: "Confirm attachment to Rogaland mortgage",
    exact: true,
  }).click();
  await expect(preview).toContainText(
    "Some evidence is partial. Review the available source details before accepting."
  );
  const acceptPartial = preview.getByRole("checkbox", {
    name: "Accept only the listed validated periods and details; excluded or missing periods remain unknown.",
    exact: true,
  });
  const acceptButton = preview.getByRole("button", {
    name: "Accept mortgage evidence",
    exact: true,
  });
  await expect(acceptButton).toBeDisabled();
  await acceptPartial.check();
  await expect(acceptButton).toBeEnabled();
  await acceptButton.click();
  await expect(importPanel.getByRole("status").filter({ hasText: "Evidence version 1 saved." }))
    .toBeVisible();
});

test("adds a loan-details PDF after reviewing a repayment-plan HTML", async ({
  appShell,
  electronApp,
  window,
}, testInfo) => {
  const detailsPath = testInfo.outputPath("loan-details.pdf");
  writeFileSync(detailsPath, createSyntheticPdfWithText([
    "Rogaland Sparebank",
    "Lånedetaljer",
    "Nominell rente",
    "5,25 %",
    "Opprinnelig lånebeløp -100 000,00",
    "Nedbetalt dato August 2051",
  ].join("\n")));
  const schedulePath = join(
    process.cwd(), "tests", "fixtures", "synthetic", "rogaland-2026-11-mortgage-schedule.html"
  );
  await electronApp.evaluate((_, path: string) => {
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify([path]);
  }, schedulePath);
  await appShell.openWorkspace("Loans");
  await window.getByRole("button", { name: "Import loan from file", exact: true }).click();
  const panel = window.getByRole("region", { name: "Import loan from file", exact: true });
  await panel.getByRole("button", { name: "Choose mortgage files", exact: true }).click();
  const setup = panel.getByRole("group", { name: "Name your loan" });
  await setup.getByLabel("Loan label", { exact: true }).fill("Synthetic mortgage");
  await setup.getByLabel("Currency code", { exact: true }).fill("NOK");
  await setup.getByRole("button", { name: "Review imported loan", exact: true }).click();
  const preview = window.getByRole("region", {
    name: "Mortgage evidence preview for Synthetic mortgage", exact: true,
  });
  await expect(preview).toContainText("Loan details: not included");
  await electronApp.evaluate((_, path: string) => {
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify([path]);
  }, detailsPath);
  await preview.getByRole("button", { name: "Add another file", exact: true }).click();
  await expect(preview).toContainText("Loan details: found");
  await expect(preview).toContainText("5,25 %");
  await preview.getByRole("button", { name: "Confirm files for Synthetic mortgage", exact: true }).click();
  await preview.getByRole("checkbox", {
    name: "Import only the verified figures; leave the rest unknown.", exact: true,
  }).check();
  await preview.getByRole("button", { name: "Import loan", exact: true }).click();
  const saved = window.getByRole("region", {
    name: "Bank information for Synthetic mortgage", exact: true,
  });
  await expect(saved).toContainText("5,25 %");
  await expect(saved).toContainText("100 000");
  await expect(saved).toContainText("No actual balance was added");
  const selections = saved.getByRole("group", { name: "Review bank details to save", exact: true });
  await expect(selections).toContainText("Only selected details will be saved");
  await expect(selections.getByRole("button", {
    name: "Save selected loan details", exact: true,
  })).toBeDisabled();
  const principalChoice = selections.getByRole("checkbox", { name: "Original loan amount", exact: true });
  await expect(principalChoice.locator("..")).toContainText("100 000");
  await expect(principalChoice).toHaveAccessibleDescription(/100 000.*saved as a positive amount/);
  await expect(selections.getByRole("checkbox", {
    name: "Nominal interest rate", exact: true,
  })).toHaveAccessibleDescription(/5,25.*not necessarily the original rate/);
  await expect(selections).toContainText("saved as a positive amount");
  await expect(selections).toContainText("not necessarily the original rate");
  await principalChoice.focus();
  await window.keyboard.press("Space");
  await expect(principalChoice).toBeChecked();
  await selections.getByRole("button", { name: "Save selected loan details", exact: true }).click();
  const loanDetails = window.getByRole("region", {
    name: "Saved loan details for Synthetic mortgage", exact: true,
  });
  await expect(loanDetails).toContainText("100 000");
  await expect(loanDetails).toContainText("Nominal interest rate: Not saved");
  await expect(selections.getByRole("checkbox", {
    name: "Original loan amount", exact: true,
  })).toHaveCount(0);
  await selections.getByRole("checkbox", { name: "Nominal interest rate", exact: true }).check();
  await selections.getByRole("button", { name: "Save selected loan details", exact: true }).click();
  await expect(loanDetails).toContainText("5,25");
  const paymentAction = window.getByRole("button", { name: "Review mortgage payments", exact: true });
  const importAction = window.getByRole("button", { name: "Import mortgage evidence", exact: true });
  const paymentBox = await paymentAction.boundingBox();
  const importBox = await importAction.boundingBox();
  if (paymentBox === null || importBox === null) throw new Error("Expected visible loan actions.");
  const horizontalGap = Math.max(importBox.x - (paymentBox.x + paymentBox.width),
    paymentBox.x - (importBox.x + importBox.width));
  const verticalGap = Math.max(importBox.y - (paymentBox.y + paymentBox.height),
    paymentBox.y - (importBox.y + importBox.height));
  expect(Math.max(horizontalGap, verticalGap)).toBeGreaterThanOrEqual(8);
  const actions = window.getByRole("region", { name: "Optional loan actions", exact: true });
  await expect(actions).toContainText("You do not need to use these actions");
  await expect(actions).toContainText("match existing account transactions");
  await expect(actions).toContainText("review another bank file");
  await expect(actions).toContainText("review undoing the imported bank plan");
  await expect(actions.getByRole("button", {
    name: "Review undoing bank import", exact: true,
  })).toBeVisible();
});

test("imports a loan file before asking for setup and creates the loan only on acceptance", async ({
  appShell,
  electronApp,
  window,
}) => {
  await appShell.openWorkspace("Loans");
  const loans = new LoanRegistryPage(window);
  const filePaths = [
    join(process.cwd(), "tests", "fixtures", "synthetic", "rogaland-2026-11-mortgage-details.html"),
    join(process.cwd(), "tests", "fixtures", "synthetic", "rogaland-2026-11-mortgage-schedule.html"),
  ];
  await electronApp.evaluate((_, paths: string[]) => {
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify(paths);
  }, filePaths);

  const importPanel = window.getByRole("region", {
    name: "Import loan from file",
    exact: true,
  });
  await window.getByRole("button", {
    name: "Import loan from file",
    exact: true,
  }).click();
  await expect(importPanel.getByLabel("Loan label", { exact: true })).toHaveCount(0);
  const chooseFilesButton = importPanel.getByRole("button", {
    name: "Choose mortgage files",
    exact: true,
  });
  await expect(chooseFilesButton).toBeEnabled();
  await chooseFilesButton.click();
  const setup = importPanel.getByRole("group", { name: "Name your loan" });
  await expect(setup).toBeVisible();
  await expect(setup.getByLabel("Currency code", { exact: true })).toHaveValue("NOK");
  await setup.getByLabel("Loan label", { exact: true }).fill("s");
  await setup.getByLabel("Currency code", { exact: true }).fill("s");
  await setup.getByRole("button", { name: "Review imported loan", exact: true }).click();
  await expect(setup.getByRole("alert")).toContainText("three-letter currency code");
  await expect(setup.getByLabel("Currency code", { exact: true })).toBeFocused();
  await setup.getByLabel("Loan label", { exact: true }).fill("Rogaland mortgage");
  await setup.getByLabel("Currency code", { exact: true }).fill("NOK");
  await setup.getByRole("button", { name: "Review imported loan", exact: true }).click();

  const preview = window.getByRole("region", {
    name: "Mortgage evidence preview for Rogaland mortgage",
    exact: true,
  });
  await expect(preview.getByRole("heading", {
    name: "Review Rogaland mortgage", exact: true,
  })).toBeVisible();
  const receivedFiles = preview.getByRole("group", { name: "Selected loan files", exact: true });
  await expect(receivedFiles).toContainText("2 files read");
  await expect(receivedFiles).toContainText("Loan details: found");
  await expect(receivedFiles).toContainText("Repayment plan: found");
  await expect(preview.getByRole("group", {
    name: "Loan details evidence", exact: true,
  })).toBeHidden();
  await expect(preview).toContainText("Source date not identified.");
  await expect(preview).toContainText(
    /Import time: \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/
  );
  const importTimeText = await preview.getByText(/Import time:/).textContent();
  const previewImportedAtIso = importTimeText?.match(
    /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/
  )?.[0];
  if (previewImportedAtIso === undefined) throw new Error("Expected an ISO import time in preview.");
  await expect(preview.getByRole("button", { name: "Import loan", exact: true })).toBeDisabled();
  expect(await window.evaluate(() => (
    globalThis as typeof globalThis & { budgetApi: BudgetApi }
  ).budgetApi.loanRegistry.listSourceOnly())).toEqual([]);
  await preview.getByRole("button", {
    name: "Confirm files for Rogaland mortgage",
    exact: true,
  }).click();
  await preview.getByRole("button", { name: "Import loan", exact: true }).click();

  const sourceOnlySection = loans.section.getByRole("region", {
    name: "Imported loans needing details",
    exact: true,
  });

  await expect(sourceOnlySection).toContainText("Rogaland mortgage");
  await expect(sourceOnlySection)
    .toContainText("No actual balance or complete loan terms are recorded.");
  const savedBankInformation = sourceOnlySection.getByRole("region", {
    name: "Bank information for Rogaland mortgage",
    exact: true,
  });
  await expect(savedBankInformation).toContainText("Original loan amount");
  await expect(savedBankInformation).toContainText("100 000");
  await expect(savedBankInformation).toContainText("Nominal interest rate");
  await expect(savedBankInformation).toContainText("Not found in these files");
  const acceptedEvidence = await window.evaluate(() => (
    globalThis as typeof globalThis & { budgetApi: BudgetApi }
  ).budgetApi.mortgageImport.listEvidenceSummaries());
  const acceptedVersion = acceptedEvidence[0];
  if (acceptedVersion === undefined) throw new Error("Expected accepted mortgage evidence.");
  expect(acceptedVersion.importedAtIso).toBe(previewImportedAtIso);
  await sourceOnlySection.getByText("Import history and source dates", { exact: true }).click();
  await expect(sourceOnlySection).toContainText(acceptedVersion.importedAtIso);
  await expect(window.getByRole("region", {
    name: "Import loan from file",
    exact: true,
  })).toHaveCount(0);
  await expect(loans.section.getByText("Mortgage evidence version 1 saved.", { exact: true }))
    .toBeVisible();
  const completeLoans = await window.evaluate(() => (
    globalThis as typeof globalThis & { budgetApi: BudgetApi }
  ).budgetApi.loanRegistry.list());
  expect(completeLoans).toEqual([]);
  const sourceOnlyRecords = await window.evaluate(() => (
    globalThis as typeof globalThis & { budgetApi: BudgetApi }
  ).budgetApi.loanRegistry.listSourceOnly());
  expect(sourceOnlyRecords).toMatchObject([{
    label: "Rogaland mortgage",
    currencyCode: "NOK",
    recordStatus: "source-only",
  }]);
  await sourceOnlySection.getByRole("button", {
    name: "Import mortgage evidence",
    exact: true,
  }).click();
  await expect(window.getByRole("region", {
    name: "Mortgage evidence import for Rogaland mortgage",
    exact: true,
  })).toBeVisible();
  const evidence = await window.evaluate(() => (
    globalThis as typeof globalThis & { budgetApi: BudgetApi }
  ).budgetApi.mortgageImport.listEvidenceSummaries());
  expect(evidence).toMatchObject([{
    loanId: sourceOnlyRecords[0]?.id,
    versionNumber: 1,
    documentRoles: ["details", "schedule"],
    attachment: { status: "confirmed" },
  }]);
});

test("reviews saved bank pages together while keeping unverifiable periods out of the loan import", async ({
  appShell,
  electronApp,
  window,
}, testInfo) => {
  await window.setViewportSize({ width: 390, height: 844 });
  await window.clock.install({ time: new Date("2026-11-21T12:00:00.000Z") });
  await appShell.openWorkspace("Loans");
  const fixtures = join(process.cwd(), "tests", "fixtures", "synthetic");
  const detailsPath = testInfo.outputPath("loan-details-with-payment.html");
  writeFileSync(detailsPath, readFileSync(join(fixtures, "rogaland-2026-11-mortgage-details-rate-card.html"), "utf8")
    .replace("</body>", `
      <div class="loan-details-interest"><span class="loan-details-interest__label--small">Effektiv rente 5.75 %
        <button>Eksempel 9.99 %</button></span></div>
      <dl><dt>Trekkdato</dt><dd>Den 15. hver måned<button>Endre trekkdato</button></dd>
        <dt>Terminbeløp</dt><dd>12 345,67 kr</dd></dl>
    </body>`), "utf8");
  await electronApp.evaluate((_, paths: string[]) => {
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify(paths);
  }, [
    detailsPath,
    join(fixtures, "rogaland-2026-11-mortgage-schedule-bank-layout.html"),
  ]);
  await window.getByRole("button", { name: "Import loan from file", exact: true }).click();
  const panel = window.getByRole("region", { name: "Import loan from file", exact: true });
  await panel.getByRole("button", { name: "Choose mortgage files", exact: true }).click();
  await panel.getByLabel("Loan label", { exact: true }).fill("Saved bank mortgage");
  await panel.getByLabel("Currency code", { exact: true }).fill("NOK");
  await panel.getByRole("button", { name: "Review imported loan", exact: true }).click();
  const preview = window.getByRole("region", {
    name: "Mortgage evidence preview for Saved bank mortgage", exact: true,
  });
  await expect(preview.getByRole("group", { name: "Selected loan files", exact: true }))
    .toContainText("2 files read");
  const overview = preview.getByRole("region", { name: "Imported loan overview", exact: true });
  await expect(overview).toContainText("5.25 %");
  await expect(overview).toContainText("5.75 %");
  await expect(overview).toContainText("12 345,67 kr");
  await expect(overview).toContainText("Den 15. hver måned");
  await expect(overview).toContainText("Not proof of payment");
  const paymentLines = await overview.getByText("12 345,67 kr", { exact: true }).evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    return range.getClientRects().length;
  });
  expect(paymentLines).toBe(1);
  await expect(overview).toContainText("desember 2050");
  await expect(overview).toContainText("2 monthly instalments and 1 annual summary found");
  await expect(overview).not.toContainText("will stay excluded");
  const importButton = preview.getByRole("button", { name: "Import loan", exact: true });
  await expect(importButton).toBeDisabled();
  await preview.getByRole("button", {
    name: "Confirm files for Saved bank mortgage", exact: true,
  }).click();
  await expect(overview).toContainText("1 monthly instalment");
  await expect(overview).toContainText("2 periods will stay excluded");
  await expect(importButton).toBeDisabled();
  const sourceDetails = preview.getByRole("group", { name: "Source details and checks", exact: true });
  await expect(sourceDetails.getByRole("group", { name: "Loan details evidence", exact: true }))
    .toBeHidden();
  await preview.getByRole("button", { name: "View source details and checks", exact: true }).click();
  await expect(sourceDetails).toContainText("2026-12");
  await expect(sourceDetails).toContainText("Excluded source periods: 2026, 2026-11.");
  await preview.getByRole("checkbox", {
    name: "Import only the verified figures; leave the rest unknown.", exact: true,
  }).check();
  await expect(importButton).toBeEnabled();
  await importButton.click();
  const bankInformation = window.getByRole("region", {
    name: "Bank information for Saved bank mortgage", exact: true,
  });
  await expect(bankInformation).toContainText("5.75 %");
  await expect(bankInformation).toContainText("12 345,67 kr");
  await expect(bankInformation).toContainText("Den 15. hver måned");
  await expect(bankInformation).toContainText("not confirmed payments");
  const accepted = await window.evaluate(() => (
    globalThis as typeof globalThis & { budgetApi: BudgetApi }
  ).budgetApi.mortgageImport.listEvidenceSummaries());
  expect(accepted).toMatchObject([{
    monthlyObligationIdentities: [{ year: 2026, month: 12 }],
  }]);
});

test("canceling a mortgage preview does not persist evidence or change the loan", async ({
  appShell,
  electronApp,
  window,
}) => {
  await appShell.openWorkspace("Loans");
  const loans = new LoanRegistryPage(window);
  await loans.addLoan({
    label: "Rogaland mortgage",
    principal: "3000000",
    annualInterestRate: "5",
    termYears: "25",
    paymentAmount: "17500",
    paymentFrequency: "monthly",
    currencyCode: "NOK",
  });
  const filePaths = [
    join(process.cwd(), "tests", "fixtures", "synthetic", "rogaland-2026-11-mortgage-details.html"),
    join(process.cwd(), "tests", "fixtures", "synthetic", "rogaland-2026-11-mortgage-schedule.html"),
  ];
  await electronApp.evaluate((_, paths: string[]) => {
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify(paths);
  }, filePaths);

  const loan = loans.loan("Rogaland mortgage");
  await loan.getByRole("button", { name: "Import mortgage evidence", exact: true }).click();
  const importPanel = window.getByRole("region", {
    name: "Mortgage evidence import for Rogaland mortgage",
    exact: true,
  });
  await importPanel.getByRole("button", {
    name: "Choose mortgage files",
    exact: true,
  }).click();
  const preview = window.getByRole("region", {
    name: "Mortgage evidence preview for Rogaland mortgage",
    exact: true,
  });
  await expect(preview).toBeVisible();
  await preview.getByRole("button", { name: "Cancel import", exact: true }).click();
  await expect(importPanel.getByRole("status").filter({
    hasText: "Import canceled. No loan data was changed.",
  })).toBeVisible();

  const evidence = await window.evaluate(() => (
    globalThis as typeof globalThis & { budgetApi: BudgetApi }
  ).budgetApi.mortgageImport.listEvidenceSummaries());
  expect(evidence).toEqual([]);
  const unchangedLoans = await window.evaluate(() => (
    globalThis as typeof globalThis & { budgetApi: BudgetApi }
  ).budgetApi.loanRegistry.list());
  expect(unchangedLoans).toMatchObject([{
    label: "Rogaland mortgage",
    principalMinor: 300_000_000,
    annualInterestRateBasisPoints: 500,
    balances: [],
  }]);
});

test("canceling while mortgage evidence is being read stops the pending preview", async ({
  appShell,
  electronApp,
  window,
}) => {
  await appShell.openWorkspace("Loans");
  const loans = new LoanRegistryPage(window);
  await loans.addLoan({
    label: "Rogaland mortgage",
    principal: "3000000",
    annualInterestRate: "5",
    termYears: "25",
    paymentAmount: "17500",
    paymentFrequency: "monthly",
    currencyCode: "NOK",
  });
  const filePaths = [
    join(process.cwd(), "tests", "fixtures", "synthetic", "rogaland-2026-11-mortgage-details.html"),
  ];
  await electronApp.evaluate((_, paths: string[]) => {
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify(paths);
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DELAY_MS"] = "1500";
  }, filePaths);

  const loan = loans.loan("Rogaland mortgage");
  await loan.getByRole("button", {
    name: "Import mortgage evidence",
    exact: true,
  }).click();
  const importPanel = window.getByRole("region", {
    name: "Mortgage evidence import for Rogaland mortgage",
    exact: true,
  });
  await importPanel.getByRole("button", {
    name: "Choose mortgage files",
    exact: true,
  }).click();
  const cancelReadButton = importPanel.getByRole("button", {
    name: "Cancel reading mortgage evidence",
    exact: true,
  });
  await expect(cancelReadButton).toBeVisible();
  await cancelReadButton.click();
  await expect(importPanel.getByRole("status"))
    .toContainText("Import canceled. No loan data was changed.");

  const evidence = await window.evaluate(() => (
    globalThis as typeof globalThis & { budgetApi: BudgetApi }
  ).budgetApi.mortgageImport.listEvidenceSummaries());
  expect(evidence).toEqual([]);
  const unchangedLoans = await window.evaluate(() => (
    globalThis as typeof globalThis & { budgetApi: BudgetApi }
  ).budgetApi.loanRegistry.list());
  expect(unchangedLoans).toMatchObject([{
    label: "Rogaland mortgage",
    principalMinor: 300_000_000,
    annualInterestRateBasisPoints: 500,
    balances: [],
  }]);
});

test("canceling a first-import read allows a fresh file selection", async ({
  appShell,
  electronApp,
  window,
}) => {
  await appShell.openWorkspace("Loans");
  const filePaths = [
    join(process.cwd(), "tests", "fixtures", "synthetic", "rogaland-2026-11-mortgage-details.html"),
  ];
  await electronApp.evaluate((_, paths: string[]) => {
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify(paths);
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DELAY_MS"] = "1500";
  }, filePaths);

  await window.getByRole("button", {
    name: "Import loan from file",
    exact: true,
  }).click();
  const importPanel = window.getByRole("region", {
    name: "Import loan from file",
    exact: true,
  });
  await importPanel.getByRole("button", {
    name: "Choose mortgage files",
    exact: true,
  }).click();
  await expect(importPanel.getByRole("button", {
    name: "Cancel reading mortgage evidence",
    exact: true,
  })).toBeVisible();

  await importPanel.getByRole("button", {
    name: "Cancel reading mortgage evidence", exact: true,
  }).click();
  const chooseFilesButton = importPanel.getByRole("button", {
    name: "Choose mortgage files",
    exact: true,
  });
  await expect(chooseFilesButton).toBeEnabled();
  await chooseFilesButton.click();
  const setup = importPanel.getByRole("group", { name: "Name your loan" });
  await setup.getByLabel("Loan label", { exact: true }).fill("Updated sample");
  await setup.getByRole("button", { name: "Review imported loan", exact: true }).click();

  const preview = window.getByRole("region", {
    name: "Mortgage evidence preview for Updated sample",
    exact: true,
  });
  await expect(preview).toBeVisible();
  await preview.getByRole("button", { name: "Cancel import", exact: true }).click();
  await expect(importPanel.getByRole("status").filter({
    hasText: "Import canceled. No loan data was changed.",
  })).toBeVisible();

  const sourceOnlyLoans = await window.evaluate(() => (
    globalThis as typeof globalThis & { budgetApi: BudgetApi }
  ).budgetApi.loanRegistry.listSourceOnly());
  expect(sourceOnlyLoans).toEqual([]);
});

test("unsupported HTML cannot create an incomplete loan", async ({
  appShell,
  electronApp,
  window,
}) => {
  await appShell.openWorkspace("Loans");
  const loans = new LoanRegistryPage(window);
  const filePaths = [
    join(process.cwd(), "tests", "fixtures", "synthetic", "unsupported-mortgage-page.html"),
  ];
  await electronApp.evaluate((_, paths: string[]) => {
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify(paths);
  }, filePaths);

  await window.getByRole("button", {
    name: "Import loan from file",
    exact: true,
  }).click();
  const importPanel = window.getByRole("region", {
    name: "Import loan from file",
    exact: true,
  });
  await importPanel.getByRole("button", {
    name: "Choose mortgage files",
    exact: true,
  }).click();
  await expect(importPanel.getByRole("alert"))
    .toContainText("not a supported mortgage-details or repayment-plan page");

  const sourceOnlyLoans = await window.evaluate(() => (
    globalThis as typeof globalThis & { budgetApi: BudgetApi }
  ).budgetApi.loanRegistry.listSourceOnly());
  expect(sourceOnlyLoans).toEqual([]);
  await expect(loans.sourceOnlyLoans).toHaveCount(0);
});

test("maps an unfamiliar repayment schedule and reuses the layout after columns are reordered", async ({
  appShell,
  databasePath,
  electronApp,
  window,
}) => {
  await appShell.openWorkspace("Loans");
  const loans = new LoanRegistryPage(window);
  await loans.addLoan({
    label: "Mapped mortgage",
    principal: "100000",
    annualInterestRate: "5",
    termYears: "25",
    paymentAmount: "1100",
    paymentFrequency: "monthly",
    currencyCode: "NOK",
  });

  const directory = dirname(databasePath);
  const originalPath = join(directory, "unfamiliar-mortgage-schedule.html");
  const reorderedPath = join(directory, "unfamiliar-mortgage-schedule-reordered.html");
  const renderSchedule = (
    headers: readonly string[],
    rows: readonly (readonly string[])[]
  ) => `
    <h1>Repayment forecast</h1>
    <dl><dt>Inngående saldo</dt><dd>100 000,00</dd></dl>
    <table>
      <tr>${headers.map((header) => `<th>${header}</th>`).join("")}</tr>
      ${rows.map((row) => `<tr>${row.map((value) => `<td>${value}</td>`).join("")}</tr>`).join("")}
    </table>
  `;
  const headers = [
    "Payment month",
    "Principal component",
    "Interest charge",
    "Service charge",
    "Total due",
    "Remaining amount",
  ];
  writeFileSync(originalPath, renderSchedule(headers, [
    ["Januar 2026", "1 000,00", "90,00", "10,00", "1 100,00", "99 000,00"],
    ["Februar 2026", "1 000,00", "89,00", "10,00", "1 099,00", "98 000,00"],
  ]), "utf8");
  writeFileSync(reorderedPath, renderSchedule([
    "Remaining amount",
    "Total due",
    "Payment month",
    "Service charge",
    "Interest charge",
    "Principal component",
  ], [
    ["99 000,00", "1 100,00", "Januar 2026", "10,00", "90,00", "1 000,00"],
    ["98 000,00", "1 099,00", "Februar 2026", "10,00", "89,00", "1 000,00"],
  ]), "utf8");

  const setMortgageFile = async (path: string) => electronApp.evaluate(
    (_, selectedPath: string) => {
      process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
      process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify([selectedPath]);
    },
    path
  );
  const importPanel = window.getByRole("region", {
    name: "Mortgage evidence import for Mapped mortgage",
    exact: true,
  });
  const loan = loans.loan("Mapped mortgage");
  await loan.getByRole("button", {
    name: "Import mortgage evidence",
    exact: true,
  }).click();
  await setMortgageFile(originalPath);
  await importPanel.getByRole("button", {
    name: "Choose mortgage files",
    exact: true,
  }).click();

  let preview = window.getByRole("region", {
    name: "Mortgage evidence preview for Mapped mortgage",
    exact: true,
  });
  const mapping = preview.getByRole("region", {
    name: "Mortgage schedule layout mapping",
    exact: true,
  });
  await expect(mapping).toBeVisible();
  await expect(mapping).toContainText("2 schedule rows found");
  await mapping.getByLabel("Layout name", { exact: true }).fill("Synthetic redesigned schedule");
  await mapping.getByLabel("Period column", { exact: true }).selectOption({ label: "Payment month" });
  await mapping.getByLabel("Principal column", { exact: true })
    .selectOption({ label: "Principal component" });
  await mapping.getByLabel("Interest column", { exact: true })
    .selectOption({ label: "Interest charge" });
  await mapping.getByLabel("Fee column (optional)", { exact: true })
    .selectOption({ label: "Service charge" });
  await mapping.getByLabel("Payment column", { exact: true }).selectOption({ label: "Total due" });
  await mapping.getByLabel("Closing balance column", { exact: true })
    .selectOption({ label: "Remaining amount" });
  await window.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => window.evaluate(() =>
    document.documentElement.scrollWidth > document.documentElement.clientWidth
  )).toBe(false);
  await window.setViewportSize({ width: 1280, height: 800 });
  await electronApp.evaluate(({ BrowserWindow }) => {
    const mainWindow = BrowserWindow.getAllWindows()[0];
    if (mainWindow === undefined) throw new Error("Expected an Electron window.");
    mainWindow.webContents.setZoomFactor(2);
  });
  await expect.poll(() => window.evaluate(() =>
    document.documentElement.scrollWidth > document.documentElement.clientWidth
  )).toBe(false);
  const previewMappingButton = mapping.getByRole("button", {
    name: "Preview mapped schedule",
    exact: true,
  });
  await previewMappingButton.focus();
  await window.keyboard.press("Enter");
  await electronApp.evaluate(({ BrowserWindow }) => {
    const mainWindow = BrowserWindow.getAllWindows()[0];
    if (mainWindow === undefined) throw new Error("Expected an Electron window.");
    mainWindow.webContents.setZoomFactor(1);
  });

  await expect(mapping).toHaveCount(0);
  await expect(preview).toContainText("Januar 2026");
  await expect(preview).toContainText("1 100,00");
  await preview.getByRole("button", {
    name: "Confirm attachment to Mapped mortgage using NOK",
    exact: true,
  }).click();
  await preview.getByRole("button", {
    name: "Accept mortgage evidence",
    exact: true,
  }).click();
  await expect(preview).toBeHidden();

  await setMortgageFile(reorderedPath);
  await importPanel.getByRole("button", {
    name: "Choose mortgage files",
    exact: true,
  }).click();
  preview = window.getByRole("region", {
    name: "Mortgage evidence preview for Mapped mortgage",
    exact: true,
  });
  await expect(preview.getByRole("region", {
    name: "Mortgage schedule layout mapping",
    exact: true,
  })).toHaveCount(0);
  await expect(preview).toContainText("Januar 2026");
  await expect(preview).toContainText("1 100,00");
  await preview.getByRole("button", { name: "Cancel import", exact: true }).click();
  await expect(preview).toBeHidden();

  const incompatiblePath = join(directory, "unfamiliar-mortgage-schedule-incompatible.html");
  writeFileSync(incompatiblePath, renderSchedule([
    "Payment month",
    "Principal component",
    "Interest charge",
    "Service charge",
    "Total due",
    "Total due",
    "Remaining amount",
  ], [
    ["Januar 2026", "1 000,00", "90,00", "10,00", "1 100,00", "1 100,00", "99 000,00"],
    ["Februar 2026", "1 000,00", "89,00", "10,00", "1 099,00", "1 099,00", "98 000,00"],
  ]), "utf8");
  await setMortgageFile(incompatiblePath);
  await importPanel.getByRole("button", {
    name: "Choose mortgage files",
    exact: true,
  }).click();
  preview = window.getByRole("region", {
    name: "Mortgage evidence preview for Mapped mortgage",
    exact: true,
  });
  const incompatibleMapping = preview.getByRole("region", {
    name: "Mortgage schedule layout mapping",
    exact: true,
  });
  await expect(incompatibleMapping).toBeVisible();
  await expect(preview).toContainText(
    "This repayment schedule uses an unfamiliar layout. Map its columns before reviewing the evidence."
  );
  await incompatibleMapping.getByLabel("Layout name", { exact: true })
    .fill("Ambiguous redesigned schedule");
  await incompatibleMapping.getByLabel("Period column", { exact: true })
    .selectOption({ label: "Payment month" });
  await incompatibleMapping.getByLabel("Principal column", { exact: true })
    .selectOption({ label: "Principal component" });
  await incompatibleMapping.getByLabel("Interest column", { exact: true })
    .selectOption({ label: "Interest charge" });
  await incompatibleMapping.getByLabel("Fee column (optional)", { exact: true })
    .selectOption({ label: "Service charge" });
  await incompatibleMapping.getByLabel("Payment column", { exact: true })
    .selectOption({ label: "Total due" });
  await incompatibleMapping.getByLabel("Closing balance column", { exact: true })
    .selectOption({ label: "Remaining amount" });
  await incompatibleMapping.getByRole("button", {
    name: "Preview mapped schedule",
    exact: true,
  }).click();
  await expect(importPanel.getByRole("alert"))
    .toContainText("must assign each field to one unique source header");
  await preview.getByRole("button", { name: "Cancel import", exact: true }).click();

  const stalePath = join(directory, "unfamiliar-mortgage-schedule-stale.html");
  writeFileSync(stalePath, renderSchedule([
    "Payment month",
    "Principal component",
    "Interest charge",
    "Service charge",
    "Amount due",
    "Remaining amount",
  ], [
    ["Januar 2026", "1 000,00", "90,00", "10,00", "1 100,00", "99 000,00"],
    ["Februar 2026", "1 000,00", "89,00", "10,00", "1 099,00", "98 000,00"],
  ]), "utf8");
  await setMortgageFile(stalePath);
  await importPanel.getByRole("button", {
    name: "Choose mortgage files",
    exact: true,
  }).click();
  preview = window.getByRole("region", {
    name: "Mortgage evidence preview for Mapped mortgage",
    exact: true,
  });
  const staleMapping = preview.getByRole("region", {
    name: "Mortgage schedule layout mapping",
    exact: true,
  });
  await staleMapping.getByLabel("Layout name", { exact: true }).fill("Changed source schedule");
  await staleMapping.getByLabel("Period column", { exact: true })
    .selectOption({ label: "Payment month" });
  await staleMapping.getByLabel("Principal column", { exact: true })
    .selectOption({ label: "Principal component" });
  await staleMapping.getByLabel("Interest column", { exact: true })
    .selectOption({ label: "Interest charge" });
  await staleMapping.getByLabel("Fee column (optional)", { exact: true })
    .selectOption({ label: "Service charge" });
  await staleMapping.getByLabel("Payment column", { exact: true })
    .selectOption({ label: "Amount due" });
  await staleMapping.getByLabel("Closing balance column", { exact: true })
    .selectOption({ label: "Remaining amount" });
  writeFileSync(
    stalePath,
    `${readFileSync(stalePath, "utf8")}\n<!-- changed after mapping preview -->`,
    "utf8"
  );
  await staleMapping.getByRole("button", {
    name: "Preview mapped schedule",
    exact: true,
  }).click();
  await expect(importPanel.getByRole("alert"))
    .toContainText("Mortgage source files changed after the mapping preview");
  await preview.getByRole("button", { name: "Cancel import", exact: true }).click();
  const evidenceAfterFailedMapping = await window.evaluate(() => (
    globalThis as typeof globalThis & { budgetApi: BudgetApi }
  ).budgetApi.mortgageImport.listEvidenceSummaries());
  expect(evidenceAfterFailedMapping.filter((summary) => summary.isActive)).toHaveLength(1);
});
