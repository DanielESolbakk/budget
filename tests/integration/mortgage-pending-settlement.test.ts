import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { createLocalLedgerDatabase } from "../../src/app/backup/localLedgerSqlite.js";
import { createMortgageBankImportService } from "../../src/app/mortgageBankImportService.js";
import { createMortgageReconciliationService } from "../../src/app/mortgageReconciliationService.js";
import { queryHouseholdDashboardView } from "../../src/app/dashboardApi.js";
import type { ImportJob, PendingTransactionObservation, Transaction } from "../../src/domain/types.js";

const householdId = "synthetic-household";
const accountId = "synthetic-current";

const scheduleHtml = `
  <h1>Nedbetalingsplan</h1>
  <dl><dt>Utskriftsdato</dt><dd>15.01.2026</dd><dt>Inngående saldo</dt><dd>100 000,00</dd>
    <dt>Lånenummer</dt><dd>loan-123</dd><dt>Lånevaluta</dt><dd>NOK</dd></dl>
  <table>
    <tr><th>Termin</th><th>Forfallsdato</th><th>Avdrag</th><th>Renter</th>
      <th>Gebyr</th><th>Terminbeløp</th><th>Restgjeld</th></tr>
    <tr><td>Januar 2026</td><td>29.01.2026</td><td>1 000,00</td>
      <td>90,00</td><td>10,00</td><td>1 100,00</td><td>99 000,00</td></tr>
  </table>
`;

function importJob(id: string, timestamp: string): ImportJob {
  return {
    id,
    householdId,
    sourceType: "csv",
    sourceName: `synthetic-${id}.csv`,
    candidateCount: 1,
    validationFailureCount: 0,
    startedAtIso: timestamp,
    finishedAtIso: timestamp,
  };
}

function pendingObservation(overrides: Partial<PendingTransactionObservation> = {}): PendingTransactionObservation {
  return {
    id: "synthetic-pending",
    householdId,
    accountId,
    transactionDateIso: "2026-01-29",
    amountMinor: -110000,
    merchantRaw: "SYNTHETIC LENDER",
    sourceRowIndex: 0,
    currencyCode: "NOK",
    sourceType: "csv",
    sourceReference: "loan-123",
    importJobId: "pending-import",
    status: "reserved",
    sourceStatus: "Reservert",
    ...overrides,
  };
}

