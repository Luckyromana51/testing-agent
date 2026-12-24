import type { BrowserContext, Page, Request, Response } from "playwright";
import { decodePng } from "../mobile/png.js";
import { COMPONENTS_JS } from "./discover.js";
import { isAdCall, NEVER_CLICK } from "./safety.js";

/*
 * Round 12 (Lucky, the demo gallery runs, December 2026): three journeys a careful tester does by
 * hand that the AI tester did not do yet.
 * - B14: the search box gets odd and hostile input (very long text, only spaces, emoji, right-to-left
 *   text, quotes, script-like text, 10,000 characters): no crash, no raw error, nothing put into the
 *   page as HTML.
 * - B15: a page with a large canvas or 3D view: drag, mouse wheel, a keyboard way to do the same,
 *   frame rate (it depends on the test machine), WebGL errors, and what happens when WebGL is off.
 * - Every control of a page (not only a tool's): category filters, Save buttons and an AI assistant
 *   or chat box are each pressed once, and a control that does nothing is found.
 */

const msg = (e: unknown) => (e as Error).message.split("\n")[0].slice(0, 200);

// ---------------------------------------------------------------- B14: hostile search input

/** A harmless made-up tag: if the page shows it as a real element, the search words went into the page as HTML. */
export const PROBE = `<glvprobe data-glv-probe="1">glv12</glvprobe>`;

export const HOSTILE_INPUTS: { label: string; value: string }[] = [
  { label: "very long text (300 characters)", value: "glv search test ".repeat(20).slice(0, 300) },
  { label: "only spaces", value: "     " },
  { label: "emoji", value: "glv 😀🚀✨" },
  { label: "right-to-left text", value: "glv مرحبا שלום" },
  { label: "quotes", value: `glv'"\\;--` },
  { label: "script-like text", value: `glv ${PROBE}` },
  { label: "10,000 characters", value: "glv ".repeat(2500) },
];

