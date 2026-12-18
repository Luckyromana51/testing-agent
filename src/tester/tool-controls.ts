import type { FileChooser, Page } from "playwright";
import { NEVER_CLICK } from "./safety.js";
import { mainButton } from "./tool-steps.js";
import { pickerFiles } from "./testfiles.js";

/*
 * Round 11 (Lucky B11: "every button and option of the tool pressed at least once, find the broken
 * ones"; B13: "keyboard only, with the result announced"). The browser parts of both tests.
 */

/**
 * The tool's own controls: the buttons, lists, switches, sliders and drag handles in the area around
 * the file picker and the main button (not the menu, the footer, the FAQ, links to other pages, the
 * main button, Download, sign-in or payment). Each is marked data-glv-ctl="N", the ones that remove
 * or clear things last, so the others are tried while the files are still there.
 */
export const CONTROLS_JS = `(function () {
  var old = document.querySelectorAll("[data-glv-ctl]");
  for (var o = 0; o < old.length; o++) old[o].removeAttribute("data-glv-ctl");
  var file = document.querySelector("input[type=file]");
  var main = document.querySelector("[data-glv-main]");
  function chain(el) { var out = []; while (el) { out.push(el); el = el.parentElement; } return out; }
  var area = null;
  if (file && main) { var a = chain(file); var b = chain(main); for (var i = 0; i < a.length; i++) if (b.indexOf(a[i]) >= 0) { area = a[i]; break; } }
  else if (file || main) { area = file || main; for (var up = 0; up < 4 && area.parentElement; up++) area = area.parentElement; }
  if (!area || area === document.documentElement) area = document.querySelector("main") || document.body;
  var SKIP = /^(log ?in|sign ?(in|up)|register|pricing|upgrade|go pro|buy|subscribe|share|print|help|faq|contact|menu|search|download( all)?|save|get (your )?(file|pdf))$/i;
  var LAST = /^(×|✕|✖|x|remove|delete|clear|clear all|reset|start over|cancel|remove all|delete all)$|remove|delete|clear|reset/i;
  var els = area.querySelectorAll("button, [role=button], [role=switch], [role=tab], [role=checkbox], [role=radio], [role=slider], input[type=button], input[type=checkbox], input[type=radio], input[type=range], input[type=number], select, [draggable=true], a[href^='#'], a[href^='javascript']");
  var first = [], last = [];
  for (var j = 0; j < els.length && first.length + last.length < 60; j++) {
    var el = els[j];
    if (el.closest("nav, header, footer, aside, [role=navigation], [role=banner], [role=contentinfo], [id*=cookie i], [class*=cookie i], [id*=consent i], [class*=consent i], [class*=faq i], [id*=faq i], details")) continue;
    if (el.hasAttribute("data-glv-main") || el.hasAttribute("data-glv-dl") || el.hasAttribute("data-glv-pre")) continue;
    if (el.getAttribute("type") === "submit" || el.tagName === "LABEL" || el.querySelector("input[type=file]")) continue;
    var r = el.getBoundingClientRect();
    var s = getComputedStyle(el);
    if (r.width < 4 || r.height < 4 || s.visibility === "hidden" || s.display === "none" || Number(s.opacity) === 0) continue;
    var t = ((el.innerText || el.value || el.getAttribute("aria-label") || el.getAttribute("title") || el.getAttribute("name") || "") + "").replace(/\\s+/g, " ").trim();
    if (SKIP.test(t)) continue;
    if (/browse|choose (a )?files?|select (pdf |image )?files?|add (more )?files?|upload/i.test(t) && el.tagName !== "SELECT") continue;
    (LAST.test(t) ? last : first).push(el);
  }
  var all = first.concat(last);
  for (var k = 0; k < all.length; k++) all[k].setAttribute("data-glv-ctl", String(k));
  return all.length;
})()`;

