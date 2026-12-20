import { existsSync, linkSync, mkdtempSync, readFileSync, rmdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createBackupSnapshot } from "../../src/app/backup/createBackupSnapshot.js";
import { createLocalLedgerDatabase } from "../../src/app/backup/localLedgerSqlite.js";
import { restoreBackupSnapshot } from "../../src/app/backup/restoreBackupSnapshot.js";
import { createLoanRegistry } from "../../src/app/loanRegistry.js";
import { exportLoanHistoryToFile } from "../../src/app/exportLoanHistory.js";
import { createMortgageBankImportService } from "../../src/app/mortgageBankImportService.js";
import { createMortgageReconciliationService } from "../../src/app/mortgageReconciliationService.js";
import { getEffectiveLoanChangeRecords } from "../../src/domain/loanChangeEvents.js";
import type {
  AccountBalanceCheckpoint,
  ImportJob,
  LoanChangeHistoryEntry,
  LoanChangeRecord,
  Transaction,
} from "../../src/domain/types.js";
import type { MortgageBankLayoutMapping } from "../../src/shared/mortgageBankEvidence.js";

function addProtectedRecords(
  database: ReturnType<typeof createLocalLedgerDatabase>,
  householdId: string,
  accountId: string
) {
  const importJob: ImportJob = {
    id: "protected-import",
    householdId,
    sourceType: "csv",
    sourceName: "protected-synthetic.csv",
    startedAtIso: "2026-11-21T12:05:00.000Z",
  };
  const transaction: Transaction = {
    id: "protected-payment",
    householdId,
    accountId,
    bookedAtIso: "2026-11-20T00:00:00.000Z",
    amountMinor: -110_000,
    merchantRaw: "Synthetic mortgage payment",
    currencyCode: "NOK",
    sourceType: "csv",
    sourceReference: "synthetic-row-1",
    importJobId: importJob.id,
  };
  const checkpoint: AccountBalanceCheckpoint = {
    id: "protected-checkpoint",
    accountId,
    dateIso: "2026-11-20",
    currencyCode: "NOK",
    balanceMinor: 9_000_000,
    source: "Synthetic statement",
    recordedAtIso: "2026-11-21T12:05:00.000Z",
  };
  database.appendImportJobAndTransactions(importJob, [transaction]);
  database.appendAccountBalanceCheckpoint(checkpoint);
  return { transaction, checkpoint };
}

