import type { BrowserContext, Download, Page } from "playwright";
import { registrableDomain } from "../agents/web/domain.js";

/*
 * Round 8 (Lucky, December 2026): "Merge PDF: the button stays disabled after uploading 3 files"
 * and "Remove pages: there is no choose-a-page step". Both tools work by hand. A person waits until
 * the files are read, reads the page's hint ("Select at least one page"), does what it says, presses
 * the button, waits for the Download button and saves the file. These are the steps that do that.
 */

/** Messages on the page: alerts, status lines, toasts, field errors (also short toasts that went away). */
export const MESSAGES_JS = `(function () {
  var out = [];
  var sel = "[role=alert], [role=status], [aria-live], .error, .errors, .alert, .toast, .notification, .message, .invalid-feedback, .help-block, .field-error, [class*=error i], [class*=success i], [class*=warning i]";
  var els = document.querySelectorAll(sel);
  for (var i = 0; i < els.length && out.length < 12; i++) {
    var r = els[i].getBoundingClientRect();
    if (r.width < 2 || r.height < 2) continue;
    var t = (els[i].innerText || "").replace(/\\s+/g, " ").trim();
    if (t && t.length < 300 && out.indexOf(t) < 0) out.push(t);
  }
  // Round 9 (Lucky: "Read the red text under each field and the banner"): the message a field points
  // to (aria-describedby, aria-errormessage), named by its field.
  var marked = document.querySelectorAll("[aria-invalid=true], .is-invalid, .invalid, .has-error input, .error input, input.error, textarea.error");
  for (var a = 0; a < marked.length && out.length < 16; a++) {
    var fld = marked[a];
    var ids = ((fld.getAttribute("aria-errormessage") || "") + " " + (fld.getAttribute("aria-describedby") || "")).split(/\\s+/).filter(Boolean);
    var label = (fld.labels && fld.labels[0] && fld.labels[0].innerText) || fld.getAttribute("aria-label") || fld.name || fld.type || "field";
    label = String(label).replace(/\\s*\\*\\s*$/, "").replace(/\\s+/g, " ").trim().slice(0, 40);
    for (var b = 0; b < ids.length; b++) {
      var m = document.getElementById(ids[b]);
      var mt = m && (m.innerText || "").replace(/\\s+/g, " ").trim();
      if (mt && mt.length < 200 && m.getBoundingClientRect().height > 1) { var line = label + ": " + mt; if (out.indexOf(line) < 0 && out.indexOf(mt) < 0) out.push(line); }
    }
  }
  var bad = document.querySelectorAll("input:invalid, textarea:invalid, select:invalid");
  for (var j = 0; j < bad.length && j < 6; j++) { if (bad[j].validationMessage) out.push((bad[j].name || bad[j].type) + ": " + bad[j].validationMessage); }
  var gone = window.__glvToasts || [];
  for (var k = 0; k < gone.length && out.length < 16; k++) if (out.indexOf(gone[k]) < 0) out.push(gone[k]);
  return out;
})()`;

/**
 * The tool's main button, the way a person spots it: the button in the page's own content (not the
 * menu, header or footer) whose words match the page's heading ("Remove pages" on the Remove pages
 * page) or say what the tool does (Merge, Convert, Remove...). Not the file picker, a "×" next to a
 * file, a page picture or a Download link. It is marked data-glv-main="1"; the answer says its words
 * and whether it is greyed out.
 */
