import { execFileSync } from "node:child_process";
import { describeCard, readHistory, runBenchmark, saveScorecard } from "./index.js";

/**
 * npm run benchmark (or, inside Docker: node dist/benchmark/cli.js): tests the known-bug site,
 * prints the scorecard and what changed since the last run, and keeps the history in the data
 * folder. Exits with 1 when a planted bug was missed, a false alarm was raised or a sign-in check failed.
 */
const dataDir = process.env.DATA_DIR ?? "data";
const version = (() => {
  if (process.env.GIT_SHA) return process.env.GIT_SHA.slice(0, 7);
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return undefined;
  }
})();

const history = await readHistory(dataDir);
const { card } = await runBenchmark({ version, log: process.argv.includes("--verbose") ? (m) => console.log(`  ${m}`) : undefined });
console.log(describeCard(card, history));
await saveScorecard(dataDir, card);
process.exit(card.missed.length || card.falseAlarms.length || card.checks?.some((c) => !c.ok) ? 1 : 0);
