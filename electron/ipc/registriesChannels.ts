import {
  validateHoldingCorrectionInput,
  validateHoldingRecordInput,
  validateHoldingValuationCorrectionInput,
  validateHoldingValuationInput,
} from "../../src/domain/holdingRecordValidation.js";
import { validateLoanResponsibilityShareUpdate, validatePropertyOwnershipShareUpdate } from "../../src/domain/householdShareValidation.js";
import { validateLoanBalanceInput, validateLoanRecordInput } from "../../src/domain/loanRecordValidation.js";
import {
  validateLoanChangeCorrectionInput,
  validateLoanChangeInput,
} from "../../src/domain/loanChangeEvents.js";
import {
  validatePropertyLabelUpdateInput,
  validatePropertyRecordInput,
  validatePropertyValuationCorrectionInput,
  validatePropertyValuationInput,
} from "../../src/domain/propertyRecordValidation.js";
import type {
  HoldingRecord,
  HoldingValuationInput,
  HoldingValuationSnapshot,
  HoldingWithValuations,
  LoanBalanceInput,
  LoanBalanceSnapshot,
  LoanChangeCorrectionInput,
  LoanChangeHistoryEntry,
  LoanChangeInput,
  LoanChangeRecord,
  LoanRecord,
  LoanWithBalances,
  PropertyRecord,
  PropertyValuationSnapshot,
  PropertyWithValuations,
  SourceOnlyLoanWithBalances,
} from "../../src/domain/types.js";
import {
  preserveMortgagePaymentReviewsBeforeChange,
  type LedgerChannelContext,
} from "./context.js";
import { parseNonEmptyString } from "./validation.js";
import { assertStoredCurrenciesAvailable } from "../../src/shared/currencyReleaseGate.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function registerRegistriesChannels({
  ipcMain,
  assertTrustedRenderer,
  propertyRegistry,
  holdingRegistry,
  loanRegistry,
  localLedgerDatabase,
  mortgageReconciliationService,
  runtimeState,
  sampleHousehold,
  ledgerOperationCoordinator
}: Pick<LedgerChannelContext,
  | "ipcMain"
  | "assertTrustedRenderer"
  | "propertyRegistry"
  | "holdingRegistry"
  | "loanRegistry"
  | "localLedgerDatabase"
  | "mortgageReconciliationService"
  | "runtimeState"
  | "sampleHousehold"
  | "ledgerOperationCoordinator"
