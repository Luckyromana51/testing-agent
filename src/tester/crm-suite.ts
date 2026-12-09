import { writeFile } from "node:fs/promises";
import path from "node:path";
import type { Browser, BrowserContextOptions, Download, Page } from "playwright";
import { TOAST_WATCH } from "../runner/verify-login.js";
import { COMPONENTS_JS } from "./discover.js";
import { bodyText, FILL_JS, newEmail, plainResult, rowControl, save, settle } from "./features.js";
import { REFUSE } from "./flows.js";
import { sniff } from "./outputs.js";
import { guard, NEVER_CLICK } from "./safety.js";
import type { Severity } from "../types.js";
import type { CaseKind, CaseResult, Component, PageInfo, StepRecord, TestCase } from "./types.js";

/*
 * Round 9 (Lucky: "a CRM suite, in test copy mode with clean-up: roles and permissions,
 * create/edit/delete/search/filter, duplicates, import and export, pipeline changes, bulk actions,
 * notes and attachments, templates and notifications (test inbox), forgot password, field rules,
 * dashboard numbers against records, and privacy consent, export and delete").
 *
 * Runs only on a test copy. Every record it makes is named "GLV test <id> ..." so a person can find
 * it, only those records are changed or deleted, and whatever could not be removed is listed as left
 * over. A check whose screen is not found is "Not needed" (skipped), never a bug. Roles, create/edit/
 * delete, filters and forgot password have their own tasks; this suite adds the rest.
 */

type State = BrowserContextOptions["storageState"];

export interface CrmSuiteOptions {
  browser: Browser;
  state: unknown;
  pages: PageInfo[];
  artifactsDir: string;
  log: (m: string) => void;
  signal?: AbortSignal;
  /** The test mailbox, for templates and notifications. */
  mailUrl?: string;
}

/** The word for the records a list page holds ("Leads", "Contacts", "Deals"), from its heading or address. Pure. */
export function entityOf(p: Pick<PageInfo, "url" | "heading" | "title">): string {
  const words = `${p.heading} ${p.title} ${new URL(p.url).pathname.replace(/[/_-]+/g, " ")}`;
  const m = /\b(leads?|contacts?|deals?|opportunit(?:y|ies)|accounts?|companies|company|customers?|clients?|tickets?|tasks?|projects?|orders?|invoices?|users?|records?|items?)\b/i.exec(words);
  if (!m) return "";
  const w = m[1].toLowerCase();
  return w.endsWith("s") || w.endsWith("ies") ? w : w === "company" ? "companies" : w === "opportunity" ? "opportunities" : `${w}s`;
}

