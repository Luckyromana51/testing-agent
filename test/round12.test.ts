import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { chromium, type Browser } from "playwright";
import { keyboardAgent } from "../src/agents/web/a11y.js";
import { coverAgent } from "../src/agents/web/ui.js";
import type { Finding } from "../src/types.js";

/**
 * Round 12 (Lucky, 18 December 2026): the fix list from two runs on GLV's demo gallery
 * (demo.glvinfotechsolutions.com/software and /mobile/apps?os=ios): a gallery of separate
 * microsites, many of them full-screen WebGL scenes.
 */

const PHONE = { width: 390, height: 844 };
const words = (n: number) => Array.from({ length: n }, (_, i) => ["gallery", "demo", "scene", "watch", "studio", "drag"][i % 6]).join(" ");

/** A 3D showcase page as the demo gallery builds them: full-screen canvases, an app box, a side rail. */
const GALLERY_3D = `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>Live 3D watch</title>
<style>body{margin:0;font:16px system-ui} #cv,#gl{position:fixed;inset:0;width:100vw;height:100vh} #app{position:fixed;inset:0;overflow:auto}
#stage{position:fixed;inset:0;pointer-events:none} #rail{position:fixed;left:0;top:0;bottom:0;width:72px;background:#111}
#rail button{display:block;width:60px;height:40px;margin:6px} main{position:relative;padding:24px 24px 24px 90px;color:#fff}</style></head>
<body><canvas id="cv"></canvas><canvas id="gl"></canvas><div id="stage"></div>
<div id="app"><main><h1>Live 3D watch</h1><p>Drag to turn it. ${words(40)}</p><p><button>Gold</button> <button>Steel</button></p></main>
<section id="studio"><p>${words(20)}</p></section></div>
<aside id="rail"><button>Front</button><button>Side</button><button>Back</button></aside></body></html>`;

/**
 * The real case Lucky asked to keep: a gallery bar that stays on screen covers buttons that get
 * focus (Chrome scrolls a focused button just into view at the bottom, under the bar).
 */
const STICKY_HEADER = `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>Gallery</title>
<style>body{margin:0;font:16px system-ui} header{position:sticky;top:0;height:80px;background:#123;color:#fff} footer{position:fixed;bottom:0;left:0;right:0;height:120px;background:#123;color:#fff} .row{height:60px}</style></head>
<body><header>All demos · Websites · Software · Mobile</header><footer>Compare demos</footer><main><h1>Gallery</h1>${Array.from({ length: 30 }, (_, i) => `<div class="row"><button>Open demo ${i + 1}</button></div>`).join("")}</main></body></html>`;

/** A sign-up screen with no role that hides the page's text: still a pop-up. */
const OPAQUE_POPUP = `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>Popup</title></head>
<body><main><h1>Popup</h1><p>${words(40)}</p></main><div style="position:fixed;inset:0;background:#fff;z-index:9"><h2>Subscribe to our newsletter</h2><p>Get 10% off.</p></div></body></html>`;

/** A real dialog over a dimmed backdrop. */
const MODAL = `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>Modal</title></head>
<body><main><h1>Modal</h1><p>${words(40)}</p></main><div class="backdrop" style="position:fixed;inset:0;background:rgba(0,0,0,.6)"><div role="dialog" aria-modal="true" style="background:#fff;margin:20vh 5vw;padding:20px"><h2>Join us</h2><button>Close</button></div></div></body></html>`;