>): void {
  function changeLoan<T>(change: () => T): T {
    const context = { localLedgerDatabase, mortgageReconciliationService, runtimeState };
    preserveMortgagePaymentReviewsBeforeChange(context, sampleHousehold.id);
    const previousGeneration = runtimeState.ledgerGeneration;
    try {
      return localLedgerDatabase.runAtomicLedgerWrite(() => {
        const result = change();
        preserveMortgagePaymentReviewsBeforeChange(context, sampleHousehold.id);
        return result;
      });
    } catch (error) {
      runtimeState.ledgerGeneration = previousGeneration;
      throw error;
    }
  }

  ipcMain.handle("propertyRegistry:list", (event): PropertyWithValuations[] => {
    assertTrustedRenderer(event);
    return propertyRegistry.list();
  });

  ipcMain.handle("holdingRegistry:list", (event): HoldingWithValuations[] => {
    assertTrustedRenderer(event);
    return holdingRegistry.list();
  });

  ipcMain.handle("loanRegistry:list", (event): LoanWithBalances[] => {
    assertTrustedRenderer(event);
    return loanRegistry.list();
  });

  ipcMain.handle("loanRegistry:listSourceOnly", (event): SourceOnlyLoanWithBalances[] => {
    assertTrustedRenderer(event);
    return loanRegistry.listSourceOnly();
  });

  ipcMain.handle("loanRegistry:create", (event, input: unknown): Promise<LoanRecord> => {
    assertTrustedRenderer(event);
    const propertyIds = propertyRegistry.list().map((property) => property.id);
    const validated = validateLoanRecordInput(input, propertyIds);
    assertStoredCurrenciesAvailable(validated);
    return ledgerOperationCoordinator.runExclusive(() => changeLoan(() => loanRegistry.create(validated)));
  });

  ipcMain.handle("loanRegistry:updateResponsibilityShare", (event, input: unknown): Promise<LoanRecord> => {
    assertTrustedRenderer(event);
    const validated = validateLoanResponsibilityShareUpdate(input);
    return ledgerOperationCoordinator.runExclusive(() =>
      changeLoan(() => loanRegistry.updateResponsibilityShare(validated)));
  });

  ipcMain.handle(
    "loanRegistry:appendBalance",
    (event, input: unknown): Promise<LoanBalanceSnapshot> => {
      assertTrustedRenderer(event);
      const validated: LoanBalanceInput = validateLoanBalanceInput(input);
      assertStoredCurrenciesAvailable(validated);
      return ledgerOperationCoordinator.runExclusive(() => loanRegistry.appendBalance(validated));
    }
  );

  ipcMain.handle("loanRegistry:listChanges", (event, loanId: unknown): LoanChangeHistoryEntry[] => {
    assertTrustedRenderer(event);
    return loanRegistry.listChanges(parseNonEmptyString(loanId, "loanId"));
  });

  ipcMain.handle(
    "loanRegistry:recordChange",
    (event, input: unknown): Promise<LoanChangeRecord> => {
      assertTrustedRenderer(event);
      const validated: LoanChangeInput = validateLoanChangeInput(input);
      assertStoredCurrenciesAvailable(validated);
      return ledgerOperationCoordinator.runExclusive(() =>
        changeLoan(() => loanRegistry.recordChange(validated)));
    }
  );

  ipcMain.handle(
    "loanRegistry:correctChange",
    (event, input: unknown): Promise<LoanChangeHistoryEntry> => {
      assertTrustedRenderer(event);
    if (!isRecord(input)) {
        throw new Error("Loan change correction request must be an object.");
      }
    const loanId = parseNonEmptyString(input["loanId"], "loanId");
      return ledgerOperationCoordinator.runExclusive(() => {
        const validated: LoanChangeCorrectionInput = validateLoanChangeCorrectionInput(
          input,
          loanRegistry.listChanges(loanId)
        );
        assertStoredCurrenciesAvailable(validated);
        return changeLoan(() => loanRegistry.correctChange(validated));
      });
    }
  );

  ipcMain.handle("holdingRegistry:create", (event, input: unknown): Promise<HoldingRecord> => {
    assertTrustedRenderer(event);
    const validated = validateHoldingRecordInput(input);
    assertStoredCurrenciesAvailable(validated);
    return ledgerOperationCoordinator.runExclusive(() => holdingRegistry.create(validated));
  });

  ipcMain.handle("holdingRegistry:correctHolding", (event, input: unknown): Promise<HoldingRecord> => {
    assertTrustedRenderer(event);
    const validated = validateHoldingCorrectionInput(input);
    assertStoredCurrenciesAvailable(validated);
    return ledgerOperationCoordinator.runExclusive(() => holdingRegistry.correctHolding(validated));
  });

  ipcMain.handle(
    "holdingRegistry:correctValuation",
    (event, input: unknown): Promise<HoldingValuationSnapshot> => {
      assertTrustedRenderer(event);
      const validated = validateHoldingValuationCorrectionInput(input);
      assertStoredCurrenciesAvailable(validated);
      return ledgerOperationCoordinator.runExclusive(() => holdingRegistry.correctValuation(validated));
    }
  );

  ipcMain.handle(
    "holdingRegistry:appendValuation",
    (event, input: unknown): Promise<HoldingValuationSnapshot> => {
      assertTrustedRenderer(event);
      const validated: HoldingValuationInput = validateHoldingValuationInput(input);
      assertStoredCurrenciesAvailable(validated);
      return ledgerOperationCoordinator.runExclusive(() => holdingRegistry.appendValuation(validated));
    }
  );

  ipcMain.handle("propertyRegistry:create", (event, input: unknown): Promise<PropertyRecord> => {
    assertTrustedRenderer(event);
    const validated = validatePropertyRecordInput(input);
    return ledgerOperationCoordinator.runExclusive(() => propertyRegistry.create(validated));
  });

  ipcMain.handle("propertyRegistry:updateOwnershipShare", (event, input: unknown): Promise<PropertyRecord> => {
    assertTrustedRenderer(event);
    const validated = validatePropertyOwnershipShareUpdate(input);
    return ledgerOperationCoordinator.runExclusive(() => propertyRegistry.updateOwnershipShare(validated));
  });

  ipcMain.handle(
    "propertyRegistry:rename",
    (event, input: unknown): Promise<PropertyRecord> => {
      assertTrustedRenderer(event);
      const validated = validatePropertyLabelUpdateInput(input);
      return ledgerOperationCoordinator.runExclusive(() => propertyRegistry.renameProperty(validated));
    }
  );

  ipcMain.handle(
    "propertyRegistry:appendValuation",
    (event, input: unknown): Promise<PropertyValuationSnapshot> => {
      assertTrustedRenderer(event);
      const validated = validatePropertyValuationInput(input);
      assertStoredCurrenciesAvailable(validated);
      return ledgerOperationCoordinator.runExclusive(() => propertyRegistry.appendValuation(validated));
    }
  );

  ipcMain.handle(
    "propertyRegistry:appendCorrection",
    (event, input: unknown): Promise<PropertyValuationSnapshot> => {
      assertTrustedRenderer(event);
      const validated = validatePropertyValuationCorrectionInput(input);
      assertStoredCurrenciesAvailable(validated);
      return ledgerOperationCoordinator.runExclusive(() => propertyRegistry.appendCorrection(validated));
    }
  );
}
