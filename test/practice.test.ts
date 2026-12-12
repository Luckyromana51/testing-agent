import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { chromium, type Browser } from "playwright";
import { keyboardAgent, screenReaderAgent } from "../src/agents/web/a11y.js";
import { corsAgent } from "../src/agents/web/audit.js";
import { spellingAgent } from "../src/agents/web/handbook-web.js";
import { CONFIDENTIAL_RE, exposedFilesAgent, LISTING_RE, listingFiles, PRIVATE_FILE, robotsFolders } from "../src/agents/web/site.js";
import { apiCallsOf } from "../src/agents/web/network.js";
import { CHECKS_VERSION, correctionFor } from "../src/corrections.js";
import { compareWithHuman, parseHumanList, similarity } from "../src/human-compare.js";
import { isLocalCopy, localCopyNote } from "../src/infra-noise.js";
import { accessibilityFindings } from "../src/runner/checks/accessibility.js";
import { linkedAddress, normaliseUrl } from "../src/runner/urls.js";
import { baselineKey } from "../src/runner/visual.js";
import { COMPONENTS_JS } from "../src/tester/discover.js";
import { judge } from "../src/tester/flows.js";
import { verifiedDone } from "../src/tester/forms.js";
import { runCase, selectorParts } from "../src/tester/runner.js";
import type { TestCase } from "../src/tester/types.js";

/*
 * Item 20 (Lucky: "run the tool on the public practice sites"): the-internet, Sauce Demo, OWASP Juice
 * Shop and W3C's BAD demo, run locally on 11 December 2026. These are the false alarms and misses those
 * runs showed, each pinned down so it stays fixed.
 */

const listen = (s: Server) => new Promise<string>((ok) => s.listen(0, "127.0.0.1", () => ok(`http://127.0.0.1:${(s.address() as AddressInfo).port}`)));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const bug = (x: Record<string, unknown>): any => ({ id: "B", key: "x|x", title: "", severity: "medium", category: "accessibility", pages: [], why: "", steps: [], expected: "", actual: "", ...x });

describe("practice sites: pure rules", () => {
  it("opens a link as the site wrote it (trailing slash kept), and keys it without", () => {
    assert.equal(linkedAddress("http://h.test/add_remove_elements/"), "http://h.test/add_remove_elements/");
    assert.equal(normaliseUrl("http://h.test/add_remove_elements/"), "http://h.test/add_remove_elements");
    assert.equal(linkedAddress("http://h.test/about#team"), "http://h.test/about");
    assert.equal(linkedAddress("http://h.test/"), "http://h.test/");
  });

  it("a copy on this computer turns live-site-only checks into a note", () => {
    assert.ok(isLocalCopy("http://127.0.0.1:9292/"));
    assert.ok(isLocalCopy("http://shop.test/"));
    assert.ok(isLocalCopy("http://192.168.1.20/"));
    assert.ok(!isLocalCopy("https://glvinfotechsolutions.com/"));
    const f = { rule: "sec:password-over-http", severity: "critical", title: "Password field without HTTPS", detail: "x" };
    assert.equal(localCopyNote(f, "http://127.0.0.1:9292/").severity, "info");
    assert.match(localCopyNote(f, "http://127.0.0.1:9292/").title, /local copy/);
    assert.equal(localCopyNote(f, "http://example.com/").severity, "critical");
    assert.equal(localCopyNote({ ...f, rule: "axe:label" }, "http://127.0.0.1/").severity, "critical");
  });

  it("each screen of a one-page app has its own approved picture", () => {
    assert.notEqual(baselineKey("http://h.test/#/basket", "desktop" as never), baselineKey("http://h.test/#/login", "desktop" as never));
    assert.equal(baselineKey("http://h.test/about#team", "desktop" as never), baselineKey("http://h.test/about", "desktop" as never));
  });

  it('"Email verified." is not a form waiting for a code', () => {
    assert.ok(verifiedDone("Email verified."));
    assert.ok(verifiedDone("Your email is confirmed"));
    assert.ok(!verifiedDone("Please verify your email first"));
    assert.ok(!verifiedDone("Email not verified"));
    assert.ok(!verifiedDone("Enter the 6-digit code we sent to verify"));
  });

  it("exposure checks: listings, robots folders, private files, confidential words", () => {
    assert.ok(LISTING_RE.test("<title>listing directory /ftp/</title>"));
    assert.ok(LISTING_RE.test("<title>Index of /uploads</title>"));
    assert.ok(LISTING_RE.test("<title>Directory listing for /</title>"));
    assert.ok(!LISTING_RE.test("<title>Our folders</title>"));
    assert.deepEqual(robotsFolders("User-agent: *\nDisallow: /ftp\nDisallow: /\nDisallow: /*.pdf$\nDisallow: /admin/"), ["/ftp", "/admin/"]);
    assert.deepEqual(listingFiles('<a href="../">..</a><a href="a.md">a</a><a href="sub/">s</a><a href="https://x">x</a><a href="a.md">a</a>'), ["a.md", "sub/"]);
    for (const f of ["incident-support.kdbx", "package.json.bak", "server.key", "dump.sql", "access.log", "id_rsa", "passwords.txt"]) assert.ok(PRIVATE_FILE.test(f), f);
    for (const f of ["legal.md", "brochure.pdf", "logo.png", "keyboard.html"]) assert.ok(!PRIVATE_FILE.test(f), f);
    assert.ok(CONFIDENTIAL_RE.test("# Planned Acquisitions\n> This document is confidential! Do not distribute!"));
    assert.ok(!CONFIDENTIAL_RE.test("We keep your data confidential and never sell it."));
  });

  it("the checks corrected by the practice runs are listed as removed false alarms, not fixed", () => {
    assert.equal(CHECKS_VERSION, 11);
    assert.match(correctionFor(["page-error-status@x"], 10)?.what ?? "", /401/);
    assert.match(correctionFor(["sec:password-over-http@x"], 10)?.what ?? "", /local|private network/);
    assert.match(correctionFor(["a11y:keyboard-trap@x"], 10)?.what ?? "", /shadow/);
    assert.equal(correctionFor(["axe:label@x"], 10), undefined);
  });
});

