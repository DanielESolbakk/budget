import { describe, expect, it, vi } from "vitest";
import { saveAndRefreshLoanChange } from "../../src/renderer/workspaces/loan/LoanChangeHistoryPanel.js";

describe("saving a real-world loan change", () => {
  it("reports a saved change separately when the subsequent history refresh fails", async () => {
    const saved: string[] = [];
    const refreshError = new Error("History unavailable");
    const result = await saveAndRefreshLoanChange(
      async () => {
        saved.push("rate change");
        return "rate change";
      },
      async () => { throw refreshError; }
    );

    expect(saved).toEqual(["rate change"]);
    expect(result).toEqual({ saved: "rate change", refreshFailed: true, refreshError });
  });

  it("propagates a failed save without attempting a history refresh", async () => {
    const refresh = vi.fn(async () => {});
    await expect(saveAndRefreshLoanChange(async () => {
      throw new Error("Save failed");
    }, refresh)).rejects.toThrow("Save failed");
    expect(refresh).not.toHaveBeenCalled();
  });
});
