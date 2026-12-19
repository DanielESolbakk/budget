import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createBackupSnapshot } from "../../src/app/backup/createBackupSnapshot.js";
import { createLocalLedgerDatabase } from "../../src/app/backup/localLedgerSqlite.js";
import { restoreBackupSnapshot } from "../../src/app/backup/restoreBackupSnapshot.js";
import { createLoanRegistry } from "../../src/app/loanRegistry.js";
import { mortgageSourceTermValue } from "../../src/domain/mortgageManualTerms.js";
import { exportLedgerCsvToFile } from "../../src/app/exportCsv.js";
import { SNAPSHOT_VERSION, type BackupSnapshot } from "../../src/domain/backup/snapshotContract.js";
import {
  createMortgageEvidenceAcceptanceSummary,
  createMortgageBankImportService,
  previewMortgageDocumentPair,
  previewMortgageScheduleFile,
  readBoundedMortgageHtmlFile,
} from "../../src/app/mortgageBankImportService.js";
import {
  getMortgageScheduleDueDate,
  parseRogalandMortgageHtml,
} from "../../src/domain/import/rogalandMortgageHtml.js";

const VALID_DETAILS_HTML = `
  <h1>Lånedetaljer</h1>
  <dl>
    <dt>Lånenummer</dt><dd>loan-123</dd>
    <dt>Lånevaluta</dt><dd>NOK</dd>
    <dt>Opprinnelig lånebeløp</dt><dd>100 000,00</dd>
    <dt>Restgjeld</dt><dd>99 000,00</dd>
  </dl>
`;
const VALID_SCHEDULE_HTML = `
  <h1>Nedbetalingsplan</h1>
  <dl>
    <dt>Inngående saldo</dt><dd>100 000,00</dd>
    <dt>Lånenummer</dt><dd>loan-123</dd>
    <dt>Lånevaluta</dt><dd>NOK</dd>
  </dl>
  <table>
    <tr><th>Termin</th><th>Avdrag</th><th>Renter</th><th>Gebyr</th><th>Terminbeløp</th><th>Restgjeld</th><th>Source account</th></tr>
    <tr><td>Januar 2026</td><td>1 000,00</td><td>90,00</td><td>10,00</td><td>1 100,00</td><td>99 000,00</td><td>loan-123</td></tr>
    <tr><td>Februar 2026</td><td>1 000,00</td><td>89,00</td><td>10,00</td><td>1 099,00</td><td>98 000,00</td><td>loan-123</td></tr>
  </table>
`;
const SOURCE_CONTEXT_SCHEDULE_HTML = `
  <h1>Nedbetalingsplan</h1>
  <dl>
    <dt>Inngående saldo</dt><dd>100 000,00</dd>
    <dt>Lånenummer</dt><dd>loan-123</dd>
    <dt>Lånevaluta</dt><dd>NOK</dd>
  </dl>
  <table>
    <tr>
      <th>Termin</th><th>Avdrag</th><th>Renter</th><th>Gebyr</th>
      <th>Terminbeløp</th><th>Restgjeld</th><th>Source account</th>
    </tr>
    <tr><th scope="rowgroup" colspan="7">2026</th></tr>
    <tr><td>Januar</td><td>1 000,00</td><td>90,00</td><td>10,00</td><td>1 100,00</td><td>99 000,00</td><td><a href="https://example.invalid/account">loan-123</a><script>window.sourceScriptRan = true;</script></td></tr>
    <tr><td>Februar</td><td>1 000,00</td><td>89,00</td><td>10,00</td><td>1 099,00</td><td>98 000,00</td><td><a href="https://example.invalid/account">loan-123</a><script>window.sourceScriptRan = true;</script></td></tr>
  </table>
`;
const ZERO_PRINCIPAL_SCHEDULE_HTML = `
  <h1>Nedbetalingsplan</h1>
  <dl>
    <dt>Inngående saldo</dt><dd>100 000,00</dd>
    <dt>Lånenummer</dt><dd>loan-123</dd>
    <dt>Lånevaluta</dt><dd>NOK</dd>
  </dl>
  <table>
    <tr><th>Termin</th><th>Avdrag</th><th>Renter</th><th>Gebyr</th><th>Terminbeløp</th><th>Restgjeld</th></tr>
    <tr><td>Januar 2026</td><td>0,00</td><td>90,00</td><td>10,00</td><td>100,00</td><td>100 000,00</td></tr>
  </table>
`;
const SELECTED_LOAN_IDENTITY = {
  loanReference: "loan-123",
  currencyCode: "NOK",
  loanReferenceValues: [],
  currencyValues: [],
  conflicts: [],
} as const;

function getRecord(value: unknown, name: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`Expected ${name} to be an object.`);
  }
  return value as Record<string, unknown>;
}

