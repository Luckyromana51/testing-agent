import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { runBenchmark } from "../src/benchmark/index.js";

/*
 * The known-bug test site (Lucky, December 2026), on every push: the tool must find every planted
 * bug and raise no false alarm on the trap pages. A change that loses a bug or adds a false alarm
 * fails here.
 */
describe("known-bug test site", () => {
  it("finds every planted bug and raises no false alarm", async () => {
    const { card } = await runBenchmark();
    assert.deepEqual(card.missed, [], `missed: ${card.missed.join("; ")}`);
    assert.deepEqual(card.falseAlarms, [], `false alarms: ${card.falseAlarms.map((x) => `${x.trap} -> ${x.finding}`).join("; ")}`);
    assert.equal(card.found.length, card.planted);
  });
});
