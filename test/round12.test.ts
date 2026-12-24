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
    // Rules declared in tables and helpers (add(items, "nav:menu-missing", ...), { "download:wrong-name": {...} }).
    const NOT_RULES = /^(https?|data|blob|about|file|mailto|tel|javascript|chrome|wss?|ftp|urn|node|display|opacity|visibility|og|twitter|no|plan|pkg|appium):|^\d|^chaos:delay$/;
    for (const file of files.filter((x) => /src\/(agents|tools|tester|runner|engines|mobile|seo)\//.test(x)))
      for (const m of readFileSync(file, "utf8").matchAll(/["'`]([a-z0-9]+(?:-[a-z0-9]+)*:[a-z0-9]+(?:[-.][a-z0-9]+)*)["'`]/g)) if (!NOT_RULES.test(m[1])) rules.add(m[1]);
    assert.ok(rules.size > 900, `found ${rules.size} rules`);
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

describe("round 12: scope and counting (Lucky 1 to 5)", () => {
  const f = (over: Partial<Finding>): Finding => ({ id: Math.random().toString(36).slice(2), category: "accessibility", severity: "critical", confidence: "high", title: "t", detail: "d", pageUrl: "https://demo.test/", rule: "r", ...over });

  it("1: scope keeps this page, its direct links, or its path", async () => {
    const { inScope, scopeLabel, scopeKey, pathPrefix } = await import("../src/scope.js");
    const start = "https://demo.test/mobile/apps?os=ios";
    assert.equal(pathPrefix(start), "/mobile/apps");
    assert.equal(inScope("https://demo.test/about", start, "page", 1), false);
    assert.equal(inScope("https://demo.test/about", start, "links", 1), true);
    assert.equal(inScope("https://demo.test/about/team", start, "links", 2), false);
    assert.equal(inScope("https://demo.test/mobile/apps/noor", start, "path", 3), true);
    assert.equal(inScope("https://demo.test/software", start, "path", 1), false);
    assert.equal(inScope("https://demo.test/anything", start, "site", 5), true);
    assert.match(scopeLabel("page", start), /This page only \(\/mobile\/apps\?os=ios\)/);
    assert.equal(scopeLabel("path", start), "Everything under /mobile/apps");
    assert.notEqual(scopeKey("page", start), scopeKey("site", start));
    assert.notEqual(scopeKey("site", "https://demo.test/software"), scopeKey("site", "https://demo.test/mobile/apps"));
  });

  it("2: ?os=ios and ?os=android are views of one page; tracking parameters are not views", async () => {
    const { isVariant, variantKey } = await import("../src/scope.js");
    assert.equal(isVariant("https://demo.test/mobile/apps?os=ios", "https://demo.test/mobile/apps?os=android"), true);
    assert.equal(isVariant("https://demo.test/mobile/apps", "https://demo.test/mobile/apps?os=android"), true);
    assert.equal(isVariant("https://demo.test/a?utm_source=x", "https://demo.test/a"), false);
    assert.equal(isVariant("https://demo.test/a?os=ios", "https://demo.test/b?os=ios"), false);
    assert.equal(variantKey("https://demo.test/a/?os=ios#top"), "https://demo.test/a");
    const { pagesLine } = await import("../src/report-html.js");
    assert.equal(pagesLine([{ url: "a" }, { url: "b" }, { url: "c", variantOf: "b" }]), "2 pages (1 variant)");
  });

  it("4: two Criticals on one deep gallery page do not cap the score; one on the start page does", async () => {
    const { scoreFindings } = await import("../src/runner/score.js");
    const { pageImportance } = await import("../src/scope.js");
    const start = "https://demo.test/";
    const urls = [start, "https://demo.test/software", "https://demo.test/contact", ...Array.from({ length: 17 }, (_, i) => `https://demo.test/gallery/demo-${i}`)];
    const pages = urls.map((url, i) => ({ url, importance: pageImportance(url, start, i === 0 ? 0 : i < 3 ? 1 : 3) }));
    assert.equal(pages[0].importance, 1);
    assert.equal(pages[2].importance, 1, "a contact page is a main task page");
    assert.equal(pages[5].importance, 0.3);
    const deep = [f({ rule: "axe:aria-hidden-focus", pageUrl: "https://demo.test/gallery/demo-4" }), f({ rule: "axe:button-name", pageUrl: "https://demo.test/gallery/demo-4" })];
    const a = scoreFindings(deep, pages.length, ["accessibility", "performance"], [], { pages });
    assert.equal(a.cap, undefined, `no cap: ${a.overallScore}`);
    const b = scoreFindings([f({ rule: "axe:button-name", pageUrl: start })], pages.length, ["accessibility", "performance"], [], { pages });
    assert.ok(b.cap, "a Critical on the start page caps the score");
    // Without page importance (old results) it caps as before.
    assert.ok(scoreFindings(deep, pages.length, ["accessibility", "performance"]).cap);
    // The same bug weighs less on a deep page than on the start page.
    const low = scoreFindings([f({ severity: "medium", pageUrl: "https://demo.test/gallery/demo-4" })], pages.length, ["accessibility"], [], { pages });
    const high = scoreFindings([f({ severity: "medium", pageUrl: start })], pages.length, ["accessibility"], [], { pages });
    assert.ok(low.scores.accessibility! > high.scores.accessibility!);
  });

  it("5: a showcase gets search advice as information, relaxed gallery checks and a higher weight limit", async () => {
    const { applyPurpose, detectPurpose } = await import("../src/scope.js");
    assert.equal(detectPurpose({ startUrl: "https://demo.glvinfotechsolutions.com/software", pages: [] }), "showcase");
    assert.equal(detectPurpose({ startUrl: "https://glv.test/", pages: [], signedIn: true }), "app");
    assert.equal(detectPurpose({ startUrl: "https://glv.test/", pages: [{ url: "a", noindex: false }] }), "marketing");
    assert.equal(detectPurpose({ chosen: "marketing", startUrl: "https://demo.glv.test/", pages: [] }), "marketing");
    const list = [
      f({ category: "seo", severity: "medium", rule: "seo:description-missing" }),
      f({ category: "seo", severity: "low", rule: "geo:no-llms-txt" }),
      f({ category: "functional", severity: "low", rule: "nav:menu-inconsistent" }),
      f({ category: "performance", severity: "medium", rule: "heavy-page", evidence: "Downloaded while loading: 7.2 MB in 90 files" }),
      f({ category: "performance", severity: "high", rule: "heavy-page", evidence: "Downloaded while loading: 14.0 MB in 120 files" }),
      f({ category: "accessibility", severity: "high", rule: "axe:button-name" }),
    ];
    applyPurpose(list, "showcase");
    assert.equal(list.filter((x) => x.category === "seo").every((x) => x.severity === "info"), true);
    assert.equal(list.find((x) => x.rule === "nav:menu-inconsistent")!.severity, "info");
    assert.equal(list.filter((x) => x.rule === "heavy-page").length, 1, "7.2 MB is fine for a showcase, 14 MB is not");
    // Round 12 again (demo /talvora-talent, 13.1 MB): over a showcase's 10 MB it is Low (Medium past 20 MB), never High.
    const heavy = list.find((x) => x.rule === "heavy-page")!;
    assert.equal(heavy.severity, "low");
    assert.match(heavy.detail, /The limit for this site is 10 MB a page/);
    const { bugList } = await import("../src/bugs.js");
    const card = bugList({ id: "r", result: { startUrl: "https://demo.test/", pages: [], findings: [heavy], scores: {}, overallScore: 90 } } as never)[0];
    assert.match(card.expected, /less than 10 MB/);
    assert.doesNotMatch(`${card.expected} ${card.fix} ${card.steps.join(" ")}`, /3 MB/);
    assert.equal(list.find((x) => x.rule === "axe:button-name")!.severity, "high", "accessibility is never relaxed");
    // A noindex page on a marketing site: search advice there is information too.
    const m = [f({ category: "seo", severity: "medium", rule: "seo:description-missing", pageUrl: "https://glv.test/thanks" })];
    applyPurpose(m, "marketing", new Set(["https://glv.test/thanks"]));
    assert.equal(m[0].severity, "info");
    const { scoreFindings } = await import("../src/runner/score.js");
    const s = scoreFindings(list, 3, ["seo", "accessibility", "performance"], [], { purpose: "showcase" });
    assert.equal(s.scores.seo, undefined, "search is not scored on a showcase");
    assert.match(s.notTested?.seo ?? "", /^Not applicable: a showcase/);
  });

  it("3: the score trend joins only tests with the same scope, and New says whether the page is new", async () => {
    const { scoreTrend } = await import("../src/report-html.js");
    const snap = (score: number, scope: string) => ({ runId: String(score), at: "2026-12-1" + score % 10, host: "demo.test", product: "website", bugs: [], score, scope });
    const html = scoreTrend([snap(71, "site|demo.test/software"), snap(55, "site|demo.test/mobile/apps"), snap(70, "site|demo.test/software")], 74, "site|demo.test/software");
    assert.match(html, /70 → 71 → 74/);
    assert.match(html, /1 earlier test of this site with another scope is left out/);
    const { compareHistory } = await import("../src/history.js");
    const bug = (id: string, page: string) => ({ id, key: id, title: id, severity: "medium" as const, rules: [`r@${page}`], pages: [page] });
    const cmp = compareHistory([bug("B-1", "demo.test/new-page"), bug("B-2", "demo.test/old-page")], [{ runId: "e", at: "x", host: "demo.test", product: "website", bugs: [], pages: ["demo.test/old-page"], agents: [] }]);
    assert.ok(cmp!.firstTime.has("B-1"));
    assert.ok(!cmp!.firstTime.has("B-2"));
    assert.equal(cmp!.counts.newPage, 1);
  });
});

describe("round 12: hostile search, 3D views and every control (Lucky 14, 15, 16, extras)", () => {
  const SEARCH_FORM = (to: string) => `<main><h1>Gallery search</h1><form role="search" action="${to}" method="get"><input type="search" name="q" aria-label="Search"><button>Search</button></form></main>`;
  const esc = (x: string) => x.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const GL_PAGE = (good: boolean) => `<main><h1>Watch studio</h1><p>Drag to rotate the model.</p>
    <canvas id="v" width="600" height="400" ${good ? 'tabindex="0" aria-label="3D watch, use the arrow keys to turn it"' : ""}></canvas><p id="msg"></p></main>
    <script>
      var c = document.getElementById("v"), a = 0, gl = c.getContext("webgl");
      ${good ? 'if (!gl) document.getElementById("msg").textContent = "Your browser does not support WebGL, so the 3D watch cannot show.";' : ""}
      function draw() { ${good ? "if (!gl) return;" : ""} gl.clearColor((a % 360) / 360, 0.3, 1 - (a % 360) / 360, 1); gl.clear(gl.COLOR_BUFFER_BIT); }
      draw();
      var down = false, lx = 0;
      c.addEventListener("mousedown", function (e) { down = true; lx = e.clientX; });
      addEventListener("mouseup", function () { down = false; });
      c.addEventListener("mousemove", function (e) { if (down) { a += e.clientX - lx; lx = e.clientX; draw(); } });
      c.addEventListener("wheel", function (e) { e.preventDefault(); a += 40; draw(); }, { passive: false });
      ${good ? 'c.addEventListener("keydown", function (e) { if (e.key.indexOf("Arrow") === 0) { e.preventDefault(); a += 30; draw(); } });' : ""}
    </script>`;
  const CONTROLS = `<main><h1>Apps</h1>
    <div class="filters"><button data-c="all" aria-pressed="true">All</button><button data-c="web" aria-pressed="false">Web</button><button data-c="ios" aria-pressed="false">iOS</button><button>Games</button></div>
    <ul id="cards"><li data-c="web">Shop app</li><li data-c="ios">Watch app</li><li data-c="web">Clinic app</li></ul>
    <button id="save" aria-pressed="false">Save</button>
    <button id="ai">Ask AI assistant</button><div id="panel" hidden><textarea aria-label="Your question"></textarea><div id="log"></div></div></main>
    <script>
      document.querySelectorAll(".filters button[data-c]").forEach(function (b) { b.onclick = function () {
        document.querySelectorAll("#cards li").forEach(function (li) { li.hidden = b.dataset.c !== "all" && li.dataset.c !== b.dataset.c; });
        document.querySelectorAll(".filters button[data-c]").forEach(function (x) { x.setAttribute("aria-pressed", String(x === b)); });
      }; });
      var save = document.getElementById("save"), panel = document.getElementById("panel");
      save.onclick = function () { save.setAttribute("aria-pressed", String(save.getAttribute("aria-pressed") !== "true")); };
      document.getElementById("ai").onclick = function () { panel.hidden = !panel.hidden; };
      panel.querySelector("textarea").addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); document.getElementById("log").textContent = "Assistant: I can help you find the right app demo for your business."; } });
    </script>`;
  let server: import("node:http").Server;
  let base = "";
  let browser: Browser;
  let dir = "";
  before(async () => {
    const { createServer } = await import("node:http");
    const { mkdtemp } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const path = await import("node:path");
    dir = await mkdtemp(path.join(tmpdir(), "glv-r12w3-"));
    server = createServer((req, res) => {
      const u = new URL(req.url ?? "/", "http://x");
      const q = u.searchParams.get("q") ?? "";
      const page: Record<string, string> = {
        "/search-bad": SEARCH_FORM("/results-bad"),
        "/search-good": SEARCH_FORM("/results-good"),
        // The unsafe one: the words go into the page as HTML, and a quote breaks the database query.
        "/results-bad": q.includes("'") ? "<p>Warning: mysqli_query(): You have an error in your SQL syntax; check the manual near ''' at line 1</p>" : `<p>Results for ${q}</p>`,
        "/results-good": `<p>No results for "${esc(q.trim().slice(0, 200))}". Try another word.</p>`,
        "/3d-good": GL_PAGE(true),
        "/3d-mouse": GL_PAGE(false),
        "/controls": CONTROLS,
      };
      res.setHeader("content-type", "text/html; charset=utf-8");
      res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Gallery</title></head><body>${page[u.pathname] ?? "<p>Not found</p>"}</body></html>`);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    browser = await chromium.launch();
  });
  after(async () => {
    await browser.close();
    server.close();
  });
  const run = async (kind: string, url: string, steps: unknown[]) => {
    const { runCase } = await import("../src/tester/runner.js");
    const { judge } = await import("../src/tester/flows.js");
    const tc = { id: kind.replace(/[^a-z]/g, ""), kind, title: kind, why: "", url, steps, expected: "", severity: "medium", by: "rules" } as never;
    const d = await runCase(tc, { browser, artifactsDir: dir, mode: "none", log: () => {} });
    return { d, v: judge(tc, d) };
  };

  it("14: hostile search text: tags as HTML and a database error are found, and confirmed another way", async () => {
    const { d, v } = await run("search-hostile", `${base}/search-bad`, [{ do: "hostile-search", target: "input[name=q]" }]);
    assert.equal(d.hostile?.tries.length, 7);
    assert.ok(d.hostile?.tries.every((t) => t.typed), JSON.stringify(d.hostile?.tries.map((t) => t.error)));
    assert.equal(d.hostile?.reflected, true, "the server's own answer has the tag as HTML");
    assert.equal(d.hostile?.sqlConfirmed, true, "the quote alone brings the error back, plain text does not");
    assert.equal(v.status, "failed");
    assert.equal(v.severity, "high");
    assert.match(v.actual, /real HTML/);
    assert.match(v.actual, /database error/);
    assert.match(d.proof ?? "", /without a browser/);
  });

  it("14: a search that shows odd text safely passes", async () => {
    const { d, v } = await run("search-hostile", `${base}/search-good`, [{ do: "hostile-search", target: "input[name=q]" }]);
    assert.equal(v.status, "passed", v.actual);
    assert.ok(d.hostile?.tries.some((t) => t.echoed), "the typed tag shows as text");
    assert.match(v.actual, /shown as plain text/);
  });

  it("15: a 3D view that only moves with a mouse, and breaks with WebGL off, is found", async () => {
    const { d, v } = await run("canvas-3d", `${base}/3d-mouse`, [{ do: "canvas-3d" }]);
    assert.equal(d.canvas?.found, true);
    assert.equal(d.canvas?.webgl, "webgl");
    assert.equal(d.canvas?.drag, "moved");
    assert.equal(d.canvas?.wheel, "moved");
    assert.equal(d.canvas?.keyboard?.moved, false);
    assert.ok(d.canvas?.fallback?.errors.length, "with WebGL off the page throws");
    assert.equal(v.status, "failed");
    assert.equal(v.severity, "medium");
    assert.match(v.actual, /no keyboard way/);
    assert.match(v.actual, /WebGL turned off/);
    assert.match(v.actual, /depends on the test machine/);
  });

  it("15: a 3D view with a keyboard way and a WebGL-off message passes", async () => {
    const { d, v } = await run("canvas-3d", `${base}/3d-good`, [{ do: "canvas-3d" }]);
    assert.equal(d.canvas?.keyboard?.moved, true, JSON.stringify(d.canvas));
    assert.match(d.canvas?.fallback?.message ?? "", /does not support WebGL/);
    assert.equal(v.status, "passed", v.actual);
  });

  it("extra: every control of a page: a filter that does nothing is found; Save and the assistant work", async () => {
    const { d, v } = await run("page-controls", `${base}/controls`, [{ do: "page-controls" }]);
    const r = d.pageControls!;
    const by = (label: string) => r.tried.find((t) => t.label === label);
    assert.equal(by("Web")?.effect, "changed");
    assert.equal(by("Games")?.effect, "nothing");
    assert.equal(by("Save")?.effect, "changed");
    assert.equal(by("Ask AI assistant")?.effect, "opened");
    assert.match(by("Ask AI assistant")?.note ?? "", /answered/);
    assert.equal(v.status, "failed");
    assert.equal(v.severity, "medium");
    assert.match(v.actual, /"Games"/);
    assert.doesNotMatch(v.actual, /"Save"/);
  });

  it("extra: the explorer sees the canvas and the page's controls, and plans the three tasks", async () => {
    const { COMPONENTS_JS } = await import("../src/tester/discover.js");
    const { planCases } = await import("../src/tester/flows.js");
    const page = await browser.newPage();
    try {
      const seen: Record<string, { kind: string; label: string; selector?: string; meta?: Record<string, unknown> }[]> = {};
      for (const p of ["/3d-good", "/controls", "/search-good"]) {
        await page.goto(`${base}${p}`);
        seen[p] = ((await page.evaluate(COMPONENTS_JS)) as { components: never }).components;
      }
      assert.ok(seen["/3d-good"].some((c) => c.kind === "canvas"));
      assert.ok(seen["/controls"].some((c) => c.kind === "page-controls" && /filter/.test(c.label) && /Save/.test(c.label) && /assistant/.test(c.label)), JSON.stringify(seen["/controls"]));
      const pages = Object.entries(seen).map(([p, components]) => ({ url: `${base}${p}`, title: p, kind: "other", purpose: "", heading: "Gallery", components }));
      const cases = planCases({ site: { startUrl: base, pages, summary: "" }, fileSets: new Map() } as never);
      for (const k of ["canvas-3d", "page-controls", "search-hostile"]) assert.ok(cases.some((c) => c.kind === k), k);
    } finally {
      await page.close();
    }
  });

  it("16: the browser comparison scrolls the page and waits for its pictures before counting", async () => {
    const { SETTLE_JS, VIEW_JS } = await import("../src/agents/web/browsers.js");
    const page = await browser.newPage({ viewport: { width: 1366, height: 900 } });
    try {
      await page.setContent(`<!doctype html><html><body><main style="height:4000px"><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" width="50" height="50"></main>
        <script>addEventListener("scroll", function () { if (scrollY > 1500 && !window.done) { window.done = 1; for (var i = 0; i < 10; i++) { var m = document.createElement("img"); m.width = 40; m.height = 40; m.src = "data:image/gif;base64,R0lGODlhAQABAAAAACw="; document.querySelector("main").appendChild(m); } } });</script></body></html>`);
      const before = (await page.evaluate(VIEW_JS)) as { counts: Record<string, number> };
      await page.evaluate(SETTLE_JS);
      const after = (await page.evaluate(VIEW_JS)) as { counts: Record<string, number> };
      assert.equal(before.counts.images, 1);
      assert.equal(after.counts.images, 11);
    } finally {
      await page.close();
    }
  });
});

describe("round 12: the main report stays about 10 pages (Lucky 18)", () => {
  it("a run with 95 bugs, 35 manual checks and 60 tasks prints in about 10 pages, with the rest in the appendix", async () => {
    const { mkdtemp } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const path = await import("node:path");
    const { reportHtml, reportPdf, appendixHtml } = await import("../src/report-html.js");
    const dir = await mkdtemp(path.join(tmpdir(), "glv-budget-"));
    const b = await chromium.launch();
    try {
      const p = await b.newPage({ viewport: { width: 1366, height: 900 } });
      await p.setContent("<body style='background:linear-gradient(#36c,#c63);height:900px'><h1 style='color:#fff;font:60px sans-serif;padding:80px'>Gallery demo</h1></body>");
      await p.screenshot({ path: path.join(dir, "shot.jpg"), type: "jpeg", quality: 60 });
    } finally {
      await b.close();
    }
    const cats = ["accessibility", "seo", "performance", "security", "functional", "ux", "content"] as const;
    const sevs = ["critical", "high", "high", "medium", "medium", "medium", "low", "low", "low", "low"] as const;
    const findings: Finding[] = Array.from({ length: 95 }, (_, i) => ({
      id: `f${i}`, category: cats[i % cats.length], severity: sevs[i % sevs.length], title: `Problem number ${i} with a longer title about what is wrong on this page`,
      detail: "Something is wrong here and it matters to visitors. ".repeat(3), pageUrl: `https://demo.test/p${i % 30}`, rule: `rule-${i}`,
      evidence: "Line one\nLine two\nLine three", screenshot: "shot.jpg", confirmedBy: "Seen again on a fresh copy", confidence: "high",
      steps: ["Open the page", "Scroll to the footer", "Look at the button"], expected: "It works.", actual: "It does not work.",
    }));
    const manual = Array.from({ length: 35 }, (_, i) => ({ title: `Check this thing ${i}`, kind: "not-confirmed" as const, why: "A second check did not confirm it. ".repeat(2), pageUrl: `https://demo.test/m${i}`, steps: ["Open the page", "Do the thing", "Check that it works."], severity: (i % 3 ? "medium" : "high") as never, rule: `m-${i}`, screenshot: "shot.jpg", evidence: ["The test saw this"] }));
    const tasks = Array.from({ length: 60 }, (_, i) => ({ title: `Task number ${i}: do something a visitor does on the page`, status: (i % 5 === 0 ? "failed" : i % 7 === 0 ? "blocked" : "passed") as never, checked: "Checked that it works, step by step.", screenshot: "shot.jpg", steps: 4 }));
    const run = {
      id: "run-m", projectId: "p", url: "https://demo.test/", status: "done", createdAt: "2026-12-18T00:00:00Z", finishedAt: "2026-12-18T01:00:00Z", progress: [],
      result: { startUrl: "https://demo.test/", startedAt: "", finishedAt: "", pages: Array.from({ length: 30 }, (_, i) => ({ url: `https://demo.test/p${i}`, status: 200, title: "", loadMs: 1 })), findings, scores: { accessibility: 60, seo: 70, performance: 50, security: 80, functional: 70 }, overallScore: 66, manual, tools: [{ id: "ai-tester", name: "AI tester", status: "done", findings: 0, summary: [], tasks }] },
    } as never;
    const html = reportHtml(run, "Demo gallery", "GLV", { artifactsDir: dir });
    const pages = ((await reportPdf(html)).toString("latin1").match(/\/Type\s*\/Page[^s]/g) ?? []).length;
    assert.ok(pages <= 12, `the main report printed in ${pages} pages`);
    // Every task is still named; the 3 most serious manual checks are cards, the rest one line or counted.
    for (let i = 0; i < 60; i++) assert.ok(html.includes(`Task number ${i}:`), `task ${i}`);
    assert.match(html, /Needs manual check \(35\)/);
    assert.match(html, /And 22 more in the appendix/);
    const app = appendixHtml(run, "Demo gallery", "GLV", { artifactsDir: dir });
    for (let i = 0; i < 35; i++) assert.ok(app.includes(`Check this thing ${i}<`), `manual ${i} in the appendix`);
    // A High bug past the main report's 5 cards has its full card in the appendix.
    assert.match(app, /The other bugs in full/);
    assert.equal((app.match(/class="bug high"/g) ?? []).length + (app.match(/class="bug critical"/g) ?? []).length, 30 - 5);
  });
});

describe("round 12: the known-bug site has the demo gallery's pages (planted bugs, traps, ?os= views)", () => {
  it("serves every new page, both search answers, and lists them in the answer key", async () => {
    const { startKnownBugSite } = await import("../src/benchmark/site.js");
    const { GALLERY_LINKS } = await import("../src/benchmark/gallery-site.js");
    const { PLANTED, TRAPS, TESTER_PAGES, BENCHMARK_AGENTS } = await import("../src/benchmark/index.js");
    const site = await startKnownBugSite();
    try {
      const home = await (await fetch(site.url)).text();
      for (const l of GALLERY_LINKS) {
        assert.ok(home.includes(`href="${l}"`), `the home page links ${l}`);
        assert.equal((await fetch(new URL(l, site.url))).status, 200, l);
      }
      const bad = await (await fetch(new URL("/results-bad?q=%3Cb%3Eglv%3C%2Fb%3E", site.url))).text();
      assert.match(bad, /<b>glv<\/b>/, "the bad search puts the tag into the page");
      assert.match(await (await fetch(new URL("/results-bad?q=glv'", site.url))).text(), /SQL syntax/);
      const good = await (await fetch(new URL("/results-good?q=%3Cb%3Eglv%3C%2Fb%3E", site.url))).text();
      assert.match(good, /&lt;b&gt;glv/, "the good search shows the tag as text");
      assert.match(await (await fetch(new URL("/results-good?q=watch", site.url))).text(), /Watch studio demo/);
    } finally {
      await site.close();
    }
    for (const p of ["/search-bad", "/3d-mouse", "/controls-dead", "/gallery-sticky"]) assert.ok(PLANTED.some((x) => x.page === p), p);
    for (const p of ["/search-good", "/3d-good", "/gallery-3d", "/console-notices", "/demo/watch-studio"]) assert.ok(TRAPS.some((x) => x.page === p), p);
    assert.ok(TESTER_PAGES.some((g) => g.includes("/search-bad") && g.includes("/3d-mouse") && g.includes("/controls-dead")));
    assert.ok(TESTER_PAGES.some((g) => g.includes("/search-good") && g.includes("/3d-good")));
    for (const a of ["ui.cover", "a11y.keyboard"]) assert.ok(BENCHMARK_AGENTS.includes(a), a);
  });

  it("the ?os= check counts one page and its views", async () => {
    const { variantsCheck } = await import("../src/benchmark/index.js");
    const page = (url: string, variantOf?: string) => ({ url, ...(variantOf ? { variantOf } : {}) }) as never;
    const ok = variantsCheck({ pages: [page("http://x/apps?os=ios"), page("http://x/apps?os=android", "http://x/apps?os=ios"), page("http://x/apps?os=web", "http://x/apps?os=ios")] });
    assert.equal(ok.ok, true, ok.detail);
    assert.match(ok.detail, /1 counted as the page, 2 as its views/);
    const bad = variantsCheck({ pages: [page("http://x/apps?os=ios"), page("http://x/apps?os=android")] });
    assert.equal(bad.ok, false);
  });
});

describe("round 12: a send that test mode stopped (Lucky 12)", () => {
  const data = (over: Record<string, unknown>) => ({ steps: [], outputs: [], consoleErrors: [], pageErrors: [], failedRequests: [], stopped: [], tracking: [], messages: [], downloads: 0, finalUrl: "", finalText: "", ms: 0, ...over }) as never;
  const tc = (over: Record<string, unknown> = {}) => ({ id: "c", kind: "form-combos", title: "", why: "", url: "https://x.test/", steps: [], expected: "", severity: "low", by: "rules", ...over }) as never;
  it("a clearly wrong value that was sent is Low 'no check before sending'; a one-letter name or message is a manual check", async () => {
    const { judge } = await import("../src/tester/flows.js");
    const { pairwiseFormCases } = await import("../src/tester/features.js");
    const stopped = { stopped: ["POST x.test/contact — not sent"] };
    const hard = judge(tc(), data(stopped));
    assert.equal(hard.status, "failed");
    assert.equal(hard.severity, "low");
    assert.match(hard.actual, /^No check before sending/);
    const soft = judge(tc({ soft: true }), data(stopped));
    assert.equal(soft.status, "blocked");
    assert.match(soft.actual, /^Needs manual check: .*one-letter name or message/);
    const cases = pairwiseFormCases("https://x.test/contact", "/contact", undefined, "t@example.com");
    for (const c of cases) {
      const onlyShort = /^Contact form on \/contact: combination \d of \d \((name "A", message "a"|message "a", name "A");/.test(c.title);
      assert.equal(Boolean((c as { soft?: boolean }).soft), onlyShort, c.title);
    }
    assert.ok(cases.some((c) => (c as { soft?: boolean }).soft), cases.map((c) => c.title).join("\n"));
  });

  // Round 12 again (Lucky sent the list a second time; re-run of demo /mobile/contact/): the form has
  // name, phone, details and a consent box (no email), and says "Could not send, please try again"
  // when its send fails.
  const COULD_NOT = "Could not send, please try again";
  const fill = (set: Record<string, string>) => ({ do: "fill-form", set });
  it("the form's own 'could not send' after a stopped send is not a refusal of the value", async () => {
    const { judge } = await import("../src/tester/flows.js");
    const v = judge(tc({ field: ["phone"], steps: [fill({ phone: "abc" })] }), data({ formCase: true, formStopped: ["POST x.test/enquiry.php — not sent"], messages: [COULD_NOT], filled: { filled: [], unfilled: [], changed: [{ label: "Phone", kind: "phone", said: '"abc"' }] } }));
    assert.equal(v.status, "failed", v.actual);
    assert.equal(v.severity, "low");
    assert.match(v.actual, /^No check before sending.*Could not send, please try again.*not a check of the value/);
    // No send seen, only the failed-send line: a person checks.
    const w = judge(tc({ field: ["phone"], steps: [fill({ phone: "abc" })] }), data({ formCase: true, messages: [COULD_NOT], filled: { filled: [], unfilled: [], changed: [{ label: "Phone", kind: "phone", said: '"abc"' }] } }));
    assert.equal(w.status, "blocked", w.actual);
    // A line that names the problem is still the form's check.
    const x = judge(tc({ field: ["phone"], steps: [fill({ phone: "abc" })] }), data({ formCase: true, formStopped: ["POST x.test/enquiry.php — not sent"], messages: ["Please enter a valid phone number and try again"], filled: { filled: [], unfilled: [], changed: [{ label: "Phone", kind: "phone", said: '"abc"' }] } }));
    assert.equal(x.status, "passed", x.actual);
  });

  it("a wrong-email case on a form with no email field is not applicable, and is not made", async () => {
    const { judge } = await import("../src/tester/flows.js");
    const { formErrorCases } = await import("../src/tester/features.js");
    const v = judge(tc({ field: ["email"], steps: [fill({ email: "name@" })] }), data({ formCase: true, formStopped: ["POST x.test/enquiry.php — not sent"], messages: [COULD_NOT], filled: { filled: [], unfilled: [], changed: [] } }));
    assert.equal(v.status, "skipped", v.actual);
    assert.match(v.actual, /^Not applicable: the form has no email field/);
    const fl = (key: string, type: string, label: string) => ({ key, type, name: key, id: key, label, placeholder: "", autocomplete: "", required: true, minlength: key === "name" ? 2 : 0, options: 0 });
    const site = (fields: unknown[]) => ({ startUrl: "https://x.test/", purpose: "", understoodBy: "rules", pages: [{ url: "https://x.test/contact/", title: "Contact", kind: "contact", purpose: "", heading: "", excerpt: "", components: [{ kind: "contact-form", label: "Enquiry", selector: "#enquiry", meta: { fl: JSON.stringify(fields) } }] }] }) as never;
    const noEmail = formErrorCases(site([fl("name", "text", "Your name"), fl("phone", "tel", "Phone number"), fl("consent", "checkbox", "I agree")]), new Map());
    assert.ok(!noEmail.some((c) => c.id === "combo1"), noEmail.map((c) => c.title).join("\n"));
    const withEmail = formErrorCases(site([fl("name", "text", "Your name"), fl("email", "email", "Email")]), new Map());
    assert.ok(withEmail.some((c) => c.id === "combo1"));
  });

  it("with no connection, the form's own 'could not send' tells the visitor, even when its send was not seen", async () => {
    const { judge } = await import("../src/tester/flows.js");
    const v = judge(tc({ id: "offline1", kind: "form-offline" }), data({ formCase: true, messages: [COULD_NOT] }));
    assert.equal(v.status, "passed", v.actual);
    assert.match(v.actual, /Could not send, please try again/);
    // Nothing said and nothing sent: still "could not test".
    assert.equal(judge(tc({ id: "offline1", kind: "form-offline" }), data({ formCase: true, messages: [] })).status, "blocked");
  });
});

/**
 * Round 12, the real run on demo.glvinfotechsolutions.com/software (34 pages, showcase): what it
 * still showed after the four waves, each fixed and kept fixed here.
 */
describe("round 12: what the real demo run still showed", () => {
  let browser: Browser;
  before(async () => {
    browser = await chromium.launch();
  });
  after(async () => {
    await browser.close();
  });

  /** /noor-atelier: a fixed 3D stage under the page, its text layer on top with pointer-events: none. */
  const NOOR = `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>Noor Atelier</title>
<style>body{margin:0;font:16px system-ui;color:#fff;background:#000} #stage{position:fixed;inset:0;z-index:0} #stage canvas{display:block;width:100%;height:100%}
#ui{position:relative;z-index:2;pointer-events:none;padding:24px} #ui a,#ui button{pointer-events:auto}</style></head>
<body><div id="stage"><canvas></canvas></div><div id="ui"><main><h1>Noor Atelier</h1><p>${words(40)}</p><p>${words(30)}</p><p><button>Explore the collection</button></p></main></div></body></html>`;

  it("a 3D stage under text that lets drags through is not a pop-up covering the page", async () => {
    const page = await browser.newPage({ viewport: PHONE });
    try {
      await page.setContent(NOOR);
      const found = (await coverAgent.run({ page, url: "https://demo.test/noor-atelier" } as never)) as Finding[];
      assert.deepEqual(found.filter((f) => f.rule === "ui:intrusive-popup").map((f) => f.evidence), []);
    } finally {
      await page.close();
    }
  });

  it("two tested views that end on the same address are compared with the approved picture once", async () => {
    const { mkdtemp } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const path = await import("node:path");
    const { compareVisuals } = await import("../src/runner/visual.js");
    const dir = await mkdtemp(path.join(tmpdir(), "glv-visual-"));
    const context = await browser.newContext({ viewport: { width: 800, height: 600 } });
    try {
      const page = await context.newPage();
      await page.setContent("<h1 style='font:40px system-ui'>Park</h1>");
      await page.screenshot({ path: path.join(dir, "a.jpg"), type: "jpeg" });
      await page.setContent("<h1 style='font:40px system-ui'>Park</h1><div style='position:fixed;right:0;bottom:0;width:400px;height:500px;background:#123'>Assistant</div>");
      await page.screenshot({ path: path.join(dir, "b.jpg"), type: "jpeg" });
      await page.close();
      // /park and /park?assistant=1, which rewrites its own address to /park.
      const pages = [
        { url: "https://demo.test/park", status: 200, screenshot: "a.jpg" },
        { url: "https://demo.test/park", status: 200, screenshot: "b.jpg" },
      ];
      const found = await compareVisuals(context, pages as never, dir, path.join(dir, "baselines"));
      assert.deepEqual(found.map((f) => f.title), []);
    } finally {
      await context.close();
    }
  });

  it("every axe rule has its own hand-written Should be, and only focus-outline rules say 'clear outline'", async () => {
    const axe = (await import("axe-core")).default as unknown as { getRules: () => { ruleId: string }[] };
    const { expectedFor } = await import("../src/bugs.js");
    const { shouldBeOf } = await import("../src/should-be.js");
    const ids = axe.getRules().map((r) => `axe:${r.ruleId}`);
    assert.ok(ids.length > 90, String(ids.length));
    assert.deepEqual(ids.filter((r) => !shouldBeOf(r)), []);
    const outline = /shows a clear outline/;
    for (const rule of [...ids, "a11y:focus-obscured", "a11y:focus-blur", "a11y:keyboard-trap"]) {
      // The bug's key is "rule|title words": a title about focus must not change the rule's own line.
      const e = expectedFor(`${rule}|3 focused item are hidden behind a fixed bar`, rule, "3 focused items are hidden behind a fixed bar", "");
      assert.ok(e && !outline.test(e), `${rule}: ${e}`);
    }
    assert.match(expectedFor("family:focus-visible", "a11y:focus-not-visible") ?? "", outline);
    assert.match(expectedFor("axe:aria-hidden-focus|x", "axe:aria-hidden-focus") ?? "", /hidden from screen readers can be reached with Tab/);
    assert.match(expectedFor("a11y:focus-obscured|x", "a11y:focus-obscured") ?? "", /never hides the item that has keyboard focus/);
    assert.match(expectedFor("axe:color-contrast-enhanced|x", "axe:color-contrast-enhanced") ?? "", /7:1/);
  });

  it("bug titles carry no leading count, and '(s)' becomes a real plural", async () => {
    const { withoutCount } = await import("../src/bugs.js");
    assert.equal(withoutCount("3 request(s) failed to load"), "Requests failed to load");
    assert.equal(withoutCount("3 focused items are hidden behind a fixed bar"), "Focused items are hidden behind a fixed bar");
    assert.equal(withoutCount("1 video(s) without captions"), "Videos without captions");
    assert.equal(withoutCount("3 clickable items cannot be reached with the keyboard"), "Clickable items cannot be reached with the keyboard");
    assert.equal(withoutCount("Page has 1 broken link(s)"), "Page has 1 broken link");
    assert.equal(withoutCount("Text is cut off when spacing is widened (1 place)"), "Text is cut off when spacing is widened");
    assert.equal(withoutCount("Text is drawn over other text in 3 places on a phone"), "Text is drawn over other text on a phone");
    // Measured values stay.
    assert.equal(withoutCount("5.2 MB page is heavy"), "5.2 MB page is heavy");
    assert.equal(withoutCount("2 of 5 tests failed"), "2 of 5 tests failed");
  });

  it("the Deque fix line has no stray bracket, and the 400% zoom fix says what to do", async () => {
    const { fixFor } = await import("../src/fixes.js");
    const { plainText } = await import("../src/plain.js");
    const f = fixFor({ rule: "axe:region", detail: "All page content should be contained by landmarks (https://dequeuniversity.com/rules/axe/4.10/region?application=axeAPI)." });
    assert.doesNotMatch(plainText(f.steps), /\)\s*:|\(\s*\)|rule\)/);
    const zoom = fixFor({ rule: "a11y:reflow-400", detail: "" });
    assert.match(zoom.steps, /^Make the layout work at 320 px wide/);
  });

  it("a seat hold that starts again with each booking is a manual check; an offer's restarting countdown stays a bug", async () => {
    const { startKnownBugSite } = await import("../src/benchmark/site.js");
    const { fakeTimerAgent, timerKind } = await import("../src/agents/web/dark-patterns.js");
    assert.equal(timerKind("Screen 1 · 11:30 Doors open 30 sold · 6 admitted 37% booked RH-6871 · E8, E9 4:58 Manage screening | Cinema admin panel"), "hold");
    assert.equal(timerKind("Your one-time code expires in 04:59 | Sign in"), "hold");
    assert.equal(timerKind("Offer ends in 09:59 | Limited offer"), "offer");
    assert.equal(timerKind("Flash sale: 20% off, hurry! 04:59 | Shop"), "offer");
    assert.equal(timerKind("04:59 | Home"), "unknown");
    const site = await startKnownBugSite();
    try {
      const timerPages = ["/offer", "/seat-hold"].map((p) => new URL(p, site.url).href);
      const found = (await fakeTimerAgent.run({ browser, site: { timerPages } } as never)) as Finding[];
      const offer = found.find((f) => f.pageUrl.endsWith("/offer"));
      const hold = found.find((f) => f.pageUrl.endsWith("/seat-hold"));
      assert.ok(offer && offer.severity === "high" && !offer.manual, JSON.stringify(offer));
      assert.ok(hold && hold.manual?.kind === "review", JSON.stringify(hold));
      assert.match(String(hold.evidence), /Seats E8, E9 held/);
    } finally {
      await site.close();
    }
  });

  it("a host the test machine's own proxy refuses is not the site's failed request", async () => {
    const { isMachineProxy } = await import("../src/infra-noise.js");
    assert.ok(isMachineProxy("https://static.cloudflareinsights.com/beacon.min.js (net::ERR_TUNNEL_CONNECTION_FAILED)"));
    assert.ok(isMachineProxy("net::ERR_PROXY_CONNECTION_FAILED"));
    assert.ok(!isMachineProxy("net::ERR_NAME_NOT_RESOLVED"));
    assert.ok(!isMachineProxy("net::ERR_CONNECTION_REFUSED"));
  });
});

/**
 * Round 12 again (24 December 2026: Lucky sent the list a second time). The rerun of
 * demo.glvinfotechsolutions.com/software on the current code still showed these, each fixed here.
 */
describe("round 12 again: what the second demo rerun showed", () => {
  let browser: Browser;
  before(async () => {
    browser = await chromium.launch();
  });
  after(async () => {
    await browser.close();
  });

  /** /hotel?assistant=1: the link opens the "Shift brief" assistant, a dialog over half the phone screen. */
  const ASSISTANT = `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>Hotel</title>
<style>body{margin:0;font:16px system-ui} dialog{position:fixed;left:12px;right:12px;bottom:8px;top:auto;height:55vh;margin:0;width:auto;max-width:none;border:1px solid #ccc}</style></head>
<body><main><h1>Front desk</h1><p>${words(60)}</p></main><dialog open aria-label="Shift brief"><p>${words(30)}</p><button>Close</button></dialog></body></html>`;

  it("a panel the link itself asks for (?assistant=1) is not a pop-up on arrival; the same panel with no such link is", async () => {
    const { askedForPanel } = await import("../src/agents/web/ui.js");
    assert.equal(askedForPanel("https://demo.test/hotel?assistant=1"), "?assistant=1");
    assert.equal(askedForPanel("https://demo.test/admissions?design=campus&assistant=1"), "?assistant=1");
    assert.equal(askedForPanel("https://demo.test/x?open=chat"), "?open=chat");
    assert.equal(askedForPanel("https://demo.test/x#signup"), "#signup");
    assert.equal(askedForPanel("https://demo.test/hotel?assistant=0"), undefined);
    assert.equal(askedForPanel("https://demo.test/mobile/apps?os=ios"), undefined);
    assert.equal(askedForPanel("https://demo.test/hotel"), undefined);
    const page = await browser.newPage({ viewport: PHONE });
    try {
      await page.setContent(ASSISTANT);
      const run = (url: string, redirectedFrom?: string) => coverAgent.run({ page, url, result: { url, status: 200, ...(redirectedFrom ? { redirectedFrom } : {}) } } as never) as Promise<Finding[]>;
      assert.deepEqual((await run("https://demo.test/hotel?assistant=1")).filter((f) => f.rule === "ui:intrusive-popup"), []);
      // /subscriptions?assistant=1 lands on /subscriptions with the panel open.
      assert.deepEqual((await run("https://demo.test/subscriptions", "https://demo.test/subscriptions?assistant=1")).filter((f) => f.rule === "ui:intrusive-popup"), []);
      const plain = (await run("https://demo.test/hotel")).filter((f) => f.rule === "ui:intrusive-popup");
      assert.equal(plain.length, 1);
      assert.match(plain[0].evidence ?? "", /Shift brief/);
    } finally {
      await page.close();
    }
  });

  it("'In short' counts pages the way the page count does: variants apart", async () => {
    const { plainSummary } = await import("../src/priority.js");
    const pages = [{ url: "https://d.test/a" }, { url: "https://d.test/a?assistant=1", variantOf: "https://d.test/a" }, { url: "https://d.test/b" }];
    const text = plainSummary({ findings: [], pages: pages as never, overallScore: 100, incomplete: [] } as never);
    assert.match(text, /^We tested 2 pages \(1 variant\) and found 0 distinct issues\./);
  });

  it("no count or estimate is left in a bug's title; the slow-load title names one part and 'other speed problems'", async () => {
    const { withoutCount } = await import("../src/bugs.js");
    assert.equal(withoutCount("The page makes 194 requests while loading"), "The page makes too many requests while loading");
    assert.equal(withoutCount("Privacy notice is hard to read: 6,989 words with no short summary at the top"), "Privacy notice is hard to read: long, with no short summary at the top");
    assert.equal(withoutCount("Use efficient cache lifetimes (Est savings of 60 KiB)"), "Use efficient cache lifetimes");
    assert.equal(withoutCount("1 request(s) failed to load"), "Requests failed to load");
    // Measurements stay (round 11 asked for the number on a slow page).
    assert.equal(withoutCount("Main content takes 4.7 s to appear (LCP)"), "Main content takes 4.7 s to appear (LCP)");
  });

  it("a picture change is measured by how much changed, not by the picture's label", async () => {
    const { bugList } = await import("../src/bugs.js");
    const f = (pageUrl: string, pct: number): Finding => ({ id: pageUrl, category: "visual", rule: "visual:changed", severity: "medium", title: "The page looks different from its approved picture (phone)", detail: `${pct}% of the phone picture changed since it was approved on 2026-12-18.`, pageUrl, evidence: "page 3, phone" }) as Finding;
    const bugs = bugList({ id: "r", result: { startUrl: "https://d.test/", pages: [], findings: [f("https://d.test/a", 6.5), f("https://d.test/b", 1.51)], scores: {}, overallScore: 90 } } as never);
    const text = JSON.stringify(bugs[0]);
    assert.match(text, /6\.5% of the picture changed/);
    assert.doesNotMatch(text, /Measured: page 3/);
  });

  it("a muted clip with no controls, or one hidden from screen readers, needs no captions; a video with sound does", async () => {
    const { mediaA11yAgent } = await import("../src/agents/web/p3-agents.js").then((m) => ({ mediaA11yAgent: Object.values(m).find((x) => (x as { id?: string }).id === "a11y.media") as { run: (c: unknown) => Promise<Finding[]> } }));
    const page = await browser.newPage();
    try {
      await page.setContent(`<main><video muted playsinline src="/clip.mp4"></video><div aria-hidden="true"><video src="/bg.mp4" autoplay loop></video></div></main>`);
      assert.deepEqual(await mediaA11yAgent.run({ page, url: "https://d.test/talvora-talent" }), []);
      await page.setContent(`<main><video controls src="/talk.mp4"></video><video muted controls src="/talk2.mp4"></video></main>`);
      const found = await mediaA11yAgent.run({ page, url: "https://d.test/talk" });
      assert.equal(found.filter((x) => x.rule === "mediaa11y:no-captions").length, 1);
    } finally {
      await page.close();
    }
  });

  it("a muted film the page scrubs on scroll is not a player that fails; the 3D view is brought on screen first", async () => {
    const { mediaPlaysAgent } = await import("../src/agents/web/human-checks.js");
    const { canvasJourney } = await import("../src/tester/journeys.js");
    const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
    try {
      await page.route("https://media.test/**", (r) => (r.request().url().endsWith("/") ? r.fulfill({ contentType: "text/html", body: "<main></main>" }) : r.fulfill({ status: 404, body: "" })));
      await page.goto("https://media.test/");
      await page.setContent(`<main><h1>Brew house</h1><video muted playsinline preload="none" aria-hidden="true" tabindex="-1" src="https://media.test/film-v2.mp4"></video><video muted playsinline src="https://media.test/scrub.mp4"></video></main>`);
      assert.deepEqual(await mediaPlaysAgent.run({ page, url: "https://media.test/brew-house" } as never), []);
      await page.setContent(`<main><video controls src="https://media.test/talk.mp4"></video></main>`);
      const found = (await mediaPlaysAgent.run({ page, url: "https://media.test/talk" } as never)) as Finding[];
      assert.equal(found.filter((f) => f.rule === "media:does-not-play" && !f.manual).length, 1);
      // /asterway.html: the 3D view sits below the first screen.
      await page.setContent(`<main><div style="height:2400px">${words(40)}</div><canvas width="631" height="631" style="width:631px;height:631px;display:block"></canvas><div style="height:600px"></div></main>`);
      const report = await canvasJourney(page, page.context(), "https://media.test/asterway.html", [], []);
      assert.equal(report.size, "631 x 631 px");
    } finally {
      await page.close();
    }
  });

  it("a joined bug lists one line per problem, not one per page, and a value that repeats its name gives the number", async () => {
    const { bugList } = await import("../src/bugs.js");
    const f = (rule: string, title: string, pageUrl: string, evidence: string, category = "mobile"): Finding => ({ id: pageUrl + rule, category, rule, severity: "low", title, detail: "Small text is hard to read.", pageUrl, evidence }) as Finding;
    const small = bugList({ id: "r", result: { startUrl: "https://d.test/", pages: [], scores: {}, overallScore: 90, findings: [
      f("mobile-small-text", "18 blocks of text smaller than 12px on phones", "https://d.test/a", "10.5px: Sector 17, Chandigarh"),
      f("mobile-small-text", "3 blocks of text smaller than 12px on phones", "https://d.test/b", "11px: Amalfi Coast"),
      f("a11y2:tiny-font", "Tiny font on the page", "https://d.test/c", "8px: PEOPLE. PURPOSE."),
    ] } } as never)[0];
    assert.equal(small.parts?.length, 2, JSON.stringify(small.parts));
    assert.ok(small.parts!.every((p) => !/^\d/.test(p.name)), JSON.stringify(small.parts));
    const slow = bugList({ id: "r", result: { startUrl: "https://d.test/", pages: [], scores: {}, overallScore: 90, findings: [
      f("perf:dom-size", "Page has 4,236 elements (very large)", "https://d.test/a", "Elements on the page: 4,236 (limit used: 3,000)", "performance"),
      f("perf:no-http2", "The site is served over old HTTP/1.1", "https://d.test/a", "Protocol: http/1.1", "performance"),
    ] } } as never).find((b) => b.parts)!;
    assert.equal(slow.parts!.find((p) => p.name === "Elements on the page")?.value, "4,236");
  });

  it("a bug an earlier test reported that this test shows as information is not 'Fixed'", async () => {
    const { compareRuns } = await import("../src/bugs.js");
    const f = (severity: string, detail: string): Finding => ({ id: "x", category: "seo", rule: "seo:no-meta-description", severity, title: "No meta description", detail, pageUrl: "https://d.test/a" }) as Finding;
    const run = (sev: string, detail: string) => ({ result: { startUrl: "https://d.test/", pages: [{ url: "https://d.test/a" }], findings: [f(sev, detail)], scores: {}, overallScore: 90, checksVersion: 13 } });
    const cmp = compareRuns(run("info", "Add one. (A showcase or demo site is not meant to rank in search: shown as information, not a bug.)") as never, [run("low", "Add one.") as never])!;
    assert.equal(cmp.fixed.length, 0);
    assert.equal(cmp.corrected.length, 1);
    assert.match(cmp.corrected[0].what, /still found, now shown as information: a showcase/);
  });

  it("the round 12 corrections are listed as removed false alarms, not fixed", async () => {
    const { CHECKS_VERSION, correctionFor } = await import("../src/corrections.js");
    assert.equal(CHECKS_VERSION, 13);
    assert.match(correctionFor(["ui:intrusive-popup@/noor-atelier"], 12)?.what ?? "", /3D stage|\?assistant=1/);
    // A real failure the site fixed stays "Fixed": only checks whose false alarms were removed are listed.
    assert.equal(correctionFor(["failed-request@/"], 12), undefined);
    assert.equal(correctionFor(["seo:no-title@/"], 12), undefined);
    assert.match(correctionFor(["dark:fake-timer@/cinema"], 12)?.what ?? "", /seat/);
    assert.match(correctionFor(["mediaa11y:no-captions@/x"], 12)?.what ?? "", /muted/);
    assert.equal(correctionFor(["axe:color-contrast@/x"], 12), undefined);
    assert.equal(correctionFor(["ui:intrusive-popup@/x"], 13), undefined, "seen by this version: not a correction");
  });
});
