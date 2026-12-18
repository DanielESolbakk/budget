import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { dispatchPlanningValidation } from "./planning-validation-dispatch";

export function createPlanningValidationServer(
  token: string,
  request: typeof fetch = fetch
): McpServer {
  const server = new McpServer({ name: "budget-planning-validation", version: "1.0.0" });
  server.registerTool(
    "dispatch_planning_validation",
    {
      description: "Start planning validation for selected Budget issues on main. Check the workflow run logs separately for each issue's result.",
      inputSchema: { issueNumbers: z.array(z.number().int().positive().safe()).min(1).max(100) },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true }
    },
    async ({ issueNumbers }) => {
      const { runId } = await dispatchPlanningValidation(issueNumbers, token, request);
      return {
        content: [{
          type: "text",
          text: runId === null
            ? "GitHub accepted the dispatch but returned no run ID. Identify the run carefully; per-issue results are not yet verified."
            : `GitHub accepted the dispatch as run ${runId}. Per-issue results are not yet verified; inspect this run's logs.`
        }]
      };
    }
  );
  return server;
}
