import path from "node:path";
import type { Browser, BrowserContext, BrowserContextOptions, Page } from "playwright";
import { registrableDomain } from "../agents/web/domain.js";
import { signIn } from "../runner/login.js";
import { TOAST_WATCH } from "../runner/verify-login.js";
import type { Login, RoleLogin } from "../types.js";
import { COMPONENTS_JS } from "./discover.js";
import { ENQUIRY, fileKey, planCases, REFUSE, SUCCESS, toolSteps, toolTask } from "./flows.js";
import { pairwise } from "../tools/pairwise.js";
import { badValues } from "./test-data.js";
import { fieldKind, KIND_WORDS as FIELD_WORDS } from "./forms.js";
import { guard, NEVER_CLICK } from "./safety.js";
import type { FileSet } from "./testfiles.js";
import type { Action, CaseKind, CaseResult, Component, PageInfo, SiteMap, StepRecord, TestCase } from "./types.js";

/*
 * Round 7 (Lucky, December 2026): "Make it work like a human tester."
 *
 *  12. The exploratory agent runs by default: with no goals given, the tool makes its own from
 *      what it found (the home page, the forms, the signed-in app).
 *  13. After signing in, tasks for each feature: search, filters, open a record, signed-out pages
 *      stay closed, what each role can open, create/edit/delete (test copy only), forgot password.
 *  14. "This is a test copy": the tests that change data run, and clean up after themselves.
 *  15. The owner's requirements, one per line, become tasks with expected results.
 *  16. Form combinations, error handling (no connection, a server error) and emails / one-time codes.
 */

type State = BrowserContextOptions["storageState"];

/** A case that ran no browser steps (skipped, could not test, a settled requirement), as a result. */
export function plainResult(tc: TestCase, status: CaseResult["status"], actual: string, more: Partial<CaseResult> = {}): CaseResult {
  return {
    id: tc.id,
    kind: tc.kind,
    title: tc.title,
    url: tc.url,
    why: tc.why,
    expected: tc.expected,
    actual,
    status,
    severity: tc.severity,
    by: tc.by,
    steps: [],
    outputs: [],
    consoleErrors: [],
    failedRequests: [],
    tries: status === "skipped" ? 0 : 1,
    failures: status === "failed" ? 1 : 0,
    confidence: status === "failed" ? "medium" : status === "passed" ? "high" : "low",
    ms: 0,
    ...more,
  };
}

// ---------------------------------------------------------------- 12. Own goals

const AUTO_WHY = "No goals were given, so the tool made this goal itself from what it found on the site.";

/** The exploratory agent's own goals, when the tester gave none (at most 3, or 4 with a signed-in app). */
export function autoGoals(site: SiteMap, budget: number, signed?: SiteMap): TestCase[] {
  const out: TestCase[] = [];
  const add = (title: string, url: string, goal: string, signedIn = false) =>
    out.push({ id: `auto${out.length + 1}`, kind: "ai-goal", title, why: AUTO_WHY, url, steps: [], expected: "Everything a curious visitor tries works, with no error in the browser or on the server.", severity: "medium", by: "ai", goal, budget, ...(signedIn ? { signedIn } : {}) });
  const home = site.pages[0];
  // Round 11 (Lucky B4): goals name what a user can do, never the page's slogan or heading.
  if (home) add("Explore the home page like a first-time visitor: menus, links, buttons and boxes", home.url, "Explore this site like a curious first-time visitor: open the menus, the site's own links and buttons, type into any box, and watch for anything that breaks. Never pay, order, delete or sign out.");
  const form = site.pages.flatMap((p) => p.components.filter((c) => /-form$|^file-upload$/.test(c.kind) && c.kind !== "login-form").map((c) => ({ p, c })))[0];
  if (form) add(`Try to break the ${form.c.label.replace(/^Upload: .*/, "upload form").toLowerCase()} on ${new URL(form.p.url).pathname}`, form.p.url, `Try to break the ${form.c.label.toLowerCase()} on this page: leave fields empty, type very long text, special characters and emoji, press the button twice, and check every message makes sense. Never pay, order or delete.`);
  const tool = site.pages.find((p) => p.kind === "tool" && p.url !== form?.p.url);
  if (tool) {
    const task = userTask(tool);
    add(`Do the page's task the way a visitor would: ${task} (${new URL(tool.url).pathname})`, tool.url, `Do this page's main task end to end, the way a visitor would: ${task}. Add the files, use each option and button the task needs (reorder, remove one, clear the list), press the main button and check the result; then try again with the wrong kind of file.`);
  }
  const app = signed?.pages[0];
  if (app) add("Explore the signed-in app: every screen, tab and button", app.url, "You are signed in. Open each screen from the menu, its tabs and its buttons, open a record, use search and filters, and watch for errors. Never delete, pay or sign out.", true);
  return out.slice(0, app ? 4 : 3);
}

/** Verbs of the tasks people do on tool and app pages. */
const TASK_VERB = /\b(convert|merge|combine|split|compress|rotate|unlock|protect|encrypt|decrypt|edit|sign|remove|delete pages|extract|reorder|organi[sz]e|rearrange|resize|crop|watermark|translate|calculate|generate|create|make|scan|ocr|repair|flatten|annotate|redact|number|add page numbers|compare|check|validate|format|minify|count|download|upload|search|book|track|plan|estimate)\b/i;

/**
 * Round 11 (Lucky B4): the task a user does on a page, from its address, title and heading, in that
 * order (the address names the tool: /merge-pdf, /jpg-to-pdf). A slogan has no task verb, so it is
 * never the goal. Pure, for tests.
 */
export function userTask(p: Pick<PageInfo, "url" | "title" | "heading" | "components">): string {
  let slug = "";
  try {
    slug = decodeURIComponent(new URL(p.url).pathname).replace(/\.[a-z]+$/i, "").replace(/[\/_-]+/g, " ").trim();
  } catch {
    slug = "";
  }
  const toWords = (t: string) => t.replace(/\s+/g, " ").trim();
  for (const text of [slug, p.title.replace(/\s*[|–—-]\s*[^|–—-]*$/, ""), p.heading]) {
    const t = toWords(text);
    const m = TASK_VERB.exec(t);
    if (m) return t.slice(m.index).split(" ").slice(0, 6).join(" ").replace(/[.,:;!?]+$/, "").toLowerCase();
    // "jpg to pdf", "pdf to word": a conversion named by its formats.
    const conv = /\b([a-z0-9]{2,5}) (to|2) ([a-z0-9]{2,5})\b/i.exec(t);
    if (conv) return `convert ${conv[1].toUpperCase()} to ${conv[3].toUpperCase()}`;
  }
  const upload = p.components.find((c) => c.kind === "file-upload");
  if (upload) return `upload ${String(upload.meta?.accept || "a file").replace(/,/g, ", ")} and get the result`;
  return "use the page's main form or button";
}

// ---------------------------------------------------------------- 13. Signed in

/** Signs in afresh in a new browser and proves it worked (round 7): the browser state, or why it failed. */
export async function signInFresh(browser: Browser, login: Login, log: (m: string) => void, opts: { mailUrl?: string; signal?: AbortSignal } = {}): Promise<{ state?: unknown; how?: string; landed?: string; error?: string }> {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  try {
    const s = await signIn(ctx, login, log, { mailUrl: opts.mailUrl, signal: opts.signal });
    return { state: await ctx.storageState(), how: s.proof, landed: s.landedUrl };
  } catch (e) {
    return { error: (e as Error).message.split("\n")[0].slice(0, 300) };
  } finally {
    await ctx.close().catch(() => {});
  }
}