describe("round 12: covering checks count only real pop-ups and bars (Lucky 7)", () => {
  let browser: Browser;
  before(async () => {
    browser = await chromium.launch();
  });
  after(async () => {
    await browser.close();
  });
  const run = async (html: string, agent: typeof coverAgent) => {
    const page = await browser.newPage({ viewport: PHONE });
    try {
      await page.setContent(html);
      return (await agent.run({ page, url: "https://demo.test/page" } as never)) as Finding[];
    } finally {
      await page.close();
    }
  };

  it("a full-screen 3D canvas, an app box and a side rail are not pop-ups or bars", async () => {
    const found = await run(GALLERY_3D, coverAgent);
    assert.deepEqual(found.map((f) => `${f.rule}: ${f.evidence}`), []);
  });

  it("a sign-up screen that hides the text, and a dialog on a backdrop, are pop-ups", async () => {
    assert.ok((await run(OPAQUE_POPUP, coverAgent)).some((f) => f.rule === "ui:intrusive-popup"));
    assert.ok((await run(MODAL, coverAgent)).some((f) => f.rule === "ui:intrusive-popup"));
  });

  it("focused buttons under a canvas, an app box or a side rail are not 'hidden behind a fixed bar'", async () => {
    const found = await run(GALLERY_3D, keyboardAgent);
    assert.equal(found.filter((f) => f.rule === "a11y:focus-obscured").length, 0, found.map((f) => `${f.rule}: ${f.evidence}`).join("\n"));
  });

  it("keeps the real case: a sticky gallery header covers focused buttons", async () => {
    const found = await run(STICKY_HEADER, keyboardAgent);
    const hit = found.find((f) => f.rule === "a11y:focus-obscured");
    assert.ok(hit, found.map((f) => f.rule).join(", "));
    assert.match(String(hit.evidence), /under footer/);
  });
});

