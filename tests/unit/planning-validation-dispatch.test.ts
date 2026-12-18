import { describe, expect, it, vi } from "vitest";
import { dispatchPlanningValidation } from "../../scripts/planning-validation-dispatch";

describe("planning validation dispatch", () => {
  it("sends the selected issues to the repository's planning workflow", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));

    await expect(dispatchPlanningValidation([677, 678], "synthetic-token", request))
      .resolves.toEqual({ runId: null });

    expect(request).toHaveBeenCalledExactlyOnceWith(
      "https://api.github.com/repos/DanielESolbakk/budget/actions/workflows/planning-validation.yml/dispatches",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({ Authorization: "Bearer synthetic-token" }),
        body: JSON.stringify({
          ref: "main",
          inputs: { issue_numbers: "677,678", all_open_planning: "false", dry_run: "false" }
        })
      })
    );
  });

  it("rejects invalid issue numbers without making a request", async () => {
    const request = vi.fn<typeof fetch>();

    await expect(dispatchPlanningValidation([1, 0], "synthetic-token", request)).rejects.toThrow();
    await expect(dispatchPlanningValidation([], "synthetic-token", request)).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });

  it("accepts 100 issue numbers and rejects 101 without a second request", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));
    const issues = Array.from({ length: 100 }, (_, index) => index + 1);

    await expect(dispatchPlanningValidation(issues, "synthetic-token", request))
      .resolves.toEqual({ runId: null });
    await expect(dispatchPlanningValidation([...issues, 101], "synthetic-token", request))
      .rejects.toThrow();
    expect(request).toHaveBeenCalledOnce();
  });

  it("reports a rejected dispatch without exposing the token", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(
      new Response("synthetic-token", { status: 403 })
    );

    await expect(dispatchPlanningValidation([677], "synthetic-token", request))
      .rejects.toThrow("GitHub rejected planning validation dispatch (HTTP 403)");
  });

  it("reports uncertain network outcomes without retrying", async () => {
    const request = vi.fn<typeof fetch>().mockRejectedValue(new Error("network failure"));

    await expect(dispatchPlanningValidation([677], "synthetic-token", request))
      .rejects.toThrow("Check workflow runs before retrying");
    expect(request).toHaveBeenCalledOnce();
  });

  it("treats a GitHub server error as an uncertain dispatch without retrying", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 503 }));

    await expect(dispatchPlanningValidation([677], "synthetic-token", request))
      .rejects.toThrow("Check workflow runs before retrying");
    expect(request).toHaveBeenCalledOnce();
  });

  it("returns GitHub's run identity to avoid confusing concurrent dispatches", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({ workflow_run_id: 12345, run_url: "https://api.github.com/example", html_url: "https://github.com/example" })
    );

    await expect(dispatchPlanningValidation([677], "synthetic-token", request))
      .resolves.toEqual({ runId: 12345 });
    expect(request.mock.calls[0]?.[1]?.headers).toEqual(expect.objectContaining({
      "X-GitHub-Api-Version": "2026-03-10"
    }));
  });
});