async function createReplacementChainFixture() {
  const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-replacement-chain-"));
  const databasePath = join(directory, "ledger.sqlite");
  const database = createLocalLedgerDatabase({ dbPath: databasePath });
  let databaseOpen = true;
  const { household, account } = database.createInitialHouseholdAndAccount({
    householdName: "Synthetic household", accountName: "Current", currencyCode: "NOK",
  });
  for (const loanId of ["original", "replacement", "successor"]) {
    database.createLoanRecord({
      id: loanId, householdId: household.id, label: loanId, principalMinor: 10_000_000,
      annualInterestRateBasisPoints: 500, termMonths: 300, paymentAmountMinor: 110_000,
      paymentFrequency: "monthly", currencyCode: "NOK", createdAtIso: "2026-01-01T00:00:00.000Z",
      responsibilityShareBasisPoints: 10_000,
    });
  }
  let id = 0;
  const service = createMortgageBankImportService(database, {
    createId: () => `chain-${String(++id).padStart(4, "0")}`,
    now: () => new Date("2026-11-25T12:00:00.000Z"),
  });
  const fixtures = join(process.cwd(), "tests", "fixtures", "synthetic");
  const details = readFileSync(join(fixtures, "rogaland-2026-11-mortgage-details-dated.html"), "utf8");
  const detailsPaths = ["21", "22", "23"].map((day) => {
    const path = join(directory, `details-${day}.html`);
    writeFileSync(path, details.replace("21.11.2026", `${day}.11.2026`), "utf8");
    return path;
  });
  async function preview(loanId: string, day: number) {
    return service.previewFiles({
      filePaths: [detailsPaths[day]!, join(fixtures, "rogaland-2026-11-mortgage-schedule.html")],
      target: { kind: "existing", loanId },
      attachmentConfirmed: true,
    });
  }
  for (const loanId of ["original", "replacement", "successor"]) {
    const candidate = await preview(loanId, 0);
    service.acceptPreview(candidate.previewId, false, false, { kind: "new-baseline" });
  }
  const replacement = await preview("replacement", 1);
  service.acceptPreview(replacement.previewId, false, false, {
    kind: "replacement", replacedLoanId: "original", effectiveDateIso: "2026-12-01",
  });
  return {
    database, databasePath, household, account, service, preview,
    retired: (loanId: string) => service.listEvidenceSummaries()
      .find((summary) => summary.loanId === loanId && summary.isActive)?.retiredSchedulePeriodKeys,
    closeDatabase: () => {
      database.close();
      databaseOpen = false;
    },
    close: () => {
      if (databaseOpen) database.close();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

describe("mortgage bank refresh recovery", () => {
  it("keeps replaced periods retired across same-loan refreshes and undo", async () => {
    const fixture = await createReplacementChainFixture();
    try {
      expect(fixture.retired("original")).toEqual(["2026-12"]);
      const refresh = await fixture.preview("replacement", 2);
      fixture.service.acceptPreview(refresh.previewId, false, false, { kind: "same-loan" });
      expect(fixture.retired("original")).toEqual(["2026-12"]);
      fixture.service.confirmUndo(fixture.service.previewUndo("replacement").previewId);
      expect(fixture.retired("original")).toEqual(["2026-12"]);
      fixture.service.confirmUndo(fixture.service.previewUndo("replacement").previewId);
      expect(fixture.retired("original")).toEqual([]);
    } finally {
      fixture.close();
    }
  });

  it("preserves later loan changes and corrections when a safe undo is repeated", async () => {
    const fixture = await createReplacementChainFixture();
    try {
      let id = 0;
      const loans = createLoanRegistry(fixture.database, {
        createId: () => `later-change-${++id}`,
        now: () => new Date("2026-11-25T13:00:00.000Z"),
      });
      const change = loans.recordChange({
        loanId: "replacement",
        effectiveDateIso: "2026-12-01",
        change: { kind: "rate-change", annualInterestRateBasisPoints: 525 },
      });
      const correction = loans.correctChange({
        action: "supersede",
        loanId: "replacement",
        targetEventId: change.id,
        effectiveDateIso: "2026-12-01",
        change: { kind: "rate-change", annualInterestRateBasisPoints: 500 },
      });
      const blocked = fixture.service.previewUndo("replacement");
      expect(blocked.conflicts).toContainEqual({
        kind: "loan-change", eventId: correction.id, effectiveDateIso: "2026-12-01",
      });
      expect(() => fixture.service.confirmUndo(blocked.previewId)).toThrow(/resolve.*loan change/i);

      const correctionReversal = loans.correctChange({
        action: "void", loanId: "replacement", targetEventId: correction.id,
      });
      const changeReversal = loans.correctChange({
        action: "void", loanId: "replacement", targetEventId: change.id,
      });
      const history = [change, correction, correctionReversal, changeReversal];
      expect(loans.listChanges("replacement")).toEqual(history);
      const safe = fixture.service.previewUndo("replacement");
      expect(safe.conflicts).toEqual([]);
      const result = fixture.service.confirmUndo(safe.previewId);
      expect(result.restoredVersionId).not.toBeNull();
      expect(fixture.service.confirmUndo(safe.previewId)).toEqual(result);
      expect(loans.listChanges("replacement")).toEqual(history);
    } finally {
      fixture.close();
    }
  });

  it("blocks undoing a replacement required by an active later replacement", async () => {
    const fixture = await createReplacementChainFixture();
    try {
      const stale = fixture.service.previewUndo("replacement");
      const successor = await fixture.preview("successor", 1);
      fixture.service.acceptPreview(successor.previewId, false, false, {
        kind: "replacement", replacedLoanId: "replacement", effectiveDateIso: "2026-12-01",
      });
      expect(() => fixture.service.confirmUndo(stale.previewId)).toThrow(/changed after undo preview/i);
      const refresh = await fixture.preview("successor", 2);
      fixture.service.acceptPreview(refresh.previewId, false, false, { kind: "same-loan" });
      const blocked = fixture.service.previewUndo("replacement");
      expect(blocked.conflicts).toContainEqual({ kind: "dependent-replacement", loanId: "successor" });
      expect(() => fixture.service.confirmUndo(blocked.previewId)).toThrow(/replacement/i);
      expect(fixture.retired("original")).toEqual(["2026-12"]);
      expect(fixture.retired("replacement")).toEqual(["2026-12"]);

      fixture.service.confirmUndo(fixture.service.previewUndo("successor").previewId);
      fixture.service.confirmUndo(fixture.service.previewUndo("successor").previewId);
      const resolved = fixture.service.previewUndo("replacement");
      expect(resolved.conflicts).toEqual([]);
      fixture.service.confirmUndo(resolved.previewId);
      expect(fixture.retired("original")).toEqual([]);
    } finally {
      fixture.close();
    }
  });

  it("preserves later manual and booked records while a dependent replacement blocks undo", async () => {
    const fixture = await createReplacementChainFixture();
    let reopened: ReturnType<typeof createLocalLedgerDatabase> | undefined;
    try {
      const { database, household, account, service } = fixture;
      createLoanRegistry(database).updateResponsibilityShare({
        loanId: "replacement",
        responsibilityShareBasisPoints: 6_000,
      });
      const { transaction, checkpoint } = addProtectedRecords(database, household.id, account.id);
      const successor = await fixture.preview("successor", 1);
      service.acceptPreview(successor.previewId, false, false, {
        kind: "replacement", replacedLoanId: "replacement", effectiveDateIso: "2026-12-01",
      });

      const eventsBefore = database.listMortgageEvidenceLifecycleEvents(household.id, "replacement");
      const cancelled = service.previewUndo("replacement");
      expect(cancelled.conflicts).toContainEqual({ kind: "dependent-replacement", loanId: "successor" });
      expect(service.cancelUndoPreview(cancelled.previewId)).toBe(true);
      expect(() => service.confirmUndo(cancelled.previewId)).toThrow(/preview.*not found|expired/i);
      const blocked = service.previewUndo("replacement");
      expect(() => service.confirmUndo(blocked.previewId)).toThrow(/replacement/i);
      expect(database.listMortgageEvidenceLifecycleEvents(household.id, "replacement"))
        .toEqual(eventsBefore);
      expect(database.listLoanRecords(household.id))
        .toContainEqual(expect.objectContaining({ id: "replacement", responsibilityShareBasisPoints: 6_000 }));
      expect(database.loadLedgerSnapshotData().transactions).toEqual([transaction]);
      expect(database.listAccountBalanceCheckpoints(account.id)).toEqual([checkpoint]);

      fixture.closeDatabase();
      reopened = createLocalLedgerDatabase({ dbPath: fixture.databasePath });
      const afterRestart = createMortgageBankImportService(reopened);
      expect(afterRestart.previewUndo("replacement").conflicts)
        .toContainEqual({ kind: "dependent-replacement", loanId: "successor" });
      afterRestart.confirmUndo(afterRestart.previewUndo("successor").previewId);
      const safe = afterRestart.previewUndo("replacement");
      expect(safe.conflicts).toEqual([]);
      const undo = afterRestart.confirmUndo(safe.previewId);
      expect(afterRestart.confirmUndo(safe.previewId)).toEqual(undo);
      expect(afterRestart.listEvidenceSummaries().find(
        (summary) => summary.loanId === "original" && summary.isActive
      )?.retiredSchedulePeriodKeys).toEqual([]);
      expect(reopened.listLoanRecords(household.id))
        .toContainEqual(expect.objectContaining({ id: "replacement", responsibilityShareBasisPoints: 6_000 }));
      expect(reopened.loadLedgerSnapshotData().transactions).toEqual([transaction]);
      expect(reopened.listAccountBalanceCheckpoints(account.id)).toEqual([checkpoint]);

      const eventsAfterUndo = reopened.listMortgageEvidenceLifecycleEvents(household.id, "replacement");
      reopened.close();
      reopened = createLocalLedgerDatabase({ dbPath: fixture.databasePath });
      const restarted = createMortgageBankImportService(reopened);
      expect(() => restarted.confirmUndo(safe.previewId)).toThrow(/not found or has expired/i);
      expect(reopened.listMortgageEvidenceLifecycleEvents(household.id, "replacement")).toEqual(eventsAfterUndo);
      expect(restarted.listEvidenceSummaries().find(
        (summary) => summary.loanId === "replacement" && summary.isActive
      )?.id).toBe(undo.restoredVersionId);
      expect(reopened.listLoanRecords(household.id))
        .toContainEqual(expect.objectContaining({ id: "replacement", responsibilityShareBasisPoints: 6_000 }));
      expect(reopened.loadLedgerSnapshotData().transactions).toEqual([transaction]);
      expect(reopened.listAccountBalanceCheckpoints(account.id)).toEqual([checkpoint]);
    } finally {
      reopened?.close();
      fixture.close();
    }
  });

  it("allows undoing an unrelated refresh without removing its replacement dependency", async () => {
    const fixture = await createReplacementChainFixture();
    try {
      const refresh = await fixture.preview("replacement", 2);
      fixture.service.acceptPreview(refresh.previewId, false, false, { kind: "same-loan" });
      const successor = await fixture.preview("successor", 1);
      fixture.service.acceptPreview(successor.previewId, false, false, {
        kind: "replacement", replacedLoanId: "replacement", effectiveDateIso: "2026-12-01",
      });
      const undoRefresh = fixture.service.previewUndo("replacement");
      expect(undoRefresh.conflicts).toEqual([]);
      fixture.service.confirmUndo(undoRefresh.previewId);
      expect(fixture.retired("original")).toEqual(["2026-12"]);
      expect(fixture.service.previewUndo("replacement").conflicts)
        .toContainEqual({ kind: "dependent-replacement", loanId: "successor" });
    } finally {
      fixture.close();
    }
  });

  it("blocks undo when restoring an earlier replacement would change an active chain", async () => {
    const fixture = await createReplacementChainFixture();
    try {
      const baseline = await fixture.preview("replacement", 2);
      fixture.service.acceptPreview(baseline.previewId, false, false, { kind: "new-baseline" });
      expect(fixture.retired("original")).toEqual([]);
      const successor = await fixture.preview("successor", 1);
      fixture.service.acceptPreview(successor.previewId, false, false, {
        kind: "replacement", replacedLoanId: "replacement", effectiveDateIso: "2026-12-01",
      });
      const blocked = fixture.service.previewUndo("replacement");
      expect(blocked.conflicts).toContainEqual({ kind: "dependent-replacement", loanId: "successor" });
      expect(() => fixture.service.confirmUndo(blocked.previewId)).toThrow(/replacement/i);
      expect(fixture.retired("original")).toEqual([]);
    } finally {
      fixture.close();
    }
  });

  it("requires confirmation before replacing an existing loan-history export", () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-loan-export-overwrite-"));
    const database = createLocalLedgerDatabase({ dbPath: join(directory, "ledger.sqlite") });
    const outputPath = join(directory, "history.json");
    try {
      database.createInitialHouseholdAndAccount({
        householdName: "Synthetic household",
        accountName: "Current",
        currencyCode: "NOK",
      });
      writeFileSync(outputPath, "existing file", "utf8");
      const existing = exportLoanHistoryToFile(database, outputPath);
      expect(existing).toMatchObject({ destinationExists: true });
      expect(readFileSync(outputPath, "utf8")).toBe("existing file");
      if (!("destinationExists" in existing)) throw new Error("Expected an overwrite confirmation.");
      writeFileSync(outputPath, "changed by another operation", "utf8");
      expect(() => exportLoanHistoryToFile(database, outputPath, existing.fileIdentity))
        .toThrow(/destination changed/i);
      expect(readFileSync(outputPath, "utf8")).toBe("changed by another operation");
      const current = exportLoanHistoryToFile(database, outputPath);
      if (!("destinationExists" in current)) throw new Error("Expected an overwrite confirmation.");
      expect(exportLoanHistoryToFile(database, outputPath, current.fileIdentity)).toMatchObject({ loanCount: 0 });
      expect(JSON.parse(readFileSync(outputPath, "utf8"))).toMatchObject({ format: "budget-loan-history" });
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("never overwrites the active ledger, including a hard link, even when confirmed", () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-loan-export-ledger-"));
    const databasePath = join(directory, "ledger.sqlite");
    const aliasPath = join(directory, "ledger-alias.json");
    const database = createLocalLedgerDatabase({ dbPath: databasePath });
    let databaseClosed = false;
    try {
      database.createInitialHouseholdAndAccount({
        householdName: "Synthetic household",
        accountName: "Current",
        currencyCode: "NOK",
      });
      linkSync(databasePath, aliasPath);
      expect(() => exportLoanHistoryToFile(database, databasePath)).toThrow(/database/i);
      expect(() => exportLoanHistoryToFile(database, aliasPath)).toThrow(/database/i);
      expect(database.loadRuntimeMetadata()?.household.name).toBe("Synthetic household");
      database.close();
      databaseClosed = true;
      const reopened = createLocalLedgerDatabase({ dbPath: databasePath });
      try {
        expect(reopened.loadRuntimeMetadata()?.household.name).toBe("Synthetic household");
      } finally {
        reopened.close();
      }
    } finally {
      if (!databaseClosed) database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("does not create a database journal through an aliased parent directory", () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-loan-export-journal-"));
    const databasePath = join(directory, "ledger.sqlite");
    const aliasDirectory = join(directory, "alias");
    const database = createLocalLedgerDatabase({ dbPath: databasePath });
    try {
      database.createInitialHouseholdAndAccount({
        householdName: "Synthetic household",
        accountName: "Current",
        currencyCode: "NOK",
      });
      symlinkSync(directory, aliasDirectory, "junction");
      expect(() => exportLoanHistoryToFile(database, join(aliasDirectory, "ledger.sqlite-wal")))
        .toThrow(/database/i);
      expect(existsSync(`${databasePath}-wal`)).toBe(false);
    } finally {
      database.close();
      if (existsSync(aliasDirectory)) {
        if (process.platform === "win32") rmdirSync(aliasDirectory);
        else unlinkSync(aliasDirectory);
      }
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("preserves source-only loan changes and corrections through backup and restore", () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-source-only-loan-change-"));
    const database = createLocalLedgerDatabase({ dbPath: join(directory, "ledger.sqlite") });
    let id = 0;
    try {
      const { household } = database.createInitialHouseholdAndAccount({
        householdName: "Synthetic household",
        accountName: "Current",
        currencyCode: "NOK",
      });
      database.createSourceOnlyLoanRecord({
        id: "source-only-loan",
        householdId: household.id,
        label: "Source-only mortgage",
        currencyCode: "NOK",
        createdAtIso: "2026-01-01T00:00:00.000Z",
        responsibilityShareBasisPoints: 10_000,
        recordStatus: "source-only",
      });
      const loans = createLoanRegistry(database, {
        createId: () => `source-only-change-${++id}`,
        now: () => new Date(`2026-11-2${id + 1}T12:00:00.000Z`),
      });
      const original = loans.recordChange({
        loanId: "source-only-loan",
        effectiveDateIso: "2026-11-01",
        change: { kind: "rate-change", annualInterestRateBasisPoints: 525 },
      });
      const correction = loans.correctChange({
        action: "supersede",
        loanId: "source-only-loan",
        targetEventId: original.id,
        effectiveDateIso: "2026-11-15",
        change: { kind: "rate-change", annualInterestRateBasisPoints: 500 },
      });
      expect(loans.listChanges("source-only-loan")).toEqual([original, correction]);

      const exportPath = join(directory, "loan-history.json");
      expect(exportLoanHistoryToFile(database, exportPath)).toMatchObject({ loanCount: 1 });
      const exported: unknown = JSON.parse(readFileSync(exportPath, "utf8"));
      expect(exported).toMatchObject({
        sourceOnlyLoanRecords: [{ id: "source-only-loan" }],
        loanChangeEvents: [original, correction],
      });
      expect(exported).not.toHaveProperty("transactions");
      expect(() => exportLoanHistoryToFile(database, join(directory, "missing", "loan-history.json")))
        .toThrow();

      const snapshotPath = join(directory, "source-only-backup.json");
      createBackupSnapshot({ ...database.loadLedgerSnapshotData(), outputPath: snapshotPath });
      const restored = restoreBackupSnapshot({ snapshotPath });
      expect(restored.sourceOnlyLoanRecords).toMatchObject([{ id: "source-only-loan" }]);
      expect(restored.loanChangeEvents).toEqual([original, correction]);
      database.replaceLedgerSnapshotData(restored);
      expect(loans.listChanges("source-only-loan")).toEqual([original, correction]);

      const oldFormat = JSON.parse(readFileSync(snapshotPath, "utf8")) as {
        metadata: { version: string };
      };
      oldFormat.metadata.version = "23";
      writeFileSync(snapshotPath, JSON.stringify(oldFormat), "utf8");
      expect(() => restoreBackupSnapshot({ snapshotPath })).toThrow(/Unsupported snapshot version/);
      oldFormat.metadata.version = "22";
      writeFileSync(snapshotPath, JSON.stringify(oldFormat), "utf8");
      expect(() => restoreBackupSnapshot({ snapshotPath })).toThrow(/Unsupported snapshot version/);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("requires a relationship decision after confirming attachment to another loan", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-attachment-continuity-"));
    const database = createLocalLedgerDatabase({ dbPath: join(directory, "ledger.sqlite") });
    let id = 0;
    try {
      const { household } = database.createInitialHouseholdAndAccount({
        householdName: "Synthetic household",
        accountName: "Current",
        currencyCode: "NOK",
      });
      for (const loanId of ["original-loan", "new-loan"]) {
        database.createLoanRecord({
          id: loanId,
          householdId: household.id,
          label: loanId,
          principalMinor: 10_000_000,
          annualInterestRateBasisPoints: 500,
          termMonths: 300,
          paymentAmountMinor: 110_000,
          paymentFrequency: "monthly",
          currencyCode: "NOK",
          createdAtIso: "2026-01-01T00:00:00.000Z",
          responsibilityShareBasisPoints: 10_000,
        });
      }
      const service = createMortgageBankImportService(database, {
        createId: () => `continuity-attachment-${++id}`,
        now: () => new Date("2026-11-21T12:00:00.000Z"),
      });
      const fixtures = join(process.cwd(), "tests", "fixtures", "synthetic");
      const preview = await service.previewFiles({
        filePaths: [
          join(fixtures, "rogaland-2026-11-mortgage-details-dated.html"),
          join(fixtures, "rogaland-2026-11-mortgage-schedule.html"),
        ],
        target: { kind: "existing", loanId: "new-loan" },
        attachmentConfirmed: false,
      });
      expect(preview.reviewState).toBe("attachment-confirmation-required");
      const confirmed = service.confirmAttachmentPreview(preview.previewId);
      expect(confirmed.continuityDecisionRequired).toBe(true);
      expect(() => service.acceptPreview(preview.previewId)).toThrow(/choose how/i);
      expect(database.listMortgageEvidenceVersions(household.id, "new-loan")).toHaveLength(0);

      service.acceptPreview(preview.previewId, false, false, {
        kind: "replacement",
        replacedLoanId: "original-loan",
        effectiveDateIso: "2026-12-01",
      });
      expect(database.listMortgageEvidenceLifecycleEvents(household.id, "new-loan"))
        .toMatchObject([{
          kind: "accept",
          continuityDecision: {
            kind: "replacement",
            replacedLoanId: "original-loan",
            effectiveDateIso: "2026-12-01",
          },
        }]);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("does not create another version for byte-identical or cosmetically changed evidence", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-reimport-"));
    const database = createLocalLedgerDatabase({ dbPath: join(directory, "ledger.sqlite") });
    let id = 0;
    try {
      const { household, account } = database.createInitialHouseholdAndAccount({
        householdName: "Synthetic household",
        accountName: "Current",
        currencyCode: "NOK",
      });
      database.createLoanRecord({
        id: "loan-reimport",
        householdId: household.id,
        label: "Synthetic mortgage",
        principalMinor: 10_000_000,
        annualInterestRateBasisPoints: 500,
        termMonths: 300,
        paymentAmountMinor: 110_000,
        paymentFrequency: "monthly",
        currencyCode: "NOK",
        createdAtIso: "2026-01-01T00:00:00.000Z",
        responsibilityShareBasisPoints: 10_000,
      });
      const service = createMortgageBankImportService(database, {
        createId: () => `reimport-${++id}`,
        now: () => new Date("2026-11-21T12:00:00.000Z"),
      });
      const fixtures = join(process.cwd(), "tests", "fixtures", "synthetic");
      const input = {
        filePaths: [
          join(fixtures, "rogaland-2026-11-mortgage-details-dated.html"),
          join(fixtures, "rogaland-2026-11-mortgage-schedule.html"),
        ],
        target: { kind: "existing" as const, loanId: "loan-reimport" },
        attachmentConfirmed: true,
      };
      const first = await service.previewFiles(input);
      const original = service.acceptPreview(first.previewId);
      const repeated = await service.previewFiles(input);
      service.acceptPreview(repeated.previewId, false, false, { kind: "same-loan" });

      const cosmeticSchedulePath = join(directory, "cosmetic-schedule.html");
      writeFileSync(
        cosmeticSchedulePath,
        `${readFileSync(input.filePaths[1]!, "utf8")}\n<!-- cosmetic change -->`,
        "utf8"
      );
      const cosmetic = await service.previewFiles({
        ...input,
        filePaths: [input.filePaths[0]!, cosmeticSchedulePath],
      });
      service.acceptPreview(cosmetic.previewId, false, false, { kind: "same-loan" });

      const reorderedPath = join(directory, "reordered-schedule.html");
      writeFileSync(reorderedPath, readFileSync(input.filePaths[1]!, "utf8")
        .replace("<th>Avdrag</th><th>Renter</th>", "<th>Renter</th><th>Avdrag</th>")
        .replace("<td>1 000,00</td><td>90,00</td>", "<td>90,00</td><td>1 000,00</td>")
        .replace("<td>1 000,00</td><td>89,00</td>", "<td>89,00</td><td>1 000,00</td>"),
      "utf8");
      const reordered = await service.previewFiles({
        ...input,
        filePaths: [input.filePaths[0]!, reorderedPath],
      });
      service.acceptPreview(reordered.previewId, false, false, { kind: "same-loan" });

      expect(database.listMortgageEvidenceVersions(household.id, "loan-reimport")).toHaveLength(1);
      expect(database.listMortgageEvidenceLifecycleEvents(household.id, "loan-reimport"))
        .toHaveLength(1);

      const laterDetailsPath = join(directory, "later-details.html");
      writeFileSync(laterDetailsPath, readFileSync(input.filePaths[0]!, "utf8")
        .replace("21.11.2026", "22.11.2026"), "utf8");
      const later = await service.previewFiles({
        ...input,
        filePaths: [laterDetailsPath, input.filePaths[1]!],
      });
      const latest = service.acceptPreview(later.previewId, false, false, { kind: "same-loan" });
      expect(database.listMortgageEvidenceVersions(household.id, "loan-reimport")).toHaveLength(2);

      const historicalRepeat = await service.previewFiles(input);
      const repeatedOriginal = service.acceptPreview(
        historicalRepeat.previewId, false, false, { kind: "same-loan" }
      );
      expect(repeatedOriginal.id).toBe(original.id);
      expect(database.listMortgageEvidenceVersions(household.id, "loan-reimport")).toHaveLength(2);
      expect(service.listEvidenceSummaries().filter((summary) => summary.isActive)
        .map((summary) => summary.id)).toEqual([latest.id]);

      const protectedRecords = addProtectedRecords(database, household.id, account.id);
      const beforeUnsupported = database.loadLedgerSnapshotData();
      const unsupportedPath = join(directory, "other-bank.html");
      const clientLoadedPath = join(directory, "client-loaded.html");
      writeFileSync(unsupportedPath, "<h1>Another bank</h1><p>Mortgage account overview</p>", "utf8");
      writeFileSync(clientLoadedPath,
        '<h1>Repayment forecast</h1><div id="payments"></div><script src="https://example.invalid/plan.js"></script>',
        "utf8");
      for (const filePath of [unsupportedPath, clientLoadedPath]) {
        await expect(service.previewFiles({
          ...input,
          filePaths: [filePath],
        })).rejects.toThrow(/not a supported mortgage-details or repayment-plan page/i);
        expect(database.loadLedgerSnapshotData()).toEqual(beforeUnsupported);
        expect(service.listEvidenceSummaries().filter((summary) => summary.isActive)
          .map((summary) => summary.id)).toEqual([latest.id]);
        expect(database.getTransactionById(protectedRecords.transaction.id))
          .toEqual(protectedRecords.transaction);
      }
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("blocks refresh attachment when the persisted loan part differs", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-part-refresh-"));
    const database = createLocalLedgerDatabase({ dbPath: join(directory, "ledger.sqlite") });
    let id = 0;
    try {
      const { household } = database.createInitialHouseholdAndAccount({
        householdName: "Synthetic household",
        accountName: "Current",
        currencyCode: "NOK",
      });
      database.createLoanRecord({
        id: "loan-part",
        householdId: household.id,
        label: "Split mortgage",
        principalMinor: 10_000_000,
        annualInterestRateBasisPoints: 500,
        termMonths: 300,
        paymentAmountMinor: 110_000,
        paymentFrequency: "monthly",
        currencyCode: "NOK",
        createdAtIso: "2026-01-01T00:00:00.000Z",
        responsibilityShareBasisPoints: 10_000,
      });
      const fixtures = join(process.cwd(), "tests", "fixtures", "synthetic");
      const detailsSource = readFileSync(
        join(fixtures, "rogaland-2026-11-mortgage-details-dated.html"),
        "utf8"
      );
      const scheduleSource = readFileSync(
        join(fixtures, "rogaland-2026-11-mortgage-schedule.html"),
        "utf8"
      );
      const withPart = (source: string, part: string) => source.replace(
        /(<dt>Lånenummer<\/dt><dd>loan-123<\/dd>)/,
        `$1<dt>Lånedel</dt><dd>${part}</dd>`
      );
      const paths = (part: string) => {
        const detailsPath = join(directory, `details-${part}.html`);
        const schedulePath = join(directory, `schedule-${part}.html`);
        writeFileSync(detailsPath, withPart(detailsSource, part), "utf8");
        writeFileSync(schedulePath, withPart(scheduleSource, part), "utf8");
        return [detailsPath, schedulePath];
      };
      const service = createMortgageBankImportService(database, {
        createId: () => `part-refresh-${++id}`,
        now: () => new Date("2026-11-25T12:00:00.000Z"),
      });
      const baseline = await service.previewFiles({
        filePaths: paths("part-a"),
        target: { kind: "existing", loanId: "loan-part" },
        attachmentConfirmed: true,
      });
      service.acceptPreview(baseline.previewId);
      const persisted = database.listMortgageEvidenceVersions(household.id, "loan-part");
      expect(persisted.flatMap((version) => version.documents.map(
        (document) => document.identityFingerprint?.partReferences?.length ?? 0
      ))).toEqual([1, 1]);

      const refresh = await service.previewFiles({
        filePaths: paths("part-b"),
        target: { kind: "existing", loanId: "loan-part" },
        attachmentConfirmed: false,
      });
      expect(refresh.attachment).toEqual({
        status: "conflict",
        reason: "loan-part-mismatch",
      });
      expect(refresh.refreshComparison?.status).toBe("identity-conflict");
      const snapshotPath = join(directory, "part-backup.json");
      createBackupSnapshot({
        ...database.loadLedgerSnapshotData(),
        outputPath: snapshotPath,
      });
      const restored = restoreBackupSnapshot({ snapshotPath });
      expect(restored.mortgageEvidenceVersions.flatMap((version) =>
        version.documents.map((document) =>
          document.identityFingerprint?.partReferences?.length ?? 0
        )
      )).toEqual([1, 1]);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("blocks paired evidence whose source dates contradict before acceptance", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-source-date-conflict-"));
    const database = createLocalLedgerDatabase({ dbPath: join(directory, "ledger.sqlite") });
    let id = 0;
    try {
      const { household, account } = database.createInitialHouseholdAndAccount({
        householdName: "Synthetic household",
        accountName: "Current",
        currencyCode: "NOK",
      });
      database.createLoanRecord({
        id: "loan-source-date-conflict",
        householdId: household.id,
        label: "Source date mortgage",
        principalMinor: 10_000_000,
        annualInterestRateBasisPoints: 500,
        termMonths: 300,
        paymentAmountMinor: 110_000,
        paymentFrequency: "monthly",
        currencyCode: "NOK",
        createdAtIso: "2026-01-01T00:00:00.000Z",
        responsibilityShareBasisPoints: 10_000,
      });
      const fixtures = join(process.cwd(), "tests", "fixtures", "synthetic");
      const detailsPath = join(fixtures, "rogaland-2026-11-mortgage-details-dated.html");
      const schedulePath = join(fixtures, "rogaland-2026-11-mortgage-schedule.html");
      const service = createMortgageBankImportService(database, {
        createId: () => `source-date-${++id}`,
        now: () => new Date("2026-11-21T12:00:00.000Z"),
      });
      const baselinePreview = await service.previewFiles({
        filePaths: [detailsPath, schedulePath],
        target: { kind: "existing", loanId: "loan-source-date-conflict" },
        attachmentConfirmed: true,
      });
      const baseline = service.acceptPreview(baselinePreview.previewId);
      const { transaction, checkpoint } = addProtectedRecords(database, household.id, account.id);
      const conflictingSchedulePath = join(directory, "conflicting-schedule.html");
      writeFileSync(
        conflictingSchedulePath,
        readFileSync(schedulePath, "utf8").replace(
          "<dt>Inngående saldo</dt><dd>100 000,00</dd>",
          "<dt>Utskriftsdato</dt><dd>22.11.2026</dd>" +
            "<dt>Inngående saldo</dt><dd>100 000,00</dd>"
        ),
        "utf8"
      );

      const conflicting = await service.previewFiles({
        filePaths: [detailsPath, conflictingSchedulePath],
        target: { kind: "existing", loanId: "loan-source-date-conflict" },
        attachmentConfirmed: true,
      });

      expect(conflicting.reviewState).toBe("source-date-conflict");
      expect(conflicting.sourceAsOfDateIso).toBeNull();
      expect(() => service.acceptPreview(conflicting.previewId))
        .toThrow("Mortgage import preview is not ready for acceptance.");
      expect(database.listMortgageEvidenceVersions(household.id, "loan-source-date-conflict"))
        .toEqual([baseline]);
      expect(service.listEvidenceSummaries().filter((summary) => summary.isActive))
        .toMatchObject([{ id: baseline.id }]);
      expect(database.loadLedgerSnapshotData().transactions).toEqual([transaction]);
      expect(database.listAccountBalanceCheckpoints(account.id)).toEqual([checkpoint]);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("undoes a source-only first import without changing later booked data", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-source-only-undo-"));
    const database = createLocalLedgerDatabase({ dbPath: join(directory, "ledger.sqlite") });
    let id = 0;
    try {
      const { household, account } = database.createInitialHouseholdAndAccount({
        householdName: "Synthetic household",
        accountName: "Current",
        currencyCode: "NOK",
      });
      const fixtures = join(process.cwd(), "tests", "fixtures", "synthetic");
      const service = createMortgageBankImportService(database, {
        createId: () => `source-only-undo-${++id}`,
        now: () => new Date("2026-11-21T12:00:00.000Z"),
      });
      const preview = await service.previewFiles({
        filePaths: [
          join(fixtures, "rogaland-2026-11-mortgage-details-dated.html"),
          join(fixtures, "rogaland-2026-11-mortgage-schedule.html"),
        ],
        target: {
          kind: "new-source-only",
          label: "Source-only refresh mortgage",
          currencyCode: "NOK",
        },
        attachmentConfirmed: true,
      });
      const accepted = service.acceptPreview(preview.previewId);
      const importJob: ImportJob = {
        id: "source-only-undo-import",
        householdId: household.id,
        sourceType: "csv",
        sourceName: "protected-synthetic.csv",
        startedAtIso: "2026-11-21T12:05:00.000Z",
      };
      const bookedTransaction: Transaction = {
        id: "source-only-protected-payment",
        householdId: household.id,
        accountId: account.id,
        bookedAtIso: "2026-11-20T00:00:00.000Z",
        amountMinor: -110_000,
        merchantRaw: "Synthetic protected mortgage payment",
        currencyCode: "NOK",
        sourceType: "csv",
        sourceReference: "synthetic-row-1",
        importJobId: importJob.id,
      };
      const checkpoint: AccountBalanceCheckpoint = {
        id: "source-only-protected-checkpoint",
        accountId: account.id,
        dateIso: "2026-11-20",
        currencyCode: "NOK",
        balanceMinor: 9_000_000,
        source: "Synthetic statement",
        recordedAtIso: "2026-11-21T12:05:00.000Z",
      };
      database.appendImportJobAndTransactions(importJob, [bookedTransaction]);
      database.appendAccountBalanceCheckpoint(checkpoint);

      const undo = service.previewUndo(accepted.loanId);
      expect(undo).toMatchObject({
        restoredVersionId: null,
        protectedRecordCounts: {
          bookedTransactions: 1,
          accountCheckpoints: 1,
        },
      });
      expect(service.cancelUndoPreview(undo.previewId)).toBe(true);
      expect(() => service.confirmUndo(undo.previewId)).toThrow(/undo preview was not found or has expired/i);
      expect(service.listEvidenceSummaries()).toMatchObject([{ id: accepted.id, isActive: true }]);
      expect(database.loadLedgerSnapshotData().transactions).toEqual([bookedTransaction]);
      const freshUndo = service.previewUndo(accepted.loanId);
      const undoEvent = service.confirmUndo(freshUndo.previewId);
      expect(service.confirmUndo(freshUndo.previewId)).toEqual(undoEvent);

      expect(database.listSourceOnlyLoanRecords(household.id)).toMatchObject([{
        id: accepted.loanId,
        label: "Source-only refresh mortgage",
      }]);
      expect(database.loadLedgerSnapshotData().transactions).toEqual([bookedTransaction]);
      expect(database.listAccountBalanceCheckpoints(account.id)).toEqual([checkpoint]);
      expect(service.listEvidenceSummaries()).toMatchObject([{
        id: accepted.id,
        isActive: false,
      }]);
      expect(() => service.previewUndo(accepted.loanId))
        .toThrow("No accepted mortgage evidence version is active for this loan.");
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("rejects a stale source-only undo after a loan change and its correction", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-source-only-stale-undo-"));
    const database = createLocalLedgerDatabase({ dbPath: join(directory, "ledger.sqlite") });
    let id = 0;
    let timestamp = Date.parse("2026-11-21T12:00:00.000Z");
    try {
      const { household } = database.createInitialHouseholdAndAccount({
        householdName: "Synthetic household",
        accountName: "Current",
        currencyCode: "NOK",
      });
      const options = {
        createId: () => `source-only-stale-${++id}`,
        now: () => new Date(timestamp += 1_000),
      };
      const importer = createMortgageBankImportService(database, options);
      const loans = createLoanRegistry(database, options);
      const fixtures = join(process.cwd(), "tests", "fixtures", "synthetic");
      const preview = await importer.previewFiles({
        filePaths: [
          join(fixtures, "rogaland-2026-11-mortgage-details-dated.html"),
          join(fixtures, "rogaland-2026-11-mortgage-schedule.html"),
        ],
        target: { kind: "new-source-only", label: "Synthetic mortgage", currencyCode: "NOK" },
        attachmentConfirmed: true,
      });
      const accepted = importer.acceptPreview(preview.previewId);
      const staleUndo = importer.previewUndo(accepted.loanId);
      const change = loans.recordChange({
        loanId: accepted.loanId,
        effectiveDateIso: "2026-11-22",
        change: { kind: "rate-change", annualInterestRateBasisPoints: 525 },
      });
      const correction = loans.correctChange({
        action: "void",
        loanId: accepted.loanId,
        targetEventId: change.id,
      });

      expect(() => importer.confirmUndo(staleUndo.previewId)).toThrow(/changed after undo preview/i);
      expect(importer.listEvidenceSummaries()).toMatchObject([{ id: accepted.id, isActive: true }]);
      expect(loans.listChanges(accepted.loanId)).toEqual([change, correction]);

      const freshUndo = importer.previewUndo(accepted.loanId);
      expect(freshUndo.conflicts).toEqual([]);
      expect(importer.confirmUndo(freshUndo.previewId).restoredVersionId).toBeNull();
      expect(database.listSourceOnlyLoanRecords(household.id)).toMatchObject([{ id: accepted.loanId }]);
      expect(loans.listChanges(accepted.loanId)).toEqual([change, correction]);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("preserves a rolling 2026-to-2028 refresh until an explicitly effective replacement", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-rolling-refresh-"));
    const databasePath = join(directory, "ledger.sqlite");
    let database = createLocalLedgerDatabase({ dbPath: databasePath });
    try {
      const { household, account } = database.createInitialHouseholdAndAccount({
        householdName: "Synthetic household", accountName: "Current", currencyCode: "NOK",
      });
      for (const loanId of ["rolling-original", "rolling-other"]) {
        database.createLoanRecord({
          id: loanId, householdId: household.id, label: loanId, principalMinor: 10_000_000,
          annualInterestRateBasisPoints: 500, termMonths: 300, paymentAmountMinor: 110_000,
          paymentFrequency: "monthly", currencyCode: "NOK",
          createdAtIso: "2026-01-01T00:00:00.000Z", responsibilityShareBasisPoints: 10_000,
        });
      }
      const protectedRecords = addProtectedRecords(database, household.id, account.id);
      let nextId = 0;
      let importTime = new Date("2026-11-25T12:00:00.000Z");
      const importer = createMortgageBankImportService(database, {
        createId: () => `rolling-refresh-${++nextId}`,
        now: () => importTime,
      });
      const fixtures = join(process.cwd(), "tests", "fixtures", "synthetic");
      const details2026 = join(fixtures, "rogaland-2026-11-mortgage-details-dated.html");
      const details2028 = join(directory, "details-2028.html");
      const detailsChanged = join(directory, "details-changed-2028.html");
      const details = readFileSync(details2026, "utf8");
      writeFileSync(details2028, details.replace("21.11.2026", "21.11.2028"), "utf8");
      writeFileSync(detailsChanged, details.replace("21.11.2026", "22.11.2028"), "utf8");
      const schedule2026 = join(directory, "plan-2026.html");
      const scheduleChanged = join(directory, "plan-changed-2028.html");
      const schedule = readFileSync(join(fixtures, "rogaland-2026-11-mortgage-schedule.html"), "utf8")
        .replaceAll("2026", "2028");
      writeFileSync(schedule2026, schedule, "utf8");
      writeFileSync(scheduleChanged, schedule
        .replace("<td>1 000,00</td><td>89,00</td>", "<td>1 000,00</td><td>99,00</td>")
        .replace("<td>1 099,00</td>", "<td>1 109,00</td>")
        .replace("</tbody>", `
          <tr><th scope="rowgroup" colspan="6">2029</th></tr>
          <tr><td>Januar 2029</td><td>1 000,00</td><td>88,00</td><td>10,00</td>
          <td>1 098,00</td><td>97 000,00</td></tr>
        </tbody>`), "utf8");
      const preview = (loanId: string, detailPath: string, schedulePath: string) =>
        importer.previewFiles({
          filePaths: [detailPath, schedulePath],
          target: { kind: "existing", loanId },
          attachmentConfirmed: true,
        });

      const first = importer.acceptPreview(
        (await preview("rolling-original", details2026, schedule2026)).previewId,
        false, false, { kind: "new-baseline" }
      );
      const terms = importer.getManualTerms(first.loanId);
      importer.saveManualTermCorrection({
        loanId: first.loanId, field: "originalPrincipalMinor", value: 10_500_000,
        expectedRevision: terms.revision, decision: "manual",
      });
      importTime = new Date("2028-11-25T12:00:00.000Z");
      const unchanged = await preview(first.loanId, details2028, schedule2026);
      expect(unchanged.refreshComparison).toMatchObject({
        status: "comparable", unchangedPeriods: ["2028-11", "2028-12"], changedPeriods: [],
      });
      const unchangedVersion = importer.acceptPreview(unchanged.previewId, false, true, { kind: "same-loan" });
      const changed = await preview(first.loanId, detailsChanged, scheduleChanged);
      expect(changed.refreshComparison).toMatchObject({
        status: "comparable", unchangedPeriods: ["2028-11"],
        changedPeriods: [expect.objectContaining({ period: "2028-12" })],
        addedFutureCoverage: ["2029-01"],
      });
      const latest = importer.acceptPreview(changed.previewId, false, true, { kind: "same-loan" });
      expect(importer.getManualTerms(first.loanId).fields.originalPrincipalMinor.manualValue).toBe(10_500_000);
      expect(database.listMortgageEvidenceVersions(household.id, first.loanId)
        .map((version) => version.id)).toEqual([first.id, unchangedVersion.id, latest.id]);
      expect(importer.listEvidenceSummaries().find((summary) => summary.id === latest.id))
        .toMatchObject({ isActive: true, retiredSchedulePeriodKeys: [] });

      importer.acceptPreview(
        (await preview("rolling-other", details2026, schedule2026)).previewId,
        false, false, { kind: "new-baseline" }
      );
      const additional = await preview("rolling-other", details2028, schedule2026);
      importer.acceptPreview(additional.previewId, false, false, {
        kind: "additional-borrowing", relatedLoanId: first.loanId,
      });
      expect(importer.listEvidenceSummaries().find((summary) => summary.id === latest.id)
        ?.retiredSchedulePeriodKeys).toEqual([]);
      const replacement = await preview("rolling-other", detailsChanged, scheduleChanged);
      importer.acceptPreview(replacement.previewId, false, false, {
        kind: "replacement", replacedLoanId: first.loanId, effectiveDateIso: "2028-12-01",
      });
      expect(importer.listEvidenceSummaries().find((summary) => summary.id === latest.id))
        .toMatchObject({
          retiredSchedulePeriodKeys: ["2028-12", "2029-01"],
          monthlyObligationIdentities: [{ loanId: first.loanId, year: 2028, month: 11 }],
        });
      const snapshot = database.loadLedgerSnapshotData();
      const snapshotPath = join(directory, "rolling-backup.json");
      createBackupSnapshot({ ...snapshot, outputPath: snapshotPath });
      const restored = restoreBackupSnapshot({ snapshotPath });
      expect(restored.mortgageEvidenceVersions).toHaveLength(snapshot.mortgageEvidenceVersions!.length);
      expect(restored.mortgageEvidenceVersions).toEqual(expect.arrayContaining(snapshot.mortgageEvidenceVersions!));
      expect(restored.mortgageEvidenceLifecycleEvents)
        .toHaveLength(snapshot.mortgageEvidenceLifecycleEvents!.length);
      expect(restored.mortgageEvidenceLifecycleEvents)
        .toEqual(expect.arrayContaining(snapshot.mortgageEvidenceLifecycleEvents!));
      expect(restored.mortgageManualTermCorrections).toEqual(snapshot.mortgageManualTermCorrections);
      const recovered = createLocalLedgerDatabase({ dbPath: join(directory, "rolling-recovered.sqlite") });
      try {
        recovered.replaceLedgerSnapshotData(restored);
        const recoveredImporter = createMortgageBankImportService(recovered);
        expect(recoveredImporter.listEvidenceSummaries().find((summary) => summary.id === latest.id))
          .toMatchObject({ isActive: true, retiredSchedulePeriodKeys: ["2028-12", "2029-01"] });
        expect(recoveredImporter.getManualTerms(first.loanId).fields.originalPrincipalMinor.manualValue)
          .toBe(10_500_000);
        expect(recovered.getTransactionById(protectedRecords.transaction.id)).toEqual(protectedRecords.transaction);
      } finally {
        recovered.close();
      }
      database.close();
      database = createLocalLedgerDatabase({ dbPath: databasePath });
      const reopenedImporter = createMortgageBankImportService(database);
      expect(reopenedImporter.listEvidenceSummaries().find((summary) => summary.id === latest.id))
        .toMatchObject({ isActive: true, retiredSchedulePeriodKeys: ["2028-12", "2029-01"] });
      expect(reopenedImporter.getManualTerms(first.loanId).fields.originalPrincipalMinor.manualValue)
        .toBe(10_500_000);
      expect(database.getTransactionById(protectedRecords.transaction.id)).toEqual(protectedRecords.transaction);
      expect(database.loadLedgerSnapshotData().accountBalanceCheckpoints).toContainEqual(protectedRecords.checkpoint);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("deduplicates undone replacement evidence without collapsing an additional borrowing decision", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-continuity-"));
    const database = createLocalLedgerDatabase({ dbPath: join(directory, "ledger.sqlite") });
    let id = 0;
    try {
      const { household } = database.createInitialHouseholdAndAccount({
        householdName: "Synthetic household",
        accountName: "Current",
        currencyCode: "NOK",
      });
      for (const loanId of ["loan-original", "loan-replacement"]) {
        database.createLoanRecord({
          id: loanId,
          householdId: household.id,
          label: loanId,
          principalMinor: 10_000_000,
          annualInterestRateBasisPoints: 500,
          termMonths: 300,
          paymentAmountMinor: 110_000,
          paymentFrequency: "monthly",
          currencyCode: "NOK",
          createdAtIso: "2026-01-01T00:00:00.000Z",
          responsibilityShareBasisPoints: 10_000,
        });
      }
      const service = createMortgageBankImportService(database, {
        createId: () => `continuity-${++id}`,
        now: () => new Date("2026-11-25T12:00:00.000Z"),
      });
      const fixtures = join(process.cwd(), "tests", "fixtures", "synthetic");
      const detailsPath = join(fixtures, "rogaland-2026-11-mortgage-details-dated.html");
      const schedulePath = join(fixtures, "rogaland-2026-11-mortgage-schedule.html");
      const laterDetailsPath = join(directory, "later-details.html");
      writeFileSync(
        laterDetailsPath,
        readFileSync(detailsPath, "utf8").replace("21.11.2026", "23.11.2026"),
        "utf8"
      );

      for (const loanId of ["loan-original", "loan-replacement"]) {
        const preview = await service.previewFiles({
          filePaths: [detailsPath, schedulePath],
          target: { kind: "existing", loanId },
          attachmentConfirmed: true,
        });
        service.acceptPreview(
          preview.previewId,
          false,
          false,
          { kind: "new-baseline" }
        );
      }

      const originalRefreshPreview = await service.previewFiles({
        filePaths: [laterDetailsPath, schedulePath],
        target: { kind: "existing", loanId: "loan-original" },
        attachmentConfirmed: true,
      });
      service.acceptPreview(
        originalRefreshPreview.previewId,
        false,
        false,
        { kind: "same-loan" }
      );
      const replacementPreview = await service.previewFiles({
        filePaths: [laterDetailsPath, schedulePath],
        target: { kind: "existing", loanId: "loan-replacement" },
        attachmentConfirmed: true,
      });
      expect(() => service.acceptPreview(
        replacementPreview.previewId,
        false,
        false,
        {
          kind: "replacement",
          replacedLoanId: "loan-replacement",
          effectiveDateIso: "2026-12-01",
        }
      )).toThrow("Choose an existing loan to replace and a valid effective date.");
      const replacement = service.acceptPreview(
        replacementPreview.previewId,
        false,
        false,
        {
          kind: "replacement",
          replacedLoanId: "loan-original",
          effectiveDateIso: "2026-12-01",
        }
      );
      expect(service.listEvidenceSummaries()
        .find((summary) => summary.loanId === "loan-original" && summary.isActive)
        ?.retiredSchedulePeriodKeys).toEqual(["2026-12"]);
      expect(service.listEvidenceSummaries()
        .find((summary) => summary.loanId === "loan-original" && summary.isActive)
        ?.monthlyObligationIdentities).toEqual([
          { loanId: "loan-original", year: 2026, month: 11 },
        ]);
      const replacementSnapshotPath = join(directory, "replacement-backup.json");
      createBackupSnapshot({
        ...database.loadLedgerSnapshotData(),
        outputPath: replacementSnapshotPath,
      });
      expect(restoreBackupSnapshot({ snapshotPath: replacementSnapshotPath })
        .mortgageEvidenceLifecycleEvents)
        .toContainEqual(expect.objectContaining({
          versionId: replacement.id,
          continuityDecision: {
            kind: "replacement",
            replacedLoanId: "loan-original",
            effectiveDateIso: "2026-12-01",
          },
        }));

      const predecessorUndo = service.previewUndo("loan-original");
      expect(predecessorUndo.conflicts).toEqual([]);
      service.confirmUndo(predecessorUndo.previewId);
      expect(service.listEvidenceSummaries()
        .find((summary) => summary.loanId === "loan-original" && summary.isActive))
        .toMatchObject({
          versionNumber: 1,
          retiredSchedulePeriodKeys: ["2026-12"],
          monthlyObligationIdentities: [{ loanId: "loan-original", year: 2026, month: 11 }],
        });
      const staleOriginalUndo = service.previewUndo("loan-original");
      service.confirmUndo(service.previewUndo("loan-replacement").previewId);
      expect(service.listEvidenceSummaries()
        .find((summary) => summary.loanId === "loan-original" && summary.isActive)
        ?.retiredSchedulePeriodKeys).toEqual([]);
      expect(service.listEvidenceSummaries()
        .find((summary) => summary.loanId === "loan-original" && summary.isActive)
        ?.monthlyObligationIdentities).toEqual([
          { loanId: "loan-original", year: 2026, month: 11 },
          { loanId: "loan-original", year: 2026, month: 12 },
        ]);
      expect(() => service.confirmUndo(staleOriginalUndo.previewId))
        .toThrow(/changed after undo preview/i);

      const repeatedReplacementPreview = await service.previewFiles({
        filePaths: [laterDetailsPath, schedulePath],
        target: { kind: "existing", loanId: "loan-replacement" },
        attachmentConfirmed: true,
      });
      const repeatedReplacement = service.acceptPreview(
        repeatedReplacementPreview.previewId,
        false,
        false,
        {
          kind: "replacement",
          replacedLoanId: "loan-original",
          effectiveDateIso: "2026-12-01",
        }
      );
      expect(repeatedReplacement.id).toBe(replacement.id);
      expect(database.listMortgageEvidenceVersions(
        household.id,
        "loan-replacement"
      )).toHaveLength(2);
      expect(service.listEvidenceSummaries()
        .find((summary) => summary.loanId === "loan-replacement" && summary.isActive)
        ?.versionNumber).toBe(1);

      const additionalBorrowingPreview = await service.previewFiles({
        filePaths: [laterDetailsPath, schedulePath],
        target: { kind: "existing", loanId: "loan-replacement" },
        attachmentConfirmed: true,
      });
      const additionalBorrowing = service.acceptPreview(
        additionalBorrowingPreview.previewId,
        false,
        false,
        {
          kind: "additional-borrowing",
          relatedLoanId: "loan-original",
        }
      );
      expect(additionalBorrowing.id).not.toBe(replacement.id);
      expect(database.listMortgageEvidenceVersions(
        household.id,
        "loan-replacement"
      )).toHaveLength(3);
      expect(service.listEvidenceSummaries()
        .find((summary) => summary.loanId === "loan-original" && summary.isActive)
        ?.invalidatedSchedulePeriodKeys).toEqual([]);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("recalculates comparable overlap after confirming an unverified attachment", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-confirm-refresh-"));
    const database = createLocalLedgerDatabase({ dbPath: join(directory, "ledger.sqlite") });
    let id = 0;
    try {
      database.createInitialHouseholdAndAccount({
        householdName: "Synthetic household",
        accountName: "Current",
        currencyCode: "NOK",
      });
      const fixtureDirectory = join(process.cwd(), "tests", "fixtures", "synthetic");
      const filePaths = [
        "rogaland-2026-11-mortgage-details-dated.html",
        "rogaland-2026-11-mortgage-schedule.html",
      ].map((fileName) => {
        const path = join(directory, fileName);
        writeFileSync(path, readFileSync(join(fixtureDirectory, fileName), "utf8")
          .replace("<dt>Lånenummer</dt><dd>loan-123</dd>", ""), "utf8");
        return path;
      });
      const service = createMortgageBankImportService(database, {
        createId: () => `confirm-refresh-${++id}`,
        now: () => new Date("2026-11-21T12:00:00.000Z"),
      });
      const first = await service.previewFiles({
        filePaths,
        target: { kind: "new-source-only", label: "Synthetic mortgage", currencyCode: "NOK" },
        attachmentConfirmed: true,
      });
      const original = service.acceptPreview(first.previewId);
      const refresh = await service.previewFiles({
        filePaths,
        target: { kind: "existing", loanId: original.loanId },
        attachmentConfirmed: false,
      });
      expect(refresh.attachment?.status).toBe("confirmation-required");
      expect(refresh.refreshComparison?.status).toBe("identity-unavailable");
      const confirmed = service.confirmAttachmentPreview(refresh.previewId);
      expect(confirmed.refreshComparison?.status).toBe("comparable");
      expect(service.acceptPreview(
        confirmed.previewId, false, false, { kind: "same-loan" }
      ).id).toBe(original.id);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("retains older and undated evidence without replacing a newer dated active version", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-older-"));
    const database = createLocalLedgerDatabase({ dbPath: join(directory, "ledger.sqlite") });
    let id = 0;
    try {
      const { household } = database.createInitialHouseholdAndAccount({
        householdName: "Synthetic household",
        accountName: "Current",
        currencyCode: "NOK",
      });
      database.createLoanRecord({
        id: "loan-older",
        householdId: household.id,
        label: "Synthetic mortgage",
        principalMinor: 10_000_000,
        annualInterestRateBasisPoints: 500,
        termMonths: 300,
        paymentAmountMinor: 110_000,
        paymentFrequency: "monthly",
        currencyCode: "NOK",
        createdAtIso: "2026-01-01T00:00:00.000Z",
        responsibilityShareBasisPoints: 10_000,
      });
      const service = createMortgageBankImportService(database, {
        createId: () => `older-${++id}`,
        now: () => new Date("2026-11-25T12:00:00.000Z"),
      });
      const fixture = join(process.cwd(), "tests", "fixtures", "synthetic",
        "rogaland-2026-11-mortgage-details-dated.html");
      const original = readFileSync(fixture, "utf8");
      const currentPath = join(directory, "current.html");
      const olderPath = join(directory, "older.html");
      const undatedPath = join(directory, "undated.html");
      writeFileSync(currentPath, original.replace("21.11.2026", "23.11.2026"), "utf8");
      writeFileSync(olderPath, original, "utf8");
      writeFileSync(undatedPath, original.replace(
        "<dt>Utskriftsdato</dt><dd>21.11.2026</dd>", ""
      ), "utf8");
      const preview = (filePath: string, attachmentConfirmed = true) => service.previewFiles({
        filePaths: [filePath],
        target: { kind: "existing", loanId: "loan-older" },
        attachmentConfirmed,
      });
      const current = await preview(currentPath);
      const active = service.acceptPreview(current.previewId);
      const older = await preview(olderPath, false);
      expect(older.attachment?.status).toBe("verified");
      expect(older.reviewState).toBe("details-checks-passed");
      expect(older.refreshComparison?.status).toBe("no-comparable-overlap");
      expect(() => service.acceptPreview(older.previewId, false, false, { kind: "same-loan" }))
        .toThrow(/new evidence baseline/i);
      const historical = service.acceptPreview(
        older.previewId, false, false, { kind: "new-baseline" }
      );
      const repeatOlder = await preview(olderPath, false);
      expect(service.acceptPreview(repeatOlder.previewId, false, false, { kind: "new-baseline" }).id)
        .toBe(historical.id);
      const undated = await preview(undatedPath);
      expect(undated.refreshComparison?.status).toBe("identity-unavailable");
      expect(() => service.acceptPreview(undated.previewId, false, false, { kind: "same-loan" }))
        .toThrow(/new evidence baseline/i);
      service.acceptPreview(undated.previewId, false, false, { kind: "new-baseline" });

      expect(database.listMortgageEvidenceVersions(household.id, "loan-older")).toHaveLength(3);
      expect(service.listEvidenceSummaries().filter((summary) => summary.isActive)
        .map((summary) => summary.id)).toEqual([active.id]);
      expect(service.previewUndo("loan-older").selectedVersionId).toBe(active.id);
      const snapshotPath = join(directory, "older-backup.json");
      createBackupSnapshot({ ...database.loadLedgerSnapshotData(), outputPath: snapshotPath });
      const restored = restoreBackupSnapshot({ snapshotPath });
      expect(restored.mortgageEvidenceVersions).toHaveLength(3);
      expect(restored.mortgageEvidenceLifecycleEvents).toEqual(
        database.listMortgageEvidenceLifecycleEvents(household.id, "loan-older")
      );
      const incompatible = JSON.parse(readFileSync(snapshotPath, "utf8")) as {
        metadata: { version: string };
      };
      incompatible.metadata.version = "21";
      writeFileSync(snapshotPath, JSON.stringify(incompatible), "utf8");
      expect(() => restoreBackupSnapshot({ snapshotPath })).toThrow(/Unsupported snapshot version/);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("maps a readable schedule locally and reuses the saved mapping after columns are reordered", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-assisted-mapping-"));
    const databasePath = join(directory, "ledger.sqlite");
    const firstSchedulePath = join(directory, "schedule-original.html");
    const reorderedSchedulePath = join(directory, "schedule-reordered.html");
    const source = (headers: readonly string[], rows: readonly (readonly string[])[]) => `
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
    const original = source(headers, [
      ["Januar 2026", "1 000,00", "90,00", "10,00", "1 100,00", "99 000,00"],
      ["Februar 2026", "1 000,00", "89,00", "10,00", "1 099,00", "98 000,00"],
    ]);
    const reordered = source([
      "Remaining amount",
      "Total due",
      "Payment month",
      "Service charge",
      "Interest charge",
      "Principal component",
    ], [
      ["99 000,00", "1 100,00", "Januar 2026", "10,00", "90,00", "1 000,00"],
      ["98 000,00", "1 099,00", "Februar 2026", "10,00", "89,00", "1 000,00"],
    ]);
    writeFileSync(firstSchedulePath, original, "utf8");
    writeFileSync(reorderedSchedulePath, reordered, "utf8");
    const database = createLocalLedgerDatabase({ dbPath: databasePath });

    try {
      const { household } = database.createInitialHouseholdAndAccount({
        householdName: "Synthetic household",
        accountName: "Current",
        currencyCode: "NOK",
      });
      const service = createMortgageBankImportService(database, {
        maxBytesPerFile: 10_000,
        parserLimits: { maxSourceCharacters: 10_000, maxElements: 100, maxDepth: 20 },
        createId: (() => {
          let id = 0;
          return () => `assisted-mapping-${++id}`;
        })(),
        now: () => new Date("2026-11-21T12:00:00.000Z"),
      });
      const initialRequest = service.previewFiles({
        filePaths: [firstSchedulePath],
        target: { kind: "new-source-only", label: "Mapped mortgage", currencyCode: "NOK" },
        attachmentConfirmed: true,
      });
      await expect(initialRequest).resolves.toMatchObject({
        reviewState: "unsupported",
        mappingCandidates: [{
          sourceIndex: 0,
          candidate: {
            sourceHeaders: headers,
            recordCount: 2,
            periodGrouping: "year-in-each-period",
          },
        }],
      });
      const initial = await initialRequest;
      expect(typeof service.applyScheduleMapping).toBe("function");
      const mapped = await service.applyScheduleMapping({
        previewId: initial.previewId,
        sourceIndex: 0,
        variantName: "Synthetic redesigned schedule",
        mapping: {
          role: "schedule",
          periodGrouping: "year-in-each-period",
          sourceHeaders: headers,
          fieldHeaders: {
            period: "Payment month",
            principal: "Principal component",
            interest: "Interest charge",
            fee: "Service charge",
            payment: "Total due",
            closingBalance: "Remaining amount",
          },
        },
      });

      expect(mapped).toMatchObject({
        reviewState: "schedule-checks-passed",
        acceptedSchedulePeriodKeys: ["2026-01", "2026-02"],
        appliedMapping: { variantName: "Synthetic redesigned schedule" },
      });
      expect(database.listMortgageBankLayoutMappings(household.id)).toHaveLength(1);
      writeFileSync(firstSchedulePath, `${original}\n<!-- changed after preview -->`, "utf8");
      await expect(service.revalidatePreview(mapped.previewId))
        .rejects.toThrow("Mortgage source file changed after preview.");
      writeFileSync(firstSchedulePath, original, "utf8");
      const acceptancePreview = await service.previewFiles({
        filePaths: [firstSchedulePath],
        target: { kind: "new-source-only", label: "Mapped mortgage", currencyCode: "NOK" },
        attachmentConfirmed: true,
      });
      expect(acceptancePreview.appliedMapping?.variantName).toBe("Synthetic redesigned schedule");
      const accepted = service.acceptPreview(acceptancePreview.previewId);
      const initialTerms = service.getManualTerms(accepted.loanId);
      service.saveManualTermCorrection({
        loanId: accepted.loanId,
        field: "originalPrincipalMinor",
        value: 10_500_000,
        expectedRevision: initialTerms.revision,
        decision: "manual",
      });

      const reorderedPreview = await service.previewFiles({
        filePaths: [reorderedSchedulePath],
        target: { kind: "new-source-only", label: "Mapped mortgage", currencyCode: "NOK" },
        attachmentConfirmed: true,
      });
      expect(reorderedPreview).toMatchObject({
        reviewState: "schedule-checks-passed",
        appliedMapping: { variantName: "Synthetic redesigned schedule" },
        documents: [{
          role: "schedule",
          parsedDocument: {
            scheduleRows: [
              { period: { granularity: "monthly", year: 2026, month: 1 }, paymentMinor: 110_000 },
              { period: { granularity: "monthly", year: 2026, month: 2 }, paymentMinor: 109_900 },
            ],
          },
        }],
      });
      const savedMapping = database.listMortgageBankLayoutMappings(household.id)[0];
      if (savedMapping === undefined) throw new Error("Expected the saved mortgage layout.");
      const incompatiblePath = join(directory, "incompatible-grouping.html");
      writeFileSync(incompatiblePath, original
        .replace("</tr>", '</tr><tr><th scope="rowgroup" colspan="6">2026</th></tr>')
        .replace("Januar 2026", "Januar")
        .replace("Februar 2026", "Februar"), "utf8");
      const beforeIncompatible = database.loadLedgerSnapshotData();
      const incompatible = await service.previewFiles({
        filePaths: [incompatiblePath],
        target: { kind: "existing", loanId: accepted.loanId },
        attachmentConfirmed: true,
      });
      expect(incompatible.reviewState).toBe("unsupported");
      expect(incompatible.appliedMapping).toBeUndefined();
      expect(() => service.acceptPreview(incompatible.previewId))
        .toThrow("Mortgage import preview is not ready for acceptance.");
      expect(database.loadLedgerSnapshotData()).toEqual(beforeIncompatible);
      expect(database.listMortgageEvidenceVersions(household.id, accepted.loanId)).toEqual([accepted]);
      expect(database.listMortgageBankLayoutMappings(household.id)).toEqual([savedMapping]);
      expect(service.getManualTerms(accepted.loanId).fields.originalPrincipalMinor.manualValue)
        .toBe(10_500_000);

      const existingTarget = { kind: "existing" as const, loanId: accepted.loanId };
      const identical = await service.previewFiles({
        filePaths: [firstSchedulePath], target: existingTarget, attachmentConfirmed: true,
      });
      expect(service.acceptPreview(identical.previewId, false, false, { kind: "new-baseline" }).id)
        .toBe(accepted.id);
      const equivalent = await service.previewFiles({
        filePaths: [reorderedSchedulePath], target: existingTarget, attachmentConfirmed: true,
      });
      expect(service.acceptPreview(equivalent.previewId, false, false, { kind: "new-baseline" }).id)
        .toBe(accepted.id);
      const expandedPath = join(directory, "schedule-expanded.html");
      writeFileSync(expandedPath, source(headers, [
        ["Januar 2026", "1 000,00", "90,00", "10,00", "1 100,00", "99 000,00"],
        ["Februar 2026", "1 000,00", "89,00", "10,00", "1 099,00", "98 000,00"],
        ["Mars 2026", "1 000,00", "88,00", "10,00", "1 098,00", "97 000,00"],
      ]), "utf8");
      const datedDetails = readFileSync(join(process.cwd(), "tests", "fixtures", "synthetic",
        "rogaland-2026-11-mortgage-details-dated.html"), "utf8");
      const newerDetailsPath = join(directory, "mapping-newer-details.html");
      const olderDetailsPath = join(directory, "mapping-older-details.html");
      const undatedDetailsPath = join(directory, "mapping-undated-details.html");
      writeFileSync(newerDetailsPath, datedDetails.replace("21.11.2026", "01.01.2026"), "utf8");
      writeFileSync(olderDetailsPath, datedDetails.replace("21.11.2026", "01.01.2025"), "utf8");
      writeFileSync(undatedDetailsPath, datedDetails.replace(
        "<dt>Utskriftsdato</dt><dd>21.11.2026</dd>", ""
      ), "utf8");
      const newerPreview = await service.previewFiles({
        filePaths: [newerDetailsPath, expandedPath], target: existingTarget, attachmentConfirmed: true,
      });
      expect(newerPreview).toMatchObject({
        acceptedSchedulePeriodKeys: ["2026-01", "2026-02", "2026-03"],
        appliedMapping: { variantName: savedMapping.variantName },
      });
      const newerVersion = service.acceptPreview(
        newerPreview.previewId, false, true, { kind: "new-baseline" }
      );
      for (const detailPath of [olderDetailsPath, undatedDetailsPath]) {
        const historical = await service.previewFiles({
          filePaths: [detailPath, expandedPath], target: existingTarget, attachmentConfirmed: true,
        });
        service.acceptPreview(historical.previewId, false, true, { kind: "new-baseline" });
      }
      expect(service.listEvidenceSummaries().filter((summary) => summary.isActive)
        .map((summary) => summary.id)).toEqual([newerVersion.id]);
      expect(database.listMortgageEvidenceVersions(household.id, accepted.loanId)
        .map((version) => version.sourceAsOfDateIso))
        .toEqual([null, "2026-01-01", "2025-01-01", null]);
      const beforeRecovery = database.loadLedgerSnapshotData();
      const snapshotPath = join(directory, "mapping-provenance-backup.json");
      createBackupSnapshot({ ...beforeRecovery, outputPath: snapshotPath });
      const restored = restoreBackupSnapshot({ snapshotPath });
      expect(restored.mortgageEvidenceVersions).toEqual(beforeRecovery.mortgageEvidenceVersions);
      expect(restored.mortgageBankLayoutMappings).toEqual([savedMapping]);
      expect(restored.mortgageManualTermCorrections)
        .toEqual(beforeRecovery.mortgageManualTermCorrections);
      const recovered = createLocalLedgerDatabase({ dbPath: join(directory, "mapping-recovered.sqlite") });
      try {
        recovered.replaceLedgerSnapshotData(restored);
        const recoveredImporter = createMortgageBankImportService(recovered);
        expect(recovered.listMortgageBankLayoutMappings(household.id)).toEqual([savedMapping]);
        expect(recovered.listMortgageEvidenceVersions(household.id, accepted.loanId))
          .toEqual(database.listMortgageEvidenceVersions(household.id, accepted.loanId));
        expect(recoveredImporter.listEvidenceSummaries().filter((summary) => summary.isActive)
          .map((summary) => summary.id)).toEqual([newerVersion.id]);
        expect(recoveredImporter.getManualTerms(accepted.loanId).fields.originalPrincipalMinor.manualValue)
          .toBe(10_500_000);
      } finally {
        recovered.close();
      }
      const reopened = createLocalLedgerDatabase({ dbPath: databasePath });
      try {
        expect(reopened.listMortgageEvidenceVersions(household.id, accepted.loanId))
          .toEqual(database.listMortgageEvidenceVersions(household.id, accepted.loanId));
        expect(reopened.listMortgageBankLayoutMappings(household.id)).toEqual([savedMapping]);
        expect(createMortgageBankImportService(reopened).getManualTerms(accepted.loanId)
          .fields.originalPrincipalMinor.manualValue).toBe(10_500_000);
      } finally {
        reopened.close();
      }

      database.saveMortgageBankLayoutMapping({
        ...savedMapping,
        variantName: "Changed after preview",
        updatedAtIso: "2026-11-22T12:00:00.000Z",
      });
      await expect(service.revalidatePreview(reorderedPreview.previewId))
        .rejects.toThrow("Mortgage schedule mapping changed after preview.");
      service.cancelPreview(reorderedPreview.previewId);
      service.cancelPreview(mapped.previewId);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("persists local layout mappings across database reopen", () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-layout-mapping-"));
    const databasePath = join(directory, "ledger.sqlite");
    const database = createLocalLedgerDatabase({ dbPath: databasePath });
    let databaseClosed = false;
    const mapping: MortgageBankLayoutMapping = {
      id: "mapping-layout-1",
      householdId: "household-placeholder",
      variantName: "Synthetic redesigned schedule",
      role: "schedule",
      periodGrouping: "year-in-each-period",
      sourceHeaders: [
        "Payment month",
        "Principal component",
        "Interest charge",
        "Service charge",
        "Total due",
        "Remaining amount",
      ],
      fieldHeaders: {
        period: "Payment month",
        principal: "Principal component",
        interest: "Interest charge",
        fee: "Service charge",
        payment: "Total due",
        closingBalance: "Remaining amount",
      },
      createdAtIso: "2026-11-21T12:00:00.000Z",
      updatedAtIso: "2026-11-21T12:00:00.000Z",
    };

    try {
      const { household } = database.createInitialHouseholdAndAccount({
        householdName: "Synthetic household",
        accountName: "Current",
        currencyCode: "NOK",
      });
      const storedMapping = { ...mapping, householdId: household.id };
      expect(typeof database.saveMortgageBankLayoutMapping).toBe("function");
      expect(typeof database.listMortgageBankLayoutMappings).toBe("function");
      database.saveMortgageBankLayoutMapping(storedMapping);
      expect(database.listMortgageBankLayoutMappings(household.id)).toEqual([storedMapping]);
      const snapshotPath = join(directory, "mapping-backup.json");
      createBackupSnapshot({
        ...database.loadLedgerSnapshotData(),
        outputPath: snapshotPath,
      });
      expect(restoreBackupSnapshot({ snapshotPath }).mortgageBankLayoutMappings)
        .toEqual([storedMapping]);
      database.close();
      databaseClosed = true;

      const reopenedDatabase = createLocalLedgerDatabase({ dbPath: databasePath });
      try {
        expect(reopenedDatabase.listMortgageBankLayoutMappings(household.id))
          .toEqual([storedMapping]);
      } finally {
        reopenedDatabase.close();
      }
    } finally {
      if (!databaseClosed) database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("accepts only individually validated schedule periods from partial evidence", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-partial-scope-"));
    const databasePath = join(directory, "ledger.sqlite");
    const scheduleFilePath = join(directory, "schedule.html");
    const schedule = `
      <h1>Nedbetalingsplan</h1>
      <table>
        <tr>
          <th>Termin</th><th>Avdrag</th><th>Renter</th><th>Gebyr</th>
          <th>Terminbeløp</th><th>Restgjeld</th>
        </tr>
        <tr>
          <td>Januar 2026</td><td>1 000,00</td><td>90,00</td><td>10,00</td>
          <td>1 100,00</td><td>99 000,00</td>
        </tr>
        <tr>
          <td>Februar 2026</td><td>1 000,00</td><td>90,00</td><td>10,00</td>
          <td>1 100,00</td><td>98 000,00</td>
        </tr>
        <tr>
          <td>Mars 2026</td><td>1 000,00</td><td>90,00</td><td>10,00</td>
          <td>1 100,01</td><td>97 000,00</td>
        </tr>
      </table>
    `;
    writeFileSync(scheduleFilePath, schedule, "utf8");
    const database = createLocalLedgerDatabase({ dbPath: databasePath });
    let reopened: ReturnType<typeof createLocalLedgerDatabase> | undefined;
    let databaseIsOpen = true;

    try {
      database.createInitialHouseholdAndAccount({
        householdName: "Synthetic household",
        accountName: "Current",
        currencyCode: "NOK",
      });
      const service = createMortgageBankImportService(database, {
        maxBytesPerFile: 10_000,
        parserLimits: { maxSourceCharacters: 10_000, maxElements: 100, maxDepth: 20 },
        createId: (() => {
          let id = 0;
          return () => `partial-scope-${++id}`;
        })(),
        now: () => new Date("2026-11-21T12:00:00.000Z"),
      });
      const preview = await service.previewFiles({
        filePaths: [scheduleFilePath],
        target: { kind: "new-source-only", label: "Partial mortgage", currencyCode: "NOK" },
        attachmentConfirmed: true,
      });

      expect(preview).toMatchObject({
        reviewState: "review-required",
        acceptedSchedulePeriodKeys: ["2026-02"],
        excludedSchedulePeriodKeys: ["2026-01", "2026-03"],
        validation: {
          status: "invalid",
          issues: [
            { code: "opening-balance-unknown", rowIndex: 0 },
            { code: "payment-total-mismatch", rowIndex: 2 },
          ],
        },
      });
      const accepted = service.acceptPreview(preview.previewId, true);
      expect(database.listMortgageEvidenceLifecycleEvents(
        accepted.householdId,
        accepted.loanId
      )[0]).toMatchObject({
        kind: "accept",
        acceptanceScope: {
          documentRoles: ["schedule"],
          schedulePeriodKeys: ["2026-02"],
        },
      });
      expect(service.listEvidenceSummaries()[0]?.monthlyObligationIdentities)
        .toMatchObject([{ year: 2026, month: 2 }]);

      database.close();
      databaseIsOpen = false;
      reopened = createLocalLedgerDatabase({ dbPath: databasePath });
      const reopenedService = createMortgageBankImportService(reopened);
      expect(reopened.listMortgageEvidenceLifecycleEvents(
        accepted.householdId,
        accepted.loanId
      )[0]).toMatchObject({
        kind: "accept",
        acceptanceScope: {
          documentRoles: ["schedule"],
          schedulePeriodKeys: ["2026-02"],
        },
      });
      expect(reopenedService.listEvidenceSummaries()[0]?.monthlyObligationIdentities)
        .toEqual([{ loanId: "partial-scope-1", year: 2026, month: 2 }]);
    } finally {
      if (databaseIsOpen) database.close();
      reopened?.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("invalidates only affected schedule periods after an effective-dated change and correction", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-period-validity-"));
    const databasePath = join(directory, "ledger.sqlite");
    const database = createLocalLedgerDatabase({ dbPath: databasePath });
    const loanId = "loan-period-validity";
    let id = 0;
    let timestamp = Date.parse("2026-11-21T12:00:00.000Z");

    try {
      const { household, account } = database.createInitialHouseholdAndAccount({
        householdName: "Synthetic household",
        accountName: "Current",
        currencyCode: "NOK",
      });
      database.createLoanRecord({
        id: loanId,
        householdId: household.id,
        label: "Synthetic mortgage",
        principalMinor: 10_000_000,
        annualInterestRateBasisPoints: 500,
        termMonths: 300,
        paymentAmountMinor: 110_000,
        paymentFrequency: "monthly",
        currencyCode: "NOK",
        createdAtIso: "2026-01-01T00:00:00.000Z",
        responsibilityShareBasisPoints: 10_000,
      });
      const loans = createLoanRegistry(database, {
        createId: () => `period-change-${++id}`,
        now: () => new Date(timestamp += 1_000),
      });
      const service = createMortgageBankImportService(database, {
        maxBytesPerFile: 10_000,
        parserLimits: { maxSourceCharacters: 10_000, maxElements: 100, maxDepth: 20 },
        createId: () => `period-evidence-${++id}`,
        now: () => new Date(timestamp += 1_000),
      });
      const fixtures = join(process.cwd(), "tests", "fixtures", "synthetic");
      const preview = await service.previewFiles({
        filePaths: [
          join(fixtures, "rogaland-2026-11-mortgage-details-dated.html"),
          join(fixtures, "rogaland-2026-11-mortgage-schedule.html"),
        ],
        target: { kind: "existing", loanId },
        attachmentConfirmed: true,
      });
      service.acceptPreview(preview.previewId);
      const { transaction, checkpoint } = addProtectedRecords(database, household.id, account.id);

      loans.recordChange({
        loanId,
        effectiveDateIso: "2026-12-01",
        change: { kind: "rate-change", annualInterestRateBasisPoints: 525 },
      });
      expect(service.listEvidenceSummaries()[0]?.invalidatedSchedulePeriodKeys)
        .toEqual(["2026-12"]);

      const laterDetailsPath = join(directory, "later-details.html");
      writeFileSync(laterDetailsPath, readFileSync(
        join(fixtures, "rogaland-2026-11-mortgage-details-dated.html"), "utf8"
      ).replace("21.11.2026", "23.11.2026"), "utf8");
      const laterPreview = await service.previewFiles({
        filePaths: [laterDetailsPath, join(fixtures, "rogaland-2026-11-mortgage-schedule.html")],
        target: { kind: "existing", loanId },
        attachmentConfirmed: true,
      });
      const later = service.acceptPreview(
        laterPreview.previewId, false, false, { kind: "same-loan" }
      );
      expect(service.listEvidenceSummaries().find((summary) => summary.id === later.id)
        ?.invalidatedSchedulePeriodKeys).toEqual(["2026-12"]);

      const originalChange = loans.listChanges(loanId)[0];
      if (originalChange === undefined) throw new Error("Expected a recorded loan change.");
      const recordedCorrection = loans.correctChange({
        action: "supersede",
        loanId,
        targetEventId: originalChange.id,
        effectiveDateIso: "2026-11-15",
        change: { kind: "rate-change", annualInterestRateBasisPoints: 500 },
      });

      expect(service.listEvidenceSummaries()[0]?.invalidatedSchedulePeriodKeys)
        .toEqual(["2026-11", "2026-12"]);
      expect(database.loadLedgerSnapshotData().transactions).toEqual([transaction]);
      expect(database.listAccountBalanceCheckpoints(account.id)).toEqual([checkpoint]);
      expect(loans.listChanges(loanId)).toHaveLength(2);
      expect(getEffectiveLoanChangeRecords(loans.listChanges(loanId))).toMatchObject([
        { effectiveDateIso: "2026-11-15", change: { annualInterestRateBasisPoints: 500 } },
      ]);
      const correction = getEffectiveLoanChangeRecords(loans.listChanges(loanId))[0];
      if (correction === undefined) throw new Error("Expected an effective correction.");
      const undo = service.previewUndo(loanId);
      expect(undo.conflicts).toEqual([{
        kind: "loan-change",
        eventId: correction.id,
        effectiveDateIso: "2026-11-15",
      }, {
        kind: "predecessor-invalid",
        periodKeys: ["2026-11", "2026-12"],
      }]);
      expect(() => service.confirmUndo(undo.previewId)).toThrow(/resolve.*loan change/i);
      expect(service.listEvidenceSummaries().find((summary) => summary.isActive)?.id).toBe(later.id);

      const correctionReversal = loans.correctChange({ action: "void", loanId, targetEventId: correction.id });
      expect(() => service.confirmUndo(undo.previewId)).toThrow(/changed after undo preview/i);
      const freshUndo = service.previewUndo(loanId);
      expect(freshUndo.conflicts).toEqual([{
        kind: "predecessor-invalid",
        periodKeys: ["2026-12"],
      }]);
      expect(() => service.confirmUndo(freshUndo.previewId)).toThrow(/previous.*evidence/i);
      const originalReversal = loans.correctChange({ action: "void", loanId, targetEventId: originalChange.id });
      const historyBeforeUndo = [originalChange, recordedCorrection, correctionReversal, originalReversal];
      expect(loans.listChanges(loanId)).toEqual(historyBeforeUndo);
      const resolvedUndo = service.previewUndo(loanId);
      expect(resolvedUndo.conflicts).toEqual([]);
      expect(service.confirmUndo(resolvedUndo.previewId).restoredVersionId).not.toBeNull();
      expect(loans.listChanges(loanId)).toEqual(historyBeforeUndo);
      expect(service.confirmUndo(resolvedUndo.previewId).restoredVersionId).not.toBeNull();
      expect(loans.listChanges(loanId)).toEqual(historyBeforeUndo);
      timestamp = Date.parse("2026-11-24T12:00:00.000Z");
      loans.recordChange({
        loanId,
        effectiveDateIso: "2026-11-15",
        change: { kind: "rate-change", annualInterestRateBasisPoints: 525 },
      });
      const preChangeSource = await service.previewFiles({
        filePaths: [laterDetailsPath, join(fixtures, "rogaland-2026-11-mortgage-schedule.html")],
        target: { kind: "existing", loanId },
        attachmentConfirmed: true,
      });
      const preChangeVersion = service.acceptPreview(
        preChangeSource.previewId, false, false, { kind: "same-loan" }
      );
      expect(service.listEvidenceSummaries().find((summary) => summary.id === preChangeVersion.id)
        ?.invalidatedSchedulePeriodKeys).toEqual(["2026-11", "2026-12"]);

      const unreconciledDetailsPath = join(directory, "unreconciled-details.html");
      writeFileSync(unreconciledDetailsPath, readFileSync(laterDetailsPath, "utf8")
        .replace("23.11.2026", "25.11.2026"), "utf8");
      timestamp = Date.parse("2026-11-26T12:00:00.000Z");
      const unreconciledPreview = await service.previewFiles({
        filePaths: [
          unreconciledDetailsPath,
          join(fixtures, "rogaland-2026-11-mortgage-schedule.html"),
        ],
        target: { kind: "existing", loanId },
        attachmentConfirmed: true,
      });
      const unreconciledVersion = service.acceptPreview(
        unreconciledPreview.previewId, false, false, { kind: "same-loan" }
      );
      expect(service.listEvidenceSummaries().find((summary) => summary.id === unreconciledVersion.id)
        ?.invalidatedSchedulePeriodKeys).toEqual(["2026-11", "2026-12"]);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it.each([
    [
      "refinancing",
      { kind: "refinancing", replacementLoanId: null, settlementAmountMinor: null },
    ],
    ["early payoff", { kind: "early-payoff", payoffAmountMinor: null }],
  ] as const)(
    "retires a future bank period after a recorded %s without changing imported figures",
    async (_name, closureChange) => {
      const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-closure-"));
      const databasePath = join(directory, "ledger.sqlite");
      const snapshotPath = join(directory, "backup.json");
      const database = createLocalLedgerDatabase({ dbPath: databasePath });
      const loanId = "loan-recorded-closure";
      let id = 0;
      let timestamp = Date.parse("2026-11-21T12:00:00.000Z");
      let reopenedDatabase: ReturnType<typeof createLocalLedgerDatabase> | undefined;
      let databaseIsOpen = true;

      try {
        const { household, account } = database.createInitialHouseholdAndAccount({
          householdName: "Synthetic household",
          accountName: "Current",
          currencyCode: "NOK",
        });
        database.createLoanRecord({
          id: loanId,
          householdId: household.id,
          label: "Synthetic mortgage",
          principalMinor: 10_000_000,
          annualInterestRateBasisPoints: 500,
          termMonths: 300,
          paymentAmountMinor: 110_000,
          paymentFrequency: "monthly",
          currencyCode: "NOK",
          createdAtIso: "2026-01-01T00:00:00.000Z",
          responsibilityShareBasisPoints: 10_000,
        });
        const registry = createLoanRegistry(database, {
          createId: () => `closure-change-${++id}`,
          now: () => new Date(timestamp += 1_000),
        });
        const service = createMortgageBankImportService(database, {
          maxBytesPerFile: 10_000,
          parserLimits: { maxSourceCharacters: 10_000, maxElements: 100, maxDepth: 20 },
          createId: () => `closure-evidence-${++id}`,
          now: () => new Date(timestamp += 1_000),
        });
        const fixtures = join(process.cwd(), "tests", "fixtures", "synthetic");
        const preview = await service.previewFiles({
          filePaths: [
            join(fixtures, "rogaland-2026-11-mortgage-details-dated.html"),
            join(fixtures, "rogaland-2026-11-mortgage-schedule.html"),
          ],
          target: { kind: "existing", loanId },
          attachmentConfirmed: true,
        });
        const accepted = service.acceptPreview(preview.previewId);
        const originalVersion = database.listMortgageEvidenceVersions(
          household.id, loanId
        ).find((version) => version.id === accepted.id);
        if (originalVersion === undefined) {
          throw new Error("Expected the accepted mortgage evidence version.");
        }
        const originalScheduleRows = originalVersion.documents
          .filter((document) => document.role === "schedule")
          .flatMap((document) => document.parsedDocument.scheduleRows);
        expect(originalScheduleRows).not.toHaveLength(0);
        const { transaction, checkpoint } = addProtectedRecords(database, household.id, account.id);

        const rateChange = registry.recordChange({
          loanId,
          effectiveDateIso: "2026-12-01",
          change: { kind: "rate-change", annualInterestRateBasisPoints: 525 },
        });
        expect(service.listEvidenceSummaries()[0]?.invalidatedSchedulePeriodKeys)
          .toEqual(["2026-12"]);
        const extraRepayment = registry.recordChange({
          loanId,
          effectiveDateIso: "2026-12-01",
          change: { kind: "extra-repayment", amountMinor: 25_000 },
        });
        const correction = registry.correctChange({
          action: "supersede",
          loanId,
          targetEventId: extraRepayment.id,
          effectiveDateIso: "2026-12-02",
          change: { kind: "extra-repayment", amountMinor: 30_000 },
        });
        expect(service.listEvidenceSummaries()[0]?.invalidatedSchedulePeriodKeys)
          .toEqual(["2026-12"]);
        expect(database.loadLedgerSnapshotData().transactions).toEqual([transaction]);
        expect(database.listAccountBalanceCheckpoints(account.id)).toEqual([checkpoint]);

        const closure = registry.recordChange({
          loanId,
          effectiveDateIso: "2026-12-01",
          change: closureChange,
        });
        expect(closure.change).toEqual(closureChange);
        expect(service.listEvidenceSummaries()[0]).toMatchObject({
          invalidatedSchedulePeriodKeys: [],
          retiredSchedulePeriodKeys: ["2026-12"],
        });
        const cashEvents = (ledger: ReturnType<typeof createLocalLedgerDatabase>) =>
          createMortgageReconciliationService(ledger).listCashEvents({
            householdId: household.id, loanId, accountId: account.id,
          }).map(({ loanId: eventLoanId, periodStartIso, amountMinor, sourceValidity }) => ({
            loanId: eventLoanId, periodStartIso, amountMinor, sourceValidity,
          }));
        const expectedCashEvents = [
          { loanId, periodStartIso: "2026-11-01", amountMinor: 110_000, sourceValidity: "active" },
          { loanId, periodStartIso: "2026-12-01", amountMinor: 109_900, sourceValidity: "superseded" },
        ];
        expect(cashEvents(database)).toEqual(expectedCashEvents);
        expect(registry.listChanges(loanId)).toEqual([
          rateChange,
          extraRepayment,
          correction,
          closure,
        ]);
        expect(database.listLoanRecords(household.id).map((loan) => loan.id)).toEqual([loanId]);
        expect(database.loadLedgerSnapshotData().transactions).toEqual([transaction]);
        expect(database.listAccountBalanceCheckpoints(account.id)).toEqual([checkpoint]);
        const persistedVersion = database.listMortgageEvidenceVersions(
          household.id, loanId
        ).find((version) => version.id === accepted.id);
        expect(persistedVersion?.documents
          .filter((document) => document.role === "schedule")
          .flatMap((document) => document.parsedDocument.scheduleRows))
          .toEqual(originalScheduleRows);

        const refreshedDetailsPath = join(directory, "refreshed-details.html");
        writeFileSync(refreshedDetailsPath, readFileSync(
          join(fixtures, "rogaland-2026-11-mortgage-details-dated.html"), "utf8"
        ).replace("21.11.2026", "23.11.2026"), "utf8");
        timestamp = Date.parse("2026-11-24T12:00:00.000Z");
        const refresh = await service.previewFiles({
          filePaths: [refreshedDetailsPath, join(fixtures, "rogaland-2026-11-mortgage-schedule.html")],
          target: { kind: "existing", loanId },
          attachmentConfirmed: true,
        });
        const refreshed = service.acceptPreview(refresh.previewId, false, false, { kind: "same-loan" });
        const undo = service.previewUndo(loanId);
        expect(undo.conflicts).toEqual([]);
        const undoResult = service.confirmUndo(undo.previewId);
        expect(undoResult.restoredVersionId).toBe(accepted.id);
        expect(service.confirmUndo(undo.previewId)).toEqual(undoResult);
        expect(service.listEvidenceSummaries().find((summary) => summary.isActive)?.id).toBe(accepted.id);
        expect(service.listEvidenceSummaries().find((summary) => summary.id === refreshed.id)?.isActive).toBe(false);
        expect(registry.listChanges(loanId)).toEqual([rateChange, extraRepayment, correction, closure]);
        expect(getEffectiveLoanChangeRecords(registry.listChanges(loanId))).toEqual([
          rateChange, closure, correction,
        ]);
        expect(service.listEvidenceSummaries().find((summary) => summary.isActive))
          .toMatchObject({ retiredSchedulePeriodKeys: ["2026-12"] });
        expect(cashEvents(database)).toEqual(expectedCashEvents);
        expect(database.loadLedgerSnapshotData().transactions).toEqual([transaction]);
        expect(database.listAccountBalanceCheckpoints(account.id)).toEqual([checkpoint]);

        database.close();
        databaseIsOpen = false;
        reopenedDatabase = createLocalLedgerDatabase({ dbPath: databasePath });
        expect(createMortgageBankImportService(reopenedDatabase)
          .listEvidenceSummaries().find((summary) => summary.isActive)).toMatchObject({
          invalidatedSchedulePeriodKeys: [],
          retiredSchedulePeriodKeys: ["2026-12"],
        });
        expect(reopenedDatabase.listLoanChangeEvents(household.id))
          .toEqual([rateChange, extraRepayment, correction, closure]);
        expect(reopenedDatabase.listLoanRecords(household.id).map((loan) => loan.id)).toEqual([loanId]);
        expect(cashEvents(reopenedDatabase)).toEqual(expectedCashEvents);
        expect(reopenedDatabase.listMortgageEvidenceVersions(household.id, loanId)
          .find((version) => version.id === accepted.id)?.documents
          .filter((document) => document.role === "schedule")
          .flatMap((document) => document.parsedDocument.scheduleRows))
          .toEqual(originalScheduleRows);

        createBackupSnapshot({
          ...reopenedDatabase.loadLedgerSnapshotData(),
          outputPath: snapshotPath,
        });
        const restored = restoreBackupSnapshot({ snapshotPath });
        expect(restored.loanChangeEvents).toEqual([rateChange, extraRepayment, correction, closure]);
        expect(restored.loanRecords.map((loan) => loan.id)).toEqual([loanId]);
        expect(restored.transactions).toEqual([transaction]);
        expect(restored.accountBalanceCheckpoints).toEqual([checkpoint]);
        expect(restored.mortgageEvidenceVersions.find(
          (version) => version.id === accepted.id
        )?.documents
          .filter((document) => document.role === "schedule")
          .flatMap((document) => document.parsedDocument.scheduleRows))
          .toEqual(originalScheduleRows);
        const restoredDatabase = createLocalLedgerDatabase({ dbPath: join(directory, "restored.sqlite") });
        try {
          restoredDatabase.replaceLedgerSnapshotData(restored);
          expect(createMortgageBankImportService(restoredDatabase).listEvidenceSummaries()
            .find((summary) => summary.isActive)).toMatchObject({
            invalidatedSchedulePeriodKeys: [],
            retiredSchedulePeriodKeys: ["2026-12"],
          });
          expect(restoredDatabase.listLoanChangeEvents(household.id))
            .toEqual([rateChange, extraRepayment, correction, closure]);
          expect(restoredDatabase.listLoanRecords(household.id).map((loan) => loan.id)).toEqual([loanId]);
          expect(cashEvents(restoredDatabase)).toEqual(expectedCashEvents);
        } finally {
          restoredDatabase.close();
        }
      } finally {
        if (databaseIsOpen) database.close();
        reopenedDatabase?.close();
        rmSync(directory, { recursive: true, force: true });
      }
    }
  );

  it("records and corrects real loan changes through the loan registry", () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-loan-change-registry-"));
    const databasePath = join(directory, "ledger.sqlite");
    const database = createLocalLedgerDatabase({ dbPath: databasePath });
    const loanId = "loan-change-registry";
    let id = 0;
    let timestamp = 0;

    try {
      const { household } = database.createInitialHouseholdAndAccount({
        householdName: "Synthetic household",
        accountName: "Current",
        currencyCode: "NOK",
      });
      database.createLoanRecord({
        id: loanId,
        householdId: household.id,
        label: "Synthetic mortgage",
        principalMinor: 10_000_000,
        annualInterestRateBasisPoints: 450,
        termMonths: 240,
        paymentAmountMinor: 60_000,
        paymentFrequency: "monthly",
        currencyCode: "NOK",
        createdAtIso: "2026-01-01T00:00:00.000Z",
        responsibilityShareBasisPoints: 10_000,
      });
      const registry = createLoanRegistry(database, {
        createId: () => `loan-change-${++id}`,
        now: () => new Date(Date.UTC(2028, 2, 20 + timestamp++)),
      });

      const original = registry.recordChange({
        loanId,
        effectiveDateIso: "2028-04-01",
        change: { kind: "rate-change", annualInterestRateBasisPoints: 525 },
      });
      const correction = registry.correctChange({
        action: "supersede",
        loanId,
        targetEventId: original.id,
        effectiveDateIso: "2028-05-01",
        change: { kind: "rate-change", annualInterestRateBasisPoints: 500 },
      });
      registry.correctChange({
        action: "void",
        loanId,
        targetEventId: correction.id,
      });

      expect(registry.listChanges(loanId)).toHaveLength(3);
      expect(getEffectiveLoanChangeRecords(registry.listChanges(loanId))).toEqual([original]);
      expect(database.listLoanChangeEvents(household.id)).toHaveLength(3);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("persists every supported loan-change kind and corrections through backup restore", () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-all-loan-changes-"));
    const databasePath = join(directory, "ledger.sqlite");
    const snapshotPath = join(directory, "backup.json");
    const database = createLocalLedgerDatabase({ dbPath: databasePath });
    let timestamp = Date.parse("2028-03-20T09:00:00.000Z");
    let id = 0;
    try {
      const { household } = database.createInitialHouseholdAndAccount({
        householdName: "Synthetic household",
        accountName: "Current",
        currencyCode: "NOK",
      });
      database.createLoanRecord({
        id: "loan-all-changes",
        householdId: household.id,
        label: "All change kinds",
        principalMinor: 10_000_000,
        annualInterestRateBasisPoints: 450,
        termMonths: 240,
        paymentAmountMinor: 60_000,
        paymentFrequency: "monthly",
        currencyCode: "NOK",
        createdAtIso: "2026-01-01T00:00:00.000Z",
        responsibilityShareBasisPoints: 10_000,
      });
      const registry = createLoanRegistry(database, {
        createId: () => `all-changes-${++id}`,
        now: () => new Date(timestamp += 1_000),
      });
      registry.recordChange({
        loanId: "loan-all-changes",
        effectiveDateIso: "2028-04-01",
        change: { kind: "rate-change", annualInterestRateBasisPoints: 525 },
      });
      const extraRepayment = registry.recordChange({
        loanId: "loan-all-changes",
        effectiveDateIso: "2028-05-01",
        change: { kind: "extra-repayment", amountMinor: 25_000 },
      });
      registry.recordChange({
        loanId: "loan-all-changes",
        effectiveDateIso: "2028-06-01",
        change: {
          kind: "refinancing",
          replacementLoanId: null,
          settlementAmountMinor: null,
        },
      });
      registry.recordChange({
        loanId: "loan-all-changes",
        effectiveDateIso: "2028-07-01",
        change: { kind: "early-payoff", payoffAmountMinor: null },
      });
      const correctedExtraRepayment = registry.correctChange({
        action: "supersede",
        loanId: "loan-all-changes",
        targetEventId: extraRepayment.id,
        effectiveDateIso: "2028-05-15",
        change: { kind: "extra-repayment", amountMinor: 30_000 },
      });

      const historyBeforeRestore = registry.listChanges("loan-all-changes");
      createBackupSnapshot({
        ...database.loadLedgerSnapshotData(),
        outputPath: snapshotPath,
      });
      const restored = restoreBackupSnapshot({ snapshotPath });

      expect(restored.loanChangeEvents).toEqual(historyBeforeRestore);
      expect(getEffectiveLoanChangeRecords(restored.loanChangeEvents)).toEqual([
        expect.objectContaining({
          change: { kind: "rate-change", annualInterestRateBasisPoints: 525 },
        }),
        expect.objectContaining({
          id: correctedExtraRepayment.id,
          effectiveDateIso: "2028-05-15",
          change: { kind: "extra-repayment", amountMinor: 30_000 },
        }),
        expect.objectContaining({
          change: {
            kind: "refinancing",
            replacementLoanId: null,
            settlementAmountMinor: null,
          },
        }),
        expect.objectContaining({
          change: { kind: "early-payoff", payoffAmountMinor: null },
        }),
      ]);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("preserves loan-change corrections and reversals across restart and backup restore", () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-refresh-"));
    const databasePath = join(directory, "ledger.sqlite");
    const snapshotPath = join(directory, "backup.json");
    const loanId = "loan-mortgage-refresh";
    const database = createLocalLedgerDatabase({ dbPath: databasePath });
    let reopened: ReturnType<typeof createLocalLedgerDatabase> | undefined;
    let databaseIsOpen = true;

    try {
      const { household } = database.createInitialHouseholdAndAccount({
        householdName: "Synthetic household",
        accountName: "Current",
        currencyCode: "NOK",
      });
      const householdId = household.id;
      database.createLoanRecord({
        id: loanId,
        householdId,
        label: "Synthetic mortgage",
        principalMinor: 10_000_000,
        annualInterestRateBasisPoints: 450,
        termMonths: 240,
        paymentAmountMinor: 60_000,
        paymentFrequency: "monthly",
        currencyCode: "NOK",
        createdAtIso: "2026-01-01T00:00:00.000Z",
        responsibilityShareBasisPoints: 10_000,
      });

      const original: LoanChangeRecord = {
        id: "rate-change-original",
        loanId,
        householdId,
        effectiveDateIso: "2028-04-01",
        recordedAtIso: "2028-03-20T09:00:00.000Z",
        change: { kind: "rate-change", annualInterestRateBasisPoints: 525 },
      };
      const correction: LoanChangeRecord = {
        id: "rate-change-correction",
        loanId,
        householdId,
        effectiveDateIso: "2028-05-01",
        recordedAtIso: "2028-04-02T09:00:00.000Z",
        change: { kind: "rate-change", annualInterestRateBasisPoints: 500 },
        correction: { action: "supersede", targetEventId: original.id },
      };
      const reversal: LoanChangeHistoryEntry = {
        id: "rate-change-reversal",
        loanId,
        householdId,
        recordedAtIso: "2028-04-03T09:00:00.000Z",
        correction: { action: "void", targetEventId: correction.id },
      };
      for (const event of [original, correction, reversal]) {
        database.appendLoanChangeEvent(event);
      }

      database.close();
      databaseIsOpen = false;
      reopened = createLocalLedgerDatabase({ dbPath: databasePath });
      expect(reopened.listLoanChangeEvents(householdId)).toEqual([
        original,
        correction,
        reversal,
      ]);
      expect(getEffectiveLoanChangeRecords(
        reopened.listLoanChangeEvents(householdId)
      )).toEqual([original]);

      createBackupSnapshot({
        ...reopened.loadLedgerSnapshotData(),
        outputPath: snapshotPath,
        createdAtIso: "2028-04-04T09:00:00.000Z",
      });
      expect(restoreBackupSnapshot({ snapshotPath }).loanChangeEvents).toEqual([
        original,
        correction,
        reversal,
      ]);
    } finally {
      if (databaseIsOpen) database.close();
      reopened?.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