/** What a control is, so it is used the right way (a list is changed, a slider moved, a button pressed). */
const CONTROL_INFO_JS = `(function (el) {
  var tag = el.tagName.toLowerCase();
  var type = (el.getAttribute("type") || "").toLowerCase();
  var role = (el.getAttribute("role") || "").toLowerCase();
  var label = ((el.labels && el.labels[0] && el.labels[0].innerText) || el.innerText || el.value || el.getAttribute("aria-label") || el.getAttribute("title") || el.getAttribute("name") || tag) + "";
  label = label.replace(/\\s+/g, " ").trim().slice(0, 40);
  var kind = tag === "select" ? "list" : type === "range" || role === "slider" ? "slider" : type === "number" ? "number" : type === "checkbox" || type === "radio" || role === "switch" || role === "checkbox" || role === "radio" ? "switch" : el.getAttribute("draggable") === "true" && tag !== "button" ? "drag" : "button";
  var options = tag === "select" ? el.options.length : 0;
  return { kind: kind, label: label || tag, options: options, selected: tag === "select" ? el.selectedIndex : -1 };
})`;

export interface ControlsReport {
  total: number;
  tried: string[];
  broke?: string;
  notes: string[];
}

/**
 * Presses or changes each of the tool's controls once (up to 25), like a curious person: a list gets
 * another choice, a slider is moved, a switch flipped, a drag handle dragged onto its neighbour. A
 * control "broke" the tool when a page error follows it, or the page goes blank or to an error page.
 */
export async function tryControls(page: Page, pageErrors: string[]): Promise<ControlsReport> {
  await mainButton(page);
  const total = ((await page.evaluate(CONTROLS_JS).catch(() => 0)) as number) ?? 0;
  const out: ControlsReport = { total, tried: [], notes: [] };
  const start = page.url();
  const seen = new Set(pageErrors);
  for (let i = 0; i < Math.min(total, 25); i++) {
    const el = page.locator(`[data-glv-ctl="${i}"]`).first();
    if (!(await el.isVisible().catch(() => false))) continue;
    const info = (await el.evaluate(new Function(`return ${CONTROL_INFO_JS}`)() as (e: Element) => { kind: string; label: string; options: number; selected: number }).catch(() => null)) as { kind: string; label: string; options: number; selected: number } | null;
    if (!info) continue;
    if (NEVER_CLICK.test(info.label)) continue;
    if (!(await el.isEnabled({ timeout: 500 }).catch(() => true))) {
      out.notes.push(`"${info.label}" is greyed out`);
      continue;
    }
    const errs = pageErrors.length;
    try {
      if (info.kind === "list" && info.options > 1) await el.selectOption({ index: info.selected === 1 ? 0 : 1 }, { timeout: 3000 });
      else if (info.kind === "slider") {
        await el.focus({ timeout: 2000 });
        await page.keyboard.press("ArrowRight");
        await page.keyboard.press("ArrowRight");
      } else if (info.kind === "number") {
        await el.press("ArrowUp", { timeout: 2000 });
      } else if (info.kind === "drag") {
        const next = page.locator(`[data-glv-ctl="${i + 1}"][draggable=true]`).first();
        if (await next.isVisible().catch(() => false)) await el.dragTo(next, { timeout: 5000 });
        else await el.hover({ timeout: 2000 });
      } else await el.click({ timeout: 3000 });
    } catch (e) {
      out.notes.push(`"${info.label}" could not be used: ${(e as Error).message.split("\n")[0].slice(0, 120)}`);
      continue;
    }
    await page.waitForTimeout(700);
    out.tried.push(`${info.label} (${info.kind})`);
    const fresh = pageErrors.slice(errs).find((m) => !seen.has(m));
    if (fresh && !out.broke) {
      // A second press must give the same error (an ad script's error at that moment is not the control's).
      const again = pageErrors.length;
      if (info.kind === "button" || info.kind === "switch") await el.click({ timeout: 3000 }).catch(() => {});
      else if (info.kind === "list" && info.options > 1) await el.selectOption({ index: info.selected === 1 ? 1 : 0 }, { timeout: 3000 }).catch(() => {});
      await page.waitForTimeout(700);
      const repeat = pageErrors.slice(again).some((m) => m === fresh || m.split(":")[0] === fresh.split(":")[0]);
      if (repeat || (info.kind !== "button" && info.kind !== "switch" && info.kind !== "list")) out.broke = `"${info.label}" caused a page error${repeat ? " (twice, on two presses)" : ""}: ${fresh.slice(0, 160)}`;
      else out.notes.push(`an error appeared once after "${info.label}" but not on a second press: ${fresh.slice(0, 100)}`);
    }
    for (const m of pageErrors) seen.add(m);
    const blank = (await page.evaluate(() => (document.body?.innerText ?? "").trim().length).catch(() => 1)) === 0;
    if (blank && !out.broke) out.broke = `"${info.label}" left the page blank`;
    if (page.url().split("#")[0] !== start.split("#")[0]) {
      out.notes.push(`"${info.label}" opened another page (${page.url()}); the test went back`);
      await page.goBack({ waitUntil: "domcontentloaded", timeout: 20_000 }).catch(() => {});
      break;
    }
  }
  if (total > 25) out.notes.push(`${total - 25} more controls were not tried (25 per page)`);
  return out;
}

