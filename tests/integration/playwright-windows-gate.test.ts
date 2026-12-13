import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const workflow = readFileSync(join(process.cwd(), ".github", "workflows", "ci.yml"), "utf8");
const gate = /^ {2}playwright-windows:\r?\n((?:^ {4}[^\r\n]*\r?\n|\r?\n)+)/m.exec(workflow)?.[1];
const fullRun = {
  CI_SCOPE: "success",
  RUN_CI: "true",
  RUN_FULL: "true",
  SHARD_ONE: "success",
  SHARD_TWO: "success",
};

function runGate(overrides: Partial<typeof fullRun>) {
  const script = gate?.match(/^ {10}script: \|\r?\n((?:^ {12}[^\r\n]*\r?\n|\r?\n)+)/m)?.[1];
  expect(script, "Required Windows check must evaluate shard results").toBeDefined();
  const core = { setFailed: vi.fn(), info: vi.fn() };
  runInNewContext(`(function () {${script}})()`, { core, process: { env: { ...fullRun, ...overrides } } });
  return core.setFailed;
}

describe("required Windows Playwright check", () => {
  it("uses the aggregate job name as the only Windows check in the ruleset", () => {
    const ruleset = JSON.parse(readFileSync(join(process.cwd(), ".github", "branch-protection", "main-ruleset.json"), "utf8"));
    const statusChecks = ruleset.rules.find((rule: { type: string }) => rule.type === "required_status_checks");
    const windowsChecks = statusChecks.parameters.required_status_checks.filter(({ context }: { context: string }) =>
      /windows/i.test(context),
    );
    const publishedName = gate?.match(/^ {4}name: (.+)$/m)?.[1];
    expect(windowsChecks).toEqual([{ context: publishedName }]);
  });

  it("passes when both required shards succeed", () => {
    expect(runGate({})).not.toHaveBeenCalled();
  });

  it.each([
    { SHARD_ONE: "failure" },
    { SHARD_TWO: "cancelled" },
    { SHARD_ONE: "skipped" },
    { SHARD_TWO: "" },
    { CI_SCOPE: "failure", RUN_CI: "", RUN_FULL: "" },
    { RUN_FULL: "" },
    { RUN_CI: "false" },
  ])("fails closed for %j", (overrides) => {
    expect(runGate(overrides)).toHaveBeenCalledOnce();
  });

  it.each(["false", "true"])("allows an intentional scope exclusion (run_ci=%s)", (runCi) => {
    expect(runGate({
      RUN_CI: runCi,
      RUN_FULL: "false",
      SHARD_ONE: "skipped",
      SHARD_TWO: "skipped",
    })).not.toHaveBeenCalled();
  });
});
