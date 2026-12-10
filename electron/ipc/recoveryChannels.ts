import { createBackupSnapshot } from "../../src/app/backup/createBackupSnapshot.js";
import { inspectBackupSnapshot, restoreBackupSnapshot } from "../../src/app/backup/restoreBackupSnapshot.js";
import { catalogBackupSnapshot, createPreRestoreBackupSnapshot } from "../../src/app/backup/snapshotCatalog.js";
import { exportLedgerCsvToFile, type ExportCsvSummary } from "../../src/app/exportCsv.js";
import { exportLoanHistoryToFile, type LoanHistoryExportResult } from "../../src/app/exportLoanHistory.js";
import {
  RESTORE_RESTART_REQUIRED_MESSAGE,
  type BackupSnapshotCatalogEntry,
  type BackupSnapshotFileOutput,
  type BackupSnapshotSummary,
  type RestoreSnapshotResult,
} from "../../src/domain/backup/snapshotContract.js";
import type { LedgerChannelContext } from "./context.js";
import { getLocalBackupDirectory, parseNonEmptyString, parseRestoreSnapshotInput } from "./validation.js";
import { assertStoredCurrenciesAvailable } from "../../src/shared/currencyReleaseGate.js";
export function registerRecoveryChannels({
  ipcMain,
  assertTrustedRenderer,
  localLedgerDatabase,
  runtimeState,
  importPreviewRegistry,
  ledgerOperationCoordinator,
  applyRuntimeLedgerSnapshot,
  applyRecoveryOperationTestDelay
}: Pick<LedgerChannelContext,
  | "ipcMain"
  | "assertTrustedRenderer"
  | "localLedgerDatabase"
  | "runtimeState"
  | "importPreviewRegistry"
  | "ledgerOperationCoordinator"
  | "applyRuntimeLedgerSnapshot"
  | "applyRecoveryOperationTestDelay"
>): void {

  ipcMain.handle("export:writeLedgerCsv", async (event, outputPath: unknown): Promise<ExportCsvSummary> => {
    assertTrustedRenderer(event);
    await applyRecoveryOperationTestDelay();
    const validatedOutputPath = parseNonEmptyString(outputPath, "outputPath");

    const result = exportLedgerCsvToFile({
      ledger: localLedgerDatabase,
      outputPath: validatedOutputPath,
    });

    return {
      outputPath: result.outputPath,
      rowCount: result.rowCount,
    };
  });

  ipcMain.handle("export:writeLoanHistoryJson", async (
    event, outputPath: unknown, expectedFileIdentity: unknown
  ): Promise<LoanHistoryExportResult> => {
    assertTrustedRenderer(event);
    await applyRecoveryOperationTestDelay();
    return exportLoanHistoryToFile(
      localLedgerDatabase,
      parseNonEmptyString(outputPath, "outputPath"),
      expectedFileIdentity === undefined
        ? undefined
        : parseNonEmptyString(expectedFileIdentity, "expectedFileIdentity")
    );
  });

  ipcMain.handle(
    "backup:create",
    (event, outputPath: unknown): Promise<BackupSnapshotFileOutput> => {
      assertTrustedRenderer(event);
      return ledgerOperationCoordinator.runExclusive(async () => {
        await applyRecoveryOperationTestDelay();
        const ledgerSnapshotData = localLedgerDatabase.loadLedgerSnapshotData();
        const result = createBackupSnapshot({
          ...ledgerSnapshotData,
          outputPath: parseNonEmptyString(outputPath, "outputPath"),
        });
        catalogBackupSnapshot({ snapshotPath: result.outputPath, kind: "backup" }, localLedgerDatabase);
        return result;
      });
    }
  );

  ipcMain.handle(
    "backup:inspect",
    (event, input: unknown): BackupSnapshotSummary => {
      assertTrustedRenderer(event);
      return inspectBackupSnapshot(parseRestoreSnapshotInput(input));
    }
  );

  ipcMain.handle(
    "backup:listSnapshots",
    (event): BackupSnapshotCatalogEntry[] => {
      assertTrustedRenderer(event);
      return localLedgerDatabase.listBackupSnapshots();
    }
  );

  ipcMain.handle(
    "backup:restore",
    (event, input: unknown): Promise<RestoreSnapshotResult> => {
      assertTrustedRenderer(event);
      return ledgerOperationCoordinator.runExclusive(async () => {
        await applyRecoveryOperationTestDelay();
        const restoreInput = parseRestoreSnapshotInput(input);
        const restored = restoreBackupSnapshot(restoreInput);
        assertStoredCurrenciesAvailable(restored);
        const recoverySnapshot = createPreRestoreBackupSnapshot({
          outputDirectory: getLocalBackupDirectory(),
          ledgerSnapshotData: localLedgerDatabase.loadLedgerSnapshotData(),
          catalog: localLedgerDatabase,
        });
        localLedgerDatabase.replaceLedgerSnapshotData(restored);
        // The previous ledger session ends at commit, even if runtime refresh fails.
        runtimeState.ledgerGeneration += 1;
        runtimeState.databaseGeneration += 1;
        importPreviewRegistry.invalidateAll();
        try {
          applyRuntimeLedgerSnapshot(restored);
        } catch (error) {
          console.error("Failed to refresh the live ledger after restore; reloading from SQLite.", error);
          try {
            const metadata = localLedgerDatabase.loadRuntimeMetadata();
            if (metadata === null) throw new Error("The restored ledger has no household to reload.");
            applyRuntimeLedgerSnapshot(metadata);
          } catch (cause) {
            const failure = new Error(RESTORE_RESTART_REQUIRED_MESSAGE, { cause });
            ledgerOperationCoordinator.blockUntilRestart(failure);
            console.error("Restored ledger could not be reloaded; ledger operations are blocked.", failure);
            throw failure;
          }
        }
        return { ...restored, recoverySnapshot };
      });
    }
  );
}