describe("bounded mortgage HTML file reads", () => {
  it("blocks undo after a later real change when the clock repeats", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-event-order-"));
    const database = createLocalLedgerDatabase({ dbPath: join(directory, "ledger.sqlite") });
    try {
      const { household } = database.createInitialHouseholdAndAccount({
        householdName: "Synthetic household", accountName: "Current", currencyCode: "NOK",
      });
      database.createSourceOnlyLoanRecord({
        id: "loan", householdId: household.id, label: "Synthetic mortgage", currencyCode: "NOK",
        createdAtIso: "2026-01-01T00:00:00.000Z",
        responsibilityShareBasisPoints: 10_000, recordStatus: "source-only",
      });
      const now = () => new Date("2026-02-01T12:00:00.000Z");
      const service = createMortgageBankImportService(database, { now });
      const initial = service.getManualTerms("loan");
      service.saveManualTermCorrection({
        loanId: "loan", field: "originalPrincipalMinor", value: 10_000_000,
        expectedRevision: initial.revision, decision: "manual",
      });
      const detailsPath = join(directory, "details.html");
      writeFileSync(detailsPath, VALID_DETAILS_HTML, "utf8");
      const preview = await service.previewFiles({
        filePaths: [detailsPath], target: { kind: "existing", loanId: "loan" },
        attachmentConfirmed: true,
      });
      service.acceptPreview(preview.previewId);
      const change = createLoanRegistry(database, { now }).recordChange({
        loanId: "loan", effectiveDateIso: "2026-03-01",
        change: { kind: "rate-change", annualInterestRateBasisPoints: 525 },
      });
      const undo = service.previewUndo("loan");
      expect(undo.conflicts).toContainEqual(expect.objectContaining({
        kind: "loan-change", eventId: change.id,
      }));
      expect(() => service.confirmUndo(undo.previewId)).toThrow(/resolve later loan changes/i);

      database.createSourceOnlyLoanRecord({
        id: "older-change-loan", householdId: household.id, label: "Second mortgage", currencyCode: "NOK",
        createdAtIso: "2026-01-01T00:00:00.000Z",
        responsibilityShareBasisPoints: 10_000, recordStatus: "source-only",
      });
      const loans = createLoanRegistry(database, { now });
      const earlierChange = loans.recordChange({
        loanId: "older-change-loan", effectiveDateIso: "2026-03-01",
        change: { kind: "rate-change", annualInterestRateBasisPoints: 525 },
      });
      const otherDetailsPath = join(directory, "other-details.html");
      writeFileSync(otherDetailsPath, VALID_DETAILS_HTML.replace("loan-123", "loan-456"), "utf8");
      const laterPreview = await service.previewFiles({
        filePaths: [otherDetailsPath], target: { kind: "existing", loanId: "older-change-loan" },
        attachmentConfirmed: true,
      });
      service.acceptPreview(laterPreview.previewId, false, false, { kind: "new-baseline" });
      expect(service.previewUndo("older-change-loan").conflicts).toEqual([]);
      const clockMovedBackwards = createLoanRegistry(database, {
        now: () => new Date("2026-01-31T12:00:00.000Z"),
      });
      const correction = clockMovedBackwards.correctChange({
        action: "supersede", loanId: "older-change-loan", targetEventId: earlierChange.id,
        effectiveDateIso: "2026-03-01",
        change: { kind: "rate-change", annualInterestRateBasisPoints: 550 },
      });
      expect(service.previewUndo("older-change-loan").conflicts).toContainEqual(
        expect.objectContaining({ kind: "loan-change", eventId: correction.id })
      );
      clockMovedBackwards.correctChange({
        action: "void", loanId: "older-change-loan", targetEventId: correction.id,
      });
      expect(service.previewUndo("older-change-loan").conflicts).toEqual([]);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("preserves explicit manual term corrections across bank refresh, undo and backup", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-manual-correction-"));
    const database = createLocalLedgerDatabase({ dbPath: join(directory, "ledger.sqlite") });
    const restored = createLocalLedgerDatabase({ dbPath: join(directory, "restored.sqlite") });
    try {
      database.createInitialHouseholdAndAccount({
        householdName: "Synthetic household", accountName: "Current", currencyCode: "NOK",
      });
      const householdId = database.loadRuntimeMetadata()?.household.id;
      if (householdId === undefined) throw new Error("Expected a household.");
      database.createSourceOnlyLoanRecord({
        id: "incomplete-mortgage",
        householdId,
        label: "Rogaland mortgage",
        currencyCode: "NOK",
        createdAtIso: "2026-01-01T00:00:00.000Z",
        responsibilityShareBasisPoints: 10_000,
        recordStatus: "source-only",
      });
      const service = createMortgageBankImportService(database, {
        now: () => new Date("2026-02-01T12:00:00.000Z"),
      });
      const initial = service.getManualTerms("incomplete-mortgage");
      service.saveManualTermCorrection({
        loanId: "incomplete-mortgage",
        field: "originalPrincipalMinor",
        value: 10_500_000,
        expectedRevision: initial.revision,
        decision: "manual",
      });
      const afterCorrection = service.getManualTerms("incomplete-mortgage");
      expect(afterCorrection.fields.originalPrincipalMinor.manualValue).toBe(10_500_000);
      expect(afterCorrection.fields.nominalAnnualRateBasisPoints.manualValue).toBeNull();
      expect(() => service.saveManualTermCorrection({
        loanId: "incomplete-mortgage",
        field: "originalPrincipalMinor",
        value: 10_600_000,
        expectedRevision: initial.revision,
        decision: "manual",
      })).toThrow(/changed/i);

      const detailsPath = join(directory, "details.html");
      writeFileSync(detailsPath, VALID_DETAILS_HTML, "utf8");
      const preview = await service.previewFiles({
        filePaths: [detailsPath],
        target: { kind: "existing", loanId: "incomplete-mortgage" },
        attachmentConfirmed: true,
      });
      expect(preview.termComparisons).toContainEqual(expect.objectContaining({
        field: "originalPrincipalMinor",
        sourceValueMinor: 10_000_000,
        savedValueMinor: 10_500_000,
        status: "differs",
      }));
      const accepted = service.acceptPreview(preview.previewId, false, true);
      const source = database.listMortgageEvidenceVersions(householdId, "incomplete-mortgage")[0];
      if (source === undefined) throw new Error("Expected source evidence.");
      const ambiguousSource = {
        ...source,
        documents: source.documents.map((document) => ({
          ...document,
          parsedDocument: {
            ...document.parsedDocument,
            detailsFields: [
              ...document.parsedDocument.detailsFields,
              {
                field: "originalPrincipalMinor" as const,
                amountMinor: null,
                sourceLabel: "Original principal",
                sourceValue: "unknown",
              },
            ],
          },
        })),
      };
      expect(mortgageSourceTermValue(ambiguousSource, "originalPrincipalMinor", "NOK")).toBeNull();
      const confirmedCurrencySource = {
        ...source,
        attachment: { status: "confirmed" as const, verification: "explicit-user-attachment" as const },
        documents: source.documents.map((document) => ({
          ...document,
          parsedDocument: {
            ...document.parsedDocument,
            identityEvidence: { ...document.parsedDocument.identityEvidence, currencyCode: null, currencyValues: [] },
          },
        })),
      };
      expect(mortgageSourceTermValue(confirmedCurrencySource, "originalPrincipalMinor", "NOK"))
        .toBe(10_000_000);
      expect(mortgageSourceTermValue({
        ...confirmedCurrencySource,
        attachment: { status: "verified", verification: "matching-identifiers" },
      }, "originalPrincipalMinor", "NOK")).toBeNull();
      const conflicted = service.getManualTerms("incomplete-mortgage");
      expect(conflicted.fields.originalPrincipalMinor).toMatchObject({
        manualValue: 10_500_000,
        sourceValue: 10_000_000,
        sourceVersionId: accepted.id,
        conflict: true,
      });
      const kept = service.saveManualTermCorrection({
        loanId: "incomplete-mortgage",
        field: "originalPrincipalMinor",
        expectedRevision: conflicted.revision,
        decision: "keep-manual",
        sourceVersionId: accepted.id,
      });
      expect(kept.fields.originalPrincipalMinor).toMatchObject({
        manualValue: 10_500_000,
        sourceValue: 10_000_000,
        conflict: false,
      });
      expect(() => service.saveManualTermCorrection({
        loanId: "incomplete-mortgage",
        field: "originalPrincipalMinor",
        expectedRevision: kept.revision,
        // @ts-expect-error Exercise an invalid runtime decision.
        decision: "invented",
        sourceVersionId: accepted.id,
      })).toThrow(/decision/i);
      const acceptanceEvent = database.listMortgageEvidenceLifecycleEvents(householdId, "incomplete-mortgage")
        .find((event) => event.kind === "accept");
      const [manualEvent, keptEvent] = kept.history;
      if (acceptanceEvent === undefined || manualEvent === undefined || keptEvent === undefined) {
        throw new Error("Expected manual, acceptance and resolution events.");
      }
      expect(manualEvent.recordedAtIso < acceptanceEvent.recordedAtIso).toBe(true);
      expect(acceptanceEvent.recordedAtIso < keptEvent.recordedAtIso).toBe(true);
      service.saveManualTermCorrection({
        loanId: "incomplete-mortgage",
        field: "originalPrincipalMinor",
        expectedRevision: kept.revision,
        decision: "use-bank",
        sourceVersionId: accepted.id,
      });
      const resolved = service.getManualTerms("incomplete-mortgage");
      expect(resolved.fields.originalPrincipalMinor).toMatchObject({
        manualValue: 10_000_000,
        sourceVersionId: accepted.id,
        conflict: false,
      });
      service.confirmUndo(service.previewUndo("incomplete-mortgage").previewId);
      expect(service.getManualTerms("incomplete-mortgage")
        .fields.originalPrincipalMinor.manualValue).toBe(10_000_000);
      expect(database.listMortgageEvidenceVersions(householdId, "incomplete-mortgage")[0]?.id)
        .toBe(accepted.id);

      const snapshotPath = join(directory, "backup.json");
      createBackupSnapshot({ ...database.loadLedgerSnapshotData(), outputPath: snapshotPath });
      restored.replaceLedgerSnapshotData(restoreBackupSnapshot({ snapshotPath }));
      const restoredTerms = createMortgageBankImportService(restored).getManualTerms("incomplete-mortgage");
      expect(restoredTerms.fields.originalPrincipalMinor.manualValue).toBe(10_000_000);
      expect(restoredTerms.history).toHaveLength(3);
      expect(createLoanRegistry(restored).list()).toEqual([]);
      const snapshot = JSON.parse(readFileSync(snapshotPath, "utf8")) as BackupSnapshot;
      const keepEvent = snapshot.mortgageManualTermCorrections.find((event) => event.decision === "keep-manual");
      if (keepEvent === undefined) throw new Error("Expected a keep-manual decision.");
      const forged = {
        ...snapshot,
        mortgageManualTermCorrections: snapshot.mortgageManualTermCorrections.map((event) =>
          event.id === keepEvent.id ? { ...event, value: 10_400_000 } : event),
      };
      writeFileSync(snapshotPath, JSON.stringify(forged), "utf8");
      expect(() => restoreBackupSnapshot({ snapshotPath })).toThrow(/manual term corrections/i);
      writeFileSync(snapshotPath, JSON.stringify({
        ...snapshot,
        metadata: { ...snapshot.metadata, version: "27" },
        mortgageManualTermCorrections: [],
        mortgageEvidenceVersions: snapshot.mortgageEvidenceVersions.map((version) => ({
          ...version,
          termComparisons: [{
            field: "effectiveAnnualRateBasisPoints", sourceLabel: "Effective rate",
            sourceValueBasisPoints: 525, savedValueBasisPoints: 525, status: "matches",
          }],
        })),
      }), "utf8");
      expect(() => restoreBackupSnapshot({ snapshotPath })).toThrow(/mortgage evidence versions/i);
      writeFileSync(snapshotPath, JSON.stringify({
        ...snapshot,
        metadata: { ...snapshot.metadata, version: "27" },
        mortgageManualTermCorrections: [],
        loanBalanceSnapshots: [{
          id: "balance", loanId: "incomplete-mortgage", amountMinor: 9_000_000,
          currencyCode: "NOK", effectiveDateIso: "2026-02-01",
          recordedAtIso: "2026-02-01T12:00:00.000Z",
        }],
      }), "utf8");
      expect(() => restoreBackupSnapshot({ snapshotPath })).toThrow(/loan balance/i);
      const { mortgageManualTermCorrections: _omitted, ...missingHistory } = snapshot;
      writeFileSync(snapshotPath, JSON.stringify(missingHistory), "utf8");
      expect(() => restoreBackupSnapshot({ snapshotPath })).toThrow(/collections/i);
      writeFileSync(snapshotPath, JSON.stringify({
        ...snapshot, mortgageEvidenceLifecycleEvents: [null],
      }), "utf8");
      expect(() => restoreBackupSnapshot({ snapshotPath })).toThrow(/mortgage evidence lifecycle/i);
      writeFileSync(snapshotPath, JSON.stringify({
        ...snapshot,
        mortgageManualTermCorrections: snapshot.mortgageManualTermCorrections.map((event) =>
          event.id === keepEvent.id
            ? { ...event, recordedAtIso: event.recordedAtIso.replace("Z", "+14:00") }
            : event),
      }), "utf8");
      expect(() => restoreBackupSnapshot({ snapshotPath })).toThrow(/manual term corrections/i);
    } finally {
      database.close();
      restored.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("accepts verified monthly periods from a paired annual-summary bank layout without guessing missing facts", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-grouped-pair-"));
    const database = createLocalLedgerDatabase({ dbPath: join(directory, "ledger.sqlite") });
    try {
      database.createInitialHouseholdAndAccount({
        householdName: "Synthetic household", accountName: "Current", currencyCode: "NOK",
      });
      const service = createMortgageBankImportService(database);
      const fixtures = join(process.cwd(), "tests", "fixtures", "synthetic");
      const inspection = await service.previewFiles({
        filePaths: [
          join(fixtures, "rogaland-2026-11-mortgage-details-rate-card.html"),
          join(fixtures, "rogaland-2026-11-mortgage-schedule-bank-layout.html"),
        ],
        target: { kind: "unassigned" },
        attachmentConfirmed: false,
      });
      const preview = await service.assignTarget({
        previewId: inspection.previewId,
        target: { kind: "new-source-only", label: "Synthetic grouped mortgage", currencyCode: "NOK" },
      });
      expect(() => service.acceptPreview(preview.previewId, true)).toThrow(/not ready/i);
      const confirmed = service.confirmAttachmentPreview(preview.previewId);
      expect(confirmed.acceptedSchedulePeriodKeys).toEqual(["2026-12"]);
      expect(confirmed.excludedSchedulePeriodKeys).toEqual(["2026", "2026-11"]);
      expect(() => service.acceptPreview(preview.previewId)).toThrow(/not ready/i);
      const accepted = service.acceptPreview(preview.previewId, true);
      expect(accepted.documents.find((document) => document.role === "details")
        ?.parsedDocument.detailsFields).toContainEqual({
        field: "nominalAnnualRateBasisPoints",
        valueBasisPoints: 525,
        sourceLabel: "Nominell rente",
        sourceValue: "5.25 %",
      });
      expect(accepted.sourceAsOfDateIso).toBeNull();
      expect(accepted.documents.map((document) =>
        document.parsedDocument.identityEvidence.currencyCode)).toEqual([null, null]);
      expect(createMortgageEvidenceAcceptanceSummary(accepted).monthlyObligationIdentities)
        .toEqual([{ loanId: accepted.loanId, year: 2026, month: 12 }]);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it.each([true, false])("inspects files before loan setup without inventing currency (source currency: %s)", async (hasCurrency) => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-file-first-"));
    const filePath = join(directory, "details.html");
    writeFileSync(filePath, hasCurrency
      ? VALID_DETAILS_HTML
      : VALID_DETAILS_HTML.replace("<dt>Lånevaluta</dt><dd>NOK</dd>", ""), "utf8");
    const database = createLocalLedgerDatabase({ dbPath: join(directory, "ledger.sqlite") });
    try {
      const { household } = database.createInitialHouseholdAndAccount({
        householdName: "Synthetic household", accountName: "Current", currencyCode: "NOK",
      });
      const service = createMortgageBankImportService(database);
      const inspection = await service.previewFiles({
        filePaths: [filePath], target: { kind: "unassigned" }, attachmentConfirmed: false,
      });
      expect(inspection.documents[0]?.parsedDocument.identityDisplay.currencyCode)
        .toBe(hasCurrency ? "NOK" : null);
      expect(() => service.acceptPreview(inspection.previewId)).toThrow(/Choose a loan/);
      expect(() => service.confirmAttachmentPreview(inspection.previewId)).toThrow(/Choose a loan/);
      expect(database.listSourceOnlyLoanRecords(household.id)).toEqual([]);
      const preview = await service.assignTarget({
        previewId: inspection.previewId,
        target: { kind: "new-source-only", label: "Synthetic mortgage", currencyCode: "NOK" },
      });
      expect(preview.reviewState).toBe("attachment-confirmation-required");
      service.confirmAttachmentPreview(preview.previewId);
      const accepted = service.acceptPreview(preview.previewId);
      expect(database.listSourceOnlyLoanRecords(household.id)).toMatchObject([{
        id: accepted.loanId, label: "Synthetic mortgage", currencyCode: "NOK",
      }]);
      expect(accepted.documents[0]?.parsedDocument.identityEvidence.currencyCode)
        .toBe(hasCurrency ? "NOK" : null);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("rejects changed or canceled file inspections before loan setup", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-inspection-stale-"));
    const filePath = join(directory, "details.html");
    writeFileSync(filePath, VALID_DETAILS_HTML, "utf8");
    const database = createLocalLedgerDatabase({ dbPath: join(directory, "ledger.sqlite") });
    try {
      const { household } = database.createInitialHouseholdAndAccount({
        householdName: "Synthetic household", accountName: "Current", currencyCode: "NOK",
      });
      const service = createMortgageBankImportService(database);
      const target = { kind: "new-source-only", label: "Synthetic mortgage", currencyCode: "NOK" } as const;
      const inspection = await service.previewFiles({
        filePaths: [filePath], target: { kind: "unassigned" }, attachmentConfirmed: false,
      });
      await expect(service.assignTarget({
        previewId: inspection.previewId,
        target: { ...target, currencyCode: "EUR" },
      })).rejects.toThrow(/Source currency conflicts/);
      writeFileSync(filePath, `${VALID_DETAILS_HTML}<p>Changed source</p>`, "utf8");
      await expect(service.assignTarget({ previewId: inspection.previewId, target }))
        .rejects.toThrow("Mortgage source file changed after preview.");
      const canceled = await service.previewFiles({
        filePaths: [filePath], target: { kind: "unassigned" }, attachmentConfirmed: false,
      });
      service.cancelPreview(canceled.previewId);
      await expect(service.assignTarget({ previewId: canceled.previewId, target }))
        .rejects.toThrow(/not found or has expired/);
      expect(database.listSourceOnlyLoanRecords(household.id)).toEqual([]);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it.each(["canceled", "restored"])("rejects loan setup when its context is %s during revalidation", async (change) => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-setup-context-"));
    const filePath = join(directory, "details.html");
    writeFileSync(filePath, VALID_DETAILS_HTML, "utf8");
    const database = createLocalLedgerDatabase({ dbPath: join(directory, "ledger.sqlite") });
    try {
      const { household } = database.createInitialHouseholdAndAccount({
        householdName: "Synthetic household", accountName: "Current", currencyCode: "NOK",
      });
      let databaseGeneration = 0;
      const service = createMortgageBankImportService(database, {
        getDatabaseGeneration: () => databaseGeneration,
      });
      const inspection = await service.previewFiles({
        filePaths: [filePath], target: { kind: "unassigned" }, attachmentConfirmed: false,
      });
      const pending = service.assignTarget({
        previewId: inspection.previewId,
        target: { kind: "new-source-only", label: "Synthetic mortgage", currencyCode: "NOK" },
      });
      if (change === "canceled") service.cancelPreview(inspection.previewId);
      else databaseGeneration += 1;
      await expect(pending).rejects.toThrow(
        change === "canceled" ? /not found or has expired/ : /context changed/
      );
      expect(database.listSourceOnlyLoanRecords(household.id)).toEqual([]);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("retains explicit lender payment dates across acceptance, restart and backup restore", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-due-date-"));
    const databasePath = join(directory, "ledger.sqlite");
    const snapshotPath = join(directory, "backup.json");
    const detailsFilePath = join(directory, "details.html");
    const scheduleFilePath = join(directory, "schedule.html");
    const schedule = VALID_SCHEDULE_HTML
      .replace("<th>Termin</th>", "<th>Termin</th><th>Forfallsdato</th>")
      .replace("<td>Januar 2026</td>", "<td>Januar 2026</td><td>29.01.2026</td>")
      .replace("<td>Februar 2026</td>", "<td>Februar 2026</td><td>27.02.2026</td>");
    writeFileSync(detailsFilePath, VALID_DETAILS_HTML, "utf8");
    writeFileSync(scheduleFilePath, schedule, "utf8");
    const database = createLocalLedgerDatabase({ dbPath: databasePath });
    let closed = false;
    try {
      const { household } = database.createInitialHouseholdAndAccount({
        householdName: "Synthetic household",
        accountName: "Current",
        currencyCode: "NOK",
      });
      let generatedId = 0;
      const service = createMortgageBankImportService(database, {
        createId: () => `mortgage-due-date-${++generatedId}`,
        now: () => new Date("2026-01-01T12:00:00.000Z"),
      });
      const preview = await service.previewFiles({
        filePaths: [detailsFilePath, scheduleFilePath],
        target: { kind: "new-source-only", label: "Synthetic mortgage", currencyCode: "NOK" },
        attachmentConfirmed: true,
      });
      const evidence = service.acceptPreview(preview.previewId);
      const dueDates = (versions: readonly typeof evidence[]) => versions[0]?.documents
        .find((document) => document.role === "schedule")?.parsedDocument.scheduleRows
        .map(getMortgageScheduleDueDate);
      expect(dueDates([evidence])).toEqual(["2026-01-29", "2026-02-27"]);
      createBackupSnapshot({ ...database.loadLedgerSnapshotData(), outputPath: snapshotPath });
      const backup: unknown = JSON.parse(readFileSync(snapshotPath, "utf8"));
      const metadata = getRecord(getRecord(backup, "backup").metadata, "metadata");
      expect(Number(metadata.version)).toBeGreaterThan(23);
      database.close();
      closed = true;

      const reopened = createLocalLedgerDatabase({ dbPath: databasePath });
      try {
        expect(dueDates(reopened.listMortgageEvidenceVersions(household.id))).toEqual([
          "2026-01-29", "2026-02-27",
        ]);
        expect(dueDates(restoreBackupSnapshot({ snapshotPath }).mortgageEvidenceVersions)).toEqual([
          "2026-01-29", "2026-02-27",
        ]);
      } finally {
        reopened.close();
      }
    } finally {
      if (!closed) database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("uses a saved loan currency for amount comparisons only after attachment confirmation", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-selected-currency-"));
    const databasePath = join(directory, "ledger.sqlite");
    const detailsFilePath = join(
      process.cwd(),
      "tests",
      "fixtures",
      "synthetic",
      "rogaland-2026-11-mortgage-details-bank-layout.html"
    );
    const scheduleFilePath = join(
      process.cwd(),
      "tests",
      "fixtures",
      "synthetic",
      "rogaland-2026-11-mortgage-schedule-bank-layout.html"
    );
    const database = createLocalLedgerDatabase({
      dbPath: databasePath,
      seedData: {
        household: {
          id: "household-mortgage-selected-currency",
          name: "Synthetic household",
          createdAtIso: "2026-01-01T00:00:00.000Z",
        },
        accounts: [{
          id: "account-mortgage-selected-currency",
          householdId: "household-mortgage-selected-currency",
          name: "Current",
          currencyCode: "NOK",
        }],
        transactions: [],
        importJobs: [],
        monthlyCategoryTargets: [],
      },
    });

    try {
      const loans = createLoanRegistry(database, {
        createId: () => "loan-selected-currency",
        now: () => new Date("2026-11-21T12:00:00.000Z"),
      });
      const loan = loans.create({
        label: "Synthetic mortgage",
        principalMinor: 10_000_000,
        annualInterestRateBasisPoints: 500,
        termMonths: 120,
        paymentAmountMinor: 100_000,
        paymentFrequency: "monthly",
        currencyCode: "NOK",
      });
      const service = createMortgageBankImportService(database, {
        maxBytesPerFile: 10_000,
        parserLimits: { maxSourceCharacters: 10_000, maxElements: 100, maxDepth: 20 },
        createId: () => "mortgage-selected-currency-evidence",
        now: () => new Date("2026-11-21T12:30:00.000Z"),
      });
      const preview = await service.previewFiles({
        filePaths: [detailsFilePath, scheduleFilePath],
        target: { kind: "existing", loanId: loan.id },
        attachmentConfirmed: false,
      });

      expect(preview.reviewState).toBe("attachment-confirmation-required");
      expect(preview.termComparisons).toEqual([]);
      expect(preview.documents.map((document) =>
        document.parsedDocument.identityDisplay.currencyCode
      )).toEqual([null, null]);

      const confirmedPreview = service.confirmAttachmentPreview(preview.previewId);
      expect(confirmedPreview.termComparisons).toContainEqual({
        field: "originalPrincipalMinor",
        sourceLabel: "Opprinnelig lånebeløp",
        sourceValueMinor: 10_000_000,
        savedValueMinor: 10_000_000,
        currencyCode: "NOK",
        status: "matches",
      });
      const evidence = service.acceptPreview(confirmedPreview.previewId, true);

      expect(evidence.documents.map((document) =>
        document.parsedDocument.identityEvidence.currencyCode
      )).toEqual([null, null]);
      expect(evidence.termComparisons).toEqual(confirmedPreview.termComparisons);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("uses a user-selected currency for source-only evidence when the HTML omits currency", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-source-currency-"));
    const databasePath = join(directory, "ledger.sqlite");
    const detailsFilePath = join(
      process.cwd(),
      "tests",
      "fixtures",
      "synthetic",
      "rogaland-2026-11-mortgage-details-bank-layout.html"
    );
    const scheduleFilePath = join(
      process.cwd(),
      "tests",
      "fixtures",
      "synthetic",
      "rogaland-2026-11-mortgage-schedule-bank-layout.html"
    );
    const database = createLocalLedgerDatabase({
      dbPath: databasePath,
      seedData: {
        household: {
          id: "household-mortgage-source-currency",
          name: "Synthetic household",
          createdAtIso: "2026-01-01T00:00:00.000Z",
        },
        accounts: [{
          id: "account-mortgage-source-currency",
          householdId: "household-mortgage-source-currency",
          name: "Current",
          currencyCode: "NOK",
        }],
        transactions: [],
        importJobs: [],
        monthlyCategoryTargets: [],
      },
    });

    try {
      const service = createMortgageBankImportService(database, {
        maxBytesPerFile: 10_000,
        parserLimits: { maxSourceCharacters: 10_000, maxElements: 100, maxDepth: 20 },
        createId: () => "mortgage-source-currency-evidence",
        now: () => new Date("2026-11-21T12:30:00.000Z"),
      });
      const preview = await service.previewFiles({
        filePaths: [detailsFilePath, scheduleFilePath],
        target: {
          kind: "new-source-only",
          label: "Synthetic mortgage",
          currencyCode: "NOK",
        },
        attachmentConfirmed: false,
      });
      const confirmedPreview = service.confirmAttachmentPreview(preview.previewId);
      const evidence = service.acceptPreview(confirmedPreview.previewId, true);

      expect(database.listSourceOnlyLoanRecords("household-mortgage-source-currency"))
        .toMatchObject([{ label: "Synthetic mortgage", currencyCode: "NOK" }]);
      expect(evidence.documents.map((document) =>
        document.parsedDocument.identityEvidence.currencyCode
      )).toEqual([null, null]);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("accepts paired evidence as an immutable version without changing the existing loan", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-acceptance-"));
    const databasePath = join(directory, "ledger.sqlite");
    const snapshotPath = join(directory, "backup.json");
    const detailsFilePath = join(directory, "details.html");
    const scheduleFilePath = join(directory, "schedule.html");
    writeFileSync(detailsFilePath, VALID_DETAILS_HTML.replace(
      "<dt>Restgjeld</dt><dd>99 000,00</dd>",
      "<dt>Restgjeld</dt><dd>99 000,00</dd><dt>Nedbetalt dato</dt><dd>15.12.2050</dd>"
    ), "utf8");
    writeFileSync(scheduleFilePath, VALID_SCHEDULE_HTML, "utf8");
    const database = createLocalLedgerDatabase({
      dbPath: databasePath,
      seedData: {
        household: {
          id: "household-mortgage-import",
          name: "Synthetic household",
          createdAtIso: "2026-01-01T00:00:00.000Z",
        },
        accounts: [{
          id: "account-mortgage-import",
          householdId: "household-mortgage-import",
          name: "Current",
          currencyCode: "NOK",
        }],
        transactions: [{
          id: "transaction-before-mortgage-import",
          householdId: "household-mortgage-import",
          accountId: "account-mortgage-import",
          bookedAtIso: "2026-10-15T12:00:00.000Z",
          amountMinor: -12_500,
          merchantRaw: "Synthetic grocery",
          currencyCode: "NOK",
          sourceType: "manual",
        }],
        importJobs: [],
        monthlyCategoryTargets: [],
      },
    });

    try {
      const loans = createLoanRegistry(database, {
        createId: () => "loan-existing",
        now: () => new Date("2026-11-21T12:00:00.000Z"),
      });
      const loan = loans.create({
        label: "Existing mortgage",
        principalMinor: 10_000_000,
        annualInterestRateBasisPoints: 500,
        termMonths: 120,
        paymentAmountMinor: 100_000,
        paymentFrequency: "monthly",
        currencyCode: "NOK",
      });
      const balance = loans.appendBalance({
        loanId: loan.id,
        effectiveDateIso: "2026-10-01",
        amountMinor: 9_900_000,
      });
      const ledgerCsvBefore = exportLedgerCsvToFile({
        ledger: database,
        outputPath: join(directory, "ledger.csv"),
      });
      const service = createMortgageBankImportService(database, {
        maxBytesPerFile: 10_000,
        parserLimits: { maxSourceCharacters: 10_000, maxElements: 100, maxDepth: 20 },
        createId: () => "mortgage-evidence-v1",
        now: () => new Date("2026-11-21T12:30:00.000Z"),
      });

      const preview = await service.previewFiles({
        filePaths: [detailsFilePath, scheduleFilePath],
        target: { kind: "existing", loanId: loan.id },
        attachmentConfirmed: true,
      });
      expect(preview.reviewState).toBe("paired-schedule-checks-passed");
      expect(preview.payoffConsistency).toEqual({ status: "unverified" });
      expect(preview.documents[0]?.parsedDocument.detailsFields).toContainEqual({
        field: "payoffDate",
        dateIso: "2050-12-15",
        sourceLabel: "Nedbetalt dato",
        sourceValue: "15.12.2050",
      });

      const evidence = service.acceptPreview(preview.previewId);
      expect(evidence).toMatchObject({
        id: "mortgage-evidence-v1",
        loanId: loan.id,
        householdId: "household-mortgage-import",
        versionNumber: 1,
        sourceAsOfDateIso: null,
        importedAtIso: "2026-11-21T12:30:00.000Z",
        pairing: { status: "verified" },
        attachment: { status: "confirmed", verification: "explicit-user-attachment" },
        scheduleValidation: { status: "valid" },
      });
      expect(evidence.documents.map((document) => document.role)).toEqual(["details", "schedule"]);
      expect(getRecord(evidence.documents[0], "details evidence document").identityFingerprint)
        .toMatchObject({
          keyId: expect.stringMatching(/^[0-9a-f]{16}$/),
          references: [expect.stringMatching(/^[0-9a-f]{64}$/)],
        });
      expect(evidence.documents[0]).not.toHaveProperty("sourceHtml");
      expect(evidence.documents[1]).not.toHaveProperty("sourceHtml");
      expect(evidence.documents[0]?.sourceHashSha256).toMatch(/^[0-9a-f]{64}$/);
      expect(evidence.documents[0]?.parsedDocument.detailsFields[0]?.sourceValue)
        .toBe("100 000,00");
      expect(evidence.documents[1]?.parsedDocument.scheduleRows[0]?.paymentMinor).toBe(110_000);
      expect(evidence.documents[1]?.parsedDocument.identityEvidence.loanReference).toBeNull();
      expect(evidence.documents[1]?.parsedDocument.identityEvidence.loanReferenceValues).toEqual([]);
      expect(evidence.documents[1]?.parsedDocument.scheduleRows[0]?.sourceHeaders).toEqual([
        "Termin",
        "Avdrag",
        "Renter",
        "Gebyr",
        "Terminbeløp",
        "Restgjeld",
      ]);
      expect(JSON.stringify(evidence)).not.toContain("Source account");
      expect(JSON.stringify(evidence)).not.toContain("loan-123");
      expect(JSON.stringify(evidence)).not.toContain("<h1>");
      expect(database.listMortgageEvidenceVersions(
        "household-mortgage-import",
        loan.id
      )).toEqual([evidence]);
      expect(loans.list()).toEqual([{ ...loan, balances: [balance] }]);
      const ledgerCsvAfter = exportLedgerCsvToFile({
        ledger: database,
        outputPath: join(directory, "ledger.csv"),
      });
      expect(ledgerCsvAfter.rowCount).toBe(1);
      expect(ledgerCsvAfter.csvText).toBe(ledgerCsvBefore.csvText);

      createBackupSnapshot({
        ...database.loadLedgerSnapshotData(),
        outputPath: snapshotPath,
        createdAtIso: "2026-11-21T12:31:00.000Z",
      });
      expect(restoreBackupSnapshot({ snapshotPath }).mortgageEvidenceVersions).toEqual([evidence]);

      for (const invalidDate of ["2050-02-31", "2051-12-15"]) {
        const malformedSnapshot = getRecord(
          JSON.parse(readFileSync(snapshotPath, "utf8")) as unknown,
          "snapshot"
        );
        const versions = malformedSnapshot["mortgageEvidenceVersions"];
        if (!Array.isArray(versions)) throw new Error("Expected mortgage evidence versions.");
        const documents = getRecord(versions[0], "version")["documents"];
        if (!Array.isArray(documents)) throw new Error("Expected mortgage evidence documents.");
        const parsed = getRecord(getRecord(documents[0], "details")["parsedDocument"], "parsed details");
        const fields = parsed["detailsFields"];
        if (!Array.isArray(fields)) throw new Error("Expected mortgage detail fields.");
        const payoff = fields.find((field) => getRecord(field, "detail field")["field"] === "payoffDate");
        getRecord(payoff, "payoff date")["dateIso"] = invalidDate;
        const malformedPath = join(directory, "invalid-payoff-date-backup.json");
        writeFileSync(malformedPath, JSON.stringify(malformedSnapshot), "utf8");
        const liveState = database.loadLedgerSnapshotData();

        expect(() => database.replaceLedgerSnapshotData(
          restoreBackupSnapshot({ snapshotPath: malformedPath })
        )).toThrow(/Invalid snapshot mortgage evidence documents/);
        expect(database.loadLedgerSnapshotData()).toEqual(liveState);
      }

      for (const invalidYearGroupLabel of [42, "x".repeat(10_001)]) {
        const malformedSnapshot = getRecord(
          JSON.parse(readFileSync(snapshotPath, "utf8")) as unknown,
          "snapshot"
        );
        const versions = malformedSnapshot["mortgageEvidenceVersions"];
        if (!Array.isArray(versions)) throw new Error("Expected mortgage evidence versions.");
        const documents = getRecord(versions[0], "mortgage evidence version")["documents"];
        if (!Array.isArray(documents)) throw new Error("Expected mortgage evidence documents.");
        const schedule = getRecord(documents[1], "schedule evidence document");
        const parsedSchedule = getRecord(schedule["parsedDocument"], "parsed schedule");
        const rows = parsedSchedule["scheduleRows"];
        if (!Array.isArray(rows)) throw new Error("Expected mortgage schedule rows.");
        getRecord(rows[0], "mortgage schedule row")["sourceYearGroupLabel"] = invalidYearGroupLabel;
        const malformedSnapshotPath = join(directory, "invalid-year-group-backup.json");
        writeFileSync(malformedSnapshotPath, JSON.stringify(malformedSnapshot), "utf8");
        const liveState = database.loadLedgerSnapshotData();

        expect(() => database.replaceLedgerSnapshotData(
          restoreBackupSnapshot({ snapshotPath: malformedSnapshotPath })
        )).toThrow(/Invalid snapshot mortgage evidence documents/);
        expect(database.loadLedgerSnapshotData()).toEqual(liveState);
      }

      const ambiguousSnapshot = getRecord(
        JSON.parse(readFileSync(snapshotPath, "utf8")) as unknown,
        "snapshot"
      );
      const ambiguousVersions = ambiguousSnapshot["mortgageEvidenceVersions"];
      if (!Array.isArray(ambiguousVersions)) throw new Error("Expected mortgage evidence versions.");
      const ambiguousDocuments = getRecord(ambiguousVersions[0], "version")["documents"];
      if (!Array.isArray(ambiguousDocuments)) throw new Error("Expected mortgage evidence documents.");
      const ambiguousSchedule = getRecord(
        getRecord(ambiguousDocuments[1], "schedule document")["parsedDocument"],
        "parsed schedule"
      );
      const ambiguousRows = ambiguousSchedule["scheduleRows"];
      if (!Array.isArray(ambiguousRows)) throw new Error("Expected mortgage schedule rows.");
      getRecord(ambiguousRows[1], "second schedule row")["period"] =
        getRecord(ambiguousRows[0], "first schedule row")["period"];
      const ambiguousSnapshotPath = join(directory, "ambiguous-period-backup.json");
      writeFileSync(ambiguousSnapshotPath, JSON.stringify(ambiguousSnapshot), "utf8");
      const liveStateBeforeAmbiguousRestore = database.loadLedgerSnapshotData();
      expect(() => database.replaceLedgerSnapshotData(
        restoreBackupSnapshot({ snapshotPath: ambiguousSnapshotPath })
      )).toThrow(/Invalid snapshot mortgage evidence documents/);
      expect(database.loadLedgerSnapshotData()).toEqual(liveStateBeforeAmbiguousRestore);

      const liveStateBeforeRejectedRestore = database.loadLedgerSnapshotData();
      const rawHtmlSnapshot = getRecord(
        JSON.parse(readFileSync(snapshotPath, "utf8")) as unknown,
        "snapshot"
      );
      const mortgageVersions = rawHtmlSnapshot["mortgageEvidenceVersions"];
      if (!Array.isArray(mortgageVersions)) throw new Error("Expected mortgage evidence versions.");
      const firstVersion = getRecord(mortgageVersions[0], "mortgage evidence version");
      const documents = firstVersion["documents"];
      if (!Array.isArray(documents)) throw new Error("Expected mortgage evidence documents.");
      const firstDocument = getRecord(documents[0], "mortgage evidence document");
      getRecord(firstDocument["parsedDocument"], "parsed mortgage document")["sourceHtml"] =
        VALID_DETAILS_HTML;
      const rawHtmlSnapshotPath = join(directory, "raw-html-backup.json");
      writeFileSync(rawHtmlSnapshotPath, JSON.stringify(rawHtmlSnapshot), "utf8");
      expect(() => database.replaceLedgerSnapshotData(
        restoreBackupSnapshot({ snapshotPath: rawHtmlSnapshotPath })
      )).toThrow(/Invalid snapshot mortgage evidence documents/);
      expect(database.loadLedgerSnapshotData()).toEqual(liveStateBeforeRejectedRestore);

      const incompatibleSnapshotPath = join(directory, "incompatible-backup.json");
      const incompatibleSnapshot = getRecord(
        JSON.parse(readFileSync(snapshotPath, "utf8")) as unknown,
        "snapshot"
      );
      getRecord(incompatibleSnapshot["metadata"], "snapshot metadata")["version"] = "999";
      writeFileSync(incompatibleSnapshotPath, JSON.stringify(incompatibleSnapshot), "utf8");
      expect(() => database.replaceLedgerSnapshotData(
        restoreBackupSnapshot({ snapshotPath: incompatibleSnapshotPath })
      )).toThrow(/Unsupported snapshot version/);
      expect(database.loadLedgerSnapshotData()).toEqual(liveStateBeforeRejectedRestore);

      const liveStateBeforeInterruptedRestore = database.loadLedgerSnapshotData();
      const faultDatabase = new DatabaseSync(databasePath);
      try {
        faultDatabase.exec(`
          CREATE TRIGGER reject_mortgage_evidence_restore
          BEFORE INSERT ON mortgage_evidence_versions
          WHEN NEW.id = 'mortgage-evidence-v1'
          BEGIN
            SELECT RAISE(ABORT, 'synthetic mortgage restore failure');
          END;
        `);
      } finally {
        faultDatabase.close();
      }
      expect(() => database.replaceLedgerSnapshotData(restoreBackupSnapshot({ snapshotPath })))
        .toThrow("synthetic mortgage restore failure");
      expect(database.loadLedgerSnapshotData()).toEqual(liveStateBeforeInterruptedRestore);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("sanitizes stored evidence, rejects legacy snapshots, and restores current evidence", () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-storage-sanitization-"));
    const databasePath = join(directory, "ledger.sqlite");
    const backupPath = join(directory, "legacy-backup.json");
    const legacySnapshotPath = join(directory, "version-17-backup.json");
    const foreignSnapshotPath = join(directory, "foreign-identity-backup.json");
    const malformedSnapshotPath = join(directory, "malformed-identity-backup.json");
    const householdId = "household-mortgage-sanitization";
    const parserLimits = { maxSourceCharacters: 10_000, maxElements: 100, maxDepth: 20 };
    const legacyParsedDocument = parseRogalandMortgageHtml(
      SOURCE_CONTEXT_SCHEDULE_HTML,
      parserLimits
    );
    const database = createLocalLedgerDatabase({
      dbPath: databasePath,
      seedData: {
        household: {
          id: householdId,
          name: "Synthetic household",
          createdAtIso: "2026-01-01T00:00:00.000Z",
        },
        accounts: [],
        transactions: [],
        importJobs: [],
        monthlyCategoryTargets: [],
      },
    });
    let databaseOpen = true;

    try {
      const loan = createLoanRegistry(database, {
        createId: () => "loan-mortgage-sanitization",
        now: () => new Date("2026-11-21T12:00:00.000Z"),
      }).create({
        label: "Sanitization test mortgage",
        principalMinor: 10_000_000,
        annualInterestRateBasisPoints: 500,
        termMonths: 120,
        paymentAmountMinor: 100_000,
        paymentFrequency: "monthly",
        currencyCode: "NOK",
      });
      const legacyVersion = {
        id: "legacy-mortgage-evidence",
        loanId: loan.id,
        householdId,
        versionNumber: 1,
        sourceAsOfDateIso: null,
        importedAtIso: "2026-11-21T12:30:00.000Z",
        documents: [{
          role: "schedule" as const,
          sourceHashSha256: "a".repeat(64),
          parserVersion: "2",
          parserLimits,
          parsedDocument: legacyParsedDocument,
        }],
        pairing: null,
        attachment: {
          status: "confirmed" as const,
          verification: "explicit-user-attachment" as const,
        },
        termComparisons: [],
        termDifferencesAcknowledged: false,
        scheduleValidation: null,
      };

      database.close();
      databaseOpen = false;
      const legacyDatabase = new DatabaseSync(databasePath);
      try {
        legacyDatabase.prepare(`
          INSERT INTO mortgage_evidence_versions (
            id, loan_id, household_id, version_number, source_as_of_date_iso,
            imported_at_iso, documents_json, pairing_json, attachment_json,
            term_comparisons_json, term_differences_acknowledged, schedule_validation_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          legacyVersion.id,
          legacyVersion.loanId,
          legacyVersion.householdId,
          legacyVersion.versionNumber,
          legacyVersion.sourceAsOfDateIso,
          legacyVersion.importedAtIso,
          JSON.stringify(legacyVersion.documents, (key, value: unknown) =>
            key === "sourceYearGroupLabel" ? undefined : value
          ),
          null,
          JSON.stringify(legacyVersion.attachment),
          JSON.stringify(legacyVersion.termComparisons),
          0,
          null
        );
      } finally {
        legacyDatabase.close();
      }

      const migratedDatabase = createLocalLedgerDatabase({ dbPath: databasePath });
      try {
        const migratedVersion = migratedDatabase.listMortgageEvidenceVersions(
          householdId,
          loan.id
        )[0];
        expect(migratedVersion).toBeDefined();
        expect(JSON.stringify(migratedVersion)).not.toContain("loan-123");
        expect(JSON.stringify(migratedVersion)).not.toContain("Source account");
        expect(migratedVersion?.documents[0]?.parsedDocument.identityEvidence.loanReference)
          .toBeNull();
        expect(migratedVersion?.documents[0]?.parsedDocument.scheduleRows[0]?.sourceHeaders)
          .toEqual(["Termin", "Avdrag", "Renter", "Gebyr", "Terminbeløp", "Restgjeld"]);
        expect(migratedVersion?.documents[0]?.parsedDocument.scheduleRows[0]?.sourceYearGroupLabel)
          .toBeNull();
        const storedRow = new DatabaseSync(databasePath);
        try {
          const storedDocuments = storedRow.prepare(
            "SELECT documents_json FROM mortgage_evidence_versions WHERE id = ?"
          ).get(legacyVersion.id) as { documents_json: string };
          expect(storedDocuments.documents_json).not.toContain("loan-123");
          expect(storedDocuments.documents_json).not.toContain("Source account");
        } finally {
          storedRow.close();
        }

        const snapshot = migratedDatabase.loadLedgerSnapshotData();
        const mortgageEvidenceVersions = snapshot.mortgageEvidenceVersions;
        if (mortgageEvidenceVersions === undefined) {
          throw new Error("Expected migrated mortgage evidence in the ledger snapshot.");
        }
        createBackupSnapshot({
          ...snapshot,
          outputPath: backupPath,
          mortgageEvidenceVersions: mortgageEvidenceVersions.map((version) => ({
            ...version,
            documents: version.documents.map((document) => ({
              ...document,
              parsedDocument: legacyParsedDocument,
            })),
          })),
        });
        const legacySnapshot = getRecord(
          JSON.parse(readFileSync(backupPath, "utf8")) as unknown,
          "legacy snapshot"
        );
        getRecord(legacySnapshot["metadata"], "legacy snapshot metadata")["version"] = "17";
        const legacyVersions = legacySnapshot["mortgageEvidenceVersions"];
        if (!Array.isArray(legacyVersions)) {
          throw new Error("Expected legacy mortgage evidence versions.");
        }
        for (const version of legacyVersions) {
          const documents = getRecord(version, "legacy mortgage evidence version")["documents"];
          if (!Array.isArray(documents)) {
            throw new Error("Expected legacy mortgage evidence documents.");
          }
          for (const document of documents) {
            const legacyDocument = getRecord(document, "legacy mortgage evidence document");
            delete legacyDocument["identityFingerprint"];
            const parsedDocument = getRecord(legacyDocument["parsedDocument"], "legacy parsed document");
            if (!Array.isArray(parsedDocument["scheduleRows"])) {
              throw new Error("Expected legacy mortgage schedule rows.");
            }
            for (const row of parsedDocument["scheduleRows"]) {
              delete getRecord(row, "legacy mortgage schedule row")["sourceYearGroupLabel"];
            }
          }
        }
        writeFileSync(legacySnapshotPath, JSON.stringify(legacySnapshot), "utf8");
        expect(() => restoreBackupSnapshot({ snapshotPath: legacySnapshotPath }))
          .toThrow(/Unsupported snapshot version/);
        migratedDatabase.replaceLedgerSnapshotData(
          restoreBackupSnapshot({ snapshotPath: backupPath })
        );
        const restoredVersion = migratedDatabase.listMortgageEvidenceVersions(
          householdId,
          loan.id
        )[0];
        expect(JSON.stringify(restoredVersion)).not.toContain("loan-123");
        expect(JSON.stringify(restoredVersion)).not.toContain("Source account");
        const localKeyId = migratedDatabase.mortgageIdentityFingerprinter.keyId;
        expect(restoredVersion?.documents[0]?.identityFingerprint?.keyId).toBe(localKeyId);
        expect(restoredVersion?.documents[0]?.parsedDocument.scheduleRows[0]?.sourceYearGroupLabel)
          .toBe("2026");

        const foreignKeyId = localKeyId === "0000000000000000"
          ? "1111111111111111"
          : "0000000000000000";
        const currentSnapshotData = migratedDatabase.loadLedgerSnapshotData();
        const foreignVersions = currentSnapshotData.mortgageEvidenceVersions?.map((version) => ({
          ...version,
          documents: version.documents.map((document) => {
            if (document.identityFingerprint === undefined) {
              throw new Error("Expected a fingerprint on restored mortgage evidence.");
            }
            return {
              ...document,
              identityFingerprint: {
                ...document.identityFingerprint,
                keyId: foreignKeyId,
              },
            };
          }),
        }));
        if (foreignVersions === undefined) {
          throw new Error("Expected restored mortgage evidence versions.");
        }
        createBackupSnapshot({
          ...currentSnapshotData,
          outputPath: foreignSnapshotPath,
          createdAtIso: "2026-11-21T12:31:00.000Z",
          mortgageEvidenceVersions: foreignVersions,
        });
        migratedDatabase.replaceLedgerSnapshotData(
          restoreBackupSnapshot({ snapshotPath: foreignSnapshotPath })
        );
        const restoredForeignVersion = migratedDatabase.listMortgageEvidenceVersions(
          householdId,
          loan.id
        )[0];
        expect(restoredForeignVersion?.documents[0]?.identityFingerprint?.keyId)
          .toBe(foreignKeyId);

        const malformedSnapshot = getRecord(
          JSON.parse(readFileSync(foreignSnapshotPath, "utf8")) as unknown,
          "foreign identity snapshot"
        );
        const malformedVersions = malformedSnapshot["mortgageEvidenceVersions"];
        if (!Array.isArray(malformedVersions)) {
          throw new Error("Expected foreign mortgage evidence versions.");
        }
        const malformedDocuments = getRecord(
          malformedVersions[0],
          "foreign mortgage evidence version"
        )["documents"];
        if (!Array.isArray(malformedDocuments)) {
          throw new Error("Expected foreign mortgage evidence documents.");
        }
        const malformedFingerprint = getRecord(
          getRecord(malformedDocuments[0], "foreign mortgage evidence document")["identityFingerprint"],
          "foreign mortgage identity fingerprint"
        );
        const fingerprintReferences = malformedFingerprint["references"];
        if (!Array.isArray(fingerprintReferences) || fingerprintReferences.length === 0) {
          throw new Error("Expected foreign mortgage identity references.");
        }
        fingerprintReferences[0] = "not-a-fingerprint";
        writeFileSync(malformedSnapshotPath, JSON.stringify(malformedSnapshot), "utf8");
        expect(() => restoreBackupSnapshot({ snapshotPath: malformedSnapshotPath }))
          .toThrow(/Invalid snapshot mortgage evidence documents/);
      } finally {
        migratedDatabase.close();
      }
    } finally {
      if (databaseOpen) database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("retains unsupported product-type evidence through acceptance and backup restore", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-product-type-"));
    const databasePath = join(directory, "ledger.sqlite");
    const snapshotPath = join(directory, "backup.json");
    const detailsFilePath = join(directory, "details.html");
    const scheduleFilePath = join(directory, "schedule.html");
    const unsupportedProductType = {
      field: "unsupportedProductType",
      sourceLabel: "Lånetype",
      sourceValue: "Rammelån",
    };
    const detailsWithProductType = VALID_DETAILS_HTML.replace(
      "<dt>Opprinnelig lånebeløp</dt>",
      "<dt>Lånetype</dt><dd>Rammelån</dd><dt>Opprinnelig lånebeløp</dt>"
    );
    writeFileSync(detailsFilePath, detailsWithProductType, "utf8");
    writeFileSync(scheduleFilePath, VALID_SCHEDULE_HTML, "utf8");
    const database = createLocalLedgerDatabase({
      dbPath: databasePath,
      seedData: {
        household: {
          id: "household-mortgage-product-type",
          name: "Synthetic household",
          createdAtIso: "2026-01-01T00:00:00.000Z",
        },
        accounts: [{
          id: "account-mortgage-product-type",
          householdId: "household-mortgage-product-type",
          name: "Current",
          currencyCode: "NOK",
        }],
        transactions: [],
        importJobs: [],
        monthlyCategoryTargets: [],
      },
    });

    try {
      const loans = createLoanRegistry(database, {
        createId: () => "loan-product-type",
        now: () => new Date("2026-11-21T12:00:00.000Z"),
      });
      const loan = loans.create({
        label: "Existing mortgage",
        principalMinor: 10_000_000,
        annualInterestRateBasisPoints: 500,
        termMonths: 120,
        paymentAmountMinor: 100_000,
        paymentFrequency: "monthly",
        currencyCode: "NOK",
      });
      const service = createMortgageBankImportService(database, {
        maxBytesPerFile: 10_000,
        parserLimits: { maxSourceCharacters: 10_000, maxElements: 100, maxDepth: 20 },
        createId: () => "mortgage-evidence-product-type",
        now: () => new Date("2026-11-21T12:30:00.000Z"),
      });
      const preview = await service.previewFiles({
        filePaths: [detailsFilePath, scheduleFilePath],
        target: { kind: "existing", loanId: loan.id },
        attachmentConfirmed: true,
      });

      expect(preview.reviewState).toBe("review-required");
      expect(preview.documents[0]?.parsedDocument.detailsFields)
        .toContainEqual(unsupportedProductType);
      const accepted = service.acceptPreview(preview.previewId, true);
      const acceptedDetails = accepted.documents.find((document) => document.role === "details");
      expect(acceptedDetails?.parsedDocument.detailsFields).toContainEqual(unsupportedProductType);

      createBackupSnapshot({
        ...database.loadLedgerSnapshotData(),
        outputPath: snapshotPath,
        createdAtIso: "2026-11-21T12:31:00.000Z",
      });
      const snapshot = getRecord(
        JSON.parse(readFileSync(snapshotPath, "utf8")) as unknown,
        "snapshot"
      );
      const metadata = getRecord(snapshot["metadata"], "snapshot metadata");
      expect(metadata["version"]).toBe(SNAPSHOT_VERSION);
      const restored = restoreBackupSnapshot({ snapshotPath });
      const restoredDetails = restored.mortgageEvidenceVersions[0]?.documents.find(
        (document) => document.role === "details"
      );
      expect(restoredDetails?.parsedDocument.detailsFields).toContainEqual(unsupportedProductType);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("persists an explicit source date separately from import time", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-source-date-"));
    const databasePath = join(directory, "ledger.sqlite");
    const detailsFilePath = join(directory, "details.html");
    const scheduleFilePath = join(directory, "schedule.html");
    const datedDetails = VALID_DETAILS_HTML.replace(
      "<dt>Lånenummer</dt>",
      "<dt>Utskriftsdato</dt><dd>21.11.2026</dd><dt>Lånenummer</dt>"
    );
    writeFileSync(detailsFilePath, datedDetails, "utf8");
    writeFileSync(scheduleFilePath, VALID_SCHEDULE_HTML, "utf8");
    const database = createLocalLedgerDatabase({
      dbPath: databasePath,
      seedData: {
        household: {
          id: "household-mortgage-source-date",
          name: "Synthetic household",
          createdAtIso: "2026-01-01T00:00:00.000Z",
        },
        accounts: [{
          id: "account-mortgage-source-date",
          householdId: "household-mortgage-source-date",
          name: "Current",
          currencyCode: "NOK",
        }],
        transactions: [],
        importJobs: [],
        monthlyCategoryTargets: [],
      },
    });

    try {
      const loans = createLoanRegistry(database, {
        createId: () => "loan-source-date",
        now: () => new Date("2026-11-21T12:00:00.000Z"),
      });
      const loan = loans.create({
        label: "Existing mortgage",
        principalMinor: 10_000_000,
        annualInterestRateBasisPoints: 500,
        termMonths: 120,
        paymentAmountMinor: 100_000,
        paymentFrequency: "monthly",
        currencyCode: "NOK",
      });
      const service = createMortgageBankImportService(database, {
        maxBytesPerFile: 10_000,
        parserLimits: { maxSourceCharacters: 10_000, maxElements: 100, maxDepth: 20 },
        createId: () => "dated-evidence",
        now: () => new Date("2026-11-22T09:00:00.000Z"),
      });
      const preview = await service.previewFiles({
        filePaths: [detailsFilePath, scheduleFilePath],
        target: { kind: "existing", loanId: loan.id },
        attachmentConfirmed: true,
      });
      const evidence = service.acceptPreview(preview.previewId);

      expect(evidence.sourceAsOfDateIso).toBe("2026-11-21");
      expect(evidence.importedAtIso).toBe("2026-11-22T09:00:00.000Z");
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("compares refreshed mortgage schedules only across confirmed identity and source dates", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-refresh-comparison-"));
    const databasePath = join(directory, "ledger.sqlite");
    const detailsFilePath = join(directory, "details.html");
    const scheduleFilePath = join(directory, "schedule.html");
    const datedDetails = VALID_DETAILS_HTML.replace(
      "<dt>Lånenummer</dt>",
      "<dt>Utskriftsdato</dt><dd>21.11.2026</dd><dt>Lånenummer</dt>"
    );
    writeFileSync(detailsFilePath, datedDetails, "utf8");
    writeFileSync(scheduleFilePath, VALID_SCHEDULE_HTML, "utf8");
    const database = createLocalLedgerDatabase({
      dbPath: databasePath,
      seedData: {
        household: {
          id: "household-mortgage-refresh-comparison",
          name: "Synthetic household",
          createdAtIso: "2026-01-01T00:00:00.000Z",
        },
        accounts: [{
          id: "account-mortgage-refresh-comparison",
          householdId: "household-mortgage-refresh-comparison",
          name: "Current",
          currencyCode: "NOK",
        }],
        transactions: [],
        importJobs: [],
        monthlyCategoryTargets: [],
      },
    });

    try {
      let generatedId = 0;
      const service = createMortgageBankImportService(database, {
        maxBytesPerFile: 10_000,
        parserLimits: { maxSourceCharacters: 10_000, maxElements: 100, maxDepth: 20 },
        createId: () => `mortgage-refresh-${++generatedId}`,
        now: () => new Date("2026-11-21T12:30:00.000Z"),
      });
      const baselinePreview = await service.previewFiles({
        filePaths: [detailsFilePath, scheduleFilePath],
        target: { kind: "new-source-only", label: "Rogaland mortgage", currencyCode: "NOK" },
        attachmentConfirmed: true,
      });
      const baseline = service.acceptPreview(baselinePreview.previewId);
      const changedSchedule = VALID_SCHEDULE_HTML
        .replace(
          "<td>Januar 2026</td><td>1 000,00</td><td>90,00</td><td>10,00</td><td>1 100,00</td><td>99 000,00</td>",
          "<td>Januar 2026</td><td>1 100,00</td><td>90,00</td><td>10,00</td><td>1 200,00</td><td>98 900,00</td>"
        )
        .replace(
          "<td>Februar 2026</td><td>1 000,00</td><td>89,00</td><td>10,00</td><td>1 099,00</td><td>98 000,00</td>",
          "<td>Februar 2026</td><td>900,00</td><td>89,00</td><td>10,00</td><td>999,00</td><td>98 000,00</td>"
        );
      writeFileSync(scheduleFilePath, changedSchedule, "utf8");
      const refreshPreview = await service.previewFiles({
        filePaths: [detailsFilePath, scheduleFilePath],
        target: { kind: "existing", loanId: baseline.loanId },
        attachmentConfirmed: true,
      });

      expect(refreshPreview.refreshComparison).toEqual({
        status: "comparable",
        unchangedPeriods: [],
        changedPeriods: [
          {
            period: "2026-01",
            fields: ["principalMinor", "paymentMinor", "projectedClosingBalanceMinor"],
            currencyCode: "NOK",
            values: [
              { field: "principalMinor", previous: 100_000, current: 110_000 },
              { field: "paymentMinor", previous: 110_000, current: 120_000 },
              { field: "projectedClosingBalanceMinor", previous: 9_900_000, current: 9_890_000 },
            ],
          },
          {
            period: "2026-02",
            fields: ["principalMinor", "paymentMinor"],
            currencyCode: "NOK",
            values: [
              { field: "principalMinor", previous: 100_000, current: 90_000 },
              { field: "paymentMinor", previous: 109_900, current: 99_900 },
            ],
          },
        ],
        addedFutureCoverage: [],
        expiredPriorCoverage: [],
        missingFutureCoverage: [],
        granularityChanges: [],
      });
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("surfaces and records acknowledgement of imported values that differ from saved loan terms", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-term-conflict-"));
    const databasePath = join(directory, "ledger.sqlite");
    const detailsFilePath = join(directory, "details.html");
    const scheduleFilePath = join(directory, "schedule.html");
    const datedDetails = VALID_DETAILS_HTML
      .replace(
        "<dt>Lånenummer</dt>",
        "<dt>Utskriftsdato</dt><dd>21.11.2026</dd><dt>Lånenummer</dt>"
      )
      .replace(
        "<dt>Restgjeld</dt><dd>99 000,00</dd>",
        "<dt>Restgjeld</dt><dd>99 000,00</dd><dt>Nominell rente</dt><dd>5,25 %</dd>"
      );
    writeFileSync(detailsFilePath, datedDetails, "utf8");
    writeFileSync(scheduleFilePath, VALID_SCHEDULE_HTML, "utf8");
    const database = createLocalLedgerDatabase({
      dbPath: databasePath,
      seedData: {
        household: {
          id: "household-mortgage-term-conflict",
          name: "Synthetic household",
          createdAtIso: "2026-01-01T00:00:00.000Z",
        },
        accounts: [{
          id: "account-mortgage-term-conflict",
          householdId: "household-mortgage-term-conflict",
          name: "Current",
          currencyCode: "NOK",
        }],
        transactions: [],
        importJobs: [],
        monthlyCategoryTargets: [],
      },
    });

    try {
      const loans = createLoanRegistry(database, {
        createId: () => "loan-term-conflict",
        now: () => new Date("2026-11-21T12:00:00.000Z"),
      });
      const loan = loans.create({
        label: "Existing mortgage",
        principalMinor: 300_000_000,
        annualInterestRateBasisPoints: 450,
        termMonths: 300,
        paymentAmountMinor: 1_750_000,
        paymentFrequency: "monthly",
        currencyCode: "NOK",
      });
      loans.appendBalance({
        loanId: loan.id,
        effectiveDateIso: "2026-11-21",
        amountMinor: 9_800_000,
      });
      const service = createMortgageBankImportService(database, {
        maxBytesPerFile: 10_000,
        parserLimits: { maxSourceCharacters: 10_000, maxElements: 100, maxDepth: 20 },
        createId: () => "term-conflict-evidence",
        now: () => new Date("2026-11-21T12:30:00.000Z"),
      });
      const preview = await service.previewFiles({
        filePaths: [detailsFilePath, scheduleFilePath],
        target: { kind: "existing", loanId: loan.id },
        attachmentConfirmed: true,
      });

      expect(preview.termComparisons).toEqual([
        {
          field: "originalPrincipalMinor",
          sourceLabel: "Opprinnelig lånebeløp",
          sourceValueMinor: 10_000_000,
          savedValueMinor: 300_000_000,
          currencyCode: "NOK",
          status: "differs",
        },
        {
          field: "remainingPrincipalMinor",
          sourceLabel: "Restgjeld",
          sourceValueMinor: 9_900_000,
          savedValueMinor: 9_800_000,
          currencyCode: "NOK",
          savedEffectiveDateIso: "2026-11-21",
          status: "differs",
        },
        {
          field: "nominalAnnualRateBasisPoints",
          sourceLabel: "Nominell rente",
          sourceValueBasisPoints: 525,
          savedValueBasisPoints: 450,
          status: "differs",
        },
      ]);
      expect(() => service.acceptPreview(preview.previewId))
        .toThrow("Review and acknowledge imported differences before acceptance.");
      const accepted = service.acceptPreview(preview.previewId, false, true);
      expect(accepted.termComparisons).toEqual(preview.termComparisons);
      expect(accepted.termDifferencesAcknowledged).toBe(true);
      expect(database.listMortgageEvidenceVersions(
        "household-mortgage-term-conflict",
        loan.id
      )[0]).toMatchObject({
        termComparisons: preview.termComparisons,
        termDifferencesAcknowledged: true,
      });
      expect(loans.list()[0]?.principalMinor).toBe(300_000_000);
      expect(loans.list()[0]?.balances[0]?.amountMinor).toBe(9_800_000);

      database.createSourceOnlyLoanRecord({
        id: "incomplete-term-conflict",
        householdId: "household-mortgage-term-conflict",
        label: "Incomplete mortgage",
        currencyCode: "NOK",
        createdAtIso: "2026-11-21T12:00:00.000Z",
        responsibilityShareBasisPoints: 10_000,
        recordStatus: "source-only",
      });
      createLoanRegistry(database, { createId: () => "incomplete-balance" }).appendBalance({
        loanId: "incomplete-term-conflict",
        effectiveDateIso: "2026-11-21",
        amountMinor: 9_800_000,
      });
      const incompletePreview = await service.previewFiles({
        filePaths: [detailsFilePath, scheduleFilePath],
        target: { kind: "existing", loanId: "incomplete-term-conflict" },
        attachmentConfirmed: true,
      });
      expect(incompletePreview.termComparisons).toEqual([{
        field: "remainingPrincipalMinor",
        sourceLabel: "Restgjeld",
        sourceValueMinor: 9_900_000,
        savedValueMinor: 9_800_000,
        currencyCode: "NOK",
        savedEffectiveDateIso: "2026-11-21",
        status: "differs",
      }]);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("blocks later evidence when a paired source conflicts, even if details omit identity", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-reference-change-"));
    const databasePath = join(directory, "ledger.sqlite");
    const detailsFilePath = join(directory, "details.html");
    const scheduleFilePath = join(directory, "schedule.html");
    const bookedTransaction = {
      id: "protected-payment",
      householdId: "household-mortgage-reference",
      accountId: "account-mortgage-reference",
      bookedAtIso: "2026-11-20T00:00:00.000Z",
      amountMinor: -110_000,
      merchantRaw: "Synthetic mortgage payment",
      currencyCode: "NOK",
      sourceType: "manual",
    } as const;
    const checkpoint = {
      id: "protected-checkpoint",
      accountId: "account-mortgage-reference",
      dateIso: "2026-11-20",
      currencyCode: "NOK",
      balanceMinor: 9_000_000,
      source: "Synthetic statement",
      recordedAtIso: "2026-11-21T12:05:00.000Z",
    };
    writeFileSync(detailsFilePath, VALID_DETAILS_HTML, "utf8");
    writeFileSync(scheduleFilePath, VALID_SCHEDULE_HTML, "utf8");
    const database = createLocalLedgerDatabase({
      dbPath: databasePath,
      seedData: {
        household: {
          id: "household-mortgage-reference",
          name: "Synthetic household",
          createdAtIso: "2026-01-01T00:00:00.000Z",
        },
        accounts: [{
          id: "account-mortgage-reference",
          householdId: "household-mortgage-reference",
          name: "Current",
          currencyCode: "NOK",
        }],
        transactions: [bookedTransaction],
        importJobs: [],
        monthlyCategoryTargets: [],
      },
    });

    try {
      database.appendAccountBalanceCheckpoint(checkpoint);
      const loans = createLoanRegistry(database, {
        createId: () => "loan-reference-stable",
        now: () => new Date("2026-11-21T12:00:00.000Z"),
      });
      const loan = loans.create({
        label: "Existing mortgage",
        principalMinor: 10_000_000,
        annualInterestRateBasisPoints: 500,
        termMonths: 120,
        paymentAmountMinor: 100_000,
        paymentFrequency: "monthly",
        currencyCode: "NOK",
      });
      let generatedId = 0;
      const service = createMortgageBankImportService(database, {
        maxBytesPerFile: 10_000,
        parserLimits: { maxSourceCharacters: 10_000, maxElements: 100, maxDepth: 20 },
        createId: () => `mortgage-reference-version-${++generatedId}`,
        now: () => new Date("2026-11-21T12:30:00.000Z"),
      });
      const initialPreview = await service.previewFiles({
        filePaths: [detailsFilePath, scheduleFilePath],
        target: { kind: "existing", loanId: loan.id },
        attachmentConfirmed: true,
      });
      const initialEvidence = service.acceptPreview(initialPreview.previewId);

      const conflictingSchedule = VALID_SCHEDULE_HTML.replaceAll("loan-123", "loan-456");
      const conflictVariants = [
        {
          name: "the paired pages identify different loans",
          detailsHtml: VALID_DETAILS_HTML,
          scheduleHtml: conflictingSchedule,
        },
        {
          name: "both pages identify another loan",
          detailsHtml: VALID_DETAILS_HTML.replace("loan-123", "loan-456"),
          scheduleHtml: conflictingSchedule,
        },
        {
          name: "the schedule conflicts while details omit identity",
          detailsHtml: VALID_DETAILS_HTML.replace(
            /<dt>Lånenummer<\/dt><dd>loan-123<\/dd>/u,
            ""
          ),
          scheduleHtml: conflictingSchedule,
        },
      ];
      for (const variant of conflictVariants) {
        writeFileSync(detailsFilePath, variant.detailsHtml, "utf8");
        writeFileSync(scheduleFilePath, variant.scheduleHtml, "utf8");
        const conflictingPreview = await service.previewFiles({
          filePaths: [detailsFilePath, scheduleFilePath],
          target: { kind: "existing", loanId: loan.id },
          attachmentConfirmed: true,
        });

        expect(conflictingPreview.reviewState).toBe("identity-conflict");
        expect(conflictingPreview.refreshComparison?.status).toBe("identity-conflict");
        expect(() => service.acceptPreview(conflictingPreview.previewId))
          .toThrow("Mortgage import preview is not ready for acceptance.");
        expect(database.listMortgageEvidenceVersions(
          "household-mortgage-reference",
          loan.id
        )).toEqual([initialEvidence]);
        expect(database.loadLedgerSnapshotData().transactions).toEqual([bookedTransaction]);
        expect(database.listAccountBalanceCheckpoints("account-mortgage-reference"))
          .toEqual([checkpoint]);
      }

      writeFileSync(detailsFilePath, VALID_DETAILS_HTML, "utf8");
      writeFileSync(scheduleFilePath, VALID_SCHEDULE_HTML, "utf8");
      const evidenceDatabase = new DatabaseSync(databasePath);
      try {
        const row = evidenceDatabase.prepare(`
          SELECT documents_json FROM mortgage_evidence_versions
          WHERE loan_id = ? ORDER BY version_number DESC LIMIT 1
        `).get(loan.id) as { documents_json: string };
        const documents: unknown = JSON.parse(row.documents_json);
        if (!Array.isArray(documents) || documents.length === 0) {
          throw new Error("Expected persisted mortgage evidence documents.");
        }
        for (const document of documents) {
          const fingerprint = getRecord(
            getRecord(document, "persisted mortgage evidence document").identityFingerprint,
            "persisted mortgage identity fingerprint"
          );
          if (typeof fingerprint.keyId !== "string") {
            throw new Error("Expected a persisted mortgage identity fingerprint key id.");
          }
          fingerprint.keyId = fingerprint.keyId === "0000000000000000"
            ? "1111111111111111"
            : "0000000000000000";
        }
        evidenceDatabase.prepare(
          "UPDATE mortgage_evidence_versions SET documents_json = ? WHERE loan_id = ?"
        ).run(JSON.stringify(documents), loan.id);
      } finally {
        evidenceDatabase.close();
      }

      const unavailableIdentityPreview = await service.previewFiles({
        filePaths: [detailsFilePath, scheduleFilePath],
        target: { kind: "existing", loanId: loan.id },
        attachmentConfirmed: false,
      });
      expect(unavailableIdentityPreview.reviewState).toBe("identity-check-unavailable");
      expect(() => service.acceptPreview(unavailableIdentityPreview.previewId))
        .toThrow("Mortgage import preview is not ready for acceptance.");

      const revealIdentity = Reflect.get(service, "revealAttachmentIdentity");
      expect(typeof revealIdentity).toBe("function");
      const revealedPreview = Reflect.apply(
        revealIdentity,
        service,
        [unavailableIdentityPreview.previewId]
      );
      expect(getRecord(revealedPreview, "revealed mortgage preview"))
        .toMatchObject({
          identityReferenceDisclosure: {
            documents: [
              { role: "details", references: ["loan-123"] },
              { role: "schedule", references: ["loan-123"] },
            ],
          },
        });
      expect(() => service.confirmAttachmentPreview(unavailableIdentityPreview.previewId))
        .toThrow("Review and acknowledge the unavailable identity check before confirmation.");
      const confirmUnavailableIdentity = Reflect.get(service, "confirmAttachmentPreview");
      const confirmedPreview = Reflect.apply(
        confirmUnavailableIdentity,
        service,
        [unavailableIdentityPreview.previewId, true]
      );
      expect(getRecord(confirmedPreview, "confirmed mortgage preview").attachment)
        .toMatchObject({
          status: "confirmed",
          identityCheck: "unavailable",
        });
      const acceptedEvidence = service.acceptPreview(
        unavailableIdentityPreview.previewId,
        false,
        false,
        { kind: "new-baseline" }
      );
      expect(acceptedEvidence.attachment).toMatchObject({
        status: "confirmed",
        identityCheck: "unavailable",
      });
      expect(JSON.stringify(acceptedEvidence)).not.toContain("loan-123");
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it.each([
    {
      fileName: "details.html",
      source: VALID_DETAILS_HTML,
      expectedReviewState: "details-checks-passed",
      expectedRole: "details",
    },
    {
      fileName: "schedule.html",
      source: VALID_SCHEDULE_HTML,
      expectedReviewState: "schedule-checks-passed",
      expectedRole: "schedule",
    },
  ] as const)(
    "accepts a single $expectedRole document as a separate evidence version",
    async ({ fileName, source, expectedReviewState, expectedRole }) => {
      const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-single-acceptance-"));
      const databasePath = join(directory, "ledger.sqlite");
      const filePath = join(directory, fileName);
      writeFileSync(filePath, source, "utf8");
      const database = createLocalLedgerDatabase({
        dbPath: databasePath,
        seedData: {
          household: {
            id: "household-mortgage-single",
            name: "Synthetic household",
            createdAtIso: "2026-01-01T00:00:00.000Z",
          },
          accounts: [{
            id: "account-mortgage-single",
            householdId: "household-mortgage-single",
            name: "Current",
            currencyCode: "NOK",
          }],
          transactions: [],
          importJobs: [],
          monthlyCategoryTargets: [],
        },
      });

      try {
        const loans = createLoanRegistry(database, {
          createId: () => "loan-single",
          now: () => new Date("2026-11-21T12:00:00.000Z"),
        });
        const loan = loans.create({
          label: "Existing mortgage",
          principalMinor: 10_000_000,
          annualInterestRateBasisPoints: 500,
          termMonths: 120,
          paymentAmountMinor: 100_000,
          paymentFrequency: "monthly",
          currencyCode: "NOK",
        });
        const service = createMortgageBankImportService(database, {
          maxBytesPerFile: 10_000,
          parserLimits: { maxSourceCharacters: 10_000, maxElements: 100, maxDepth: 20 },
          createId: () => `mortgage-${expectedRole}-evidence`,
          now: () => new Date("2026-11-21T12:30:00.000Z"),
        });
        const preview = await service.previewFiles({
          filePaths: [filePath],
          target: { kind: "existing", loanId: loan.id },
          attachmentConfirmed: true,
        });

        expect(preview.reviewState).toBe(expectedReviewState);
        const evidence = service.acceptPreview(preview.previewId);
        expect(evidence.documents.map((document) => document.role)).toEqual([expectedRole]);
        expect(evidence.scheduleValidation?.status ?? null)
          .toBe(expectedRole === "schedule" ? "valid" : null);
        expect(database.listMortgageEvidenceVersions(
          "household-mortgage-single",
          loan.id
        )).toEqual([evidence]);
      } finally {
        database.close();
        rmSync(directory, { recursive: true, force: true });
      }
    }
  );

  it("creates an incomplete loan only in the same acceptance that stores its evidence", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-new-source-only-"));
    const databasePath = join(directory, "ledger.sqlite");
    const snapshotPath = join(directory, "backup.json");
    const detailsFilePath = join(directory, "details.html");
    const scheduleFilePath = join(directory, "schedule.html");
    writeFileSync(detailsFilePath, VALID_DETAILS_HTML, "utf8");
    writeFileSync(scheduleFilePath, VALID_SCHEDULE_HTML, "utf8");
    const database = createLocalLedgerDatabase({
      dbPath: databasePath,
      seedData: {
        household: {
          id: "household-mortgage-new",
          name: "Synthetic household",
          createdAtIso: "2026-01-01T00:00:00.000Z",
        },
        accounts: [{
          id: "account-mortgage-new",
          householdId: "household-mortgage-new",
          name: "Current",
          currencyCode: "NOK",
        }],
        transactions: [],
        importJobs: [],
        monthlyCategoryTargets: [],
      },
    });

    try {
      let generatedId = 0;
      const service = createMortgageBankImportService(database, {
        maxBytesPerFile: 10_000,
        parserLimits: { maxSourceCharacters: 10_000, maxElements: 100, maxDepth: 20 },
        createId: () => `mortgage-record-${++generatedId}`,
        now: () => new Date("2026-11-21T12:30:00.000Z"),
      });
      const preview = await Reflect.apply(service.previewFiles, service, [{
        filePaths: [detailsFilePath, scheduleFilePath],
        target: { kind: "new-source-only", label: "Rogaland mortgage", currencyCode: "NOK" },
        attachmentConfirmed: true,
      }]) as { previewId: string; reviewState: string };
      expect(preview.reviewState).toBe("paired-schedule-checks-passed");
      const evidence = service.acceptPreview(preview.previewId);
      const sourceOnlyLoan = database.listSourceOnlyLoanRecords("household-mortgage-new");

      expect(sourceOnlyLoan).toEqual([{
        id: evidence.loanId,
        householdId: "household-mortgage-new",
        label: "Rogaland mortgage",
        currencyCode: "NOK",
        createdAtIso: "2026-11-21T12:30:00.000Z",
        responsibilityShareBasisPoints: 10_000,
        recordStatus: "source-only",
      }]);
      expect("principalMinor" in sourceOnlyLoan[0]!).toBe(false);
      expect(database.listMortgageEvidenceVersions(
        "household-mortgage-new",
        evidence.loanId
      )).toEqual([evidence]);
      expect(service.acceptPreview(preview.previewId)).toEqual(evidence);

      const repeatedPreview = await service.previewFiles({
        filePaths: [detailsFilePath, scheduleFilePath],
        target: { kind: "existing", loanId: evidence.loanId },
        attachmentConfirmed: true,
      });
      expect(repeatedPreview.refreshComparison?.status).toBe("identity-unavailable");
      expect(service.acceptPreview(
        repeatedPreview.previewId, false, false, { kind: "new-baseline" }
      ).id).toBe(evidence.id);

      writeFileSync(
        detailsFilePath,
        VALID_DETAILS_HTML.replace("99 000,00", "98 000,00"),
        "utf8"
      );
      const nextPreview = await service.previewFiles({
        filePaths: [detailsFilePath, scheduleFilePath],
        target: { kind: "existing", loanId: evidence.loanId },
        attachmentConfirmed: true,
      });
      expect(() => service.acceptPreview(nextPreview.previewId))
        .toThrow("Choose how this mortgage evidence relates to the current accepted version.");
      const nextEvidence = service.acceptPreview(
        nextPreview.previewId,
        false,
        false,
        { kind: "new-baseline" }
      );
      expect(nextEvidence.loanId).toBe(evidence.loanId);
      expect(nextEvidence.versionNumber).toBe(2);
      expect(database.listSourceOnlyLoanRecords("household-mortgage-new")).toEqual(sourceOnlyLoan);
      expect(database.listMortgageEvidenceVersions(
        "household-mortgage-new",
        evidence.loanId
      )).toEqual([evidence, nextEvidence]);
      expect(database.listMortgageEvidenceLifecycleEvents(
        "household-mortgage-new",
        evidence.loanId
      )).toMatchObject([
        {
          kind: "accept",
          versionId: evidence.id,
          previousVersionId: null,
          continuityDecision: { kind: "new-baseline" },
        },
        {
          kind: "accept",
          versionId: nextEvidence.id,
          previousVersionId: evidence.id,
          continuityDecision: { kind: "new-baseline" },
        },
      ]);

      const expectedIdentities = [
        { loanId: evidence.loanId, year: 2026, month: 1 },
        { loanId: evidence.loanId, year: 2026, month: 2 },
      ];
      expect(service.listEvidenceSummaries()).toMatchObject([
        { id: evidence.id, monthlyObligationIdentities: expectedIdentities },
        { id: nextEvidence.id, monthlyObligationIdentities: expectedIdentities },
      ]);

      const scheduleDocument = evidence.documents.find((document) => document.role === "schedule");
      const january = scheduleDocument?.parsedDocument.scheduleRows[0];
      if (scheduleDocument === undefined || january === undefined) {
        throw new Error("Expected January schedule evidence.");
      }
      const mixedPeriods = {
        ...evidence,
        documents: [{
          ...scheduleDocument,
          parsedDocument: {
            ...scheduleDocument.parsedDocument,
            scheduleRows: [
              january,
              { ...january, period: { granularity: "annual" as const, year: 2026 } },
              { ...january, period: { granularity: "unknown" as const } },
            ],
          },
        }],
      };
      expect(createMortgageEvidenceAcceptanceSummary(mixedPeriods).monthlyObligationIdentities)
        .toEqual([{ loanId: evidence.loanId, year: 2026, month: 1 }]);
      expect(createMortgageEvidenceAcceptanceSummary({
        ...mixedPeriods,
        loanId: "another-loan",
      }).monthlyObligationIdentities).toEqual([
        { loanId: "another-loan", year: 2026, month: 1 },
      ]);
      expect(() => createMortgageEvidenceAcceptanceSummary({
        ...mixedPeriods,
        documents: [{
          ...scheduleDocument,
          parsedDocument: {
            ...scheduleDocument.parsedDocument,
            scheduleRows: [january, january],
          },
        }],
      })).toThrow("Mortgage evidence contains ambiguous monthly obligations.");

      createBackupSnapshot({ ...database.loadLedgerSnapshotData(), outputPath: snapshotPath });
      database.replaceLedgerSnapshotData(restoreBackupSnapshot({ snapshotPath }));
      expect(service.listEvidenceSummaries()).toMatchObject([
        { id: evidence.id, monthlyObligationIdentities: expectedIdentities },
        { id: nextEvidence.id, monthlyObligationIdentities: expectedIdentities },
      ]);
      expect(database.listMortgageEvidenceLifecycleEvents(
        "household-mortgage-new",
        evidence.loanId
      )).toMatchObject([
        { kind: "accept", versionId: evidence.id, previousVersionId: null },
        { kind: "accept", versionId: nextEvidence.id, previousVersionId: evidence.id },
      ]);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("undoes the current acceptance without changing the source-only loan or evidence versions", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-evidence-undo-"));
    const databasePath = join(directory, "ledger.sqlite");
    const detailsFilePath = join(directory, "details.html");
    const scheduleFilePath = join(directory, "schedule.html");
    const datedDetails = VALID_DETAILS_HTML.replace(
      "<dt>Lånenummer</dt>",
      "<dt>Utskriftsdato</dt><dd>21.11.2026</dd><dt>Lånenummer</dt>"
    );
    writeFileSync(detailsFilePath, datedDetails, "utf8");
    writeFileSync(scheduleFilePath, VALID_SCHEDULE_HTML, "utf8");
    const database = createLocalLedgerDatabase({
      dbPath: databasePath,
      seedData: {
        household: {
          id: "household-mortgage-undo",
          name: "Synthetic household",
          createdAtIso: "2026-01-01T00:00:00.000Z",
        },
        accounts: [{
          id: "account-mortgage-undo",
          householdId: "household-mortgage-undo",
          name: "Current",
          currencyCode: "NOK",
        }],
        transactions: [],
        importJobs: [],
        monthlyCategoryTargets: [],
      },
    });

    try {
      let generatedId = 0;
      const service = createMortgageBankImportService(database, {
        maxBytesPerFile: 10_000,
        parserLimits: { maxSourceCharacters: 10_000, maxElements: 100, maxDepth: 20 },
        createId: () => `mortgage-undo-${++generatedId}`,
        now: () => new Date("2026-11-21T12:30:00.000Z"),
      });
      const baselinePreview = await service.previewFiles({
        filePaths: [detailsFilePath, scheduleFilePath],
        target: { kind: "new-source-only", label: "Rogaland mortgage", currencyCode: "NOK" },
        attachmentConfirmed: true,
      });
      const baseline = service.acceptPreview(baselinePreview.previewId);
      writeFileSync(detailsFilePath, datedDetails.replace("21.11.2026", "22.11.2026"), "utf8");
      const refreshPreview = await service.previewFiles({
        filePaths: [detailsFilePath, scheduleFilePath],
        target: { kind: "existing", loanId: baseline.loanId },
        attachmentConfirmed: true,
      });
      const refreshed = service.acceptPreview(
        refreshPreview.previewId,
        false,
        false,
        { kind: "same-loan" }
      );
      const sourceOnlyLoanBeforeUndo = database.listSourceOnlyLoanRecords("household-mortgage-undo");

      const undoPreview = service.previewUndo(baseline.loanId);
      expect(undoPreview).toMatchObject({
        selectedVersionId: refreshed.id,
        restoredVersionId: baseline.id,
        schedulePeriodKeys: ["2026-01", "2026-02"],
      });
      const undoEvent = service.confirmUndo(undoPreview.previewId);
      expect(undoEvent).toMatchObject({
        kind: "undo",
        restoredVersionId: baseline.id,
      });
      expect(service.confirmUndo(undoPreview.previewId)).toEqual(undoEvent);
      expect(database.listMortgageEvidenceVersions(
        "household-mortgage-undo",
        baseline.loanId
      )).toEqual([baseline, refreshed]);
      expect(database.listSourceOnlyLoanRecords("household-mortgage-undo"))
        .toEqual(sourceOnlyLoanBeforeUndo);
      expect(service.previewUndo(baseline.loanId)).toMatchObject({
        selectedVersionId: baseline.id,
        restoredVersionId: null,
      });
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("requires a fresh mortgage evidence undo preview after the loan changes", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-undo-stale-"));
    const databasePath = join(directory, "ledger.sqlite");
    const detailsFilePath = join(directory, "details.html");
    const scheduleFilePath = join(directory, "schedule.html");
    writeFileSync(detailsFilePath, VALID_DETAILS_HTML, "utf8");
    writeFileSync(scheduleFilePath, VALID_SCHEDULE_HTML, "utf8");
    const database = createLocalLedgerDatabase({
      dbPath: databasePath,
      seedData: {
        household: {
          id: "household-mortgage-undo-stale",
          name: "Synthetic household",
          createdAtIso: "2026-01-01T00:00:00.000Z",
        },
        accounts: [{
          id: "account-mortgage-undo-stale",
          householdId: "household-mortgage-undo-stale",
          name: "Current",
          currencyCode: "NOK",
        }],
        transactions: [],
        importJobs: [],
        monthlyCategoryTargets: [],
      },
    });

    try {
      const loans = createLoanRegistry(database, {
        createId: () => "loan-mortgage-undo-stale",
        now: () => new Date("2026-11-21T12:00:00.000Z"),
      });
      const loan = loans.create({
        label: "Existing mortgage",
        principalMinor: 10_000_000,
        annualInterestRateBasisPoints: 500,
        termMonths: 120,
        paymentAmountMinor: 100_000,
        paymentFrequency: "monthly",
        currencyCode: "NOK",
      });
      let generatedId = 0;
      const service = createMortgageBankImportService(database, {
        maxBytesPerFile: 10_000,
        parserLimits: { maxSourceCharacters: 10_000, maxElements: 100, maxDepth: 20 },
        createId: () => `mortgage-undo-stale-event-${++generatedId}`,
        now: () => new Date("2026-11-21T12:30:00.000Z"),
      });
      const preview = await service.previewFiles({
        filePaths: [detailsFilePath, scheduleFilePath],
        target: { kind: "existing", loanId: loan.id },
        attachmentConfirmed: true,
      });
      service.acceptPreview(preview.previewId);
      const staleUndoPreview = service.previewUndo(loan.id);
      database.updateLoanResponsibilityShare(loan.id, 5_000);

      expect(() => service.confirmUndo(staleUndoPreview.previewId))
        .toThrow("Mortgage evidence changed after undo preview.");
      expect(database.listMortgageEvidenceLifecycleEvents(
        "household-mortgage-undo-stale",
        loan.id
      )).toHaveLength(1);

      const freshUndoPreview = service.previewUndo(loan.id);
      service.confirmUndo(freshUndoPreview.previewId);
      expect(database.listLoanRecords("household-mortgage-undo-stale"))
        .toMatchObject([{ id: loan.id, responsibilityShareBasisPoints: 5_000 }]);
      expect(database.listMortgageEvidenceLifecycleEvents(
        "household-mortgage-undo-stale",
        loan.id
      )).toHaveLength(2);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("preserves supported zero-principal evidence when a later debt increase needs review", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-zero-principal-"));
    const databasePath = join(directory, "ledger.sqlite");
    const detailsFilePath = join(directory, "details.html");
    const scheduleFilePath = join(directory, "schedule.html");
    writeFileSync(detailsFilePath, VALID_DETAILS_HTML, "utf8");
    writeFileSync(scheduleFilePath, ZERO_PRINCIPAL_SCHEDULE_HTML, "utf8");
    const database = createLocalLedgerDatabase({
      dbPath: databasePath,
      seedData: {
        household: {
          id: "household-mortgage-zero-principal",
          name: "Synthetic household",
          createdAtIso: "2026-01-01T00:00:00.000Z",
        },
        accounts: [{
          id: "account-mortgage-zero-principal",
          householdId: "household-mortgage-zero-principal",
          name: "Current",
          currencyCode: "NOK",
        }],
        transactions: [],
        importJobs: [],
        monthlyCategoryTargets: [],
      },
    });

    try {
      let generatedId = 0;
      const service = createMortgageBankImportService(database, {
        maxBytesPerFile: 10_000,
        parserLimits: { maxSourceCharacters: 10_000, maxElements: 100, maxDepth: 20 },
        createId: () => `mortgage-zero-principal-${++generatedId}`,
        now: () => new Date("2026-11-21T12:30:00.000Z"),
      });
      const preview = await service.previewFiles({
        filePaths: [detailsFilePath, scheduleFilePath],
        target: { kind: "new-source-only", label: "Rogaland mortgage", currencyCode: "NOK" },
        attachmentConfirmed: true,
      });
      const evidence = service.acceptPreview(preview.previewId);
      const schedule = evidence.documents.find((document) => document.role === "schedule");

      expect(evidence.scheduleValidation).toEqual({ status: "valid", issues: [] });
      expect(schedule?.parsedDocument.scheduleRows[0]).toMatchObject({
        principalMinor: 0,
        interestMinor: 9_000,
        feeMinor: 1_000,
        paymentMinor: 10_000,
        projectedClosingBalanceMinor: 10_000_000,
      });
      expect(database.listSourceOnlyLoanRecords("household-mortgage-zero-principal"))
        .toEqual([{
          id: evidence.loanId,
          householdId: "household-mortgage-zero-principal",
          label: "Rogaland mortgage",
          currencyCode: "NOK",
          createdAtIso: "2026-11-21T12:30:00.000Z",
          responsibilityShareBasisPoints: 10_000,
          recordStatus: "source-only",
        }]);
      expect(database.listLoanRecords("household-mortgage-zero-principal")).toEqual([]);
      const snapshot = database.loadLedgerSnapshotData();
      expect(snapshot.loanBalanceSnapshots).toEqual([]);
      expect(snapshot.transactions).toEqual([]);

      writeFileSync(scheduleFilePath, ZERO_PRINCIPAL_SCHEDULE_HTML.replace(
        "</table>",
        `<tr><td>Februar 2026</td><td>0,00</td><td>90,00</td><td>10,00</td><td>100,00</td><td>100 100,00</td></tr></table>`
      ), "utf8");
      const refreshPreview = await service.previewFiles({
        filePaths: [detailsFilePath, scheduleFilePath],
        target: { kind: "existing", loanId: evidence.loanId },
        attachmentConfirmed: false,
      });
      expect(refreshPreview.reviewState).toBe("review-required");
      expect(refreshPreview.validation).toEqual({
        status: "partial",
        issues: [{ code: "unreconciled-balance-increase", rowIndex: 1 }],
      });
      expect(database.loadLedgerSnapshotData()).toEqual(snapshot);

      expect(() => service.acceptPreview(refreshPreview.previewId))
        .toThrow(/not ready for acceptance/);
      expect(database.loadLedgerSnapshotData()).toEqual(snapshot);

      const refreshedEvidence = service.acceptPreview(
        refreshPreview.previewId,
        true,
        false,
        { kind: "new-baseline" }
      );
      expect(refreshedEvidence.loanId).toBe(evidence.loanId);
      expect(refreshedEvidence.versionNumber).toBe(2);
      expect(refreshedEvidence.scheduleValidation).toEqual({
        status: "partial",
        issues: [{ code: "unreconciled-balance-increase", rowIndex: 1 }],
      });
      const refreshedSchedule = refreshedEvidence.documents.find(
        (document) => document.role === "schedule"
      );
      expect(refreshedSchedule?.parsedDocument.scheduleRows).toMatchObject([
        {
          period: { granularity: "monthly", year: 2026, month: 1 },
          principalMinor: 0,
          interestMinor: 9_000,
          feeMinor: 1_000,
          paymentMinor: 10_000,
          projectedClosingBalanceMinor: 10_000_000,
        },
        {
          period: { granularity: "monthly", year: 2026, month: 2 },
          principalMinor: 0,
          interestMinor: 9_000,
          feeMinor: 1_000,
          paymentMinor: 10_000,
          projectedClosingBalanceMinor: 10_010_000,
        },
      ]);
      expect(database.listMortgageEvidenceVersions(
        "household-mortgage-zero-principal",
        evidence.loanId
      )).toEqual([evidence, refreshedEvidence]);
      expect(database.loadLedgerSnapshotData()).toEqual({
        ...snapshot,
        mortgageEvidenceVersions: [evidence, refreshedEvidence],
        mortgageEvidenceLifecycleEvents: [
          expect.objectContaining({
            kind: "accept", versionId: evidence.id, previousVersionId: null,
          }),
          expect.objectContaining({
            kind: "accept",
            versionId: refreshedEvidence.id,
            previousVersionId: evidence.id,
          }),
        ],
      });
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("rejects acceptance after the selected loan changes since preview", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-stale-preview-"));
    const databasePath = join(directory, "ledger.sqlite");
    const detailsFilePath = join(directory, "details.html");
    const scheduleFilePath = join(directory, "schedule.html");
    writeFileSync(detailsFilePath, VALID_DETAILS_HTML, "utf8");
    writeFileSync(scheduleFilePath, VALID_SCHEDULE_HTML, "utf8");
    const database = createLocalLedgerDatabase({
      dbPath: databasePath,
      seedData: {
        household: {
          id: "household-mortgage-stale",
          name: "Synthetic household",
          createdAtIso: "2026-01-01T00:00:00.000Z",
        },
        accounts: [{
          id: "account-mortgage-stale",
          householdId: "household-mortgage-stale",
          name: "Current",
          currencyCode: "NOK",
        }],
        transactions: [],
        importJobs: [],
        monthlyCategoryTargets: [],
      },
    });

    try {
      const loans = createLoanRegistry(database, {
        createId: () => "loan-stale",
        now: () => new Date("2026-11-21T12:00:00.000Z"),
      });
      const loan = loans.create({
        label: "Existing mortgage",
        principalMinor: 10_000_000,
        annualInterestRateBasisPoints: 500,
        termMonths: 120,
        paymentAmountMinor: 100_000,
        paymentFrequency: "monthly",
        currencyCode: "NOK",
      });
      const service = createMortgageBankImportService(database, {
        maxBytesPerFile: 10_000,
        parserLimits: { maxSourceCharacters: 10_000, maxElements: 100, maxDepth: 20 },
        createId: () => "stale-evidence",
        now: () => new Date("2026-11-21T12:30:00.000Z"),
      });
      const preview = await service.previewFiles({
        filePaths: [detailsFilePath, scheduleFilePath],
        target: { kind: "existing", loanId: loan.id },
        attachmentConfirmed: true,
      });
      loans.updateResponsibilityShare({
        loanId: loan.id,
        responsibilityShareBasisPoints: 5_000,
      });

      expect(() => service.acceptPreview(preview.previewId))
        .toThrow("Loan changed after mortgage evidence preview.");
      expect(database.listMortgageEvidenceVersions("household-mortgage-stale", loan.id))
        .toEqual([]);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("reads a local UTF-8 HTML file within the configured byte limit", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-html-"));
    const filePath = join(directory, "schedule.html");
    const source = "<h1>Nedbetalingsplan</h1>";
    writeFileSync(filePath, source, "utf8");

    try {
      expect(await readBoundedMortgageHtmlFile(filePath, Buffer.byteLength(source))).toBe(source);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("rejects a file that exceeds the byte limit without returning truncated content", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-html-limit-"));
    const filePath = join(directory, "schedule.html");
    writeFileSync(filePath, "<h1>too large</h1>", "utf8");

    try {
      await expect(readBoundedMortgageHtmlFile(filePath, 8)).rejects.toThrow(RangeError);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("rejects malformed UTF-8 rather than guessing an encoding", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-html-encoding-"));
    const filePath = join(directory, "schedule.html");
    writeFileSync(filePath, Buffer.from([0x3c, 0x68, 0x3e, 0xc3, 0x28]));

    try {
      await expect(readBoundedMortgageHtmlFile(filePath, 8)).rejects.toThrow(TypeError);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("honors cancellation before opening the file", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-html-cancel-"));
    const filePath = join(directory, "schedule.html");
    writeFileSync(filePath, "<h1>Nedbetalingsplan</h1>", "utf8");
    const controller = new AbortController();
    controller.abort();

    try {
      await expect(readBoundedMortgageHtmlFile(filePath, 1_000, controller.signal))
        .rejects.toThrow();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("reports schedule checks separately from import acceptance", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-preview-"));
    const filePath = join(directory, "schedule.html");
    writeFileSync(filePath, VALID_SCHEDULE_HTML, "utf8");

    try {
      const preview = await previewMortgageScheduleFile({
        filePath,
        maxBytes: Buffer.byteLength(VALID_SCHEDULE_HTML),
        parserLimits: {
          maxSourceCharacters: VALID_SCHEDULE_HTML.length,
          maxElements: 100,
          maxDepth: 20,
        },
        loanIdentity: SELECTED_LOAN_IDENTITY,
        attachmentConfirmed: false,
      });

      expect(preview.reviewState).toBe("schedule-checks-passed");
      expect(preview.parsedDocument.parseStatus).toBe("parsed");
      expect(preview.validation).toEqual({ status: "valid", issues: [] });
      expect(preview.parsedDocument.identityDisplay.maskedLoanReference).toBe("****-123");
      expect(preview.parsedDocument).not.toHaveProperty("identityEvidence");
      expect(preview.parsedDocument.scheduleRows[0]).not.toHaveProperty("sourceValues");
      expect(JSON.stringify(preview)).not.toContain("loan-123");
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("previews original semantic source cells without unrelated identifier columns", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-source-context-"));
    const filePath = join(directory, "schedule.html");
    const networkFetch = vi.fn(() => {
      throw new Error("Network access is not allowed in mortgage import integration tests.");
    });
    const consoleSpies = [
      vi.spyOn(console, "debug").mockImplementation(() => {}),
      vi.spyOn(console, "info").mockImplementation(() => {}),
      vi.spyOn(console, "log").mockImplementation(() => {}),
      vi.spyOn(console, "warn").mockImplementation(() => {}),
      vi.spyOn(console, "error").mockImplementation(() => {}),
    ];
    vi.stubGlobal("fetch", networkFetch);

    try {
      writeFileSync(filePath, SOURCE_CONTEXT_SCHEDULE_HTML, "utf8");
      const preview = await previewMortgageScheduleFile({
        filePath,
        maxBytes: Buffer.byteLength(SOURCE_CONTEXT_SCHEDULE_HTML),
        parserLimits: {
          maxSourceCharacters: SOURCE_CONTEXT_SCHEDULE_HTML.length,
          maxElements: 100,
          maxDepth: 20,
        },
        loanIdentity: SELECTED_LOAN_IDENTITY,
        attachmentConfirmed: true,
      });

      expect(preview.parsedDocument.scheduleRows[0]?.sourceExcerpt).toEqual({
        yearGroupLabel: "2026",
        cells: [
          { sourceLabel: "Termin", sourceValue: "Januar" },
          { sourceLabel: "Avdrag", sourceValue: "1 000,00" },
          { sourceLabel: "Renter", sourceValue: "90,00" },
          { sourceLabel: "Gebyr", sourceValue: "10,00" },
          { sourceLabel: "Terminbeløp", sourceValue: "1 100,00" },
          { sourceLabel: "Restgjeld", sourceValue: "99 000,00" },
        ],
      });
      expect(preview.parsedDocument.scheduleRows[0]).not.toHaveProperty("sourceHeaders");
      expect(preview.parsedDocument.scheduleRows[0]).not.toHaveProperty("sourceValues");
      expect(JSON.stringify(preview)).not.toContain("Source account");
      expect(JSON.stringify(preview)).not.toContain("loan-123");
      expect(JSON.stringify(preview)).not.toContain("example.invalid");
      expect(JSON.stringify(preview)).not.toContain("<script>");
      expect(preview.parsedDocument.identityDisplay.maskedLoanReference).toBe("****-123");
      expect(networkFetch).not.toHaveBeenCalled();

      const loggedContent = consoleSpies
        .flatMap((spy) => spy.mock.calls)
        .flatMap((call) => call)
        .map((argument) =>
          argument instanceof Error
            ? argument.message
            : typeof argument === "string"
              ? argument
              : JSON.stringify(argument) ?? String(argument)
        )
        .join("\n");
      expect(loggedContent).not.toContain(SOURCE_CONTEXT_SCHEDULE_HTML);
      expect(loggedContent).not.toContain("loan-123");
    } finally {
      vi.unstubAllGlobals();
      consoleSpies.forEach((spy) => spy.mockRestore());
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("does not log financial source content when bounded preview rejects a file", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-source-error-"));
    const filePath = join(directory, "schedule.html");
    const sensitiveSource =
      '<h1>PRIVATE-LOAN-REFERENCE-7421</h1><p>Restgjeld: 987 654,32</p>';
    const consoleSpies = [
      vi.spyOn(console, "debug").mockImplementation(() => {}),
      vi.spyOn(console, "info").mockImplementation(() => {}),
      vi.spyOn(console, "log").mockImplementation(() => {}),
      vi.spyOn(console, "warn").mockImplementation(() => {}),
      vi.spyOn(console, "error").mockImplementation(() => {}),
    ];

    try {
      writeFileSync(filePath, sensitiveSource, "utf8");
      await expect(previewMortgageScheduleFile({
        filePath,
        maxBytes: 8,
        parserLimits: { maxSourceCharacters: 100, maxElements: 100, maxDepth: 20 },
        loanIdentity: SELECTED_LOAN_IDENTITY,
        attachmentConfirmed: true,
      })).rejects.toThrow(RangeError);

      const loggedContent = consoleSpies
        .flatMap((spy) => spy.mock.calls)
        .flatMap((call) => call)
        .map((argument) =>
          argument instanceof Error
            ? argument.message
            : typeof argument === "string"
              ? argument
              : JSON.stringify(argument) ?? String(argument)
        )
        .join("\n");
      expect(loggedContent).not.toContain(sensitiveSource);
      expect(loggedContent).not.toContain("PRIVATE-LOAN-REFERENCE-7421");
    } finally {
      consoleSpies.forEach((spy) => spy.mockRestore());
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("requires partial review for inconsistent rows while preserving valid later periods", async () => {
    const changedPayment = VALID_SCHEDULE_HTML.replace("1 100,00", "1 100,01");
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-preview-invalid-"));
    const filePath = join(directory, "schedule.html");
    writeFileSync(filePath, changedPayment, "utf8");

    try {
      const preview = await previewMortgageScheduleFile({
        filePath,
        maxBytes: Buffer.byteLength(changedPayment),
        parserLimits: {
          maxSourceCharacters: changedPayment.length,
          maxElements: 100,
          maxDepth: 20,
        },
        loanIdentity: SELECTED_LOAN_IDENTITY,
        attachmentConfirmed: false,
      });

      expect(preview.reviewState).toBe("review-required");
      expect(preview.validation).toEqual({
        status: "invalid",
        issues: [{ code: "payment-total-mismatch", rowIndex: 0 }],
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("blocks contradictory source identity even after explicit confirmation", async () => {
    const conflictingSchedule = VALID_SCHEDULE_HTML.replace("loan-123", "loan-456");
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-preview-conflict-"));
    const filePath = join(directory, "schedule.html");
    writeFileSync(filePath, conflictingSchedule, "utf8");

    try {
      const preview = await previewMortgageScheduleFile({
        filePath,
        maxBytes: Buffer.byteLength(conflictingSchedule),
        parserLimits: {
          maxSourceCharacters: conflictingSchedule.length,
          maxElements: 100,
          maxDepth: 20,
        },
        loanIdentity: SELECTED_LOAN_IDENTITY,
        attachmentConfirmed: true,
      });

      expect(preview.reviewState).toBe("identity-conflict");
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("requires attachment confirmation when the source has no identity evidence", async () => {
    const unidentifiedSchedule = VALID_SCHEDULE_HTML.replace(
      /<dl>[\s\S]*?<\/dl>/,
      ""
    );
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-preview-identity-unknown-"));
    const filePath = join(directory, "schedule.html");
    writeFileSync(filePath, unidentifiedSchedule, "utf8");

    try {
      const preview = await previewMortgageScheduleFile({
        filePath,
        maxBytes: Buffer.byteLength(unidentifiedSchedule),
        parserLimits: {
          maxSourceCharacters: unidentifiedSchedule.length,
          maxElements: 100,
          maxDepth: 20,
        },
        loanIdentity: SELECTED_LOAN_IDENTITY,
        attachmentConfirmed: false,
      });

      expect(preview.reviewState).toBe("attachment-confirmation-required");
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("requires explicit review of a nonzero payoff-month balance and preserves it in backup", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-payoff-review-"));
    const detailsFilePath = join(directory, "details.html");
    const scheduleFilePath = join(directory, "schedule.html");
    const snapshotPath = join(directory, "backup.json");
    writeFileSync(detailsFilePath, VALID_DETAILS_HTML.replace(
      "</dl>",
      "<dt>Nedbetalt dato</dt><dd>15.02.2026</dd></dl>"
    ), "utf8");
    writeFileSync(scheduleFilePath, VALID_SCHEDULE_HTML, "utf8");
    const database = createLocalLedgerDatabase({
      dbPath: join(directory, "ledger.sqlite"),
      seedData: {
        household: {
          id: "household-payoff-review",
          name: "Synthetic household",
          createdAtIso: "2026-01-01T00:00:00.000Z",
        },
        accounts: [],
        transactions: [],
        importJobs: [],
        monthlyCategoryTargets: [],
      },
    });

    try {
      const service = createMortgageBankImportService(database, {
        createId: () => "payoff-review-evidence",
        now: () => new Date("2026-11-21T12:30:00.000Z"),
      });
      const preview = await service.previewFiles({
        filePaths: [detailsFilePath, scheduleFilePath],
        target: { kind: "new-source-only", label: "Mortgage", currencyCode: "NOK" },
        attachmentConfirmed: true,
      });
      expect(preview.payoffConsistency).toEqual({ status: "mismatch", rowIndex: 1 });
      expect(preview.reviewState).toBe("review-required");
      expect(preview.validation).toEqual({
        status: "partial",
        issues: [{ code: "payoff-date-closing-balance-mismatch", rowIndex: 1 }],
      });
      expect(() => service.acceptPreview(preview.previewId)).toThrow("not ready for acceptance");
      const evidence = service.acceptPreview(preview.previewId, true);
      expect(evidence.scheduleValidation).toEqual(preview.validation);
      createBackupSnapshot({
        ...database.loadLedgerSnapshotData(),
        outputPath: snapshotPath,
        createdAtIso: "2026-11-21T12:31:00.000Z",
      });
      expect(restoreBackupSnapshot({ snapshotPath }).mortgageEvidenceVersions).toEqual([evidence]);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("pairs verified details and schedule files before reporting schedule checks", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-paired-preview-"));
    const detailsFilePath = join(directory, "details.html");
    const scheduleFilePath = join(directory, "schedule.html");
    writeFileSync(detailsFilePath, VALID_DETAILS_HTML, "utf8");
    writeFileSync(scheduleFilePath, VALID_SCHEDULE_HTML, "utf8");

    try {
      const preview = await previewMortgageDocumentPair({
        detailsFilePath,
        scheduleFilePath,
        maxBytesPerFile: 10_000,
        parserLimits: { maxSourceCharacters: 10_000, maxElements: 100, maxDepth: 20 },
        attachmentConfirmed: false,
      });

      expect(preview.reviewState).toBe("paired-schedule-checks-passed");
      expect(preview.pairing).toEqual({ status: "verified", verification: "matching-identifiers" });
      expect(preview.validation).toEqual({ status: "valid", issues: [] });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("does not pair contradictory details and schedule files after confirmation", async () => {
    const conflictingDetails = VALID_DETAILS_HTML.replace("loan-123", "loan-456");
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-paired-conflict-"));
    const detailsFilePath = join(directory, "details.html");
    const scheduleFilePath = join(directory, "schedule.html");
    writeFileSync(detailsFilePath, conflictingDetails, "utf8");
    writeFileSync(scheduleFilePath, VALID_SCHEDULE_HTML, "utf8");

    try {
      const preview = await previewMortgageDocumentPair({
        detailsFilePath,
        scheduleFilePath,
        maxBytesPerFile: 10_000,
        parserLimits: { maxSourceCharacters: 10_000, maxElements: 100, maxDepth: 20 },
        attachmentConfirmed: true,
      });

      expect(preview.reviewState).toBe("identity-conflict");
      expect(preview.validation).toBeNull();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe("mortgage import CI contract", () => {
  it("keeps mortgage profiling out of the Windows Playwright CI lane", () => {
    const workflow = readFileSync(join(process.cwd(), ".github", "workflows", "ci.yml"), "utf8");
    const playwrightStart = workflow.indexOf("  playwright-windows:");
    const nextJob = workflow.indexOf("  pr-guardrails:", playwrightStart);
    expect(playwrightStart).toBeGreaterThanOrEqual(0);
    expect(nextJob).toBeGreaterThan(playwrightStart);

    const playwrightJob = workflow.slice(playwrightStart, nextJob);
    const shardWorkflow = readFileSync(join(process.cwd(), ".github", "workflows", "playwright-windows-shard.yml"), "utf8");
    for (const phase of [playwrightJob, shardWorkflow]) {
      expect(phase).not.toContain("Mortgage import benchmark proxy probe");
      expect(phase).not.toContain("benchmark:mortgage-import");
    }
  });
});

describe("mortgage preview cancellation", () => {
  it("does not persist a source-only loan or evidence when preview is cancelled", async () => {
    const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-preview-cancel-"));
    const databasePath = join(directory, "ledger.sqlite");
    const detailsFilePath = join(directory, "details.html");
    const scheduleFilePath = join(directory, "schedule.html");
    const householdId = "mortgage-cancel-household";
    writeFileSync(detailsFilePath, VALID_DETAILS_HTML, "utf8");
    writeFileSync(scheduleFilePath, VALID_SCHEDULE_HTML, "utf8");
    const database = createLocalLedgerDatabase({
      dbPath: databasePath,
      seedData: {
        household: {
          id: householdId,
          name: "Synthetic household",
          createdAtIso: "2026-01-01T00:00:00.000Z",
        },
        accounts: [{
          id: "mortgage-cancel-account",
          householdId,
          name: "Synthetic account",
          currencyCode: "NOK",
        }],
        transactions: [],
        importJobs: [],
        monthlyCategoryTargets: [],
      },
    });

    try {
      const service = createMortgageBankImportService(database);
      const requestId = "mortgage-preview-cancel";
      service.beginPreviewRequest(requestId);
      const pendingPreview = service.previewFiles({
        requestId,
        filePaths: [detailsFilePath, scheduleFilePath],
        target: {
          kind: "new-source-only",
          label: "Synthetic mortgage",
          currencyCode: "NOK",
        },
        attachmentConfirmed: false,
      });

      expect(service.cancelPreview(requestId)).toBe(true);
      await expect(pendingPreview).rejects.toMatchObject({ name: "AbortError" });
      expect(service.listEvidenceSummaries()).toHaveLength(0);
      expect(database.listSourceOnlyLoanRecords(householdId)).toHaveLength(0);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