/** Text that appears in a live region (aria-live, role=status or alert), kept as it is announced. */
const LIVE_WATCH_JS = `(function () {
  if (window.__glvLive) return;
  window.__glvLive = [];
  function take(el) {
    var live = el.closest && el.closest("[aria-live]:not([aria-live=off]), [role=status], [role=alert], [role=log], output");
    if (!live) return;
    var t = (live.innerText || "").replace(/\\s+/g, " ").trim();
    if (t && t.length < 300 && window.__glvLive.indexOf(t) < 0) window.__glvLive.push(t);
  }
  new MutationObserver(function (ms) {
    ms.forEach(function (m) { var n = m.target.nodeType === 1 ? m.target : m.target.parentElement; if (n) take(n); });
  }).observe(document.body, { subtree: true, childList: true, characterData: true });
})()`;

/** What has keyboard focus now: the file picker, a button that opens it, the main button, a result, or something else. */
const FOCUS_JS = `(function () {
  var el = document.activeElement;
  if (!el || el === document.body) return { kind: "none", text: "" };
  var t = ((el.innerText || el.value || el.getAttribute("aria-label") || el.getAttribute("title") || "") + "").replace(/\\s+/g, " ").trim().slice(0, 60);
  if (el.matches("input[type=file]")) return { kind: "picker", text: t || "the file picker" };
  if (el.hasAttribute("data-glv-main") || (el.closest && el.closest("[data-glv-main]"))) return { kind: "main", text: t };
  var hint = (t + " " + (el.className || "") + " " + (el.id || "")).toLowerCase();
  if (/browse|choose|select (pdf |image )?files?|add files?|upload|drop|dropzone|file-?input|picker/.test(hint)) return { kind: "picker", text: t || "the drop area" };
  return { kind: "other", text: t };
})()`;

/** Whether a keyboard can reach the file picker at all: the input itself takes focus, or a button around it does. */
const PICKER_REACH_JS = `(function () {
  var f = document.querySelector("input[type=file]");
  if (!f) return "none";
  var s = getComputedStyle(f);
  if (s.display !== "none" && s.visibility !== "hidden" && f.tabIndex >= 0 && !f.disabled) return "input";
  var FOCUS = "button, [role=button], a[href], [tabindex]:not([tabindex='-1'])";
  var WORDS = /browse|choose|select|upload|add|file|drop/i;
  var boxes = [];
  var lab = f.closest("label") || (f.id && document.querySelector('label[for="' + f.id + '"]'));
  if (lab) boxes.push(lab);
  for (var p = f.parentElement, up = 0; p && up < 3 && p !== document.body; up++, p = p.parentElement) boxes.push(p);
  for (var i = 0; i < boxes.length; i++) {
    var b = boxes[i];
    if (b.matches(FOCUS)) return "button";
    var inner = b.querySelectorAll(FOCUS);
    for (var j = 0; j < inner.length; j++) {
      var t = ((inner[j].innerText || inner[j].getAttribute("aria-label") || "") + " " + (inner[j].className || "")).trim();
      if (WORDS.test(t)) return "button";
    }
  }
  return "unreachable";
})()`;

