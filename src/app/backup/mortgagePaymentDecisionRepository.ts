import { DatabaseSync } from "node:sqlite";
import { beginLedgerWrite, finishLedgerWrite, rollbackLedgerWrite } from "./ledgerWriteTransaction.js";
import {
  assessMortgagePaymentDecisions,
  type MortgagePaymentDecision,
} from "../../domain/import/mortgagePaymentDecisions.js";
import {
  getActiveMortgageHistoricalPaymentDecisions,
  type MortgageHistoricalPaymentDecision,
} from "../../domain/import/mortgageHistoricalPaymentDecisions.js";
import type { LocalLedgerDatabase } from "./localLedgerContracts.js";
import { isMortgagePaymentScopeSetting, type MortgagePaymentScopeSetting } from "../../shared/mortgageCashEvents.js";

type MortgagePaymentDecisionRepository = Pick<LocalLedgerDatabase,
  "listMortgagePaymentScopes" | "saveMortgagePaymentScope" |
  "listMortgagePaymentDecisions" | "appendMortgagePaymentDecision" |
  "listMortgageHistoricalPaymentDecisions" | "appendMortgageHistoricalPaymentDecision"
>;

export function createMortgagePaymentDecisionRepository(db: DatabaseSync): MortgagePaymentDecisionRepository {
  function listMortgagePaymentScopes(householdId: string): MortgagePaymentScopeSetting[] {
    const table = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'mortgage_payment_scopes'").get();
    if (table === undefined) return [];
    return db.prepare("SELECT setting_json FROM mortgage_payment_scopes WHERE household_id = ? ORDER BY loan_id")
      .all(householdId).map((row) => {
        const setting: unknown = JSON.parse(String(row["setting_json"]));
        if (!isMortgagePaymentScopeSetting(setting) || setting.householdId !== householdId) {
          throw new Error("Stored mortgage payment scope is invalid.");
        }
        return setting;
      });
  }

  function saveMortgagePaymentScope(setting: MortgagePaymentScopeSetting, validateCurrent: () => void): void {
    if (!isMortgagePaymentScopeSetting(setting)) throw new Error("Mortgage payment scope is invalid.");
    const nested = beginLedgerWrite(db, "immediate");
    try {
      validateCurrent();
      db.prepare(`
        INSERT INTO mortgage_payment_scopes (loan_id, household_id, setting_json) VALUES (?, ?, ?)
        ON CONFLICT(loan_id) DO UPDATE SET household_id = excluded.household_id, setting_json = excluded.setting_json
      `).run(setting.loanId, setting.householdId, JSON.stringify(setting));
      finishLedgerWrite(db, nested);
    } catch (error) {
      rollbackLedgerWrite(db, nested);
      throw error;
    }
  }

  function listMortgagePaymentDecisions(householdId: string): MortgagePaymentDecision[] {
    const decisions = db.prepare(`
      SELECT decision_json FROM mortgage_payment_decisions
      WHERE household_id = ? ORDER BY sequence
    `).all(householdId).map((row) =>
      JSON.parse((row as { decision_json: string }).decision_json) as MortgagePaymentDecision
    );
    assessMortgagePaymentDecisions(decisions);
    return decisions;
  }

  function appendMortgagePaymentDecision(
    input: Omit<MortgagePaymentDecision, "sequence">,
    validateCurrent: () => void
  ): MortgagePaymentDecision {
    const nested = beginLedgerWrite(db, "immediate");
    try {
      validateCurrent();
      if (input.action === "confirm" &&
          getActiveMortgageHistoricalPaymentDecisions(listMortgageHistoricalPaymentDecisions(input.householdId))
            .some((decision) => decision.transactionId === input.transactionId)) {
        throw new Error("Mortgage payment already has a confirmed association.");
      }
      const version = db.prepare(`
        SELECT 1 FROM mortgage_evidence_versions WHERE id = ? AND loan_id = ? AND household_id = ?
      `).get(input.sourceVersionId, input.loanId, input.householdId);
      const transaction = db.prepare(`
        SELECT 1 FROM transactions WHERE id = ? AND account_id = ? AND household_id = ?
      `).get(input.transactionId, input.accountId, input.householdId);
      const reversalTransaction = input.action === "reverse" && input.reversalTransactionId !== undefined
        ? db.prepare(`
          SELECT 1 FROM transactions WHERE id = ? AND account_id = ? AND household_id = ?
        `).get(input.reversalTransactionId, input.accountId, input.householdId)
        : undefined;
      if (version === undefined || (input.action !== "unlink" && input.action !== "review" && transaction === undefined) ||
          (input.action === "reverse" && reversalTransaction === undefined)) {
        throw new Error("Mortgage payment evidence changed; review it again.");
      }
      const sequenceRow = db.prepare(
        "SELECT COALESCE(MAX(sequence), 0) AS last_sequence FROM mortgage_payment_decisions"
      ).get() as { last_sequence: number };
      const decision = { ...input, sequence: sequenceRow.last_sequence + 1 };
      assessMortgagePaymentDecisions([...listMortgagePaymentDecisions(input.householdId), decision]);
      db.prepare(`
        INSERT INTO mortgage_payment_decisions (sequence, id, household_id, decision_json)
        VALUES (?, ?, ?, ?)
      `).run(decision.sequence, decision.id, decision.householdId, JSON.stringify(decision));
      finishLedgerWrite(db, nested);
      return decision;
    } catch (error) {
      rollbackLedgerWrite(db, nested);
      throw error;
    }
  }

  function listMortgageHistoricalPaymentDecisions(householdId: string): MortgageHistoricalPaymentDecision[] {
    const decisions = db.prepare(`
      SELECT decision_json FROM mortgage_historical_payment_decisions
      WHERE household_id = ? ORDER BY sequence
    `).all(householdId).map((row) =>
      JSON.parse((row as { decision_json: string }).decision_json) as MortgageHistoricalPaymentDecision
    );
    getActiveMortgageHistoricalPaymentDecisions(decisions);
    return decisions;
  }

  function appendMortgageHistoricalPaymentDecision(
    input: Omit<MortgageHistoricalPaymentDecision, "sequence">,
    validateCurrent: () => void
  ): MortgageHistoricalPaymentDecision {
    db.exec("BEGIN IMMEDIATE");
    try {
      validateCurrent();
      const loan = db.prepare(`
        SELECT 1 FROM loan_records WHERE id = ? AND household_id = ?
        UNION ALL
        SELECT 1 FROM source_only_loan_records WHERE id = ? AND household_id = ?
      `).get(input.loanId, input.householdId, input.loanId, input.householdId);
      const transaction = db.prepare(`
        SELECT 1 FROM transactions WHERE id = ? AND account_id = ? AND household_id = ?
      `).get(input.transactionId, input.accountId, input.householdId);
      if (loan === undefined || (input.action !== "unlink" && transaction === undefined)) {
        throw new Error("Historical mortgage payment evidence changed; review it again.");
      }
      if (input.action === "confirm" &&
          assessMortgagePaymentDecisions(listMortgagePaymentDecisions(input.householdId))
            .unavailableTransactionIds.includes(input.transactionId)) {
        throw new Error("Mortgage payment already has a confirmed association.");
      }
      const sequenceRow = db.prepare(
        "SELECT COALESCE(MAX(sequence), 0) AS last_sequence FROM mortgage_historical_payment_decisions"
      ).get() as { last_sequence: number };
      const decision = { ...input, sequence: sequenceRow.last_sequence + 1 };
      getActiveMortgageHistoricalPaymentDecisions([...listMortgageHistoricalPaymentDecisions(input.householdId), decision]);
      db.prepare(`
        INSERT INTO mortgage_historical_payment_decisions (sequence, id, household_id, decision_json)
        VALUES (?, ?, ?, ?)
      `).run(decision.sequence, decision.id, decision.householdId, JSON.stringify(decision));
      db.exec("COMMIT");
      return decision;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  return {
    listMortgagePaymentScopes, saveMortgagePaymentScope,
    listMortgagePaymentDecisions, appendMortgagePaymentDecision,
    listMortgageHistoricalPaymentDecisions, appendMortgageHistoricalPaymentDecision,
  };
}
