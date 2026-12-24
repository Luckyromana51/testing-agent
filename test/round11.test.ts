import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { platformOf, registrableDomain } from "../src/agents/web/domain.js";
import { provenDomains, type Permission } from "../src/permission.js";
import { classifyReason } from "../src/outcomes.js";
import { surfaceTool } from "../src/tools/surface.js";
import type { ToolContext } from "../src/tools/types.js";
import type { Finding, Run } from "../src/types.js";

/*
 * Round 11 (Lucky, 17 December 2026): three lists. A: scope and safety, wrong or invented results,
 * report quality. B: card metrics, false positives, tool-page coverage. C: tool crashes, honeypots,
 * send tests, severity, report text.
 */

const ctxFor = (startUrl: string, ownedDomains?: string[]): ToolContext =>
  ({ product: "website", target: { url: startUrl }, startUrl, urls: [], uploadsDir: "", options: {}, outDir: "", workDir: "", signal: new AbortController().signal, log: () => {}, ...(ownedDomains ? { ownedDomains } : {}) }) as unknown as ToolContext;

describe("round 11 A1: shared platform domains", () => {
  it("reads the registrable domain from the Public Suffix List, private section included", () => {
    assert.equal(registrableDomain("user.github.io"), "user.github.io");
    assert.equal(registrableDomain("myapp.vercel.app"), "myapp.vercel.app");
    assert.equal(registrableDomain("shop.acme.myshopify.com"), "acme.myshopify.com");
    assert.equal(registrableDomain("site.hostingersite.com"), "site.hostingersite.com");
    assert.equal(registrableDomain("www.example.co.in"), "example.co.in");
    assert.equal(registrableDomain("team.glvinfotechsolutions.com"), "glvinfotechsolutions.com");
    assert.equal(registrableDomain("127.0.0.1:4000"), "127.0.0.1");
  });

  it("knows a shared platform from a domain the client owns", () => {
    assert.equal(platformOf("user.github.io"), "github.io");
    assert.equal(platformOf("foo.hostingersite.com"), "hostingersite.com");
    assert.equal(platformOf("x.wordpress.com"), "wordpress.com");
    assert.equal(platformOf("imgtopdftools.com"), undefined);
    assert.equal(platformOf("www.example.co.in"), undefined);
    assert.equal(platformOf("localhost"), undefined);
  });

  it("never searches the names around a site on a shared platform", async () => {
    await assert.rejects(surfaceTool.run(ctxFor("https://acme.github.io/")), (e: Error) => {
      assert.match(e.message, /^Not applicable: acme\.github\.io is on a shared platform \(github\.io\)/);
      assert.equal(classifyReason(e.message), "not-applicable");
      return true;
    });
  });

  it("searches a domain's subdomains only once the client has proved they own it", async () => {
    await assert.rejects(surfaceTool.run(ctxFor("https://www.acme.in/")), (e: Error) => {
      assert.match(e.message, /proves they own it/);
      assert.match(e.message, /_glv-testing\.acme\.in/);
      assert.equal(classifyReason(e.message), "not-connected");
      return true;
    });
  });

  it("takes ownership from a proof shown under a permission that is still in force", () => {
    const base = { id: "p", kinds: ["attack"], grantedBy: "x", reference: "y", writes: false, maxUsers: 1, maxMinutes: 1, from: "2026-01-01T00:00:00Z", token: "t", createdBy: "o", createdAt: "2026-01-01T00:00:00Z" };
    const live = { ...base, hosts: ["www.acme.in"], until: "2099-01-01T00:00:00Z", proofs: { "www.acme.in": { method: "file", at: "2026-12-01T00:00:00Z" } } } as Permission;
    const waiting = { ...base, hosts: ["other.in"], until: "2099-01-01T00:00:00Z", proofs: {} } as Permission;
    const ended = { ...base, hosts: ["old.in"], until: "2020-01-01T00:00:00Z", proofs: { "old.in": { method: "dns", at: "2019-01-01T00:00:00Z" } } } as Permission;
    assert.deepEqual(provenDomains([live, waiting, ended]), ["acme.in"]);
  });
});

// ------------------------------------------------------------------ pure helpers for the tests below

const tcase = (kind: string, more: Record<string, unknown> = {}) => ({ id: `${kind}1`, kind, title: kind, why: "", url: "https://site.test/", steps: [], expected: "", severity: "medium", by: "rules", ...more }) as never;
const runData = (more: Record<string, unknown> = {}) =>
  ({ steps: [], outputs: [], consoleErrors: [], pageErrors: [], failedRequests: [], stopped: [], tracking: [], messages: [], downloads: 0, finalUrl: "https://site.test/", finalText: "", ms: 0, ...more }) as never;

describe("round 11 C1: a crash of the test itself is never the site's bug", () => {
  it("says Could not test (tool error) for a program error in a step", async () => {
    const { judge, TOOL_ERROR_TEXT, isToolError } = await import("../src/tester/flows.js");
    assert.ok(isToolError("TypeError: Cannot read properties of null (reading 'options')"));
    assert.ok(!isToolError('Could not find "Sort" on the page'));
    const v = judge(tcase("filters-sort"), runData({ steps: [{ n: 1, text: "Choose another sort order", ok: false, ms: 1, error: "TypeError: Cannot read properties of null (reading 'options') at @next" }] }));
    assert.equal(v.status, "blocked");
    assert.ok(v.actual.startsWith(TOOL_ERROR_TEXT));
    assert.match(v.actual, /GLV's bug/);
  });
  it("passes a sort only when the list changed", async () => {
    const { judge } = await import("../src/tester/flows.js");
    assert.equal(judge(tcase("filters-sort"), runData({ sortChanged: false, steps: [{ n: 1, text: "x", ok: true, ms: 1 }] })).status, "blocked");
    assert.equal(judge(tcase("filters-sort"), runData({ sortChanged: true, steps: [{ n: 1, text: "x", ok: true, ms: 1 }] })).status, "passed");
  });
});

describe("round 11 C2: honeypot fields are never filled", () => {
  it("knows the usual traps and leaves real fields alone", async () => {
    const { chromium } = await import("playwright");
    const { TRAP_JS } = await import("../src/agents/web/traps.js");
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      await page.setContent(`<form>
        <label>Name <input id="name" name="name" required></label>
        <label>Email <input id="email" type="email" name="email"></label>
        <label class="honeypot" aria-hidden="true">Leave empty <input id="hp1" name="website"></label>
        <div style="position:absolute;left:-9999px"><input id="hp2" name="url2"></div>
        <div style="display:none"><input id="hp3" name="x"></div>
        <input id="hp4" name="comment_hp" tabindex="-1">
        <input id="hp5" class="ohnohoney" name="b">
      </form>`);
      const traps = await page.evaluate(`(function () { var isTrap = ${TRAP_JS}; return Array.from(document.querySelectorAll("input")).filter(isTrap).map(function (e) { return e.id; }); })()`);
      assert.deepEqual(traps, ["hp1", "hp2", "hp3", "hp4", "hp5"]);
    } finally {
      await browser.close();
    }
  });
});

describe("round 11 B2: a CDN cookie number is not a leaked server address", () => {
  it("keeps only private addresses, never cookie values", async () => {
    const { leakedIps, readTestssl } = await import("../src/tools/testssl.js");
    assert.deepEqual(leakedIps("Set-Cookie: __cf_bm=abc-1.0.1.1-xyz; path=/"), []);
    assert.deepEqual(leakedIps("X-Backend: 10.0.3.4, 192.168.1.20"), ["10.0.3.4", "192.168.1.20"]);
    const cookie = readTestssl([{ id: "ipv4_in_header", severity: "LOW", finding: "IPv4 address in header Set-Cookie: _abck=1.0.1.1~0" } as never], "https://site.test/");
    assert.equal(cookie.length, 0);
    const real = readTestssl([{ id: "ipv4_in_header", severity: "LOW", finding: "IPv4 address in header X-Server: 10.1.2.3" } as never], "https://site.test/");
    assert.equal(real.length, 1);
    assert.equal(real[0].severity, "low");
  });
});

