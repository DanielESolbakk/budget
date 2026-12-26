import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createLocalLedgerDatabase } from "../../src/app/backup/localLedgerSqlite.js";
import { buildBackupSnapshot, createBackupSnapshot } from "../../src/app/backup/createBackupSnapshot.js";
import { restoreBackupSnapshot } from "../../src/app/backup/restoreBackupSnapshot.js";
import type { TransactionCategoryEditContext } from "../../src/shared/transactionCategoryEdit.js";

const reconciliationFault = vi.hoisted(() => ({ armed: false }));

vi.mock("../../src/domain/import/importReconciliation.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/domain/import/importReconciliation.js")>();
  return {
    ...actual,
    reconcileImportJob: (...args: Parameters<typeof actual.reconcileImportJob>) => {
      if (reconciliationFault.armed) {
        reconciliationFault.armed = false;
        throw new Error("Injected reconciliation failure");
      }
      return actual.reconcileImportJob(...args);
    },
  };
});

const harness = vi.hoisted(() => {
  const handlers = new Map<string, (event: object, ...args: unknown[]) => unknown>();
  const ready: Array<() => Promise<void>> = [];
  const appEvents = new Map<string, () => void>();
  const windows: Array<{ webContents: { mainFrame: { url: string }; send: ReturnType<typeof vi.fn> } }> = [];
  const userDataPath: { value: string } = { value: "" };
  const readGate: { filePath: string; wait?: Promise<void>; onEnter?: () => void } = { filePath: "" };
  const restoreFault: { mode?: "refresh" | "rehydrate"; committed: boolean } = { committed: false };
  return { handlers, ready, appEvents, windows, userDataPath, readGate, restoreFault, dialogs: vi.fn() };
});

vi.mock("../../src/app/backup/localLedgerSqlite.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/app/backup/localLedgerSqlite.js")>();
  return {
    ...actual,
    createLocalLedgerDatabase: (...args: Parameters<typeof actual.createLocalLedgerDatabase>) => {
      const database = actual.createLocalLedgerDatabase(...args);
      return {
        ...database,
        replaceLedgerSnapshotData: (snapshot: Parameters<typeof database.replaceLedgerSnapshotData>[0]) => {
          database.replaceLedgerSnapshotData(snapshot);
          if (harness.restoreFault.mode === undefined) return;
          harness.restoreFault.committed = true;
          const accounts = snapshot.accounts;
          let failed = false;
          Object.defineProperty(snapshot, "accounts", {
            get: () => {
              if (failed) return accounts;
              failed = true;
              throw new Error("Injected runtime refresh failure");
            },
          });
        },
        loadRuntimeMetadata: () => {
          if (harness.restoreFault.committed && harness.restoreFault.mode === "rehydrate") {
            throw new Error("Injected runtime rehydration failure");
          }
          return database.loadRuntimeMetadata();
        },
      };
    },
  };
});

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      if (args[0] === harness.readGate.filePath) {
        harness.readGate.onEnter?.();
        await harness.readGate.wait;
      }
      return actual.open(...args);
    },
    readFile: async (...args: Parameters<typeof actual.readFile>) => {
      if (args[0] === harness.readGate.filePath) {
        harness.readGate.onEnter?.();
        await harness.readGate.wait;
      }
      return actual.readFile(...args);
    },
  };
});

vi.mock("electron", () => ({
  app: {
    whenReady: () => ({
      then: (callback: () => Promise<void>) => {
        harness.ready.push(callback);
        return Promise.resolve();
      },
    }),
    getPath: () => harness.userDataPath.value,
    on: (name: string, callback: () => void) => harness.appEvents.set(name, callback),
    quit: vi.fn(),
  },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(value),
    decryptString: (value: Buffer) => value.toString(),
  },
  BrowserWindow: class {
    webContents = { mainFrame: { url: "" }, send: vi.fn() };
    constructor() { harness.windows.push(this); }
    static getAllWindows() { return harness.windows; }
    on() {}
    loadURL(url: string) { this.webContents.mainFrame.url = url; }
    loadFile() {}
  },
  ipcMain: {
    handle: (name: string, handler: (event: object, ...args: unknown[]) => unknown) => {
      if (harness.handlers.has(name)) throw new Error(`Duplicate channel: ${name}`);
      harness.handlers.set(name, handler);
    },
  },
  session: { defaultSession: { webRequest: { onBeforeRequest: vi.fn() } } },
  dialog: { showSaveDialog: harness.dialogs, showOpenDialog: harness.dialogs },
}));

let directory: string;
let dbPath: string;

function invoke(channel: string, ...args: unknown[]): unknown {
  const handler = harness.handlers.get(channel);
  const window = harness.windows[0];
  if (handler === undefined || window === undefined) throw new Error(`Missing channel/window: ${channel}`);
  return handler({ sender: window.webContents, senderFrame: window.webContents.mainFrame }, ...args);
}

function getRecord(value: unknown, name: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`Expected ${name} to be an object.`);
  }
  return value as Record<string, unknown>;
}

function previewId(response: unknown): string {
  if (typeof response !== "object" || response === null ||
    !("ok" in response) || response.ok !== true ||
    !("previewId" in response) || typeof response.previewId !== "string") {
    throw new Error(`Expected a successful preview: ${JSON.stringify(response)}`);
  }
  return response.previewId;
}

function createHousehold(): void {
  invoke("setup:create", { householdName: "Synthetic home", accountName: "Daily", currencyCode: "NOK" });
}

function writeReplacementSnapshot(): string {
  const snapshotPath = join(directory, "replacement.json");
  createBackupSnapshot({
    outputPath: snapshotPath,
    household: { id: "restored-household", name: "Restored home", createdAtIso: "2026-01-01T00:00:00Z" },
    accounts: [{ id: "restored-account", householdId: "restored-household", name: "Restored account", currencyCode: "NOK" }],
    transactions: [{
      id: "restored-transaction", householdId: "restored-household", accountId: "restored-account",
      bookedAtIso: "2026-05-05T12:00:00Z", amountMinor: -2500, currencyCode: "NOK",
      merchantRaw: "Kiwi", categoryId: "groceries",
    }],
    importJobs: [],
    monthlyCategoryTargets: [{ yearMonth: "2026-05", categoryId: "groceries", targetMinor: 5000 }],
  });
  return snapshotPath;
}

