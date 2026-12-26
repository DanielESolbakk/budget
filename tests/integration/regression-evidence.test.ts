import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";

const workflow = readFileSync(".github/workflows/ci.yml", "utf8");
const script = workflow.split("name: Enforce bug fix and testing policy")[1]
  ?.match(/^ {10}script: \|\r?\n((?:^ {12}[^\r\n]*\r?\n|\r?\n)+)/m)?.[1];
const template = readFileSync(".github/PULL_REQUEST_TEMPLATE/default.md", "utf8")
  .replace("issue: #", "issue: #42")
  .replace("[ ] npm run test:integration", "[x] npm run test:integration");
const placeholder = "(leave blank if not a bug fix)";
const complete = template
  .replace(placeholder, "`tests/integration/import.test.ts`")
  .replace(placeholder, "A second import doubled the balance.")
  .replace(placeholder, "Checks the balance after importing the same file twice.");

async function validate(body: string, type = "bug fix", labels: string[] = []) {
  if (!script) throw new Error("Missing CI testing policy script");
  const pr = { number: 7, body: body.replace(`[ ] ${type}`, `[x] ${type}`), labels: labels.map(name => ({ name })) };
  const core = { setFailed: vi.fn() };
  await runInNewContext(`(async () => {${script}})()`, {
    core,
    context: { repo: {}, payload: { pull_request: pr } },
    github: {
      rest: {
        pulls: { get: async () => ({ data: pr }) },
        issues: { get: async () => ({ data: { labels: ["enabler"] } }) },
      },
      paginate: async () => [{ filename: "tests/integration/import.test.ts" }],
    },
  });
  return core.setFailed;
}

it.each([
  ["unchanged template", template, "file"],
  ["missing field", complete.replace(/What failed before.*$/m, ""), "failed before"],
  ["placeholder answer", complete.replace(/: Checks .*/, ": TBD"), "recurrence"],
  ["no test path", complete.replace(/`tests.*?`/, "all tests"), "file"],
])("rejects %s for a bug fix", async (_, body, reason) => {
  expect(await validate(body)).toHaveBeenCalledWith(expect.stringContaining(reason));
});

it("requires evidence for a bug label even when the change type is refactor", async () => {
  expect(await validate(template, "refactor", ["bug"])).toHaveBeenCalledWith(expect.stringContaining("file"));
});

it("accepts complete evidence and leaves non-bug changes exempt", async () => {
  expect(await validate(complete)).not.toHaveBeenCalled();
  expect(await validate(template, "feature")).not.toHaveBeenCalled();
});