describe("round 11 B1, A14, C8: hand-written texts that read right", () => {
  it("names the exact metric and limit of a slow page, from its own items", async () => {
    const { speedTexts } = await import("../src/bugs.js");
    const tbt = speedTexts([{ rule: "lighthouse:perf-tbt" } as never]);
    assert.equal(tbt.lcp, false);
    assert.doesNotMatch(tbt.expected ?? "", /main content/i);
    const lcp = speedTexts([{ rule: "perf:lcp", lcpElement: "img.hero" } as never]);
    assert.equal(lcp.lcp, true);
    assert.match(lcp.expected ?? "", /img\.hero/);
  });
  it("never writes a Should be that repeats the title or reads wrong", async () => {
    const { readsWrong, expectedFor } = await import("../src/bugs.js");
    assert.ok(readsWrong("No hTML error.", "HTML error"));
    assert.ok(readsWrong("Images missing alt text.", "Images missing alt text"));
    assert.ok(readsWrong("No sub resource integrity attribute missing.", "Sub Resource Integrity Attribute Missing"));
    assert.ok(!readsWrong("Every image has alt text.", "Images missing alt text"));
    assert.ok(!readsWrong("No spelling mistakes on the page.", "Spelling mistakes on the page"));
    assert.doesNotMatch(expectedFor("html:error", "html:error", "HTML error") ?? "", /hTML/);
    assert.match(expectedFor("zap:90003", "zap:90003", "Sub Resource Integrity Attribute Missing") ?? "", /in place|integrity/i);
  });
  it("drops dangling words and cut tags from plain text", async () => {
    const { plainText } = await import("../src/plain.js");
    assert.equal(plainText("Follow the guide. Learn more:"), "Follow the guide.");
    assert.match(plainText('The field <input type="text" name="q'), /…$/);
  });
});

describe("round 11 A10: severity and score", () => {
  it("never copies axe's critical: High only when a user is blocked", async () => {
    const { a11ySeverity } = await import("../src/runner/checks/accessibility.js");
    assert.equal(a11ySeverity("aria-prohibited-attr", "serious"), "low", "an aria-label on star icons never forms a No-go");
    assert.equal(a11ySeverity("button-name", "critical"), "high");
    assert.equal(a11ySeverity("image-alt", "critical"), "medium");
    assert.notEqual(a11ySeverity("color-contrast", "serious"), "critical");
  });
  it("takes less off for each more problem of the same kind", async () => {
    const { diminished } = await import("../src/runner/score.js");
    assert.equal(diminished([10]), 10);
    assert.ok(diminished([10, 10, 10, 10]) < 40);
    assert.ok(diminished([10, 10, 10, 10]) > 20);
  });
});

describe("round 11 A8: ad and tracker frames", () => {
  it("knows ad, analytics and consent hosts", async () => {
    const { adUrlName, isAdOrTracker } = await import("../src/ad-hosts.js");
    assert.equal(adUrlName("https://googleads.g.doubleclick.net/pagead/ads?x=1"), "Google Ads");
    assert.ok(isAdOrTracker("https://tpc.googlesyndication.com/sodar/x.html"));
    assert.ok(isAdOrTracker("https://static.criteo.net/js/ld/publishertag.js"));
    assert.ok(!isAdOrTracker("https://evil-cdn.example/x.html"));
    assert.ok(!isAdOrTracker("https://imgtopdftools.com/"));
  });
  it("a hidden ad frame is a Low privacy note; only an unknown host is High", async () => {
    const { chromium } = await import("playwright");
    const { hackedAgent } = await import("../src/agents/web/hacked.js");
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      await page.route("**/*", (r) => r.fulfill({ status: 200, contentType: "text/html", body: r.request().url().startsWith("http://site.test/") ? `<html><body><h1>Tools</h1><iframe src="https://googleads.g.doubleclick.net/pagead/x" width="0" height="0" style="border:0"></iframe><iframe src="https://bad-host.example/x" style="display:none"></iframe></body></html>` : "<p>x</p>" }));
      await page.goto("http://site.test/");
      const out = await hackedAgent.run({ page, url: "http://site.test/", artifactsDir: "/tmp", index: 0 } as never);
      const ad = out.find((f) => f.rule === "privacy:ad-iframe");
      const odd = out.find((f) => f.rule === "hack:hidden-iframe");
      assert.equal(ad?.severity, "low");
      assert.match(ad?.title ?? "", /Google Ads/);
      assert.equal(odd?.severity, "high");
      assert.match(odd?.evidence ?? "", /bad-host/);
      assert.doesNotMatch(odd?.evidence ?? "", /doubleclick/);
    } finally {
      await browser.close();
    }
  });
  it("one status per bug: a bug confirmed on some pages is not also Not confirmed", async () => {
    const { oneStatus, splitManual } = await import("../src/manual-checks.js");
    const f = (page: string, confirmed: boolean) => ({ id: page, rule: "hack:hidden-iframe", category: "security", severity: "high", title: "Invisible frame", detail: "d", pageUrl: page, ...(confirmed ? { confirmedBy: "seen 3 of 3" } : { manual: { kind: "not-confirmed", why: "seen once" } }) }) as never as import("../src/types.js").Finding;
    const list = [f("a", true), f("b", false), f("c", false)];
    const manual = splitManual(list);
    assert.equal(manual.length, 0);
    assert.equal(list.length, 1);
    assert.match(list[0].detail, /Also seen once on 2 other pages/);
    const alone = [f("b", false)];
    oneStatus(alone);
    assert.equal(alone.length, 1, "with no confirmed copy, the Not confirmed item stays");
  });
});

describe("round 11 A9: the real analytics tag type", () => {
  it("tells Universal Analytics from GA4", async () => {
    const { analyticsSeen } = await import("../src/agents/web/human-checks.js");
    const ua = analyticsSeen(["https://www.google-analytics.com/analytics.js", "https://www.google-analytics.com/collect?v=1&t=pageview&tid=UA-1234-1"]);
    assert.deepEqual(ua.types, ["Universal Analytics"]);
    assert.deepEqual(ua.uaIds, ["UA-1234-1"]);
    assert.equal(ua.ga4Ids.length, 0);
    const both = analyticsSeen(["https://www.googletagmanager.com/gtm.js?id=GTM-ABC"], ["GTM-ABC", "G-XYZ123", "UA-9-1"]);
    assert.ok(both.types.includes("GA4") && both.types.includes("Universal Analytics") && both.types.includes("Google Tag Manager"));
  });
});

describe("round 11 A3: tasks for features the site does not have", () => {
  const site = (kinds: string[]) => ({ startUrl: "https://site.test/", purpose: "", understoodBy: "rules", pages: [{ url: "https://site.test/", title: "", kind: "home", purpose: "", heading: "", excerpt: "", components: kinds.map((k) => ({ kind: k, label: k })) }] }) as never;
  it("says Not applicable for a journey whose feature is missing", async () => {
    const { notApplicable } = await import("../src/tester/feature-detect.js");
    assert.match(notApplicable("Journey: Book a meeting. Do it like a real user.", [site(["contact-form"])]), /^Not applicable: the site has no meeting booking/);
    assert.equal(notApplicable("Journey: Send the contact form. Do it like a real user.", [site(["contact-form"])]), "");
    assert.match(notApplicable("Journey: Add a product to the cart and change the quantity.", [site(["file-upload"])]), /shopping cart/);
    assert.equal(notApplicable("Journey: Open the home page and understand what the company does.", [site([])]), "");
    assert.equal(notApplicable("Risk: Contact or booking form loses enquiries. Look for signs.", [site(["contact-form"])]), "", "a risk applies while any of its features is there");
  });
  it("leaves a usual journey out of the draft plan when the last test found no such feature", async () => {
    const { draftPlan } = await import("../src/test-plan.js");
    const plan = draftPlan("website", "PDF tools", { tasks: [{ kind: "upload-convert", title: "Upload 3 files and merge them", status: "passed" }] });
    assert.doesNotMatch(plan.journeys, /Book a meeting|contact form/i);
    assert.match(plan.journeys, /Upload a file/);
    assert.match(draftPlan("website", "New").journeys, /Book a meeting/, "before any test the usual journeys stay as a draft");
  });
  it("a sign-in page with no Forgot password link is Not applicable, not a failure", async () => {
    const { judge } = await import("../src/tester/flows.js");
    const v = judge(tcase("forgot-password-link"), runData({ steps: [{ n: 1, text: 'Click the "Forgot password" link', ok: false, ms: 1, error: 'Could not find the "Forgot password" link on the page' }] }));
    assert.equal(v.status, "skipped");
    assert.match(v.actual, /^Not applicable/);
  });
});