describe("Electron channel registration and live ledger wiring", () => {
  beforeEach(async () => {
    vi.resetModules();
    harness.handlers.clear();
    harness.ready.length = 0;
    harness.appEvents.clear();
    harness.windows.length = 0;
    harness.dialogs.mockReset();
    harness.readGate.filePath = "";
    delete harness.readGate.wait;
    delete harness.readGate.onEnter;
    delete harness.restoreFault.mode;
    harness.restoreFault.committed = false;
    directory = mkdtempSync(join(tmpdir(), "budget-channel-boundary-"));
    harness.userDataPath.value = directory;
    dbPath = join(directory, "ledger.sqlite");
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("BUDGET_TEST_LEDGER_SEED", "empty");
    vi.stubEnv("BUDGET_DB_PATH", dbPath);
    vi.stubEnv("ELECTRON_RENDERER_URL", "http://127.0.0.1:5173");
    vi.stubGlobal("__dirname", join(process.cwd(), "electron"));
    await import("../../electron/main.js");
    const start = harness.ready[0];
    if (start === undefined || harness.ready.length !== 1) throw new Error("Expected one Electron startup callback.");
    await start();
  });

  afterEach(() => {
    reconciliationFault.armed = false;
    harness.appEvents.get("window-all-closed")?.();
    rmSync(directory, { recursive: true, force: true });
  });

  afterAll(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("registers every preload invocation once without executing dialogs or writes", async () => {
    const { readFileSync } = await import("node:fs");
    const { createSourceFile, forEachChild, isCallExpression, isStringLiteral, ScriptTarget } =
      await import("typescript");
    const preload = createSourceFile("preload.ts",
      readFileSync(join(process.cwd(), "src", "renderer", "preload.ts"), "utf8"), ScriptTarget.Latest);
    const channels = new Set<string>();
    const visit = (node: import("typescript").Node): void => {
      if (isCallExpression(node) && node.expression.getText(preload) === "ipcRenderer.invoke") {
        const channel = node.arguments[0];
        if (channel !== undefined && isStringLiteral(channel)) channels.add(channel.text);
      }
      forEachChild(node, visit);
    };
    visit(preload);
    expect(channels.size).toBeGreaterThan(50);
    expect([...harness.handlers.keys()].sort()).toEqual([...channels].sort());
    expect(harness.dialogs).not.toHaveBeenCalled();
    expect(invoke("setup:isRequired")).toBe(true);
  });

  it("blocks changed-scale setup and account creation before writing", () => {
    expect(() => invoke("setup:create", {
      householdName: "Synthetic home", accountName: "Yen", currencyCode: "JPY",
    })).toThrow(/currency.*(unavailable|unsupported)/i);
    expect(invoke("setup:isRequired")).toBe(true);

    createHousehold();
    expect(() => invoke("account:create", {
      accountName: "Dinar", currencyCode: "KWD",
    })).toThrow(/currency.*(unavailable|unsupported)/i);
    const accounts = invoke("account:list", getRecord(invoke("account:getCurrent"), "account context").householdId);
    expect(accounts).toHaveLength(1);
  });

  it("explains unsupported three-letter currencies without creating an account", () => {
    createHousehold();
    expect(() => invoke("account:create", {
      accountName: "Synthetic unsupported", currencyCode: "XAU",
    })).toThrow(/currency.*not supported/i);
    const accounts = invoke("account:list", getRecord(invoke("account:getCurrent"), "account context").householdId);
    expect(accounts).toHaveLength(1);
  });

  it("rejects a changed-scale snapshot before creating a recovery backup", async () => {
    createHousehold();
    const snapshotPath = join(directory, "yen-snapshot.json");
    createBackupSnapshot({
      outputPath: snapshotPath,
      household: { id: "other-hh", name: "Synthetic", createdAtIso: "2026-01-01T00:00:00Z" },
      accounts: [{ id: "yen", householdId: "other-hh", name: "Yen", currencyCode: "JPY" }],
      transactions: [],
      importJobs: [],
      monthlyCategoryTargets: [],
    });

    await expect(invoke("backup:restore", { snapshotPath })).rejects.toThrow(
      /currency.*unavailable/i
    );
    expect(getRecord(invoke("account:getCurrent"), "account context").householdName).toBe("Synthetic home");
    expect(invoke("backup:listSnapshots")).toEqual([]);
  });

  it("rejects an unsupported-currency snapshot without replacing the ledger", async () => {
    createHousehold();
    const database = createLocalLedgerDatabase({ dbPath });
    try {
      const metadata = database.loadRuntimeMetadata();
      if (metadata === null || metadata.accounts[0] === undefined) throw new Error("Expected a synthetic account.");
      database.appendTransactions([{
        id: "protected-tx", householdId: metadata.household.id, accountId: metadata.accounts[0].id,
        bookedAtIso: "2026-05-01", amountMinor: -10000, merchantRaw: "Synthetic NOK", currencyCode: "NOK",
      }]);
      const original = database.loadLedgerSnapshotData();
      const snapshot = buildBackupSnapshot(original);
      const snapshotPath = join(directory, "unsupported-currency.json");
      writeFileSync(snapshotPath, JSON.stringify({
        ...snapshot, accounts: snapshot.accounts.map(account => ({ ...account, currencyCode: "XAU" })),
      }));
      await expect(invoke("backup:restore", { snapshotPath })).rejects.toThrow(/invalid snapshot accounts/i);
      expect(database.loadLedgerSnapshotData()).toEqual(original);
      expect(database.listBackupSnapshots()).toEqual([]);
      expect(invoke("account:getCurrent")).toMatchObject({ householdName: "Synthetic home" });
    } finally {
      database.close();
    }
  });

  it.each([false, true])(
    "rejects a changed-scale database before startup (malformed preference: %s)",
    async (malformedPreference) => {
      harness.appEvents.get("window-all-closed")?.();
      const changedScalePath = join(directory, "yen-ledger.sqlite");
      const ledger = createLocalLedgerDatabase({
        dbPath: changedScalePath,
        seedData: {
          household: { id: "yen-hh", name: "Synthetic", createdAtIso: "2026-01-01T00:00:00Z" },
          accounts: [{ id: "yen", householdId: "yen-hh", name: "Yen", currencyCode: "JPY" }],
          transactions: [{
            id: "yen-tx", householdId: "yen-hh", accountId: "yen", bookedAtIso: "2026-05-01",
            amountMinor: -100, merchantRaw: "Synthetic yen", currencyCode: "JPY",
          }],
          importJobs: [],
          monthlyCategoryTargets: [],
        },
      });

      ledger.close();
      const raw = new DatabaseSync(changedScalePath);
      raw.exec("UPDATE transactions SET booked_at_millis = NULL WHERE id = 'yen-tx'");
      if (malformedPreference) {
        raw.prepare(`
          INSERT INTO household_preferences (household_id, reporting_period_rule_json)
          VALUES (?, ?)
          ON CONFLICT(household_id) DO UPDATE SET reporting_period_rule_json = excluded.reporting_period_rule_json
        `).run("yen-hh", JSON.stringify({ type: "unsupported" }));
      }
      raw.close();
      vi.resetModules();
      harness.handlers.clear();
      harness.ready.length = 0;
      harness.windows.length = 0;
      vi.stubEnv("BUDGET_DB_PATH", changedScalePath);
      await import("../../electron/main.js");
      const start = harness.ready[0];
      if (start === undefined) throw new Error("Expected an Electron startup callback.");

      await expect(start()).rejects.toThrow(/currency.*unavailable/i);
      expect(harness.windows).toHaveLength(0);
      const after = new DatabaseSync(changedScalePath, { readOnly: true });
      try {
        expect(after.prepare("SELECT booked_at_millis FROM transactions WHERE id = 'yen-tx'").get())
          .toEqual({ booked_at_millis: null });
      } finally {
        after.close();
      }
    }
  );

  it("starts with malformed reporting preferences while keeping the preference error visible", async () => {
    createHousehold();
    harness.appEvents.get("window-all-closed")?.();
    const raw = new DatabaseSync(dbPath);
    try {
      raw.prepare(`
        INSERT INTO household_preferences (household_id, reporting_period_rule_json)
        SELECT id, ? FROM households WHERE true
        ON CONFLICT(household_id) DO UPDATE SET reporting_period_rule_json = excluded.reporting_period_rule_json
      `)
        .run(JSON.stringify({ type: "unsupported" }));
    } finally {
      raw.close();
    }

    vi.resetModules();
    harness.handlers.clear();
    harness.ready.length = 0;
    harness.windows.length = 0;
    await import("../../electron/main.js");
    const start = harness.ready[0];
    if (start === undefined) throw new Error("Expected an Electron startup callback.");

    await start();
    expect(harness.windows).toHaveLength(1);
    expect(() => invoke("reportingPreferences:getPeriodRule"))
      .toThrow("Reporting period preference is malformed.");
  });

  it("blocks changed-scale registry amounts before persisting them", () => {
    createHousehold();
    expect(() => invoke("loanRegistry:create", {
      label: "Synthetic loan",
      principalMinor: 100,
      annualInterestRateBasisPoints: 450,
      termMonths: 12,
      paymentAmountMinor: 10,
      paymentFrequency: "monthly",
      currencyCode: "JPY",
    })).toThrow(/currency.*unavailable/i);
    expect(invoke("loanRegistry:list")).toEqual([]);
  });

  it("blocks changed-scale recurring commitments before persisting them", () => {
    createHousehold();
    expect(() => invoke("recurringCommitment:create", {
      description: "Synthetic commitment",
      currencyCode: "KWD",
      amountMinor: 100,
      isVariable: false,
      cadence: "monthly",
      firstDueDateIso: "2026-05-01",
      activeFromIso: "2026-05-01",
    })).toThrow(/currency.*unavailable/i);
    expect(invoke("recurringCommitment:schedule")).toEqual(expect.objectContaining({ commitments: [] }));
  });

  it("blocks changed-scale exchange rates before persisting them", () => {
    createHousehold();
    expect(() => invoke("exchangeRate:record", {
      id: "synthetic-yen-rate",
      currencyCode: "JPY",
      rateNokPerUnit: "0.07",
      effectiveDate: "2026-05-01",
      kind: "dated",
      source: "Synthetic",
      provenance: "manual",
    })).toThrow(/currency.*unavailable/i);
    expect(invoke("exchangeRate:list")).toEqual([]);
  });

  it("uses the same forecast completeness in both IPC reads after restore and local rate backfill", async () => {
    createHousehold();
    expect(invoke("forecast:getResult")).toMatchObject({ state: "available", usedFallback: true });

    const snapshotPath = join(directory, "forecast-replacement.json");
    createBackupSnapshot({
      outputPath: snapshotPath,
      household: { id: "forecast-household", name: "Synthetic household", createdAtIso: "2026-01-01T00:00:00Z" },
      accounts: [{ id: "forecast-eur", householdId: "forecast-household", name: "Euro account", currencyCode: "EUR" }],
      transactions: [{
        id: "forecast-payment", householdId: "forecast-household", accountId: "forecast-eur",
        bookedAtIso: "2026-05-25", amountMinor: -10000, currencyCode: "EUR",
        merchantRaw: "Synthetic euro merchant", sourceType: "manual",
      }],
      importJobs: [],
      monthlyCategoryTargets: [],
    });
    await invoke("backup:restore", { snapshotPath });
    const incompleteForecast = { state: "incomplete", missingRateMonths: ["2026-05"] };
    expect(invoke("forecast:getResult")).toEqual(incompleteForecast);
    expect(getRecord(invoke("dashboard:getData"), "dashboard data").forecast).toEqual(incompleteForecast);

    await invoke("exchangeRate:record", {
      id: "forecast-rate", currencyCode: "EUR", rateNokPerUnit: "11.50",
      effectiveDate: "2026-05-25", kind: "dated", source: "Synthetic", provenance: "manual",
    });
    const forecast = invoke("forecast:getResult");
    expect(forecast).toMatchObject({
      state: "available", usedFallback: false,
      entries: [
        { yearMonth: "2026-06", projectedMinor: -115000 },
        { yearMonth: "2026-07", projectedMinor: -115000 },
        { yearMonth: "2026-08", projectedMinor: -115000 },
      ],
    });
    expect(getRecord(invoke("dashboard:getData"), "dashboard data").forecast).toEqual(forecast);
  });

  it("blocks changed-scale forecast assumptions before calculation", () => {
    createHousehold();
    expect(() => invoke("cashflowScenario:evaluate", {
      useLatestRateScenario: false,
      assumptions: [{
        id: "synthetic-expense",
        kind: "one-time-expense",
        amountMinor: 100,
        currencyCode: "JPY",
        occurrenceDateIso: "2026-05-15",
      }],
    })).toThrow(/currency.*unavailable/i);
  });

  const statementPath = (format: "csv" | "pdf") =>
    join(process.cwd(), "tests", "fixtures", "synthetic",
      format === "csv" ? "rogaland-2026-05-synthetic.csv" : "rogaland-2026-05-statement.txt");

  it.each([
    ["csv", true],
    ["pdf", true],
    ["pdf", false],
  ] as const)("consumes a committed %s confirmation even when reconciliation throws (Keep: %s)", async (format, keep) => {
    createHousehold();
    const filePath = statementPath(format);
    const preview = () => invoke(`import:${format}Preview`, { filePath });
    const firstPreview = await preview();
    let request = { filePath, previewId: previewId(firstPreview) };
    const reader = new DatabaseSync(dbPath, { readOnly: true });
    const readState = () => ({
      rows: reader.prepare("SELECT * FROM transactions ORDER BY id").all(),
      jobs: reader.prepare("SELECT * FROM import_jobs ORDER BY id").all(),
    });

    try {
      let duplicateDecisions: Array<{ rowIndex: number; action: "import" | "skip" }> | undefined;
      if (keep) {
        await invoke(`import:${format}`, request);
        const duplicatePreview = await preview();
        const record = getRecord(duplicatePreview, "duplicate preview");
        const rows: unknown = format === "csv" ? record.rows : record.duplicateCandidates;
        if (!Array.isArray(rows)) throw new Error("Expected duplicate preview rows.");
        const duplicates = rows.map((row) => getRecord(row, "duplicate preview row"))
          .filter((row) => row.duplicateMatch !== undefined);
        duplicateDecisions = duplicates.map(({ rowIndex }, index) => {
          if (typeof rowIndex !== "number") throw new Error("Expected duplicate row index.");
          return { rowIndex, action: index === 0 ? "import" : "skip" };
        });
        request = { filePath, previewId: previewId(duplicatePreview) };
      }

      expect(duplicateDecisions?.length ?? 0).toBeGreaterThan(keep ? 1 : -1);
      const before = readState();
      expect(before.jobs).toHaveLength(keep ? 1 : 0);
      const confirmation = { ...request, duplicateDecisions };
      reconciliationFault.armed = true;
      const failure = await Promise.resolve(invoke(`import:${format}`, confirmation)).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(Error);
      const committed = readState();
      expect(committed.jobs).toHaveLength(before.jobs.length + 1);
      expect(committed.rows).toHaveLength(keep ? before.rows.length + 1 : 10);

      const replay = await invoke(`import:${format}`, confirmation);
      expect(readState()).toEqual(committed);
      expect(replay).toMatchObject({ ok: false });
      expect(String(failure)).toMatch(/saved.*check import history/i);

      const newDecisions = duplicateDecisions ?? Array.from({ length: 10 }, (_, rowIndex) => ({
        rowIndex, action: "skip",
      }));
      expect(await invoke(`import:${format}`, {
        filePath, previewId: previewId(await preview()), duplicateDecisions: newDecisions,
      })).toMatchObject({ ok: true, transactionCount: keep ? 1 : 0 });
      expect(readState().rows).toHaveLength(committed.rows.length + (keep ? 1 : 0));
    } finally {
      reader.close();
    }
  });

  it.each(["csv", "pdf"] as const)("allows retry of the same %s confirmation after a SQLite rollback", async (format) => {
    createHousehold();
    const filePath = statementPath(format);
    const request = { filePath, previewId: previewId(await invoke(`import:${format}Preview`, { filePath })) };
    const database = new DatabaseSync(dbPath);
    try {
      database.exec(`CREATE TRIGGER reject_test_transaction BEFORE INSERT ON transactions
        BEGIN SELECT RAISE(ABORT, 'Injected write failure'); END`);
      await expect(invoke(`import:${format}`, request)).rejects.toThrow("Injected write failure");
      expect(database.prepare("SELECT id FROM import_jobs").all()).toEqual([]);
      expect(database.prepare("SELECT id FROM transactions").all()).toEqual([]);
      database.exec("DROP TRIGGER reject_test_transaction");
      expect(await invoke(`import:${format}`, request)).toMatchObject({
        ok: true, transactionCount: format === "csv" ? 14 : 10,
      });
    } finally {
      database.close();
    }
  });

  it("blocks changed-scale CSV rows before exposing an import preview", async () => {
    createHousehold();
    const csvPath = join(directory, "yen.csv");
    writeFileSync(csvPath,
      "Utført dato;Bokført dato;Rentedato;Beskrivelse;Type;Undertype;Fra konto;Avsender;Til konto;Mottakernavn;Beløp inn;Beløp ut;Valuta;Status;Melding/KID/Fakt.nr\n" +
      "28.05.2026;28.05.2026;28.05.2026;MERCHANT;Betaling;Innland;ACCT;;;USER;;-100;JPY;Bokført;REF\n");
    await expect(Promise.resolve(invoke("import:csvPreview", { filePath: csvPath })))
      .rejects.toThrow(/currency.*unavailable/i);
    expect(await invoke("transaction:list")).toMatchObject({ transactions: [] });
  });

  it("blocks an unsupported CSV currency before any ledger or import-history write", async () => {
    createHousehold();
    const csvPath = join(directory, "unsupported-currency.csv");
    writeFileSync(csvPath,
      "Utført dato;Beskrivelse;Beløp inn;Beløp ut;Valuta\n" +
      "20.05.2026;SYNTHETIC VALID;;12.50;NOK\n" +
      "19.05.2026;SYNTHETIC UNSUPPORTED;;100;XAU\n");
    await expect(Promise.resolve(invoke("import:csvPreview", { filePath: csvPath })))
      .rejects.toThrow(/unsupported.*XAU/i);
    expect(await invoke("transaction:list")).toMatchObject({ transactions: [] });
    expect(invoke("import:history:list")).toEqual([]);
    expect(invoke("importReview:list")).toEqual([]);
  });

  it("blocks changed-scale import review corrections without resolving the item", async () => {
    createHousehold();
    const accountState = getRecord(invoke("account:getCurrent"), "account state");
    const accounts = accountState["accounts"];
    if (!Array.isArray(accounts) || accounts.length === 0) throw new Error("Expected an account.");
    const account = getRecord(accounts[0], "account");
    const csvPath = join(directory, "review.csv");
    writeFileSync(csvPath,
      "Utført dato;Beskrivelse;Beløp inn;Beløp ut;Valuta\n" +
      "20.05.2026;SYNTHETIC VALID;;12.50;NOK\n" +
      "19.05.2026;SYNTHETIC UNRESOLVED;;not-a-number;NOK\n");
    const id = previewId(await invoke("import:csvPreview", { filePath: csvPath }));
    expect(await invoke("import:csv", { filePath: csvPath, previewId: id })).toMatchObject({ ok: true });
    const items = invoke("importReview:list");
    if (!Array.isArray(items) || items.length === 0) throw new Error("Expected an unresolved review item.");
    const item = getRecord(items[0], "review item");
    await expect(Promise.resolve().then(() => invoke("importReview:correct", {
      reviewItemId: item["id"],
      correction: {
        bookedAtIso: "2026-05-19", amountMinor: -100, merchantRaw: "SYNTHETIC",
        accountId: account["id"], currencyCode: "JPY",
      },
    }))).rejects.toThrow(/currency.*unavailable/i);
    expect(invoke("importReview:list")).toMatchObject([{ id: item["id"], status: "unresolved" }]);
  });

  it("blocks changed-scale mortgage targets before preview", async () => {
    createHousehold();
    const dialogSetting = process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"];
    const pathsSetting = process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"];
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify([
      join(process.cwd(), "tests", "fixtures", "synthetic", "rogaland-2026-11-mortgage-schedule.html"),
    ]);
    try {
      await expect(Promise.resolve().then(() => invoke("mortgageImport:previewFiles", {
        requestId: "synthetic-yen-mortgage",
        target: { kind: "new-source-only", label: "Synthetic mortgage", currencyCode: "JPY" },
      }))).rejects.toThrow(/currency.*unavailable/i);
      expect(invoke("loanRegistry:listSourceOnly")).toEqual([]);
    } finally {
      if (dialogSetting === undefined) delete process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"];
      else process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = dialogSetting;
      if (pathsSetting === undefined) delete process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"];
      else process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = pathsSetting;
    }
  });

  it("keeps mortgage HTML paths inside main-process file selection", async () => {
    createHousehold();
    const dialogSetting = process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"];
    const pathsSetting = process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"];
    const selectedPath = join(
      process.cwd(),
      "tests",
      "fixtures",
      "synthetic",
      "rogaland-2026-11-mortgage-details.html"
    );
    const target = { kind: "new-source-only", label: "Synthetic mortgage", currencyCode: "NOK" };
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify([selectedPath]);
    try {
      await expect(Promise.resolve().then(() => invoke("mortgageImport:previewFiles", {
        target,
        filePaths: [selectedPath],
        attachmentConfirmed: true,
      }))).rejects.toThrow("Mortgage file paths must be chosen by the desktop dialog.");

      const preview = await invoke("mortgageImport:previewFiles", {
        target,
        requestId: "mortgage-registration-request",
      });
      expect(preview).toMatchObject({
        target,
        documents: [{ role: "details" }],
        reviewState: "attachment-confirmation-required",
      });
      expect(preview).not.toHaveProperty("filePaths");
      if (
        typeof preview !== "object" ||
        preview === null ||
        !("previewId" in preview) ||
        typeof preview.previewId !== "string"
      ) {
        throw new Error("Expected mortgage preview to have an id.");
      }
      const confirmedPreview = await invoke("mortgageImport:confirmAttachment", {
        previewId: preview.previewId,
        acknowledgeUnavailableIdentity: false,
      });
      expect(confirmedPreview).toMatchObject({
        previewId: preview.previewId,
        attachment: { status: "confirmed", verification: "explicit-user-attachment" },
        reviewState: "details-checks-passed",
      });
      await invoke("mortgageImport:cancelPreview", preview.previewId);
      expect(() => invoke("dialog:chooseMortgageHtmlPaths")).toThrow("Missing channel/window");
    } finally {
      if (dialogSetting === undefined) delete process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"];
      else process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = dialogSetting;
      if (pathsSetting === undefined) delete process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"];
      else process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = pathsSetting;
    }
  });

  it("returns the same monthly identities on acceptance and later evidence listing", async () => {
    createHousehold();
    const dialogSetting = process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"];
    const pathsSetting = process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"];
    const selectedPath = join(
      process.cwd(), "tests", "fixtures", "synthetic", "rogaland-2026-11-mortgage-schedule.html"
    );
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify([selectedPath]);
    try {
      const preview = await invoke("mortgageImport:previewFiles", {
        target: { kind: "new-source-only", label: "Synthetic mortgage", currencyCode: "NOK" },
        requestId: "mortgage-identity-request",
      });
      if (typeof preview !== "object" || preview === null ||
          !("previewId" in preview) || typeof preview.previewId !== "string") {
        throw new Error("Expected mortgage preview to have an id.");
      }
      await invoke("mortgageImport:confirmAttachment", {
        previewId: preview.previewId,
        acknowledgeUnavailableIdentity: false,
      });
      const accepted = await invoke("mortgageImport:acceptPreview", {
        previewId: preview.previewId,
        acceptPartial: true,
      });
      if (typeof accepted !== "object" || accepted === null ||
          !("loanId" in accepted) || typeof accepted.loanId !== "string") {
        throw new Error("Expected accepted mortgage evidence to have a loan id.");
      }
      expect(accepted).toMatchObject({
        monthlyObligationIdentities: [
          { loanId: accepted.loanId, year: 2026, month: 11 },
          { loanId: accepted.loanId, year: 2026, month: 12 },
        ],
      });
      expect(invoke("mortgageImport:listEvidenceSummaries")).toEqual([accepted]);
      const manualTerms = getRecord(invoke("mortgageImport:getManualTerms", accepted.loanId), "manual terms");
      const correction = {
        loanId: accepted.loanId,
        field: "nominalAnnualRateBasisPoints",
        expectedRevision: manualTerms["revision"],
        decision: "manual",
        value: 525,
      };
      await expect(invoke("mortgageImport:saveManualTermCorrection", correction))
        .resolves.toMatchObject({
          fields: { nominalAnnualRateBasisPoints: { manualValue: 525 } },
        });
      await expect(Promise.resolve().then(() => invoke("mortgageImport:saveManualTermCorrection", {
        ...correction, decision: "unknown",
      }))).rejects.toThrow(/decision/i);
      await expect(Promise.resolve().then(() => invoke("mortgageImport:saveManualTermCorrection", {
        ...correction, value: -1,
      }))).rejects.toThrow(/value/i);
      const ledger = createLocalLedgerDatabase({ dbPath });
      let accountId: string;
      try {
        const account = ledger.loadRuntimeMetadata()?.accounts[0];
        if (account === undefined) throw new Error("Expected the local account.");
        accountId = account.id;
      } finally {
        ledger.close();
      }
      expect(invoke("mortgageImport:previewPayments", { loanId: accepted.loanId, accountId }))
        .toMatchObject({ status: "incomplete", matches: [] });
      expect(() => invoke("mortgageImport:previewPayments", { loanId: accepted.loanId, accountId: "" }))
        .toThrow(/accountId/i);
      expect(() => invoke("mortgageImport:savePaymentScope", {
        loanId: accepted.loanId, accountId, scope: "guessed",
      })).toThrow(/scope/i);
      expect(await invoke("mortgageImport:savePaymentScope", {
        loanId: accepted.loanId, accountId, scope: "partial",
      })).toMatchObject({ accountId, scope: "partial", requiresReconfirmation: false });
      expect(invoke("mortgageImport:getPaymentScope", { loanId: accepted.loanId }))
        .toMatchObject({ accountId, scope: "partial", requiresReconfirmation: false });
      for (const searchWindowDays of [0, 15, "14", null]) {
        expect(() => invoke("mortgageImport:previewPayments", { loanId: accepted.loanId, accountId, searchWindowDays }))
          .toThrow(/searchWindowDays/i);
      }
      const undoPreview = getRecord(await invoke("mortgageImport:previewUndo", {
        loanId: accepted.loanId,
      }), "mortgage undo preview");
      expect(undoPreview).toMatchObject({
        selectedVersionId: expect.any(String),
        restoredVersionId: null,
      });
      const undone = await invoke("mortgageImport:confirmUndo", {
        previewId: undoPreview["previewId"],
      });
      expect(undone).toMatchObject({
        kind: "undo",
        restoredVersionId: null,
      });
    } finally {
      if (dialogSetting === undefined) delete process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"];
      else process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = dialogSetting;
      if (pathsSetting === undefined) delete process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"];
      else process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = pathsSetting;
    }
  });

  it("reviews and retains a mortgage payment through trusted IPC", async () => {
    createHousehold();
    const ledger = createLocalLedgerDatabase({ dbPath });
    const metadata = ledger.loadRuntimeMetadata();
    ledger.close();
    const account = metadata?.accounts[0];
    if (metadata === null || account === undefined) throw new Error("Expected the local household and account.");
    const path = join(directory, "synthetic-payment-schedule.html");
    writeFileSync(path, `<h1>Nedbetalingsplan</h1>
      <dl><dt>Inngående saldo</dt><dd>100 000,00</dd><dt>Lånenummer</dt><dd>loan-123</dd>
        <dt>Lånevaluta</dt><dd>NOK</dd></dl>
      <table><tr><th>Termin</th><th>Forfallsdato</th><th>Avdrag</th><th>Renter</th>
        <th>Gebyr</th><th>Terminbeløp</th><th>Restgjeld</th></tr>
        <tr><td>Januar 2026</td><td>29.01.2026</td><td>1 000,00</td>
          <td>90,00</td><td>10,00</td><td>1 100,00</td><td>99 000,00</td></tr></table>`, "utf8");
    const priorDialog = process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"];
    const priorPaths = process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"];
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify([path]);
    try {
      const manual = getRecord(await invoke("transaction:addManual", {
        householdId: metadata.household.id, accountId: account.id, bookedAtIso: "2026-02-01",
        amountMinor: -110000, merchantRaw: "Synthetic lender",
      }), "manual transaction result");
      const transaction = getRecord(manual["transaction"], "booked transaction");
      if (typeof transaction["id"] !== "string") throw new Error("Expected a booked transaction id.");
      const rawLedger = new DatabaseSync(dbPath);
      try {
        const updated = rawLedger.prepare(
          "UPDATE transactions SET source_reference = ?, currency_code = ? WHERE id = ?"
        ).run("loan-123", "NOK", transaction["id"]);
        expect(updated.changes).toBe(1);
      } finally {
        rawLedger.close();
      }
      await invoke("accountCoverage:period:save", {
        id: "synthetic-coverage", accountId: account.id, startDateIso: "2026-01-26",
        endDateIso: "2026-02-01", currencyCode: "NOK", sourceName: "Synthetic statement",
        sourceType: "manual", confirmed: true, confirmedAtIso: "2026-02-02T00:00:00.000Z",
      });
      const preview = getRecord(await invoke("mortgageImport:previewFiles", {
        target: { kind: "new-source-only", label: "Synthetic mortgage", currencyCode: "NOK" },
        requestId: "payment-review-request",
      }), "mortgage import preview");
      await invoke("mortgageImport:confirmAttachment", { previewId: preview["previewId"] });
      const accepted = getRecord(await invoke("mortgageImport:acceptPreview", {
        previewId: preview["previewId"], acceptPartial: true,
      }), "accepted evidence");
      const context = { loanId: accepted["loanId"], accountId: account.id };
      const result = getRecord(invoke("mortgageImport:previewPayments", context), "payment preview");
      if (!Array.isArray(result["matches"]) || result["matches"].length !== 1) {
        throw new Error(`Expected a unique payment proposal: ${JSON.stringify(result)}`);
      }
      const proposal = result["matches"][0];
      await expect(Promise.resolve().then(() => invoke("mortgageImport:confirmPayment", {
        ...context, proposal: { ...proposal, scheduledAmountMinor: 1 },
      }))).rejects.toThrow(/changed/i);
      expect(await invoke("mortgageImport:rejectPayment", { ...context, proposal }))
        .toMatchObject({ action: "reject", transactionId: transaction["id"] });
      expect(invoke("mortgageImport:previewPayments", context)).toMatchObject({ matches: [] });
      const secondManual = getRecord(await invoke("transaction:addManual", {
        householdId: metadata.household.id, accountId: account.id, bookedAtIso: "2026-02-01",
        amountMinor: -110000, merchantRaw: "Second synthetic lender payment",
      }), "second manual transaction result");
      const secondTransaction = getRecord(secondManual["transaction"], "second booked transaction");
      if (typeof secondTransaction["id"] !== "string") throw new Error("Expected a second transaction id.");
      const rawSecond = new DatabaseSync(dbPath);
      try {
        rawSecond.prepare("UPDATE transactions SET source_reference = ?, currency_code = ? WHERE id = ?")
          .run("loan-123", "NOK", secondTransaction["id"]);
      } finally {
        rawSecond.close();
      }
      const secondResult = getRecord(invoke("mortgageImport:previewPayments", context), "second payment preview");
      if (!Array.isArray(secondResult["matches"]) || secondResult["matches"].length !== 1) {
        throw new Error(`Expected a second payment proposal: ${JSON.stringify(secondResult)}`);
      }
      const secondProposal = secondResult["matches"][0];
      const decision = getRecord(await invoke("mortgageImport:confirmPayment", {
        ...context, proposal: secondProposal,
      }), "payment decision");
      expect(decision).toMatchObject({ action: "confirm", transactionId: secondTransaction["id"] });
      await expect(Promise.resolve().then(() => invoke("mortgageImport:reconfirmPayment", {
        ...context, decisionId: decision["id"], proposal: secondProposal,
      }))).rejects.toThrow(/changed/i);
      expect(invoke("mortgageImport:previewPayments", context)).toMatchObject({ matches: [] });
      expect(await invoke("mortgageImport:unlinkPayment", {
        loanId: context.loanId, decisionId: decision["id"],
      })).toMatchObject({ action: "unlink", transactionId: secondTransaction["id"] });
      expect(invoke("mortgageImport:previewPayments", context)).toMatchObject({ matches: [] });
      const manualOnly = getRecord(await invoke("transaction:addManual", {
        householdId: metadata.household.id, accountId: account.id, bookedAtIso: "2026-01-29",
        amountMinor: -110000, merchantRaw: "Unreferenced lender payment",
      }), "manual review transaction");
      const manualTransaction = getRecord(manualOnly["transaction"], "manual review transaction data");
      if (typeof manualTransaction["id"] !== "string") throw new Error("Expected a transaction id.");
      const unknownPreview = getRecord(invoke("mortgageImport:previewPayments", context), "unknown currency preview");
      if (!Array.isArray(unknownPreview["currencyUnknownCandidates"])) throw new Error("Expected currency review.");
      const currencyCandidate = unknownPreview["currencyUnknownCandidates"].find(
        (candidate: { transactionId: string }) => candidate.transactionId === manualTransaction["id"]
      );
      if (currencyCandidate === undefined) throw new Error("Expected an unknown currency candidate.");
      await expect(Promise.resolve().then(() => invoke("mortgageImport:confirmPaymentCurrency", {
        ...context, candidate: currencyCandidate, currencyCode: "ZZZ",
      }))).rejects.toThrow(/currencyCode must/i);
      expect(await invoke("mortgageImport:confirmPaymentCurrency", {
        ...context, candidate: currencyCandidate, currencyCode: "NOK",
      })).toMatchObject({ id: manualTransaction["id"], currencyCode: "NOK" });
      const manualPreview = getRecord(invoke("mortgageImport:previewPayments", context), "manual payment preview");
      if (!Array.isArray(manualPreview["manualCandidates"])) {
        throw new Error(`Expected manual payment candidates: ${JSON.stringify(manualPreview)}`);
      }
      const manualCandidate = manualPreview["manualCandidates"].find(
        (candidate: { transactionId: string }) => candidate.transactionId === manualTransaction["id"]
      );
      if (manualCandidate === undefined) throw new Error("Expected an unreferenced payment candidate.");
      await expect(Promise.resolve().then(() => invoke("mortgageImport:confirmManualPayment", {
        ...context, proposal: { ...manualCandidate, bookedAmountMinor: -1 },
      }))).rejects.toThrow(/changed/i);
      await expect(Promise.resolve().then(() => invoke("mortgageImport:confirmManualPayment", {
        ...context, proposal: { ...manualCandidate, previouslyRejected: true },
      }))).rejects.toThrow(/changed/i);
      await expect(Promise.resolve().then(() => invoke("mortgageImport:confirmManualPayment", {
        ...context, proposal: { ...manualCandidate, referenceComparison: "same" },
      }))).rejects.toThrow(/changed/i);
      await expect(Promise.resolve().then(() => invoke("mortgageImport:confirmManualPayment", {
        ...context, proposal: { ...manualCandidate, dueDateIso: null },
      }))).rejects.toThrow(/changed/i);
      const manualDecision = getRecord(await invoke("mortgageImport:confirmManualPayment", {
        ...context, proposal: manualCandidate,
      }), "manual payment decision");
      expect(manualDecision)
        .toMatchObject({ action: "confirm", matchMethod: "manual", transactionId: manualTransaction["id"] });
      const corrected = new DatabaseSync(dbPath);
      try {
        corrected.prepare("UPDATE transactions SET merchant_raw = ? WHERE id = ?")
          .run("Corrected lender payment", manualTransaction["id"]);
      } finally {
        corrected.close();
      }
      const correctedPreview = getRecord(invoke("mortgageImport:previewPayments", context), "corrected payment preview");
      if (!Array.isArray(correctedPreview["associations"]) || correctedPreview["associations"].length !== 1) {
        throw new Error("Expected an active association after the correction.");
      }
      const correctedAssociation = getRecord(correctedPreview["associations"][0], "corrected payment association");
      const manualReview = getRecord(correctedAssociation["manualReviewProposal"], "manual review proposal");
      await expect(Promise.resolve().then(() => invoke("mortgageImport:reconfirmManualPayment", {
        ...context, decisionId: manualDecision["id"], proposal: { ...manualReview, merchantRaw: "wrong" },
      }))).rejects.toThrow(/changed/i);
      const reviewed = getRecord(await invoke("mortgageImport:reconfirmManualPayment", {
        ...context, decisionId: manualDecision["id"], proposal: manualReview,
      }), "reviewed payment decision");
      expect(reviewed)
        .toMatchObject({ action: "reconfirm", matchMethod: "manual", transactionId: manualTransaction["id"] });
      const historyContext = { ...context, yearMonth: "2026-01" };
      expect(invoke("mortgageImport:previewHistoricalPayments", historyContext))
        .toMatchObject({ candidates: [] });
      await invoke("mortgageImport:unlinkPayment", { loanId: context.loanId, decisionId: reviewed["id"] });
      const historyPreview = getRecord(
        invoke("mortgageImport:previewHistoricalPayments", historyContext), "historical payment preview"
      );
      if (!Array.isArray(historyPreview["candidates"]) || historyPreview["candidates"].length !== 1) {
        throw new Error("Expected one unlinked historical payment.");
      }
      const historyCandidate = historyPreview["candidates"][0];
      await expect(Promise.resolve().then(() => invoke("mortgageImport:confirmHistoricalPayment", {
        ...historyContext, candidate: { ...historyCandidate, amountMinor: -1 },
      }))).rejects.toThrow(/changed/i);
      expect(await invoke("mortgageImport:confirmHistoricalPayment", {
        ...historyContext, candidate: historyCandidate,
      })).toMatchObject({ action: "confirm", transactionId: manualTransaction["id"] });
      expect(invoke("mortgageImport:previewPayments", context)).toMatchObject({ matches: [] });
      const lastManual = getRecord(await invoke("transaction:addManual", {
        householdId: metadata.household.id, accountId: account.id, bookedAtIso: "2026-01-29",
        amountMinor: -110000, merchantRaw: "Referenced payment awaiting currency",
      }), "currency review transaction");
      const lastTransaction = getRecord(lastManual["transaction"], "currency review transaction data");
      if (typeof lastTransaction["id"] !== "string") throw new Error("Expected a transaction id.");
      const rawLast = new DatabaseSync(dbPath);
      try {
        rawLast.prepare("UPDATE transactions SET source_reference = ? WHERE id = ?")
          .run("loan-123", lastTransaction["id"]);
      } finally {
        rawLast.close();
      }
      await invoke("mortgageImport:savePaymentScope", { ...context, scope: "full" });
      const lastPreview = getRecord(invoke("mortgageImport:previewPayments", context), "currency review preview");
      if (!Array.isArray(lastPreview["currencyUnknownCandidates"])) throw new Error("Expected currency review.");
      const lastCandidate = lastPreview["currencyUnknownCandidates"].find(
        (candidate: { transactionId: string }) => candidate.transactionId === lastTransaction["id"]
      );
      if (lastCandidate === undefined) throw new Error("Expected the unknown currency candidate.");
      await invoke("mortgageImport:confirmPaymentCurrency", {
        ...context, candidate: lastCandidate, currencyCode: "NOK",
      });
      expect(invoke("mortgageImport:previewPayments", context)).toMatchObject({
        associations: [{ transactionId: lastTransaction["id"], status: "linked", decisionOrigin: "automatic" }],
      });
      await invoke("accountCoverage:period:save", {
        id: "synthetic-february-coverage", accountId: account.id, startDateIso: "2026-02-25",
        endDateIso: "2026-03-03", currencyCode: "NOK", sourceName: "Synthetic statement",
        sourceType: "manual", confirmed: true, confirmedAtIso: "2026-03-04T00:00:00.000Z",
      });
      const februaryManual = getRecord(await invoke("transaction:addManual", {
        householdId: metadata.household.id, accountId: account.id, bookedAtIso: "2026-02-28",
        amountMinor: -110000, merchantRaw: "February synthetic lender",
      }), "February transaction");
      const february = getRecord(februaryManual["transaction"], "February transaction data");
      if (typeof february["id"] !== "string") throw new Error("Expected a February transaction id.");
      const februaryLedger = new DatabaseSync(dbPath);
      try {
        februaryLedger.prepare("UPDATE transactions SET source_reference = ?, currency_code = ? WHERE id = ?")
          .run("loan-123", "NOK", february["id"]);
      } finally {
        februaryLedger.close();
      }
      const nextPath = join(directory, "synthetic-february-schedule.html");
      writeFileSync(nextPath, readFileSync(path, "utf8")
        .replace("Januar 2026", "Februar 2026").replace("29.01.2026", "28.02.2026"), "utf8");
      process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify([nextPath]);
      const nextPreview = getRecord(await invoke("mortgageImport:previewFiles", {
        target: { kind: "existing", loanId: context.loanId },
        requestId: "february-payment-review-request",
      }), "February mortgage preview");
      await invoke("mortgageImport:acceptPreview", {
        previewId: nextPreview["previewId"], acceptPartial: true, continuityDecision: { kind: "new-baseline" },
      });
      expect(invoke("mortgageImport:previewPayments", context)).toMatchObject({
        associations: expect.arrayContaining([
          expect.objectContaining({ transactionId: february["id"], status: "linked", decisionOrigin: "automatic" }),
        ]),
      });
    } finally {
      if (priorDialog === undefined) delete process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"];
      else process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = priorDialog;
      if (priorPaths === undefined) delete process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"];
      else process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = priorPaths;
    }
  });

  it("rejects an invalid selected currency for source-only mortgage imports at IPC", async () => {
    createHousehold();
    const dialogSetting = process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"];
    const pathsSetting = process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"];
    const selectedPath = join(
      process.cwd(),
      "tests",
      "fixtures",
      "synthetic",
      "rogaland-2026-11-mortgage-details.html"
    );
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify([selectedPath]);
    try {
      await expect(Promise.resolve().then(() => invoke("mortgageImport:previewFiles", {
        target: {
          kind: "new-source-only",
          label: "Synthetic mortgage",
          currencyCode: "not-a-currency",
        },
        requestId: "mortgage-invalid-currency-request",
      }))).rejects.toThrow("currencyCode must be a three-letter currency code.");
    } finally {
      if (dialogSetting === undefined) delete process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"];
      else process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = dialogSetting;
      if (pathsSetting === undefined) delete process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"];
      else process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = pathsSetting;
    }
  });

  it("cancels a mortgage file read through its preview request ID", async () => {
    createHousehold();
    const dialogSetting = process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"];
    const pathsSetting = process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"];
    const selectedPath = join(
      process.cwd(),
      "tests",
      "fixtures",
      "synthetic",
      "rogaland-2026-11-mortgage-details.html"
    );
    const requestId = "mortgage-cancel-in-flight";
    let releaseRead: (() => void) | undefined;
    let resolveReadEntered: (() => void) | undefined;
    const readEntered = new Promise<void>((resolve) => {
      resolveReadEntered = resolve;
    });
    harness.readGate.filePath = selectedPath;
    harness.readGate.wait = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    harness.readGate.onEnter = () => resolveReadEntered?.();
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = "selected";
    process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = JSON.stringify([selectedPath]);

    try {
      const previewPromise = Promise.resolve(invoke("mortgageImport:previewFiles", {
        target: { kind: "new-source-only", label: "Synthetic mortgage", currencyCode: "NOK" },
        requestId,
      }));
      await readEntered;
      const cancellationResponse = await Promise.resolve(
        invoke("mortgageImport:cancelPreview", requestId)
      );
      releaseRead?.();
      const outcome = await Promise.allSettled([previewPromise]);

      expect(cancellationResponse).toBe(true);
      expect(outcome[0]?.status).toBe("rejected");
      expect(invoke("mortgageImport:listEvidenceSummaries")).toEqual([]);
    } finally {
      releaseRead?.();
      harness.readGate.filePath = "";
      delete harness.readGate.wait;
      delete harness.readGate.onEnter;
      if (dialogSetting === undefined) delete process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"];
      else process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_DIALOG"] = dialogSetting;
      if (pathsSetting === undefined) delete process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"];
      else process.env["BUDGET_TEST_MORTGAGE_HTML_IMPORT_PATHS"] = pathsSetting;
    }
  });

  it("persists category commands with main-owned identity, household, and timestamps", async () => {
    createHousehold();
    const database = createLocalLedgerDatabase({ dbPath });
    try {
      const householdId = database.loadRuntimeMetadata()!.household.id;
      const created = await Promise.resolve().then(() => invoke("category:create", {
        label: "  Car \t repairs  ",
        id: "renderer-category",
        householdId: "renderer-household",
        createdAtIso: "1970-01-01T00:00:00.000Z",
        updatedAtIso: "1970-01-01T00:00:00.000Z",
      }));
      const persisted = database.listCategories(householdId).find((category) => category.label === "Car repairs");
      expect(persisted).toMatchObject({ label: "Car repairs", householdId });
      if (persisted === undefined) throw new Error("Expected persisted category.");
      expect(persisted.id).not.toBe("renderer-category");
      expect(persisted.createdAtIso).not.toBe("1970-01-01T00:00:00.000Z");
      expect(created).toEqual(persisted);
      await expect(Promise.resolve().then(() => invoke("category:rename", {
        categoryId: persisted.id, label: " Vehicle \t maintenance ",
      }))).resolves.toMatchObject({
        id: persisted.id, label: "Vehicle maintenance", householdId, createdAtIso: persisted.createdAtIso,
      });
      expect(invoke("category:list")).toEqual(database.listCategories(householdId));
      expect(database.listCategories(householdId)).toContainEqual(expect.objectContaining({
        id: persisted.id, label: "Vehicle maintenance",
      }));
    } finally {
      database.close();
    }
  });

  it("records and corrects effective-dated loan changes through trusted IPC", async () => {
    createHousehold();
    const database = createLocalLedgerDatabase({ dbPath });
    try {
      const loan = getRecord(await Promise.resolve(invoke("loanRegistry:create", {
        label: "Synthetic mortgage",
        principalMinor: 10_000_000,
        annualInterestRateBasisPoints: 450,
        termMonths: 240,
        paymentAmountMinor: 60_000,
        paymentFrequency: "monthly",
        currencyCode: "NOK",
      })), "created loan");
      const loanId = String(loan["id"]);
      const householdId = database.loadRuntimeMetadata()!.household.id;
      const original = getRecord(await Promise.resolve(invoke("loanRegistry:recordChange", {
        loanId,
        effectiveDateIso: "2028-04-01",
        change: { kind: "rate-change", annualInterestRateBasisPoints: 525 },
      })), "loan change");
      const correction = getRecord(await Promise.resolve(invoke("loanRegistry:correctChange", {
        action: "supersede",
        loanId,
        targetEventId: original["id"],
        effectiveDateIso: "2028-05-01",
        change: { kind: "rate-change", annualInterestRateBasisPoints: 500 },
      })), "loan change correction");

      expect(original).toMatchObject({
        loanId,
        householdId,
        effectiveDateIso: "2028-04-01",
        change: { kind: "rate-change", annualInterestRateBasisPoints: 525 },
      });
      expect(correction).toMatchObject({
        loanId,
        correction: { action: "supersede", targetEventId: original["id"] },
      });
      await expect(Promise.resolve().then(() => invoke("loanRegistry:correctChange", {
        action: "void",
        loanId,
        targetEventId: "missing-change",
      }))).rejects.toThrow(/active loan change/i);
      expect(database.listLoanChangeEvents(householdId, loanId)).toHaveLength(2);
    } finally {
      database.close();
    }
  });

  it("rejects malformed and duplicate category commands without changing the catalog", async () => {
    createHousehold();
    const database = createLocalLedgerDatabase({ dbPath });
    try {
      const householdId = database.loadRuntimeMetadata()!.household.id;
      const before = database.listCategories(householdId);
      const requests = [
        { channel: "category:create", input: [], error: /object/i },
        { channel: "category:create", input: { label: 42 }, error: /label/i },
        { channel: "category:create", input: { label: "" }, error: /label/i },
        { channel: "category:create", input: { label: " groceries \t & food " }, error: /already exists/i },
        { channel: "category:rename", input: { categoryId: 42, label: "Food" }, error: /categoryId/i },
        { channel: "category:rename", input: { categoryId: "missing", label: "Food" }, error: /not found/i },
      ];
      for (const { channel, input, error } of requests) {
        await expect(Promise.resolve().then(() => invoke(channel, input))).rejects.toThrow(error);
        expect(database.listCategories(householdId)).toEqual(before);
      }
    } finally {
      database.close();
    }
  });

  it("normalizes request whitespace when renaming a category through IPC", async () => {
    createHousehold();
    const database = createLocalLedgerDatabase({ dbPath });
    try {
      const householdId = database.loadRuntimeMetadata()!.household.id;
      database.createCategoryRecord({
        id: "category-workshop", householdId, label: "Workshop",
        createdAtIso: "2026-05-01T00:00:00.000Z", updatedAtIso: "2026-05-01T00:00:00.000Z",
      });
      await expect(Promise.resolve().then(() => invoke("category:rename", {
        categoryId: " category-workshop ", label: "Vehicle repairs",
      }))).resolves.toMatchObject({ id: "category-workshop", label: "Vehicle repairs" });
      expect(database.listCategories(householdId)).toContainEqual(expect.objectContaining({
        id: "category-workshop", label: "Vehicle repairs",
      }));
    } finally {
      database.close();
    }
  });

  it("rejects category access before household setup instead of returning an empty catalog", async () => {
    await expect(Promise.resolve().then(() => invoke("category:list"))).rejects.toThrow(/household/i);
  });

  it("rejects foreign senders, child frames and foreign origins on every channel before side effects", async () => {
    const window = harness.windows[0]!;
    const events = [
      { sender: {}, senderFrame: {} },
      { sender: window.webContents, senderFrame: { url: "http://127.0.0.1:5173" } },
      { sender: window.webContents, senderFrame: window.webContents.mainFrame },
    ];
    const filesBefore = readdirSync(directory).sort();
    window.webContents.mainFrame.url = "https://untrusted.invalid";
    try {
      for (const event of events) {
        for (const handler of harness.handlers.values()) {
          await expect(Promise.resolve().then(() => handler(event, {})))
            .rejects.toThrow("Untrusted renderer sender.");
        }
      }
    } finally {
      window.webContents.mainFrame.url = "http://127.0.0.1:5173";
    }
    expect(harness.dialogs).not.toHaveBeenCalled();
    expect(readdirSync(directory).sort()).toEqual(filesBefore);
    expect(invoke("setup:isRequired")).toBe(true);
  });

  it("keeps setup validation and current household/account state visible to separate channel groups", async () => {
    await expect(Promise.resolve().then(() => invoke("setup:create", {
      householdName: " ", accountName: "Daily", currencyCode: "NOK",
    }))).rejects.toThrow("Enter a household name.");
    expect(invoke("setup:isRequired")).toBe(true);
    invoke("setup:create", { householdName: " Synthetic home ", accountName: " Daily ", currencyCode: " nok " });
    expect(invoke("setup:isRequired")).toBe(false);
    expect(invoke("account:getCurrent")).toMatchObject({
      householdName: "Synthetic home", accounts: [{ name: "Daily", currencyCode: "NOK" }],
    });
    const reopened = createLocalLedgerDatabase({ dbPath });
    try {
      expect(reopened.loadRuntimeMetadata()).toMatchObject({
        household: { name: "Synthetic home" }, accounts: [{ name: "Daily", currencyCode: "NOK" }],
      });
    } finally {
      reopened.close();
    }
    expect(await invoke("dashboard:getViewData", "2026-05")).toMatchObject({ state: "empty" });
  });

  it("validates and applies dashboard scope through the trusted IPC boundary", async () => {
    createHousehold();
    const context = invoke("account:getCurrent") as { householdId: string; accounts: Array<{ id: string }> };
    const currentId = context.accounts[0]?.id;
    if (currentId === undefined) throw new Error("Expected the synthetic current account.");
    const savings = await invoke("account:create", { accountName: "Savings", currencyCode: "NOK" }) as { id: string };
    for (const [accountId, amountMinor] of [[currentId, -1000], [savings.id, -2000]] as const) {
      expect(await invoke("transaction:addManual", {
        householdId: context.householdId, accountId, bookedAtIso: "2026-05-10",
        amountMinor, currencyCode: "NOK", merchantRaw: `SYNTHETIC ${accountId}`,
      })).toMatchObject({ ok: true });
    }

    expect(await invoke("dashboard:getViewData", "2026-05", undefined, undefined,
      { accountId: currentId, currencyCode: "NOK" })).toMatchObject({
      snapshot: { monthlyTotals: { expenseMinor: 1000 } },
    });
    await expect(Promise.resolve().then(() => invoke("dashboard:getViewData", "2026-05", undefined, undefined,
      { accountId: "other-household" }))).rejects.toThrow(/account.*household/i);
    await expect(Promise.resolve().then(() => invoke("dashboard:getViewData", "2026-05", undefined, undefined,
      { currencyCode: "invalid" }))).rejects.toThrow(/currency/i);
    await expect(Promise.resolve().then(() => invoke("dashboard:getViewData", "2026-05", undefined, undefined,
      []))).rejects.toThrow(/scope/i);
  });

  it("creates an account through trusted IPC and refreshes the current household context", async () => {
    createHousehold();

    await expect(Promise.resolve().then(() => invoke("account:create", {
      accountName: "  Savings  ",
      currencyCode: "sek",
    }))).resolves.toMatchObject({
      householdId: (invoke("account:getCurrent") as { householdId: string }).householdId,
      name: "Savings",
      currencyCode: "SEK",
    });
    expect((invoke("account:getCurrent") as { accounts: unknown[] }).accounts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "Daily", currencyCode: "NOK" }),
        expect.objectContaining({ name: "Savings", currencyCode: "SEK" }),
      ])
    );
  });

  it("updates an account through trusted IPC and refreshes the current household context", async () => {
    createHousehold();
    const current = invoke("account:getCurrent") as { accounts: Array<{ id: string }> };
    const account = current.accounts[0];
    if (account === undefined) throw new Error("Initial account is unavailable.");

    await expect(Promise.resolve().then(() => invoke("account:update", {
      accountId: account.id,
      accountName: "  Main account  ",
      currencyCode: "sek",
    }))).resolves.toMatchObject({
      id: account.id,
      name: "Main account",
      currencyCode: "SEK",
    });
    expect(invoke("account:getCurrent")).toMatchObject({
      accounts: [{ id: account.id, name: "Main account", currencyCode: "SEK" }],
    });
  });

  it("rejects invalid account details without adding an account", async () => {
    createHousehold();

    await expect(Promise.resolve().then(() => invoke("account:create", {
      accountName: " ",
      currencyCode: "NOK",
    }))).rejects.toThrow("Enter an account name.");
    expect(invoke("account:getCurrent")).toMatchObject({
      accounts: [{ name: "Daily", currencyCode: "NOK" }],
    });
  });

  it.each([
    ["csv", "rogaland-2026-05-synthetic.csv"],
    ["pdf", "rogaland-2026-05-statement.txt"],
  ])("excludes archived accounts from %s import targets and rejects stale selections", async (format, fixture) => {
    createHousehold();
    const archivedAccount = (invoke("account:getCurrent") as {
      accounts: Array<{ id: string }>;
    }).accounts[0];
    if (archivedAccount === undefined) throw new Error("Initial account is unavailable.");
    const activeAccount = await invoke("account:create", {
      accountName: "Savings",
      currencyCode: "NOK",
    }) as { id: string };
    const filePath = join(process.cwd(), "tests", "fixtures", "synthetic", fixture);
    const stalePreviewId = previewId(await invoke(`import:${format}Preview`, {
      filePath,
      accountId: archivedAccount.id,
    }));

    await invoke("account:archive", archivedAccount.id);
    expect(invoke("account:getCurrent")).toMatchObject({
      accounts: [{ id: activeAccount.id }],
    });

    const activePreview = await invoke(`import:${format}Preview`, { filePath });
    expect(activePreview).toMatchObject({
      ok: true,
      transactions: expect.arrayContaining([
        expect.objectContaining({ accountId: activeAccount.id }),
      ]),
    });
    const archivedPreview = await invoke(`import:${format}Preview`, {
      filePath,
      accountId: archivedAccount.id,
    });
    expect(archivedPreview).toMatchObject(format === "csv"
      ? { ok: false, code: "INVALID_ACCOUNT_ID" }
      : { ok: false, errors: [{ code: "INVALID_ACCOUNT_ID" }] });

    const ledger = createLocalLedgerDatabase({ dbPath });
    try {
      const beforeImport = ledger.loadLedgerSnapshotData();
      const staleImport = await invoke(`import:${format}`, {
        filePath,
        previewId: stalePreviewId,
        accountId: archivedAccount.id,
      });
      expect(staleImport).toMatchObject(format === "csv"
        ? { ok: false, errors: [{ codes: ["INVALID_ACCOUNT_ID"] }] }
        : { ok: false, errors: [{ code: "INVALID_ACCOUNT_ID" }] });
      const afterImport = ledger.loadLedgerSnapshotData();
      expect(afterImport.transactions).toEqual(beforeImport.transactions);
      expect(afterImport.importJobs).toEqual(beforeImport.importJobs);
    } finally {
      ledger.close();
    }
  });

  it("loads and saves validated reporting-period preferences through trusted IPC", async () => {
    createHousehold();
    expect(invoke("reportingPreferences:getPeriodRule")).toEqual({ type: "calendar-month" });
    expect(await invoke("reportingPreferences:savePeriodRule", {
      type: "last-weekday",
      weekday: 4,
    })).toEqual({ type: "last-weekday", weekday: 4 });
    expect(invoke("reportingPreferences:getPeriodRule"))
      .toEqual({ type: "last-weekday", weekday: 4 });
    const twoDateRule = {
      type: "two-fixed-days",
      firstDayOfMonth: 15,
      secondDayOfMonth: 31,
    };
    expect(await invoke("reportingPreferences:savePeriodRule", twoDateRule)).toEqual(twoDateRule);
    expect(invoke("reportingPreferences:getPeriodRule")).toEqual(twoDateRule);
    expect(await invoke(
      "dashboard:getViewData",
      "2026-02",
      twoDateRule,
      "2026-02-28"
    )).toMatchObject({
      state: "empty",
      snapshot: {
        reportingPeriodRange: {
          startDateIso: "2026-02-28",
          endDateExclusiveIso: "2026-03-15",
        },
      },
    });
    await expect(Promise.resolve().then(() => invoke("reportingPreferences:savePeriodRule", {
      type: "two-fixed-days", firstDayOfMonth: 28, secondDayOfMonth: 29,
    }))).rejects.toThrow("Reporting period preference is malformed.");
    expect(invoke("reportingPreferences:getPeriodRule"))
      .toEqual(twoDateRule);
  });

  it("preserves cancellation results for every chooser without creating files", async () => {
    const filesBefore = readdirSync(directory).sort();
    harness.dialogs.mockResolvedValue({ canceled: true, filePaths: [], filePath: "" });
    for (const channel of [
      "dialog:chooseCsvExportPath", "dialog:chooseLoanHistoryExportPath", "dialog:chooseImportStatementPath",
      "dialog:chooseBackupOutputPath", "dialog:chooseRestoreSnapshotPath",
      "exchangeRate:importFromFile",
    ]) {
      expect(await invoke(channel)).toBeNull();
    }
    expect(readdirSync(directory).sort()).toEqual(filesBefore);
  });

  it.each([
    ["csv", "rogaland-2026-05-synthetic.csv", { ok: false, code: "PREVIEW_CANCELLED" }],
    ["pdf", "rogaland-2026-05-statement.txt", { ok: false, errors: [{ code: "PREVIEW_CANCELLED" }] }],
  ])("cancels a real %s preflight and cleans its request identity before retry", async (format, fixture, expected) => {
    createHousehold();
    const requestId = `cancel-${format}`;
    const filePath = join(process.cwd(), "tests", "fixtures", "synthetic", fixture);
    harness.windows[0]!.webContents.send.mockImplementation((_channel, progress) => {
      invoke("import:preflight:cancel", progress.requestId);
    });
    try {
      const cancelled = await invoke(`import:${format}Preview`, { requestId, filePath });
      expect(cancelled).toMatchObject(expected);
    } finally {
      harness.windows[0]!.webContents.send.mockReset();
    }
    expect(invoke("import:preflight:cancel", requestId)).toBe(false);
    previewId(await invoke(`import:${format}Preview`, { requestId, filePath }));
    expect(await invoke("import:history:list")).toEqual([]);
  });

  it("rejects a malformed category snapshot through restore IPC without replacing destination data or runtime", async () => {
    createHousehold();
    const database = createLocalLedgerDatabase({ dbPath });
    try {
      const metadata = database.loadRuntimeMetadata();
      if (metadata === null || metadata.accounts[0] === undefined) throw new Error("Expected a synthetic household.");
      database.appendTransactions([{
        id: "protected-transaction", householdId: metadata.household.id, accountId: metadata.accounts[0].id,
        bookedAtIso: "2026-05-23", amountMinor: -12345, currencyCode: "NOK",
        merchantRaw: "Synthetic protected workshop", categoryId: "groceries",
      }]);
      const original = database.loadLedgerSnapshotData();
      const accountContext = invoke("account:getCurrent");
      const snapshotPath = join(directory, "invalid-category-restore.json");
      writeFileSync(snapshotPath, JSON.stringify({
        ...buildBackupSnapshot(original), categories: [],
      }), "utf8");
      await expect(invoke("backup:restore", { snapshotPath })).rejects.toThrow(/Invalid snapshot categories/i);
      expect(database.loadLedgerSnapshotData()).toEqual(original);
      expect(database.listBackupSnapshots()).toEqual([]);
      expect(invoke("account:getCurrent")).toEqual(accountContext);
      expect(await invoke("transaction:list")).toMatchObject({
        transactions: [{ id: "protected-transaction", amountMinor: -12345, categoryId: "groceries" }],
      });
    } finally {
      database.close();
    }
    const reopened = createLocalLedgerDatabase({ dbPath });
    try {
      expect(reopened.getTransactionById("protected-transaction")).toMatchObject({
        amountMinor: -12345, categoryId: "groceries",
      });
    } finally {
      reopened.close();
    }
  });

  it("rejects a loan history overwrite approved before restoring the same household ID", async () => {
    createHousehold();
    const householdId = getRecord(invoke("account:getCurrent"), "account context").householdId;
    if (typeof householdId !== "string") throw new Error("Expected a household ID.");
    const outputPath = join(directory, "loans.json");
    const originalFile = "Existing user-selected file";
    writeFileSync(outputPath, originalFile);
    const confirmation = getRecord(await invoke("export:writeLoanHistoryJson", outputPath), "overwrite confirmation");
    expect(confirmation).toMatchObject({ destinationExists: true, fileIdentity: expect.any(String) });

    const snapshotPath = join(directory, "same-household-restore.json");
    createBackupSnapshot({
      outputPath: snapshotPath,
      household: { id: householdId, name: "Restored home", createdAtIso: "2026-01-01T00:00:00Z" },
      accounts: [{ id: "restored-account", householdId, name: "Restored account", currencyCode: "NOK" }],
      transactions: [], importJobs: [], monthlyCategoryTargets: [],
      loanRecords: [{
        id: "restored-loan", householdId, label: "Restored synthetic mortgage", principalMinor: 10_000_000,
        annualInterestRateBasisPoints: 450, termMonths: 240, paymentAmountMinor: 60_000,
        paymentFrequency: "monthly", currencyCode: "NOK", createdAtIso: "2026-01-01T00:00:00Z",
        responsibilityShareBasisPoints: 10_000,
      }],
    });
    await invoke("backup:restore", { snapshotPath });
    const [stale] = await Promise.allSettled([invoke("export:writeLoanHistoryJson", outputPath, confirmation.fileIdentity)]);
    expect(readFileSync(outputPath, "utf8")).toBe(originalFile);
    expect(stale).toMatchObject({ status: "rejected", reason: expect.objectContaining({ message: expect.stringMatching(/ledger changed.*start.*export again/i) }) });

    const fresh = getRecord(await invoke("export:writeLoanHistoryJson", outputPath), "fresh confirmation");
    expect(fresh).toMatchObject({ destinationExists: true, fileIdentity: expect.any(String) });
    await expect(invoke("export:writeLoanHistoryJson", outputPath, fresh.fileIdentity)).resolves.toMatchObject({ loanCount: 1 });
    expect(JSON.parse(readFileSync(outputPath, "utf8"))).toMatchObject({
      loanRecords: [{ id: "restored-loan", householdId }],
    });
  });

  it.each([
    ["export:writeLedgerCsv", "csv", /restored-transaction/],
    ["export:writeLoanHistoryJson", "json", /"format": "budget-loan-history"/],
  ] as const)("rejects an in-flight %s when restore replaces the ledger", async (channel, extension, marker) => {
    createHousehold();
    const outputPath = join(directory, `export.${extension}`);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      vi.stubEnv("BUDGET_TEST_RECOVERY_OPERATION_DELAY_MS", "1000");
      const pending = Promise.allSettled([invoke(channel, outputPath)]);
      vi.stubEnv("BUDGET_TEST_RECOVERY_OPERATION_DELAY_MS", "0");
      expect(vi.getTimerCount()).toBe(1);
      await invoke("backup:restore", { snapshotPath: writeReplacementSnapshot() });
      await vi.advanceTimersByTimeAsync(1000);
      const [stale] = await pending;
      expect(existsSync(outputPath)).toBe(false);
      expect(stale).toMatchObject({ status: "rejected", reason: expect.objectContaining({ message: expect.stringMatching(/ledger changed/i) }) });

      await invoke(channel, outputPath);
      expect(readFileSync(outputPath, "utf8")).toMatch(marker);
    } finally {
      vi.useRealTimers();
      delete process.env.BUDGET_TEST_RECOVERY_OPERATION_DELAY_MS;
    }
  });

  it("uses restored household/accounts/targets across channel groups and invalidates both preview formats", async () => {
    createHousehold();
    const csvFile = join(process.cwd(), "tests", "fixtures", "synthetic", "rogaland-2026-05-synthetic.csv");
    const pdfFile = join(process.cwd(), "tests", "fixtures", "synthetic", "rogaland-2026-05-statement.txt");
    const csvPreviewId = previewId(await invoke("import:csvPreview", { filePath: csvFile }));
    const pdfPreviewId = previewId(await invoke("import:pdfPreview", { filePath: pdfFile }));
    const snapshotPath = writeReplacementSnapshot();
    await invoke("backup:restore", { snapshotPath });
    expect(invoke("account:getCurrent")).toMatchObject({
      householdId: "restored-household", householdName: "Restored home",
      accounts: [{ id: "restored-account" }],
    });
    expect(await invoke("dashboard:getViewData", "2026-05")).toMatchObject({
      state: "ready", snapshot: { monthlyTotals: { expenseMinor: 2500 } },
    });
    expect(invoke("categoryTarget:listByMonth", "2026-05")).toEqual([
      { yearMonth: "2026-05", categoryId: "groceries", targetMinor: 5000 },
    ]);
    expect(await invoke("transaction:list")).toMatchObject({
      transactions: [{ id: "restored-transaction" }], accounts: [{ id: "restored-account" }],
    });
    expect(await invoke("import:csv", { filePath: csvFile, previewId: csvPreviewId })).toMatchObject({
      ok: false, errors: [{ codes: ["PREVIEW_NOT_FOUND"] }],
    });
    expect(await invoke("import:pdf", { filePath: pdfFile, previewId: pdfPreviewId })).toMatchObject({
      ok: false, errors: [{ code: "PREVIEW_NOT_FOUND" }],
    });
    const reopened = createLocalLedgerDatabase({ dbPath });
    try {
      expect(reopened.loadLedgerSnapshotData().transactions.map(({ id }) => id))
        .toEqual(["restored-transaction"]);
    } finally {
      reopened.close();
    }
  });

  it("rejects an open category edit after restore and a repeated committed edit without partial writes", async () => {
    createHousehold();
    const snapshotPath = writeReplacementSnapshot();
    const snapshot = restoreBackupSnapshot({ snapshotPath });
    writeFileSync(snapshotPath, JSON.stringify(buildBackupSnapshot({
      ...snapshot,
      transactions: snapshot.transactions.flatMap((transaction) => [
        {
          ...transaction,
          categoryAllocations: [
            { categoryId: "groceries", amountMinor: -1000 },
            { categoryId: "transport", amountMinor: -1500 },
          ],
        },
        { ...transaction, id: "filtered-before", merchantRaw: "Z synthetic" },
        { ...transaction, id: "filtered-after", merchantRaw: "A synthetic" },
      ]),
      merchantCategoryRules: [{ merchantAlias: "KIWI", categoryId: "transport" }],
    })), "utf8");
    await invoke("backup:restore", { snapshotPath });
    const context = await invoke(
      "transaction:categoryEditContext", "restored-transaction"
    ) as TransactionCategoryEditContext;
    const staleRequest = {
      transactionId: "restored-transaction",
      expectedState: context.expectedState,
      mode: "single",
      categoryId: "housing",
      rememberForMerchant: true,
    };

    await invoke("backup:restore", { snapshotPath });
    const database = createLocalLedgerDatabase({ dbPath });
    try {
      const restored = database.loadLedgerSnapshotData();
      expect(await invoke("transaction:editCategory", staleRequest))
        .toMatchObject({ ok: false, code: "STALE_EDIT" });
      const afterStaleEdit = database.loadLedgerSnapshotData();
      expect(afterStaleEdit.transactions).toEqual(restored.transactions);
      expect(afterStaleEdit.merchantCategoryRules).toEqual(restored.merchantCategoryRules);
      expect(afterStaleEdit.recoveryHistory).toEqual(restored.recoveryHistory);
      const afterRestore = await invoke(
        "transaction:categoryEditContext", "restored-transaction"
      ) as TransactionCategoryEditContext;
      expect(afterRestore.transaction).toEqual(context.transaction);
      expect(afterRestore.transaction.categoryAllocations).toEqual([
        { categoryId: "groceries", amountMinor: -1000 },
        { categoryId: "transport", amountMinor: -1500 },
      ]);
      expect(afterRestore.merchantCategoryRule)
        .toEqual({ merchantAlias: "KIWI", categoryId: "transport" });
      expect(afterRestore.expectedState.databaseGeneration)
        .toBe(context.expectedState.databaseGeneration + 1);

      const query = Object.freeze({
        categoryId: "groceries", sortBy: "merchantRaw", sortDirection: "desc", page: 2, pageSize: 1,
      });
      expect(await invoke("transaction:list", query)).toMatchObject({
        transactions: [{ id: "restored-transaction" }], totalCount: 3, page: 2, pageSize: 1,
      });
      const request = { ...staleRequest, expectedState: afterRestore.expectedState };
      expect(await invoke("transaction:editCategory", request))
        .toMatchObject({ ok: true, transactionChanged: true, merchantRuleEffect: "updated" });
      expect(await invoke("transaction:list", query)).toMatchObject({
        transactions: [{ id: "filtered-after" }], totalCount: 2, page: 2, pageSize: 1,
      });
      expect(query).toEqual({
        categoryId: "groceries", sortBy: "merchantRaw", sortDirection: "desc", page: 2, pageSize: 1,
      });
      const committed = database.loadLedgerSnapshotData();
      expect(await invoke("transaction:editCategory", request))
        .toMatchObject({ ok: false, code: "STALE_EDIT" });
      expect(database.loadLedgerSnapshotData()).toEqual(committed);
      expect(database.getTransactionById("restored-transaction"))
        .toMatchObject({ amountMinor: -2500, categoryId: "housing" });
      expect(database.getTransactionById("restored-transaction")?.categoryAllocations).toBeUndefined();
      expect(database.listMerchantCategoryRules())
        .toEqual([{ merchantAlias: "KIWI", categoryId: "housing" }]);
      expect(database.loadLedgerSnapshotData().recoveryHistory?.transactionCategoryEdits)
        .toHaveLength(1);
    } finally {
      database.close();
    }
  });

  async function prepareRestoreRetry() {
    createHousehold();
    const snapshotPath = writeReplacementSnapshot();
    await invoke("backup:restore", { snapshotPath });
    const context = getRecord(await invoke(
      "transaction:categoryEditContext", "restored-transaction"
    ), "category edit context");
    const snapshot = restoreBackupSnapshot({ snapshotPath });
    writeFileSync(snapshotPath, JSON.stringify(buildBackupSnapshot({
      ...snapshot,
      household: { ...snapshot.household, name: "Synthetic restored replacement" },
    })), "utf8");
    return {
      snapshotPath,
      staleEdit: {
        transactionId: "restored-transaction",
        expectedState: context.expectedState,
        mode: "single",
        categoryId: "housing",
        rememberForMerchant: false,
      },
    };
  }

  it("rehydrates from the committed snapshot after a partial runtime refresh fails", async () => {
    const { snapshotPath, staleEdit } = await prepareRestoreRetry();
    harness.restoreFault.mode = "refresh";

    await expect(invoke("backup:restore", { snapshotPath }))
      .resolves.toMatchObject({ transactionCount: 1, recoverySnapshot: { householdName: "Restored home" } });
    expect(invoke("account:getCurrent")).toMatchObject({
      householdName: "Synthetic restored replacement",
      accounts: [{ id: "restored-account" }],
    });
    expect(await invoke("transaction:editCategory", staleEdit)).toMatchObject({ ok: false, code: "STALE_EDIT" });
    expect(await invoke("transaction:list")).toMatchObject({
      transactions: [{ id: "restored-transaction", categoryId: "groceries" }],
    });
  });

  it("blocks queued writes and new ledger requests when the committed snapshot cannot be rehydrated", async () => {
    const { snapshotPath, staleEdit } = await prepareRestoreRetry();
    harness.restoreFault.mode = "rehydrate";

    const restore = invoke("backup:restore", { snapshotPath });
    const queuedEdit = invoke("transaction:editCategory", staleEdit);
    await Promise.all([
      expect(restore).rejects.toThrow(/written to disk.*quit and reopen/i),
      expect(queuedEdit).rejects.toThrow(/quit and reopen/i),
    ]);
    expect(() => invoke("account:getCurrent")).toThrow(/quit and reopen/i);
    expect(() => invoke("backup:restore", { snapshotPath })).toThrow(/quit and reopen/i);

    const database = new DatabaseSync(dbPath, { readOnly: true });
    try {
      expect(database.prepare("SELECT name FROM households").get())
        .toEqual({ name: "Synthetic restored replacement" });
      expect(database.prepare("SELECT category_id FROM transactions").get())
        .toEqual({ category_id: "groceries" });
    } finally {
      database.close();
    }
  });

  it("serializes writes from different groups with recovery on the same coordinator", async () => {
    createHousehold();
    const outputPath = join(directory, "before-target.json");
    const backup = invoke("backup:create", outputPath);
    const update = invoke("categoryTarget:upsert", {
      yearMonth: "2026-05", categoryId: "groceries", targetMinor: 7500,
    });
    await update;
    await backup;
    expect(restoreBackupSnapshot({ snapshotPath: outputPath }).monthlyCategoryTargets).toEqual([]);
    expect(invoke("categoryTarget:listByMonth", "2026-05")).toEqual([
      { yearMonth: "2026-05", categoryId: "groceries", targetMinor: 7500 },
    ]);
  });

  it("rejects a queued recurring confirmation after restore replaces a same-ID commitment", async () => {
    createHousehold();
    const commitment = getRecord(await invoke("recurringCommitment:create", {
      description: "Synthetic original bill", amountMinor: 500, isVariable: false, currencyCode: "NOK",
      cadence: "monthly", firstDueDateIso: "2026-05-01", activeFromIso: "2026-05-01",
    }), "commitment");
    const database = createLocalLedgerDatabase({ dbPath });
    try {
      const source = database.loadLedgerSnapshotData();
      const snapshotPath = join(directory, "replacement-commitment.json");
      writeFileSync(snapshotPath, JSON.stringify(buildBackupSnapshot({
        ...source,
        recurringCommitments: source.recurringCommitments?.map(record => ({
          ...record, description: "Synthetic restored bill", amountMinor: 7500,
        })) ?? [],
      })), "utf8");
      const restore = invoke("backup:restore", { snapshotPath });
      const [restored, confirmation] = await Promise.allSettled([
        restore,
        invoke("recurringCommitment:confirm", commitment.id),
      ]);
      expect(restored).toMatchObject({ status: "fulfilled" });
      expect(database.loadLedgerSnapshotData().recurringCommitments).toEqual([
        expect.objectContaining({ id: commitment.id, description: "Synthetic restored bill", amountMinor: 7500, status: "suggested" }),
      ]);
      expect(confirmation).toMatchObject({
        status: "rejected", reason: expect.objectContaining({ message: expect.stringMatching(/ledger changed.*confirm.*again/i) }),
      });
      await expect(invoke("recurringCommitment:confirm", commitment.id)).resolves.toMatchObject({
        amountMinor: 7500, status: "active",
      });
    } finally {
      database.close();
    }
  });

  it("rejects an exchange-rate file import whose read spans restore", async () => {
    createHousehold();
    const filePath = join(directory, "rates.csv");
    writeFileSync(filePath, "currencyCode,rateNokPerUnit,effectiveDate,kind\nEUR,11.50,2026-05-01,dated\n", "utf8");
    vi.stubEnv("BUDGET_TEST_EXCHANGE_RATE_IMPORT_PATH", filePath);
    let release!: () => void;
    const reading = new Promise<void>((resolve) => { harness.readGate.onEnter = resolve; });
    harness.readGate.filePath = filePath;
    harness.readGate.wait = new Promise<void>((resolve) => { release = resolve; });
    const settled = Promise.allSettled([invoke("exchangeRate:importFromFile")]);
    try {
      await reading;
      await invoke("backup:restore", { snapshotPath: writeReplacementSnapshot() });
      expect(invoke("exchangeRate:list", "EUR")).toEqual([]);
    } finally {
      release();
    }
    const [importResult] = await settled;
    expect(invoke("exchangeRate:list", "EUR")).toEqual([]);
    expect(importResult).toMatchObject({
      status: "rejected", reason: expect.objectContaining({ message: expect.stringMatching(/ledger changed.*import.*again/i) }),
    });
    await expect(invoke("exchangeRate:importFromFile")).resolves.toEqual([
      expect.objectContaining({ currencyCode: "EUR", rateNokPerUnit: "11.50", provenance: "local-file" }),
    ]);
  });

  it("rejects queued account creation after restore instead of retargeting it", async () => {
    createHousehold();
    const snapshotPath = writeReplacementSnapshot();
    const [restored, result] = await Promise.allSettled([
      invoke("backup:restore", { snapshotPath }),
      invoke("account:create", { accountName: "Savings", currencyCode: "SEK" }),
    ]);
    expect(restored).toMatchObject({ status: "fulfilled" });
    expect(invoke("account:getCurrent")).toMatchObject({
      householdId: "restored-household",
      accounts: [expect.objectContaining({ id: "restored-account" })],
    });
    expect(result).toMatchObject({
      status: "rejected", reason: expect.objectContaining({ message: expect.stringMatching(/ledger changed.*add.*again/i) }),
    });
    await expect(invoke("account:create", { accountName: "Savings", currencyCode: "SEK" })).resolves.toMatchObject({
      householdId: "restored-household",
      name: "Savings",
      currencyCode: "SEK",
    });
    expect(invoke("account:getCurrent")).toMatchObject({
      householdId: "restored-household",
      accounts: expect.arrayContaining([
        expect.objectContaining({ id: "restored-account" }),
        expect.objectContaining({ name: "Savings", currencyCode: "SEK" }),
      ]),
    });
  });

  it.each([
    ["csv", "rogaland-2026-05-synthetic.csv", { ok: false, code: "PREVIEW_STALE" }],
    ["pdf", "rogaland-2026-05-statement.txt", {
      ok: false, errors: [{ code: "FILE_READ_ERROR", message: "The ledger changed while the statement was being checked. Preview the statement again." }],
    }],
  ])("rejects a %s preview whose real file read spans a restore", async (format, fixture, expected) => {
    createHousehold();
    const requestId = `restore-race-${format}`;
    const filePath = join(process.cwd(), "tests", "fixtures", "synthetic", fixture);
    const snapshotPath = writeReplacementSnapshot();
    let release!: () => void;
    const reading = new Promise<void>((resolve) => { harness.readGate.onEnter = resolve; });
    harness.readGate.filePath = filePath;
    harness.readGate.wait = new Promise<void>((resolve) => { release = resolve; });
    const pending = invoke(`import:${format}Preview`, { filePath, requestId });
    await reading;
    try {
      await invoke("backup:restore", { snapshotPath });
    } finally {
      release();
    }
    expect(await pending).toMatchObject(expected);
    expect(invoke("import:preflight:cancel", requestId)).toBe(false);
    expect(invoke("import:history:list")).toEqual([]);
  });
});