/** Raw error text a visitor must never see: database errors, program stack traces, framework error pages. */
export const RAW_ERROR =
  /SQLSTATE\[|You have an error in your SQL syntax|\bmysqli?_\w+\(|pg_query\(|PG::\w+Error|\bORA-\d{5}\b|SQLite3?::|sqlite3\.OperationalError|unterminated quoted string|Microsoft OLE DB|ODBC (Driver|SQL)|Unclosed quotation mark|quoted string not properly terminated|Traceback \(most recent call last\)|\bFatal error:|\bParse error:|\bWarning: .{0,80} on line \d+|Uncaught (exception|\w*Error)|Stack trace:|\bat [\w.$<>]+ \((\/|[A-Z]:\\)[^)]+:\d+:\d+\)|Whoops, looks like something went wrong|Exception in thread "|System\.\w+Exception|java\.lang\.\w+Exception|NullPointerException/;

/** The database part of RAW_ERROR: a quote that breaks the database query. */
export const SQL_ERROR = /SQLSTATE\[|SQL syntax|\bmysqli?_\w+\(|pg_query\(|PG::\w+Error|\bORA-\d{5}\b|SQLite3?::|sqlite3\.OperationalError|unterminated quoted string|Microsoft OLE DB|ODBC (Driver|SQL)|Unclosed quotation mark|quoted string not properly terminated/i;

export interface HostileTry {
  label: string;
  typed: boolean;
  /** The HTTP status of the results page, when the search opened a new page. */
  status?: number;
  /** A server error, a page error or a blank page. */
  crash?: string;
  /** Raw error text that showed (a database error, a stack trace). */
  rawError?: string;
  /** The made-up tag became a real element of the page. */
  injected?: boolean;
  /** The made-up tag was shown as plain text (safe). */
  echoed?: boolean;
  /** HTTP 413 or 414: the server said the search was too long, with its own error page. */
  tooLong?: boolean;
  error?: string;
}

export interface HostileReport {
  tries: HostileTry[];
  /** The server's own answer, fetched again without a browser, has the made-up tag as real HTML. */
  reflected?: boolean;
  /** A quote alone brought the database error back, and the same search without the quote did not. */
  sqlConfirmed?: boolean;
}

/** Where the search goes: the results page (a GET form) or the same page (a search run by the page's script). */
async function searchOnce(page: Page, target: string, startUrl: string, value: string, pageErrors: string[]): Promise<HostileTry & { text: string; url: string }> {
  const t: HostileTry & { text: string; url: string } = { label: "", typed: false, text: "", url: startUrl };
  try {
    if (page.url().replace(/#.*$/, "") !== startUrl.replace(/#.*$/, "")) {
      await page.goto(startUrl, { waitUntil: "domcontentloaded", timeout: 30_000 });
      await page.waitForLoadState("networkidle", { timeout: 4000 }).catch(() => {});
    }
    await page.evaluate(COMPONENTS_JS).catch(() => {});
    await page.locator(target).first().fill(value, { timeout: 6000 });
    t.typed = true;
  } catch (e) {
    t.error = msg(e);
    return t;
  }
  const errs = pageErrors.length;
  let status: number | undefined;
  const onResponse = (r: Response) => {
    if (r.request().isNavigationRequest() && r.frame() === page.mainFrame()) status = r.status();
  };
  page.on("response", onResponse);
  try {
    await page.locator(target).first().press("Enter", { timeout: 5000 });
    await page.waitForLoadState("domcontentloaded", { timeout: 15_000 }).catch(() => {});
    await page.waitForLoadState("networkidle", { timeout: 4000 }).catch(() => {});
    await page.waitForTimeout(500);
  } catch (e) {
    // The box went away with a new page (a GET form): the search was made.
    if (!/detached|navigat|closed/i.test(String(e))) t.error = msg(e);
  }
  page.off("response", onResponse);
  if (status) t.status = status;
  const look = (await page
    .evaluate(() => ({ text: (document.body?.innerText ?? "").slice(0, 30_000), probe: Boolean(document.querySelector("[data-glv-probe]")) }))
    .catch(() => ({ text: "", probe: false }))) as { text: string; probe: boolean };
  t.text = look.text;
  t.url = page.url();
  const fresh = pageErrors.slice(errs);
  if (status && status >= 500) t.crash = `the server answered HTTP ${status}`;
  else if (fresh.length) t.crash = `a page error: ${fresh[0].slice(0, 160)}`;
  else if (!look.text.trim()) t.crash = "the page went blank";
  if (status === 413 || status === 414) t.tooLong = true;
  if (look.probe) t.injected = true;
  if (look.text.includes("<glvprobe")) t.echoed = true;
  return t;
}

/** The short part of a page's text around a raw error, for the evidence. */
function around(text: string, re: RegExp): string | undefined {
  const m = re.exec(text);
  if (!m) return undefined;
  return text.slice(Math.max(0, m.index - 40), m.index + 120).replace(/\s+/g, " ").trim();
}

/**
 * Types each odd input into the search box and sends it with Enter, from the start page each time.
 * A database error is confirmed by a second, different search (the quote alone, then no quote);
 * a tag shown as real HTML is confirmed by the server's own answer, fetched again without a browser.
 */
export async function hostileSearch(page: Page, target: string, startUrl: string, pageErrors: string[]): Promise<HostileReport> {
  const out: HostileReport = { tries: [] };
  // Raw error text the page already shows before any search is not the search's.
  const before = ((await page.evaluate(() => document.body?.innerText ?? "").catch(() => "")) as string).slice(0, 30_000);
  const already = RAW_ERROR.test(before);
  for (const input of HOSTILE_INPUTS) {
    const t = await searchOnce(page, target, startUrl, input.value, pageErrors);
    const raw = already ? undefined : around(t.text, RAW_ERROR);
    out.tries.push({ label: input.label, typed: t.typed, ...(t.status ? { status: t.status } : {}), ...(t.crash ? { crash: t.crash } : {}), ...(raw ? { rawError: raw } : {}), ...(t.injected ? { injected: true } : {}), ...(t.echoed ? { echoed: true } : {}), ...(t.tooLong ? { tooLong: true } : {}), ...(t.error ? { error: t.error } : {}) });
    if (t.injected && !out.reflected && t.url !== startUrl) {
      // A second, different method: the server's own answer (a GET, as the browser sent it).
      const body = await page.request
        .get(t.url, { timeout: 20_000 })
        .then((r) => r.text())
        .catch(() => "");
      if (/<glvprobe data-glv-probe/i.test(body)) out.reflected = true;
    }
    if (input.label === "quotes" && raw && SQL_ERROR.test(raw)) {
      const quote = await searchOnce(page, target, startUrl, "glv'", pageErrors);
      const plain = await searchOnce(page, target, startUrl, "glv", pageErrors);
      if (SQL_ERROR.test(quote.text) && !SQL_ERROR.test(plain.text)) out.sqlConfirmed = true;
    }
  }
  return out;
}

// ---------------------------------------------------------------- B15: canvas and 3D views

/** Watches which canvases get a WebGL context, and lost contexts (put in the page before it loads). */
export const GL_WATCH_JS = `(function () {
  try {
    var P = HTMLCanvasElement.prototype;
    if (P.getContext.__glv) return;
    var o = P.getContext;
    var f = function (t) {
      var c = o.apply(this, arguments);
      try { if (c && /webgl/i.test(String(t))) this.setAttribute("data-glv-gl", String(t)); } catch (e) {}
      return c;
    };
    f.__glv = 1;
    P.getContext = f;
    document.addEventListener("webglcontextlost", function () { window.__glvLost = (window.__glvLost || 0) + 1; }, true);
  } catch (e) {}
})()`;

/** WebGL turned off, as on an old computer or with hardware acceleration off: getContext("webgl") gives nothing. */
export const NO_WEBGL_JS = `(function () {
  try {
    var P = HTMLCanvasElement.prototype;
    var o = P.getContext;
    P.getContext = function (t) { if (/webgl/i.test(String(t))) return null; return o.apply(this, arguments); };
  } catch (e) {}
})()`;

/** Marks the largest visible canvas (at least 300 x 200) data-glv-canvas and describes it. */
const CANVAS_JS = `(function () {
  var best = null, area = 0;
  var all = document.querySelectorAll("canvas");
  for (var i = 0; i < all.length; i++) {
    var r = all[i].getBoundingClientRect();
    var s = getComputedStyle(all[i]);
    if (r.width < 300 || r.height < 200 || s.visibility === "hidden" || s.display === "none") continue;
    if (all[i].closest("[class*=chart i], [id*=chart i], [class*=graph i]")) continue;
    if (r.width * r.height > area) { area = r.width * r.height; best = all[i]; }
  }
  if (!best) return null;
  best.setAttribute("data-glv-canvas", "1");
  // Round 12 again (demo /asterway.html: "Canvas 631 x -2270 px"): a canvas further down the page is
  // brought on screen first, so the drag lands on it and its size is the part a visitor sees.
  var r0 = best.getBoundingClientRect();
  if (r0.top < 0 || r0.bottom > innerHeight || r0.left < 0 || r0.right > innerWidth) {
    try { best.scrollIntoView({ block: r0.height > innerHeight ? "start" : "center", inline: "nearest", behavior: "instant" }); } catch (e) { best.scrollIntoView(); }
  }
  var r2 = best.getBoundingClientRect();
  var st = getComputedStyle(best);
  var w = window;
  var engine = best.getAttribute("data-engine") || (w.THREE ? "three.js" : w.BABYLON ? "Babylon.js" : w.PIXI ? "PixiJS" : w.Phaser ? "Phaser" : w.pc && w.pc.Application ? "PlayCanvas" : "");
  var text = (document.body.innerText || "").slice(0, 20000);
  var invites = /\\b(drag|swipe|orbit|rotate|spin|turn) (to|and|or) (rotate|explore|look|spin|move|zoom|orbit|turn|pan|view)|\\b(click|tap) and drag\\b|\\bscroll to zoom\\b|\\b360\\s?°?\\s?(view|degree)/i.test(text) || /grab|move|all-scroll/.test(st.cursor);
  var decorative = st.pointerEvents === "none" || best.getAttribute("aria-hidden") === "true";
  return {
    x: Math.max(0, r2.left), y: Math.max(0, r2.top),
    width: Math.max(0, Math.min(r2.right, innerWidth) - Math.max(0, r2.left)), height: Math.max(0, Math.min(r2.bottom, innerHeight) - Math.max(0, r2.top)),
    full: r2.width >= innerWidth * 0.9 && r2.height >= innerHeight * 0.8,
    webgl: best.getAttribute("data-glv-gl") || "",
    engine: engine,
    focusable: best.tabIndex >= 0,
    label: best.getAttribute("aria-label") || "",
    invites: invites,
    decorative: decorative
  };
})()`;

/** Buttons that move the view without a mouse: rotate, zoom, reset, next and previous. */
const VIEW_BUTTONS_JS = `(function () {
  var out = [];
  var els = document.querySelectorAll("button, [role=button], input[type=range], [role=slider]");
  for (var i = 0; i < els.length && out.length < 8; i++) {
    var el = els[i];
    var r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) continue;
    var t = ((el.innerText || "") + " " + (el.getAttribute("aria-label") || "") + " " + (el.getAttribute("title") || "")).replace(/\\s+/g, " ").trim();
    if (/rotat|zoom|reset( view)?|turn|orbit|spin|\\b(next|prev(ious)?)\\b|\\b(left|right)\\b|[+−-]\\s*$|^[+−-]$|360/i.test(t) || el.matches("input[type=range], [role=slider]")) out.push(t.slice(0, 40) || el.tagName.toLowerCase());
  }
  return out;
})()`;

/** Frames drawn per second over 2 s (as text: the page runs it as it is). */
const FPS_JS = `new Promise(function (done) {
  var frames = 0, t0 = performance.now();
  function tick() { frames++; if (performance.now() - t0 >= 2000) done(Math.round((frames / (performance.now() - t0)) * 1000)); else requestAnimationFrame(tick); }
  requestAnimationFrame(tick);
})`;

/** How much of a picture changed between two screenshots (share of sampled pixels, 0 to 1). */
export function changedShare(a: Buffer, b: Buffer): number {
  try {
    const x = decodePng(a);
    const y = decodePng(b);
    if (x.width !== y.width || x.height !== y.height) return 1;
    let changed = 0;
    let n = 0;
    for (let i = 0; i < x.data.length; i += 4 * 7) {
      n++;
      if (Math.abs(x.data[i] - y.data[i]) + Math.abs(x.data[i + 1] - y.data[i + 1]) + Math.abs(x.data[i + 2] - y.data[i + 2]) > 36) changed++;
    }
    return n ? changed / n : 0;
  } catch {
    return 0;
  }
}

/** Messages a page gives when 3D cannot run. */
export const NO_GL_MESSAGE = /webgl|\b3d\b.{0,40}\b(not|isn't|cannot|can't|unavailable|unsupported)\b|not supported|(update|upgrade|change|try) (your|another|a different) browser|hardware acceleration|graphics (card|driver)|your (browser|device|computer) (does not|doesn't|can't|cannot|may not)/i;

/** Browser messages about WebGL that come from the test machine's software graphics, not the site. */
const SOFTWARE_GL = /swiftshader|software (webgl|rendering)|automatic fallback to software|gpu stall due to readpixels|--enable-unsafe-swiftshader/i;
export const GL_ERROR = /webgl|gl_invalid|invalid_(enum|value|operation|framebuffer)|context lost|shader|THREE\.WebGL|webgl2renderingcontext/i;

export interface CanvasReport {
  found: boolean;
  size?: string;
  full?: boolean;
  webgl?: string;
  engine?: string;
  /** The picture changes by itself (an animation), so a change after a drag proves less. */
  animates?: boolean;
  invites?: boolean;
  decorative?: boolean;
  drag?: "moved" | "nothing" | "unclear";
  wheel?: "moved" | "nothing" | "unclear";
  /** The wheel scrolled the page instead of zooming the view. */
  wheelScrolledPage?: boolean;
  keyboard?: { focusable: boolean; buttons: string[]; moved: boolean };
  /** Frames per second over 2 s, on the test server (no graphics card): shown, never scored. */
  fps?: number;
  glErrors: string[];
  lost?: number;
  fallback?: { message?: string; image?: boolean; errors: string[]; blank: boolean };
  notes: string[];
}

/** Drag, wheel, keyboard, frame rate, WebGL errors, and WebGL off, on the page's largest canvas. */
export async function canvasJourney(page: Page, context: BrowserContext, url: string, consoleErrors: string[], pageErrors: string[]): Promise<CanvasReport> {
  const errStart = consoleErrors.length + pageErrors.length;
  await page.waitForTimeout(1200);
  const c = (await page.evaluate(CANVAS_JS).catch(() => null)) as { x: number; y: number; width: number; height: number; full: boolean; webgl: string; engine: string; focusable: boolean; label: string; invites: boolean; decorative: boolean } | null;
  const out: CanvasReport = { found: Boolean(c), glErrors: [], notes: [] };
  if (!c) return out;
  Object.assign(out, { size: `${Math.round(c.width)} x ${Math.round(c.height)} px`, full: c.full, webgl: c.webgl, engine: c.engine, invites: c.invites, decorative: c.decorative });
  if (c.width < 50 || c.height < 50) {
    out.notes.push("the view could not be brought on screen, so it was not dragged");
    return out;
  }
  const clip = { x: c.x, y: c.y, width: Math.max(1, Math.min(c.width, 1366)), height: Math.max(1, Math.min(c.height, 900)) };
  const snap = () => page.screenshot({ clip, type: "png", scale: "css", animations: "allow" }).catch(() => Buffer.alloc(0));
  const cx = c.x + clip.width / 2;
  const cy = c.y + clip.height / 2;
  // Does it move by itself? Two pictures 0.7 s apart with no input.
  const a = await snap();
  await page.waitForTimeout(700);
  const b = await snap();
  const idle = changedShare(a, b);
  out.animates = idle > 0.004;
  // What an input changed, against what the animation changes on its own in the same time.
  const effect = (x: Buffer, y: Buffer): "moved" | "nothing" | "unclear" => {
    const d = changedShare(x, y);
    if (!out.animates) return d > 0.004 ? "moved" : "nothing";
    return d > Math.max(0.05, idle * 3) ? "moved" : "unclear";
  };
  // Frame rate over 2 s (the server draws with software graphics: shown, never scored).
  out.fps = (await page.evaluate(FPS_JS).catch(() => undefined)) as number | undefined;
  // Drag across the middle, as a visitor turns a 3D model.
  const beforeDrag = await snap();
  try {
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(cx + 160, cy + 30, { steps: 12 });
    await page.mouse.up();
    await page.waitForTimeout(500);
    out.drag = effect(beforeDrag, await snap());
  } catch (e) {
    out.notes.push(`the drag could not be done: ${msg(e)}`);
  }
  // The mouse wheel over the view (zoom), and whether it scrolled the page instead.
  const beforeWheel = await snap();
  try {
    const y0 = (await page.evaluate(() => scrollY).catch(() => 0)) as number;
    await page.mouse.move(cx, cy);
    await page.mouse.wheel(0, -320);
    await page.waitForTimeout(600);
    const y1 = (await page.evaluate(() => scrollY).catch(() => 0)) as number;
    if (y1 !== y0) {
      out.wheelScrolledPage = true;
      await page.evaluate((y) => scrollTo(0, y), y0).catch(() => {});
      await page.waitForTimeout(300);
    }
    out.wheel = effect(beforeWheel, await snap());
  } catch (e) {
    out.notes.push(`the mouse wheel could not be used: ${msg(e)}`);
  }
  // A keyboard way: the view takes focus and moves with the arrow keys, or buttons move it.
  const buttons = ((await page.evaluate(VIEW_BUTTONS_JS).catch(() => [])) as string[]) ?? [];
  let moved = false;
  if (c.focusable) {
    const beforeKeys = await snap();
    await page.locator("[data-glv-canvas]").first().focus({ timeout: 2000 }).catch(() => {});
    for (const k of ["ArrowLeft", "ArrowLeft", "ArrowLeft", "ArrowUp", "ArrowUp"]) await page.keyboard.press(k).catch(() => {});
    await page.waitForTimeout(500);
    moved = effect(beforeKeys, await snap()) === "moved";
  }
  out.keyboard = { focusable: c.focusable, buttons, moved };
  // WebGL errors and lost contexts in the browser's own logs (the test machine's software-graphics notices left out).
  out.glErrors = [...consoleErrors, ...pageErrors].slice(errStart).filter((m) => GL_ERROR.test(m) && !SOFTWARE_GL.test(m)).slice(0, 5);
  out.lost = ((await page.evaluate(() => (window as unknown as { __glvLost?: number }).__glvLost ?? 0).catch(() => 0)) as number) || undefined;
  // WebGL off: the same page in a new tab whose browser has no WebGL.
  if (out.webgl || /three|babylon|playcanvas/i.test(out.engine ?? "")) {
    const tab = await context.newPage();
    const errors: string[] = [];
    tab.on("pageerror", (e) => errors.length < 5 && errors.push(e.message.split("\n")[0].slice(0, 160)));
    try {
      await tab.addInitScript(NO_WEBGL_JS);
      await tab.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
      await tab.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});
      await tab.waitForTimeout(1500);
      const seen = (await tab
        .evaluate((NO_GL: string) => {
          const re = new RegExp(NO_GL, "i");
          const text = (document.body?.innerText ?? "").replace(/\s+/g, " ");
          const m = re.exec(text);
          // The whole sentence the message is in (not a slice that starts inside a word).
          let line = "";
          if (m) {
            let start = Math.max(0, m.index - 120);
            let end = Math.min(text.length, m.index + 160);
            for (const p of [". ", "! ", "? "]) {
              const before = text.lastIndexOf(p, m.index);
              if (before >= 0) start = Math.max(start, before + 2);
              const after = text.indexOf(p, m.index);
              if (after >= 0) end = Math.min(end, after + 1);
            }
            line = text.slice(start, end).trim();
          }
          const imgs = Array.from(document.querySelectorAll("img, video[poster], picture")).filter((el) => {
            const r = el.getBoundingClientRect();
            return r.width * r.height > innerWidth * innerHeight * 0.15;
          });
          return { line, image: imgs.length > 0, blank: text.trim().length < 20 };
        }, NO_GL_MESSAGE.source)
        .catch(() => ({ line: "", image: false, blank: false }))) as { line: string; image: boolean; blank: boolean };
      out.fallback = { ...(seen.line ? { message: seen.line } : {}), image: seen.image, errors, blank: seen.blank };
    } catch (e) {
      out.notes.push(`the page with WebGL off could not be opened: ${msg(e)}`);
    } finally {
      await tab.close().catch(() => {});
    }
  }
  return out;
}

// ---------------------------------------------------------------- every control of a page

/**
 * A page's own controls (round 12: "category filters, Save, AI assistant"): filter and category
 * buttons, tabs, Save and favourite buttons, an assistant or chat launcher (also a floating one),
 * then the other buttons of the main content. Links to other pages, forms' Send buttons, sign-in,
 * payment, delete, share, print, copy and download are left alone. Marked data-glv-pc="N".
 */
export const PAGE_CONTROLS_JS = `(function () {
  var old = document.querySelectorAll("[data-glv-pc]");
  for (var o = 0; o < old.length; o++) old[o].removeAttribute("data-glv-pc");
  function shown(el) { var r = el.getBoundingClientRect(); var s = getComputedStyle(el); return r.width >= 4 && r.height >= 4 && s.visibility !== "hidden" && s.display !== "none" && Number(s.opacity) !== 0; }
  function words(el) { return ((el.innerText || el.value || "") + " " + (el.getAttribute("aria-label") || "") + " " + (el.getAttribute("title") || "")).replace(/\\s+/g, " ").trim(); }
  var SKIP = /^(log ?in|log ?out|sign ?(in|up|out)|register|pricing|upgrade|go pro|buy|subscribe|share|print|copy( link)?|download( all)?|help|faq|contact|menu|search|close|×|✕|✖|x|cookie|accept( all)?|reject( all)?|decline|got it|agree)$|\\b(delete|remove|clear all|reset all|sign ?out|log ?out|unsubscribe|full ?screen|share|print|download|copy)\\b/i;
  var FILTER = /filter|categor|facet|chip|segment|tablist|tab-?bar|tags?\\b|pills?/i;
  var SAVE = /^(save|saved|save for later|bookmark|bookmarked|favou?rite|favou?rited|like|liked|♥|❤|♡|☆|★|add to (favou?rites|wishlist|collection|list))\\b|\\b(save|bookmark|favou?rite|wishlist)\\b/i;
  var ASSIST = /assistant|ask (ai|us|a question|me)|\\bai (chat|help|guide)\\b|chat ?bot|\\bcopilot\\b|help ?bot|^chat$|chat with (us|ai)|open chat|live chat/i;
  var els = document.querySelectorAll("button, [role=button], [role=tab], [aria-pressed], [role=switch], [role=checkbox], input[type=checkbox], input[type=radio], select, a[href^='#'], a[href^='javascript'], a[role=button]");
  var groups = { filter: [], save: [], assistant: [], other: [] };
  for (var i = 0; i < els.length; i++) {
    var el = els[i];
    if (!shown(el) || el.disabled || el.getAttribute("aria-disabled") === "true") continue;
    if (el.closest("[data-glv-ctl], [id*=cookie i], [class*=cookie i], [id*=consent i], [class*=consent i]")) continue;
    if (el.getAttribute("type") === "submit" || (el.closest("form") && el.tagName === "BUTTON" && !el.getAttribute("type") && !el.closest("[role=search]"))) continue;
    var t = words(el);
    var hint = t + " " + (el.id || "") + " " + (typeof el.className === "string" ? el.className : "");
    var box = el.closest("[class*=filter i], [id*=filter i], [class*=categor i], [id*=categor i], [class*=facet i], [class*=chip i], [class*=segment i], [role=tablist], [class*=tabs i], [class*=tags i], [class*=pills i]");
    var chrome = el.closest("nav, header, footer, [role=navigation], [role=banner], [role=contentinfo]");
    if (ASSIST.test(hint)) { groups.assistant.push(el); continue; }
    if (SKIP.test(t)) continue;
    if (SAVE.test(t)) { if (!chrome) groups.save.push(el); continue; }
    if ((box || el.getAttribute("role") === "tab" || el.hasAttribute("aria-pressed")) && !chrome) { groups.filter.push(el); continue; }
    if (chrome) continue;
    if (el.closest("main, [role=main], article, section, #content, .content") || !document.querySelector("main, [role=main]")) groups.other.push(el);
  }
  var list = [], kinds = [];
  function take(arr, kind, max) { for (var k = 0; k < arr.length && k < max; k++) { list.push(arr[k]); kinds.push(kind); } }
  take(groups.filter, "filter", 10);
  take(groups.save, "save", 3);
  take(groups.assistant, "assistant", 1);
  take(groups.other, "other", Math.max(0, 25 - list.length));
  var out = [];
  for (var j = 0; j < list.length; j++) {
    list[j].setAttribute("data-glv-pc", String(j));
    out.push({ i: j, kind: kinds[j], label: words(list[j]).slice(0, 40) || list[j].tagName.toLowerCase(), tag: list[j].tagName.toLowerCase(), type: (list[j].getAttribute("type") || "").toLowerCase() });
  }
  return { total: groups.filter.length + groups.save.length + groups.assistant.length + groups.other.length, list: out };
})()`;

/** Counts changes to the page (new parts, changed classes or text) from now on. */
const MUTATIONS_START_JS = `(function () {
  window.__glvMut = 0;
  if (window.__glvMutObs) window.__glvMutObs.disconnect();
  window.__glvMutObs = new MutationObserver(function (ms) { window.__glvMut += ms.length; });
  window.__glvMutObs.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
})()`;

/** Visible text boxes and frames (an assistant's box opens one). */
const BOXES_JS = `(function () {
  var n = 0, els = document.querySelectorAll("textarea, input[type=text], input:not([type]), [contenteditable=true], iframe");
  for (var i = 0; i < els.length; i++) { var r = els[i].getBoundingClientRect(); if (r.width > 20 && r.height > 10) n++; }
  return n;
})()`;

export interface PageControlTry {
  label: string;
  kind: "filter" | "save" | "assistant" | "other";
  /** changed: the page changed; opened: a box or panel opened; stopped: test mode stopped its send; nothing: no change after a mouse press and a keyboard press; left: it opened another page. */
  effect: "changed" | "opened" | "stopped" | "nothing" | "left" | "error";
  note?: string;
}

export interface PageControlsReport {
  total: number;
  tried: PageControlTry[];
  /** A control that caused the same page error twice, or left the page blank. */
  broke?: string;
  notes: string[];
}

/**
 * Presses each control once and watches what changes: the page's parts, its address, a request it
 * sends. One that changes nothing is pressed again with the keyboard (Enter) before it is called
 * dead. A Save that changed something is pressed again to put it back.
 */
export async function pageControls(page: Page, pageErrors: string[], stopped: string[]): Promise<PageControlsReport> {
  const found = ((await page.evaluate(PAGE_CONTROLS_JS).catch(() => null)) as { total: number; list: { i: number; kind: PageControlTry["kind"]; label: string; tag: string; type: string }[] } | null) ?? { total: 0, list: [] };
  const out: PageControlsReport = { total: found.total, tried: [], notes: [] };
  const start = page.url();
  let requests = 0;
  const onRequest = (r: Request) => {
    if (!isAdCall(r.url()) && r.resourceType() !== "image" && r.resourceType() !== "font") requests++;
  };
  page.on("request", onRequest);
  try {
    for (const c of found.list) {
      if (NEVER_CLICK.test(c.label)) continue;
      const el = page.locator(`[data-glv-pc="${c.i}"]`).first();
      if (!(await el.isVisible().catch(() => false))) continue;
      const errs = pageErrors.length;
      const stops = stopped.length;
      const boxes = (await page.evaluate(BOXES_JS).catch(() => 0)) as number;
      await page.evaluate(MUTATIONS_START_JS).catch(() => {});
      requests = 0;
      try {
        if (c.tag === "select") {
          const n = (await el.evaluate((s) => (s as HTMLSelectElement).options.length).catch(() => 0)) as number;
          const sel = (await el.evaluate((s) => (s as HTMLSelectElement).selectedIndex).catch(() => 0)) as number;
          if (n > 1) await el.selectOption({ index: sel === 1 ? 0 : 1 }, { timeout: 3000 });
        } else await el.click({ timeout: 3000 });
      } catch (e) {
        out.tried.push({ label: c.label, kind: c.kind, effect: "error", note: msg(e) });
        continue;
      }
      await page.waitForTimeout(900);
      const t: PageControlTry = { label: c.label, kind: c.kind, effect: "nothing" };
      out.tried.push(t);
      if (page.url().split("#")[0] !== start.split("#")[0]) {
        t.effect = "left";
        t.note = `it opened ${page.url()}`;
        await page.goBack({ waitUntil: "domcontentloaded", timeout: 20_000 }).catch(() => {});
        await page.waitForTimeout(600);
        // The marks went with the old page: put them on again for the next controls.
        await page.evaluate(PAGE_CONTROLS_JS).catch(() => {});
        continue;
      }
      const mut = (await page.evaluate(() => (window as unknown as { __glvMut?: number }).__glvMut ?? 0).catch(() => 0)) as number;
      const boxesAfter = (await page.evaluate(BOXES_JS).catch(() => 0)) as number;
      if (stopped.length > stops) {
        t.effect = "stopped";
        t.note = `test mode stopped what it sends (${stopped[stopped.length - 1].slice(0, 100)})`;
      } else if (boxesAfter > boxes) t.effect = "opened";
      else if (mut > 0 || requests > 0 || page.url() !== start) t.effect = "changed";
      else {
        // A second, different press: the keyboard (focus, then Enter).
        await page.evaluate(MUTATIONS_START_JS).catch(() => {});
        requests = 0;
        await el.focus({ timeout: 2000 }).catch(() => {});
        await page.keyboard.press(c.tag === "input" && (c.type === "checkbox" || c.type === "radio") ? "Space" : "Enter").catch(() => {});
        await page.waitForTimeout(900);
        const mut2 = (await page.evaluate(() => (window as unknown as { __glvMut?: number }).__glvMut ?? 0).catch(() => 0)) as number;
        if (mut2 > 0 || requests > 0 || page.url() !== start || stopped.length > stops) t.effect = "changed";
        else t.note = "nothing changed after a mouse press and again after Enter";
      }
      // A Save that worked is put back (pressed again), so the test leaves the visitor's list as it was.
      if (c.kind === "save" && (t.effect === "changed" || t.effect === "stopped")) await el.click({ timeout: 2000 }).catch(() => {});
      // An assistant's box: a question is typed and sent (test mode may stop the send).
      if (c.kind === "assistant" && t.effect === "opened") t.note = await askAssistant(page, stopped);
      const fresh = pageErrors.slice(errs);
      if (fresh.length && !out.broke) {
        const again = pageErrors.length;
        if (c.tag !== "select") await el.click({ timeout: 3000 }).catch(() => {});
        await page.waitForTimeout(700);
        const repeat = pageErrors.slice(again).some((m) => m.split(":")[0] === fresh[0].split(":")[0]);
        if (repeat) out.broke = `"${c.label}" caused a page error (twice, on two presses): ${fresh[0].slice(0, 160)}`;
        else out.notes.push(`an error appeared once after "${c.label}" but not on a second press`);
      }
      const blank = (await page.evaluate(() => (document.body?.innerText ?? "").trim().length).catch(() => 1)) === 0;
      if (blank && !out.broke) out.broke = `"${c.label}" left the page blank`;
      // Close what it opened (Escape), so the next control is not covered.
      if (t.effect === "opened") await page.keyboard.press("Escape").catch(() => {});
    }
  } finally {
    page.off("request", onRequest);
  }
  if (found.total > found.list.length) out.notes.push(`${found.total - found.list.length} more controls were not tried (25 per page)`);
  return out;
}

/** Types a question into the assistant's box that opened and sends it; says what came back. */
async function askAssistant(page: Page, stopped: string[]): Promise<string> {
  const QUESTION = "What can you help me with on this site?";
  const box = page.locator("textarea:visible, input[type=text]:visible, input:not([type]):visible, [contenteditable=true]:visible").last();
  if (!(await box.isVisible().catch(() => false))) return "an assistant panel opened (its box is inside a frame the test does not type into)";
  const stops = stopped.length;
  const before = ((await page.evaluate(() => document.body?.innerText ?? "").catch(() => "")) as string).length;
  try {
    await box.fill(QUESTION, { timeout: 3000 });
    await box.press("Enter", { timeout: 3000 });
  } catch (e) {
    return `the assistant's box opened, but the question could not be typed: ${msg(e)}`;
  }
  for (let waited = 0; waited < 12_000; waited += 1000) {
    await page.waitForTimeout(1000);
    if (stopped.length > stops) return "the assistant opened and took the question; test mode stopped it from being sent, so its answer was not checked";
    const now = ((await page.evaluate(() => document.body?.innerText ?? "").catch(() => "")) as string).length;
    if (now - before > QUESTION.length + 20) return "the assistant opened and answered the question";
  }
  return "the assistant opened and took the question, but no answer showed within 12 seconds";
}