describe("round 11 A4: only the form's own send counts", () => {
  it("an ad or tracker call is never the form's send", async () => {
    const { isAdCall } = await import("../src/tester/safety.js");
    assert.ok(isAdCall("https://pagead2.googlesyndication.com/pagead/conversion/123/?x"));
    assert.ok(isAdCall("https://www.facebook.com/tr?id=1&ev=Lead"));
    assert.ok(!isAdCall("https://site.test/wp-admin/admin-ajax.php"));
  });
  it("a form that answers on the page with no request says so", async () => {
    const { judge, NO_REQUEST_TEXT } = await import("../src/tester/flows.js");
    const v = judge(tcase("contact-submit", { testMode: true }), runData({ messages: ["Your total is 4,200"], steps: [{ n: 1, text: "Send", ok: true, ms: 1 }] }));
    assert.equal(v.status, "passed");
    assert.ok(v.actual.startsWith(NO_REQUEST_TEXT));
  });
});

describe("round 11 A7: no-results texts", () => {
  it("knows the usual empty-state words", async () => {
    const { EMPTY_STATE } = await import("../src/tester/flows.js");
    for (const t of ["No rows found", "0 results", "Nothing found", "No records to display", "We couldn't find anything for zzq", "No matching tools found", "Sorry, no results"]) assert.ok(EMPTY_STATE.test(t), t);
    assert.ok(!EMPTY_STATE.test("Merge PDF files online for free"));
  });
  it("a list that empties counts as no results", async () => {
    const { judge } = await import("../src/tester/flows.js");
    const v = judge(tcase("search-nothing"), runData({ emptyList: "12 rows or items before, none after", steps: [{ n: 1, text: "x", ok: true, ms: 1 }] }));
    assert.equal(v.status, "passed");
  });
});

describe("round 11 B3: tap targets inside previews are not measured", () => {
  it("skips links in a PDF preview's layers, reports the page's own", async () => {
    const { chromium } = await import("playwright");
    const { tapTargetFindings } = await import("../src/runner/checks/accessibility.js");
    const browser = await chromium.launch();
    try {
      const page = await (await browser.newContext({ viewport: { width: 390, height: 800 } })).newPage();
      const tiny = (n: number) => Array.from({ length: n }, (_, i) => `<a href="#p${i}" style="display:inline-block;width:8px;height:8px;margin:0">.</a>`).join("");
      await page.setContent(`<main><div class="pdfViewer"><div class="annotationLayer">${tiny(6)}</div></div></main>`);
      assert.equal((await tapTargetFindings(page, "https://site.test/")).length, 0);
      await page.setContent(`<main><nav>${tiny(4)}</nav></main>`);
      assert.equal((await tapTargetFindings(page, "https://site.test/")).length, 1);
    } finally {
      await browser.close();
    }
  });
});

describe("round 11 B4: goals from user tasks, never slogans", () => {
  it("reads the task from the address, then the title", async () => {
    const { userTask, autoGoals } = await import("../src/tester/features.js");
    assert.equal(userTask({ url: "https://imgtopdftools.com/merge-pdf", title: "Merge PDF Online Free | ImgToPdf", heading: "Your files, our magic", components: [] }), "merge pdf");
    assert.equal(userTask({ url: "https://imgtopdftools.com/jpg-to-pdf", title: "JPG to PDF", heading: "Fast and free", components: [] }), "convert JPG to PDF");
    const goals = autoGoals({ startUrl: "https://x.test/", purpose: "", understoodBy: "rules", pages: [{ url: "https://x.test/", title: "Home", kind: "home", purpose: "", heading: "Your trusted partner for growth", excerpt: "", components: [] }, { url: "https://x.test/rotate-pdf", title: "Rotate PDF", kind: "tool", purpose: "", heading: "Simple. Fast. Free.", excerpt: "", components: [] }] } as never, 10);
    for (const g of goals) assert.doesNotMatch(`${g.title} ${g.goal}`, /trusted partner|Simple\. Fast\. Free/);
    assert.ok(goals.some((g) => /rotate pdf/.test(g.title)));
  });
});

describe("round 11 B5: the tool ticks only what it measured", () => {
  it("leaves the person's lines open, with a name and a date", async () => {
    const { releaseSummary } = await import("../src/release.js");
    const r = { agentStats: [], tools: [{ id: "ai-tester", tasks: [] }], pages: [], scores: { functional: 80 }, findings: [], manual: [{ title: "Check the banner", kind: "review" }] } as never;
    const s = releaseSummary(r, []);
    assert.equal(s.signOff?.find((x) => x.item === "No manual-check items are open")?.state, "open");
    const person = s.signOff?.find((x) => /A person checked the 1 manual-check item/.test(x.item));
    assert.equal(person?.state, "owner");
    assert.match(person?.item ?? "", /name and date/);
    assert.ok(!s.signOff?.some((x) => /were checked by hand/.test(x.item) && x.state === "done"));
    const clean = releaseSummary({ ...(r as object), manual: [] } as never, []);
    assert.equal(clean.signOff?.find((x) => x.item === "No manual-check items are open")?.state, "done");
    assert.ok(!clean.signOff?.some((x) => /A person checked/.test(x.item)));
  });
});

describe("round 11 C4: a request slow only under load", () => {
  it("is timed again alone before it is reported", async () => {
    const { hangVerdict } = await import("../src/agents/web/signals.js");
    assert.equal(hangVerdict(22_000, [12_000, 12_000, 12_000]).kind, "slow");
    const load = hangVerdict(22_000, [300, 420, 380]);
    assert.equal(load.kind, "load");
    assert.equal(load.median, 380);
    assert.equal(hangVerdict(22_000, [300, 11_000, 400]).kind, "unsure");
    assert.match(hangVerdict(22_000, []).why, /send/);
  });
});

describe("round 11 C9: one status per testing type", () => {
  it("both Pairwise rows show the same result", async () => {
    const { handbookReport } = await import("../src/handbook.js");
    const r = { findings: [], agentStats: [], pages: [], tools: [{ id: "ai-tester", name: "AI tester", status: "done", types: [{ type: "Pairwise / combinatorial for forms", status: "passes", proof: "4 combinations, every pair covered" }] }] } as never;
    const rows = handbookReport(r, "website").rows;
    const a = rows.find((x) => x.name === "Pairwise testing");
    const b = rows.find((x) => x.name === "Pairwise / combinatorial for forms");
    assert.ok(a && b);
    assert.equal(a.status, b.status);
    assert.equal(a.status, "passes");
  });
});

