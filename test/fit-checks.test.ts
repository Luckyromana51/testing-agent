import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ALL_AGENTS } from "../src/agents/registry.js";
import { checkOutcomes, classifyReason, ranLine } from "../src/outcomes.js";
import { notTestedBox, reportHtml } from "../src/report-html.js";
import { scoreFindings } from "../src/runner/score.js";
import { offByDefaultWhy, onByDefault } from "../src/tools/defaults.js";
import { TOOLS, defaultChoices, fitChoices, toolById } from "../src/tools/index.js";
import { findGame, gameProblems } from "../src/tools/p4-device.js";
import type { ToolStat } from "../src/tools/types.js";
import type { AgentStat, Run } from "../src/types.js";

/* Lucky, December 2026: on a Website the game, watch/TV/car, SMS and server checks were on by default and reported false bugs. */

const tool = (id: string) => {
  const t = toolById(id);
  assert.ok(t, `tool ${id} exists`);
  return t;
};
const on = (id: string, product: Parameters<typeof onByDefault>[1], connections: ("ssh" | "hostinger" | "mcp")[] = []) => onByDefault(tool(id), product, { ready: true, connections });
const CONNECTION_TOOLS = TOOLS.filter((t) => t.needsConnection);

describe("1. every check has the project types it applies to", () => {
  it("every tool and every platform check names its project types, and its defaults are among them", () => {
    for (const t of TOOLS) {
      assert.ok(t.products.length > 0, `${t.id} has project types`);
      for (const p of t.defaultFor ?? []) assert.ok(t.products.includes(p), `${t.id}: on by default for ${p}, which it does not run for`);
    }
    for (const a of ALL_AGENTS) assert.ok(a.products.length > 0, `${a.id} has project types`);
  });

  it("drops a saved tool that does not run for the project's type", () => {
    const fit = fitChoices("website", [{ id: "game-test" }, { id: "maestro" }], []);
    assert.deepEqual(fit.choices.map((c) => c.id), tool("maestro").products.includes("website") ? ["game-test", "maestro"] : ["game-test"]);
    if (!tool("maestro").products.includes("website")) assert.deepEqual(fit.dropped, [tool("maestro").name]);
  });
});

describe("2. Website: checks that do not fit are off by default, and can still be switched on", () => {
  it("leaves the game, device-screen, SMS & WhatsApp and voice-bot checks off for a website", () => {
    for (const id of ["game-test", "device-matrix", "messaging", "voice-bot"]) assert.equal(on(id, "website"), false, id);
    assert.match(offByDefaultWhy(tool("game-test"), "website") ?? "", /does not usually fit/);
  });

  it("keeps them on where they fit: games for a web app, kiosk screens for a shop", () => {
    assert.equal(on("game-test", "webapp"), true);
    assert.equal(on("device-matrix", "ecommerce"), true);
    assert.equal(offByDefaultWhy(tool("game-test"), "webapp"), undefined);
  });

  it("keeps a check the tester switched on", () => {
    const fit = fitChoices("website", [{ id: "game-test" }, { id: "device-matrix" }], []);
    assert.deepEqual(fit.choices.map((c) => c.id), ["game-test", "device-matrix"]);
    assert.deepEqual(fit.dropped, []);
  });

  it("the server's own default set for a website has none of them", async () => {
    const saved = process.env.DEFAULT_TOOLS;
    delete process.env.DEFAULT_TOOLS;
    try {
      const ids = (await defaultChoices("website")).map((c) => c.id);
      for (const id of ["game-test", "device-matrix", "messaging", "voice-bot", ...CONNECTION_TOOLS.map((t) => t.id)]) assert.ok(!ids.includes(id), `${id} is not on by default for a website`);
    } finally {
      if (saved === undefined) delete process.env.DEFAULT_TOOLS;
      else process.env.DEFAULT_TOOLS = saved;
    }
  });
});

describe("3. connection checks run only when that connection is added", () => {
  it("are off without a connection, and on with one", () => {
    for (const id of ["conn-ssh", "k8s", "log-seo", "dr-drill"]) {
      assert.equal(on(id, "website"), false, `${id} without SSH`);
      assert.equal(on(id, "website", ["ssh"]), true, `${id} with SSH`);
      assert.equal(on(id, "website", ["hostinger"]), false, `${id} with only Hostinger`);
      assert.match(offByDefaultWhy(tool(id), "website") ?? "", /an SSH connection/);
    }
    assert.equal(on("conn-hostinger", "website"), false);
    assert.equal(on("conn-hostinger", "website", ["hostinger"]), true);
    assert.match(offByDefaultWhy(tool("conn-hostinger"), "website") ?? "", /a Hostinger connection/);
    const mcpType = tool("conn-mcp").products[0];
    assert.equal(on("conn-mcp", mcpType), false);
    assert.equal(on("conn-mcp", mcpType, ["mcp"]), true);
  });

  it("never turns on a manual or attack check by itself, even with the connection", () => {
    assert.equal(on("db-code", "website", ["ssh"]), false, "database code tests stay a choice");
    assert.equal(on("chaos", "website", ["ssh"]), false, "chaos needs the client's permission");
  });

  it("drops them from a saved list without the connection, and adds them when it is there", () => {
    const saved = [{ id: "conn-ssh" }, { id: "k8s" }, { id: "log-seo" }, { id: "dr-drill" }, { id: "conn-hostinger" }];
    const none = fitChoices("website", saved, []);
    assert.deepEqual(none.choices, []);
    assert.equal(none.dropped.length, 5);

    const ssh = fitChoices("website", [], [{ kind: "ssh", checks: true }]).choices.map((c) => c.id);
    for (const id of ["conn-ssh", "k8s", "log-seo", "dr-drill"]) assert.ok(ssh.includes(id), `${id} added with SSH`);
    assert.ok(!ssh.includes("db-code") && !ssh.includes("chaos") && !ssh.includes("conn-hostinger"));

    assert.deepEqual(fitChoices("website", [], [{ kind: "ssh", checks: false }]).choices, [], "its checks switch off: nothing added");
  });
});

