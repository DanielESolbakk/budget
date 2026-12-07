import { runMortgageAssociationBenchmark } from "../src/tooling/performance/runMortgageAssociationBenchmark.js";

function getTransactionCount(args: readonly string[]): number | undefined {
  const index = args.indexOf("--transactions");
  if (index === -1) return undefined;
  const value = args[index + 1];
  if (value === undefined || !/^\d+$/.test(value)) {
    throw new Error("--transactions must be an integer of at least 10000.");
  }
  const count = Number(value);
  if (!Number.isSafeInteger(count) || count < 10_000) {
    throw new Error("--transactions must be an integer of at least 10000.");
  }
  return count;
}

try {
  const targetAccountTransactionCount = getTransactionCount(process.argv.slice(2));
  const result = await runMortgageAssociationBenchmark({
    ...(targetAccountTransactionCount !== undefined
      ? { targetAccountTransactionCount }
      : {}),
    projectRoot: process.cwd(),
  });
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  console.error("Usage: npm run benchmark:mortgage-association -- [--transactions <count>=10000]");
  process.exitCode = 1;
}