describe("round 11 A2: a download link is a download", () => {
  it("says the file's type and size", async () => {
    const { downloadLine, fileKind, sizeText } = await import("../src/agents/web/download-info.js");
    assert.equal(fileKind("application/pdf"), "PDF");
    assert.equal(fileKind("application/octet-stream", "setup.exe"), "EXE file");
    assert.equal(sizeText(1_258_291), "1.2 MB");
    assert.equal(downloadLine({ type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", bytes: 34_000, name: "brochure.docx", status: 200 }), "Word document, 33 KB (brochure.docx)");
  });
});

describe("round 11: the corrected checks are listed as removed false alarms", () => {
  it("names the round 11 corrections", async () => {
    const { CHECKS_VERSION, correctionFor } = await import("../src/corrections.js");
    assert.ok(CHECKS_VERSION >= 12);
    assert.match(correctionFor(["hack:hidden-iframe@x"], 11)?.what ?? "", /ad, analytics/);
    assert.match(correctionFor(["testssl:ipv4_in_header@x"], 11)?.what ?? "", /cookie/);
    assert.equal(correctionFor(["axe:label@x"], 11), undefined);
  });
});

describe("round 11 A5: ad-heavy pages and Lighthouse NO_FCP", () => {
  it("blocks only hosts that serve ads, never analytics, chat, consent or form services", async () => {
    const { isAdNetwork, adBlockPatterns } = await import("../src/ad-hosts.js");
    assert.equal(isAdNetwork("https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js"), true);
    assert.equal(isAdNetwork("https://cdn.taboola.com/libtrc/loader.js"), true);
    assert.equal(isAdNetwork("https://ads.example.com/banner.js"), true);
    assert.equal(isAdNetwork("https://www.google-analytics.com/g/collect"), false);
    assert.equal(isAdNetwork("https://js.hsforms.net/forms/v2.js"), false);
    assert.equal(isAdNetwork("https://consent.cookiebot.com/uc.js"), false);
    assert.equal(isAdNetwork("https://notmedia.net/"), false);
    assert.ok(adBlockPatterns().includes("*googlesyndication.com*"));
  });

  it("tries Lighthouse once more only when the page did not paint or hung", async () => {
    const { secondTryHelps } = await import("../src/tools/lighthouse.js");
    assert.equal(secondTryHelps("NO_FCP: The page did not paint any content."), true);
    assert.equal(secondTryHelps("PAGE_HUNG"), true);
    assert.equal(secondTryHelps("ERRORED_DOCUMENT_REQUEST: Lighthouse was unable to reliably load the page (Status code: 500)"), false);
    assert.equal(secondTryHelps("DNS_FAILURE"), false);
  });

  it("does not load ad scripts during tasks, and still loads the site's own files", async () => {
    const { chromium } = await import("playwright");
    const { createServer } = await import("node:http");
    const { guard } = await import("../src/tester/safety.js");
    const server = createServer((req, res) => {
      if (req.url === "/app.js") return void res.writeHead(200, { "content-type": "text/javascript" }).end("window.ownLoaded = true;");
      res.writeHead(200, { "content-type": "text/html" }).end('<script src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js"></script><script src="/app.js"></script>');
    });
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    const browser = await chromium.launch();
    try {
      const context = await browser.newContext();
      await guard(context, "none");
      const page = await context.newPage();
      const blocked: string[] = [];
      page.on("requestfailed", (r) => blocked.push(`${r.url()} ${r.failure()?.errorText}`));
      await page.goto(`http://127.0.0.1:${(server.address() as { port: number }).port}/`);
      assert.equal(await page.evaluate("window.ownLoaded === true"), true, "the site's own script loads");
      assert.ok(blocked.some((b) => /googlesyndication.*BLOCKED_BY_CLIENT/.test(b)), blocked.join("; "));
    } finally {
      await browser.close();
      server.close();
    }
  });
});

describe("round 11 A11: missed bugs (HTTP 500, typos, CLS, a huge page)", () => {
  it("finds random typos with the dictionaries, and leaves good US and British English alone", async () => {
    const { findTypos, slipDistance } = await import("../src/agents/web/typos.js");
    assert.equal(slipDistance("teh", "the"), 1);
    assert.equal(slipDistance("servies", "services"), 1);
    const good = "We build websites, mobile apps and CRM software for small businesses. Our colour palette and organisation are customised for each client, and our team designs the user interface, writes the code and looks after hosting, SEO and digital marketing. Prices start at 25,000 rupees and we accept UPI.";
    assert.deepEqual(await findTypos(good), []);
    const bad = "Our servies are the best in the city. We deliver quailty webistes and mobile apps for every business. Support is availble around the clock, and we have delivered more than 200 projects for clients in healthcare, education, retail and real estate.";
    const typos = Object.fromEntries(await findTypos(bad));
    assert.match(typos.servies, /services/);
    assert.equal(typos.quailty, "quality");
    assert.equal(typos.webistes, "websites");
    assert.equal(typos.availble, "available");
    assert.deepEqual(await findTypos(bad, { lang: "hi" }), [], "a page in another language is not spell-checked");
  });

  it("names a server error on a call the page makes, apart from missing files", async () => {
    const { resourcesAgent } = await import("../src/agents/web/signals.js");
    const out = (await resourcesAgent.run({ url: "https://shop.test/", signals: { badResponses: ["500 https://shop.test/api/stats", "404 https://shop.test/logo.png"], failedRequests: [] } } as never)) as { rule: string; title: string }[];
    assert.deepEqual(out.map((x) => x.rule).sort(), ["broken-resource", "server-error-response"]);
    assert.match(out.find((x) => x.rule === "server-error-response")!.title, /failed on the server \(HTTP 500\)/);
    assert.match(out.find((x) => x.rule === "broken-resource")!.title, /image does not load/);
  });
});

describe("round 11 C3: send tests fill the form as a person would", () => {
  it("types again key by key, fills the list behind a custom dropdown and opens a custom dropdown", async () => {
    const { chromium } = await import("playwright");
    const { fillForm } = await import("../src/tester/forms.js");
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      await page.setContent(`<form id="f">
        <label>Name <input id="name" name="name" required></label>
        <label>Email <input id="email" name="email" type="email" required></label>
        <label>Message <textarea id="msg" name="message" required></textarea></label>
        <label>Service <select id="svc" name="service" required style="display:none"><option value="">Select a service</option><option value="web">Websites</option><option value="app">Apps</option></select></label>
        <div id="svc-ui" class="select2">Select a service</div>
        <div id="budget" role="combobox" aria-required="true" aria-label="Budget" tabindex="0" aria-expanded="false">Select…</div>
        <ul id="budget-list" role="listbox" hidden><li role="option">Under ₹50,000</li><li role="option">₹50,000 or more</li></ul>
        <input type="hidden" name="budget" id="budget-value">
        <button>Send</button>
      </form>
      <script>
        // The name box keeps only what was typed with real key presses (an input mask that listens to keys).
        var keys = 0, nameBox = document.getElementById("name");
        nameBox.addEventListener("keydown", function () { keys++; });
        nameBox.addEventListener("input", function () { if (!keys) setTimeout(function () { nameBox.value = ""; }, 0); });
        var b = document.getElementById("budget"), list = document.getElementById("budget-list");
        b.addEventListener("click", function () { list.hidden = false; b.setAttribute("aria-expanded", "true"); });
        list.addEventListener("click", function (e) { var o = e.target.closest("[role=option]"); if (!o) return; b.textContent = o.textContent; document.getElementById("budget-value").value = o.textContent; list.hidden = true; });
      </script>`);
      const { report } = await fillForm(page, "#f", { email: "glv.test@example.com" });
      assert.ok((await page.inputValue("#name")).length > 0, "the name was typed again key by key");
      assert.ok(report.retyped?.some((r) => /typed again key by key/.test(r)));
      assert.equal(await page.inputValue("#svc"), "web", "the list behind the custom dropdown got its first real choice");
      assert.equal(await page.inputValue("#budget-value"), "Under ₹50,000", "the custom dropdown was opened and an option picked");
      assert.deepEqual(report.unfilled, []);
      assert.equal(await page.evaluate(() => (document.getElementById("f") as HTMLFormElement).checkValidity()), true, "nothing left for \"Please fill out this field\"");
    } finally {
      await browser.close();
    }
  });
});

describe("round 11 C6, C7, A15/B6: titles with a number, the console line, a short report", () => {
  const f = (over: Partial<Finding>): Finding => ({ id: Math.random().toString(36).slice(2), category: "performance", severity: "medium", title: "t", detail: "Something is wrong here and it matters to visitors.", pageUrl: "https://shop.test/", rule: "r", ...over });
  const run = (findings: Finding[], notes: string[] = []): Run => ({ id: "run-2", projectId: "p1", url: "https://shop.test/", status: "done", createdAt: "2026-12-01T00:00:00Z", progress: [], result: { startUrl: "https://shop.test/", startedAt: "", finishedAt: "", pages: [{ url: "https://shop.test/", status: 200, title: "", loadMs: 1 }], findings, scores: { performance: 80 }, overallScore: 80, notes } } as Run);

  it("titles a slow-load bug with no LCP by its first metric with a number", async () => {
    const { bugList } = await import("../src/bugs.js");
    // Round 12 (Lucky 6): page weight is its own bug now, so the example uses Total Blocking Time.
    const bugs = bugList(run([f({ rule: "lighthouse:perf-tbt", title: "Total Blocking Time is 480 ms" }), f({ rule: "perf:dom-size", severity: "low", title: "Page has 6,018 elements (very large)" })]));
    const slow = bugs.find((b) => /^Pages load slowly/.test(b.title));
    assert.ok(slow, bugs.map((b) => b.title).join(" | "));
    assert.match(slow!.title, /Total Blocking Time is 480 ms \(should be under 200 ms\), and one more speed problem/);
  });

  it("says what the clean console and CSP check saw", async () => {
    const { consoleLine } = await import("../src/agents/web/console-clean.js");
    assert.match(consoleLine({ url: "https://shop.test/", before: [], after: [], accepted: "Accept all" }), /after accepting the cookie banner \("Accept all"\) and reloading: no errors and no CSP blocks/);
    assert.match(consoleLine({ url: "https://shop.test/", before: ["Refused to connect to 'https://x.test/' because it violates the following Content Security Policy directive"], after: ["Uncaught TypeError: x is undefined"], accepted: "" }), /as a new visitor \(no cookie banner to accept\): 1 error, 1 CSP block/);
  });

  it("keeps the report short: the top 15 bugs (round 12), the rest counted by area, and every task", async () => {
    const { reportHtml } = await import("../src/report-html.js");
    const many = Array.from({ length: 30 }, (_, i) => f({ rule: `rule-${i}`, category: i % 2 ? "seo" : "accessibility", severity: i < 3 ? "high" : "low", title: `Problem number ${i}`, pageUrl: `https://shop.test/p${i}` }));
    const html = reportHtml(run(many, ["Console and CSP, checked in a clean Chrome on https://shop.test/ as a new visitor (no cookie banner to accept): no errors and no CSP blocks."]), "Shop", "GLV");
    assert.match(html, /class="restcounts"/);
    assert.match(html, /The other 15 bugs, by area/);
    assert.match(html, /Console and CSP, checked in a clean Chrome/);
  });
});

/* ---------------------------------------------------------------- Wave 4: tool coverage (B7 to B14) */

import { chromium as wave4Chromium } from "playwright";
import { mkdtemp as w4mkdtemp, rm as w4rm, writeFile as w4writeFile, stat as w4stat } from "node:fs/promises";
import { tmpdir as w4tmpdir } from "node:os";
import w4path from "node:path";
import http from "node:http";
import { carriesFile, claimsOf, journeysLine, limitsOf, timingLine } from "../src/tester/tool-coverage.js";
import { makeEdgeFiles } from "../src/tester/edge-files.js";
import { makeFileSet } from "../src/tester/testfiles.js";
import { claimVerdict, deepToolCases, edgeVerdict, judge as w4judge, keyboardToolVerdict, MAX_TOOL_PAGES, planCases, toolTask } from "../src/tester/flows.js";
import { fileSendKind, FILE_SEND_JS, keyboardTool, tryControls } from "../src/tester/tool-controls.js";
import { looksBlank } from "../src/tester/outputs.js";
import type { RunData } from "../src/tester/runner.js";
import type { Component, PageInfo, SiteMap, TestCase } from "../src/tester/types.js";

const w4data = (over: Partial<RunData> = {}): RunData => ({ steps: [], outputs: [], consoleErrors: [], pageErrors: [], failedRequests: [], stopped: [], tracking: [], messages: [], downloads: 0, finalUrl: "https://t.test/", finalText: "", ms: 0, ...over }) as RunData;

describe("round 11 B10, B12, B14: limits, promises, time and size from the page's words", () => {
  it("reads the limits a tool page states", () => {
    const l = limitsOf("Drop PDFs here. Up to 10 files · 50 MB per file. PDFs up to 200 pages.");
    assert.equal(l.files, 10);
    assert.equal(l.mb, 50);
    assert.equal(l.pages, 200);
    assert.equal(limitsOf("Max file size: 2 GB").mb, 2000);
    assert.deepEqual(limitsOf("Convert JPG to PDF in seconds").said, []);
  });

  it("reads the promises, and only the real ones", () => {
    const kinds = claimsOf("100% free, no sign-up needed. Your files never leave your device: everything works in your browser. Files are deleted after 1 hour. No watermarks.").map((c) => c.kind);
    for (const k of ["in-browser", "no-signup", "free", "deleted-after", "no-watermark"]) assert.ok(kinds.includes(k as never), k);
    assert.deepEqual(claimsOf("Start your free trial today. Upload limit: 10 files.").map((c) => c.kind), []);
  });

  it("spots a file's own bytes in a send, and not a header alone", () => {
    const file = Buffer.from(Array.from({ length: 5000 }, (_, i) => (i * 7919) % 251));
    assert.ok(carriesFile(Buffer.concat([Buffer.from("--boundary\r\n"), file, Buffer.from("\r\n--boundary--")]), file));
    assert.ok(!carriesFile(Buffer.concat([file.subarray(0, 40), Buffer.alloc(4000)]), file));
    assert.equal(fileSendKind(5000, [5000, 12]), "file");
    assert.equal(fileSendKind(64_000, [5000]), "data");
    assert.equal(fileSendKind(300, [5000]), undefined);
  });

  it("says how long a conversion took, and flags a slow one", () => {
    assert.equal(timingLine(4200, 250_000, 90_000), "The tool took 4.2 s for 250 KB and gave back 90 KB.");
    assert.match(timingLine(41_000, 3_000_000), /41\.0 s for 3\.0 MB \(slow: over 30 s\)/);
  });

  it("says how many tool pages had their main journey run (Journeys covered X of Y)", () => {
    const page = (url: string, upload: boolean) => ({ url, title: url, heading: url, kind: "tool", components: upload ? [{ kind: "file-upload", label: "Upload" }] : [], excerpt: "" }) as unknown as PageInfo;
    const site = { pages: [page("https://t.test/a", true), page("https://t.test/b", true), page("https://t.test/c", false)] } as unknown as SiteMap;
    const line = journeysLine(site, [
      { kind: "upload-convert", url: "https://t.test/a", status: "passed" },
      { kind: "upload-convert", url: "https://t.test/b", status: "blocked" },
    ]);
    assert.match(line ?? "", /^Journeys covered: 1 of 2 tool pages/);
    assert.match(line ?? "", /Not covered: https:\/\/t\.test\/b/);
  });

  it("never calls a busy photo blank, only a flat one", () => {
    assert.equal(looksBlank("png", 1_500, 1_000_000), true);
    assert.equal(looksBlank("png", 400_000, 1_000_000), false);
    assert.equal(looksBlank("jpg", 2_000, 10_000), false);
  });
});

describe("round 11 B7, B9: every tool page, and the awkward files", () => {
  let dir = "";
  it("makes the awkward-file library for a PDF tool, at the page's own limits", async () => {
    dir = await w4mkdtemp(w4path.join(w4tmpdir(), "glv-edge-"));
    const set = await makeFileSet(dir, "application/pdf", 3, "Merge PDF");
    const edge = await makeEdgeFiles(set, dir, { files: 3, mb: 2, pages: 20 });
    const kinds = edge.map((e) => e.kind);
    for (const k of ["empty", "damaged", "password", "scanned", "long", "unicode-name", "long-name", "same-name", "near-limit", "over-limit", "over-pages", "many"]) assert.ok(kinds.includes(k as never), k);
    const empty = edge.find((e) => e.kind === "empty")!;
    assert.equal((await w4stat(empty.files[0].path)).size, 0);
    const near = edge.find((e) => e.kind === "near-limit")!;
    assert.ok((await w4stat(near.files[0].path)).size < 2_000_000 && (await w4stat(near.files[0].path)).size > 1_500_000);
    const over = edge.find((e) => e.kind === "over-limit")!;
    assert.ok((await w4stat(over.files[0].path)).size > 2_000_000);
    assert.equal(edge.find((e) => e.kind === "many")!.files.length, 4);
    const same = edge.find((e) => e.kind === "same-name")!;
    assert.equal(w4path.basename(same.files[0].path), w4path.basename(same.files[1].path));
    assert.notEqual(same.files[0].path, same.files[1].path);
    assert.match(edge.find((e) => e.kind === "unicode-name")!.files[0].name, /रिपोर्ट/);
    await w4rm(dir, { recursive: true, force: true });
  });

  it("plans the main journey on up to 40 tool pages, and the deeper tests on the first 6", async () => {
    dir = await w4mkdtemp(w4path.join(w4tmpdir(), "glv-plan-"));
    const set = await makeFileSet(dir, "application/pdf", 3, "Compress PDF");
    set.edge = await makeEdgeFiles(set, dir, {});
    set.claims = claimsOf("Works in your browser. No sign-up.");
    const comp: Component = { kind: "file-upload", label: "Upload: PDF", selector: "#f", meta: { multiple: false } } as Component;
    const pages = Array.from({ length: 45 }, (_, i) => ({ url: `https://t.test/tool-${i}`, title: `Compress PDF ${i}`, heading: `Compress PDF ${i}`, kind: "tool", components: [comp], excerpt: "" }) as unknown as PageInfo);
    const fileSets = new Map(pages.map((p) => [`${p.url}|#f`, set] as const));
    const cases = planCases({ site: { pages, purpose: "PDF tools", start: pages[0].url } as unknown as SiteMap, fileSets, sendForms: false, product: "website" });
    assert.equal(cases.filter((c) => c.kind === "upload-convert").length, MAX_TOOL_PAGES);
    assert.equal(cases.filter((c) => c.kind === "upload-wrong-type").length, 10);
    assert.equal(cases.filter((c) => c.kind === "tool-keyboard").length, 6);
    assert.equal(cases.filter((c) => c.kind === "tool-controls").length, 6);
    assert.equal(cases.filter((c) => c.kind === "tool-claim").length, 6);
    // B13: the main task in Firefox and WebKit on the first 2 tool pages.
    const engines = cases.filter((c) => c.kind === "tool-browser");
    assert.deepEqual(engines.map((c) => c.engine), ["firefox", "webkit", "firefox", "webkit"]);
    assert.ok(engines.every((c) => c.severity === "medium" && c.steps.some((s) => s.do === "download")));
    // A one-file picker gets no "same name" or "too many" files.
    const edgeKinds = cases.filter((c) => c.kind === "upload-edge" && c.url === pages[0].url).map((c) => c.edge?.kind);
    assert.ok(edgeKinds.includes("password") && edgeKinds.includes("damaged") && !edgeKinds.includes("same-name"));
    const claim = cases.find((c) => c.kind === "tool-claim")!;
    assert.deepEqual(claim.claims?.map((c) => c.kind).sort(), ["in-browser", "no-signup"]);
    await w4rm(dir, { recursive: true, force: true });
  });

  it("hands a file with a Hindi or Chinese name to the picker as its bytes, so the page really gets it", async () => {
    const { pickerFiles } = await import("../src/tester/testfiles.js");
    dir = await w4mkdtemp(w4path.join(w4tmpdir(), "glv-uni-"));
    const plain = w4path.join(dir, "a.png");
    const odd = w4path.join(dir, "रिपोर्ट 测试 año GLV.png");
    const { writeFile: wf } = await import("node:fs/promises");
    await wf(plain, Buffer.from([1, 2, 3]));
    await wf(odd, Buffer.from([4, 5]));
    assert.deepEqual(await pickerFiles(plain), [plain]);
    const both = (await pickerFiles([plain, odd])) as { name: string; mimeType: string; buffer: Buffer }[];
    assert.deepEqual(both.map((f) => [f.name, f.mimeType, f.buffer.length]), [["a.png", "image/png", 3], ["रिपोर्ट 测试 año GLV.png", "image/png", 2]]);
    await w4rm(dir, { recursive: true, force: true });
  });

  it("expects a JPG to work only where the picker takes JPGs", async () => {
    const { takesType } = await import("../src/tester/flows.js");
    assert.equal(takesType("image/png,image/jpeg", "image/jpeg", ".jpg"), true);
    assert.equal(takesType(".png, .jpeg", "image/jpeg", ".jpg"), true);
    assert.equal(takesType("image/*", "image/jpeg", ".jpg"), true);
    assert.equal(takesType("", "image/jpeg", ".jpg"), true);
    assert.equal(takesType("image/png", "image/jpeg", ".jpg"), false);
  });

  it("puts an awkward file next to a good one for a merge tool", async () => {
    dir = await w4mkdtemp(w4path.join(w4tmpdir(), "glv-merge-"));
    const set = await makeFileSet(dir, "application/pdf", 3, "Merge PDF");
    set.edge = await makeEdgeFiles(set, dir, {});
    const p = { url: "https://t.test/merge", title: "Merge PDF", heading: "Merge PDF", components: [] } as unknown as PageInfo;
    const c = { kind: "file-upload", label: "Upload", selector: "#f", meta: { multiple: true } } as unknown as Component;
    const cases = deepToolCases(p, c, set, toolTask(p, c, set));
    const damaged = cases.find((x) => x.edge?.kind === "damaged")!;
    const up = damaged.steps.find((s) => s.do === "upload") as { files: string[] };
    assert.equal(up.files.length, 2);
    assert.ok(cases.some((x) => x.edge?.kind === "same-name"));
    await w4rm(dir, { recursive: true, force: true });
  });
});

describe("round 11 B9, B12, B13: verdicts", () => {
  const edgeCase = (kind: string, want: "result" | "refuse" | "either"): TestCase => ({ id: "e1", kind: "upload-edge", title: "t", why: "", url: "https://t.test/", steps: [{ do: "upload", target: "#f", files: ["a"] }], expected: "A clear message.", severity: "low", by: "rules", edge: { kind, want, label: `A ${kind} file` } });
  const failed = (error: string) => ({ n: 3, text: "Wait for the result", ok: false, ms: 1, error });

  it("an empty or damaged file: a clear message passes, a crash or a 500 is a bug, silence is a small one", () => {
    assert.equal(edgeVerdict(edgeCase("empty", "refuse"), w4data(), failed('The page said: "The file is empty."'), [], []).status, "passed");
    const crash = edgeVerdict(edgeCase("damaged", "refuse"), w4data({ pageErrors: ["TypeError: x is undefined"] }), failed("No file came back: nothing downloaded"), [], []);
    assert.equal(crash.status, "failed");
    assert.equal(crash.severity, "medium");
    const server = edgeVerdict(edgeCase("damaged", "refuse"), w4data({ failedRequests: ["500 POST https://t.test/convert"] }), failed("No file came back: nothing downloaded"), [], []);
    assert.match(server.actual, /server failed \(500 POST/);
    const silent = edgeVerdict(edgeCase("empty", "refuse"), w4data(), failed("No file came back: nothing downloaded and no Download button appeared within 90 s"), [], []);
    assert.equal(silent.status, "failed");
    assert.equal(silent.severity, "low");
  });

  it("a good file with an odd name must work; refusing it is a bug", () => {
    const ok = edgeVerdict(edgeCase("unicode-name", "result"), w4data({ outputs: [{ file: "o.pdf", name: "o.pdf", bytes: 900, type: "pdf", checks: [{ ok: true, text: "It is a real PDF" }] }] as never }), undefined, [], ["It is a real PDF"]);
    assert.equal(ok.status, "passed");
    const refused = edgeVerdict(edgeCase("unicode-name", "result"), w4data(), failed('The page said: "Invalid file name"'), [], []);
    assert.equal(refused.status, "failed");
    assert.equal(refused.severity, "medium");
  });

  it("reads the page's words, not our file names: \"glv-damaged.pdf: 1 pages\" is not a refusal", async () => {
    const { saysFailed } = await import("../src/tester/tool-steps.js");
    assert.equal(saysFailed("glv-damaged.pdf: 1 pages. Click the pages to remove."), false);
    assert.equal(saysFailed("Reading glv-password-protected.pdf…"), false);
    assert.equal(saysFailed("This PDF is damaged and cannot be opened."), true);
    assert.equal(saysFailed("big.pdf is larger than 25 MB. Please choose a smaller file."), true);
    const v = edgeVerdict(edgeCase("damaged", "refuse"), w4data({ messages: ["glv-damaged.pdf: 1 pages. Click the pages to remove."] }), failed('The "Remove pages" button stayed disabled for 45 s'), [], []);
    assert.equal(v.status, "blocked");
  });

  it("a merge tool that drops the wrong file and asks for more did refuse it", () => {
    const tc: TestCase = { id: "w", kind: "upload-wrong-type", title: "t", why: "", url: "https://t.test/", steps: [], expected: "", severity: "medium", by: "rules" };
    const ran = [{ n: 1, text: "Upload", ok: true, ms: 1 }, { n: 2, text: "Press Merge PDF", ok: true, ms: 1 }];
    assert.equal(w4judge(tc, w4data({ steps: ran, messages: ["Add at least 2 PDFs to merge."] })).status, "passed");
    assert.equal(w4judge(tc, w4data({ steps: ran, messages: ["The step at least worked"] })).status, "failed");
    assert.equal(w4judge(tc, w4data({ steps: [{ n: 1, text: "Press", ok: false, ms: 1, error: 'The page said: "This file could not be read as a PDF."' }] })).status, "passed");
  });

  it("a greyed-out button with no message after a damaged file is for a person, never a bug", () => {
    const v = edgeVerdict(edgeCase("damaged", "refuse"), w4data(), failed('The "Compress" button stayed disabled for 45 s'), [], []);
    assert.equal(v.status, "blocked");
    assert.match(v.actual, /^Needs manual check/);
  });

  const claimCase = (kinds: string[]): TestCase => ({ id: "c1", kind: "tool-claim", title: "t", why: "", url: "https://t.test/", steps: [], expected: "", severity: "medium", by: "rules", claims: kinds.map((k) => ({ kind: k, said: `said ${k}`, how: "" })) });
  const uploadStep = { n: 1, text: "Upload a.pdf", ok: true, ms: 1 };

  it("a tool that says it works in the browser must not send the file", () => {
    const bad = claimVerdict(claimCase(["in-browser"]), w4data({ steps: [uploadStep], fileSentTo: ['POST https://t.test/upload ("a.pdf", 12 KB)'] }), undefined);
    assert.equal(bad.status, "failed");
    assert.match(bad.actual, /the file itself was sent to a server: POST https:\/\/t\.test\/upload/);
    const good = claimVerdict(claimCase(["in-browser"]), w4data({ steps: [uploadStep] }), undefined);
    assert.equal(good.status, "passed");
    const unsure = claimVerdict(claimCase(["in-browser"]), w4data({ steps: [uploadStep], dataSentTo: ["POST https://t.test/save (80 KB)"] }), undefined);
    assert.equal(unsure.status, "blocked");
    // The upload never happened: nothing was proved.
    assert.equal(claimVerdict(claimCase(["in-browser"]), w4data(), failed("Could not find the file picker")).status, "blocked");
  });

  it('"free, no sign-up" fails only when the task stops at a sign-in or payment wall', () => {
    const wall = claimVerdict(claimCase(["no-signup"]), w4data({ messages: ["Sign in to download your file"] }), failed("No file came back"));
    assert.equal(wall.status, "failed");
    assert.match(wall.actual, /stopped at "Sign in to download"/);
    // A "Sign in" link in the menu is not a wall.
    const menu = claimVerdict(claimCase(["no-signup"]), w4data({ finalText: "Home Tools Sign in Pricing" }), undefined);
    assert.equal(menu.status, "passed");
    assert.equal(claimVerdict(claimCase(["secure"]), w4data({ insecureSends: ["POST http://t.test/upload"] }), undefined).status, "failed");
  });

  it("keyboard only: a picker nobody can reach is a bug; one the test did not recognise is for a person", () => {
    const k = (over: object) => w4data({ keyboardTool: { reachedPicker: false, reachedButton: false, announced: "", resultShown: false, tabs: 120, notes: [], ...over } });
    assert.equal(keyboardToolVerdict(k({ pickerReach: "unreachable" })).status, "failed");
    assert.equal(keyboardToolVerdict(k({ pickerReach: "button" })).status, "blocked");
    assert.equal(keyboardToolVerdict(k({ pickerReach: "input", pickerTried: 1 })).severity, "medium");
    const quiet = keyboardToolVerdict(k({ reachedPicker: true, reachedButton: true, resultShown: true }));
    assert.equal(quiet.status, "failed");
    assert.equal(quiet.severity, "low");
    assert.equal(keyboardToolVerdict(k({ reachedPicker: true, reachedButton: true, resultShown: true, announced: "Your PDF is ready" })).status, "passed");
    assert.equal(keyboardToolVerdict(k({ reachedPicker: true, buttonDisabled: true })).status, "blocked");
  });

  it("Firefox or WebKit missing where the test ran is Could not test, never a bug", () => {
    const tc: TestCase = { id: "b1", kind: "tool-browser", title: "t", why: "", url: "https://t.test/", steps: [], expected: "", severity: "medium", by: "rules", engine: "webkit" };
    const missing = w4judge(tc, w4data({ engineMissing: "browserType.launch: Executable doesn't exist" }));
    assert.equal(missing.status, "blocked");
    assert.match(missing.actual, /^Could not test: WebKit \(Safari's engine\) is not installed where this test ran/);
    const broke = w4judge({ ...tc, engine: "firefox" }, w4data({ steps: [{ n: 2, text: "Download the result", ok: false, ms: 1, error: "No file came back" }] }));
    assert.equal(broke.status, "failed");
    assert.equal(broke.severity, "medium");
    assert.match(broke.actual, /^In Firefox: Download the result: No file came back/);
  });
});

describe("round 11 B11, B12, B13 in a real browser", () => {
  // A small tool page: an options list, a working "Rotate" and a broken "Flip" button, a switch, a
  // file picker (visible to the keyboard or hidden behind a label), a main button and a status line.
  const page = (o: { hidden?: boolean; announce?: boolean; upload?: boolean }) => `<!doctype html><html lang="en"><head><title>Rotate PDF</title></head><body>
<header><nav><a href="/">Home</a><button>Sign in</button></nav></header>
<main><h1>Rotate PDF</h1><p>Works in your browser.</p>
<div class="tool"><div class="drop">Drop a PDF or <label for="f">choose a file</label>
<input id="f" type="file" accept="application/pdf" ${o.hidden ? 'style="display:none"' : 'style="position:absolute;opacity:0;width:1px;height:1px"'}></div>
<select id="angle"><option>90°</option><option>180°</option></select>
<label><input type="checkbox" id="all"> All pages</label>
<button id="rot" type="button">Rotate left</button><button id="flip" type="button">Flip</button>
<button id="go" class="btn primary">Rotate PDF</button><p id="msg" ${o.announce ? 'role="status"' : ""}></p><a id="dl" style="display:none" download="r.pdf">Download</a></div>
<section class="faq"><button>What is this?</button></section></main>
<script>
document.getElementById("flip").onclick = function () { null.flip(); };
document.getElementById("go").onclick = async function () {
  var f = document.getElementById("f").files[0];
  if (!f) return;
  ${o.upload ? 'var fd = new FormData(); fd.append("file", f); await fetch("/up", { method: "POST", body: fd });' : ""}
  document.getElementById("msg").textContent = "Done! Your PDF is ready.";
  var a = document.getElementById("dl"); a.href = URL.createObjectURL(new Blob(["%PDF-1.4"], { type: "application/pdf" })); a.style.display = "inline";
};
</script></body></html>`;
  let srv: http.Server;
  let base = "";
  let pdf = "";
  let dir = "";
  const got: string[] = [];
  // Launched on first use, so a run that filters these tests out does not leave a browser open.
  let launched: ReturnType<typeof wave4Chromium.launch> | undefined;
  const browserP = { then: <T>(f: (b: Awaited<ReturnType<typeof wave4Chromium.launch>>) => T) => (launched ??= wave4Chromium.launch()).then(f) };
  it("starts a local tool site", async () => {
    dir = await w4mkdtemp(w4path.join(w4tmpdir(), "glv-w4-"));
    pdf = w4path.join(dir, "glv-test.pdf");
    await w4writeFile(pdf, Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.from(Array.from({ length: 3000 }, (_, i) => (i * 31) % 256))]));
    srv = http.createServer((q, s) => {
      if (q.method === "POST") {
        got.push(q.url ?? "");
        q.resume();
        q.on("end", () => s.end("ok"));
        return;
      }
      const u = new URL(q.url ?? "/", "http://x");
      s.setHeader("content-type", "text/html");
      s.end(page({ hidden: u.searchParams.has("hidden"), announce: u.searchParams.has("announce"), upload: u.searchParams.has("upload") }));
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(srv.address() as { port: number }).port}/`;
  });

  it("presses each control once and names the broken one (confirmed by a second press)", async () => {
    const b = await browserP;
    const p = await b.newPage();
    const errors: string[] = [];
    p.on("pageerror", (e) => errors.push(e.message));
    await p.goto(base);
    await p.setInputFiles("#f", pdf);
    const rep = await tryControls(p, errors);
    assert.equal(rep.total, 4, rep.tried.join(", "));
    assert.ok(rep.tried.some((t) => /Rotate left/.test(t)));
    assert.ok(!rep.tried.some((t) => /Sign in|What is this|Rotate PDF \(/.test(t)), rep.tried.join(", "));
    assert.match(rep.broke ?? "", /"Flip" caused a page error \(twice, on two presses\)/);
    await p.close();
  });

  it("uses the tool with the keyboard only, and hears the result announced", async () => {
    const b = await browserP;
    const p = await b.newPage();
    await p.goto(`${base}?announce`);
    const k = await keyboardTool(p, [pdf]);
    assert.ok(k.reachedPicker, k.notes.join("; "));
    assert.ok(k.reachedButton, k.notes.join("; "));
    assert.ok(k.resultShown);
    assert.match(k.announced, /Your PDF is ready/);
    assert.equal(keyboardToolVerdict(w4data({ keyboardTool: k })).status, "passed");
    await p.close();
  });

  it("finds a picker hidden behind a label, which the keyboard cannot reach", async () => {
    const b = await browserP;
    const p = await b.newPage();
    await p.goto(`${base}?hidden`);
    const k = await keyboardTool(p, [pdf]);
    assert.equal(k.reachedPicker, false);
    assert.equal(k.pickerReach, "unreachable");
    assert.equal(keyboardToolVerdict(w4data({ keyboardTool: k })).status, "failed");
    await p.close();
  });

  it("sees a page send the file itself, which the network log alone cannot", async () => {
    const b = await browserP;
    const ctx = await b.newContext();
    const sent: { url: string; size: number }[] = [];
    await ctx.exposeBinding("__glvFileSent", (_s, info: { url: string; size: number }) => sent.push(info));
    await ctx.addInitScript(FILE_SEND_JS);
    const p = await ctx.newPage();
    await p.goto(`${base}?upload`);
    await p.setInputFiles("#f", pdf);
    await p.click("#go");
    await p.waitForTimeout(800);
    assert.equal(got.length, 1);
    assert.equal(sent.length, 1);
    assert.equal(fileSendKind(sent[0].size, [(await w4stat(pdf)).size]), "file");
    // The same page without the upload sends nothing.
    sent.length = 0;
    await p.goto(base);
    await p.setInputFiles("#f", pdf);
    await p.click("#go");
    await p.waitForTimeout(500);
    assert.equal(sent.length, 0);
    await ctx.close();
  });

  it("stops the local tool site", async () => {
    if (launched) await (await launched).close();
    await new Promise<void>((r) => srv.close(() => r()));
    await w4rm(dir, { recursive: true, force: true });
  });
});

describe("round 11 C-B1, C-B2, C-B3: what to connect, one permission screen, two tabs", () => {
  it("says what to connect for a type that was not part of the test", async () => {
    const { needsLine } = await import("../src/handbook-needs.js");
    const { TOOLS, describeTool } = await import("../src/tools/index.js");
    const infos = TOOLS.map(describeTool);
    assert.match(needsLine(["k8s"], [], infos), /^Needs: the client's SSH server connection \(project > Connections\)/);
    assert.match(needsLine(["payments"], [], infos), /test-mode keys/);
    assert.match(needsLine(["k6"], [], infos), /written permission for load tests/);
    assert.match(needsLine([], ["seo.titles"], infos), /^Not chosen for this test: switch on its checks/);
    const { handbookReport } = await import("../src/handbook.js");
    const report = handbookReport({ findings: [], agentStats: [], tools: [] } as never, "website", infos);
    const off = report.rows.filter((r) => r.status === "off");
    assert.ok(off.length > 10);
    assert.ok(off.every((r) => r.needs && r.needs.length > 20), off.filter((r) => !r.needs).map((r) => r.name).join(", "));
    assert.equal(handbookReport({ findings: [], agentStats: [], tools: [] } as never, "website").rows.some((r) => r.needs), false);
  });

  it("lists every test that needs permission, with safe limits, and what this project has", async () => {
    const { permissionGroups } = await import("../src/permission-tests.js");
    const { TOOLS, describeTool, unlockedTools } = await import("../src/tools/index.js");
    const infos = TOOLS.map(describeTool);
    const until = new Date(Date.now() + 86_400_000).toISOString();
    const groups = permissionGroups(infos, [{ kinds: ["load"], status: "active", until, maxUsers: 50, maxMinutes: 10 }]);
    const load = groups.find((g) => g.kind === "load")!;
    assert.equal(load.status, "unlocked");
    assert.match(load.limits ?? "", /up to 50 users at once, 10 minutes/);
    assert.ok(load.tests.some((t) => /k6 load test/.test(t.name) && /25 users by default/.test(t.limit)));
    assert.ok(load.tests.some((t) => /Soak/.test(t.name)) && load.tests.some((t) => /Spike/.test(t.name)) && load.tests.some((t) => /Stress/.test(t.name)));
    const attack = groups.find((g) => g.kind === "attack")!;
    assert.equal(attack.status, "locked");
    assert.ok(attack.tests.some((t) => /chatbot red team/i.test(t.name)) && attack.tests.some((t) => /ZAP/.test(t.name)));
    // Once recorded, the unlocked tests join a test started by hand (never one needing a file or a manual start).
    const perm = [{ id: "p1", kinds: ["load"], hosts: ["t.test"], from: new Date(Date.now() - 1000).toISOString(), until, maxUsers: 50, maxMinutes: 10, proofs: {} }] as never;
    const added = unlockedTools("website", perm, []).map((c) => c.id);
    assert.ok(added.includes("k6"), added.join(","));
    assert.ok(!added.includes("jmeter"), "JMeter needs a test plan file");
    assert.ok(!added.includes("zap-active"), "no attack permission");
    assert.deepEqual(unlockedTools("website", [], []), []);
  });

  it("two tabs: after signing out in one, the next click in the other asks to sign in", async () => {
    const { runCase } = await import("../src/tester/runner.js");
    const { judge } = await import("../src/tester/flows.js");
    const sessions = new Set<string>(["s1"]);
    const srv = http.createServer((q, s) => {
      const sid = /sid=(\w+)/.exec(q.headers.cookie ?? "")?.[1];
      const u = new URL(q.url ?? "/", "http://x");
      s.setHeader("content-type", "text/html");
      if (u.pathname === "/logout") {
        if (sid) sessions.delete(sid);
        s.setHeader("set-cookie", "sid=; Max-Age=0; Path=/");
        return s.end("<h1>Signed out</h1><a href='/login'>Sign in</a>");
      }
      if (u.pathname === "/login") return s.end("<h1>Sign in</h1><form><input name=u><input type=password name=p><button>Sign in</button></form>");
      if (!sid || !sessions.has(sid)) {
        s.statusCode = 302;
        s.setHeader("location", "/login");
        return s.end();
      }
      s.end(`<nav><a href="/app">Dashboard</a> <a href="/app/leads">Leads</a> <a href="/logout">Sign out</a></nav><h1>${u.pathname === "/app" ? "Dashboard" : "Leads"}</h1>`);
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const origin = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
    const dir = await w4mkdtemp(w4path.join(w4tmpdir(), "glv-tabs-"));
    const statePath = w4path.join(dir, "state.json");
    await w4writeFile(statePath, JSON.stringify({ cookies: [{ name: "sid", value: "s1", domain: "127.0.0.1", path: "/", expires: -1, httpOnly: false, secure: false, sameSite: "Lax" }], origins: [] }));
    const b = await wave4Chromium.launch();
    try {
      const tc: TestCase = { id: "two-tabs", kind: "two-tabs", title: "Two tabs", why: "", url: `${origin}/app`, steps: [{ do: "page-ok" }, { do: "other-tab-signout" }, { do: "app-link" }, { do: "wait", ms: 500 }, { do: "needs-login", heading: "Dashboard" }], expected: "", severity: "medium", by: "rules", signedIn: true };
      const d = await runCase(tc, { browser: b, artifactsDir: dir, mode: "forms", log: () => {}, storageState: statePath, pause: 50 });
      const v = judge(tc, d);
      assert.equal(v.status, "passed", `${v.actual} ${JSON.stringify(d.steps.map((x) => [x.text, x.ok, x.error]))}`);
      assert.equal(sessions.size, 0, "the second tab really signed out");
    } finally {
      await b.close();
      await new Promise<void>((r) => srv.close(() => r()));
      await w4rm(dir, { recursive: true, force: true });
    }
  });
});
