import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { parseHumanList, type HumanList } from "../human-compare.js";
import { describeCard, readHistory, runRepeated, saveScorecard } from "./index.js";

/**
 * npm run benchmark (or, inside Docker: node dist/benchmark/cli.js): tests the known-bug site,
 * prints the scorecard and what changed since the last run, and keeps the history in the data
 * folder. Exits with 1 when a planted bug was missed, a false alarm was raised or a check failed.
 *
 * Round 9 options:
 *   --repeat 3              run it 3 times on fresh copies of the site and list the flaky checks
 *                           (anything that changed between runs); also BENCHMARK_REPEAT=3
 *   --human list.txt        compare with a human tester's bug list for this release (one bug per
 *                           line, with its page), instead of GLV's built-in hand-test list
 *   --tester "Name"         the human tester's name for that list
 *   --verbose               print each step
 */
const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const repeat = Math.min(10, Math.max(1, Number(arg("--repeat") ?? process.env.BENCHMARK_REPEAT ?? 1) || 1));
const humanFile = arg("--human");
const human: HumanList | undefined = humanFile ? { tester: arg("--tester") ?? "Human tester", at: new Date().toISOString(), bugs: parseHumanList(readFileSync(humanFile, "utf8")) } : undefined;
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
const card = await runRepeated(repeat, { version, ...(human ? { human } : {}), log: process.argv.includes("--verbose") ? (m) => console.log(`  ${m}`) : undefined });
console.log(describeCard(card, history));
await saveScorecard(dataDir, card);
process.exit(card.missed.length || card.falseAlarms.length || card.checks?.some((c) => !c.ok) ? 1 : 0);