describe("4. the game check runs only on a game", () => {
  it("finds a game by its engine or a large canvas, never by a chart or a small decoration", () => {
    assert.equal(findGame({ engine: null, canvases: [] }), false, "no canvas");
    assert.equal(findGame({ engine: null, canvases: [{ width: 120, height: 80, chart: false }] }), false, "small decorative canvas");
    assert.equal(findGame({ engine: null, canvases: [{ width: 800, height: 400, chart: true }] }), false, "a chart");
    assert.equal(findGame({ engine: null, canvases: [{ width: 960, height: 540, chart: false }] }), true, "a large canvas");
    assert.equal(findGame({ engine: "Phaser", canvases: [] }), true, "a game engine");
  });

  it("never reports 'No game canvas found' as a bug", () => {
    assert.deepEqual(gameProblems({ hasCanvas: false, fps: 0, webglLost: false, jsErrors: 0 }), []);
  });
});

describe("5. a check that does not fit says Not applicable: no bug, no score", () => {
  it("classifies the tools' reasons as not applicable", () => {
    for (const why of [
      "Not applicable: no <canvas> game was found on the page, so the game check did not run.",
      "Not applicable: the page has only a small or chart canvas, not a game, so the game check did not run.",
      "Not applicable: a company website is not made for watches, TVs, cars, kiosks or IoT panels. To test them anyway, pick the devices in this tool's options.",
      "Not applicable: no audio, video or live call was found on the 5 pages checked.",
    ])
      assert.equal(classifyReason(why), "not-applicable", why);
  });

  it("keeps a not-applicable check out of the score and out of 'incomplete'", () => {
    const stat = (id: string, extra: Partial<AgentStat> = {}): AgentStat => ({ id, name: id, findings: 0, ms: 1, errors: 0, category: "performance", runs: 1, ...extra });
    const s = scoreFindings([], 1, ["performance"], [stat("web.speed"), stat("tool.game-test", { untested: "Not applicable: no <canvas> game was found on the page, so the game check did not run." })]);
    assert.equal(s.scores.performance, 100);
    assert.equal(s.incomplete, undefined, "the score is not partial");
    const broken = scoreFindings([], 1, ["performance"], [stat("web.speed"), stat("tool.lighthouse", { untested: "Lighthouse stopped with an error" })]);
    assert.deepEqual(broken.incomplete, ["tool.lighthouse: Lighthouse stopped with an error"], "a check that should have run still makes it partial");
  });
});

describe("6. the report says how many checks ran and how many were skipped", () => {
  const tools: ToolStat[] = [
    { id: "lighthouse", name: "Lighthouse", status: "done", ms: 1, findings: 2 },
    { id: "zap", name: "OWASP ZAP", status: "done", ms: 1, findings: 0 },
    { id: "game-test", name: "HTML5 game check", status: "untested", ms: 1, findings: 0, untested: "Not applicable: no <canvas> game was found on the page, so the game check did not run." },
    { id: "device-matrix", name: "Wear / TV / Auto / kiosk / IoT", status: "untested", ms: 1, findings: 0, untested: "Not applicable: a company website is not made for watches, TVs, cars, kiosks or IoT panels." },
  ];
  const run: Run = {
    id: "run-fit",
    projectId: "p1",
    url: "https://site.test/",
    status: "done",
    createdAt: "2026-12-02T00:00:00Z",
    progress: [],
    result: { startUrl: "https://site.test/", startedAt: "", finishedAt: "", pages: [{ url: "https://site.test/", status: 200, title: "", loadMs: 1 }], findings: [], scores: { performance: 100 }, overallScore: 100, tools },
  };

  it("counts ran and not-applicable checks", () => {
    const { counts } = checkOutcomes(run.result!);
    assert.equal(ranLine(counts), "2 checks ran, 2 skipped (not applicable)");
    assert.equal(ranLine({ ...counts, "could-not-test": 1, "not-connected": 3 }), "2 checks ran, 2 skipped (not applicable), 1 could not test, 3 not connected (optional)");
  });

  it("shows the line in the report, with the skipped checks named and no bug for them", () => {
    assert.match(notTestedBox(run.result!), /2 checks ran, 2 skipped \(not applicable\)/);
    const html = reportHtml(run, "Site", "GLV");
    assert.match(html, /2 checks ran, 2 skipped \(not applicable\)/);
    assert.match(html, /Not applicable \(2\): HTML5 game check, Wear \/ TV \/ Auto \/ kiosk \/ IoT/);
    assert.doesNotMatch(html, /No game canvas found/);
    assert.doesNotMatch(html, /overall score out of 100 \(partial\)/);
  });
});
