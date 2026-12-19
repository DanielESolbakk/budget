import { DatabaseSync } from "node:sqlite";
import {
  isMortgagePaymentGroupReviewRecord,
  type MortgagePaymentGroupReviewRecord,
} from "../../domain/import/mortgagePaymentMatching.js";
import type { LocalLedgerDatabase } from "./localLedgerContracts.js";

type MortgagePaymentGroupReviewRepository = Pick<LocalLedgerDatabase,
  "listMortgagePaymentGroupReviews" | "upsertMortgagePaymentGroupReview"
>;

export function createMortgagePaymentGroupReviewRepository(
  db: DatabaseSync
): MortgagePaymentGroupReviewRepository {
  function listMortgagePaymentGroupReviews(householdId: string): MortgagePaymentGroupReviewRecord[] {
    return db.prepare(`
      SELECT review_json FROM mortgage_payment_group_reviews
      WHERE household_id = ?
      ORDER BY account_id, review_id
    `).all(householdId).map((row) => {
      const review: unknown = JSON.parse(String(row["review_json"]));
      if (!isMortgagePaymentGroupReviewRecord(review) || review.householdId !== householdId) {
        throw new Error("Stored mortgage payment group review is invalid.");
      }
      return review;
    });
  }

  function upsertMortgagePaymentGroupReview(review: MortgagePaymentGroupReviewRecord): void {
    if (!isMortgagePaymentGroupReviewRecord(review)) {
      throw new Error("Mortgage payment group review is invalid.");
    }
    const account = db.prepare(`
      SELECT 1 FROM accounts WHERE id = ? AND household_id = ?
    `).get(review.accountId, review.householdId);
    if (account === undefined) throw new Error("Mortgage payment group account is not in this household.");
    const reviewJson = JSON.stringify(review);
    const existing = db.prepare(`
      SELECT review_json FROM mortgage_payment_group_reviews
      WHERE household_id = ? AND account_id = ? AND review_id = ?
    `).get(review.householdId, review.accountId, review.reviewId) as { review_json: string } | undefined;
    if (existing?.review_json === reviewJson) return;
    db.prepare(`
      INSERT INTO mortgage_payment_group_reviews (household_id, account_id, review_id, review_json)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(household_id, account_id, review_id)
      DO UPDATE SET review_json = excluded.review_json
    `).run(review.householdId, review.accountId, review.reviewId, reviewJson);
  }

  return { listMortgagePaymentGroupReviews, upsertMortgagePaymentGroupReview };
}
