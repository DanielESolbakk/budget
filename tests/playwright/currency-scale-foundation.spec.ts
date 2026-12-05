import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { _electron as electron } from "@playwright/test";
import { buildBackupSnapshot } from "../../src/app/backup/createBackupSnapshot.js";
import { test, expect } from "./fixtures/electron.js";
import { installMainProcessNetworkProbe, mainProcessNetworkRequests } from "./helpers/networkProbe.js";
import { AppShellPage } from "./pom/AppShellPage.js";
import { LedgerPage } from "./pom/LedgerPage.js";
import { RecoveryPage } from "./pom/RecoveryPage.js";

const mainEntry = join(process.cwd(), "out", "main", "index.js");

test("preserves a NOK amount through desktop backup, restore and restart", async ({
  manualEntry, appShell, window, electronApp, databasePath,
}) => {
  await installMainProcessNetworkProbe(electronApp);
  await manualEntry.submitEntry({
    accountId: "sample-acc", bookedAtIso: "2026-05-24", amountNok: "-100,00",
    merchantRaw: "Synthetic currency recovery", categoryId: "groceries",
  });
  await expect(manualEntry.successStatus).toBeVisible();
  await appShell.openWorkspace("Data safety");
  const recovery = new RecoveryPage(window);
  const snapshotPath = join(dirname(databasePath), "currency-backup.json");
  await recovery.backupPathInput.fill(snapshotPath);
  await recovery.backupCreateButton.click();
  await expect(recovery.backupSuccess).toContainText(snapshotPath);
  const snapshot = JSON.parse(readFileSync(snapshotPath, "utf8")) as { metadata: { version: string } };
  expect(snapshot.metadata.version).toBe("27");
  await recovery.restorePathInput.fill(snapshotPath);
  await recovery.reviewSnapshotButton.click();
  await expect(recovery.snapshotReviewSuccess).toBeVisible();
  window.once("dialog", async dialog => await dialog.accept());
  await recovery.restoreButton.click();
  await expect(recovery.restoreSuccess).toContainText("Restore complete.");
  expect(await mainProcessNetworkRequests(electronApp)).toEqual([]);
  await electronApp.close();
  const restarted = await electron.launch({
    args: ["--lang=en-GB", `--user-data-dir=${join(dirname(databasePath), "electron-profile")}`, mainEntry],
    env: { ...process.env, NODE_ENV: "test", BUDGET_DB_PATH: databasePath },
  });
  try {
    const restartedWindow = await restarted.firstWindow();
    await restartedWindow.waitForLoadState("domcontentloaded");
    await new AppShellPage(restartedWindow).openWorkspace("Transactions");
    const row = new LedgerPage(restartedWindow).transaction("Synthetic currency recovery");
    await expect(row).toContainText("100,00");
    await expect(row).toContainText("kr");
  } finally {
    await restarted.close();
  }
});

for (const version of ["26", "28"] as const) {
  test(`rejects snapshot version ${version} without replacing the ledger`, async ({
    recovery, appShell, window, databasePath,
  }) => {
    const snapshotPath = join(dirname(databasePath), `unsupported-${version}.json`);
    const snapshot = buildBackupSnapshot({
      household: { id: "other-hh", name: "Synthetic", createdAtIso: "2026-01-01T00:00:00Z" },
      accounts: [{ id: "other-acc", householdId: "other-hh", name: "Other", currencyCode: "NOK" }],
      transactions: [], importJobs: [], monthlyCategoryTargets: [],
    });
    writeFileSync(snapshotPath, JSON.stringify({
      ...snapshot, metadata: { ...snapshot.metadata, version },
    }));
    await recovery.restorePathInput.fill(snapshotPath);
    await recovery.reviewSnapshotButton.click();
    await expect(recovery.restoreError).toContainText("Unsupported snapshot version");
    await expect(recovery.restoreButton).toBeDisabled();
    await appShell.openWorkspace("Transactions");
    await expect(new LedgerPage(window).transaction("Lønn AS")).toBeVisible();
  });
}

test("rejects a changed-scale snapshot without replacing the ledger", async ({
  recovery, appShell, window, electronApp, databasePath,
}) => {
  await installMainProcessNetworkProbe(electronApp);
  const snapshotPath = join(dirname(databasePath), "yen-snapshot.json");
  const snapshot = buildBackupSnapshot({
    household: { id: "other-hh", name: "Synthetic", createdAtIso: "2026-01-01T00:00:00Z" },
    accounts: [{ id: "yen", householdId: "other-hh", name: "Yen", currencyCode: "JPY" }],
    transactions: [{
      id: "yen-tx", householdId: "other-hh", accountId: "yen", bookedAtIso: "2026-05-24",
      amountMinor: -100, merchantRaw: "Synthetic yen", currencyCode: "JPY",
    }],
    importJobs: [], monthlyCategoryTargets: [],
  });
  writeFileSync(snapshotPath, JSON.stringify(snapshot));
  await recovery.restorePathInput.fill(snapshotPath);
  await recovery.reviewSnapshotButton.click();
  await expect(recovery.snapshotReviewSuccess).toBeVisible();
  window.once("dialog", async dialog => await dialog.accept());
  await recovery.restoreButton.click();
  await expect(recovery.restoreError).toContainText("Currency JPY is unavailable");
  await expect(recovery.restoreSuccess).not.toBeVisible();
  await appShell.openWorkspace("Transactions");
  await expect(new LedgerPage(window).transaction("Lønn AS")).toBeVisible();
  await expect(new LedgerPage(window).transaction("Synthetic yen")).not.toBeVisible();
  expect(await mainProcessNetworkRequests(electronApp)).toEqual([]);
});
