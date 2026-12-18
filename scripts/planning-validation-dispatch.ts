export async function dispatchPlanningValidation(
  issueNumbers: number[],
  token: string,
  request: typeof fetch = fetch
): Promise<{ runId: number | null }> {
  if (
    issueNumbers.length === 0 ||
    issueNumbers.length > 100 ||
    issueNumbers.some((number) => !Number.isSafeInteger(number) || number <= 0)
  ) {
    throw new Error("Provide between 1 and 100 positive issue numbers");
  }
  if (!token.trim()) {
    throw new Error("A GitHub Actions token is required");
  }

  let response: Response;
  try {
    response = await request(
      "https://api.github.com/repos/DanielESolbakk/budget/actions/workflows/planning-validation.yml/dispatches",
      {
        method: "POST",
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "X-GitHub-Api-Version": "2026-03-10"
        },
        body: JSON.stringify({
          ref: "main",
          inputs: {
            issue_numbers: issueNumbers.join(","),
            all_open_planning: "false",
            dry_run: "false"
          }
        }),
        redirect: "error"
      }
    );
  } catch {
    throw new Error("Dispatch outcome is unknown. Check workflow runs before retrying.");
  }
  if (response.status >= 500) {
    throw new Error(`GitHub returned HTTP ${response.status}; dispatch outcome is unknown. Check workflow runs before retrying.`);
  }
  if (!response.ok) {
    throw new Error(`GitHub rejected planning validation dispatch (HTTP ${response.status})`);
  }
  if (response.status === 204) {
    return { runId: null };
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new Error("Dispatch was accepted but its run identity is unreadable. Check workflow runs before retrying.");
  }
  if (
    typeof payload !== "object" || payload === null ||
    !("workflow_run_id" in payload) ||
    typeof payload.workflow_run_id !== "number" ||
    !Number.isSafeInteger(payload.workflow_run_id) || payload.workflow_run_id <= 0
  ) {
    throw new Error("Dispatch was accepted but its run identity is missing. Check workflow runs before retrying.");
  }
  return { runId: payload.workflow_run_id };
}
