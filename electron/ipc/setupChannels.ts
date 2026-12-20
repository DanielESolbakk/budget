import { normalizeHouseholdSetupInput } from "../../src/app/onboarding/householdSetup.js";
import type { Account, HouseholdAccountContext } from "../../src/domain/types.js";
import {
  normalizeAccountInput,
  selectActiveAccounts,
  type AccountUpdateInput,
} from "../../src/shared/accountLifecycle.js";
import {
  assertDatabaseGeneration,
  preserveMortgagePaymentReviewsBeforeChange,
  updateMortgagePaymentReviewsAfterSave,
  type LedgerChannelContext,
} from "./context.js";
import { parseNonEmptyString } from "./validation.js";
import { assertCurrencyAvailable } from "../../src/shared/currencyReleaseGate.js";
export function registerSetupChannels({
  ipcMain,
  assertTrustedRenderer,
  localLedgerDatabase,
  accountLifecycleService,
  mortgageReconciliationService,
  sampleHousehold,
  runtimeState,
  ledgerOperationCoordinator,
  applyRuntimeLedgerSnapshot
}: Pick<LedgerChannelContext,
  | "ipcMain"
  | "assertTrustedRenderer"
  | "localLedgerDatabase"
  | "accountLifecycleService"
  | "mortgageReconciliationService"
  | "sampleHousehold"
  | "runtimeState"
  | "ledgerOperationCoordinator"
  | "applyRuntimeLedgerSnapshot"
>): void {

  ipcMain.handle("account:list", (event, householdId: unknown): Account[] => {
    assertTrustedRenderer(event);
    return localLedgerDatabase.getAccountsForHousehold(parseNonEmptyString(householdId, "householdId"));
  });

  ipcMain.handle("account:getCurrent", (event): HouseholdAccountContext | null => {
    assertTrustedRenderer(event);
    if (!localLedgerDatabase.hasHousehold()) return null;
    return {
      householdId: sampleHousehold.id,
      householdName: sampleHousehold.name,
      accounts: selectActiveAccounts(
        localLedgerDatabase.getAccountsForHousehold(sampleHousehold.id)
      ),
    };
  });

  ipcMain.handle("account:create", (event, input: unknown): Promise<Account> => {
    assertTrustedRenderer(event);
    const generation = runtimeState.databaseGeneration;
    const accountInput = normalizeAccountInput(input);
    assertCurrencyAvailable(accountInput.currencyCode);
    return ledgerOperationCoordinator.runExclusive(() => {
      assertDatabaseGeneration(runtimeState, generation, "Review the current accounts and add the account again.");
      if (!localLedgerDatabase.hasHousehold()) {
        throw new Error("Create the household before adding an account.");
      }
      preserveMortgagePaymentReviewsBeforeChange(
        { localLedgerDatabase, mortgageReconciliationService, runtimeState }, sampleHousehold.id,
      );
      const account = localLedgerDatabase.createAccount({
        householdId: sampleHousehold.id,
        ...accountInput,
      });
      const runtimeMetadata = localLedgerDatabase.loadRuntimeMetadata();
      if (runtimeMetadata !== null) applyRuntimeLedgerSnapshot(runtimeMetadata);
      runtimeState.ledgerGeneration += 1;
      updateMortgagePaymentReviewsAfterSave(
        { localLedgerDatabase, mortgageReconciliationService, runtimeState }, sampleHousehold.id, "The account",
      );
      return account;
    });
  });

  ipcMain.handle("account:getHistorySummary", (event, accountId: unknown) => {
    assertTrustedRenderer(event);
    return accountLifecycleService.getHistorySummary(
      parseNonEmptyString(accountId, "accountId")
    );
  });

  ipcMain.handle("account:update", (event, input: unknown): Promise<Account> => {
    assertTrustedRenderer(event);
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
      throw new Error("Account details must be an object.");
    }
    const record = input as Record<string, unknown>;
    const validated: AccountUpdateInput = {
      accountId: parseNonEmptyString(record.accountId, "accountId"),
      ...normalizeAccountInput(record),
    };
    assertCurrencyAvailable(validated.currencyCode);
    return ledgerOperationCoordinator.runExclusive(() => {
      preserveMortgagePaymentReviewsBeforeChange(
        { localLedgerDatabase, mortgageReconciliationService, runtimeState }, sampleHousehold.id,
      );
      const account = accountLifecycleService.updateAccount(validated);
      const runtimeMetadata = localLedgerDatabase.loadRuntimeMetadata();
      if (runtimeMetadata !== null) applyRuntimeLedgerSnapshot(runtimeMetadata);
      runtimeState.ledgerGeneration += 1;
      updateMortgagePaymentReviewsAfterSave(
        { localLedgerDatabase, mortgageReconciliationService, runtimeState }, sampleHousehold.id, "The account",
      );
      return account;
    });
  });

  ipcMain.handle("account:archive", (event, accountId: unknown): Promise<Account> => {
    assertTrustedRenderer(event);
    const validatedAccountId = parseNonEmptyString(accountId, "accountId");
    return ledgerOperationCoordinator.runExclusive(() => {
      preserveMortgagePaymentReviewsBeforeChange(
        { localLedgerDatabase, mortgageReconciliationService, runtimeState }, sampleHousehold.id,
      );
      const account = accountLifecycleService.archiveAccount(
        validatedAccountId,
        new Date().toISOString()
      );
      const runtimeMetadata = localLedgerDatabase.loadRuntimeMetadata();
      if (runtimeMetadata !== null) applyRuntimeLedgerSnapshot(runtimeMetadata);
      runtimeState.ledgerGeneration += 1;
      updateMortgagePaymentReviewsAfterSave(
        { localLedgerDatabase, mortgageReconciliationService, runtimeState }, sampleHousehold.id, "The account archive",
      );
      return account;
    });
  });

  ipcMain.handle("account:restore", (event, accountId: unknown): Promise<Account> => {
    assertTrustedRenderer(event);
    const validatedAccountId = parseNonEmptyString(accountId, "accountId");
    return ledgerOperationCoordinator.runExclusive(() => {
      preserveMortgagePaymentReviewsBeforeChange(
        { localLedgerDatabase, mortgageReconciliationService, runtimeState }, sampleHousehold.id,
      );
      const account = accountLifecycleService.restoreAccount(validatedAccountId);
      const runtimeMetadata = localLedgerDatabase.loadRuntimeMetadata();
      if (runtimeMetadata !== null) applyRuntimeLedgerSnapshot(runtimeMetadata);
      runtimeState.ledgerGeneration += 1;
      updateMortgagePaymentReviewsAfterSave(
        { localLedgerDatabase, mortgageReconciliationService, runtimeState }, sampleHousehold.id, "The account restore",
      );
      return account;
    });
  });

  ipcMain.handle("setup:isRequired", (event): boolean => {
    assertTrustedRenderer(event);
    return !localLedgerDatabase.hasHousehold();
  });

  ipcMain.handle("setup:create", (event, input: unknown): void => {
    assertTrustedRenderer(event);
    const setupInput = normalizeHouseholdSetupInput(input);
    assertCurrencyAvailable(setupInput.currencyCode);
    localLedgerDatabase.createInitialHouseholdAndAccount(setupInput);
    const runtimeMetadata = localLedgerDatabase.loadRuntimeMetadata();
    if (runtimeMetadata !== null) applyRuntimeLedgerSnapshot(runtimeMetadata);
    runtimeState.ledgerGeneration += 1;
  });
}