describe("practice sites: the answer-key matcher", () => {
  it("a line that names a kind of problem matches only a bug of that kind", () => {
    const lang = { page: "/before/home.html", text: "no language set on the page (html lang missing)" };
    const alt = { page: "/before/home.html", text: "image without any alt text (teaser_right1.jpg)" };
    const onPage = (x: Record<string, unknown>) => bug({ pages: ["http://h.test/before/home.html"], ...x });
    assert.ok(similarity(lang, onPage({ key: "axe:html-has-lang|x", title: "<html> element must have a lang attribute" })) > 2);
    assert.equal(similarity(alt, onPage({ key: "news:no-og-image|x", title: "No social/Discover image (og:image)", category: "seo" })), 0);
    assert.ok(similarity(alt, onPage({ key: "axe:image-alt|x", title: "Images must have alternative text" })) > 2);
    // "files" and "file" are the same word (round 9's merge tool line still matches).
    assert.ok(similarity({ page: "/tools/broken-merge", text: "Merge tool leaves out a file: 4 pages instead of 6" }, bug({ key: "ai-tester:upload-convert|x", title: "Merge PDF files: upload 3 files, merge them, and check the result: failed", category: "functional", pages: ["http://h.test/tools/broken-merge"] })) > 2);
  });

  it("a known-good line is a false alarm only for a bug of its own kind, on its own page", () => {
    const key = parseHumanList("/before/survey.html: select box without a label\nNot a bug: /after/survey.html form fields have labels\n# a note\n");
    assert.equal(key.length, 2);
    const c = compareWithHuman({ tester: "key", at: "2026-12-11", kind: "key", bugs: key }, [
      bug({ id: "L", key: "axe:label|x", title: "Form elements must have labels", pages: ["http://h.test/before/survey.html", "http://h.test/after/survey.html"] }),
      bug({ id: "R", key: "html:error|x", title: "HTML error: Bad value for attribute", pages: ["http://h.test/after/survey.html"] }),
    ]);
    assert.equal(c.counts.both, 1);
    assert.equal(c.counts.falseAlarms, 1, JSON.stringify(c.falseAlarms));
    assert.equal(c.falseAlarms[0].bug.id, "L");
    assert.deepEqual(c.onlyTool.map((b) => b.id), ["R"]);
  });
});