const keyOf = (u: string) => {
  try {
    const x = new URL(u);
    if (!/^#!?\//.test(x.hash)) x.hash = "";
    return x.href.replace(/\/$/, "");
  } catch {
    return u;
  }
};

/** The signed-in pages a visitor cannot reach signed out (the public explore did not find them). */
export function signedOnly(signed: SiteMap, pub: SiteMap): PageInfo[] {
  const open = new Set(pub.pages.filter((p) => p.kind !== "login").map((p) => keyOf(p.url)));
  return signed.pages.filter((p) => p.kind !== "login" && !open.has(keyOf(p.url)) && !p.components.some((c) => c.kind === "login-form"));
}

/** The tasks for each feature after signing in (Lucky: search, filter, open a record, signed-out pages). */
export function signedInCases(signed: SiteMap, pub: SiteMap, o: { sendForms: boolean; product: string; testEmail?: string }): TestCase[] {
  const only = signedOnly(signed, pub);
  const inside: SiteMap = { ...signed, pages: only };
  const out: TestCase[] = planCases({ site: inside, fileSets: new Map(), sendForms: o.sendForms, product: o.product, testEmail: o.testEmail })
    // The sign-in, sign-up and public menu cases belong to the public pages.
    .filter((t) => !/^(login|login-wrong-password|signup-validation|forgot-password|main-menu|cookie-banner|chat-widget|book-meeting|contact-spam)$/.test(t.kind))
    .map((t, i) => ({ ...t, id: `in${i + 1}${t.id}`, title: `Signed in: ${t.title}`, signedIn: true }));
  let n = 0;
  for (const p of only) {
    const list = p.components.find((c) => c.kind === "record-list");
    if (list && n < 2) {
      n++;
      out.push({
        id: `record${n}`,
        kind: "open-record",
        title: `Signed in: open a record from the list on ${new URL(p.url).pathname}${new URL(p.url).hash}`,
        why: `${p.url} lists records (${list.label.replace(/^Records list: /, "")}). Opening one is what users do all day.`,
        url: p.url,
        steps: [{ do: "click", target: list.selector ?? "table tbody tr a[href]", label: `the first record (${list.label.replace(/^Records list: /, "")})` }, { do: "wait", ms: 1500 }, { do: "page-ok" }, { do: "screenshot", label: "the record" }],
        expected: "The record opens with its details, without an error.",
        severity: "high",
        by: "rules",
        signedIn: true,
      });
    }
  }
  // Round 9 (Lucky: "session timeout"): signed in, the session ends, and the next click must go to
  // the sign-in page, not an error, a blank screen or a page that silently stops working.
  const first = only[0];
  if (first) {
    out.push({
      id: "session-timeout",
      kind: "session-timeout",
      title: `Session ends while using ${new URL(first.url).pathname}${new URL(first.url).hash}: the next click asks to sign in`,
      why: "Sessions time out while people work. The next click must take them to the sign-in page (and ideally back afterwards), not show an error, a blank screen, or a page that stops working without saying why.",
      url: first.url,
      steps: [{ do: "page-ok" }, { do: "expire-session" }, { do: "app-link" }, { do: "wait", ms: 2500 }, { do: "needs-login", heading: first.heading }],
      expected: "After the session ends, the next click shows the sign-in page.",
      severity: "medium",
      by: "rules",
      signedIn: true,
    });
  }
  // Round 11 (Lucky C-B3: "multiple tabs"): two tabs open, the user signs out in one; the next click
  // in the other must ask to sign in, not keep working on a session that ended. Runs last: it really
  // signs the test account out.
  if (first) {
    out.push({
      id: "two-tabs",
      kind: "two-tabs",
      title: `Two tabs: sign out in one, then click in the other (${new URL(first.url).pathname}${new URL(first.url).hash})`,
      why: "People keep several tabs open. After signing out in one, the others must not keep showing or changing the account's data.",
      url: first.url,
      steps: [{ do: "page-ok" }, { do: "other-tab-signout" }, { do: "app-link" }, { do: "wait", ms: 2500 }, { do: "needs-login", heading: first.heading }],
      expected: "After signing out in the second tab, the next click in the first tab shows the sign-in page.",
      severity: "medium",
      by: "rules",
      signedIn: true,
    });
  }
  // Signed out, the signed-in pages must ask for the sign-in.
  for (const p of only.slice(0, 3)) {
    out.push({
      id: `closed${out.length + 1}`,
      kind: "signed-out-blocked",
      title: `Signed out: ${new URL(p.url).pathname}${new URL(p.url).hash} asks to sign in`,
      why: `${p.url} was only reachable after signing in. A visitor who is not signed in (or whose session ended) must not see it.`,
      url: p.url,
      steps: [{ do: "needs-login", heading: p.heading }],
      expected: "Signed out, the page shows the sign-in (or says 401 / 403), not the signed-in page.",
      severity: "high",
      by: "rules",
    });
  }
  return out;
}

/** Forgot password from the sign-in page's own link (when no forgot-password form was found on its own). */
export function forgotLinkCase(pub: SiteMap): TestCase | undefined {
  if (pub.pages.some((p) => p.components.some((c) => c.kind === "forgot-form"))) return undefined;
  const login = pub.pages.find((p) => p.components.some((c) => c.kind === "login-form"));
  if (!login) return undefined;
  return {
    id: "forgotlink",
    kind: "forgot-password-link",
    title: "Forgot password: the link on the sign-in page opens a reset form",
    why: `${login.url} has a sign-in form. Users who forget their password must find a way back in.`,
    url: login.url,
    steps: [
      { do: "click", target: 'css=a:text-matches("forgot|reset|lost (your )?password", "i"):visible, button:text-matches("forgot|reset|lost (your )?password", "i"):visible', label: 'the "Forgot password" link' },
      { do: "wait", ms: 1500 },
      { do: "page-ok" },
      { do: "visible", target: "css=input[type=email]:visible, input[name*=email i]:visible, input[name*=user i]:visible, input[type=text]:visible, input:not([type]):visible", label: "a box for the email address" },
    ],
    expected: "A reset form opens, asking for the email address.",
    severity: "medium",
    by: "rules",
  };
}

const LOW_ROLE = /staff|user|member|viewer|guest|employee|agent|sales|support|basic|read|intern|trainee|student|customer|client/i;
const ADMIN_LOOK = /admin|settings|users\b|billing|roles?\b|permissions?|audit|team-?manage|manage-?users|configuration/i;
const globRe = (line: string) => new RegExp(`^${line.trim().replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`, "i");

/** What one account sees on a page: opened, or refused (sign-in form, 401/403, "no permission"). */
async function opens(ctx: BrowserContext, url: string, loginPath: string): Promise<{ opened: boolean; heading: string; status: number }> {
  const page = await ctx.newPage();
  try {
    const res = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
    await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(500);
    const status = res?.status() ?? 0;
    const form = (await page.locator('input[type="password"]').filter({ visible: true }).count().catch(() => 0)) > 0;
    const path = (() => {
      try {
        return new URL(page.url()).pathname;
      } catch {
        return "";
      }
    })();
    const text = ((await page.evaluate("document.body ? document.body.innerText : ''").catch(() => "")) as string).slice(0, 4000);
    const heading = ((await page.evaluate("((document.querySelector('h1') || {}).innerText || document.title || '').trim()").catch(() => "")) as string).slice(0, 120);
    const refused = status === 401 || status === 403 || status === 404 || form || (loginPath !== "/" && path === loginPath) || /\b(403|forbidden|access denied|not (allowed|authori[sz]ed)|no permission|permission denied|don't have (access|permission))\b/i.test(text.slice(0, 1500));
    return { opened: !refused, heading, status };
  } catch {
    return { opened: false, heading: "", status: 0 };
  } finally {
    await page.close().catch(() => {});
  }
}

/**
 * What each role can open (Lucky: tasks "with roles"). Each role signs in afresh and opens the
 * main account's signed-in screens one at a time. A screen the role must never open that opens 3
 * times out of 3, and whose raw page the server also sends, is a bug; an admin-looking screen a
 * low role can open is "Needs manual check" (it may be allowed).
 */
export async function roleAccessCases(o: { browser: Browser; roles: RoleLogin[]; pages: PageInfo[]; loginPath: string; log: (m: string) => void; mailUrl?: string; signal?: AbortSignal }): Promise<CaseResult[]> {
  const out: CaseResult[] = [];
  const pages = o.pages.slice(0, 8);
  for (const role of o.roles.slice(0, 3)) {
    o.signal?.throwIfAborted();
    const tc: TestCase = {
      id: `role-${role.id}`.replace(/[^\w-]/g, ""),
      kind: "role-access",
      title: `Role "${role.name}": which signed-in screens it can open`,
      why: `The project has a "${role.name}" account. Each role should see its own screens, and none it must not open${role.mustNotOpen ? ` (${role.mustNotOpen.split(/\r?\n/).filter(Boolean).slice(0, 3).join(", ")})` : ""}.`,
      url: pages[0]?.url ?? "",
      steps: [],
      expected: role.mustNotOpen ? `"${role.name}" cannot open: ${role.mustNotOpen.split(/\r?\n/).filter(Boolean).join(", ")}.` : `"${role.name}" opens the screens of its role; admin screens only if the role is meant to.`,
      severity: "high",
      by: "rules",
    };
    if (role.login.kind !== "web") {
      out.push(plainResult(tc, "skipped", `Not checked: "${role.name}" has no website login (only a web login can open screens).`));
      continue;
    }
    o.log(`AI tester: signing in as "${role.name}"`);
    const ctx = await o.browser.newContext({ viewport: { width: 1366, height: 900 } });
    const t0 = Date.now();
    try {
      await guard(ctx, "none");
      try {
        await signIn(ctx, role.login, () => {}, { mailUrl: o.mailUrl, signal: o.signal });
      } catch (e) {
        out.push(plainResult(tc, "blocked", `Could not test (sign-in failed for "${role.name}"): ${(e as Error).message.split("\n")[0].slice(0, 200)}`));
        continue;
      }
      const forbid = (role.mustNotOpen ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map(globRe);
      const opened: string[] = [];
      const refused: string[] = [];
      const breaches: { url: string; proof?: string }[] = [];
      const unsure: string[] = [];
      const steps: StepRecord[] = [];
      for (const p of pages) {
        const r = await opens(ctx, p.url, o.loginPath);
        const where = (() => {
          const u = new URL(p.url);
          return `${u.pathname}${u.hash}`;
        })();
        steps.push({ n: steps.length + 1, text: `Open ${where} as "${role.name}"`, ok: true, ms: 0, url: p.url, ...(r.opened ? {} : { error: "refused" }) });
        (r.opened ? opened : refused).push(where);
        if (!r.opened) continue;
        if (forbid.some((re) => re.test(where) || re.test(new URL(p.url).pathname))) {
          // 3 times out of 3, one at a time, then the raw page from the server: a second method.
          let again = 1;
          for (let k = 0; k < 2; k++) if ((await opens(ctx, p.url, o.loginPath)).opened) again++;
          if (again < 3) continue;
          const raw = await ctx.request.get(p.url, { timeout: 15_000 }).catch(() => undefined);
          const body = raw ? await raw.text().catch(() => "") : "";
          const proof = raw && raw.status() === 200 && p.heading && body.toLowerCase().includes(p.heading.toLowerCase()) ? `the raw page from the server (signed in as "${role.name}", no browser) has the screen's heading "${p.heading.slice(0, 60)}"` : undefined;
          breaches.push({ url: where, ...(proof ? { proof } : {}) });
        } else if (LOW_ROLE.test(role.name) && ADMIN_LOOK.test(`${where} ${p.heading}`)) unsure.push(where);
      }
      const table = `Opened ${opened.length} of ${pages.length}: ${opened.slice(0, 8).join(", ") || "none"}.${refused.length ? ` Refused: ${refused.slice(0, 8).join(", ")}.` : ""}`;
      const base = { steps, ms: Date.now() - t0, tries: 3, failures: breaches.length ? 3 : 0 };
      if (breaches.length) {
        const proof = breaches.find((b) => b.proof)?.proof;
        out.push(plainResult(tc, "failed", `"${role.name}" can open ${breaches.map((b) => b.url).join(", ")}, which it must not open (3 times out of 3). ${table}`, { ...base, confidence: "high", ...(proof ? { confirmedBy: `Seen 3 of 3 times, one at a time, and ${proof}` } : {}) }));
      } else if (unsure.length) {
        out.push(plainResult(tc, "blocked", `Needs manual check: "${role.name}" could open ${unsure.join(", ")}, which look like admin screens. Check this role is meant to see them. ${table}`, base));
      } else {
        out.push(plainResult(tc, "passed", `${table}${forbid.length ? " None of the screens it must not open opened." : ""}`, base));
      }
    } finally {
      await ctx.close().catch(() => {});
    }
  }
  return out;
}

// ---------------------------------------------------------------- 13 + 14. Create, edit, delete on a test copy

export const FILL_JS = `(function (marker, email) {
  function shown(el) { var r = el.getBoundingClientRect(); var s = getComputedStyle(el); return r.width > 1 && r.height > 1 && s.visibility !== "hidden" && s.display !== "none"; }
  var scope = document.querySelector("[role=dialog]:not([hidden]), dialog[open], .modal.show") || document;
  var forms = Array.prototype.slice.call(scope.querySelectorAll("form")).filter(shown);
  var form = forms.filter(function (f) { return !f.querySelector("input[type=password]") && !/search/i.test(f.getAttribute("role") || "") && f.querySelectorAll("input:not([type=hidden]), textarea, select").length >= 1; })[0];
  if (!form) return null;
  var named = false, filled = 0;
  var els = form.querySelectorAll("input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=file]), textarea, select");
  for (var i = 0; i < els.length; i++) {
    var el = els[i];
    if (!shown(el) || el.disabled || el.readOnly) continue;
    var t = (el.getAttribute("type") || el.tagName).toLowerCase();
    var name = (el.getAttribute("name") || el.id || el.getAttribute("placeholder") || "").toLowerCase();
    var v = null;
    if (t === "select") { if (el.options.length > 1 && !el.value) { el.value = el.options[1].value; } el.dispatchEvent(new Event("change", { bubbles: true })); filled++; continue; }
    if (t === "checkbox" || t === "radio") { if (el.required && !el.checked) { el.click(); filled++; } continue; }
    if (el.value) continue;
    if (t === "email" || /mail/.test(name)) v = email || "glv-test@example.com";
    else if (t === "tel" || /phone|mobile/.test(name)) v = "9876543210";
    else if (t === "number" || /amount|qty|quantity|price|count/.test(name)) v = "1";
    else if (t === "date") v = "2026-12-31";
    else if (t === "url" || /website|url/.test(name)) v = "https://example.com";
    else if (t === "textarea") v = "Made by GLV's test. Safe to delete.";
    else if (!named) { v = marker; named = true; }
    else v = "GLV test";
    var proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, v);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    filled++;
  }
  if (!named) return null;
  form.setAttribute("data-glv-form", "1");
  return filled;
})`;

export async function settle(page: Page, ms = 1200): Promise<void> {
  await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(ms);
}

export async function bodyText(page: Page): Promise<string> {
  return ((await page.evaluate("document.body ? document.body.innerText : ''").catch(() => "")) as string).replace(/\s+/g, " ");
}

/** Presses the save button of the form the test filled. */
export async function save(page: Page): Promise<boolean> {
  const form = page.locator("[data-glv-form]").first();
  const btn = form.locator('button[type=submit], input[type=submit], button:text-matches("save|create|add|submit|update|done", "i")').filter({ visible: true }).first();
  if ((await btn.count().catch(() => 0)) > 0) return btn.click({ timeout: 8000 }).then(() => true, () => false);
  const any = page.locator('[role=dialog] button:text-matches("save|create|add|submit|update|done", "i"), button:text-matches("^(save|create|submit)$", "i")').filter({ visible: true }).first();
  if ((await any.count().catch(() => 0)) > 0) return any.click({ timeout: 8000 }).then(() => true, () => false);
  return false;
}

/** The record's row (or card) on the list page, and a control in it with these words. */
export async function rowControl(page: Page, marker: string, words: RegExp): Promise<boolean> {
  const row = page.locator("tr, [role=row], li, .card, [class*=item i]").filter({ hasText: marker }).filter({ visible: true }).last();
  if ((await row.count().catch(() => 0)) === 0) return false;
  const ctl = row.locator("a, button, [role=button], [role=menuitem]").filter({ visible: true });
  const n = await ctl.count().catch(() => 0);
  for (let i = 0; i < Math.min(n, 12); i++) {
    const c = ctl.nth(i);
    const label = `${(await c.innerText().catch(() => "")) || ""} ${(await c.getAttribute("aria-label").catch(() => "")) ?? ""} ${(await c.getAttribute("title").catch(() => "")) ?? ""}`;
    if (words.test(label) && !NEVER_CLICK.test(label)) return c.click({ timeout: 8000 }).then(() => true, () => false);
  }
  // A link with the record's name opens it; the control may be on its own page.
  const link = row.locator("a").filter({ hasText: marker }).first();
  if ((await link.count().catch(() => 0)) > 0 && (await link.click({ timeout: 8000 }).then(() => true, () => false))) {
    await settle(page);
    const own = page.locator("a, button, [role=button]").filter({ hasText: words }).filter({ visible: true }).first();
    if ((await own.count().catch(() => 0)) > 0) {
      const label = (await own.innerText().catch(() => "")) || "";
      if (!NEVER_CLICK.test(label)) return own.click({ timeout: 8000 }).then(() => true, () => false);
    }
  }
  return false;
}

/**
 * Create, edit and delete a record on a test copy (Lucky: "with clean-up"). The record is named
 * "GLV test <id>", so a person can find it. Only the test's own record is edited and deleted;
 * what could not be removed is listed as left over, to clean up by hand.
 */
export async function createEditDelete(o: { browser: Browser; state: unknown; pages: PageInfo[]; artifactsDir: string; log: (m: string) => void; signal?: AbortSignal }): Promise<{ result?: CaseResult; leftovers: string[] }> {
  const p = o.pages.find((x) => x.components.some((c) => c.kind === "add-record"));
  if (!p) return { leftovers: [] };
  const add = p.components.find((c) => c.kind === "add-record") as Component;
  const marker = `GLV test ${Date.now().toString(36)}`;
  const tc: TestCase = {
    id: "crud",
    kind: "create-edit-delete",
    title: `Test copy: create, edit and delete a record (${add.label.replace(/^Adds a record: /, "")})`,
    why: `${p.url} has "${add.label.replace(/^Adds a record: /, "")}". On a test copy the tool adds a record, changes it, deletes it, and cleans up.`,
    url: p.url,
    steps: [],
    expected: `A new record "${marker}" is saved and shows in the list, its change is saved, and after deleting it is gone.`,
    severity: "high",
    by: "rules",
  };
  const ctx = await o.browser.newContext({ viewport: { width: 1366, height: 900 }, storageState: o.state as State });
  await guard(ctx, "test-copy");
  await ctx.addInitScript(TOAST_WATCH).catch(() => {});
  const page = await ctx.newPage();
  page.on("dialog", (d) => d.accept().catch(() => {}));
  const fives: string[] = [];
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.length < 10 && errors.push(e.message.slice(0, 200)));
  ctx.on("response", (r) => r.status() >= 500 && fives.length < 10 && fives.push(`${r.status()} ${r.request().method()} ${r.url().slice(0, 160)}`));
  const steps: StepRecord[] = [];
  const t0 = Date.now();
  let created = false;
  let deleted = false;
  const step = async (text: string, fn: () => Promise<boolean | string>): Promise<boolean> => {
    o.signal?.throwIfAborted();
    const s0 = Date.now();
    let ok = false;
    let error: string | undefined;
    try {
      const r = await fn();
      ok = r === true;
      if (typeof r === "string") error = r;
      else if (!ok) error = "not done";
    } catch (e) {
      error = (e as Error).message.split("\n")[0].slice(0, 200);
    }
    const shot = `tool-ai-tester-crud-s${steps.length + 1}.jpg`;
    await page.screenshot({ path: path.join(o.artifactsDir, shot), type: "jpeg", quality: 60 }).catch(() => {});
    steps.push({ n: steps.length + 1, text, ok, ms: Date.now() - s0, screenshot: shot, url: page.url(), ...(error ? { error } : {}) });
    return ok;
  };
  const listHas = async (text: string) => {
    await page.goto(p.url, { waitUntil: "domcontentloaded", timeout: 30_000 });
    await settle(page);
    return (await bodyText(page)).includes(text);
  };
  let actual = "";
  let status: CaseResult["status"] = "passed";
  try {
    await page.goto(p.url, { waitUntil: "domcontentloaded", timeout: 30_000 });
    await settle(page);
    await page.evaluate(COMPONENTS_JS).catch(() => {});
    const opened = await step(`Click "${add.label.replace(/^Adds a record: /, "")}"`, async () => {
      await page.locator(add.selector ?? "body").first().click({ timeout: 8000 });
      await settle(page);
      return true;
    });
    const filled = opened && (await step(`Fill the new record's form (the name "${marker}")`, async () => {
      const n = (await page.evaluate(`${FILL_JS}(${JSON.stringify(marker)})`).catch(() => null)) as number | null;
      return n ? true : "No form with a name field opened";
    }));
    const saved = filled && (await step("Save it", async () => {
      if (!(await save(page))) return "No save button";
      await settle(page, 1800);
      return true;
    }));
    created = saved && (await step(`Check "${marker}" shows in the list`, async () => ((await listHas(marker)) ? true : "The new record is not in the list")));
    if (!created) {
      const said = ((await page.evaluate("window.__glvToasts || []").catch(() => [])) as string[]).find((m) => REFUSE.test(m));
      status = fives.length ? "failed" : "blocked";
      actual = fives.length
        ? `The server failed while saving the new record (${fives[0]}).`
        : `Could not test: ${steps.find((s) => !s.ok)?.error ?? "the record was not created"}${said ? ` (the page said "${said.slice(0, 120)}")` : ""}. The form may need values only a person knows: check create, edit and delete by hand.`;
    } else {
      const edited = `${marker} edited`;
      const editOk =
        (await step("Open the record's Edit", () => rowControl(page, marker, /\bedit\b|update|modify|✎|pencil/i))) &&
        (await step(`Change its name to "${edited}" and save`, async () => {
          await settle(page);
          const field = page.locator(`input[value="${marker}"]`).first();
          if ((await field.count().catch(() => 0)) === 0) return "The edit form did not show the record's name";
          await field.fill(edited, { timeout: 8000 });
          const form = field.locator("xpath=ancestor::form[1]");
          if ((await form.count().catch(() => 0)) > 0) await form.evaluate((f) => f.setAttribute("data-glv-form", "1")).catch(() => {});
          if (!(await save(page))) return "No save button";
          await settle(page, 1800);
          return true;
        })) &&
        (await step(`Check "${edited}" shows in the list`, async () => ((await listHas(edited)) ? true : "The change is not in the list")));
      const name = editOk ? edited : marker;
      if (!editOk) await listHas(marker).catch(() => false);
      deleted =
        (await step(`Delete "${name}" (the test's own record)`, async () => {
          if (!(await rowControl(page, name, /delete|remove|trash|🗑/i))) return "No Delete button for the record";
          await settle(page, 600);
          // A "Are you sure?" box on the page (the browser's own box is accepted above).
          const yes = page.locator('[role=dialog] button:text-matches("^(yes|ok|delete|remove|confirm)", "i"), [role=alertdialog] button:text-matches("^(yes|ok|delete|remove|confirm)", "i"), .modal.show button:text-matches("^(yes|ok|delete|remove|confirm)", "i"), .swal2-confirm').filter({ visible: true }).first();
          if ((await yes.count().catch(() => 0)) > 0) await yes.click({ timeout: 5000 }).catch(() => {});
          await settle(page, 1500);
          return true;
        })) && (await step(`Check "${name}" is gone from the list`, async () => (!(await listHas(name)) ? true : "The record is still in the list")));
      const bad = steps.find((s) => !s.ok);
      if (fives.length) {
        status = "failed";
        actual = `The server failed during ${bad ? bad.text.toLowerCase() : "the task"} (${fives[0]}).`;
      } else if (bad && /is still in the list|is not in the list/.test(bad.error ?? "")) {
        status = "failed";
        tc.severity = "medium";
        actual = `${bad.text}: ${bad.error}.`;
      } else if (bad) {
        status = "blocked";
        actual = `Could not test: ${bad.text.toLowerCase()}: ${bad.error}. Created ✓${editOk ? ", edited ✓" : ""}${deleted ? ", deleted ✓" : ""}.`;
      } else actual = `Created "${marker}", changed it, and deleted it: each step showed in the list.`;
    }
  } catch (e) {
    status = "blocked";
    actual = `Could not test: ${(e as Error).message.split("\n")[0].slice(0, 200)}`;
  } finally {
    await ctx.close().catch(() => {});
  }
  const leftovers = created && !deleted ? [`A record named "${marker}" (or "${marker} edited") on ${p.url}: delete it by hand.`] : [];
  return {
    result: plainResult(tc, status, actual, { steps, ms: Date.now() - t0, consoleErrors: errors, failedRequests: fives, failures: status === "failed" ? 1 : 0, tries: 1 }),
    leftovers,
  };
}

// ---------------------------------------------------------------- 15. Requirements

const LINKS: [RegExp, CaseKind[]][] = [
  [/search/i, ["search", "search-nothing"]],
  [/forgot|reset (the |your )?password/i, ["forgot-password", "forgot-password-link", "email-arrives"]],
  [/sign ?up|register|create (an )?account/i, ["signup-validation", "email-arrives"]],
  [/sign ?in|log ?in|login|password/i, ["login", "login-wrong-password"]],
  [/upload|convert|merge|compress|split|pdf|jpg|png/i, ["upload-convert", "upload-wrong-type", "upload-edge", "tool-controls"]],
  [/in your browser|never leaves?|no sign[- ]?up|privacy|promise|claim/i, ["tool-claim"]],
  [/contact|enquir|inquir|lead/i, ["contact-validation", "contact-submit", "form-combos"]],
  [/menu|navigation|nav bar/i, ["main-menu"]],
  [/cart|checkout|basket/i, ["cart-checkout", "store-journey"]],
  [/product (list|page|picture|image)s?|catalog(ue)?|each product/i, ["shop-catalogue"]],
  [/keyboard|tab key|without (a )?mouse/i, ["keyboard-form", "tool-keyboard"]],
  [/book|meeting|appointment|demo/i, ["book-meeting"]],
  [/filter|sort/i, ["filters-sort", "page-controls"]],
  [/\b(save|favou?rite|bookmark|assistant|chat ?bot|ai chat|categor(y|ies))\b/i, ["page-controls"]],
  [/\b3d\b|canvas|webgl|360|rotate the (model|view)/i, ["canvas-3d"]],
  [/create|add|edit|delete|record/i, ["create-edit-delete", "open-record"]],
  [/role|admin|permission|access/i, ["role-access", "signed-out-blocked"]],
  [/offline|connection|server error|500/i, ["form-offline", "form-server-error"]],
  [/email|otp|one-time|code/i, ["email-arrives"]],
];

/** The owner's requirements (one per line) as tasks, each with its expected result. */
export function requirementCases(text: string, sites: SiteMap[], o: { ai: boolean; budget: number }): TestCase[] {
  const pages = sites.flatMap((s) => s.pages);
  const start = sites[0]?.startUrl ?? "";
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*([-*•]|\d+[.)])\s*/, "").trim())
    .filter((l) => l.length >= 4)
    .slice(0, 20);
  return lines.map((line, i): TestCase => {
    const quoted = [...line.matchAll(/["“]([^"”]{2,80})["”]/g)].map((m) => m[1].trim());
    const lower = line.toLowerCase();
    const pathWord = /(^|\s)(\/[\w\-/#.]*)/.exec(line)?.[2];
    const words = lower.replace(/["“][^"”]*["”]/g, " ").split(/[^a-z0-9]+/).filter((w) => w.length > 3 && !/^(page|shows?|should|must|have|with|that|this|when|from|into|user|users|their|there|the)$/.test(w));
    const page =
      (pathWord && pages.find((p) => keyOf(p.url).endsWith(pathWord.replace(/\/$/, "")) || new URL(p.url).pathname === pathWord)) ||
      pages.find((p) => words.some((w) => new URL(p.url).pathname.toLowerCase().includes(w) || new URL(p.url).hash.toLowerCase().includes(w) || p.heading.toLowerCase().includes(w)));
    const base = { id: `req${i + 1}`, title: `Requirement ${i + 1}: ${line.slice(0, 120)}`, why: "From the requirements the owner pasted.", by: "rules" as const, severity: "medium" as const };
    if (quoted.length) {
      return {
        ...base,
        kind: "requirement",
        url: page?.url ?? start,
        steps: [{ do: "page-ok" }, { do: "wait", ms: 800 }, ...quoted.map((q): Action => ({ do: "see", text: q }))],
        expected: `${page ? `${new URL(page.url).pathname}${new URL(page.url).hash}` : "The page"} shows ${quoted.map((q) => `"${q}"`).join(" and ")}.`,
        ...(page && pages.indexOf(page) >= (sites[0]?.pages.length ?? 0) ? { signedIn: true } : {}),
      };
    }
    const linked = [...new Set(LINKS.filter(([re]) => re.test(line)).flatMap(([, k]) => k))];
    if (linked.length) return { ...base, kind: "requirement", url: page?.url ?? start, steps: [], linked, expected: `It works: ${line.replace(/\.$/, "")}.` };
    if (page) return { ...base, kind: "requirement", url: page.url, steps: [{ do: "page-ok" }, { do: "screenshot", label: "the page" }], expected: `${new URL(page.url).pathname} opens without an error (${line.replace(/\.$/, "")}).`, ...(pages.indexOf(page) >= (sites[0]?.pages.length ?? 0) ? { signedIn: true } : {}) };
    if (o.ai) return { ...base, kind: "ai-goal", by: "ai", url: start, steps: [], expected: line, goal: `Check this requirement of the site and report if it is not met: ${line}`, budget: o.budget };
    return { ...base, kind: "requirement", url: start, steps: [], linked: [], expected: line };
  });
}

/** What each kind of task checks, in plain words (round 9: the requirements preview). */
const KIND_WORDS: Partial<Record<CaseKind, string>> = {
  search: "search", "search-nothing": "search with no results", "forgot-password": "forgot password", "forgot-password-link": "the forgot-password link",
  "email-arrives": "the email arriving in the test inbox", "signup-validation": "sign-up form checks", login: "sign-in", "login-wrong-password": "sign-in with a wrong password",
  "upload-convert": "upload and convert", "upload-wrong-type": "a wrong file type", "upload-edge": "awkward files (damaged, empty, password, limits)", "tool-claim": "the tool's promises", "tool-controls": "each of the tool's controls", "tool-keyboard": "the tool with the keyboard only", "tool-browser": "the tool in Firefox and WebKit", "contact-validation": "contact form checks", "contact-submit": "sending the contact form",
  "form-combos": "form combinations", "main-menu": "the main menu", "cart-checkout": "the cart", "shop-catalogue": "the product list", "keyboard-form": "the form with the keyboard only", "book-meeting": "booking a meeting", "filters-sort": "filters and sorting",
  "create-edit-delete": "create, edit and delete (test copy)", "open-record": "opening a record", "role-access": "each role's screens", "signed-out-blocked": "signed-out pages staying closed",
  "form-offline": "no connection", "form-server-error": "a server error",
  "search-hostile": "odd and hostile text in the search box", "canvas-3d": "the 3D or canvas view", "page-controls": "each control of the page (filters, Save, assistant)",
};

/**
 * Round 9 (Lucky: "paste requirements and get tests with expected results"): what each line becomes
 * before any test runs: the expected result, how it is checked, and whether it needs a person.
 * The same rules as requirementCases. Pure, for tests and the project's test plan page.
 */
export function requirementPreview(text: string, ai = false): { n: number; requirement: string; expected: string; how: string; manual: boolean }[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*([-*•]|\d+[.)])\s*/, "").trim())
    .filter((l) => l.length >= 4)
    .slice(0, 20)
    .map((line, i) => {
      const quoted = [...line.matchAll(/["“]([^"”]{2,80})["”]/g)].map((m) => m[1].trim());
      const pathWord = /(^|\s)(\/[\w\-/#.]*)/.exec(line)?.[2];
      const base = { n: i + 1, requirement: line };
      if (quoted.length) return { ...base, expected: `${pathWord ?? "The page it names (or the home page)"} shows ${quoted.map((q) => `"${q}"`).join(" and ")}.`, how: "Opens the page and looks for the quoted words on the screen.", manual: false };
      const linked = [...new Set(LINKS.filter(([re]) => re.test(line)).flatMap(([, k]) => k))];
      if (linked.length) return { ...base, expected: `It works: ${line.replace(/\.$/, "")}.`, how: `Checked by the tasks for ${linked.slice(0, 4).map((k) => KIND_WORDS[k] ?? k).join(", ")}.`, manual: false };
      if (pathWord) return { ...base, expected: `${pathWord} opens without an error (${line.replace(/\.$/, "")}).`, how: `Opens ${pathWord} and checks it loads, with a screenshot.`, manual: false };
      if (ai) return { ...base, expected: line, how: "The AI model explores the site with this as its goal, and reports if it is not met.", manual: false };
      return { ...base, expected: line, how: "Needs manual check: no quoted words, page or feature the tool knows. Put the exact words in quotes, or turn on an AI model.", manual: true };
    });
}

/** A requirement's result from the cases it is about (search, sign-in...), once they have run. */
export function settleRequirement(tc: TestCase, cases: CaseResult[]): CaseResult {
  const linked = tc.linked ?? [];
  if (!linked.length) return plainResult(tc, "blocked", `Needs manual check: the tool could not turn this requirement into steps on its own (no AI model, no quoted text, no page or feature it names). Check by hand: ${tc.expected}`);
  const related = cases.filter((c) => linked.includes(c.kind) && c.status !== "skipped");
  const ids = related.map((c) => c.id);
  if (!related.length) return plainResult(tc, "blocked", `Needs manual check: no task in this test covers it (the pages tested had nothing for: ${linked.slice(0, 3).join(", ")}). Check by hand: ${tc.expected}`, { linkedTo: [] });
  const failed = related.filter((c) => c.status === "failed");
  if (failed.length) return plainResult(tc, "failed", `Not met: ${failed.map((c) => `${c.title} (${c.actual.slice(0, 160)})`).join("; ")}`, { linkedTo: ids, severity: failed[0].severity });
  const passed = related.filter((c) => c.status === "passed");
  if (passed.length) return plainResult(tc, "passed", `Met: ${passed.map((c) => c.title).slice(0, 4).join("; ")} passed.`, { linkedTo: ids });
  return plainResult(tc, "blocked", `Could not test: ${related[0].title}: ${related[0].actual.slice(0, 200)}`, { linkedTo: ids });
}

// ---------------------------------------------------------------- 16. Form combinations and error handling

/** Round 10: a form's fields as discovery saw them (the ones a visitor can use). */
export interface ModelField {
  key: string;
  type: string;
  name: string;
  id: string;
  label: string;
  placeholder: string;
  autocomplete: string;
  required: boolean;
  minlength: number;
  maxlength?: number;
  /** The lowest and highest value a number or date field allows (its min and max). */
  min?: string;
  max?: string;
  options: number;
}

/**
 * Round 10 (Lucky: "positive, negative, boundary and equivalence tests for every field type"): the
 * value just outside a number or date field's range. Pure, for tests.
 */
export function outside(f: Pick<ModelField, "type" | "min" | "max">, side: "min" | "max"): string | undefined {
  const v = side === "min" ? f.min : f.max;
  if (!v) return undefined;
  if (f.type === "number" || f.type === "range") {
    const n = Number(v);
    return Number.isFinite(n) ? String(side === "min" ? n - 1 : n + 1) : undefined;
  }
  if (f.type === "date" && /^\d{4}-\d{2}-\d{2}$/.test(v)) {
    const d = new Date(`${v}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + (side === "min" ? -1 : 1));
    return d.toISOString().slice(0, 10);
  }
  return undefined;
}

/** The form's fields from the explorer's look at it; none when it is not known. Pure. */
export function formModel(c?: Component): ModelField[] {
  try {
    const list = JSON.parse(String(c?.meta?.fl ?? "[]")) as ModelField[];
    return Array.isArray(list) ? list.filter((f) => f && typeof f.type === "string") : [];
  } catch {
    return [];
  }
}

/** How a field is named in a case title ("the name", "the "What are you planning?" list"). Pure. */
export function fieldWords(f: ModelField): string {
  const kind = fieldKind(f);
  if (kind === "select") return `the "${f.label}" list`;
  if (kind === "checkbox") return `the "${f.label}" box`;
  return FIELD_WORDS[kind] === "text" ? `the "${f.label}" field` : `the ${FIELD_WORDS[kind]}`;
}

/** Form combinations, no connection and a server error (made up in the browser: nothing reaches the site). */
export function formErrorCases(site: SiteMap, fileSets: Map<string, FileSet>, testEmail?: string): TestCase[] {
  const out: TestCase[] = [];
  const email = testEmail || ENQUIRY.email;
  const cp = site.pages.find((p) => p.components.some((c) => c.kind === "contact-form"));
  if (cp) {
    const comp = cp.components.find((c) => c.kind === "contact-form");
    const scope = comp?.selector;
    const model = formModel(comp);
    // Round 10 (Lucky: "Fill every required field with valid test data, change only the field under
    // test, and read that field's message"): every case fills the whole form, then changes one thing.
    const fill = (set?: Record<string, string>): Action => ({ do: "fill-form", scope, email, ...(set ? { set } : {}) });
    const all = (): Action[] => [fill()];
    const where = new URL(cp.url).pathname;
    // Round 12 again (demo /mobile/contact/ has name, phone, details and a consent box, no email): the
    // wrong-email case is made only when the form has an email field (or its fields are not known).
    if (!model.length || model.some((f) => fieldKind(f) === "email"))
    out.push({
      id: "combo1",
      kind: "form-combos",
      title: `Contact form on ${where}: a wrong email address ("name@"), every other field valid`,
      why: "The commonest typo. The form should catch it before sending.",
      url: cp.url,
      steps: [fill({ email: "name@" }), { do: "click", target: "@submit", scope }, { do: "wait", ms: 2000 }],
      expected: "The email field says the address is wrong, and nothing is sent.",
      severity: "low",
      by: "rules",
      field: ["email"],
    });
    // Each required field left empty, one at a time (name, email, phone, the drop-down, message, the terms box).
    const required = model.length ? model.filter((f) => f.required && !["radio", "file", "password"].includes(fieldKind(f))) : (["message", "name"].map((k) => ({ key: k, type: "text", name: k, id: "", label: k, placeholder: "", autocomplete: "", required: true, minlength: 0, options: 0 })) as ModelField[]);
    for (const f of required.slice(0, 7)) {
      const kind = fieldKind(f);
      const target = model.length ? f.key || f.label : f.key;
      const what = kind === "select" ? `choose nothing in ${fieldWords(f)}` : kind === "checkbox" ? `do not tick ${fieldWords(f)}` : `leave ${fieldWords(f)} empty`;
      out.push({
        id: `combo-${(f.key || kind).replace(/[^a-z0-9]/gi, "").slice(0, 20) || kind}`,
        kind: "form-combos",
        title: `Contact form on ${where}: ${what}, every other field valid`,
        why: `The form marks ${fieldWords(f)} as required. With every other field filled in correctly, the form should ask for it.`,
        url: cp.url,
        steps: [...(model.length ? [] : [{ do: "if-required", target: `@field:${f.key}`, scope } as Action]), fill({ [target]: "" }), { do: "click", target: "@submit", scope }, { do: "wait", ms: 2000 }],
        expected: `${fieldWords(f).replace(/^the/, "The")} shows a message asking for it, and nothing is sent.`,
        severity: "low",
        by: "rules",
        field: [target],
      });
    }
    // Round 10 (Lucky: "boundary tests"): one character below the shortest the form allows.
    for (const f of model.filter((x) => x.minlength >= 2 && ["name", "message", "first-name", "text"].includes(fieldKind(x))).slice(0, 2)) {
      const short = "Ab Cd Ef Gh Ij Kl Mn Op Qr St Uv Wx Yz".slice(0, f.minlength - 1);
      out.push({
        id: `bound-${(f.key || "f").replace(/[^a-z0-9]/gi, "").slice(0, 20)}`,
        kind: "form-formats",
        title: `Contact form on ${where}: ${fieldWords(f)} one character too short (${f.minlength - 1} of at least ${f.minlength})`,
        why: `Boundary test: the form asks for at least ${f.minlength} characters in ${fieldWords(f)}. One less must be refused, with a message at that field.`,
        url: cp.url,
        steps: [fill({ [f.key || f.label]: short }), { do: "click", target: "@submit", scope }, { do: "wait", ms: 2000 }],
        expected: `${fieldWords(f).replace(/^the/, "The")} says it is too short, and nothing is sent.`,
        severity: "low",
        by: "rules",
        field: [f.key || f.label],
      });
    }
    // Round 10: number and date fields, one step outside their range (negative boundary).
    for (const f of model.filter((x) => (x.type === "number" || x.type === "date") && (x.min || x.max)).slice(0, 2)) {
      for (const side of ["min", "max"] as const) {
        const v = outside(f, side);
        if (!v) continue;
        out.push({
          id: `bound-${side}-${(f.key || "f").replace(/[^a-z0-9]/gi, "").slice(0, 20)}`,
          kind: "form-formats",
          title: `Contact form on ${where}: ${fieldWords(f)} ${side === "min" ? "below its lowest" : "above its highest"} value (${v}; allowed ${f.min || "any"} to ${f.max || "any"})`,
          why: `Boundary test: ${fieldWords(f)} allows ${f.min || "any"} to ${f.max || "any"}. One step outside must be refused, with a message at that field.`,
          url: cp.url,
          steps: [fill({ [f.key || f.label]: v }), { do: "click", target: "@submit", scope }, { do: "wait", ms: 2000 }],
          expected: `${fieldWords(f).replace(/^the/, "The")} says the value is out of range, and nothing is sent.`,
          severity: "low",
          by: "rules",
          field: [f.key || f.label],
        });
      }
    }
    // Round 10 (equivalence, positive): a valid address of another common shape must be accepted.
    const emailField = model.find((x) => fieldKind(x) === "email");
    if (emailField) {
      out.push({
        id: "accept-email",
        kind: "form-formats",
        title: `Contact form on ${where}: a valid email address of another common shape ("rahul.mehta@example.co.in") is accepted`,
        why: "Equivalence test: addresses with a dot before the @ and a two-part ending (.co.in) are valid and common in India. The form must not refuse them.",
        url: cp.url,
        steps: [fill({ [emailField.key || emailField.label]: "rahul.mehta@example.co.in" }), { do: "click", target: "@submit", scope }, { do: "wait", ms: 2000 }],
        expected: "The email field shows no message: the address is accepted.",
        severity: "low",
        by: "rules",
        field: [emailField.key || emailField.label],
        accept: true,
      });
    }
    out.push({
      id: "offline1",
      kind: "form-offline",
      title: `Contact form on ${where}: send it with no internet connection`,
      why: "On a phone the connection drops (a train, a lift). The visitor must be told the message did not go, not left thinking it did.",
      url: cp.url,
      steps: [...all(), { do: "offline" }, { do: "click", target: "@submit", scope }, { do: "wait", ms: 3000 }],
      expected: "A message says it could not be sent (no connection); no thank-you message.",
      severity: "low",
      by: "rules",
      testMode: true,
    });
    out.push({
      id: "error500",
      kind: "form-server-error",
      title: `Contact form on ${where}: the server fails (500) when sending`,
      why: "Servers fail sometimes. The visitor must see that the message did not go, not a thank-you while the enquiry is lost. (The error is made up in the test browser: nothing reaches the site.)",
      url: cp.url,
      steps: [{ do: "server-error" }, ...all(), { do: "click", target: "@submit", scope }, { do: "wait", ms: 3000 }],
      expected: "A message says something went wrong; it does not say thank you.",
      severity: "medium",
      by: "rules",
      testMode: true,
    });
    out.push(...pairwiseFormCases(cp.url, where, scope, email, model));
    out.push(...stateFormCases(cp.url, where, scope, all, (set) => [fill(set)]));
    // Round 8 (Lucky: race conditions): a visitor double-clicks Send while the server is slow.
    out.push({
      id: "double-send",
      kind: "double-submit",
      title: `Contact form on ${where}: press Send twice quickly while the server is slow`,
      why: "Many visitors double-click. If the button stays on while the message is sending, the site gets the same enquiry twice. (The slow server is made in the test browser, and in test mode nothing reaches the site.)",
      url: cp.url,
      steps: [...all(), { do: "slow-server", ms: 4000, any: true }, { do: "click", target: "@submit", scope, twice: true }, { do: "wait", ms: 6000 }],
      expected: "The form sends once: the second press is ignored (the button turns off or shows it is sending).",
      severity: "low",
      by: "rules",
      testMode: true,
    });
  }
  // A file tool: no connection, a server error, a slow server, and trying again after an error
  // (round 8, Lucky: "test network errors, server errors, timeouts and retry options"). Each gets the
  // same files and steps as the tool's main task, so its button turns on (3 files for a merge, a page
  // chosen for a page tool). The failures are made up in the test browser: nothing reaches the site.
  let tools = 0;
  for (const p of site.pages) {
    const c = p.components.find((x) => x.kind === "file-upload");
    const set = c ? fileSets.get(fileKey(p.url, c)) : undefined;
    if (!c || !set || tools >= 2) continue;
    tools++;
    const task = toolTask(p, c, set);
    const prep = toolSteps(c, task);
    const name = p.heading || p.title;
    const k = tools === 1 ? "" : String(tools);
    out.push({
      id: `error500tool${k}`,
      kind: "form-server-error",
      title: `${name}: the server fails (500) during the conversion`,
      why: "Servers fail sometimes. The visitor must get a clear message, not a spinner for ever or a broken file. (The error is made up in the test browser: nothing reaches the site.)",
      url: p.url,
      // The failure starts after the files are in, so it hits the conversion, not the upload.
      steps: [...prep, { do: "server-error" }, { do: "click", target: "@action" }, { do: "wait", ms: 5000 }],
      expected: "A message says the conversion failed; no broken file is given.",
      severity: "medium",
      by: "rules",
    });
    out.push({
      id: `offline-tool${k}`,
      kind: "form-offline",
      title: `${name}: the internet drops before the button is pressed`,
      why: "On a phone the connection drops. The visitor must be told it did not work, not left waiting; a tool that works in the browser should still give the file.",
      url: p.url,
      steps: [...prep, { do: "offline" }, { do: "click", target: "@action" }, { do: "wait", ms: 4000 }],
      expected: "A message says there is no connection (or the tool works offline and gives the file); no endless spinner.",
      severity: "low",
      by: "rules",
    });
    out.push({
      id: `slow-tool${k}`,
      kind: "slow-server",
      title: `${name}: the server is slow (answers after 15 s)`,
      why: "A busy server answers late. The visitor must see that the tool is working (a message, a spinner, a greyed-out button), and the file must still come back. (The delay is made in the test browser.)",
      url: p.url,
      steps: [...prep, { do: "slow-server", ms: 15_000 }, { do: "download", target: "@action", expect: task.expect }],
      expected: `The page shows it is working while it waits, then gives back ${task.says}.`,
      severity: "low",
      by: "rules",
    });
    out.push({
      id: `double-tool${k}`,
      kind: "double-submit",
      title: `${name}: press the main button twice quickly`,
      why: "Many visitors double-click, or press again when nothing seems to happen. The tool should still give back one correct file, without an error or a stuck page.",
      url: p.url,
      steps: [...prep, { do: "slow-server", ms: 2500 }, { do: "download", target: "@action", expect: task.expect, twice: true }],
      expected: `The second press is ignored or harmless: the tool gives back ${task.says}, with no error.`,
      severity: "medium",
      by: "rules",
    });
    out.push({
      id: `retry-tool${k}`,
      kind: "retry-after-error",
      title: `${name}: the server fails once, then the visitor tries again`,
      why: "After a server hiccup, a visitor presses the button again. It should work without reloading the page and adding the files again. (The error is made up in the test browser: nothing reaches the site.)",
      url: p.url,
      steps: [...prep, { do: "server-error", times: 1 }, { do: "click", target: "@action" }, { do: "wait", ms: 3000 }, { do: "download", target: "@retry", expect: task.expect }],
      expected: `A message says the first try failed; pressing again gives back ${task.says}.`,
      severity: "low",
      by: "rules",
    });
  }
  return out;
}

/**
 * Round 9 (Lucky: "test data sets per field type, and error and state tests (500, timeout, retry,
 * refresh or back after submit, double submit, session timeout)"). The contact form's phone field
 * gets the wrong formats from the test data, and the form is sent into a server that never answers,
 * a server that fails once, then refreshed and left with Back after sending. Every answer is made up
 * in the test browser: nothing reaches the site.
 */
export function stateFormCases(url: string, where: string, scope: string | undefined, all: () => Action[], change?: (set: Record<string, string>) => Action[]): TestCase[] {
  const out: TestCase[] = [];
  for (const v of badValues("phone", 2)) {
    out.push({
      id: `format-phone-${out.length + 1}`,
      kind: "form-formats",
      title: `Contact form on ${where}: a wrong phone number (${v.says}: "${v.value}")`,
      why: "Test data for the phone field: a wrong number must be caught before sending, or the enquiry cannot be answered by phone.",
      url,
      steps: [{ do: "if-field", target: "@field:phone", scope }, ...(change ? change({ phone: v.value }) : [...all(), { do: "fill", target: "@field:phone", value: v.value, scope } as Action]), { do: "click", target: "@submit", scope }, { do: "wait", ms: 2000 }],
      expected: "The phone field says the number is wrong, and nothing is sent.",
      severity: "low",
      by: "rules",
      testMode: true,
      field: ["phone"],
    });
  }
  out.push({
    id: "timeout-form",
    kind: "form-timeout",
    title: `Contact form on ${where}: the server does not answer (a timeout)`,
    why: "A busy server may take a long time or never answer. While it waits, the visitor must see the form is sending (a greyed-out button, \"Sending…\"), and must not be told \"thank you\" before the answer comes. (The wait is made in the test browser.)",
    url,
    steps: [...all(), { do: "slow-server", ms: 25_000 }, { do: "click", target: "@submit", scope }, { do: "watch-busy", ms: 6000 }, { do: "wait", ms: 1000 }],
    expected: "While the server has not answered, the form shows it is sending and does not say thank you.",
    severity: "low",
    by: "rules",
    testMode: true,
  });
  out.push({
    id: "retry-form",
    kind: "retry-after-error",
    title: `Contact form on ${where}: the server fails once, then the visitor presses Send again`,
    why: "After a server hiccup, a visitor presses Send again. The form must let them, without typing everything again. (The error is made up in the test browser: nothing reaches the site.)",
    url,
    steps: [...all(), { do: "server-error", times: 1 }, { do: "click", target: "@submit", scope }, { do: "wait", ms: 2500 }, { do: "click", target: "@submit", scope }, { do: "wait", ms: 2500 }],
    expected: "The first send fails with a message; pressing Send again sends it again.",
    severity: "low",
    by: "rules",
    testMode: true,
  });
  out.push({
    id: "refresh-form",
    kind: "refresh-after-submit",
    title: `Contact form on ${where}: refresh the page after sending`,
    why: "Visitors press F5 on the thank-you page. A form that sends again on refresh gives the site the same enquiry twice. (The answer is made up in the test browser: nothing reaches the site.)",
    url,
    steps: [{ do: "fake-success" }, ...all(), { do: "click", target: "@submit", scope }, { do: "wait", ms: 2500 }, { do: "reload" }],
    expected: "Refreshing after sending does not send the form again.",
    severity: "low",
    by: "rules",
    testMode: true,
  });
  out.push({
    id: "back-form",
    kind: "back-after-submit",
    title: `Contact form on ${where}: press Back after sending`,
    why: "Visitors press Back after sending. They should get the page back, not \"Confirm Form Resubmission\", and the form must not send again. (The answer is made up in the test browser: nothing reaches the site.)",
    url,
    steps: [{ do: "fake-success" }, ...all(), { do: "click", target: "@submit", scope }, { do: "wait", ms: 2500 }, { do: "back" }],
    expected: "Back returns to the page without an error, and nothing is sent again.",
    severity: "low",
    by: "rules",
    testMode: true,
  });
  return out;
}

/**
 * Round 8 (Lucky: "pairwise form tests"), round 10 (Lucky: "Pairwise: Passed (4 tasks) comes from
 * empty-field tests. They are not pairwise tests"): the contact form's real fields (name, email,
 * phone, the drop-down, message, the terms box...), each with its valid value and the wrong ones a
 * visitor gives (empty, too short, a broken email, letters for a phone, nothing chosen, not ticked),
 * combined two by two the way PICT does it (every pair of values of any two fields appears in some
 * case). A case with two or more wrong values, at least one of them typed in, is kept; every field
 * not in the combination is filled in correctly.
 */
export function pairwiseFormCases(url: string, where: string, scope: string | undefined, email: string, model: ModelField[] = []): TestCase[] {
  const fields = model.length
    ? model
    : ([
        { key: "name", type: "text", name: "name", id: "", label: "name", placeholder: "", autocomplete: "", required: true, minlength: 0, options: 0 },
        { key: "email", type: "email", name: "email", id: "", label: "email", placeholder: "", autocomplete: "", required: true, minlength: 0, options: 0 },
        { key: "message", type: "textarea", name: "message", id: "", label: "message", placeholder: "", autocomplete: "", required: true, minlength: 0, options: 0 },
      ] as ModelField[]);
  // Each field's values: "good", then the wrong ones (by kind; a field that is not required is not wrong empty).
  const wrongOf = (f: ModelField): { value: string; says: string }[] => {
    const kind = fieldKind(f);
    const empty = f.required ? [{ value: "", says: kind === "select" ? "nothing chosen" : kind === "checkbox" ? "not ticked" : "empty" }] : [];
    if (kind === "email") return [...empty, ...badValues("email", 3).map((v) => ({ value: v.value, says: `"${v.value}"` }))];
    if (kind === "phone") return [...empty, ...badValues("phone", 2).map((v) => ({ value: v.value, says: `"${v.value}"` }))];
    if (kind === "name" || kind === "first-name") return [...empty, { value: "A", says: '"A"' }];
    if (kind === "message") return [...empty, { value: "a", says: '"a"' }];
    if (kind === "select" || kind === "checkbox") return empty;
    return [];
  };
  const dims = fields.map((f) => ({ f, wrong: wrongOf(f) })).filter((x) => x.wrong.length).slice(0, 6);
  if (dims.length < 2) return [];
  const rows = pairwise(dims.map((x, i) => ({ name: String(i), values: ["good", ...x.wrong.map((_, j) => String(j))] })))
    .map((r) => r.map((v, i) => (v === "good" ? undefined : dims[i].wrong[Number(v)])))
    .filter((r) => r.filter(Boolean).length >= 2 && r.some((v) => v && v.value !== ""));
  return rows.slice(0, 6).map((r, i) => {
    const set: Record<string, string> = {};
    const said: string[] = [];
    const targets: string[] = [];
    r.forEach((v, k) => {
      if (!v) return;
      const f = dims[k].f;
      const key = f.key || f.label;
      set[key] = v.value;
      targets.push(key);
      said.push(`${fieldWords(f).replace(/^the /, "")} ${v.says}`);
    });
    return {
      id: `pair${i + 1}`,
      kind: "form-combos" as const,
      title: `Contact form on ${where}: combination ${i + 1} of ${Math.min(rows.length, 6)} (${said.join(", ")}; every other field valid)`,
      why: `Pairwise test over the form's ${dims.length} fields that can be wrong (${dims.map((x) => fieldWords(x.f).replace(/^the /, "")).join(", ")}): every pair of their values is covered by ${rows.length} combination${rows.length === 1 ? "" : "s"}. This one has ${targets.length} wrong at once, a mix visitors really make. The form must catch it before sending, at one of those fields.`,
      url,
      steps: [{ do: "fill-form", scope, email, set } as Action, { do: "click", target: "@submit", scope }, { do: "wait", ms: 2000 }],
      expected: "The form says what is wrong at one of the wrong fields (not at a field filled in correctly), and nothing is sent.",
      severity: "low" as const,
      by: "rules" as const,
      field: targets,
      // Round 12: a one-letter name or message on a field with no minimum length may be allowed.
      ...(r.filter(Boolean).every((v) => v && (v.value === "A" || v.value === "a")) ? { soft: true } : {}),
    };
  });
}

// ---------------------------------------------------------------- 16. Emails and one-time codes

interface MailItem {
  ID: string;
  Subject?: string;
  Created?: string;
}

/** The first email to this address that came after `since` (Mailpit's API), or undefined after the wait. */
export async function newEmail(mailUrl: string, address: string, since: number, ms: number, signal?: AbortSignal): Promise<{ subject: string; text: string; html: string } | undefined> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    signal?.throwIfAborted();
    const q = new URL("/api/v1/search", mailUrl);
    q.searchParams.set("query", `to:"${address}"`);
    q.searchParams.set("limit", "10");
    const list = (await fetch(q, { signal: AbortSignal.timeout(10_000) }).then((r) => (r.ok ? r.json() : {})).catch(() => ({}))) as { messages?: MailItem[] };
    for (const m of list.messages ?? []) {
      if (m.Created && Date.parse(m.Created) < since - 5000) continue;
      const full = (await fetch(new URL(`/api/v1/message/${encodeURIComponent(m.ID)}`, mailUrl), { signal: AbortSignal.timeout(10_000) }).then((r) => (r.ok ? r.json() : null)).catch(() => null)) as { Subject?: string; Text?: string; HTML?: string } | null;
      if (full) return { subject: full.Subject ?? "", text: full.Text ?? "", html: full.HTML ?? "" };
    }
    await new Promise((ok) => setTimeout(ok, 2000));
  }
  return undefined;
}

const linkIn = (html: string, text: string, words: RegExp) => {
  for (const m of html.matchAll(/href\s*=\s*["']([^"']+)["']/gi)) if (/^https?:/i.test(m[1]) && words.test(m[1])) return m[1].replace(/&amp;/g, "&");
  return /(https?:\/\/\S+)/.exec(text.split(/\r?\n/).find((l) => words.test(l)) ?? "")?.[1];
};

/**
 * Emails and one-time codes (Lucky: "email/OTP tests"). With the test mailbox on and a test copy
 * (or "Send forms"): the forgot-password email for the test account arrives with a reset link, and
 * a sign-up gets its code or link, which the test then uses. Without them: skipped, and why.
 */
export async function emailCases(o: { browser: Browser; site: SiteMap; mailUrl?: string; username?: string; allowed: boolean; testCopy: boolean; log: (m: string) => void; signal?: AbortSignal; artifactsDir: string }): Promise<{ results: CaseResult[]; leftovers: string[] }> {
  const forgot = o.site.pages.find((p) => p.components.some((c) => c.kind === "forgot-form"));
  const signup = o.site.pages.find((p) => p.components.some((c) => c.kind === "signup-form"));
  if (!forgot && !signup) return { results: [], leftovers: [] };
  const tc = (id: string, title: string, url: string, expected: string): TestCase => ({ id, kind: "email-arrives", title, why: "The site sends this email; users are stuck without it.", url, steps: [], expected, severity: "medium", by: "rules" });
  const results: CaseResult[] = [];
  const leftovers: string[] = [];
  if (!o.mailUrl || !o.allowed) {
    const t = tc("email0", "Emails and one-time codes (forgot password, sign-up)", (forgot ?? signup)!.url, "The email arrives with a working link or code.");
    results.push(plainResult(t, "skipped", !o.mailUrl ? "Not checked: turn on the test mailbox (Owner panel > Modules > Test mailbox) and send the test copy's email to it, so the test can read what the site sends." : 'Not checked: it makes the site send real emails. Turn on "This is a test copy" (or "Send forms" for your own test site).'));
    return { results, leftovers };
  }
  const run = async (t: TestCase, page: PageInfo, kind: "forgot-form" | "signup-form", address: string, password?: string) => {
    const ctx = await o.browser.newContext({ viewport: { width: 1366, height: 900 } });
    await guard(ctx, "test-copy");
    const pg = await ctx.newPage();
    const steps: StepRecord[] = [];
    const t0 = Date.now();
    const shot = async (text: string, ok: boolean, error?: string) => {
      const name = `tool-ai-tester-${t.id}-s${steps.length + 1}.jpg`;
      await pg.screenshot({ path: path.join(o.artifactsDir, name), type: "jpeg", quality: 60 }).catch(() => {});
      steps.push({ n: steps.length + 1, text, ok, ms: 0, screenshot: name, url: pg.url(), ...(error ? { error } : {}) });
    };
    try {
      await pg.goto(page.url, { waitUntil: "domcontentloaded", timeout: 30_000 });
      await settle(pg, 600);
      await pg.evaluate(COMPONENTS_JS).catch(() => {});
      const sel = page.components.find((c) => c.kind === kind)?.selector ?? "form";
      const form = pg.locator(sel).first();
      await form.locator("input[type=email], input[name*=email i], input[type=text], input:not([type])").first().fill(address, { timeout: 8000 });
      if (password) for (const f of await form.locator("input[type=password]").all()) await f.fill(password, { timeout: 5000 }).catch(() => {});
      for (const f of await form.locator("input[name*=name i]:not([type=email]):not([name*=user i])").all()) await f.fill("GLV Test", { timeout: 3000 }).catch(() => {});
      const since = Date.now();
      await form.locator("button[type=submit], input[type=submit], button").first().click({ timeout: 8000 });
      await settle(pg, 1500);
      await shot(`Send the ${kind === "forgot-form" ? "forgot-password" : "sign-up"} form for ${address}`, true);
      o.log(`AI tester: waiting up to 60 s for the email to ${address}`);
      const mail = await newEmail(o.mailUrl!, address, since, 60_000, o.signal);
      if (!mail) {
        await shot("Wait for the email in the test mailbox", false, "No email in 60 seconds");
        return plainResult(t, "blocked", `Needs manual check: no email reached the test mailbox for ${address} in 60 seconds. If this copy sends its email through the test mailbox, the email is not being sent.`, { steps, ms: Date.now() - t0 });
      }
      steps.push({ n: steps.length + 1, text: `The email arrived: "${mail.subject.slice(0, 80)}"`, ok: true, ms: 0 });
      const code = /\b(\d{4,8})\b/.exec(`${mail.subject}\n${mail.text}`)?.[1];
      const link = linkIn(mail.html, mail.text, kind === "forgot-form" ? /reset|password|token/i : /verify|confirm|activat|token/i);
      if (kind === "signup-form" && code) {
        const otp = pg.locator('input[autocomplete="one-time-code"], input[name*=otp i], input[name*=code i], input[inputmode=numeric]').filter({ visible: true });
        const n = await otp.count().catch(() => 0);
        if (n === 1) await otp.first().fill(code);
        else for (let i = 0; i < Math.min(n, 8); i++) await otp.nth(i).fill(code[i] ?? "").catch(() => {});
        if (n) {
          await pg.locator("button[type=submit], input[type=submit], button").filter({ visible: true }).first().click({ timeout: 8000 }).catch(() => {});
          await settle(pg, 1500);
          const text = await bodyText(pg);
          const wrong = REFUSE.test(text.slice(0, 1500)) && /code|otp/i.test(text.slice(0, 1500));
          await shot(`Type the code ${code} from the email`, !wrong, wrong ? "The site refused its own code" : undefined);
          return plainResult(t, wrong ? "failed" : "passed", wrong ? `The email's code ${code} was refused by the site.` : `The email "${mail.subject.slice(0, 80)}" arrived with the code ${code}, and the site took it.`, { steps, ms: Date.now() - t0 });
        }
      }
      if (link) {
        const res = await pg.goto(link, { waitUntil: "domcontentloaded", timeout: 30_000 }).catch(() => null);
        await settle(pg, 800);
        const ok = !!res && res.status() < 400;
        await shot("Open the link in the email", ok, ok ? undefined : `The link answered ${res?.status() ?? "nothing"}`);
        return plainResult(t, ok ? "passed" : "failed", ok ? `The email "${mail.subject.slice(0, 80)}" arrived, and its link opened (${new URL(link).pathname}).` : `The email arrived, but its link did not open (${res?.status() ?? "no answer"}).`, { steps, ms: Date.now() - t0 });
      }
      return plainResult(t, "passed", `The email "${mail.subject.slice(0, 80)}" arrived${code ? ` with the code ${code}` : ""}.`, { steps, ms: Date.now() - t0 });
    } catch (e) {
      return plainResult(t, "blocked", `Could not test: ${(e as Error).message.split("\n")[0].slice(0, 200)}`, { steps, ms: Date.now() - t0 });
    } finally {
      await ctx.close().catch(() => {});
    }
  };
  if (forgot && o.username && /@/.test(o.username)) {
    results.push(await run(tc("email-reset", "Forgot password: the reset email arrives with a working link", forgot.url, "The reset email arrives within a minute, with a link that opens."), forgot, "forgot-form", o.username));
  }
  if (signup && o.testCopy) {
    const address = `glv-${Date.now().toString(36)}@${process.env.MAIL_DOMAIN || "inbox.glv.test"}`;
    const r = await run(tc("email-signup", "Sign up: the welcome / one-time code email arrives and works", signup.url, "The email arrives within a minute, and its code or link works."), signup, "signup-form", address, "Glv-Test-2026!x");
    results.push(r);
    if (r.steps.some((s) => s.ok && /^Send/.test(s.text))) leftovers.push(`A test account ${address} made by the sign-up test on ${signup.url}: delete it by hand.`);
  }
  return { results, leftovers };
}

/** True when the page is on the same site as the start (for the explorer's own goals). */
export function sameSiteAs(a: string, b: string): boolean {
  try {
    return registrableDomain(new URL(a).hostname) === registrableDomain(new URL(b).hostname);
  } catch {
    return false;
  }
}