export const MAIN_JS = `(function () {
  var old = document.querySelectorAll("[data-glv-main]");
  for (var o = 0; o < old.length; o++) old[o].removeAttribute("data-glv-main");
  var h1 = document.querySelector("main h1") || document.querySelector("h1");
  var heading = ((h1 && h1.innerText) || document.title || "").toLowerCase();
  function stem(w) { return w.replace(/(es|s)$/, ""); }
  var GENERIC = /^(pdf|pdfs|the|and|for|your|with|online|free|tool|tools|file|files|image|images|to|in|of)$/;
  var hw = heading.split(/[^a-z0-9]+/).filter(function (w) { return w.length >= 3 && !GENERIC.test(w); }).map(stem);
  var ACT = /\\b(convert|create|make|merge|combine|compress|generate|start|process|submit|upload|resize|split|export|run|transform|save as|remove|delete|extract|rotate|organi[sz]e|reorder|unlock|protect|watermark|crop|apply|join)\\b|^go$/i;
  var NOT = /^(×|✕|✖|x|remove|delete|clear|clear all|reset|cancel|close|back|undo|browse|add more|add files?|select (pdf |image )?files?|choose (a )?files?|(try (a )?)?sample( file)?|download|log ?in|sign ?(in|up)|menu|search)$/i;
  var cands = document.querySelectorAll("button, [role=button], input[type=submit], input[type=button], a.btn, a.button, a[class*=btn]");
  var best = null, bestScore = 0, bestArea = 0;
  for (var i = 0; i < cands.length; i++) {
    var el = cands[i];
    var r = el.getBoundingClientRect();
    var s = getComputedStyle(el);
    if (r.width < 2 || r.height < 2 || s.visibility === "hidden" || s.display === "none" || Number(s.opacity) === 0) continue;
    if (el.closest("nav, header, footer, [role=navigation], [role=banner], [role=contentinfo], [id*=cookie i], [class*=cookie i], [id*=consent i], [class*=consent i]")) continue;
    if (el.hasAttribute("aria-pressed") || el.hasAttribute("data-glv-dl")) continue;
    if (el.querySelector("input[type=file]") || (el.tagName === "LABEL")) continue;
    var t = ((el.innerText || el.value || el.getAttribute("aria-label") || "") + "").replace(/\\s+/g, " ").trim();
    var tl = t.toLowerCase();
    if (!t || t.length > 60 || NOT.test(tl) || /^(page )?\\d+$/i.test(tl)) continue;
    var score = 0;
    var words = tl.split(/[^a-z0-9]+/).filter(function (w) { return w.length >= 3; }).map(stem);
    for (var k = 0; k < hw.length; k++) if (words.indexOf(hw[k]) >= 0) score += 6;
    if (ACT.test(tl)) score += 5;
    if (score < 5) continue;
    if (/primary|cta|main|submit|convert|action/i.test(String(el.className))) score += 2;
    if ((el.getAttribute("type") || "") === "submit") score += 1;
    var area = r.width * r.height;
    if (area >= 2500) score += 1;
    if (score > bestScore || (score === bestScore && area > bestArea)) { best = el; bestScore = score; bestArea = area; }
  }
  if (!best) return null;
  best.setAttribute("data-glv-main", "1");
  var off = best.disabled === true || best.getAttribute("aria-disabled") === "true" || /(^|\\s)(is-)?disabled(\\s|$)/i.test(String(best.className));
  return { text: ((best.innerText || best.value || best.getAttribute("aria-label") || "") + "").replace(/\\s+/g, " ").trim().slice(0, 60), disabled: off };
})()`;

/** Marks the Download links already on the page before the button is pressed, so they are not taken for the result. */
const PRE_JS = `(function () {
  var els = document.querySelectorAll("a, button, [role=button]");
  for (var i = 0; i < els.length; i++) {
    var t = (els[i].innerText || "").trim();
    if (els[i].hasAttribute("download") || /download|save|get (your )?(file|pdf)|export/i.test(t)) {
      var r = els[i].getBoundingClientRect();
      if (r.width > 1 && r.height > 1) els[i].setAttribute("data-glv-pre", "1");
    }
  }
})()`;

/** A Download link or button that appeared after the button was pressed: marked data-glv-dl="1". */
const RESULT_JS = `(function () {
  var old = document.querySelectorAll("[data-glv-dl]");
  for (var o = 0; o < old.length; o++) old[o].removeAttribute("data-glv-dl");
  var els = document.querySelectorAll("a[download], a, button, [role=button]");
  for (var i = 0; i < els.length; i++) {
    var el = els[i];
    if (el.hasAttribute("data-glv-pre") || el.hasAttribute("data-glv-main")) continue;
    if (el.closest("nav, header, footer, [role=navigation], [role=banner], [role=contentinfo]")) continue;
    var r = el.getBoundingClientRect();
    var s = getComputedStyle(el);
    if (r.width < 2 || r.height < 2 || s.visibility === "hidden" || s.display === "none") continue;
    var t = (el.innerText || el.getAttribute("aria-label") || "").replace(/\\s+/g, " ").trim();
    if (el.hasAttribute("download") || /^(download|save|get (your )?(file|pdf)|export)\\b|\\bdownload\\b/i.test(t)) {
      el.setAttribute("data-glv-dl", "1");
      return t.slice(0, 60) || "Download";
    }
  }
  return "";
})()`;

