import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it, vi } from "vitest";
import { createPlanningValidationServer } from "../../scripts/planning-validation-mcp";

describe("planning validation MCP", () => {
  it("dispatches selected issues and reports acceptance without claiming a passing result", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ workflow_run_id: 12345 }));
    const server = createPlanningValidationServer("synthetic-token", request);
    const client = new Client({ name: "test-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);

    try {
      const tools = await client.listTools();
      expect(tools.tools.map((tool) => tool.name)).toEqual(["dispatch_planning_validation"]);

      const result = await client.callTool({
        name: "dispatch_planning_validation",
        arguments: { issueNumbers: [677, 678] }
      });
      expect(result.isError).not.toBe(true);
      expect(result.content).toEqual([
        expect.objectContaining({
          type: "text",
          text: expect.stringMatching(/run 12345.*not yet verified/)
        })
      ]);
      expect(request).toHaveBeenCalledOnce();
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("rejects malformed inputs through the protocol without dispatching", async () => {
    const request = vi.fn<typeof fetch>();
    const server = createPlanningValidationServer("synthetic-token", request);
    const client = new Client({ name: "test-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);

    try {
      const result = await client.callTool({
        name: "dispatch_planning_validation",
        arguments: { issueNumbers: [0] }
      });
      expect(result.isError).toBe(true);
      expect(request).not.toHaveBeenCalled();
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("starts the real stdio server with its configured tool", async () => {
    const client = new Client({ name: "test-client", version: "1.0.0" });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ["--import", "tsx", "scripts/run-planning-validation-mcp.ts"],
      cwd: process.cwd(),
      env: { ...getDefaultEnvironment(), BUDGET_GITHUB_ACTIONS_TOKEN: "synthetic-token" }
    });

    await client.connect(transport);
    try {
      expect((await client.listTools()).tools.map((tool) => tool.name))
        .toEqual(["dispatch_planning_validation"]);
    } finally {
      await client.close();
    }
  });
});
