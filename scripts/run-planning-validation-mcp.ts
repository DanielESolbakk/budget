import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createPlanningValidationServer } from "./planning-validation-mcp";

const token = process.env.BUDGET_GITHUB_ACTIONS_TOKEN;
if (!token?.trim()) {
  throw new Error("Set BUDGET_GITHUB_ACTIONS_TOKEN before starting the planning-validation MCP server");
}

const server = createPlanningValidationServer(token);
await server.connect(new StdioServerTransport());