export interface KeyboardToolReport {
  /** "input", "button" (something around it takes focus), "unreachable" (nothing around it can), "none" (no file input). */
  pickerReach?: string;
  /** Buttons or drop areas that looked like the file picker and were tried with Enter and Space. */
  pickerTried?: number;
  /** The main button was greyed out when the keyboard looked for it (a greyed-out button cannot take focus). */
  buttonDisabled?: boolean;
  reachedPicker: boolean;
  reachedButton: boolean;
  announced: string;
  resultShown: boolean;
  tabs: number;
  notes: string[];
}

/**
 * Uses the tool with the keyboard only: Tab from the top of the page to the file picker (or the
 * button that opens it), Enter or Space opens it and the files are given, Tab on to the main button,
 * Enter presses it, then the page is watched for the result being announced (a live region) and for
 * a result to save.
 */
export async function keyboardTool(page: Page, paths: string[]): Promise<KeyboardToolReport> {
  const rep: KeyboardToolReport = { reachedPicker: false, reachedButton: false, announced: "", resultShown: false, tabs: 0, notes: [] };
  await page.evaluate(LIVE_WATCH_JS).catch(() => {});
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur?.();
    window.scrollTo(0, 0);
  }).catch(() => {});
  let opened = false;
  const onChooser = (fc: FileChooser) => {
    opened = true;
    pickerFiles(paths).then((f) => fc.setFiles(f)).catch(() => {});
  };
  page.on("filechooser", onChooser);
  let downloaded = false;
  const onDownload = () => {
    downloaded = true;
  };
  page.on("download", onDownload);
  const tried = new Set<string>();
  try {
    rep.pickerReach = (await page.evaluate(PICKER_REACH_JS).catch(() => "none")) as string;
    for (let i = 0; i < 120 && !opened; i++) {
      await page.keyboard.press("Tab");
      rep.tabs++;
      const f = (await page.evaluate(FOCUS_JS).catch(() => ({ kind: "none", text: "" }))) as { kind: string; text: string };
      if (f.kind !== "picker" || tried.has(f.text)) continue;
      tried.add(f.text);
      for (const key of ["Enter", "Space"]) {
        await page.keyboard.press(key);
        await page.waitForTimeout(1200);
        if (opened) break;
      }
      if (!opened) rep.notes.push(`Enter and Space on "${f.text}" did not open the file picker`);
    }
    rep.reachedPicker = opened;
    rep.pickerTried = tried.size;
    if (!opened) return rep;
    await page.waitForTimeout(3000);
    const main = await mainButton(page);
    if (!main) {
      rep.notes.push("no main button was found after the files were added");
      return rep;
    }
    if (main.disabled) {
      rep.buttonDisabled = true;
      rep.notes.push(`the "${main.text}" button is greyed out after the files were added (it wants something more first, such as a page chosen)`);
      return rep;
    }
    for (let i = 0; i < 150; i++) {
      await page.keyboard.press("Tab");
      rep.tabs++;
      const f = (await page.evaluate(FOCUS_JS).catch(() => ({ kind: "none", text: "" }))) as { kind: string; text: string };
      if (f.kind === "main") {
        rep.reachedButton = true;
        break;
      }
    }
    if (!rep.reachedButton) {
      rep.notes.push(`Tab never reached the "${main.text}" button`);
      return rep;
    }
    const before = ((await page.evaluate("window.__glvLive || []").catch(() => [])) as string[]).length;
    await page.keyboard.press("Enter");
    for (let waited = 0; waited < 45_000; waited += 1500) {
      await page.waitForTimeout(1500);
      const live = (await page.evaluate("window.__glvLive || []").catch(() => [])) as string[];
      if (live.length > before) rep.announced = live[live.length - 1];
      const link = await page
        .locator("a[download], a, button")
        .filter({ hasText: /^\s*(download|save)\b/i })
        .filter({ visible: true })
        .count()
        .catch(() => 0);
      if (downloaded || link > 0) {
        rep.resultShown = true;
        if (rep.announced || waited > 6000) break;
      }
    }
    return rep;
  } finally {
    page.off("filechooser", onChooser);
    page.off("download", onDownload);
  }
}

