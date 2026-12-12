import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { dirname, join } from "node:path";
import { _electron as electron } from "@playwright/test";
import { test, expect } from "./fixtures/electron.js";
import { AppShellPage } from "./pom/AppShellPage.js";
import { LoanRegistryPage } from "./pom/LoanRegistryPage.js";
import { PropertyRegistryPage } from "./pom/PropertyRegistryPage.js";
import { RecoveryPage } from "./pom/RecoveryPage.js";
import { buildBackupSnapshot } from "../../src/app/backup/createBackupSnapshot.js";
import { createLocalLedgerDatabase } from "../../src/app/backup/localLedgerSqlite.js";
import type { BackupSnapshot } from "../../src/domain/backup/snapshotContract.js";

const MAIN_ENTRY = join(process.cwd(), "out", "main", "index.js");

function relativeLuminance(color: string): number {
  const channels = color.match(/[\d.]+/g)?.slice(0, 3).map(Number);
  if (channels === undefined || channels.length !== 3) {
    throw new Error(`Unexpected RGB color: ${color}`);
  }
  const linear = channels.map((channel) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * linear[0]! + 0.7152 * linear[1]! + 0.0722 * linear[2]!;
}

function contrastRatio(foreground: string, background: string): number {
  const foregroundLuminance = relativeLuminance(foreground);
  const backgroundLuminance = relativeLuminance(background);
  const lighter = Math.max(foregroundLuminance, backgroundLuminance);
  const darker = Math.min(foregroundLuminance, backgroundLuminance);
  return (lighter + 0.05) / (darker + 0.05);
}

const LEDGER_READ_SEED = {
  household: {
    id: "ledger-read-hh",
    name: "Ledger Read Household",
    createdAtIso: "2026-01-01T00:00:00Z",
  },
  accounts: [
    {
      id: "ledger-read-acc",
      householdId: "ledger-read-hh",
      name: "Ledger Read Account",
      currencyCode: "NOK" as const,
    },
  ],
  transactions: [],
  importJobs: [],
  monthlyCategoryTargets: [],
};

function loadPersistedSnapshot(dbPath: string) {
  const ledger = createLocalLedgerDatabase({ dbPath, seedData: LEDGER_READ_SEED });

  try {
    return ledger.loadLedgerSnapshotData();
  } finally {
    ledger.close();
  }
}

test.describe("Recovery and portability renderer workflows", () => {
  test("Settings reloads the rate book and discards the old monthly report after restore", async ({
    appShell, recovery, window, databasePath,
  }) => {
    async function restoreRates(marker: string, rateNokPerUnit: string): Promise<void> {
      const path = join(dirname(databasePath), `${marker}.json`);
      writeFileSync(path, JSON.stringify(buildBackupSnapshot({
        household: { id: "sample-hh", name: marker, createdAtIso: "2026-01-01T00:00:00Z" },
        accounts: [{ id: "audit-eur", householdId: "sample-hh", name: "Synthetic EUR", currencyCode: "EUR" }],
        transactions: [{
          id: "audit-tx", householdId: "sample-hh", accountId: "audit-eur", bookedAtIso: "2026-05-20T10:00:00Z",
          amountMinor: 10_000, merchantRaw: `${marker} income`, currencyCode: "EUR",
        }],
        importJobs: [], monthlyCategoryTargets: [],
        exchangeRates: [{
          id: "audit-rate", currencyCode: "EUR", rateNokPerUnit, effectiveDate: "2026-05-01",
          kind: "dated", source: `${marker} rate`, provenance: "manual",
        }],
      })), "utf8");
      await appShell.openWorkspace("Data safety");
      await recovery.restorePathInput.fill(path);
      await recovery.reviewSnapshotButton.click();
      window.once("dialog", dialog => dialog.accept());
      await recovery.restoreButton.click();
      await expect(recovery.restoreSuccess).toContainText("1 transaction restored");
      await expect.poll(() => window.evaluate(() => globalThis.window.budgetApi.exchangeRates.list("EUR")))
        .toEqual([expect.objectContaining({ source: `${marker} rate`, rateNokPerUnit })]);
    }

    await restoreRates("Original synthetic", "11.50");
    await appShell.openWorkspace("Settings");
    const rates = window.getByRole("region", { name: "Settings workspace" })
      .getByRole("region", { name: "Exchange rates", exact: true }).last();
    const rateBook = rates.getByRole("button", { name: "Rate book", exact: true });
    const table = rates.getByRole("table", { name: "Saved local exchange rates" });
    await expect(table).toContainText("Original synthetic rate");
    await rates.getByRole("button", { name: "Monthly report", exact: true }).click();
    const month = rates.getByLabel("Report month");
    const load = rates.getByRole("button", { name: "Load converted report" });
    const report = rates.getByRole("region", { name: "Converted monthly report" });
    await month.fill("2026-05");
    await load.click();
    await expect(report).toContainText("NOK 1 150,00");
    await restoreRates("Replacement synthetic", "17.25");
    await appShell.openWorkspace("Settings");
    await rates.getByRole("button", { name: "Monthly report", exact: true }).click();
    await expect.soft(report.getByRole("group", { name: "Original synthetic income" })).not.toBeVisible();
    await month.fill("2026-05");
    await load.click();
    await expect(report.getByRole("group", { name: "Replacement synthetic income" })).toContainText("NOK 1 725,00");
    await rateBook.click();
    await expect(table.getByRole("row", { name: /EUR.*17\.25.*Replacement synthetic rate/ })).toBeVisible();
    await expect(table).not.toContainText("Original synthetic rate");
  });

  test("registry drafts survive ordinary refresh but are reset for restored records with the same IDs", async ({
    appShell, recovery, window, databasePath,
  }) => {
    const registry = new PropertyRegistryPage(window);
    const loans = new LoanRegistryPage(window);
    const holdingForm = (label: string) => window.getByRole("form", { name: `Add valuation for ${label}`, exact: true });
    await window.evaluate(async () => {
      const { holdingRegistry, loanRegistry } = globalThis.window.budgetApi;
      await holdingRegistry.create({ label: "Original Audit Holding", quantity: 1, costBasisMinor: 5_000, currencyCode: "NOK" });
      await loanRegistry.create({
        label: "Original Audit Loan", principalMinor: 5_000_000, annualInterestRateBasisPoints: 450,
        termMonths: 240, paymentAmountMinor: 60_000, paymentFrequency: "monthly", currencyCode: "NOK",
      });
    });
    await appShell.openWorkspace("Investments");
    const originalHolding = holdingForm("Original Audit Holding");
    await originalHolding.getByLabel("Effective date").fill("2026-06-01");
    await originalHolding.getByLabel("Amount", { exact: true }).fill("12500");
    await appShell.openWorkspace("Loans");
    await loans.selectLoan("Original Audit Loan");
    await loans.balanceDateInput("Original Audit Loan").fill("2026-06-01");
    await loans.balanceAmountInput("Original Audit Loan").fill("12500");
    await appShell.openWorkspace("Properties");
    await registry.addProperty("Original Audit Property");
    await registry.openValuationForm("Original Audit Property");
    await registry.effectiveDateInput("Original Audit Property").fill("2026-06-01");
    await registry.amountInput("Original Audit Property").fill("12500");

    await appShell.openWorkspace("Settings");
    const rates = window.getByRole("region", { name: "Settings workspace" })
      .getByRole("region", { name: "Exchange rates", exact: true }).last();
    await rates.getByLabel("Rate NOK per 1 unit").fill("11.50");
    await rates.getByLabel("Rate effective date").fill("2026-05-01");
    await rates.getByLabel("Rate source").fill("Synthetic refresh rate");
    await rates.getByRole("button", { name: "Save local exchange rate" }).click();
    await expect(rates.getByRole("table", { name: "Saved local exchange rates" })).toContainText("Synthetic refresh rate");
    await appShell.openWorkspace("Properties");
    await expect(registry.amountInput("Original Audit Property")).toHaveValue("12500");

    const snapshot = loadPersistedSnapshot(databasePath);
    const snapshotPath = join(dirname(databasePath), "restore-property.json");
    writeFileSync(snapshotPath, JSON.stringify(buildBackupSnapshot({
      ...snapshot,
      properties: (snapshot.properties ?? []).map(property => ({ ...property, label: "Replacement Audit Property" })),
      holdings: (snapshot.holdings ?? []).map(holding => ({ ...holding, label: "Replacement Audit Holding", quantity: 10 })),
      loanRecords: (snapshot.loanRecords ?? []).map(loan => ({ ...loan, label: "Replacement Audit Loan", principalMinor: 9_000_000 })),
    })));
    await appShell.openWorkspace("Data safety");
    await recovery.restorePathInput.fill(snapshotPath);
    await recovery.reviewSnapshotButton.click();
    window.once("dialog", dialog => dialog.accept());
    await recovery.restoreButton.click();
    await expect(recovery.restoreSuccess).toBeVisible();
    await appShell.openWorkspace("Properties");
    await registry.selectProperty("Replacement Audit Property");
    await expect.soft(registry.valuationForm("Replacement Audit Property")).toBeHidden();
    await registry.openValuationForm("Replacement Audit Property");
    await expect.soft(registry.amountInput("Replacement Audit Property")).toHaveValue("");
    await appShell.openWorkspace("Investments");
    const replacementHolding = holdingForm("Replacement Audit Holding");
    await expect(replacementHolding).toBeVisible();
    await expect.soft(replacementHolding.getByLabel("Amount", { exact: true })).toHaveValue("");
    await appShell.openWorkspace("Loans");
    await loans.selectLoan("Replacement Audit Loan");
    await expect(loans.balanceAmountInput("Replacement Audit Loan")).toHaveValue("");
  });

  test.describe("backup save-dialog selected result", () => {
    test.use({ backupOutputDialogBehavior: "selected" });

    test("choosing a backup destination does not create it before explicit confirmation", async ({
      recovery,
      databasePath,
    }) => {
      const outputPath = join(dirname(databasePath), "dialog-selected-backup.json");

      expect(existsSync(outputPath)).toBe(false);
      await recovery.backupBrowseButton.click();
      await expect(recovery.backupPathInput).toHaveValue(outputPath);
      expect(existsSync(outputPath)).toBe(false);

      await recovery.backupCreateButton.click();
      await expect(recovery.backupSuccess).toContainText(outputPath);
      expect(existsSync(outputPath)).toBe(true);
    });
  });

  test.describe("backup save-dialog cancellation result", () => {
    test.use({ backupOutputDialogBehavior: "cancel" });

    test("reports cancellation without creating a snapshot", async ({ recovery, databasePath }) => {
      const outputPath = join(dirname(databasePath), "cancelled-backup.json");

      expect(existsSync(outputPath)).toBe(false);
      await recovery.backupBrowseButton.click();
      await expect(recovery.backupCancelled).toBeVisible();
      await expect(recovery.backupSuccess).not.toBeVisible();
      expect(existsSync(outputPath)).toBe(false);
    });
  });

  test("exports the complete local ledger through the visible UI", async ({ recovery }) => {
    const tempDir = mkdtempSync(join(tmpdir(), "budget-export-runtime-"));
    const outputPath = join(tempDir, "transactions.csv");

    try {
      await expect(recovery.exportSection).toBeVisible();
      await recovery.exportPathInput.fill(outputPath);
      await recovery.exportButton.click();

      await expect(recovery.exportSuccess).toContainText(
        `Export saved to ${outputPath} (4 transactions).`
      );
      const exportedCsv = readFileSync(outputPath, "utf8");
      const exportedRows = exportedCsv.trimEnd().split(/\r?\n/);
      expect(exportedRows[0]).toBe(
        "id,householdId,accountId,bookedAtIso,amountMinor,merchantRaw,merchantAlias,sourceReference,categoryId,importJobId,categoryAllocations,currencyCode,convertedNokAmountMinor,conversionStatus,exchangeRateNokPerUnit,exchangeRateEffectiveDate,exchangeRateKind,exchangeRateSource,exchangeRateProvenance"
      );
      expect(exportedRows).toHaveLength(5);
      for (const transactionId of ["sample-tx-1", "sample-tx-2", "sample-tx-3", "sample-tx-4"]) {
        expect(exportedRows.some((row) => row.startsWith(`${transactionId},`))).toBe(true);
      }
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("requires a destination before exporting the ledger", async ({ recovery }) => {
    await expect(recovery.exportButton).toBeDisabled();
    await expect(
      recovery.exportSection.getByText("Choose or enter a destination before exporting.", {
        exact: true,
      })
    ).toBeVisible();
  });

  test("announces backup progress and prevents a duplicate save while pending", async ({ recovery, databasePath, electronApp }) => {
    const outputPath = join(dirname(databasePath), "pending-backup.json");
    await recovery.backupPathInput.fill(outputPath);
    await electronApp.evaluate(() => {
      process.env["BUDGET_TEST_RECOVERY_OPERATION_DELAY_MS"] = "300";
    });
    await recovery.backupCreateButton.click();

    const pendingStatus = recovery.backupSection.getByRole("status").filter({ hasText: "Creating backup..." });
    await expect(pendingStatus).toBeVisible();
    await expect(recovery.backupSection.getByRole("button", { name: "Creating backup...", exact: true })).toBeDisabled();
    await expect(recovery.backupSuccess).toContainText(outputPath);
    expect(existsSync(outputPath)).toBe(true);
  });

  test("announces export progress and prevents a duplicate export while pending", async ({ recovery, databasePath, electronApp }) => {
    const outputPath = join(dirname(databasePath), "pending-export.csv");
    await recovery.exportPathInput.fill(outputPath);
    await electronApp.evaluate(() => {
      process.env["BUDGET_TEST_RECOVERY_OPERATION_DELAY_MS"] = "300";
    });
    await recovery.exportButton.click();

    const pendingStatus = recovery.exportSection.getByRole("status").filter({ hasText: "Exporting ledger..." });
    await expect(pendingStatus).toBeVisible();
    await expect(recovery.exportSection.getByRole("button", { name: "Exporting...", exact: true })).toBeDisabled();
    await expect(recovery.exportSuccess).toContainText(outputPath);
    expect(existsSync(outputPath)).toBe(true);
  });

  test("announces restore progress and prevents a duplicate restore while pending", async ({ recovery, databasePath, electronApp, window }) => {
    const snapshotPath = join(dirname(databasePath), "pending-restore.json");
    const snapshot = buildBackupSnapshot({
      household: {
        id: "pending-restore-household",
        name: "Pending Restore Household",
        createdAtIso: "2026-01-01T00:00:00Z",
      },
      accounts: [
        {
          id: "pending-restore-account",
          householdId: "pending-restore-household",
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
    await recovery.restorePathInput.fill(snapshotPath);
    await recovery.reviewSnapshotButton.click();
    await expect(recovery.snapshotReviewSuccess).toBeVisible();
    await electronApp.evaluate(() => {
      process.env["BUDGET_TEST_RECOVERY_OPERATION_DELAY_MS"] = "300";
    });
    window.once("dialog", async (dialog) => await dialog.accept());
    await recovery.restoreButton.click();

    const pendingStatus = recovery.restoreSection.getByRole("status").filter({ hasText: "Restoring snapshot..." });
    await expect(pendingStatus).toBeVisible();
    await expect(recovery.restoreButton).toBeDisabled();
    await expect(recovery.restoreSuccess).toContainText("Restore complete.");
  });

  test("Recent snapshots disclosure meets the compact touch target size", async ({ electronApp, recovery }) => {
    await electronApp.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(390, 844);
    });
    await expect(recovery.recentSnapshotsSummary).toBeVisible();
    const colors = await recovery.recentSnapshotsSummary.evaluate((summary) => {
      const workspace = summary.closest(".household-workspace");
      if (workspace === null) throw new Error("Data Safety workspace canvas is missing.");
      return {
        foreground: getComputedStyle(summary).color,
        background: getComputedStyle(workspace).backgroundColor,
      };
    });
    expect(contrastRatio(colors.foreground, colors.background)).toBeGreaterThanOrEqual(4.5);

    const target = await recovery.recentSnapshotsSummary.boundingBox();
    expect(target).not.toBeNull();
    expect(target!.width).toBeGreaterThanOrEqual(44);
    expect(target!.height).toBeGreaterThanOrEqual(44);
  });

  test("reports backup creation time and snapshot counts after saving", async ({
    recovery,
    databasePath,
  }) => {
    const outputPath = join(dirname(databasePath), "backup-summary.json");

    await recovery.backupPathInput.fill(outputPath);
    await recovery.backupCreateButton.click();
    await expect(recovery.backupSuccess).toContainText(outputPath);

    const snapshot = JSON.parse(readFileSync(outputPath, "utf8")) as BackupSnapshot;
    await expect(recovery.backupCreatedTime).toHaveAttribute(
      "datetime",
      snapshot.metadata.createdAtIso
    );
    await expect(recovery.backupCreatedTime).not.toBeEmpty();
    await expect(recovery.backupSuccess).toContainText("1 account");
    await expect(recovery.backupSuccess).toContainText("4 transactions");
  });

  test("keeps saved snapshots in the restore catalog after restarting the app", async ({
    recovery,
    electronApp,
    databasePath,
  }) => {
    const outputPath = join(dirname(databasePath), "catalog-survives-restart.json");

    await recovery.backupPathInput.fill(outputPath);
    await recovery.backupCreateButton.click();
    await expect(recovery.backupSuccess).toContainText(outputPath);
    await recovery.recentSnapshotsSummary.click();
    await expect(recovery.recentSnapshots).toContainText(outputPath);
    const savedSnapshot = JSON.parse(readFileSync(outputPath, "utf8")) as BackupSnapshot;
    const expectedLatestDate = new Intl.DateTimeFormat("nb-NO", {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(savedSnapshot.metadata.createdAtIso));
    await expect(recovery.recentSnapshotsSummary).toContainText(expectedLatestDate);

    await electronApp.close();
    const restartedApp = await electron.launch({
      args: [MAIN_ENTRY],
      env: {
        ...process.env,
        NODE_ENV: "test",
        BUDGET_DB_PATH: databasePath,
      },
    });

    try {
      const restartedWindow = await restartedApp.firstWindow();
      await restartedWindow.waitForLoadState("domcontentloaded");
      await new AppShellPage(restartedWindow).openWorkspace("Data safety");
      const restartedRecovery = new RecoveryPage(restartedWindow);

      await restartedRecovery.recentSnapshotsSummary.click();
      await expect(restartedRecovery.recentSnapshots).toContainText(outputPath);
      await expect(restartedRecovery.recentSnapshots).toContainText("4 transactions");
      await expect(restartedRecovery.recentSnapshotsSummary).toContainText(expectedLatestDate);
      await restartedRecovery.reviewCatalogSnapshotButton(outputPath).click();
      await expect(restartedRecovery.snapshotDetails).toContainText("Sample Household");
      await expect(restartedRecovery.snapshotReviewSuccess).toHaveText(
        "Snapshot verified. Review the details before restoring."
      );
    } finally {
      await restartedApp.close();
    }
  });

  test("orders multiple snapshots by recency and reviews the selected catalog row", async ({
    recovery,
    databasePath,
  }) => {
    const olderPath = join(dirname(databasePath), "older-catalog-snapshot.json");
    const newerPath = join(dirname(databasePath), "newer-catalog-snapshot.json");
    const snapshots = [
      {
        path: olderPath,
        savedAtIso: "2025-09-02T12:00:00.000Z",
        snapshot: buildBackupSnapshot({
          household: {
            id: "older-catalog-household",
            name: "Older Catalog Household",
            createdAtIso: "2025-01-01T00:00:00Z",
          },
          accounts: [{
            id: "older-catalog-account",
            householdId: "older-catalog-household",
            name: "Older account",
            currencyCode: "NOK",
          }],
          transactions: [],
          importJobs: [],
          monthlyCategoryTargets: [],
          createdAtIso: "2025-09-01T12:00:00.000Z",
        }),
      },
      {
        path: newerPath,
        savedAtIso: "2026-10-02T12:00:00.000Z",
        snapshot: buildBackupSnapshot({
          household: {
            id: "newer-catalog-household",
            name: "Newer Catalog Household",
            createdAtIso: "2026-01-01T00:00:00Z",
          },
          accounts: [{
            id: "newer-catalog-account",
            householdId: "newer-catalog-household",
            name: "Newer account",
            currencyCode: "NOK",
          }],
          transactions: [],
          importJobs: [],
          monthlyCategoryTargets: [],
          createdAtIso: "2026-10-02T12:00:00.000Z",
        }),
      },
    ];

    const database = new DatabaseSync(databasePath);
    try {
      const insertCatalogEntry = database.prepare(`
        INSERT INTO backup_snapshots (
          snapshot_path, kind, version, household_name, created_at_iso, saved_at_iso,
          account_count, transaction_count, content_hash_sha256
        ) VALUES (?, 'backup', ?, ?, ?, ?, ?, ?, ?)
      `);

      for (const { path, savedAtIso, snapshot } of snapshots) {
        const contents = JSON.stringify(snapshot);
        writeFileSync(path, contents, "utf8");
        insertCatalogEntry.run(
          path,
          snapshot.metadata.version,
          snapshot.household.name,
          snapshot.metadata.createdAtIso,
          savedAtIso,
          snapshot.metadata.accountCount,
          snapshot.metadata.transactionCount,
          createHash("sha256").update(contents).digest("hex")
        );
      }
    } finally {
      database.close();
    }

    await recovery.recentSnapshotsSummary.click();
    await recovery.refreshCatalogButton.click();

    const snapshotRows = recovery.recentSnapshots.getByRole("listitem");
    await expect(snapshotRows).toHaveCount(2);
    await expect(snapshotRows.nth(0)).toContainText("Newer Catalog Household");
    await expect(snapshotRows.nth(1)).toContainText("Older Catalog Household");
    await expect(recovery.recentSnapshotsSummary).toContainText("2026");
    await expect(recovery.recentSnapshotsSummary).not.toContainText("2025");

    await recovery.reviewCatalogSnapshotButton(olderPath).click();
    await expect(recovery.restorePathInput).toHaveValue(olderPath);
    await expect(recovery.snapshotDetails).toContainText("Older Catalog Household");
    await expect(recovery.snapshotDetails.locator("time")).toHaveAttribute(
      "datetime",
      "2025-09-01T12:00:00.000Z"
    );

    await recovery.reviewCatalogSnapshotButton(newerPath).click();
    await expect(recovery.restorePathInput).toHaveValue(newerPath);
    await expect(recovery.snapshotDetails).toContainText("Newer Catalog Household");
  });

  test("retries a failed catalog refresh while preserving the last good entries", async ({
    recovery,
    databasePath,
  }) => {
    const database = new DatabaseSync(databasePath);
    let catalogTableRenamed = false;
    const outputPath = join(dirname(databasePath), "retryable-catalog-backup.json");

    try {
      await recovery.backupPathInput.fill(outputPath);
      await recovery.backupCreateButton.click();
      await expect(recovery.backupSuccess).toContainText(outputPath);
      await recovery.recentSnapshotsSummary.click();
      await expect(recovery.recentSnapshots).toContainText(outputPath);

      database.exec("ALTER TABLE backup_snapshots RENAME TO backup_snapshots_unavailable");
      catalogTableRenamed = true;
      await recovery.refreshCatalogButton.click();

      await expect(recovery.catalogError).toContainText("Saved snapshots could not be refreshed");
      await expect(recovery.retryCatalogButton).toBeVisible();
      await expect(recovery.recentSnapshots).toContainText(outputPath);

      database.exec("ALTER TABLE backup_snapshots_unavailable RENAME TO backup_snapshots");
      catalogTableRenamed = false;
      await recovery.retryCatalogButton.click();

      await expect(recovery.catalogError).not.toBeVisible();
      await expect(recovery.recentSnapshots).toContainText(outputPath);
      await expect(recovery.refreshCatalogButton).toBeVisible();
    } finally {
      if (catalogTableRenamed) {
        database.exec("ALTER TABLE backup_snapshots_unavailable RENAME TO backup_snapshots");
      }
      database.close();
    }
  });

  test("keeps data-safety controls within supported window sizes", async ({
    electronApp,
    recovery,
    databasePath,
    window,
  }) => {
    const windowSizes = [
      { width: 390, height: 844 },
      { width: 680, height: 900 },
      { width: 1024, height: 900 },
      { width: 1280, height: 800 },
      { width: 1440, height: 1000 },
      { width: 1920, height: 1080 },
    ];

    await expect(recovery.restoreSection).toBeVisible();
    const snapshotPath = join(dirname(databasePath), "layout-review-snapshot.json");
    const snapshot = buildBackupSnapshot({
      household: {
        id: "layout-household",
        name: "September Household Snapshot for Multiple Accounts",
        createdAtIso: "2026-01-01T00:00:00Z",
      },
      accounts: [
        {
          id: "layout-account",
          householdId: "layout-household",
          name: "Primary household account",
          currencyCode: "NOK",
        },
      ],
      transactions: [],
      importJobs: [],
      monthlyCategoryTargets: [],
      createdAtIso: "2026-09-30T12:15:00.000Z",
    });
    writeFileSync(snapshotPath, JSON.stringify(snapshot), "utf8");
    await recovery.restorePathInput.fill(snapshotPath);
    await recovery.reviewSnapshotButton.click();
    await expect(recovery.snapshotDetails).toBeVisible();

    for (const size of windowSizes) {
      await electronApp.evaluate(({ BrowserWindow }, nextSize) => {
        BrowserWindow.getAllWindows()[0]?.setContentSize(nextSize.width, nextSize.height);
      }, size);

      const layout = await window.evaluate(() => {
        const viewportWidth = document.documentElement.clientWidth;
        const workspace = document.querySelector<HTMLElement>("[aria-label='Data safety workspace']");
        if (!workspace) throw new Error("Data safety workspace was not rendered.");

        const overflowingControls = Array.from(
          workspace.querySelectorAll<HTMLElement>(
            "button, input, label, h1, h2, h3, p, summary, strong, small, time, code"
          )
        )
          .filter((control) => {
            const bounds = control.getBoundingClientRect();
            return (
              bounds.left < 0 ||
              bounds.right > viewportWidth + 1 ||
              (!(control instanceof HTMLInputElement) &&
                control.scrollWidth > control.clientWidth + 1)
            );
          })
          .map((control) => control.textContent?.trim() || control.getAttribute("aria-label") || control.tagName);

        return {
          hasPageOverflow: document.documentElement.scrollWidth > viewportWidth + 1,
          overflowingControls,
        };
      });

      expect(layout.hasPageOverflow, `page overflow at ${size.width}px`).toBe(false);
      expect(layout.overflowingControls, `clipped controls at ${size.width}px`).toEqual([]);
    }
  });

  test.describe("CSV export save-dialog selected result", () => {
    test.use({ csvExportDialogBehavior: "selected" });

    test("uses the selected native path before writing the ledger", async ({
      recovery,
      databasePath,
    }) => {
      const outputPath = join(dirname(databasePath), "dialog-selected.csv");

      await recovery.browseButton.click();
      await expect(recovery.exportPathInput).toHaveValue(outputPath);
      expect(existsSync(outputPath)).toBe(false);
      await recovery.exportButton.click();

      await expect(recovery.exportSuccess).toContainText(
        `Export saved to ${outputPath} (4 transactions).`
      );
      const exportedCsv = readFileSync(outputPath, "utf8");
      const exportedRows = exportedCsv.trimEnd().split(/\r?\n/);
      expect(exportedRows[0]).toBe(
        "id,householdId,accountId,bookedAtIso,amountMinor,merchantRaw,merchantAlias,sourceReference,categoryId,importJobId,categoryAllocations,currencyCode,convertedNokAmountMinor,conversionStatus,exchangeRateNokPerUnit,exchangeRateEffectiveDate,exchangeRateKind,exchangeRateSource,exchangeRateProvenance"
      );
      expect(exportedRows).toHaveLength(5);
      for (const transactionId of ["sample-tx-1", "sample-tx-2", "sample-tx-3", "sample-tx-4"]) {
        expect(exportedRows.some((row) => row.startsWith(`${transactionId},`))).toBe(true);
      }
    });
  });

  test("restores a snapshot and refreshes the dashboard with restored ledger data", async ({
    appShell,
    recovery,
    dashboard,
    dashboardTarget,
    forecast,
    window,
  }) => {
    const tempDir = mkdtempSync(join(tmpdir(), "budget-restore-runtime-"));
    const snapshotPath = join(tempDir, "restored.json");

    try {
      const snapshot = buildBackupSnapshot({
        household: {
          id: "sample-hh",
          name: "Restored Household",
          createdAtIso: "2026-01-01T00:00:00Z",
        },
        categories: [
          {
            id: "restored",
            householdId: "sample-hh",
            label: "Restored",
            createdAtIso: "2026-01-01T00:00:00Z",
            updatedAtIso: "2026-01-01T00:00:00Z",
          },
        ],
        accounts: [
          { id: "sample-acc", householdId: "sample-hh", name: "Restored account", currencyCode: "NOK" },
        ],
        transactions: [
          {
            id: "restored-tx-1",
            householdId: "sample-hh",
            accountId: "sample-acc",
            bookedAtIso: "2026-05-20T10:00:00Z",
            amountMinor: -12345,
            currencyCode: "NOK",
            merchantRaw: "Restored merchant",
            categoryId: "restored",
          },
        ],
        importJobs: [],
        monthlyCategoryTargets: [
          { yearMonth: "2026-05", categoryId: "restored", targetMinor: 15000 },
        ],
        createdAtIso: "2026-09-22T10:00:00Z",
      });
      writeFileSync(snapshotPath, JSON.stringify(snapshot), "utf8");

      await recovery.restorePathInput.fill(snapshotPath);
      await recovery.reviewSnapshotButton.click();
      window.once("dialog", async (dialog) => {
        expect(dialog.type()).toBe("confirm");
        await dialog.accept();
      });
      await recovery.restoreButton.click();

      await expect(recovery.restoreSuccess).toContainText("1 transaction restored");
      await appShell.openWorkspace("Review");
      await dashboard.selectMonth("2026-05");
      await expect(dashboard.categoryBreakdownSection).toContainText("Restored");
      await expect(dashboard.monthSelector).toHaveValue("2026-05");
      await expect(dashboard.incomeValue).toHaveText(/0,00/);
      await expect(dashboard.expenseValue).toHaveText(/^123,45/);
      await expect(dashboard.netValue).toHaveText(/−123,45/);
      await expect(dashboardTarget.categoryRow("restored")).toBeVisible();
      await expect(dashboardTarget.targetCell("restored")).toHaveText(/^150,00/);
      await expect(dashboardTarget.actualCell("restored")).toHaveText(/^123,45/);
      await expect(dashboardTarget.deltaCell("restored")).toHaveText(/26,55\s*kr under target/);
      await window.getByText("Plan ahead", { exact: true }).click();
      await expect(forecast.projectedDescription).toBeVisible();
      await expect(forecast.section.getByRole("listitem").first()).toContainText("2026-06");
      await expect(forecast.section.getByRole("listitem").first()).toContainText("−123,45");
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test.describe("restore open-dialog selected result", () => {
    test.use({ restoreSnapshotDialogBehavior: "selected" });

    test("reviews snapshot identity and contents without restoring it", async ({
      recovery,
      databasePath,
    }) => {
      const snapshotPath = join(dirname(databasePath), "dialog-selected-restore.json");
      const initialSnapshot = loadPersistedSnapshot(databasePath);
      const snapshot = buildBackupSnapshot({
        household: {
          id: "review-household",
          name: "September Household",
          createdAtIso: "2026-01-01T00:00:00Z",
        },
        accounts: [
          {
            id: "review-account",
            householdId: "review-household",
            name: "Review account",
            currencyCode: "NOK",
          },
        ],
        transactions: [
          {
            id: "review-transaction",
            householdId: "review-household",
            accountId: "review-account",
            bookedAtIso: "2026-09-30T10:00:00Z",
            amountMinor: -1250,
            merchantRaw: "Synthetic merchant",
            categoryId: "other",
          },
        ],
        importJobs: [],
        monthlyCategoryTargets: [],
        createdAtIso: "2026-09-30T12:15:00.000Z",
      });
      writeFileSync(snapshotPath, JSON.stringify(snapshot), "utf8");

      await recovery.chooseSnapshotButton.click();
      await expect(recovery.restorePathInput).toHaveValue(snapshotPath);
      await expect(recovery.restoreButton).toBeDisabled();
      await recovery.reviewSnapshotButton.click();

      await expect(recovery.snapshotDetails).toContainText("September Household");
      await expect(recovery.snapshotDetails).toContainText("1 account");
      await expect(recovery.snapshotDetails).toContainText("1 transaction");
      await expect(recovery.snapshotReviewSuccess).toHaveText(
        "Snapshot verified. Review the details before restoring."
      );
      await expect(recovery.snapshotDetails.locator("time")).toHaveAttribute(
        "datetime",
        "2026-09-30T12:15:00.000Z"
      );
      await expect(recovery.restoreButton).toBeEnabled();
      await expect(recovery.restoreSuccess).not.toBeVisible();
      expect(loadPersistedSnapshot(databasePath)).toEqual(initialSnapshot);
    });
  });

  test("refuses to restore a snapshot changed after metadata review", async ({
    recovery,
    databasePath,
    window,
  }) => {
    const tempDir = mkdtempSync(join(tmpdir(), "budget-restore-review-binding-"));
    const snapshotPath = join(tempDir, "reviewed-snapshot.json");
    const initialSnapshot = loadPersistedSnapshot(databasePath);
    const snapshot = buildBackupSnapshot({
      household: {
        id: "review-binding-household",
        name: "Review Binding Household",
        createdAtIso: "2026-01-01T00:00:00Z",
      },
      accounts: [
        {
          id: "review-binding-account",
          householdId: "review-binding-household",
          name: "Review binding account",
          currencyCode: "NOK",
        },
      ],
      transactions: [
        {
          id: "review-binding-transaction",
          householdId: "review-binding-household",
          accountId: "review-binding-account",
          bookedAtIso: "2026-09-30T10:00:00Z",
          amountMinor: -1250,
          merchantRaw: "Original snapshot transaction",
          categoryId: "other",
        },
      ],
      importJobs: [],
      monthlyCategoryTargets: [],
      createdAtIso: "2026-09-30T12:15:00.000Z",
    });

    try {
      writeFileSync(snapshotPath, JSON.stringify(snapshot), "utf8");
      await recovery.restorePathInput.fill(snapshotPath);
      await recovery.reviewSnapshotButton.click();

      const changedSnapshot = JSON.parse(readFileSync(snapshotPath, "utf8")) as BackupSnapshot;
      changedSnapshot.transactions[0]!.amountMinor = -9999;
      writeFileSync(snapshotPath, JSON.stringify(changedSnapshot), "utf8");

      window.once("dialog", async (dialog) => {
        expect(dialog.type()).toBe("confirm");
        await dialog.accept();
      });
      await recovery.restoreButton.click();

      await expect(recovery.restoreError).toContainText("changed since it was reviewed");
      await expect(recovery.restoreSuccess).not.toBeVisible();
      expect(loadPersistedSnapshot(databasePath)).toEqual(initialSnapshot);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("reports an export write failure without reporting success", async ({ recovery }) => {
    const tempDir = mkdtempSync(join(tmpdir(), "budget-export-failure-"));

    try {
      await recovery.exportPathInput.fill(tempDir);
      await recovery.exportButton.click();

      await expect(recovery.exportError).toContainText("Export failed");
      await expect(recovery.exportSuccess).not.toBeVisible();
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test.describe("CSV export save-dialog cancellation result", () => {
    test.use({ csvExportDialogBehavior: "cancel" });

    test("reports cancellation without reporting success", async ({ recovery }) => {
      await expect(recovery.exportSection).toBeVisible();
      await recovery.browseButton.click();

      await expect(recovery.exportCancelled).toHaveText("Export cancelled.");
      await expect(recovery.exportSuccess).not.toBeVisible();
    });
  });

  test.describe("restore-dialog cancellation", () => {
    test.use({ restoreSnapshotDialogBehavior: "cancel" });

    test("reports cancellation when the snapshot chooser is dismissed", async ({ recovery }) => {
      await recovery.chooseSnapshotButton.click();

      await expect(recovery.restoreCancelled).toHaveText("Restore cancelled.");
      await expect(recovery.restoreSuccess).not.toBeVisible();
    });
  });

  test("identifies the selected snapshot and replacement consequences before restore", async ({
    recovery,
    window,
    databasePath,
  }) => {
    const snapshotName = "restore-confirmation-snapshot.json";
    const snapshotPath = join(dirname(databasePath), snapshotName);
    const snapshot = buildBackupSnapshot({
      household: {
        id: "confirmation-household",
        name: "Confirmation Household",
        createdAtIso: "2026-01-01T00:00:00Z",
      },
      accounts: [
        {
          id: "confirmation-account",
          householdId: "confirmation-household",
          name: "Confirmation account",
          currencyCode: "NOK",
        },
      ],
      transactions: [],
      importJobs: [],
      monthlyCategoryTargets: [],
      createdAtIso: "2026-10-01T10:00:00Z",
    });
    writeFileSync(snapshotPath, JSON.stringify(snapshot), "utf8");
    const expectedCreatedAt = new Intl.DateTimeFormat("nb-NO", {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(snapshot.metadata.createdAtIso));

    await recovery.restorePathInput.fill(snapshotPath);
    await recovery.reviewSnapshotButton.click();
    window.once("dialog", async (dialog) => {
      expect(dialog.type()).toBe("confirm");
      expect(dialog.message()).toContain(snapshotName);
      expect(dialog.message()).not.toContain(snapshotPath);
      expect(dialog.message()).toContain(expectedCreatedAt);
      expect(dialog.message()).not.toContain(snapshot.metadata.createdAtIso);
      expect(dialog.message()).toContain("1 account; 0 transactions");
      expect(dialog.message()).toContain("current household data");
      expect(dialog.message()).toContain("categorization rules");
      await dialog.dismiss();
    });
    await recovery.restoreButton.click();

    await expect(recovery.restoreCancelled).toHaveText("Restore cancelled.");
    await expect(recovery.restoreSuccess).not.toBeVisible();
  });

  test("reports an invalid restore snapshot without replacing the ledger", async ({
    appShell,
    recovery,
    dashboard,
    databasePath,
  }) => {
    const tempDir = mkdtempSync(join(tmpdir(), "budget-restore-failure-"));
    const snapshotPath = join(tempDir, "invalid.json");
    const initialSnapshot = loadPersistedSnapshot(databasePath);

    try {
      writeFileSync(snapshotPath, "{ invalid json", "utf8");
      await recovery.restorePathInput.fill(snapshotPath);
      await recovery.reviewSnapshotButton.click();

      await expect(recovery.restoreError).toContainText("Failed to parse snapshot file");
      await expect(recovery.restoreButton).toBeDisabled();
      await expect(recovery.restoreSuccess).not.toBeVisible();
      expect(loadPersistedSnapshot(databasePath)).toEqual(initialSnapshot);
      await appShell.openWorkspace("Review");
      await dashboard.selectMonth("2026-05");
      await expect(dashboard.categoryBreakdownSection).toContainText("Groceries & food");
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("tells the user to reopen Budget when a committed restore cannot refresh", async ({
    recovery,
    electronApp,
    window,
  }) => {
    const tempDir = mkdtempSync(join(tmpdir(), "budget-restore-restart-"));
    const snapshotPath = join(tempDir, "restore.json");
    try {
      writeFileSync(snapshotPath, JSON.stringify(buildBackupSnapshot(LEDGER_READ_SEED)), "utf8");
      await recovery.restorePathInput.fill(snapshotPath);
      await recovery.reviewSnapshotButton.click();
      await expect(recovery.restoreButton).toBeEnabled();

      await electronApp.evaluate(({ ipcMain }) => {
        const handlers: unknown = Reflect.get(ipcMain, "_invokeHandlers");
        const original: unknown = handlers instanceof Map ? handlers.get("backup:restore") : undefined;
        if (typeof original !== "function") throw new Error("Restore IPC handler is unavailable.");
        ipcMain.removeHandler("backup:restore");
        ipcMain.handle("backup:restore", async (event, input: unknown) => {
          await Reflect.apply(original, ipcMain, [event, input]);
          throw new Error(
            "The backup was written to disk, but the app could not reload it. Quit and reopen Budget before making changes."
          );
        });
      });

      window.once("dialog", (dialog) => dialog.accept());
      await recovery.restoreButton.click();
      await expect(recovery.restoreError.getByText("Backup restored to disk.", { exact: true })).toBeVisible();
      await expect(recovery.restoreError.getByText("Quit and reopen Budget before making changes.", {
        exact: true,
      })).toBeVisible();
      await expect(recovery.reviewSnapshotButton).toBeDisabled();
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("cancelling restore confirmation leaves the current ledger visible", async ({
    appShell,
    recovery,
    dashboard,
    databasePath,
    window,
  }) => {
    const tempDir = mkdtempSync(join(tmpdir(), "budget-restore-cancel-"));
    const snapshotPath = join(tempDir, "valid.json");

    try {
      const initialSnapshot = loadPersistedSnapshot(databasePath);
      const snapshot = buildBackupSnapshot({
        household: {
          id: "sample-hh",
          name: "Cancelled Restore",
          createdAtIso: "2026-01-01T00:00:00Z",
        },
        categories: [
          {
            id: "cancelled",
            householdId: "sample-hh",
            label: "Cancelled",
            createdAtIso: "2026-01-01T00:00:00Z",
            updatedAtIso: "2026-01-01T00:00:00Z",
          },
        ],
        accounts: [
          { id: "sample-acc", householdId: "sample-hh", name: "Restored account", currencyCode: "NOK" },
        ],
        transactions: [
          {
            id: "cancelled-restore-tx",
            householdId: "sample-hh",
            accountId: "sample-acc",
            bookedAtIso: "2026-05-20T10:00:00Z",
            amountMinor: -12345,
            merchantRaw: "Should not be restored",
            categoryId: "cancelled",
          },
        ],
        importJobs: [],
        monthlyCategoryTargets: [
          { yearMonth: "2026-05", categoryId: "cancelled", targetMinor: 12345 },
        ],
        createdAtIso: "2026-09-22T10:00:00Z",
      });
      writeFileSync(snapshotPath, JSON.stringify(snapshot), "utf8");

      await recovery.restorePathInput.fill(snapshotPath);
      await recovery.reviewSnapshotButton.click();
      window.once("dialog", async (dialog) => {
        expect(dialog.type()).toBe("confirm");
        await dialog.dismiss();
      });
      await recovery.restoreButton.click();

      await expect(recovery.restoreCancelled).toHaveText("Restore cancelled.");
      await expect(recovery.restoreSuccess).not.toBeVisible();
      await appShell.openWorkspace("Review");
      await dashboard.selectMonth("2026-05");
      await expect(dashboard.categoryBreakdownSection).toContainText("Groceries & food");
      await expect(dashboard.categoryBreakdownSection).not.toContainText("Cancelled");
      const persistedSnapshot = loadPersistedSnapshot(databasePath);
      expect(persistedSnapshot).toEqual(initialSnapshot);
      expect(persistedSnapshot.transactions).not.toContainEqual(
        expect.objectContaining({ id: "cancelled-restore-tx" })
      );
      expect(persistedSnapshot.monthlyCategoryTargets).not.toContainEqual(
        expect.objectContaining({ categoryId: "cancelled", yearMonth: "2026-05" })
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("offers an undo that restores the ledger captured before restore", async ({
    recovery,
    databasePath,
    window,
  }) => {
    const tempDir = mkdtempSync(join(tmpdir(), "budget-restore-rollback-"));
    const snapshotPath = join(tempDir, "replacement.json");
    const initialSnapshot = loadPersistedSnapshot(databasePath);
    const replacementSnapshot = buildBackupSnapshot({
      household: {
        id: "replacement-household",
        name: "Replacement Household",
        createdAtIso: "2026-01-01T00:00:00Z",
      },
      accounts: [
        {
          id: "replacement-account",
          householdId: "replacement-household",
          name: "Replacement account",
          currencyCode: "NOK",
        },
      ],
      transactions: [
        {
          id: "replacement-transaction",
          householdId: "replacement-household",
          accountId: "replacement-account",
          bookedAtIso: "2026-09-30T10:00:00Z",
          amountMinor: -1250,
          merchantRaw: "Replacement merchant",
          categoryId: "other",
        },
      ],
      importJobs: [],
      monthlyCategoryTargets: [],
      createdAtIso: "2026-09-30T12:15:00.000Z",
    });

    try {
      writeFileSync(snapshotPath, JSON.stringify(replacementSnapshot), "utf8");
      await recovery.restorePathInput.fill(snapshotPath);
      await recovery.reviewSnapshotButton.click();
      window.once("dialog", async (dialog) => await dialog.accept());
      await recovery.restoreButton.click();
      await expect(recovery.restoreSuccess).toContainText("1 transaction restored");
      await expect(recovery.undoRestoreButton).toBeVisible();

      const recoverySnapshotPath = await recovery.restoreSuccess.locator("code").textContent();
      expect(recoverySnapshotPath).not.toBeNull();
      const originalRecoverySnapshot = readFileSync(recoverySnapshotPath!, "utf8");
      const changedRecoverySnapshot = JSON.parse(originalRecoverySnapshot) as BackupSnapshot;
      changedRecoverySnapshot.transactions[0]!.amountMinor -= 1;
      writeFileSync(recoverySnapshotPath!, JSON.stringify(changedRecoverySnapshot), "utf8");

      window.once("dialog", async (dialog) => await dialog.accept());
      await recovery.undoRestoreButton.click();
      await expect(recovery.restoreError).toContainText("changed since it was reviewed");
      await expect(recovery.retryUndoButton).toBeVisible();

      writeFileSync(recoverySnapshotPath!, originalRecoverySnapshot, "utf8");
      await expect(recovery.retryUndoButton).toBeVisible();
      window.once("dialog", async (dialog) => await dialog.accept());
      await recovery.retryUndoButton.click();

      await expect(recovery.restoreUndoSuccess).toBeVisible();
      expect(loadPersistedSnapshot(databasePath)).toEqual(initialSnapshot);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