/** A number the page shows next to a word ("Leads 42", "42 leads", "Total leads: 42"). Pure. */
export function numberNear(text: string, word: string): number | undefined {
  if (!word) return undefined;
  const w = word.replace(/s$|ies$/, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const res = [new RegExp(`\\b(?:total\\s+)?${w}(?:s|ies)?\\b\\s*[:\\-–]?\\s*(\\d[\\d,]*)\\b`, "i"), new RegExp(`\\b(\\d[\\d,]*)\\s+(?:total\\s+|open\\s+|active\\s+)?${w}(?:s|ies)?\\b`, "i")];
  for (const re of res) {
    const m = re.exec(text);
    if (m) {
      const n = Number(m[1].replace(/,/g, ""));
      if (Number.isFinite(n) && n < 10_000_000) return n;
    }
  }
  return undefined;
}

/** The list's own total ("Showing 1-10 of 42", "42 results", "42 records"). Pure. */
export function listTotal(text: string): number | undefined {
  const m = /\bof\s+(\d[\d,]*)\s*(?:results|records|entries|items|rows|leads|contacts|deals)?\b/i.exec(text) ?? /\b(\d[\d,]*)\s+(?:results|records|entries|items|rows)\b/i.exec(text) ?? /\btotal[:\s]+(\d[\d,]*)\b/i.exec(text);
  if (!m) return undefined;
  const n = Number(m[1].replace(/,/g, ""));
  return Number.isFinite(n) ? n : undefined;
}

/**
 * The dashboard against the records: equal (and both up by one after the test added a record)
 * passes; a steady gap, or anything else, is for a person to check (a dashboard may count this
 * month only, or archived records). Pure.
 */
export function dashboardVerdict(entity: string, before: { dash?: number; list?: number }, after: { dash?: number; list?: number }): { status: CaseResult["status"]; actual: string } {
  const E = entity.replace(/^./, (c) => c.toUpperCase());
  if (after.dash === undefined) return { status: "skipped", actual: `Not needed: the dashboard shows no number for ${entity}.` };
  if (after.list === undefined) return { status: "blocked", actual: `Needs manual check: the dashboard says ${E} ${after.dash}, but the ${entity} list shows no total to compare with.` };
  if (before.dash !== undefined && before.list !== undefined && after.list === before.list + 1) {
    if (after.dash === before.dash + 1 && after.dash === after.list) return { status: "passed", actual: `After the test added one record, the ${entity} list went from ${before.list} to ${after.list} and the dashboard from ${before.dash} to ${after.dash}: they agree.` };
    if (after.dash === before.dash) return { status: "blocked", actual: `Needs manual check: after the test added one record, the ${entity} list went from ${before.list} to ${after.list}, but the dashboard stayed at ${after.dash}. It may update later or count something else (this month, open only): check by hand.` };
  }
  if (after.dash === after.list) return { status: "passed", actual: `The dashboard says ${E} ${after.dash}, and the ${entity} list has ${after.list} records: they agree.` };
  if (before.dash !== undefined && before.list !== undefined && before.dash - before.list === after.dash - after.list)
    return { status: "blocked", actual: `Needs manual check: the dashboard says ${E} ${after.dash}, but the ${entity} list has ${after.list} records. It was ${after.dash - after.list > 0 ? `${after.dash - after.list} more` : `${after.list - after.dash} fewer`} than the list both before and after the test added records (${before.dash} vs ${before.list}). Check whether it counts records the list does not show (deleted, archived), or counts wrong.` };
  return { status: "blocked", actual: `Needs manual check: the dashboard says ${E} ${after.dash}, but the ${entity} list has ${after.list} records. Check whether the dashboard counts the same records (it may count this month or open ones only).` };
}

/** A small CSV to import: one record, named so a person can find it. Pure. */
export function importCsv(marker: string, email: string): string {
  return `name,email,phone,company\n"${marker} imported",${email},9876543210,GLV test\n`;
}

const CONTROL = "a, button, [role=button], [role=menuitem], input[type=submit], input[type=button]";

/**
 * A visible control whose words match (and that never pays, orders or closes an account). With
 * outsideRows, a control inside a list row is never chosen: a row's own Delete would act on a real
 * record, not on the ticked ones.
 */
async function control(page: Page, words: RegExp, scope = "body", outsideRows = false) {
  const list = page.locator(scope).first().locator(CONTROL).filter({ visible: true });
  const n = Math.min(await list.count().catch(() => 0), 120);
  for (let i = 0; i < n; i++) {
    const c = list.nth(i);
    if (outsideRows && (await c.evaluate((el) => Boolean(el.closest("tr, [role=row], li, .card"))).catch(() => true))) continue;
    const label = `${(await c.innerText({ timeout: 800 }).catch(() => "")) || (await c.getAttribute("value").catch(() => "")) || ""} ${(await c.getAttribute("aria-label").catch(() => "")) ?? ""} ${(await c.getAttribute("title").catch(() => "")) ?? ""}`.replace(/\s+/g, " ").trim();
    if (label && words.test(label) && !NEVER_CLICK.test(label)) return { c, label: label.slice(0, 60) };
  }
  return undefined;
}

export async function crmSuite(o: CrmSuiteOptions): Promise<{ results: CaseResult[]; leftovers: string[] }> {
  const list = o.pages.find((x) => x.components.some((c) => c.kind === "add-record"));
  if (!list) return { results: [], leftovers: [] };
  const add = list.components.find((c) => c.kind === "add-record") as Component;
  const entity = entityOf(list) || "records";
  const id = Date.now().toString(36);
  const marker = `GLV test ${id}`;
  const domain = process.env.MAIL_DOMAIN || "inbox.glv.test";
  const email = o.mailUrl ? `glv-crm-${id}@${domain}` : "glv-test@example.com";
  const ctx = await o.browser.newContext({ viewport: { width: 1366, height: 900 }, storageState: o.state as State, acceptDownloads: true });
  await guard(ctx, "test-copy");
  await ctx.addInitScript(TOAST_WATCH).catch(() => {});
  const page = await ctx.newPage();
  page.on("dialog", (d) => d.accept().catch(() => {}));
  const fives: string[] = [];
  ctx.on("response", (r) => r.status() >= 500 && fives.length < 10 && fives.push(`${r.status()} ${r.request().method()} ${r.url().slice(0, 160)}`));
  const results: CaseResult[] = [];
  const made = new Set<string>();
  const emptyLeft: string[] = [];
  const t0 = Date.now();

  const base = (kind: CaseKind, cid: string, title: string, why: string, expected: string, severity: Severity = "medium"): TestCase => ({ id: cid, kind, title: `CRM (test copy): ${title}`, why, url: list.url, steps: [], expected, severity, by: "rules" });
  /** Runs one check with its own steps and screenshots. */
  const check = async (tc: TestCase, body: (step: (text: string, fn: () => Promise<boolean | string>) => Promise<boolean>) => Promise<{ status: CaseResult["status"]; actual: string; severity?: Severity; confirmedBy?: string }>) => {
    o.signal?.throwIfAborted();
    const steps: StepRecord[] = [];
    const c0 = Date.now();
    const fivesBefore = fives.length;
    const step = async (text: string, fn: () => Promise<boolean | string>) => {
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
      const shot = `tool-ai-tester-${tc.id}-s${steps.length + 1}.jpg`;
      await page.screenshot({ path: path.join(o.artifactsDir, shot), type: "jpeg", quality: 60 }).catch(() => {});
      steps.push({ n: steps.length + 1, text, ok, ms: Date.now() - s0, screenshot: shot, url: page.url(), ...(error ? { error } : {}) });
      return ok;
    };
    let v: { status: CaseResult["status"]; actual: string; severity?: Severity; confirmedBy?: string };
    try {
      v = await body(step);
    } catch (e) {
      v = { status: "blocked", actual: `Could not test: ${(e as Error).message.split("\n")[0].slice(0, 200)}` };
    }
    const five = fives.slice(fivesBefore)[0];
    if (five && v.status !== "failed") v = { status: "failed", actual: `The server failed during the check (${five}). ${v.actual}`, severity: "medium" };
    results.push(plainResult({ ...tc, ...(v.severity ? { severity: v.severity } : {}) }, v.status, v.actual, { steps, ms: Date.now() - c0, failedRequests: fives.slice(fivesBefore), failures: v.status === "failed" ? 1 : 0, tries: 1, ...(v.confirmedBy ? { confirmedBy: v.confirmedBy, confidence: "high" as const } : {}) }));
  };
  const open = async (url = list.url) => {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
    await settle(page);
  };
  const listHas = async (text: string) => {
    await open();
    return (await bodyText(page)).includes(text);
  };
  const toasts = async () => ((await page.evaluate("window.__glvToasts || []").catch(() => [])) as string[]).concat((await page.evaluate("Array.from(document.querySelectorAll('[role=alert], .alert, .toast, .error, .invalid-feedback, [aria-live]')).map(function (e) { return (e.innerText || '').trim(); }).filter(Boolean)").catch(() => [])) as string[]);
  /** Opens the add form and fills it; the name is the marker. */
  const fillNew = async (name: string, mail = email) => {
    await open();
    await page.evaluate(COMPONENTS_JS).catch(() => {});
    await page.locator(add.selector ?? "body").first().click({ timeout: 8000 });
    await settle(page);
    const n = (await page.evaluate(`${FILL_JS}(${JSON.stringify(name)}, ${JSON.stringify(mail)})`).catch(() => null)) as number | null;
    return n ? true : "No form with a name field opened";
  };
  const create = async (name: string, mail = email) => {
    const filled = await fillNew(name, mail);
    if (filled !== true) return filled;
    if (!(await save(page))) return "No save button";
    await settle(page, 1800);
    made.add(name);
    return (await listHas(name)) ? true : "The new record is not in the list";
  };
  /** Deletes every row with these words (the test's own records only). */
  const removeAll = async (name: string) => {
    for (let i = 0; i < 4 && (await listHas(name)); i++) {
      if (!(await rowControl(page, name, /delete|remove|trash|🗑/i))) break;
      await settle(page, 600);
      const yes = page.locator('[role=dialog] button:text-matches("^(yes|ok|delete|remove|confirm)", "i"), [role=alertdialog] button:text-matches("^(yes|ok|delete|remove|confirm)", "i"), .modal.show button:text-matches("^(yes|ok|delete|remove|confirm)", "i"), .swal2-confirm').filter({ visible: true }).first();
      if ((await yes.count().catch(() => 0)) > 0) await yes.click({ timeout: 5000 }).catch(() => {});
      await settle(page, 1200);
    }
    const gone = !(await listHas(name));
    if (gone) made.delete(name);
    return gone;
  };
  const openRecord = async (name: string) => {
    await open();
    const link = page.locator("a").filter({ hasText: name }).filter({ visible: true }).first();
    if ((await link.count().catch(() => 0)) === 0) return rowControl(page, name, /view|open|details|show/i).then((ok) => (ok ? true : "Could not open the record (no link with its name)"));
    await link.click({ timeout: 8000 });
    await settle(page);
    return true;
  };

  try {
    // Dashboard numbers, before the test adds anything.
    const dashPage = o.pages.find((p) => p.url !== list.url && /dashboard|overview|home|reports?/i.test(`${new URL(p.url).pathname}${new URL(p.url).hash} ${p.heading} ${p.kind}`));
    const readDash = async () => {
      if (!dashPage) return {};
      await open(dashPage.url);
      const dash = numberNear(await bodyText(page), entity);
      await open();
      return { dash, list: listTotal(await bodyText(page)) };
    };
    const before = await readDash().catch(() => ({}));

    // The record most checks use.
    let ready = false;
    await check(base("crm-duplicates", "crm-dup", `the same ${entity.replace(/s$/, "")} saved twice`, "CRMs fill up with duplicates when the same person is added twice (same name and email). A good CRM warns or refuses.", "The second copy is refused, or the app warns it is a duplicate."), async (step) => {
      ready = await step(`Add "${marker}" (email ${email})`, () => create(marker));
      if (!ready) return { status: "blocked", actual: `Could not test: ${"the record could not be created (the form may need values only a person knows)"}. Check by hand.` };
      const again = await step(`Add "${marker}" again with the same email`, async () => {
        const f = await fillNew(marker);
        if (f !== true) return f;
        if (!(await save(page))) return "No save button";
        await settle(page, 1800);
        return true;
      });
      const said = (await toasts()).find((m) => /duplicate|already (exists|in use|taken|registered)|exists/i.test(m));
      await open();
      const copies = await page.locator("tr, [role=row], li, .card, [class*=item i]").filter({ hasText: marker }).filter({ visible: true }).count().catch(() => 0);
      if (said) return { status: "passed", actual: `The app warned about the duplicate: "${said.slice(0, 140)}".` };
      if (!again) return { status: "blocked", actual: "Could not test: the second copy could not be filled in." };
      if (copies >= 2) return { status: "failed", actual: `The same ${entity.replace(/s$/, "")} ("${marker}", ${email}) was saved twice with no warning: the list now has ${copies} copies.`, severity: "low" };
      return { status: "passed", actual: `The second copy was not saved (the list has ${copies} "${marker}").` };
    });

    if (ready) {
      await check(base("crm-search", "crm-search", `search finds a record just added`, "Sales staff find records by name all day. A record added a moment ago must be found by search.", `Searching "${marker}" shows the record.`), async (step) => {
        await open();
        const box = page.locator('input[type=search], input[placeholder*=search i], input[aria-label*=search i], input[name=q], input[name*=search i]').filter({ visible: true }).first();
        if ((await box.count().catch(() => 0)) === 0) return { status: "skipped", actual: "Not needed: the list has no search box." };
        await step(`Search for "${marker}"`, async () => {
          await box.fill(marker, { timeout: 5000 });
          await box.press("Enter").catch(() => {});
          await settle(page, 1500);
          return true;
        });
        const shown = (await bodyText(page)).includes(marker);
        return shown ? { status: "passed", actual: `Search found "${marker}".` } : { status: "blocked", actual: `Needs manual check: searching "${marker}" did not show the record just added. The search may update later (an index): search for it by hand in a minute.` };
      });

      await check(base("crm-export", "crm-export", `export the ${entity} list`, "Teams export lists to Excel. The file must open and hold the records.", `A CSV or Excel file downloads, and it holds "${marker}".`), async (step) => {
        await open();
        const ex = await control(page, /^(export|download)( (all|csv|excel|xlsx|list))?$|export (to )?(csv|excel)/i);
        if (!ex) return { status: "skipped", actual: "Not needed: the list has no Export button." };
        let dl: Download | undefined;
        await step(`Press "${ex.label}"`, async () => {
          const wait = page.waitForEvent("download", { timeout: 20_000 });
          await ex.c.click({ timeout: 8000 });
          // Some apps ask for the format first.
          const csv = await control(page, /^(csv|excel|xlsx|download|export)$/i, "[role=dialog], .modal.show, [role=menu]");
          if (csv) await csv.c.click({ timeout: 5000 }).catch(() => {});
          dl = await wait;
          return true;
        });
        if (!dl) return { status: "blocked", actual: `Could not test: no file downloaded after pressing "${ex.label}".` };
        const file = path.join(o.artifactsDir, `tool-ai-tester-crm-export${path.extname(dl.suggestedFilename()).replace(/[^.\w]/g, "") || ".csv"}`);
        await dl.saveAs(file);
        const buf = await import("node:fs/promises").then((f) => f.readFile(file));
        const type = sniff(buf);
        const text = buf.toString("utf8");
        if (!buf.length) return { status: "failed", actual: `The export (${dl.suggestedFilename()}) is an empty file.`, severity: "low" };
        if (/csv|text/.test(type) || /\.csv$/i.test(dl.suggestedFilename())) return text.includes(marker) ? { status: "passed", actual: `The export (${dl.suggestedFilename()}, ${buf.length} bytes) holds "${marker}".` } : { status: "blocked", actual: `Needs manual check: the export (${dl.suggestedFilename()}) downloaded, but it does not hold "${marker}" (it may export one page or a filtered view).` };
        return { status: "passed", actual: `The export downloaded as a real ${type} file (${dl.suggestedFilename()}, ${buf.length} bytes).` };
      });

      await check(base("crm-pipeline", "crm-pipeline", `move a ${entity.replace(/s$/, "")} to another stage`, "The pipeline is the heart of a CRM. Changing a stage must be saved and show on the record and the list.", "The new stage is saved and shows after a reload."), async (step) => {
        if (!(await step(`Open "${marker}" to edit it`, () => rowControl(page, marker, /\bedit\b|update|modify|✎|pencil/i).then((ok) => (ok ? true : "No Edit for the record"))))) return { status: "blocked", actual: "Could not test: the record has no Edit." };
        await settle(page);
        const sel = page.locator("select").filter({ visible: true });
        const n = Math.min(await sel.count().catch(() => 0), 15);
        let chosen = "";
        for (let i = 0; i < n && !chosen; i++) {
          const s = sel.nth(i);
          const label = ((await s.evaluate((el: HTMLSelectElement) => `${el.name} ${el.id} ${(el.labels && el.labels[0] && el.labels[0].innerText) || ""} ${el.getAttribute("aria-label") || ""}`).catch(() => "")) as string).toLowerCase();
          if (!/stage|status|pipeline|phase/.test(label)) continue;
          const opts = (await s.evaluate((el: HTMLSelectElement) => ({ cur: el.value, all: Array.from(el.options).filter((x) => x.value).map((x) => ({ v: x.value, t: x.text.trim() })) })).catch(() => ({ cur: "", all: [] }))) as { cur: string; all: { v: string; t: string }[] };
          const next = opts.all.find((x) => x.v !== opts.cur && !/won|lost|closed|delete|archive/i.test(x.t)) ?? opts.all.find((x) => x.v !== opts.cur);
          if (!next) continue;
          await s.selectOption(next.v, { timeout: 5000 });
          await s.evaluate((el) => el.closest("form")?.setAttribute("data-glv-form", "1")).catch(() => {});
          chosen = next.t;
        }
        if (!chosen) return { status: "skipped", actual: "Not needed: the record has no stage or status list to change (a drag-and-drop board needs a person)." };
        await step(`Change the stage to "${chosen}" and save`, async () => ((await save(page)) ? (await settle(page, 1800), true) : "No save button"));
        const shows = await step(`Reload and check "${chosen}" shows`, async () => {
          await open();
          const row = page.locator("tr, [role=row], li, .card, [class*=item i]").filter({ hasText: marker }).first();
          const t = (await row.innerText().catch(() => "")) || "";
          if (t.includes(chosen)) return true;
          const opened = await openRecord(marker);
          return opened === true && (await bodyText(page)).includes(chosen) ? true : `"${chosen}" does not show on the record after a reload`;
        });
        return shows ? { status: "passed", actual: `The stage changed to "${chosen}" and still shows after a reload.` } : { status: "failed", actual: `The stage was changed to "${chosen}" and saved, but after a reload the record does not show it.`, severity: "medium" };
      });

      await check(base("crm-notes", "crm-notes", "add a note and an attachment to a record", "Notes and files on a record are how a team shares what happened with a customer.", "The note and the file show on the record."), async (step) => {
        if (!(await step(`Open "${marker}"`, () => openRecord(marker)))) return { status: "blocked", actual: "Could not test: the record could not be opened." };
        const noteText = `${marker} note`;
        const box = page.locator('textarea[name*=note i], textarea[placeholder*=note i], textarea[aria-label*=note i], textarea[name*=comment i], textarea[placeholder*=comment i], [contenteditable=true][aria-label*=note i]').filter({ visible: true }).first();
        let note = "no note box";
        if ((await box.count().catch(() => 0)) > 0) {
          const added = await step(`Write the note "${noteText}" and add it`, async () => {
            await box.fill(noteText, { timeout: 5000 });
            const btn = await control(page, /^(add( note)?|save( note)?|post|submit|comment)$/i);
            if (!btn) return "No button to add the note";
            await btn.c.click({ timeout: 5000 });
            await settle(page, 1500);
            return (await bodyText(page)).includes(noteText) ? true : "The note does not show after adding it";
          });
          note = added ? "added" : "failed";
        }
        let file = "no file box";
        const input = page.locator("input[type=file]").first();
        if ((await input.count().catch(() => 0)) > 0) {
          const name = `glv-test-${id}.txt`;
          const p = path.join(o.artifactsDir, name);
          await writeFile(p, "A test file made by GLV's test. Safe to delete.\n");
          const up = await step(`Attach the file ${name}`, async () => {
            await input.setInputFiles(p, { timeout: 8000 });
            const btn = await control(page, /^(upload|attach|save|add( file)?)$/i);
            if (btn) await btn.c.click({ timeout: 5000 }).catch(() => {});
            await settle(page, 2500);
            return (await bodyText(page)).includes(name) ? true : "The file name does not show on the record after attaching it";
          });
          file = up ? "attached" : "failed";
        }
        if (note === "no note box" && file === "no file box") return { status: "skipped", actual: "Not needed: the record has no note box and no file box." };
        if (note === "failed" || file === "failed") return { status: "failed", actual: `${note === "failed" ? "The note did not show after adding it" : `Note: ${note}`}; ${file === "failed" ? "the attached file did not show on the record" : `file: ${file}`}.`, severity: "low" };
        return { status: "passed", actual: `Note: ${note}; file: ${file}.` };
      });

      await check(base("crm-notify", "crm-notify", "send an email from a record (templates) and see it in the test inbox", "CRMs send emails from templates and notifications. The email must really arrive. (It goes only to the test inbox address the test gave the record.)", `An email to ${email} arrives in the test inbox.`), async (step) => {
        if (!o.mailUrl) return { status: "skipped", actual: 'Not needed: the test mailbox is off (Owner panel > Modules > "Test mailbox"), so no email can be checked.' };
        if (!(await step(`Open "${marker}"`, () => openRecord(marker)))) return { status: "blocked", actual: "Could not test: the record could not be opened." };
        const send = await control(page, /^(send )?e-?mail$|^compose|send (an )?e-?mail|email (contact|lead|customer)/i);
        const since = Date.now() - 2000;
        if (send) {
          await step(`Press "${send.label}"`, async () => (await send.c.click({ timeout: 6000 }), await settle(page), true));
          const tpl = page.locator("select").filter({ visible: true }).filter({ has: page.locator("option") });
          const n = await tpl.count().catch(() => 0);
          for (let i = 0; i < Math.min(n, 5); i++) {
            const label = ((await tpl.nth(i).evaluate((el: HTMLSelectElement) => `${el.name} ${el.id} ${(el.labels && el.labels[0] && el.labels[0].innerText) || ""}`).catch(() => "")) as string).toLowerCase();
            if (/template/.test(label)) {
              const v = (await tpl.nth(i).evaluate((el: HTMLSelectElement) => Array.from(el.options).find((x) => x.value)?.value ?? "").catch(() => "")) as string;
              if (v) await step("Choose the first email template", async () => (await tpl.nth(i).selectOption(v), await settle(page, 800), true));
            }
          }
          const go = await control(page, /^send( (now|e-?mail))?$/i);
          if (go) await step(`Press "${go.label}"`, async () => (await go.c.click({ timeout: 6000 }), await settle(page, 1500), true));
        }
        const mail = await newEmail(o.mailUrl, email, since, send ? 60_000 : 20_000, o.signal);
        if (mail) return { status: "passed", actual: `An email arrived in the test inbox for ${email}: "${mail.subject.slice(0, 120)}"${send ? ` (sent with "${send.label}")` : " (a notification about the new record)"}.` };
        if (!send) return { status: "skipped", actual: "Not needed: the record has no Send email button, and no notification arrived for the new record." };
        return { status: "failed", actual: `After pressing Send, no email reached the test inbox for ${email} within 60 s.`, severity: "medium" };
      });
    }

    await check(base("crm-field-rules", "crm-rules", "the new-record form's field rules", "A form that saves empty or wrong details fills the CRM with junk. Required fields and email format must be checked.", "Saving with nothing filled in, or with a wrong email, is refused with a message."), async (step) => {
      await open();
      const rowsBefore = await page.locator("tr, [role=row]").filter({ visible: true }).count().catch(() => 0);
      const opened = await step("Open the new-record form and press Save with nothing filled in", async () => {
        await open();
        await page.evaluate(COMPONENTS_JS).catch(() => {});
        await page.locator(add.selector ?? "body").first().click({ timeout: 8000 });
        await settle(page);
        const form = page.locator("[role=dialog] form, dialog[open] form, .modal.show form, form").filter({ visible: true }).filter({ has: page.locator("input:not([type=hidden]), textarea") }).first();
        if ((await form.count().catch(() => 0)) === 0) return "No form opened";
        await form.evaluate((f) => f.setAttribute("data-glv-form", "1")).catch(() => {});
        return (await save(page)) ? (await settle(page, 1200), true) : "No save button";
      });
      if (!opened) return { status: "blocked", actual: "Could not test: the new-record form did not open." };
      const invalid = (await page.evaluate("document.querySelectorAll('input:invalid, textarea:invalid, select:invalid, [aria-invalid=true]').length").catch(() => 0)) as number;
      const said = (await toasts()).find((m) => REFUSE.test(m) || /required|must|invalid|please/i.test(m));
      await open();
      const rowsAfter = await page.locator("tr, [role=row]").filter({ visible: true }).count().catch(() => 0);
      // An empty record has no name to find it by: it is listed for a person to delete.
      const emptySaved = rowsAfter > rowsBefore;
      if (emptySaved) emptyLeft.push(`An empty record (saved with nothing filled in) on ${list.url}: delete it by hand.`);
      const emptyRefused = !emptySaved && (invalid > 0 || Boolean(said));
      const bad = `${marker} rules`;
      await step(`Fill the form with the name "${bad}" and the email "name@", and save`, async () => {
        const f = await fillNew(bad, "name@");
        if (f !== true) return f;
        if (!(await save(page))) return "No save button";
        await settle(page, 1500);
        return true;
      });
      const badSaved = await listHas(bad);
      if (badSaved) made.add(bad);
      if (emptySaved) return { status: "failed", actual: `The form saved a record with nothing filled in${badSaved ? `, and a record with the email "name@" ("${bad}")` : ""}: it does not check required fields${badSaved ? " or the email format" : ""}.`, severity: "low" };
      if (!emptyRefused && badSaved) return { status: "failed", actual: `The form saved a record with the email "name@" ("${bad}"), and showed no message when saved with nothing filled in: it checks neither required fields nor the email format.`, severity: "low" };
      if (badSaved) return { status: "failed", actual: `Empty fields were refused, but a record with the email "name@" was saved ("${bad}"): the email format is not checked.`, severity: "low" };
      if (!emptyRefused) return { status: "blocked", actual: "Needs manual check: pressing Save with nothing filled in showed no message and no marked field (it may have saved an empty record, or done nothing). The wrong email was refused." };
      return { status: "passed", actual: `Empty fields were refused${said ? ` ("${said.slice(0, 100)}")` : ` (${invalid} field${invalid === 1 ? "" : "s"} marked)`}, and the email "name@" was refused.` };
    });

    if (ready && dashPage) {
      await check(base("crm-dashboard", "crm-dashboard", `dashboard numbers against the ${entity} list`, "Managers decide from the dashboard. Its numbers must match the records.", `The dashboard's ${entity} number matches the list, and goes up by one when a record is added.`, "low"), async (step) => {
        let after: { dash?: number; list?: number } = {};
        await step(`Read the ${entity} number on ${new URL(dashPage.url).pathname} and the list's total`, async () => ((after = await readDash()), true));
        return dashboardVerdict(entity, before, after);
      });
    }

    await check(base("crm-privacy", "crm-privacy", "privacy: consent, export and delete a person's data", "Privacy laws (India's DPDP Act, GDPR) give people the right to know what is kept about them and to have it deleted, and need their consent for marketing.", "The new-record form asks for consent, and a record can be exported and deleted (or anonymised)."), async (step) => {
      const parts: string[] = [];
      const missing: string[] = [];
      await step("Look for a consent box on the new-record form", async () => {
        await open();
        await page.evaluate(COMPONENTS_JS).catch(() => {});
        await page.locator(add.selector ?? "body").first().click({ timeout: 8000 }).catch(() => {});
        await settle(page);
        const t = await bodyText(page);
        if (/consent|gdpr|dpdp|marketing (emails?|permission|communications?)|agree(s|d)? to be contacted|opt[- ]?in/i.test(t)) parts.push("a consent option on the form");
        else missing.push("no consent option on the new-record form");
        await page.keyboard.press("Escape").catch(() => {});
        return true;
      });
      let erased = false;
      if (ready && made.has(marker)) {
        await step(`Open "${marker}" and look for export and delete-personal-data buttons`, async () => {
          const opened = await openRecord(marker);
          if (opened !== true) return opened;
          const ex = await control(page, /export (personal )?data|download (personal |my )?data|data (export|request)|gdpr export|subject access/i);
          if (ex) parts.push(`"${ex.label}"`);
          else missing.push("no button to export a person's data on the record");
          const er = await control(page, /anonymi[sz]e|erase|forget (this )?(person|contact)|delete personal data|gdpr delete|right to be forgotten/i);
          if (er) {
            parts.push(`"${er.label}"`);
            await er.c.click({ timeout: 6000 }).catch(() => {});
            await settle(page, 600);
            const yes = page.locator('[role=dialog] button:text-matches("^(yes|ok|confirm|erase|anonymi[sz]e|delete)", "i"), .modal.show button:text-matches("^(yes|ok|confirm|erase|anonymi[sz]e|delete)", "i")').filter({ visible: true }).first();
            if ((await yes.count().catch(() => 0)) > 0) await yes.click({ timeout: 5000 }).catch(() => {});
            await settle(page, 1500);
            erased = !(await listHas(marker));
            if (erased) made.delete(marker);
          } else missing.push("no button to erase or anonymise a person's data (a normal Delete may be enough)");
          return true;
        });
      }
      if (!parts.length) return { status: "blocked", actual: `Needs manual check: ${missing.join("; ")}. These may live in settings or be handled by a request process: check how a person's data is exported and deleted on request.` };
      return missing.length
        ? { status: "blocked", actual: `Needs manual check: found ${parts.join(", ")}, but ${missing.join("; ")}.` }
        : { status: "passed", actual: `Found ${parts.join(", ")}${erased ? `; erasing "${marker}" removed it from the list` : ""}.` };
    });

    // Bulk actions last, on two records of the test's own: only rows with their names are ticked.
    if (ready) {
      const bulk = `${marker} bulk`;
      await check(base("crm-bulk", "crm-bulk", "bulk action: select records and act on them together", "Teams update or delete many records at once. Selecting rows and running a bulk action must touch exactly the rows chosen.", "Only the ticked records are deleted, together."), async (step) => {
        const madeA = await step(`Add the record "${bulk} A"`, () => create(`${bulk} A`, `glv-bulk-a-${id}@example.com`));
        const madeB = await step(`Add the record "${bulk} B"`, () => create(`${bulk} B`, `glv-bulk-b-${id}@example.com`));
        if (!madeA || !madeB) return { status: "blocked", actual: "Could not test: the two test records for the bulk action could not be added." };
        await open();
        const rows = page.locator("tr, [role=row]").filter({ hasText: bulk }).filter({ visible: true });
        const n = Math.min(await rows.count().catch(() => 0), 6);
        let ticked = 0;
        for (let i = 0; i < n; i++) {
          const box = rows.nth(i).locator('input[type=checkbox], [role=checkbox]').first();
          if ((await box.count().catch(() => 0)) > 0 && (await box.click({ timeout: 3000 }).then(() => true, () => false))) ticked++;
        }
        if (!ticked) return { status: "skipped", actual: "Not needed: the list has no tick boxes for bulk actions." };
        const totalBefore = await page.locator("tr, [role=row]").filter({ visible: true }).count().catch(() => 0);
        const listedBefore = listTotal(await bodyText(page));
        const act = (await control(page, /delete selected|remove selected|bulk (delete|remove)|^(delete|remove) \(?\d+\)?$/i, "body", true)) ?? (await control(page, /^(delete|remove)$/i, "body", true));
        if (!act) return { status: "skipped", actual: `Not needed: ${ticked} row(s) ticked, but no bulk Delete showed (other bulk actions need a person).` };
        await step(`Tick the ${ticked} test record(s) and press "${act.label}"`, async () => {
          await act.c.click({ timeout: 6000 });
          await settle(page, 600);
          const yes = page.locator('[role=dialog] button:text-matches("^(yes|ok|delete|remove|confirm)", "i"), [role=alertdialog] button:text-matches("^(yes|ok|delete|remove|confirm)", "i"), .modal.show button:text-matches("^(yes|ok|delete|remove|confirm)", "i"), .swal2-confirm').filter({ visible: true }).first();
          if ((await yes.count().catch(() => 0)) > 0) await yes.click({ timeout: 5000 }).catch(() => {});
          await settle(page, 1500);
          return true;
        });
        await open();
        const left = await page.locator("tr, [role=row]").filter({ hasText: bulk }).filter({ visible: true }).count().catch(() => 0);
        const totalAfter = await page.locator("tr, [role=row]").filter({ visible: true }).count().catch(() => 0);
        const listedAfter = listTotal(await bodyText(page));
        if (left) return { status: "failed", actual: `After the bulk delete, ${left} of the ticked test record(s) are still in the list.`, severity: "low" };
        if (totalBefore - totalAfter > ticked) {
          // High only with a second, different method: the list's own total says the same.
          const confirmed = listedBefore !== undefined && listedAfter !== undefined && listedBefore - listedAfter > ticked;
          return { status: "failed", actual: `The bulk delete removed ${totalBefore - totalAfter} rows, but only ${ticked} were ticked: it deleted records that were not chosen.${confirmed ? ` The list's own total went from ${listedBefore} to ${listedAfter}.` : ""}`, severity: confirmed ? "high" : "medium", ...(confirmed ? { confirmedBy: `Counted twice: the rows on the list (${totalBefore} → ${totalAfter}) and the list's own total (${listedBefore} → ${listedAfter})` } : {}) };
        }
        made.delete(`${bulk} A`);
        made.delete(`${bulk} B`);
        return { status: "passed", actual: `Ticked ${ticked} test record(s); "${act.label}" deleted exactly those.` };
      });
    }
  } finally {
    // Clean up whatever the test made and is still there.
    for (const name of [...made].sort((a, b) => b.length - a.length)) await removeAll(name).catch(() => false);
    await ctx.close().catch(() => {});
  }
  o.log(`AI tester: CRM suite: ${results.length} checks in ${Math.round((Date.now() - t0) / 1000)} s`);
  const leftovers = [...[...made].map((n) => `A record named "${n}" on ${list.url}: delete it by hand.`), ...emptyLeft];
  return { results, leftovers };
}