describe("practice sites: in a browser", () => {
  let browser: Browser;
  let server: Server;
  let base = "";
  before(async () => {
    browser = await chromium.launch();
    server = createServer((req, res) => {
      const u = new URL(req.url ?? "/", "http://x");
      const html = (body: string) => {
        res.setHeader("content-type", "text/html");
        res.end(`<!doctype html><html lang="en"><head><title>t</title></head><body>${body}</body></html>`);
      };
      const bad = u.searchParams.get("bad") === "1";
      if (u.pathname === "/robots.txt") return res.end("User-agent: *\nDisallow: /ftp\n");
      if (u.pathname === "/ftp/") return html('<title>listing directory /ftp/</title><a href="acquisitions.md">acquisitions.md</a><a href="legal.md">legal.md</a><a href="vault.kdbx">vault.kdbx</a>');
      if (u.pathname === "/ftp/acquisitions.md") return res.end("# Planned acquisitions\n> This document is confidential! Do not distribute!");
      if (u.pathname === "/ftp/legal.md") return res.end("# Legal\nAll rights reserved.");
      if (u.pathname === "/ftp/vault.kdbx") {
        res.setHeader("content-type", "application/octet-stream");
        return res.end("KDBX");
      }
      if (u.pathname === "/metrics") {
        res.setHeader("content-type", "text/plain");
        return res.end("# HELP app_requests_total Requests\n# TYPE app_requests_total counter\napp_requests_total 3\n");
      }
      if (u.pathname === "/rest/admin/application-configuration") {
        res.setHeader("content-type", "application/json");
        res.setHeader("access-control-allow-origin", "*");
        return res.end(JSON.stringify({ config: { server: { port: 3000 }, application: { name: "Shop", domain: "shop.test", privacyContactEmail: "x@shop.test", secretKey: "abc" } } }));
      }
      if (u.pathname === "/admin-page") return html('<p>Shop</p><script>fetch("/rest/admin/application-configuration")</script>');
      if (u.pathname === "/blanks")
        return html(
          bad
            ? `<main><h1>Shop</h1><h2></h2><table><tr><th></th><th>Price</th></tr><tr><td>Tea</td><td>5</td></tr></table><a href="/home"><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt="Home"> Home</a></main>`
            : `<main><h1>Shop</h1><h2>Prices</h2><table><tr><th>Item</th><th>Price</th></tr><tr><td>Tea</td><td>5</td></tr></table><a href="/home"><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt=""> Home</a></main>`,
        );
      if (u.pathname === "/contrast") return html(`<div style="position:absolute;top:0;left:0;width:100%;height:100%"></div><p id="faint" style="color:${bad ? "#cccccc" : "#333333"}">This text is ${bad ? "hard" : "easy"} to read.</p>`);
      if (u.pathname === "/chat") return html('<ul role="log"></ul><form id="send"><label for="m">Message</label><input id="m" type="text"><button type="submit">Send</button></form>');
      if (u.pathname === "/contact") return html('<form><label>Name <input name="name"></label><label>Email <input type="email" name="email"></label><label>Message <textarea name="message"></textarea></label><button type="submit">Send message</button></form>');
      if (u.pathname.startsWith("/item/")) {
        const id = Number(u.pathname.slice(6));
        return html(`<h1>${["Red Mug", "Blue Hat", "Green Bag", "Gold Pen"][id] ?? "ITEM NOT FOUND"}</h1><a href="/shop${bad ? "?bad=1" : ""}">Back</a>`);
      }
      if (u.pathname === "/shop") {
        const names = ["Red Mug", "Blue Hat", "Green Bag", "Gold Pen"];
        const cards = names
          .map((n, i) => `<div class="product"><a href="/item/${bad && i === 1 ? 2 : i}"><img src="/img/${bad ? "same" : i}.png" alt="${n}" width="40" height="40"></a><a class="product-name" href="/item/${bad && i === 1 ? 2 : i}">${n}</a><button class="add" data-i="${i}">Add to cart</button></div>`)
          .join("");
        return html(`<a class="cart-link" href="/cart">Cart <span class="cart-count">0</span></a>${cards}<script>
          var count = 0, bad = ${bad};
          document.querySelectorAll("button.add").forEach(function (b) {
            b.addEventListener("click", function () {
              var i = +b.dataset.i;
              if (b.textContent === "Add to cart") { if (bad && i === 2) return; b.textContent = "Remove"; count++; }
              else { if (bad && i === 0) return; b.textContent = "Add to cart"; count--; }
              document.querySelector(".cart-count").textContent = String(count);
            });
          });</script>`);
      }
      if (u.pathname.startsWith("/img/")) {
        res.setHeader("content-type", "image/png");
        return res.end(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64"));
      }
      res.writeHead(404).end("not found");
    });
    base = await listen(server);
  });
  after(async () => {
    await browser.close();
    server.close();
  });

  it("finds an open folder named in robots.txt, its private files, and open server metrics", async () => {
    const ctx = await browser.newContext();
    try {
      const out = await exposedFilesAgent.run({ browser: ctx, origin: base, startUrl: `${base}/` } as never);
      const rules = out.map((f) => f.rule);
      assert.ok(rules.includes("sec:directory-listing"), rules.join(", "));
      assert.ok(rules.includes("sec:robots-names-open-folder"));
      assert.ok(rules.includes("sec:exposed-metrics"));
      const secret = out.filter((f) => f.rule === "sec:private-files-public").map((f) => f.pageUrl);
      assert.deepEqual(secret.sort(), [`${base}/ftp/acquisitions.md`, `${base}/ftp/vault.kdbx`]);
    } finally {
      await ctx.close();
    }
  });

  it("an admin address that answers a visitor who never signed in is reported (asked twice)", async () => {
    const ctx = await browser.newContext();
    try {
      const page = await ctx.newPage();
      const responses: { url: string; status: number; type: string; headers: Record<string, string>; bytes: number; redirected: boolean }[] = [];
      page.on("response", async (r) => responses.push({ url: r.url(), status: r.status(), type: r.request().resourceType(), headers: r.headers(), bytes: (await r.body().catch(() => Buffer.alloc(0))).length, redirected: false }));
      await page.goto(`${base}/admin-page`);
      await page.waitForTimeout(500);
      const out = await corsAgent.run({ url: `${base}/admin-page`, browser: ctx, signals: { responses } as never, isFirst: true, site: { loggedIn: false } } as never);
      const admin = out.find((f) => f.rule === "sec:admin-api-public");
      assert.ok(admin, out.map((f) => f.rule).join(", "));
      assert.match(admin!.evidence ?? "", /"secretKey"\s*:\s*"••••"/);
      assert.ok(out.some((f) => f.rule === "sec:cors-any-origin"));
      const signedIn = await corsAgent.run({ url: `${base}/admin-page`, browser: ctx, signals: { responses } as never, isFirst: false, site: { loggedIn: true } } as never);
      assert.ok(!signedIn.some((f) => f.rule === "sec:admin-api-public"));
    } finally {
      await ctx.close();
    }
  });

  it("works out contrast itself when axe cannot (another element overlaps the page)", async () => {
    const ctx = await browser.newContext();
    try {
      const page = await ctx.newPage();
      await page.goto(`${base}/contrast?bad=1`);
      const bad = (await accessibilityFindings(page, `${base}/contrast?bad=1`)).find((f) => f.rule === "axe:color-contrast");
      assert.ok(bad);
      assert.match(bad!.detail, /#cccccc on #ffffff/);
      await page.goto(`${base}/contrast`);
      assert.ok(!(await accessibilityFindings(page, `${base}/contrast`)).some((f) => f.rule === "axe:color-contrast"));
    } finally {
      await ctx.close();
    }
  });

  it("reports an empty heading, an empty table header and alt text that repeats its link (GOV.UK audit)", async () => {
    const ctx = await browser.newContext();
    try {
      const page = await ctx.newPage();
      await page.goto(`${base}/blanks?bad=1`);
      const rules = (await accessibilityFindings(page, `${base}/blanks?bad=1`)).map((f) => f.rule);
      for (const r of ["axe:empty-heading", "axe:empty-table-header", "axe:image-redundant-alt"]) assert.ok(rules.includes(r), `${r} in ${rules.join(", ")}`);
      // Only those three extra rules: no other best-practice rule (landmarks, heading order) comes along.
      assert.ok(!rules.some((r) => r === "axe:region" || r === "axe:heading-order" || r === "axe:landmark-one-main"), rules.join(", "));
      await page.goto(`${base}/blanks`);
      const good = (await accessibilityFindings(page, `${base}/blanks`)).map((f) => f.rule);
      assert.deepEqual(good.filter((r) => /empty-heading|empty-table-header|redundant-alt/.test(r)), []);
    } finally {
      await ctx.close();
    }
  });

  it("a one-field chat box is not a contact form; a real enquiry form is", async () => {
    const page = await browser.newPage();
    try {
      await page.goto(`${base}/chat`);
      const chat = ((await page.evaluate(COMPONENTS_JS)) as { components: { kind: string }[] }).components;
      assert.ok(!chat.some((c) => c.kind === "contact-form"), JSON.stringify(chat));
      await page.goto(`${base}/contact`);
      const contact = ((await page.evaluate(COMPONENTS_JS)) as { components: { kind: string }[] }).components;
      assert.ok(contact.some((c) => c.kind === "contact-form"));
    } finally {
      await page.close();
    }
  });

  it('"No examples match." is a no-results message', () => {
    const d = { steps: [{ ok: true, text: "Type" }], outputs: [], consoleErrors: [], pageErrors: [], failedRequests: [], messages: [], finalText: "Filter examples\nNo examples match.", stopped: [], finalUrl: "" } as never;
    const tc = { id: "s", kind: "search-nothing", title: "", why: "", url: "", steps: [], expected: "", severity: "low", by: "rules" } as TestCase;
    assert.equal(judge(tc, d).status, "passed");
  });

  it("checks every product of a list: own picture, add and remove, and the right page", { timeout: 120_000 }, async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "glv-shop-"));
    try {
      const run = async (check: "pictures" | "add-remove" | "open-each", bad: boolean) => {
        const tc = { id: `shop-${check}`, kind: "shop-catalogue", title: check, why: "", url: `${base}/shop${bad ? "?bad=1" : ""}`, steps: [{ do: "shop-catalogue", check }], expected: "", severity: "medium", by: "rules" } as TestCase;
        return judge(tc, await runCase(tc, { browser, artifactsDir: dir, mode: "forms", log: () => {} }));
      };
      for (const check of ["pictures", "add-remove", "open-each"] as const) assert.equal((await run(check, false)).status, "passed", check);
      const pics = await run("pictures", true);
      assert.equal(pics.status, "failed");
      assert.match(pics.actual, /all 4 products show the same picture \(same\.png\)/);
      const cart = await run("add-remove", true);
      assert.equal(cart.status, "failed");
      assert.match(cart.actual, /Add to cart does nothing for Green Bag/);
      assert.match(cart.actual, /Remove does nothing for Red Mug/);
      const open = await run("open-each", true);
      assert.equal(open.status, "failed");
      assert.match(open.actual, /"Blue Hat" opened "Green Bag"/);
      assert.match(open.actual, /1 of 4 products/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("practice sites: one bug for several missing pages", () => {
  it("matches a key line for each missing page and each broken link it names", () => {
    const key = parseHumanList(
      [
        "/disappearing_elements: broken link About, /about/ is not found (404)",
        "/disappearing_elements: broken link Contact Us, /contact-us/ is not found (404)",
        "/hovers: the View profile links go to /users/1, /users/2 and /users/3, which are not found (404)",
        "/status_codes: link to /status_codes/404 is broken, the page is not found (404)",
        "/status_codes: link to /status_codes/500 answers a server error (500)",
      ].join("\n"),
    );
    const c = compareWithHuman({ tester: "key", at: "2026-12-11", kind: "key", bugs: key }, [
      bug({ id: "N", key: "page-error-status|x", title: "Page returned HTTP 404", category: "functional", pages: ["http://h.test/about", "http://h.test/contact-us", "http://h.test/users/1", "http://h.test/users/2"], actual: "Page returned HTTP 404. Seen on 4 pages. Linked from /disappearing_elements (to /about, /contact-us) and /hovers (to /users/1, /users/2): fix or remove the links there." }),
      bug({ id: "L", key: "broken-link|x", title: "Broken link on your site", category: "functional", pages: ["http://h.test/status_codes"], actual: "Broken link on your site (on /status_codes). Broken links: /status_codes/404 (HTTP 404 Not Found); /status_codes/500 (HTTP 500 Internal Server Error)." }),
    ]);
    assert.equal(c.counts.both, 5, JSON.stringify(c.onlyHuman));
  });
});

describe("practice sites: second scoring pass", () => {
  it("keeps a line's own last word when its page comes first", () => {
    const [h] = parseHumanList("/rest/admin/application-configuration: the whole app configuration can be read without signing in");
    assert.equal(h.text, "the whole app configuration can be read without signing in");
    assert.equal(parseHumanList("Broken link on /about")[0].text, "Broken link");
    assert.ok(similarity(h, bug({ key: "sec:admin-api-public|x", title: "An admin address answers visitors who are not signed in", category: "security", pages: ["http://h.test/rest/admin/application-configuration"] })) > 2);
  });

  it("one bug that lists two problems matches a key line for each", () => {
    const key = parseHumanList(
      [
        "/inventory.html: Add to cart does nothing for Sauce Labs Bolt T-Shirt, Test.allTheThings() T-Shirt (Red) and Sauce Labs Fleece Jacket",
        "/inventory.html: Remove does nothing for Sauce Labs Bike Light, Onesie and Backpack once they are in the cart",
        "/inventory.html: clicking a product name opens a different product (the link points to the next product id)",
        '/inventory-item.html: the last product opens "ITEM NOT FOUND" from the products page',
        '/checkout-step-one.html: typing the last name changes the first name, checkout stops with "Last Name is required"',
      ].join("\n"),
    );
    const page = ["http://h.test/inventory.html"];
    const c = compareWithHuman({ tester: "key", at: "2026-12-11", kind: "key", bugs: key }, [
      bug({ id: "AR", key: "ai-tester:shop-catalogue|add-remove", title: "Signed in: Product list: add each product to the cart, then remove it (6 products): failed", category: "functional", pages: page, actual: "Add to cart does nothing for Sauce Labs Bolt T-Shirt, Sauce Labs Fleece Jacket, Test.allTheThings() T-Shirt (Red); Remove does nothing for Sauce Labs Backpack, Sauce Labs Bike Light, Sauce Labs Onesie once they are in the cart. Checked 6 products one by one." }),
      bug({ id: "OE", key: "ai-tester:shop-catalogue|open-each", title: "Signed in: Product list: open each product and check it is the right one (6 products): failed", category: "functional", pages: page, actual: '6 of 6 products open the wrong page (1 opens a not-found page): "Test.allTheThings() T-Shirt (Red)" opened "ITEM NOT FOUND" (a not-found page) (/inventory-item.html?id=6); "Sauce Labs Backpack" opened "Sauce Labs Fleece Jacket" (/inventory-item.html?id=5).' }),
      bug({ id: "CO", key: "ai-tester:cart-checkout|x", title: "Signed in: Add to cart, open the cart, go to checkout (stop before paying): failed", category: "functional", pages: page, actual: 'Typing in "Last Name" changed "First Name" on /checkout-step-one.html: it was "Rahul" and now says "Mehta". A visitor cannot fill in this form correctly.' }),
    ]);
    assert.equal(c.counts.both, 5, JSON.stringify(c.onlyHuman));
  });

  it("does not take tap targets for columns that are too close, and prefers the font error for old font tags", () => {
    const cols = { page: "/before/news.html", text: "columns are too close together" };
    assert.equal(similarity(cols, bug({ key: "ui:tap-targets|x", title: "Buttons and links are too small to tap", pages: ["http://h.test/before/news.html"], actual: "2 tap target(s) too small or too close together on phones" })), 0);
    const old = { page: "/before/news.html", text: "old presentational HTML (font and center tags)" };
    const on = ["http://h.test/before/news.html"];
    const font = similarity(old, bug({ key: "html:error|font", title: 'HTML error: The "font" element is obsolete. Use CSS instead.', pages: on }));
    const other = similarity(old, bug({ key: "html:error|body", title: 'HTML error: Start tag "body" seen but an element of the same type was already open.', pages: on }));
    assert.ok(font > other, `${font} vs ${other}`);
    // An image link with empty alt is a link with no name, not an image with no alt.
    const link = { page: "/before/home.html", text: "link that holds only an image with empty alt text, the link has no name (morearrow.gif)" };
    assert.equal(similarity(link, bug({ key: "axe:image-alt|x", title: "Images must have alternative text", pages: ["http://h.test/before/home.html"] })), 0);
    assert.ok(similarity(link, bug({ key: "axe:link-name|x", title: "Links must have discernible text", pages: ["http://h.test/before/home.html"] })) > 2);
  });

  it("does not match on the words of the page addresses a bug quotes, or on one shared word (GOV.UK audit)", () => {
    // The test pages are named after their barrier, so a 404 linked from one shared all its words.
    const loc = { page: "/tests/content-content-identified-by-location.html", text: "Content identified by location" };
    const dead = bug({ key: "page-error-status|x", title: "Page returned HTTP 404", pages: ["http://h.test/a.html"], actual: "Linked from /tests/content-content-identified-by-location.html (to /a.html)." });
    assert.equal(similarity(loc, dead), 0);
    const h1 = { page: "/example-pages/missing.html", text: "Missing H1" };
    const on = ["http://h.test/example-pages/missing.html"];
    assert.equal(similarity(h1, bug({ key: "seo:viewport-missing|x", title: "No viewport meta tag", category: "seo", pages: on, actual: "The viewport tag is missing" })), 0);
    assert.ok(similarity(h1, bug({ key: "seo:h1-missing|x", title: "No <h1> heading", category: "seo", pages: on })) > 2);
    // The same barriers in other words still match.
    const pairs: [string, string, string][] = [
      ["Empty button", "axe:button-name|x", "Buttons must have discernible text"],
      ["Duplicate id", "html:duplicate-id|x", "1 duplicate id(s)"],
      ["LI element with no parent", "axe:listitem|x", "<li> elements must be contained in a <ul> or <ol>"],
      ["Improperly nested lists", "axe:list|x", "<ul> and <ol> must only directly contain <li>, <script> or <template> elements"],
      ["Embedded audio file is missing text alternative", "a11y:audio-transcript|x", "Audio with no transcript"],
      ["Blank link text", "axe:link-name|x", "Links must have discernible text"],
      ["Tabindex greater than 0", "a11y:positive-tabindex|x", "Tab order is forced with tabindex above 0"],
      ["iframe is missing a title attribute", "axe:frame-title|x", "Frames must have an accessible name"],
      ["Inadequately-sized clickable targets found", "ui:tap-targets|x", "Buttons and links are too small to tap"],
      ["Headings not structured in a hierarchical manner", "a11y:heading-skip|x", "Heading levels are skipped"],
    ];
    for (const [text, key, title] of pairs) assert.ok(similarity({ page: "/t.html", text }, bug({ key, title, pages: ["http://h.test/t.html"] })) > 2, text);
  });

  it('reports "won,t", "unsuccesful" and "Read More..." links', async () => {
    const browser = await chromium.launch();
    const dir = await mkdtemp(path.join(tmpdir(), "glv-practice-"));
    try {
      const page = await browser.newPage();
      await page.setContent('<html lang="en"><body><main><p>Sometimes you will see a typo, other times you won,t. Action unsuccesful, please try again.</p><p>News one. <a href="/a">Read More...</a></p><p>News two. <a href="/b">Read More...</a></p></main></body></html>');
      const spell = await spellingAgent.run({ page, url: "http://h.test/typos" } as never);
      const words = spell.filter((f) => f.rule === "content:misspelling").map((f) => String(f.evidence)).join(" ");
      assert.match(words, /won,t/);
      assert.match(words, /unsuccesful/);
      const reader = await screenReaderAgent.run({ page, url: "http://h.test/", result: {}, index: 0, artifactsDir: dir } as never);
      const vague = reader.find((f) => f.rule === "a11y:vague-link");
      assert.ok(vague, reader.map((f) => f.rule).join(", "));
      assert.match(vague!.title, /2 links say only "read more"/);
      // W3C BAD: links that throw the focus away, and a drop-down that opens a page as soon as it changes.
      await page.setContent('<html lang="en"><body><main><a href="/a" onFocus="blur();">News</a> <a href="/b" onfocus="this.blur()">Tickets</a><select onchange="location.href = this.value;"><option value="/a">A</option><option value="/b">B</option></select><a href="/c">Fine</a></main></body></html>');
      const keys = await keyboardAgent.run({ page, url: "http://h.test/template" } as never);
      assert.match(keys.find((f) => f.rule === "a11y:focus-blur")?.title ?? "", /^2 links throw the keyboard focus away/);
      assert.ok(keys.some((f) => f.rule === "a11y:select-changes-page"), keys.map((f) => f.rule).join(", "));
    } finally {
      await browser.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("round 10, Part 3 C: keyboard-only journey through a form", () => {
  it("passes a form Tab can fill and send, and fails one with a field and a button Tab skips", { timeout: 120_000 }, async () => {
    const form = (bad: boolean) =>
      `<nav><a href="/a">Home</a> <a href="/b">About</a></nav><form id="c"><label>Name <input name="name" required></label>
      <label>Email <input type="email" name="email" required${bad ? ' tabindex="-1"' : ""}></label>
      <label>Budget <select name="budget" required><option value="">Choose</option><option>Under 1 lakh</option></select></label>
      <label>Message <textarea name="message" required></textarea></label>
      <label><input type="checkbox" name="terms" required> I agree</label>
      ${bad ? '<div class="btn" onclick="this.closest(\'form\').submit()">Send</div>' : '<button type="submit">Send</button>'}</form>`;
    const server = createServer((req, res) => {
      res.setHeader("content-type", "text/html");
      const u = req.url ?? "";
      // A welcome pop-up that keeps the keyboard until it is closed (Juice Shop), and a send button greyed out until the form is complete.
      const modal = u.includes("modal") ? '<div role="dialog" aria-modal="true" id="w"><p>Welcome!</p><button onclick="document.getElementById(\'w\').remove()">Dismiss</button><button>Help</button></div><script>document.querySelector("#w button").focus(); document.addEventListener("focusin", function (e) { var w = document.getElementById("w"); if (w && !w.contains(e.target)) w.querySelector("button").focus(); });</script>' : "";
      const body = u.includes("disabled") ? form(false).replace('<button type="submit">', '<button type="submit" disabled>') : form(u.includes("bad"));
      res.end(`<!doctype html><html lang="en"><head><title>Contact</title></head><body>${body}${modal}</body></html>`);
    });
    const base = await listen(server);
    const browser = await chromium.launch();
    const dir = await mkdtemp(path.join(tmpdir(), "glv-kb-"));
    try {
      const run = async (bad: boolean | string) => {
        const tc = { id: "kb", kind: "keyboard-form", title: "kb", why: "", url: `${base}/${typeof bad === "string" ? bad : bad ? "bad" : "good"}`, steps: [{ do: "keyboard-form", scope: "#c" }], expected: "", severity: "medium", by: "rules" } as TestCase;
        return judge(tc, await runCase(tc, { browser, artifactsDir: dir, mode: "none", log: () => {} }));
      };
      const good = await run(false);
      assert.equal(good.status, "passed", good.actual);
      assert.match(good.actual, /all 5 fields in this order: "Name", "Email", "Budget", "Message", "I agree", then the send button/);
      const bad = await run(true);
      assert.equal(bad.status, "failed", bad.actual);
      assert.match(bad.actual, /Tab never reaches "Email"/);
      assert.match(bad.actual, /Tab never reaches the send button/);
      // The welcome pop-up is closed first (its Dismiss button), then the form passes.
      const modal = await run("modal");
      assert.equal(modal.status, "passed", modal.actual);
      // Any task closes a welcome pop-up first, with its own button (Juice Shop's covered every click).
      const tc = { id: "lw", kind: "login-wrong-password", title: "lw", why: "", url: `${base}/modal`, steps: [{ do: "fill", target: "input[name=name]", value: "x" }], expected: "", severity: "medium", by: "rules" } as TestCase;
      const d = await runCase(tc, { browser, artifactsDir: dir, mode: "none", log: () => {} });
      assert.match(d.steps[0].text, /^Close the pop-up that covers the page \("Welcome!/);
      const keep = { ...tc, id: "md", kind: "modal" } as TestCase;
      assert.ok(!(await runCase(keep, { browser, artifactsDir: dir, mode: "none", log: () => {} })).steps.some((x) => /^Close the pop-up/.test(x.text)));
      // A greyed-out send button cannot take focus in any browser: a person checks it, not a bug.
      const disabled = await run("disabled");
      assert.equal(disabled.status, "blocked", disabled.actual);
      assert.match(disabled.actual, /^Needs manual check: Tab reached every field/);
    } finally {
      await browser.close();
      server.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("practice sites: Juice Shop's sign-in, cookie banner and keyboard journey", () => {
  it("reads a selector list in order, finds an email box with no type, and a playful Accept button", { timeout: 120_000 }, async () => {
    assert.deepEqual(selectorParts('form input[type=email], form input:not([type], [name="a,b"]), form button'), ["form input[type=email]", 'form input:not([type], [name="a,b"])', "form button"]);
    const login = `<form id="login"><label>Email <input id="email" name="email"></label>
      <label>Password <input type="password" name="password"></label><button type="button" aria-label="Show password">👁</button>
      <button type="submit">Log in</button></form><p id="msg"></p>
      <script>document.getElementById("login").addEventListener("submit", function (e) { e.preventDefault(); document.getElementById("msg").textContent = "Invalid email or password."; });</script>`;
    // cookieconsent's banner: a "dialog" with a joke label on its accept button, kept away by a cookie.
    const banner = `<div role="dialog" aria-label="cookieconsent" class="cc-window" id="cc"><span>This website uses fruit cookies to ensure you get the juiciest tracking experience.</span>
      <a class="cc-link" href="/privacy">But me wait!</a><a role="button" tabindex="0" class="cc-btn cc-dismiss">Me want it!</a></div>
      <script>if (document.cookie.indexOf("cc=1") >= 0) document.getElementById("cc").remove(); else document.querySelector(".cc-dismiss").onclick = function () { document.cookie = "cc=1; path=/"; document.getElementById("cc").remove(); };</script>`;
    const feedback = `<form id="c"><label>Comment <textarea name="comment" required></textarea></label><label>Result <input name="captcha" required></label><button type="submit" disabled>Submit</button></form>`;
    const server = createServer((req, res) => {
      res.setHeader("content-type", "text/html");
      const u = req.url ?? "";
      const body = u.startsWith("/login") ? login : u.startsWith("/contact") ? feedback : "<h1>Shop</h1>";
      res.end(`<!doctype html><html lang="en"><head><title>Shop</title></head><body>${body}${banner}</body></html>`);
    });
    const base = await listen(server);
    const browser = await chromium.launch();
    const dir = await mkdtemp(path.join(tmpdir(), "glv-juice-"));
    try {
      const go = async (tc: TestCase) => judge(tc, await runCase(tc, { browser, artifactsDir: dir, mode: "none", log: () => {} }));
      // The password's eye button comes before Log in: the test still presses Log in.
      const wrong = await go({ id: "lw", kind: "login-wrong-password", title: "lw", why: "", url: `${base}/login`, steps: [
        { do: "fill", target: "#login input[type=email], #login input[type=text], #login input:not([type])", value: "glv-test-nobody@example.com" },
        { do: "fill", target: "#login input[type=password]", value: "Wrong-Password-GLV-1" },
        { do: "click", target: "#login button[type=submit], #login input[type=submit], #login button" },
        { do: "wait", ms: 500 },
      ], expected: "", severity: "high", by: "rules" } as TestCase);
      assert.equal(wrong.status, "passed", wrong.actual);
      const cookie = await go({ id: "cb", kind: "cookie-banner", title: "cb", why: "", url: `${base}/`, steps: [
        { do: "click", target: "@accept" }, { do: "wait", ms: 300 }, { do: "open", url: `${base}/` }, { do: "wait", ms: 300 }, { do: "hidden", target: "@banner" },
      ], expected: "", severity: "low", by: "rules" } as TestCase);
      assert.equal(cookie.status, "passed", cookie.actual);
      // After the form, Tab goes on into the cookie banner and round again: the end of the page, not a trap.
      const kb = await go({ id: "kb", kind: "keyboard-form", title: "kb", why: "", url: `${base}/contact`, steps: [{ do: "keyboard-form", scope: "#c" }], expected: "", severity: "medium", by: "rules" } as TestCase);
      assert.equal(kb.status, "blocked", kb.actual);
      assert.match(kb.actual, /^Needs manual check: Tab reached every field \("Comment", "Result"\), but the send button stays greyed out/);
    } finally {
      await browser.close();
      server.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("practice sites: a one-page app's own API calls", () => {
  it("keeps the site's own fetch and XHR calls with parameters, once per path and names", () => {
    const r = (url: string, type = "fetch") => ({ url, type, status: 200, headers: {}, bytes: 10, redirected: false });
    const calls = apiCallsOf(
      [
        r("http://127.0.0.1:3000/rest/products/search?q="),
        r("http://127.0.0.1:3000/rest/products/search?q=apple"),
        r("http://127.0.0.1:3000/api/Challenges/?name=Score%20Board", "xhr"),
        r("http://127.0.0.1:3000/socket.io/?EIO=4&transport=polling", "xhr"),
        r("http://127.0.0.1:3000/rest/languages"),
        r("http://127.0.0.1:3000/main.js?v=2", "script"),
        r("https://www.google-analytics.com/collect?v=1"),
      ],
      "127.0.0.1",
    );
    assert.deepEqual(calls, ["http://127.0.0.1:3000/rest/products/search?q=", "http://127.0.0.1:3000/api/Challenges/?name=Score%20Board"]);
  });
});

describe("practice sites: the server lab script", () => {
  const script = path.resolve("scripts/server-lab.sh");
  it("parses, and refuses to run on any machine but the testing server", async () => {
    const { spawnSync } = await import("node:child_process");
    assert.equal(spawnSync("bash", ["-n", script]).status, 0);
    const r = spawnSync("bash", [script, "juice"], { encoding: "utf8", env: { ...process.env, FORCE_HOST: "" } });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /not the testing server srv2189698/);
  });
  it("keeps its shared JavaScript free of single quotes, which would end the shell string", async () => {
    const { readFile } = await import("node:fs/promises");
    const text = await readFile(script, "utf8");
    const lib = text.split("JS_LIB='")[1]?.split("\n'\n")[0];
    assert.ok(lib && lib.includes("async function score"));
    assert.ok(!lib.includes("'"), "a single quote inside JS_LIB breaks the script");
    // Juice Shop never gets a published port, and the unlock goes through the proof file.
    assert.ok(!/docker run[^\n]*juice[^\n]*\s-p\s/.test(text));
    assert.match(text, /\.well-known\/glv-testing\.txt/);
  });
});