describe("round 12: wrong or weak findings (Lucky 6, 8, 9, 11, 13, 17)", () => {
  const f = (over: Partial<Finding>): Finding => ({ id: Math.random().toString(36).slice(2), category: "performance", severity: "medium", title: "t", detail: "Something is wrong here and it matters to visitors.", pageUrl: "https://demo.test/", rule: "r", ...over });
  const run = (findings: Finding[]) => ({ id: "run-12", projectId: "p1", url: "https://demo.test/", status: "done", createdAt: "2026-12-18T00:00:00Z", progress: [], result: { startUrl: "https://demo.test/", startedAt: "", finishedAt: "", pages: [], findings, scores: { performance: 80 }, overallScore: 80, notes: [] } }) as never;

  it("6: page weight is its own bug, one bug for every heavy page, with the range", async () => {
    const { bugList } = await import("../src/bugs.js");
    const bugs = bugList(run([
      f({ rule: "heavy-page", title: "Page is heavy to download", pageUrl: "https://demo.test/a", evidence: "Downloaded while loading: 4.2 MB in 80 files" }),
      f({ rule: "heavy-page", title: "Page is heavy to download", pageUrl: "https://demo.test/b", evidence: "Downloaded while loading: 9.8 MB in 120 files" }),
      f({ rule: "perf:lcp", severity: "medium", title: "Main content appears after 3.0 s", pageUrl: "https://demo.test/a", measure: { alone: true, median: 3000, values: [2900, 3000, 3100], unit: "ms" } as never }),
    ]));
    const weight = bugs.filter((b) => /heavy/i.test(b.title));
    assert.equal(weight.length, 1, bugs.map((b) => b.title).join(" | "));
    assert.ok(!/\d/.test(weight[0].title), weight[0].title);
    assert.match(weight[0].measured ?? "", /From 4\.2 MB to 9\.8 MB on 2 pages/);
    assert.match(weight[0].expected, /less than 3 MB/);
    assert.ok(!bugs.some((b) => /load slowly/i.test(b.title) && b.parts?.some((p) => /weight/i.test(p.name))), "page weight is not a part of the slow-load bug");
  });

  it("6: a slow page's severity follows the main-content number on its card", async () => {
    const { speedBugSeverity } = await import("../src/bugs.js");
    const lcp = (ms: number, sev: Finding["severity"] = "high") => f({ rule: "perf:lcp", severity: sev, title: `Main content appears after ${ms / 1000} s`, measure: { alone: true, median: ms, values: [ms, ms, ms], unit: "ms" } as never });
    assert.equal(speedBugSeverity({ key: "family:slow-load", severity: "high", items: [lcp(3000)] }), "medium", "3.0 s is Medium, not High");
    assert.equal(speedBugSeverity({ key: "family:slow-load", severity: "high", items: [lcp(4600)] }), "high");
    // A simulated-phone Lighthouse line marked High does not make a 2.9 s page High.
    assert.equal(speedBugSeverity({ key: "family:slow-load", severity: "high", items: [lcp(2900), f({ rule: "lighthouse:perf-tbt", severity: "high", title: "Total Blocking Time is 900 ms" })] }), "medium");
    assert.equal(speedBugSeverity({ key: "family:csp", severity: "high", items: [f({ rule: "no-csp", severity: "high" })] }), "high", "other bugs keep their severity");
  });

  it("8: vibrate, ResizeObserver and deprecation notices are harmless", async () => {
    const { HARMLESS_CONSOLE } = await import("../src/agents/web/signals.js");
    for (const t of ["[Intervention] Blocked call to navigator.vibrate because user hasn't tapped on the frame", "ResizeObserver loop completed with undelivered notifications.", "[Deprecation] SharedArrayBuffer will require cross-origin isolation", "The AudioContext was not allowed to start."])
      assert.ok(HARMLESS_CONSOLE.test(t), t);
    for (const t of ["Uncaught TypeError: Cannot read properties of null (reading 'x')", "Failed to load resource: the server responded with a status of 500"])
      assert.ok(!HARMLESS_CONSOLE.test(t), t);
  });

  it("9: numbers in a title never split one bug into many", async () => {
    const { issueKey } = await import("../src/group.js");
    const a = issueKey(f({ rule: "carbon:x", title: "About 2.90g CO2 per view" }));
    const b = issueKey(f({ rule: "carbon:x", title: "About 3.41g CO2 per view" }));
    assert.equal(a, b);
    const { rangeOf } = await import("../src/bugs.js");
    assert.equal(rangeOf([f({ evidence: "About 2.90 g CO2 per view", pageUrl: "https://demo.test/a" }), f({ evidence: "About 3.41 g CO2 per view", pageUrl: "https://demo.test/b" })]), "From 2.90 g to 3.41 g on 2 pages.");
  });

  it("11: the menu check matches the words and ignores counts", async () => {
    const { menuLabelPattern } = await import("../src/tester/runner.js");
    const re = menuLabelPattern("Software (24)");
    assert.ok(re.test("Software 31"));
    assert.ok(re.test("software"));
    assert.ok(menuLabelPattern("Mobile apps · 12").test("Mobile apps"));
    assert.ok(!re.test("Hardware"));
  });

  it("13: a silent lost enquiry is Medium, or High when the form is the only contact", async () => {
    const { silentLossSeverity } = await import("../src/tester/flows.js");
    assert.equal(silentLossSeverity({ title: "Contact form: no internet" }, { finalText: "Write to us at hello@glv.test" }, false).severity, "medium");
    assert.equal(silentLossSeverity({ title: "Contact form: no internet" }, { finalText: "Send us a message" }, false).severity, "high");
    assert.equal(silentLossSeverity({ title: "Upload tool: server fails" }, { finalText: "" }, true).severity, "medium");
  });

  it("17: every rule the checks can report has a hand-written Should be, and none reads wrong", async () => {
    const { readFileSync, readdirSync, statSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { expectedFor, readsWrong } = await import("../src/bugs.js");
    const files: string[] = [];
    const walk = (d: string) => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else if (p.endsWith(".ts")) files.push(p); } };
    walk("src");
    const rules = new Set<string>();
    for (const file of files) for (const m of readFileSync(file, "utf8").matchAll(/rule:\s*["'`]([a-z0-9][\w:./-]*)["'`]/g)) rules.add(m[1]);
    assert.ok(rules.size > 500, `found ${rules.size} rules`);
    const missing = [...rules].filter((r) => !expectedFor(r, r, "", ""));
    assert.deepEqual(missing, []);
    for (const r of rules) {
      const e = expectedFor(r, r, "", "")!;
      assert.ok(!/no longer has this problem/i.test(e), r);
      assert.ok(!readsWrong(e, "something else entirely"), `${r}: ${e}`);
    }
    // The trailing-slash redirect sentence belongs to its own rule only.
    const redirect = [...rules].filter((r) => /trailing slash redirects/.test(expectedFor(r, r, "", "") ?? ""));
    assert.deepEqual(redirect, ["redirect:trailing-slash"]);
  });

  it("17: made-up lines that read wrong are not shown", async () => {
    const { readsWrong } = await import("../src/bugs.js");
    for (const bad of ["So many cookies that requests does not be refused.", "Main content area is marked is in place.", "Google Analytics 4 is not installed but sends no page view.", "A social media link does not go to the platform's home page, not your profile.", "robots.txt points to a folder anyone cannot open.", "The sign-up form does not set no minimum password length."])
      assert.ok(readsWrong(bad, "x"), bad);
  });
});

describe("round 12: the sort task and the keyboard form task in a real browser (extra 1, Lucky 12)", () => {
  it("chooses another sort order in a <select> and in a custom sort button, with no crash", async () => {
    const { createServer } = await import("node:http");
    const { mkdtemp } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const path = await import("node:path");
    const { runCase } = await import("../src/tester/runner.js");
    const { judge } = await import("../src/tester/flows.js");
    const list = '<ul id="l"><li>Bravo</li><li>Alpha</li><li>Charlie</li></ul><script>function sortList(desc){var l=document.getElementById("l");var a=[].slice.call(l.children).sort(function(x,y){return desc?y.textContent.localeCompare(x.textContent):x.textContent.localeCompare(y.textContent)});a.forEach(function(x){l.appendChild(x)})}</script>';
    const pages: Record<string, string> = {
      "/select": `<label>Sort <select id="s" onchange="sortList(this.value==='z')"><option value="">Featured</option><option value="a">A to Z</option><option value="z">Z to A</option></select></label>${list}`,
      "/custom": `<button id="sb" aria-haspopup="listbox" onclick="document.getElementById('lb').hidden=false">Sort: Featured</button><ul id="lb" role="listbox" hidden><li role="option" aria-selected="true">Featured</li><li role="option" onclick="sortList(false);this.parentNode.hidden=true">A to Z</li></ul>${list}`,
    };
    const server = createServer((req, res) => {
      res.setHeader("content-type", "text/html");
      res.end(`<!doctype html><html lang="en"><head><title>Gallery</title></head><body>${pages[req.url ?? ""] ?? ""}</body></html>`);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const browser = await chromium.launch();
    const dir = await mkdtemp(path.join(tmpdir(), "glv-sort-"));
    try {
      for (const [p, target] of [["/select", "#s"], ["/custom", "#sb"]]) {
        const tc = { id: "s", kind: "filters-sort", title: "Change the sort order", why: "", url: `${base}${p}`, steps: [{ do: "select", target, value: "@next" }, { do: "wait", ms: 300 }], expected: "", severity: "medium", by: "rules" } as never;
        const d = await runCase(tc, { browser, artifactsDir: dir, mode: "none", log: () => {} });
        assert.ok(d.steps.every((s) => s.ok), `${p}: ${d.steps.map((s) => s.error).join(" ")}`);
        assert.equal(d.sortChanged, true, p);
        const v = judge(tc, d);
        assert.equal(v.status, "passed", `${p}: ${v.actual}`);
      }
    } finally {
      await browser.close();
      server.close();
    }
  });

  it("the keyboard task opens a custom \"Not sure\" dropdown and chooses an option", async () => {
    const { keyboardForm } = await import("../src/tester/forms.js");
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      await page.setContent(`<!doctype html><html lang="en"><body><form id="c">
        <label>Name <input name="name"></label>
        <label id="bl">Budget</label>
        <button type="button" id="dd" aria-haspopup="listbox" aria-labelledby="bl dd" onclick="document.getElementById('opts').hidden=!document.getElementById('opts').hidden">Not sure</button>
        <ul id="opts" role="listbox" hidden><li role="option" tabindex="-1">Under 1 lakh</li><li role="option" tabindex="-1">1 to 5 lakh</li></ul>
        <label>Message <textarea name="message"></textarea></label>
        <button type="submit">Send</button></form>
        <script>
          var dd=document.getElementById('dd'), opts=document.getElementById('opts'), i=-1;
          dd.addEventListener('keydown', function(e){
            if(e.key==='ArrowDown'){ e.preventDefault(); opts.hidden=false; i=Math.min(i+1,opts.children.length-1); [].forEach.call(opts.children,function(o,k){o.setAttribute('aria-selected',k===i?'true':'false')}); }
            if(e.key==='Enter' && !opts.hidden && i>=0){ e.preventDefault(); dd.textContent=opts.children[i].textContent; opts.hidden=true; }
          });
          document.getElementById('c').addEventListener('submit', function(e){ e.preventDefault(); });
        </script></body></html>`);
      const report = await keyboardForm(page, "#c", "none" as never);
      assert.ok(report.reached.some((r: string) => /Budget|Not sure/i.test(r)), JSON.stringify(report));
      assert.notEqual(await page.locator("#dd").innerText(), "Not sure", "an option was chosen with the keyboard");
    } finally {
      await browser.close();
    }
  });
});