/** Signs that the tool is working while it waits: a spinner, a progress bar, a greyed-out main button. */
const BUSY_JS = `(function () {
  var out = [];
  var spin = document.querySelectorAll("[class*=spin i], [class*=loading i], [class*=loader i], [class*=progress i], progress, [aria-busy=true], [role=progressbar]");
  for (var i = 0; i < spin.length; i++) { var r = spin[i].getBoundingClientRect(); if (r.width > 1 && r.height > 1) { out.push("a spinner or progress bar"); break; } }
  var main = document.querySelector("[data-glv-main]");
  if (main && (main.disabled || main.getAttribute("aria-disabled") === "true")) out.push("the main button greyed out (it cannot be pressed twice)");
  return out;
})()`;

/** Words a page uses when the job failed. */
export const FAILED_WORDS = /went wrong|error|failed|could not|couldn't|unable|try again|problem|not supported|invalid|too (large|big)|exceed|timed? ?out|not (a )?valid|\bonly\b.{0,30}\b(are |is )?(allowed|accepted|supported)\b|(file|it) is empty|empty file|damaged|corrupt|password[- ]protected|is encrypted|too many files|larger than|smaller file/i;
/** File names in a message ("glv-damaged.pdf: 1 pages") are not the page's words about the file. */
const FILE_NAMES = /[^\s"'“”(]+\.(pdf|png|jpe?g|webp|gif|heic|svg|docx?|xlsx?|pptx?|odt|rtf|zip|txt|csv)\b/gi;
export const withoutFileNames = (m: string) => m.replace(FILE_NAMES, "a file");
/** Round 11: a message that says the work failed, read without the file names in it. */
export const saysFailed = (m: string) => FAILED_WORDS.test(withoutFileNames(m));
/**
 * Round 11: the page's own alert boxes (role="alert", aria-live="assertive"). A new alert after the
 * press that is not a "ready" or "done" line is the page's answer, whatever its words ("Add at least
 * 2 PDFs to merge"), so the wait does not run on for 90 s.
 */
const ALERTS_JS = `Array.from(document.querySelectorAll("[role=alert], [aria-live=assertive]")).filter(function (e) { var r = e.getBoundingClientRect(); return r.width > 1 && r.height > 1; }).map(function (e) { return (e.innerText || "").replace(/\\s+/g, " ").trim(); }).filter(function (t) { return t && t.length < 300; })`;
const GOOD_NEWS = /ready|done|success|complete|download|saved|converted|merged|finished|thank/i;
/** Hints that ask for a page to be chosen ("Select at least one page", "Click the pages to remove"). */
export const PICK_HINT = /\b(select|choose|pick|click|tap|mark)\b[^.\n]{0,30}\bpages?\b|\bpages? to (remove|delete|extract|keep|rotate)\b/i;
/** Hints that ask for more files ("Add at least 2 PDFs"). */
export const MORE_HINT = /\b(add|select|choose|upload)\b[^.\n]{0,20}\b(at least|more|another|2|two)\b[^.\n]{0,15}\b(files?|pdfs?|images?|pictures?|documents?)\b/i;

export interface MainButton {
  text: string;
  disabled: boolean;
}

export async function mainButton(page: Page): Promise<MainButton | null> {
  return ((await page.evaluate(MAIN_JS).catch(() => null)) as MainButton | null) ?? null;
}

export async function messagesNow(page: Page): Promise<string[]> {
  return ((await page.evaluate(MESSAGES_JS).catch(() => [])) as string[]).slice(0, 16);
}

/** The page's hint lines (status lines, hints, help text, and lines that ask for a page or more files). */
async function hintsNow(page: Page): Promise<string[]> {
  const msgs = await messagesNow(page);
  const lines = ((await page
    .evaluate(
      `(function () {
        var out = [];
        var els = document.querySelectorAll("[class*=hint i], [class*=help i], [class*=instruction i], [class*=note i], [id*=hint i], [id*=status i], small, p, label, span");
        for (var i = 0; i < els.length && out.length < 40; i++) {
          var r = els[i].getBoundingClientRect();
          if (r.width < 2 || r.height < 2) continue;
          if (els[i].closest("nav, header, footer")) continue;
          var t = (els[i].innerText || "").replace(/\\s+/g, " ").trim();
          if (t && t.length < 160 && out.indexOf(t) < 0) out.push(t);
        }
        return out;
      })()`,
    )
    .catch(() => [])) as string[]);
  const asks = lines.filter((t) => PICK_HINT.test(t) || MORE_HINT.test(t) || /\b(at least|first|keep)\b/i.test(t));
  return [...new Set([...msgs, ...asks])].slice(0, 12);
}

/**
 * Chooses a page the way a person does: clicks the second page's picture, or types "2" in the
 * page-number box. Says what it did, or nothing when the page has neither.
 */
export async function pickPages(page: Page): Promise<string | undefined> {
  const pictures = [
    "[data-page], [data-page-number], [data-page-index], [data-pagenumber]",
    '[aria-label^="page " i]',
    "[class*=thumb i]:not(:has([class*=thumb i]))",
    "[class*=page i]:not(:has([class*=page i])):has(canvas, img)",
  ];
  for (const sel of pictures) {
    const all = page.locator(sel).filter({ visible: true });
    const n = await all.count().catch(() => 0);
    if (n < 2) continue;
    await all.nth(1).scrollIntoViewIfNeeded({ timeout: 5000 }).catch(() => {});
    await all.nth(1).click({ timeout: 10_000 });
    await page.waitForTimeout(600);
    return `clicked the picture of page 2 (of ${n} pages shown)`;
  }
  const boxes = page.locator("input[type=text], input[type=number], input:not([type])").filter({ visible: true });
  const m = Math.min(await boxes.count().catch(() => 0), 8);
  for (let i = 0; i < m; i++) {
    const b = boxes.nth(i);
    const words = (await b
      // A real function: Playwright runs a function written as text as an expression, which gives nothing.
      .evaluate((el: HTMLInputElement) => [el.placeholder, el.name, el.id, el.getAttribute("aria-label"), el.labels && el.labels[0] ? el.labels[0].innerText : ""].join(" "))
      .catch(() => "")) as string;
    if (!/page|range|e\.g\.|\d+\s*[-,]\s*\d+/i.test(words)) continue;
    await b.fill("2", { timeout: 10_000 });
    await page.waitForTimeout(600);
    return 'typed "2" in the page-number box';
  }
  return undefined;
}

export type Ready = { kind: "button"; text: string } | { kind: "auto" };

/**
 * Waits until the tool is ready, like a person: the files are read (the main button turns on), and
 * what the page asks for is done (a page chosen, a "confirm" box ticked). `sub` records each thing it
 * did as its own step, with a picture. Throws "Could not test" with what the page said when the
 * button stays greyed out: that is the test's limit, not the site's bug.
 */
export async function getReady(page: Page, o: { maxMs: number; sub?: (text: string) => Promise<void>; after: string; stopOnError?: boolean }): Promise<Ready> {
  const t0 = Date.now();
  // Round 11: with an awkward or wrong file, the page's own error line ("This file could not be read
  // as a PDF") is its answer; once it has stayed for a moment, the wait ends instead of running 45 s.
  let errorSeen = "";
  let errorAt = 0;
  let picked = false;
  let ticked = false;
  let said: string[] = [];
  let last: MainButton | null = null;
  for (;;) {
    last = await mainButton(page);
    if (last && !last.disabled) {
      const s = Math.round((Date.now() - t0) / 1000);
      if (s >= 2) await o.sub?.(`Wait for the files to be processed: the "${last.text}" button turned on after ${s} s`);
      return { kind: "button", text: last.text };
    }
    // No main button at all after 10 s: some tools start by themselves once the files are in.
    if (!last && Date.now() - t0 > 10_000) return { kind: "auto" };
    said = await hintsNow(page);
    // The page's own hint first ("Select at least one page"), then a status line that asks the same.
    const picks = said.filter((t) => PICK_HINT.test(t));
    const pick = picks.find((t) => /\b(select|choose|pick)\b.{0,12}\b(at least|one|a|\d+)\b/i.test(t)) ?? picks[0];
    if (last && !picked && pick) {
      picked = true;
      const how = await pickPages(page).catch(() => undefined);
      if (how) {
        await o.sub?.(`Read the page's hint "${pick.slice(0, 80)}" and ${how}`);
        continue;
      }
    }
    if (last && !ticked) {
      const box = page.locator("main input[type=checkbox], form input[type=checkbox], input[type=checkbox]").filter({ visible: true });
      const n = Math.min(await box.count().catch(() => 0), 4);
      for (let i = 0; i < n && !ticked; i++) {
        const b = box.nth(i);
        if (await b.isChecked().catch(() => true)) continue;
        const label = ((await b.evaluate((el: HTMLInputElement) => (el.labels && el.labels[0] ? el.labels[0].innerText : "") || el.getAttribute("aria-label") || "").catch(() => "")) as string).trim();
        if (!/confirm|i understand|i agree|accept|i have read/i.test(label)) continue;
        ticked = true;
        await b.check({ timeout: 5000, force: true }).catch(() => {});
        await o.sub?.(`Tick "${label.slice(0, 80)}" (the page asks for it before the button turns on)`);
      }
    }
    if (o.stopOnError && last?.disabled) {
      const err = (await messagesNow(page)).find(saysFailed) ?? "";
      if (err && err === errorSeen) {
        if (Date.now() - errorAt > 1400) throw new Error(`The page said: "${err.slice(0, 200)}"`);
      } else {
        errorSeen = err;
        errorAt = Date.now();
      }
    }
    if (Date.now() - t0 > o.maxMs) break;
    await page.waitForTimeout(700);
  }
  const words = said.length ? `; the page said: "${said.slice(0, 3).join(" | ").slice(0, 240)}"` : "";
  if (!last) throw new Error(`Could not find the tool's main button (Convert, Merge, Remove...) ${Math.round(o.maxMs / 1000)} s after ${o.after}${words}`);
  throw new Error(`Could not test: the "${last.text}" button stayed disabled for ${Math.round(o.maxMs / 1000)} s after ${o.after}${words}`);
}

export interface Got {
  download?: Download;
  url?: string;
  /** A file opened in a new tab from the browser's memory (a blob: address), read there. */
  bytes?: Buffer;
}

/** Reads a blob: file in the tab that shows it (it lives only in that browser). */
async function blobBytes(p: Page, url: string): Promise<Buffer | undefined> {
  const b64 = (await p
    .evaluate(
      `(async function (u) {
        var r = await fetch(u); var a = new Uint8Array(await r.arrayBuffer()); var s = "";
        for (var i = 0; i < a.length; i += 32768) s += String.fromCharCode.apply(null, Array.prototype.slice.call(a, i, i + 32768));
        return btoa(s);
      })(${JSON.stringify(url)})`,
    )
    .catch(() => "")) as string;
  return b64 ? Buffer.from(b64, "base64") : undefined;
}

/**
 * Presses the button (or starts nothing, for a tool that runs by itself) and waits like a person:
 * for the file to download, open in a new tab, or a Download button to appear (pressed in turn), or
 * an error message. Records what the page showed while it worked (`during`, `busy`). Throws "The page
 * said: ..." when an error message appears and no file comes.
 */
export async function pressAndWait(
  page: Page,
  context: BrowserContext,
  start: () => Promise<void>,
  o: { timeout: number; during: string[]; busy: string[]; onDownloadButton?: (text: string) => Promise<void>; gaveUp?: string },
): Promise<Got> {
  const box: { got?: Got } = {};
  const onDl = (d: Download) => {
    box.got ??= { download: d };
  };
  const onPage = (p: Page) => {
    void (async () => {
      await p.waitForLoadState("domcontentloaded").catch(() => {});
      const u = p.url();
      if (!/\.(pdf|zip|png|jpe?g|docx?|webp|xlsx?|pptx?)(\?|$)|^blob:/i.test(u)) return;
      box.got ??= u.startsWith("blob:") ? { url: u, ...(await blobBytes(p, u).then((b) => (b ? { bytes: b } : {}))) } : { url: u };
    })();
  };
  await page.evaluate(PRE_JS).catch(() => {});
  const before = new Set(await messagesNow(page));
  const alertsBefore = new Set((await page.evaluate(ALERTS_JS).catch(() => [])) as string[]);
  // Round 11: a crash (a page error, or the site's own server failing with 5xx) after the press, and
  // then nothing for 15 s, ends the wait: the tool has broken, and 90 s more shows nothing new.
  let brokeAt = 0;
  let broke = "";
  const site = (u: string) => {
    try {
      return registrableDomain(new URL(u).hostname);
    } catch {
      return "";
    }
  };
  const own = site(page.url());
  const onError = (e: Error) => {
    // Only the site's own code: an ad or widget script failing elsewhere does not stop the tool.
    const from = /(https?:\/\/[^/\s)]+)/.exec(e.stack ?? "")?.[1];
    if (from && own && site(from) !== own) return;
    brokeAt ||= Date.now();
    broke ||= `the page had a JavaScript error (${e.message.split("\n")[0].slice(0, 120)})`;
  };
  const onResponse = (r: { status(): number; url(): string; request(): { method(): string } }) => {
    if (r.status() < 500 || !own || site(r.url()) !== own) return;
    brokeAt ||= Date.now();
    broke ||= `the server failed (${r.status()} ${r.request().method()} ${r.url().replace(/[?#].*$/, "").slice(0, 120)})`;
  };
  page.on("download", onDl);
  context.on("page", onPage);
  try {
    await start();
    page.on("pageerror", onError);
    page.on("response", onResponse);
    const t0 = Date.now();
    let errorAt = 0;
    let sampled = false;
    while (Date.now() - t0 < o.timeout) {
      if (box.got) return box.got;
      if (brokeAt && Date.now() - brokeAt > BROKE_GRACE_MS) {
        o.gaveUp = `${broke}, and nothing came in the ${Math.round(BROKE_GRACE_MS / 1000)} s after`;
        break;
      }
      await page.waitForTimeout(500);
      if (box.got) return box.got;
      const now = (await messagesNow(page)).filter((m) => !before.has(m));
      for (const m of now) if (!o.during.includes(m) && o.during.length < 10) o.during.push(m);
      if (!sampled && Date.now() - t0 > 1200) {
        sampled = true;
        for (const b of (await page.evaluate(BUSY_JS).catch(() => [])) as string[]) if (!o.busy.includes(b)) o.busy.push(b);
      }
      const dl = (await page.evaluate(RESULT_JS).catch(() => "")) as string;
      if (dl) {
        await o.onDownloadButton?.(dl);
        const btn = page.locator('[data-glv-dl="1"]').first();
        const again: { got?: Got } = {};
        const dlEvent = page.waitForEvent("download", { timeout: 60_000 }).then((d) => (again.got ??= { download: d })).catch(() => undefined);
        await btn.click({ timeout: 15_000 });
        const end = Date.now() + 60_000;
        while (!again.got && !box.got && Date.now() < end) await page.waitForTimeout(300);
        void dlEvent;
        return again.got ?? box.got ?? {};
      }
      const alerts = ((await page.evaluate(ALERTS_JS).catch(() => [])) as string[]).filter((t) => !alertsBefore.has(t) && !GOOD_NEWS.test(t));
      const err = now.find(saysFailed) ?? alerts[0];
      if (err) {
        errorAt ||= Date.now();
        if (Date.now() - errorAt > 1500) throw new Error(`The page said: "${err.slice(0, 200)}"`);
      } else errorAt = 0;
    }
    return box.got ?? {};
  } finally {
    page.off("download", onDl);
    context.off("page", onPage);
    page.off("pageerror", onError);
    page.off("response", onResponse);
  }
}

/** Round 11: how long the wait goes on after the tool crashed (a page error or a 5xx from its server). */
export const BROKE_GRACE_MS = 15_000;