async function createMortgageFixture(options: {
  hasLenderDate?: boolean;
  confirmedCoverage?: boolean;
  hasFebruaryObligation?: boolean;
} = {}) {
  const directory = mkdtempSync(join(process.cwd(), ".mortgage-pending-settlement-"));
  const schedulePath = join(directory, "synthetic-schedule.html");
  const statementHtml = options.hasFebruaryObligation
    ? scheduleHtml.replace("</table>", `
      <tr><td>Februar 2026</td><td>26.02.2026</td><td>1 000,00</td>
        <td>90,00</td><td>10,00</td><td>1 100,00</td><td>98 000,00</td></tr>
    </table>`)
    : scheduleHtml;
  writeFileSync(
    schedulePath,
    options.hasLenderDate === false ? statementHtml.replace("29.01.2026", "") : statementHtml,
    "utf8",
  );
  const database = createLocalLedgerDatabase({
    dbPath: join(directory, "ledger.sqlite"),
    seedData: {
      household: { id: householdId, name: "Synthetic household", createdAtIso: "2026-01-01T00:00:00.000Z" },
      accounts: [
        { id: accountId, householdId, name: "Synthetic current", currencyCode: "NOK" },
        { id: "synthetic-other", householdId, name: "Synthetic other", currencyCode: "NOK" },
      ],
      transactions: [],
      importJobs: [],
      monthlyCategoryTargets: [],
    },
  });

  try {
    if (options.confirmedCoverage !== false) {
      database.saveAccountStatementCoveragePeriod({
        id: "synthetic-coverage",
        accountId,
        startDateIso: "2026-01-26",
        endDateIso: "2026-02-01",
        currencyCode: "NOK",
        sourceName: "Synthetic statement",
        sourceType: "manual",
        confirmed: true,
        confirmedAtIso: "2026-02-02T00:00:00.000Z",
      });
      if (options.hasFebruaryObligation) {
        database.saveAccountStatementCoveragePeriod({
          id: "synthetic-february-coverage",
          accountId,
          startDateIso: "2026-02-23",
          endDateIso: "2026-03-01",
          currencyCode: "NOK",
          sourceName: "Synthetic February statement",
          sourceType: "manual",
          confirmed: true,
          confirmedAtIso: "2026-03-02T00:00:00.000Z",
        });
      }
    }
    const importer = createMortgageBankImportService(database, {
      createId: (() => {
        let id = 0;
        return () => `synthetic-mortgage-${++id}`;
      })(),
      now: () => new Date("2026-02-02T00:00:00.000Z"),
    });
    const preview = await importer.previewFiles({
      filePaths: [schedulePath],
      target: { kind: "new-source-only", label: "Synthetic loan", currencyCode: "NOK" },
      attachmentConfirmed: true,
    });
    const version = importer.acceptPreview(preview.previewId, true);

    return {
      database,
      directory,
      context: { householdId, loanId: version.loanId, accountId },
      cleanup: () => {
        database.close();
        rmSync(directory, { recursive: true, force: true });
      },
    };
  } catch (error) {
    database.close();
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}

function expectReadyDashboard(database: ReturnType<typeof createLocalLedgerDatabase>, yearMonth: string) {
  const view = queryHouseholdDashboardView(database, householdId, yearMonth);
  if (view.state !== "ready") throw new Error("Expected a ready dashboard containing the mortgage obligation.");
  return view.snapshot;
}

describe("mortgage pending settlement read model", () => {
  it("shows a pending payment after rejecting a different booked candidate", async () => {
    const fixture = await createMortgageFixture();
    try {
      fixture.database.appendImportJobAndTransactions(
        importJob("pending-import", "2026-01-29T12:00:00.000Z"), [], [], [pendingObservation()]
      );
      fixture.database.appendTransactions([{
        id: "unrelated-booked", householdId, accountId, bookedAtIso: "2026-01-29",
        amountMinor: -105000, currencyCode: "NOK", merchantRaw: "SYNTHETIC OTHER DEBIT",
        sourceReference: "loan-123", sourceType: "manual",
      }]);
      const reconciliation = createMortgageReconciliationService(fixture.database);
      const candidate = reconciliation.previewAutomaticMatches(fixture.context).manualCandidates
        .find((entry) => entry.transactionId === "unrelated-booked");
      if (candidate === undefined) throw new Error("Expected a candidate to reject.");
      const before = reconciliation.listCashEvents(fixture.context)[0];
      expect(before?.settlement.status).toBe("unmatched");
      reconciliation.rejectManualMatch({ ...fixture.context, proposal: candidate });
      const after = reconciliation.listCashEvents(fixture.context)[0];
      expect(after?.settlement.status).toBe("pending");
      expect(after?.settlementRevision).not.toBe(before?.settlementRevision);
      const raw = new DatabaseSync(join(fixture.directory, "ledger.sqlite"));
      try {
        raw.prepare("UPDATE transactions SET merchant_raw = ? WHERE id = ?")
          .run("CORRECTED SYNTHETIC DEBIT", "unrelated-booked");
      } finally {
        raw.close();
      }
      const changed = reconciliation.listCashEvents(fixture.context)[0];
      expect(changed?.settlement.status).toBe("unmatched");
      expect(changed?.settlementRevision).not.toBe(after?.settlementRevision);
    } finally {
      fixture.cleanup();
    }
  });

  it("preserves an unchanged confirmed link through a future-only refresh", async () => {
    const fixture = await createMortgageFixture();
    try {
      const snapshot = fixture.database.loadLedgerSnapshotData();
      fixture.database.replaceLedgerSnapshotData({
        ...snapshot,
        transactions: [{
          id: "payment-1", householdId, accountId, bookedAtIso: "2026-01-29",
          amountMinor: -110000, currencyCode: "NOK", merchantRaw: "Synthetic lender",
          sourceReference: "loan-123", sourceType: "manual",
        }],
      });
      const service = createMortgageReconciliationService(fixture.database);
      const proposal = service.previewAutomaticMatches(fixture.context).matches[0];
      if (proposal === undefined) throw new Error("Expected January payment proposal.");
      const decision = service.confirmAutomaticMatch({ ...fixture.context, proposal });
      const path = join(fixture.directory, "synthetic-future.html");
      writeFileSync(path, scheduleHtml.replace("15.01.2026", "05.03.2026")
        .replace("Januar 2026", "Mars 2026").replace("29.01.2026", "29.03.2026"), "utf8");
      const importer = createMortgageBankImportService(fixture.database);
      const preview = await importer.previewFiles({
        filePaths: [path],
        target: { kind: "existing", loanId: fixture.context.loanId },
        attachmentConfirmed: true,
      });
      importer.acceptPreview(preview.previewId, true, false, { kind: "new-baseline" });

      expect(service.previewAutomaticMatches(fixture.context)).toMatchObject({
        associations: [{ decisionId: decision.id, transactionId: "payment-1", status: "linked" }],
      });
      expect(service.listCashEvents(fixture.context).find((event) => event.obligationId === proposal.obligationId))
        .toMatchObject({ settlement: { status: "booked" } });
    } finally {
      fixture.cleanup();
    }
  });

  it("distinguishes an unlinked payment from the current payment after relinking", async () => {
    const fixture = await createMortgageFixture();
    try {
      const snapshot = fixture.database.loadLedgerSnapshotData();
      fixture.database.replaceLedgerSnapshotData({
        ...snapshot,
        transactions: ["2026-01-29", "2026-01-30"].map((bookedAtIso, index) => ({
          id: `payment-${index + 1}`,
          householdId,
          accountId,
          bookedAtIso,
          amountMinor: -110000,
          currencyCode: "NOK" as const,
          merchantRaw: "Synthetic lender",
          sourceType: "manual" as const,
        })),
      });
      const service = createMortgageReconciliationService(fixture.database);
      const first = service.previewAutomaticMatches(fixture.context).manualCandidates
        .find((candidate) => candidate.transactionId === "payment-1");
      if (first === undefined) throw new Error("Expected first payment candidate.");
      const linked = service.confirmManualMatch({ ...fixture.context, proposal: first });
      service.unlinkPayment({ ...fixture.context, decisionId: linked.id });
      const second = service.previewAutomaticMatches(fixture.context).manualCandidates
        .find((candidate) => candidate.transactionId === "payment-2");
      if (second === undefined) throw new Error("Expected second payment candidate.");
      service.confirmManualMatch({ ...fixture.context, proposal: second });

      expect(service.listCashEvents(fixture.context)[0]?.settlement).toMatchObject({
        status: "booked",
        bookedTransactions: [
          { transactionId: "payment-1", isCurrentAssociation: false },
          { transactionId: "payment-2", isCurrentAssociation: true },
        ],
      });
      expect(fixture.database.getTransactionsForAccount(accountId)).toHaveLength(2);
    } finally {
      fixture.cleanup();
    }
  });

  it("surfaces one strongly matched pending payment without treating it as booked cash", async () => {
    const fixture = await createMortgageFixture();
    try {
      const reconciliation = createMortgageReconciliationService(fixture.database);
      const original = reconciliation.listCashEvents(fixture.context)[0];
      if (original === undefined) throw new Error("Expected the January mortgage obligation.");

      fixture.database.appendImportJobAndTransactions(
        importJob("pending-import", "2026-01-29T12:00:00.000Z"),
        [],
        [],
        [pendingObservation()],
      );

      const pendingEvent = reconciliation.listCashEvents(fixture.context)[0];
      expect(pendingEvent).toMatchObject({
        obligationId: original.obligationId,
        settlement: {
          status: "pending",
          transactionIds: [],
          decisionIds: [],
          bookedAmountMinor: null,
          remainingAmountMinor: null,
          differenceMinor: null,
          bookedTransactions: [],
        },
      });
      expect(pendingEvent?.settlementRevision).not.toBe(original.settlementRevision);

      const dashboard = expectReadyDashboard(fixture.database, "2026-01");
      const dashboardEvent = dashboard.mortgageCashEvents.find((event) =>
        event.obligationId === original.obligationId
      );
      expect(dashboardEvent).toMatchObject({
        settlement: { status: "pending", transactionIds: [], bookedTransactions: [] },
      });
      expect(dashboard.monthlyTotals.expenseMinor).toBe(0);
      expect(fixture.database.getTransactionsForAccount(accountId)).toEqual([]);
    } finally {
      fixture.cleanup();
    }
  });

  it.each(["2026-01-26", "2026-02-01"])(
    "accepts the inclusive three-day pending date boundary at %s",
    async (transactionDateIso) => {
      const fixture = await createMortgageFixture();
      try {
        fixture.database.appendImportJobAndTransactions(
          importJob("pending-import", `${transactionDateIso}T12:00:00.000Z`),
          [],
          [],
          [pendingObservation({ transactionDateIso })],
        );

        expect(createMortgageReconciliationService(fixture.database)
          .listCashEvents(fixture.context)[0]?.settlement.status).toBe("pending");
      } finally {
        fixture.cleanup();
      }
    },
  );

  it("transitions the same obligation from pending to one booked movement", async () => {
    const fixture = await createMortgageFixture();
    try {
      const reconciliation = createMortgageReconciliationService(fixture.database);
      const original = reconciliation.listCashEvents(fixture.context)[0];
      if (original === undefined) throw new Error("Expected the January mortgage obligation.");
      fixture.database.appendImportJobAndTransactions(
        importJob("pending-import", "2026-01-29T12:00:00.000Z"),
        [],
        [],
        [pendingObservation()],
      );
      const pendingEvent = reconciliation.listCashEvents(fixture.context)[0];
      expect(pendingEvent?.settlement.status).toBe("pending");
      const pendingRevision = pendingEvent?.settlementRevision;

      const booked: Transaction = {
        id: "synthetic-booked-payment",
        householdId,
        accountId,
        bookedAtIso: "2026-02-01",
        amountMinor: -110000,
        currencyCode: "NOK",
        merchantRaw: "SYNTHETIC LENDER",
        sourceType: "csv",
        sourceReference: "loan-123",
        importJobId: "booked-import",
      };
      fixture.database.appendImportJobAndTransactions(
        importJob("booked-import", "2026-02-01T12:00:00.000Z"),
        [booked],
      );

      expect(fixture.database.listPendingTransactionObservations(householdId)).toEqual([]);
      expect(fixture.database.loadLedgerSnapshotData().pendingObservations).toMatchObject([
        { id: "synthetic-pending", reconciledTransactionId: booked.id },
      ]);
      expect(fixture.database.getTransactionsForAccount(accountId)).toHaveLength(1);
      expect(reconciliation.listCashEvents(fixture.context)[0]?.settlement.status).toBe("unmatched");

      const proposal = reconciliation.previewAutomaticMatches(fixture.context).matches[0];
      expect(proposal).toMatchObject({
        obligationId: original.obligationId,
        transactionId: booked.id,
        bookedDateIso: "2026-02-01",
        dueDateIso: "2026-01-29",
      });
      if (proposal === undefined) throw new Error("Expected the uniquely evidenced booked payment proposal.");
      reconciliation.confirmAutomaticMatch({ ...fixture.context, proposal });

      const bookedEvent = reconciliation.listCashEvents(fixture.context)[0];
      expect(bookedEvent).toMatchObject({
        obligationId: original.obligationId,
        settlement: {
          status: "booked",
          transactionIds: [booked.id],
          bookedAmountMinor: -110000,
          bookedTransactions: [{ transactionId: booked.id, bookedAtIso: "2026-02-01" }],
        },
      });
      expect(bookedEvent?.settlementRevision).not.toBe(pendingRevision);
      expect(bookedEvent?.settlementRevision).not.toBe(original.settlementRevision);
      expect(fixture.database.getTransactionsForAccount(accountId)).toHaveLength(1);
      expect(expectReadyDashboard(fixture.database, "2026-01").monthlyTotals.expenseMinor).toBe(0);
      expect(expectReadyDashboard(fixture.database, "2026-02").monthlyTotals.expenseMinor).toBe(110000);
    } finally {
      fixture.cleanup();
    }
  });

  it("does not display pending settlement when an eligible booked transaction awaits confirmation", async () => {
    const fixture = await createMortgageFixture();
    try {
      fixture.database.appendImportJobAndTransactions(
        importJob("pending-import", "2026-01-29T12:00:00.000Z"),
        [],
        [],
        [pendingObservation()],
      );
      const booked: Transaction = {
        id: "synthetic-manual-payment",
        householdId,
        accountId,
        bookedAtIso: "2026-02-01",
        amountMinor: -110000,
        currencyCode: "NOK",
        merchantRaw: "SYNTHETIC LENDER",
        sourceType: "manual",
        sourceReference: "loan-123",
      };
      fixture.database.appendImportJobAndTransactions(
        {
          ...importJob("manual-booking", "2026-02-01T12:00:00.000Z"),
          sourceType: "manual",
        },
        [booked],
      );

      const reconciliation = createMortgageReconciliationService(fixture.database);
      expect(fixture.database.listPendingTransactionObservations(householdId)).toHaveLength(1);
      expect(reconciliation.previewAutomaticMatches(fixture.context).matches).toHaveLength(1);
      expect(reconciliation.listCashEvents(fixture.context)[0]?.settlement.status).toBe("unmatched");

      const proposal = reconciliation.previewAutomaticMatches(fixture.context).matches[0];
      if (proposal === undefined) throw new Error("Expected the booked payment proposal.");
      reconciliation.confirmAutomaticMatch({ ...fixture.context, proposal });
      expect(reconciliation.listCashEvents(fixture.context)[0]?.settlement.status).toBe("booked");
      expect(fixture.database.getTransactionsForAccount(accountId)).toHaveLength(1);
    } finally {
      fixture.cleanup();
    }
  });

  it("keeps a strongly identified payment pending when an unrelated debit has a different amount", async () => {
    const fixture = await createMortgageFixture();
    try {
      fixture.database.appendImportJobAndTransactions(
        importJob("pending-import", "2026-01-29T12:00:00.000Z"), [], [], [pendingObservation()],
      );
      fixture.database.appendImportJobAndTransactions(
        { ...importJob("shopping", "2026-01-29T13:00:00.000Z"), sourceType: "manual" },
        [{
          id: "shopping", householdId, accountId, bookedAtIso: "2026-01-29", amountMinor: -25000,
          currencyCode: "NOK", merchantRaw: "SYNTHETIC SHOP", sourceType: "manual",
        }],
      );
      const reconciliation = createMortgageReconciliationService(fixture.database);
      expect(reconciliation.previewAutomaticMatches(fixture.context).manualCandidates)
        .toEqual(expect.arrayContaining([expect.objectContaining({ transactionId: "shopping" })]));
      expect(reconciliation.listCashEvents(fixture.context)[0]?.settlement.status).toBe("pending");
    } finally {
      fixture.cleanup();
    }
  });

  it("keeps pending settlement status stable when booked candidates cross manual pages", async () => {
    const fixture = await createMortgageFixture({ hasFebruaryObligation: true });
    try {
      fixture.database.appendImportJobAndTransactions(
        importJob("pending-import", "2026-02-26T12:00:00.000Z"),
        [],
        [],
        [pendingObservation({
          id: "synthetic-february-pending",
          transactionDateIso: "2026-02-26",
          importJobId: "pending-import",
        })],
      );
      const manualCandidates: Transaction[] = Array.from({ length: 51 }, (_unused, index) => ({
        id: `synthetic-january-candidate-${index + 1}`,
        householdId,
        accountId,
        bookedAtIso: "2026-01-29",
        amountMinor: -110000,
        currencyCode: "NOK",
        merchantRaw: "SYNTHETIC UNREFERENCED PAYMENT",
        sourceType: "manual",
        importJobId: "manual-candidates",
      }));
      manualCandidates.push({
        id: "synthetic-february-candidate",
        householdId,
        accountId,
        bookedAtIso: "2026-02-26",
        amountMinor: -110000,
        currencyCode: "NOK",
        merchantRaw: "SYNTHETIC UNREFERENCED PAYMENT",
        sourceType: "manual",
        importJobId: "manual-candidates",
      });
      fixture.database.appendImportJobAndTransactions(
        { ...importJob("manual-candidates", "2026-02-26T12:30:00.000Z"), sourceType: "manual" },
        manualCandidates,
      );

      const reconciliation = createMortgageReconciliationService(fixture.database);
      const firstPage = reconciliation.previewAutomaticMatches({ ...fixture.context, manualPage: 0 });
      const secondPage = reconciliation.previewAutomaticMatches({ ...fixture.context, manualPage: 1 });
      const februaryObligationId = firstPage.cashEvents.find((event) =>
        event.periodStartIso === "2026-02-01"
      )?.obligationId;
      if (februaryObligationId === undefined) throw new Error("Expected the February mortgage obligation.");

      expect(firstPage.manualCandidates.filter((candidate) =>
        candidate.obligationId === februaryObligationId
      )).toHaveLength(1);
      expect(secondPage.manualCandidates.filter((candidate) =>
        candidate.obligationId === februaryObligationId
      )).toHaveLength(0);
      expect(firstPage.cashEvents.find((event) =>
        event.obligationId === februaryObligationId
      )?.settlement.status).toBe("unmatched");
      expect(secondPage.cashEvents.find((event) =>
        event.obligationId === februaryObligationId
      )?.settlement.status).toBe("unmatched");
    } finally {
      fixture.cleanup();
    }
  });

  it.each([
    ["reference", { sourceReference: "different-loan" }],
    ["amount", { amountMinor: -109999 }],
    ["account", { accountId: "synthetic-other" }],
    ["currency", { currencyCode: "EUR" }],
    ["date", { transactionDateIso: "2026-02-02" }],
  ] as const)("does not settle a pending observation with a mismatched %s", async (_label, overrides) => {
    const fixture = await createMortgageFixture();
    try {
      fixture.database.appendImportJobAndTransactions(
        importJob("pending-import", "2026-01-29T12:00:00.000Z"),
        [],
        [],
        [pendingObservation(overrides)],
      );

      const event = createMortgageReconciliationService(fixture.database).listCashEvents(fixture.context)[0];
      expect(event?.settlement.status).toBe("unmatched");
      expect(event?.settlement.transactionIds).toEqual([]);
      expect(event?.settlement.bookedTransactions).toEqual([]);
    } finally {
      fixture.cleanup();
    }
  });

  it("does not settle a pending observation without a strong reference", async () => {
    const fixture = await createMortgageFixture();
    try {
      const observationWithoutReference = pendingObservation();
      delete observationWithoutReference.sourceReference;
      fixture.database.appendImportJobAndTransactions(
        importJob("pending-import", "2026-01-29T12:00:00.000Z"),
        [],
        [],
        [observationWithoutReference],
      );

      expect(createMortgageReconciliationService(fixture.database)
        .listCashEvents(fixture.context)[0]?.settlement.status).toBe("unmatched");
    } finally {
      fixture.cleanup();
    }
  });

  it("keeps a pending observation unmatched when lender timing is unknown", async () => {
    const fixture = await createMortgageFixture({ hasLenderDate: false });
    try {
      fixture.database.appendImportJobAndTransactions(
        importJob("pending-import", "2026-01-29T12:00:00.000Z"),
        [],
        [],
        [pendingObservation()],
      );

      const event = createMortgageReconciliationService(fixture.database).listCashEvents(fixture.context)[0];
      expect(event).toMatchObject({
        collectionDate: { kind: "unknown" },
        cashScope: { status: "unknown", accountIds: [] },
        settlement: { status: "unmatched", transactionIds: [], bookedTransactions: [] },
      });
    } finally {
      fixture.cleanup();
    }
  });

  it("keeps a pending observation unmatched when statement coverage is unconfirmed", async () => {
    const fixture = await createMortgageFixture({ confirmedCoverage: false });
    try {
      fixture.database.appendImportJobAndTransactions(
        importJob("pending-import", "2026-01-29T12:00:00.000Z"),
        [],
        [],
        [pendingObservation()],
      );

      const event = createMortgageReconciliationService(fixture.database).listCashEvents(fixture.context)[0];
      expect(event).toMatchObject({
        collectionDate: { kind: "lender", dateIso: "2026-01-29" },
        cashScope: { status: "unknown", accountIds: [] },
        settlement: { status: "unmatched", transactionIds: [], bookedTransactions: [] },
      });
    } finally {
      fixture.cleanup();
    }
  });

  it("does not settle when multiple pending observations match the same obligation", async () => {
    const fixture = await createMortgageFixture();
    try {
      fixture.database.appendImportJobAndTransactions(
        importJob("pending-import", "2026-01-29T12:00:00.000Z"),
        [],
        [],
        [
          pendingObservation({ id: "synthetic-pending-a", sourceRowIndex: 0 }),
          pendingObservation({ id: "synthetic-pending-b", sourceRowIndex: 1 }),
        ],
      );

      const event = createMortgageReconciliationService(fixture.database).listCashEvents(fixture.context)[0];
      expect(event?.settlement.status).toBe("unmatched");
      expect(event?.settlement.transactionIds).toEqual([]);
      expect(event?.settlement.bookedTransactions).toEqual([]);
    } finally {
      fixture.cleanup();
    }
  });
});