/**
 * Round 11 (Lucky B12): Chromium does not show a file's bytes in the network log when a page sends a
 * File or Blob (an upload), so the page's own send calls are watched instead: fetch, XMLHttpRequest,
 * sendBeacon and a form sent with its file picker. Each File, Blob or raw-bytes body is reported with
 * where it went and its size, to __glvFileSent (a binding the runner adds).
 */
export const FILE_SEND_JS = `(function () {
  if (window.__glvFileWatch) return;
  window.__glvFileWatch = true;
  function abs(u) { try { return new URL(String(u), location.href).href; } catch (e) { return String(u); } }
  function report(url, how, body) {
    try {
      var found = [];
      if (typeof Blob !== "undefined" && body instanceof Blob) found.push({ size: body.size, name: body.name || "" });
      else if (typeof FormData !== "undefined" && body instanceof FormData) body.forEach(function (v) { if (typeof Blob !== "undefined" && v instanceof Blob) found.push({ size: v.size, name: v.name || "" }); });
      else if (body && (body instanceof ArrayBuffer || ArrayBuffer.isView(body))) found.push({ size: body.byteLength, name: "" });
      for (var i = 0; i < found.length; i++) if (found[i].size > 0 && typeof window.__glvFileSent === "function") window.__glvFileSent({ url: abs(url), how: how, size: found[i].size, name: found[i].name });
    } catch (e) {}
  }
  var of = window.fetch;
  if (of) window.fetch = function (input, init) {
    try {
      var m = String((init && init.method) || (input && input.method) || "GET").toUpperCase();
      if (init && init.body && m !== "GET" && m !== "HEAD") report(typeof input === "string" ? input : (input && input.url) || input, m, init.body);
    } catch (e) {}
    return of.apply(this, arguments);
  };
  var oo = XMLHttpRequest.prototype.open, os = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (m, u) { this.__glvTo = [String(m).toUpperCase(), u]; return oo.apply(this, arguments); };
  XMLHttpRequest.prototype.send = function (b) { if (b && this.__glvTo) report(this.__glvTo[1], this.__glvTo[0], b); return os.apply(this, arguments); };
  if (navigator.sendBeacon) { var ob = navigator.sendBeacon.bind(navigator); navigator.sendBeacon = function (u, b) { if (b) report(u, "BEACON", b); return ob(u, b); }; }
  document.addEventListener("submit", function (e) {
    var f = e.target;
    if (!f || !f.querySelectorAll || String(f.method || "get").toLowerCase() === "get") return;
    var ins = f.querySelectorAll("input[type=file]");
    for (var i = 0; i < ins.length; i++) for (var j = 0; j < (ins[i].files || []).length; j++) report(f.action || location.href, "FORM", ins[i].files[j]);
  }, true);
})()`;

/** Whether a reported send carried one of the files the test added (the same size), or only file-like data. Pure. */
export function fileSendKind(size: number, uploadedSizes: number[]): "file" | "data" | undefined {
  if (uploadedSizes.includes(size)) return "file";
  return size >= 10_000 ? "data" : undefined;
}
