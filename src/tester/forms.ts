import type { Locator, Page } from "playwright";
import { TRAP_JS } from "../agents/web/traps.js";

/*
 * Round 10 (Lucky: "Form tests are still invalid. The tool never chooses the required Budget
 * dropdown, so the form always stops there. Learn each form's fields (name, email with Verify,
 * phone, service or budget dropdown, message, terms checkbox). Fill every required field with valid
 * test data, change only the field under test, and read that field's message. If the message
 * belongs to a different field, do not pass the test.")
 *
 * FORM_JS reads one form the way a tester looks at it: every field a visitor can use (not hidden
 * honeypots or code boxes), its label, whether it is required, what the browser and the site say
 * about it (the red text under it, aria-invalid), and the form's own banner. fillForm() then fills
 * every field with valid test data, except the ones the case changes on purpose.
 */

/** One field of a form, as the page has it. */
export interface RawField {
  /** Its mark in the page (data-glv-f), for this page load. */
  i: number;
  key: string;
  tag: string;
  type: string;
  name: string;
  id: string;
  label: string;
  placeholder: string;
  autocomplete: string;
  required: boolean;
  minlength: number;
  maxlength: number;
  pattern: string;
  min: string;
  max: string;
  options: { value: string; label: string; disabled: boolean }[];
  value: string;
  checked: boolean;
  /** A visitor can see and use it (a box styled away with its label shown counts). */
  shown: boolean;
  disabled: boolean;
  /** The browser's own check (required, type, pattern, min and max). */
  valid: boolean;
  /** The browser's message for it ("Please fill out this field."). */
  msg: string;
  /** The site marked it as wrong (aria-invalid, an "invalid" class). */
  marked: boolean;
  /** The site's own words for it: the red text under it, or the message it points to. */
  own: string;
}

export interface FormState {
  found: boolean;
  /** The form has novalidate: the site checks the fields with its own script, not the browser. */
  novalidate: boolean;
  fields: RawField[];
  /** What the form says as a whole ("Please check the highlighted fields."). */
  banners: string[];
}

export type FormFieldKind =
  | "name"
  | "first-name"
  | "last-name"
  | "email"
  | "phone"
  | "message"
  | "company"
  | "subject"
  | "select"
  | "checkbox"
  | "radio"
  | "date"
  | "time"
  | "datetime"
  | "number"
  | "url"
  | "city"
  | "zip"
  | "address"
  | "password"
  | "file"
  | "text";

/** What the test filled, field by field, and what it could not fill. */
export interface FillReport {
  filled: { label: string; kind: FormFieldKind; said: string }[];
  /** Required fields still refused after filling (not the field under test). */
  unfilled: { label: string; kind: FormFieldKind; why: string }[];
  /** The fields the case changed on purpose (left empty or a wrong value). */
  changed: { label: string; kind: FormFieldKind; said: string }[];
  /** Practice-site run (Sauce Demo checkout): typing in one field changed another. One line each. */
  crosstalk?: string[];
  /** Round 11 (C3): fields that lost what was typed, and were typed again key by key. One line each. */
  retyped?: string[];
}

/** Reads the form (and marks it data-glv-form, its fields data-glv-f). Argument: a selector for the form or something in it. */
export const FORM_JS = `(function (sel) {
  var isTrap = ${TRAP_JS};
  function shown(el) { if (!el) return false; var r = el.getBoundingClientRect(); var s = getComputedStyle(el); return r.width > 1 && r.height > 1 && s.visibility !== "hidden" && s.display !== "none" && Number(s.opacity) > 0.05; }
  function clean(t) { return String(t || "").replace(/\\s+/g, " ").trim(); }
  function errorish(el) { return /error|invalid|danger|warning|alert/i.test((el.className && el.className.baseVal !== undefined ? el.className.baseVal : el.className) || "") || el.getAttribute("role") === "alert"; }
  var form = null;
  if (sel) { try { form = document.querySelector(sel); } catch (e) { form = null; } }
  if (form && form.tagName !== "FORM") form = form.closest("form") || form.querySelector("form") || form;
  if (!form) form = document.querySelector("[data-glv-form]");
  if (!form) {
    var all = Array.prototype.slice.call(document.querySelectorAll("form")).filter(function (f) { return shown(f) && f.querySelector("textarea, input[type=email]") && !f.querySelector("input[type=password]"); });
    form = all[0] || null;
  }
  if (!form) return { found: false, novalidate: false, fields: [], banners: [] };
  var old = document.querySelectorAll("[data-glv-form]");
  for (var o = 0; o < old.length; o++) if (old[o] !== form) old[o].removeAttribute("data-glv-form");
  form.setAttribute("data-glv-form", "1");
  var els = form.querySelectorAll("input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=reset]):not([type=image]), select, textarea");
  var fields = [], used = [];
  for (var i = 0; i < els.length && fields.length < 40; i++) {
    var el = els[i];
    el.setAttribute("data-glv-f", String(i));
    var type = (el.getAttribute("type") || el.tagName).toLowerCase();
    if (el.tagName === "SELECT") type = "select";
    if (el.tagName === "TEXTAREA") type = "textarea";
    var lab = el.labels && el.labels[0];
    var label = "";
    if (lab) {
      var lt = lab.innerText || "";
      if (el.tagName === "SELECT" && el.innerText) lt = lt.replace(el.innerText, "");
      label = clean(lt.split("\\n").filter(function (x) { return clean(x); })[0] || "");
    }
    if (!label && el.getAttribute("aria-labelledby")) { var lb = document.getElementById(el.getAttribute("aria-labelledby").split(/\\s+/)[0]); if (lb) label = clean(lb.innerText); }
    label = label || clean(el.getAttribute("aria-label")) || clean(el.getAttribute("placeholder")) || clean(el.name) || type;
    label = label.replace(/\\s*\\((required|optional)\\)\\s*$/i, "").replace(/\\s*\\*+\\s*$/, "").slice(0, 60);
    var vis = shown(el) || ((type === "checkbox" || type === "radio") && shown(lab));
    // Round 10: a honeypot (a box bots fill and people never see: off the page, or named "leave this
    // empty") is never a visitor's field. Filling it makes the site call the enquiry spam.
    var box = el.getBoundingClientRect();
    var trapWords = [el.name, el.id, el.className, el.getAttribute("aria-label"), el.getAttribute("placeholder"), label].join(" ");
    if (!el.required && (box.right + scrollX <= 0 || box.bottom + scrollY <= 0 || /(^|[\s_-])(hp|honeypot|honey)([\s_-]|$)|leave (this )?(field )?(empty|blank)|do not fill|don.t fill|bot[\s_-]?(field|trap|check)/i.test(trapWords))) vis = false;
    // Round 11 (Lucky C2): aria-hidden on the field or its box, a honeypot class on its label or
    // wrapper, off-screen, display:none, tabindex="-1".
    if (isTrap(el)) vis = false;
    // The site's own words: the message the field points to, or the red text next to it.
    var own = [];
    var ids = ((el.getAttribute("aria-errormessage") || "") + " " + (el.getAttribute("aria-describedby") || "")).split(/\\s+/).filter(Boolean);
    for (var b = 0; b < ids.length; b++) {
      var m = document.getElementById(ids[b]);
      var mt = m && clean(m.innerText);
      if (mt && mt.length < 220 && shown(m) && (errorish(m) || el.getAttribute("aria-invalid") === "true")) { own.push(mt); used.push(m); }
    }
    if (!own.length) {
      var w = el.parentElement;
      for (var up = 0; up < 3 && w && w !== form; up++, w = w.parentElement) {
        if (w.querySelectorAll("input:not([type=hidden]), select, textarea").length > (type === "radio" ? 8 : 1)) break;
        var errs = w.querySelectorAll(".error, .errors, .invalid-feedback, .field-error, .help-block, .form-error, [class*=error i], [class*=invalid i], [role=alert]");
        for (var c = 0; c < errs.length; c++) {
          var et = clean(errs[c].innerText);
          if (et && et.length < 220 && shown(errs[c]) && !errs[c].querySelector("input, select, textarea") && errs[c] !== el) { own.push(et); used.push(errs[c]); }
        }
        if (own.length) break;
      }
    }
    var opts = [];
    if (el.tagName === "SELECT") for (var k = 0; k < el.options.length && opts.length < 12; k++) opts.push({ value: el.options[k].value, label: clean(el.options[k].text).slice(0, 60), disabled: !!el.options[k].disabled });
    fields.push({
      i: i, key: el.name || el.id || ("field" + i), tag: el.tagName.toLowerCase(), type: type, name: el.name || "", id: el.id || "", label: label,
      placeholder: clean(el.getAttribute("placeholder")).slice(0, 60), autocomplete: el.getAttribute("autocomplete") || "",
      required: !!el.required || el.getAttribute("aria-required") === "true",
      minlength: Number(el.getAttribute("minlength") || 0), maxlength: Number(el.getAttribute("maxlength") || 0),
      pattern: el.getAttribute("pattern") || "", min: el.getAttribute("min") || "", max: el.getAttribute("max") || "",
      options: opts, value: type === "checkbox" || type === "radio" ? (el.checked ? "on" : "") : String(el.value || "").slice(0, 200), checked: !!el.checked,
      shown: vis, disabled: !!el.disabled || !!el.readOnly,
      valid: el.validity ? el.validity.valid : true, msg: el.validationMessage || "",
      marked: el.getAttribute("aria-invalid") === "true" || /(^|\\s)(is-invalid|invalid|has-error|error|input-error|field-error)(\\s|$)/i.test(typeof el.className === "string" ? el.className : ""),
      own: own.filter(function (x, n) { return own.indexOf(x) === n; }).join(" ").slice(0, 300)
    });
  }
  // The form's own banner: inside the form, or just around it (not a field's own message).
  var banners = [];
  var roots = [form];
  if (form.parentElement && form.parentElement !== document.body) roots.push(form.parentElement);
  for (var r = 0; r < roots.length; r++) {
    var list = roots[r].querySelectorAll("[role=alert], [role=status], [aria-live], .alert, .notice, .toast, [class*=status i], [class*=error i], [class*=success i], [class*=message i], [class*=feedback i], [class*=response i]");
    for (var n = 0; n < list.length && banners.length < 6; n++) {
      var bn = list[n];
      if (used.indexOf(bn) >= 0 || bn.querySelector("input, select, textarea, button") || !shown(bn)) continue;
      if (r > 0 && form.contains(bn)) continue;
      var bt = clean(bn.innerText);
      var inUsed = false;
      for (var u = 0; u < used.length; u++) if (used[u].contains(bn) || bn.contains(used[u])) inUsed = true;
      if (inUsed || !bt || bt.length < 3 || bt.length > 300 || banners.indexOf(bt) >= 0) continue;
      banners.push(bt);
    }
  }
  return { found: true, novalidate: !!form.noValidate, fields: fields, banners: banners };
})`;

/** What kind of field this is, from its type, name, label and autocomplete. Pure. */
export function fieldKind(f: Pick<RawField, "type" | "name" | "id" | "label" | "placeholder" | "autocomplete">): FormFieldKind {
  const t = f.type.toLowerCase();
  const words = `${f.name} ${f.id} ${f.label} ${f.placeholder} ${f.autocomplete}`.toLowerCase();
  if (t === "checkbox") return "checkbox";
  if (t === "radio") return "radio";
  if (t === "select" || t === "select-one" || t === "select-multiple") return "select";
  if (t === "file") return "file";
  if (t === "password") return "password";
  if (t === "email" || /e-?mail/.test(words)) return "email";
  if (t === "tel" || /phone|mobile|whats ?app|\btel\b|contact number/.test(words)) return "phone";
  if (t === "date") return "date";
  if (t === "time") return "time";
  if (t === "datetime-local") return "datetime";
  if (t === "number" || t === "range") return "number";
  if (t === "url" || /\b(website|url|homepage|site)\b/.test(words)) return "url";
  if (t === "textarea" || /message|comment|enquir|inquir|details|brief|describe|question|requirement|project/.test(words)) return "message";
  if (/first.?name|given.?name|fname/.test(words)) return "first-name";
  if (/last.?name|surname|family.?name|lname/.test(words)) return "last-name";
  if (/company|business|organi[sz]ation|firm|brand/.test(words)) return "company";
  if (/subject|topic|title/.test(words)) return "subject";
  if (/\bcity\b|town/.test(words)) return "city";
  if (/zip|postal|post ?code|pin ?code|pincode/.test(words)) return "zip";
  if (/address|street/.test(words)) return "address";
  if (/name/.test(words)) return "name";
  return "text";
}

/** Plain words for a field kind, for the case titles. */
export const KIND_WORDS: Record<FormFieldKind, string> = {
  name: "name",
  "first-name": "first name",
  "last-name": "last name",
  email: "email",
  phone: "phone",
  message: "message",
  company: "company",
  subject: "subject",
  select: "drop-down list",
  checkbox: "tick box",
  radio: "choice",
  date: "date",
  time: "time",
  datetime: "date and time",
  number: "number",
  url: "web address",
  city: "city",
  zip: "postcode",
  address: "address",
  password: "password",
  file: "file",
  text: "text",
};

/** Does this field answer to the case's word ("name", "email", "budget", or the field's own name)? Pure. */
export function matchField(f: Pick<RawField, "key" | "name" | "id" | "label" | "type" | "placeholder" | "autocomplete">, target: string): boolean {
  const kind = fieldKind(f);
  const t = target.toLowerCase();
  if (t === "*") return true;
  if (t === kind) return true;
  if (t === "name" && (kind === "first-name" || kind === "name")) return true;
  return t === f.key.toLowerCase() || t === f.name.toLowerCase() || t === f.id.toLowerCase() || (t.length > 3 && f.label.toLowerCase().includes(t));
}

/** A date some days ahead, as YYYY-MM-DD (a weekday). */
function ahead(days: number): string {
  const d = new Date(Date.now() + days * 86_400_000);
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

export const TEST_PERSON = {
  name: "Rahul Mehta",
  first: "Rahul",
  last: "Mehta",
  company: "Mehta Traders",
  phone: "9876543210",
  message: "Hello, I would like to know more about your services and pricing for a new project. Please share the details and the next steps. Thank you.",
};

/** Valid values to try for a field, best first (the field's own rules decide which is kept). Pure. */
export function validValues(f: Pick<RawField, "type" | "name" | "id" | "label" | "placeholder" | "autocomplete" | "minlength" | "maxlength" | "min" | "max">, email: string): string[] {
  const kind = fieldKind(f);
  const fit = (v: string) => {
    let out = v;
    while (f.minlength && out.length < f.minlength) out += " Thank you.";
    return f.maxlength ? out.slice(0, f.maxlength) : out;
  };
  switch (kind) {
    case "name":
      return [TEST_PERSON.name, "Rahul"].map(fit);
    case "first-name":
      return [TEST_PERSON.first];
    case "last-name":
      return [TEST_PERSON.last];
    case "email":
      return [email];
    case "phone":
      return [TEST_PERSON.phone, "+919876543210", "+91 98765 43210", "+1 202 555 0143", "02071234567"];
    case "message":
      return [fit(TEST_PERSON.message)];
    case "company":
      return [TEST_PERSON.company];
    case "subject":
      return ["Project enquiry"];
    case "date": {
      const min = /^\d{4}-\d{2}-\d{2}$/.test(f.min) && f.min > ahead(14) ? f.min : ahead(14);
      return [min, ahead(21), ahead(3)];
    }
    case "time":
      return ["11:00", "15:00", f.min || "10:00"];
    case "datetime":
      return [`${ahead(14)}T11:00`];
    case "number": {
      const lo = Number(f.min);
      return [Number.isFinite(lo) && f.min !== "" ? String(Math.max(lo, 1)) : "1", f.min || "0"];
    }
    case "url":
      return ["https://example.com"];
    case "city":
      return ["Mumbai"];
    case "zip":
      return ["400001", "10001"];
    case "address":
      return ["12 MG Road"];
    default:
      return [fit("GLV test"), "Test"];
  }
}

/** The first real choice of a drop-down list (not "Choose…", not greyed out). Pure. */
export function firstChoice(options: RawField["options"]): { value: string; label: string } | undefined {
  const real = options.filter((o) => o.value !== "" && !o.disabled);
  return real.find((o) => !/^(-+|choose|select|pick|please)/i.test(o.label)) ?? real[0];
}

/** The site refused this field: it marked it, wrote under it, or (browser checks on) the browser refuses it. Pure. */
export function refused(f: Pick<RawField, "marked" | "own" | "valid" | "shown">, novalidate: boolean): boolean {
  return f.marked || Boolean(f.own) || (!f.valid && !novalidate && f.shown);
}

/** The field's message: the site's own words first, then the browser's. Pure. */
export function messageOf(f: Pick<RawField, "own" | "msg">): string {
  return (f.own || f.msg || "").trim();
}

/** Words of a form that waits for the email to be verified with a code (round 9 and 10). */
export const VERIFY_RE = /verif(y|ied|ication)|one.?time (code|password)|\botp\b|\d-digit code|confirm your e-?mail/i;

/** Item 15: the form says the code was accepted ("Email verified."): that is not a wait for a code. Pure. */
export function verifiedDone(text: string): boolean {
  return /\b(verified|confirmed)\b/i.test(text) && !/\b(not|unverified|please|needs?|must|before|until|enter|type)\b|\d-digit|\bcode\b/i.test(text);
}

/** A value as the report says it ("left empty", or the value in quotes). */
const said = (v: string) => (v === "" ? "left empty" : `"${v.length > 60 ? `${v.slice(0, 57)}...` : v}"`);

/**
 * Fills every field of the form a visitor can use with valid test data, except the fields in
 * `set` (by kind, name or label), which get that value ("" = left empty, not ticked, nothing chosen).
 * Hidden fields (honeypots, code boxes) are never touched. Returns what was filled and what the
 * form still refuses.
 */
export async function fillForm(page: Page, scope: string | undefined, o: { email: string; set?: Record<string, string> }): Promise<{ form?: Locator; report: FillReport }> {
  const report: FillReport = { filled: [], unfilled: [], changed: [] };
  let state = (await page.evaluate(`${FORM_JS}(${JSON.stringify(scope ?? "")})`).catch(() => undefined)) as FormState | undefined;
  if (!state?.found) throw new Error("Could not find the form on the page");
  const form = page.locator("[data-glv-form]").first();
  const set = o.set ?? {};
  const doneGroups = new Set<string>();
  const targetOf = (f: RawField) => Object.keys(set).find((t) => matchField(f, t));
  // What was typed into each text field, to see afterwards that it is still there.
  const typed = new Map<number, { label: string; value: string }>();
  for (const f of state.fields) {
    if (!f.shown || f.disabled) continue;
    const kind = fieldKind(f);
    if (kind === "password" || kind === "file") continue;
    const loc = form.locator(`[data-glv-f="${f.i}"]`).first();
    const target = targetOf(f);
    const value = target !== undefined ? set[target] : undefined;
    try {
      if (kind === "checkbox") {
        const want = value !== undefined ? value !== "" : f.required;
        if (want && !f.checked) await loc.check({ force: true, timeout: 5000 }).catch(() => loc.evaluate((el: HTMLInputElement) => el.click()));
        if (!want && f.checked && value !== undefined) await loc.uncheck({ force: true, timeout: 5000 }).catch(() => loc.evaluate((el: HTMLInputElement) => el.click()));
        if (value !== undefined) report.changed.push({ label: f.label, kind, said: want ? "ticked" : "not ticked" });
        else if (want) report.filled.push({ label: f.label, kind, said: "ticked" });
        continue;
      }
      if (kind === "radio") {
        const group = f.name || f.key;
        if (doneGroups.has(group)) continue;
        const groupFields = state.fields.filter((x) => (x.name || x.key) === group);
        doneGroups.add(group);
        if (groupFields.some((x) => x.checked) || !groupFields.some((x) => x.required)) continue;
        await loc.check({ force: true, timeout: 5000 }).catch(() => {});
        report.filled.push({ label: f.label, kind, said: "chosen" });
        continue;
      }
      if (kind === "select") {
        if (value !== undefined) {
          await loc.selectOption(value === "" ? { index: 0 } : { label: value }, { timeout: 5000 }).catch(() => loc.selectOption(value, { timeout: 5000 }));
          report.changed.push({ label: f.label, kind, said: value === "" ? "nothing chosen" : `"${value}" chosen` });
          continue;
        }
        const current = f.options.find((x) => x.value === f.value);
        if (f.value && current && !current.disabled && !/^(-+|choose|select|pick|please)/i.test(current.label)) continue;
        const pick = firstChoice(f.options);
        if (!pick) continue;
        await loc.selectOption(pick.value, { timeout: 5000 }).catch(() => loc.evaluate((el: HTMLSelectElement, v: string) => ((el.value = v), el.dispatchEvent(new Event("change", { bubbles: true }))), pick.value));
        report.filled.push({ label: f.label, kind, said: `"${pick.label}" chosen` });
        continue;
      }
      if (value !== undefined) {
        await loc.fill(value, { timeout: 5000 });
        typed.set(f.i, { label: f.label, value });
        report.changed.push({ label: f.label, kind, said: said(value) });
        continue;
      }
      // A field the page filled already (and accepts) is left as it is.
      if (f.value && f.valid && !f.marked) continue;
      // An optional field that is not a contact detail is left empty, as most visitors leave it.
      if (!f.required && !["name", "first-name", "last-name", "email", "phone", "message"].includes(kind)) continue;
      let kept = "";
      for (const v of validValues(f, o.email)) {
        await loc.fill(v, { timeout: 5000 });
        const ok = (await loc.evaluate((el: HTMLInputElement) => (el.validity ? el.validity.valid : true)).catch(() => true)) as boolean;
        kept = v;
        if (ok) break;
      }
      if (kept) typed.set(f.i, { label: f.label, value: kept });
      report.filled.push({ label: f.label, kind, said: kind === "message" ? `${kept.length} characters` : said(kept) });
    } catch (e) {
      report.unfilled.push({ label: f.label, kind, why: `could not be filled (${(e as Error).message.split("\n")[0].slice(0, 120)})` });
    }
  }
  // Blur the last field, so a site that checks fields as you leave them has its say.
  await page.keyboard.press("Tab").catch(() => {});
  await page.waitForTimeout(300);
  state = (await page.evaluate(`${FORM_JS}(${JSON.stringify(scope ?? "")})`).catch(() => undefined)) as FormState | undefined;
  // Round 11 (Lucky C3: send tests stopped at "Please fill out this field"): read each value back,
  // type again key by key where it did not stay, fill the list behind a custom dropdown, and open
  // custom dropdowns that still show "Select…". Then the form is read once more.
  if (state && (await finishFields(page, form, state, typed, report))) {
    state = (await page.evaluate(`${FORM_JS}(${JSON.stringify(scope ?? "")})`).catch(() => undefined)) as FormState | undefined;
  }
  for (const f of state?.fields ?? []) {
    if (!f.shown || f.disabled || targetOf(f) !== undefined) continue;
    const kind = fieldKind(f);
    if (f.required && !f.valid && !report.unfilled.some((u) => u.label === f.label)) report.unfilled.push({ label: f.label, kind, why: f.msg || "the browser still refuses it" });
  }
  // Practice-site run (Sauce Demo, problem_user): typing the last name changed the first name. A
  // field that now holds what was typed into another field was changed by that typing.
  const where = (() => {
    try {
      return new URL(page.url()).pathname;
    } catch {
      return "this page";
    }
  })();
  for (const f of state?.fields ?? []) {
    const mine = typed.get(f.i);
    if (!mine || f.value === mine.value) continue;
    const other = [...typed.entries()].find(([i, t]) => i !== f.i && t.value && (f.value === t.value || (t.value.length >= 3 && f.value.endsWith(t.value.slice(-3)) && !mine.value.endsWith(t.value.slice(-3)))));
    if (other) (report.crosstalk ??= []).push(`Typing in "${other[1].label}" changed "${mine.label}" on ${where}: it was "${mine.value.slice(0, 40)}" and now says "${f.value.slice(0, 40)}"`);
  }
  return { form, report };
}

/** Words a custom dropdown shows before anything is chosen. */
const PLACEHOLDER_CHOICE = /^\s*(-+|choose|select|pick|please|none selected|nothing selected)\b/i;

/**
 * Round 11 (Lucky C3): after the first fill, the fields a person would still have to fix by hand.
 *  1. Read-back: a text field that no longer holds what was typed (a site that only listens to real
 *     key presses) is typed again, key by key.
 *  2. A required list hidden behind a custom dropdown (select2, Choices.js, a theme's own) gets its
 *     first real choice, as picking it in the dropdown would.
 *  3. A custom dropdown (role=combobox, aria-haspopup=listbox) that still shows "Select…" or is
 *     marked required is opened and its first real option is picked.
 * True when anything was changed (the caller reads the form again).
 */
async function finishFields(page: Page, form: Locator, state: FormState, typed: Map<number, { label: string; value: string }>, report: FillReport): Promise<boolean> {
  let changed = false;
  for (const f of state.fields) {
    const mine = typed.get(f.i);
    if (!mine?.value || f.value || !f.shown || f.disabled) continue;
    const loc = form.locator(`[data-glv-f="${f.i}"]`).first();
    // A search box inside a custom dropdown empties itself on purpose: not a field that lost its value.
    if ((await loc.getAttribute("role").catch(() => null)) === "combobox") continue;
    await loc.click({ timeout: 3000 }).catch(() => {});
    await loc.fill("", { timeout: 3000 }).catch(() => {});
    await loc.pressSequentially(mine.value, { delay: 12, timeout: 20_000 }).catch(() => {});
    const now = await loc.inputValue({ timeout: 2000 }).catch(() => "");
    (report.retyped ??= []).push(`${mine.label}: ${now ? "typed again key by key (the first fill did not stay)" : "stays empty even when typed key by key"}`);
    changed = true;
  }
  for (const f of state.fields) {
    if (f.shown || f.disabled || !f.required || fieldKind(f) !== "select" || (f.value && f.valid)) continue;
    const pick = firstChoice(f.options);
    if (!pick) continue;
    const ok = await form
      .locator(`[data-glv-f="${f.i}"]`)
      .first()
      .evaluate((el, v) => {
        const s = el as HTMLSelectElement;
        s.value = v;
        s.dispatchEvent(new Event("input", { bubbles: true }));
        s.dispatchEvent(new Event("change", { bubbles: true }));
        const jq = (window as unknown as { jQuery?: (e: Element) => { trigger(n: string): void } }).jQuery;
        if (jq) jq(s).trigger("change");
        return s.value === v;
      }, pick.value)
      .catch(() => false);
    if (ok) {
      report.filled.push({ label: f.label, kind: "select", said: `"${pick.label}" chosen (the list behind the custom dropdown)` });
      changed = true;
    }
  }
  const combos = form.locator('[role=combobox]:not(select), [aria-haspopup=listbox]:not(select)').filter({ visible: true });
  const n = Math.min(await combos.count().catch(() => 0), 6);
  for (let k = 0; k < n; k++) {
    const c = combos.nth(k);
    const text = ((await c.innerText({ timeout: 1000 }).catch(() => "")) || (await c.inputValue({ timeout: 500 }).catch(() => "")) || (await c.getAttribute("placeholder").catch(() => "")) || "").trim();
    const required = (await c.getAttribute("aria-required").catch(() => null)) === "true";
    if (!(required && !text) && !PLACEHOLDER_CHOICE.test(text)) continue;
    // A search-as-you-type box (an address finder) is not a list to pick from.
    if ((await c.getAttribute("aria-autocomplete").catch(() => null)) === "both") continue;
    await c.click({ timeout: 3000 }).catch(() => {});
    await page.waitForTimeout(300);
    const options = page.locator("[role=option]:not([aria-disabled=true])").filter({ visible: true });
    const count = Math.min(await options.count().catch(() => 0), 30);
    let chose = "";
    for (let i = 0; i < count; i++) {
      const o = options.nth(i);
      const label = (await o.innerText({ timeout: 1000 }).catch(() => "")).trim();
      if (!label || PLACEHOLDER_CHOICE.test(label)) continue;
      await o.click({ timeout: 3000 }).catch(() => {});
      chose = label;
      break;
    }
    if (!chose) await page.keyboard.press("Escape").catch(() => {});
    else {
      const name = (await c.getAttribute("aria-label").catch(() => null)) ?? (text || "dropdown");
      report.filled.push({ label: name, kind: "select", said: `"${chose.slice(0, 40)}" chosen (custom dropdown)` });
      changed = true;
    }
  }
  return changed;
}

/** One line for the step: what was filled. Pure. */
export function fillNote(r: FillReport): string {
  const parts = r.filled.map((x) => (x.kind === "checkbox" || x.kind === "select" ? `${x.label} (${x.said})` : `${KIND_WORDS[x.kind] === "text" ? x.label : KIND_WORDS[x.kind]} ${x.said}`));
  const changed = r.changed.map((x) => `${KIND_WORDS[x.kind] === "text" || x.kind === "select" || x.kind === "checkbox" ? x.label : KIND_WORDS[x.kind]}: ${x.said}`);
  return [
    parts.length ? `filled ${parts.length} field${parts.length === 1 ? "" : "s"} with valid test data (${parts.join(", ")})` : "",
    changed.length ? `changed on purpose: ${changed.join(", ")}` : "",
    r.retyped?.length ? `read back: ${r.retyped.join(", ")}` : "",
    r.unfilled.length ? `could not fill: ${r.unfilled.map((u) => `${u.label} (${u.why})`).join(", ")}` : "",
  ]
    .filter(Boolean)
    .join("; ");
}

/** A case's result, as judge() returns it. */
interface FormVerdict {
  status: "passed" | "failed" | "blocked" | "skipped";
  actual: string;
}

const REFUSE_WORDS = /invalid|not (a )?valid|wrong|incorrect|error|required|must|please|enter|check|missing|too (short|long)|at least|isn't|is not|can't|cannot|unable/i;

/** The words to name a field in a sentence ("the Budget field", "the email field"). */
function fieldName(f: RawField): string {
  const kind = fieldKind(f);
  return KIND_WORDS[kind] === "text" || kind === "select" || kind === "checkbox" || kind === "radio" ? `"${f.label}"` : `${KIND_WORDS[kind]}`;
}

/**
 * Round 10: a check that the form refuses something (a field left empty, a wrong email...). It
 * passes only on the message of the field under test (the red text under it, or the browser's own
 * message for it). A message at another field means the test never reached the field it checks:
 * "Could not test", never "Passed". Undefined when the form could not be read (the caller decides).
 */
export function validationVerdict(targets: string[], d: { form?: FormState; filled?: FillReport }): FormVerdict | undefined {
  const form = d.form;
  if (!form?.found || !form.fields.length) return undefined;
  const whole = !targets.length || targets.includes("*");
  const isTarget = (f: RawField) => !whole && targets.some((t) => matchField(f, t));
  const bad = form.fields.filter((f) => f.shown && refused(f, form.novalidate));
  const banner = form.banners.find((b) => REFUSE_WORDS.test(b) && !VERIFY_RE.test(b));
  const also = (m: string) => (banner && !banner.includes(m) ? ` The form also said: "${banner.slice(0, 160)}".` : "");
  if (whole) {
    const real = bad.filter((f) => !VERIFY_RE.test(messageOf(f)));
    if (!real.length) return undefined;
    const list = real.slice(0, 4).map((f) => `${f.label}: "${messageOf(f).slice(0, 120)}"`);
    return { status: "passed", actual: `The form refused it and marked ${real.length} field${real.length === 1 ? "" : "s"}: ${list.join("; ")}${real.length > 4 ? `; and ${real.length - 4} more` : ""}.${also(messageOf(real[0]))}` };
  }
  const hit = bad.filter(isTarget);
  if (hit.length) {
    const m = messageOf(hit[0]);
    return { status: "passed", actual: `The form refused it at the ${fieldName(hit[0])} field: "${m.slice(0, 160)}".${also(m)}` };
  }
  const changed = d.filled?.changed.map((c) => `${KIND_WORDS[c.kind] === "text" || c.kind === "select" || c.kind === "checkbox" ? `"${c.label}"` : KIND_WORDS[c.kind]} ${c.said}`).join(", ") || targets.join(", ");
  const other = bad.filter((f) => !isTarget(f));
  if (other.length) {
    const o = other[0];
    const m = messageOf(o);
    const verify = VERIFY_RE.test(m) || form.banners.some((b) => VERIFY_RE.test(b));
    if (verify && other.every((f) => VERIFY_RE.test(messageOf(f)) || fieldKind(f) === "email"))
      return {
        status: "blocked",
        actual: `Needs manual check: the form showed no message for the field under test (${changed}). It stopped at the email verification instead ("${(form.banners.find((b) => VERIFY_RE.test(b)) ?? m).slice(0, 160)}"), so whether the site refuses it after verification could not be seen. Check by hand, or on a test copy with the test mailbox on.`,
      };
    const unfilled = d.filled?.unfilled.find((u) => u.label === o.label);
    return {
      status: "blocked",
      actual: `Could not test: the form stopped at the ${fieldName(o)} field ("${m.slice(0, 140)}"), not at the field under test (${changed}), so that check was never reached.${unfilled ? ` The test could not fill the ${fieldName(o)} field: ${unfilled.why}.` : ""} A message at another field is not a pass.`,
    };
  }
  return undefined;
}

/**
 * Round 10 (positive and equivalence tests): the value in the field under test is valid, so the
 * field must show no message. A message at that field is a failure; no message there is a pass
 * (another field stopping the form, such as an email code, does not matter here).
 */
export function acceptVerdict(targets: string[], d: { form?: FormState; filled?: FillReport }): FormVerdict | undefined {
  const form = d.form;
  if (!form?.found || !form.fields.length) return undefined;
  const mine = form.fields.filter((f) => f.shown && targets.some((t) => matchField(f, t)));
  if (!mine.length) return { status: "blocked", actual: `Could not test: the field under test (${targets.join(", ")}) was not found in the form.` };
  const hit = mine.find((f) => refused(f, form.novalidate) && !VERIFY_RE.test(messageOf(f)));
  if (hit) return { status: "failed", actual: `The form refused a valid value at the ${fieldName(hit)} field: "${messageOf(hit).slice(0, 160)}" (value "${String(hit.value ?? "").slice(0, 60)}").` };
  return { status: "passed", actual: `The ${fieldName(mine[0])} field accepted "${String(mine[0].value ?? "").slice(0, 60)}" with no message.` };
}

/**
 * Round 10: a case that needs the form to go out (send, spam filter, no connection, server error,
 * double press, refresh...). When the form refused the test's valid details, it never tried to send:
 * "Could not test" with the field and its message. Waiting for an email code is said as such.
 */
export function sendGate(d: { form?: FormState; filled?: FillReport }, formSent: boolean): FormVerdict | undefined {
  const form = d.form;
  if (!form?.found) return undefined;
  const bad = form.fields.filter((f) => f.shown && refused(f, form.novalidate));
  const vBanner = form.banners.find((b) => VERIFY_RE.test(b) && !verifiedDone(b));
  const vField = bad.find((f) => VERIFY_RE.test(messageOf(f)));
  if (vField || (vBanner && !formSent)) {
    return {
      status: "blocked",
      actual: `Could not test (email verification needed): the form says "${(vBanner ?? messageOf(vField as RawField)).slice(0, 200)}". It sends a code to the email address before it can be sent, so on a live site the test stops here. Turn on the test mailbox for a test copy (the test then reads the code and types it in), or check this by hand.`,
    };
  }
  if (!bad.length || formSent) return undefined;
  const o = bad[0];
  const unfilled = d.filled?.unfilled.find((u) => u.label === o.label);
  return {
    status: "blocked",
    actual: `Could not test: the form did not accept the test's details at the ${fieldName(o)} field ("${messageOf(o).slice(0, 140)}")${unfilled ? `: the test could not fill it (${unfilled.why})` : ""}, so it never tried to send.${bad.length > 1 ? ` Other fields marked: ${bad.slice(1, 4).map((f) => f.label).join(", ")}.` : ""}`,
  };
}

/**
 * An open pop-up that holds none of the "keep" selectors (the form under test): its close button is
 * marked data-glv-kb-close. "" when there is none, "?words" when it has no close button. Call it as
 * `(${CLOSE_DIALOG_JS})(["[data-glv-form]"])`.
 */
export const CLOSE_DIALOG_JS = `(function (keep) {
  function shown(el) { var r = el.getBoundingClientRect(); var s = getComputedStyle(el); return r.width > 1 && r.height > 1 && s.visibility !== "hidden" && s.display !== "none"; }
  function words(d) { return (d.innerText || d.getAttribute("aria-label") || "pop-up").replace(/\\s+/g, " ").trim().slice(0, 60); }
  var held = [];
  (keep || []).forEach(function (k) { try { var x = document.querySelector(k); if (x) held.push(x); } catch (e) {} });
  // A cookie banner is not in the way (the cookie tasks handle it), nor a box that holds what the task needs.
  var ds = Array.prototype.slice.call(document.querySelectorAll("[role=dialog], [role=alertdialog], [aria-modal=true], dialog[open]")).filter(shown).filter(function (d) {
    var w = ((d.getAttribute("aria-label") || "") + " " + (d.innerText || "").slice(0, 400)).toLowerCase();
    return !held.some(function (x) { return d.contains(x); }) && !d.closest("[data-glv-banner]") && !/cookie|consent|gdpr/.test(w);
  });
  if (!ds.length) return "";
  for (var k = ds.length - 1; k >= 0; k--) {
    var bs = ds[k].querySelectorAll("button, [role=button], a");
    for (var i = 0; i < bs.length; i++) {
      var t = (bs[i].innerText || "").replace(/\\s+/g, " ").trim();
      var l = bs[i].getAttribute("aria-label") || bs[i].getAttribute("title") || "";
      if (shown(bs[i]) && (/^(close|dismiss|got it|no,? thanks|not now|skip|maybe later|continue|ok|okay|×|✕|x)$/i.test(t) || /close|dismiss/i.test(l))) { bs[i].setAttribute("data-glv-kb-close", "1"); return words(ds[k]); }
    }
  }
  return "?" + words(ds[ds.length - 1]);
})`;

/** Where the keyboard focus is now: the form field (data-glv-f), the send button, whether it was here before, and the pop-up that holds it (not the form's own). */
const FOCUS_JS = `(function () {
  var a = document.activeElement;
  if (!a || a === document.body) return null;
  var seen = a.hasAttribute("data-glv-kb-n");
  a.setAttribute("data-glv-kb-n", "1");
  var form = document.querySelector("[data-glv-form]");
  var dlg = a.closest("[role=dialog], [role=alertdialog], [aria-modal=true], dialog");
  var trapped = dlg && !(form && dlg.contains(form)) ? (dlg.innerText || dlg.getAttribute("aria-label") || "pop-up").replace(/\\s+/g, " ").trim().slice(0, 60) : "";
  // Round 12 (Lucky 12): a custom dropdown's button ("Not sure ▾") in the form.
  var combo = "";
  if (!a.hasAttribute("data-glv-f") && form && form.contains(a) && a.matches("[role=combobox], [aria-haspopup=listbox], [aria-haspopup=true], [aria-haspopup=menu]") && a.tagName !== "INPUT" && a.tagName !== "SELECT") {
    var prev = document.querySelector("[data-glv-kb-combo]");
    if (prev) prev.removeAttribute("data-glv-kb-combo");
    a.setAttribute("data-glv-kb-combo", "1");
    combo = (a.getAttribute("aria-label") || a.innerText || a.getAttribute("title") || "dropdown").replace(/\\s+/g, " ").trim().slice(0, 50);
  }
  return { f: a.getAttribute("data-glv-f"), send: a.hasAttribute("data-glv-kb-send"), seen: seen, trapped: trapped, combo: combo };
})()`;

/**
 * Round 12 (Lucky 12: "The keyboard-only task could not drive the custom 'Not sure' dropdown. Open
 * the list and choose an option"): with the dropdown's button focused, opens its list with the arrow
 * key (then Enter or Space, unless the button would send the form), moves to the next option and
 * picks it with Enter. True when what the button shows changed.
 */
async function keyboardPick(page: Page): Promise<boolean> {
  const btn = page.locator("[data-glv-kb-combo]").first();
  const shown = async () => ((await btn.innerText({ timeout: 1000 }).catch(() => "")) || (await btn.getAttribute("aria-label").catch(() => "")) || "").trim();
  const before = await shown();
  const sends = (await btn.evaluate((el) => el.tagName === "BUTTON" && !el.getAttribute("type")).catch(() => true)) as boolean;
  const listOpen = async () => (await page.locator("[role=option]:not([aria-disabled=true]), [role=menuitem], [role=menuitemradio]").filter({ visible: true }).count().catch(() => 0)) > 0;
  for (const key of sends ? ["ArrowDown", "Alt+ArrowDown"] : ["ArrowDown", "Enter", "Space"]) {
    await page.keyboard.press(key);
    await page.waitForTimeout(300);
    if (await listOpen()) break;
  }
  if (!(await listOpen())) return false;
  // The focused (or first) option is often the placeholder: move one down, then pick it.
  await page.keyboard.press("ArrowDown");
  await page.waitForTimeout(150);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(300);
  if (await listOpen()) await page.keyboard.press("Escape").catch(() => {});
  const after = await shown();
  return Boolean(after) && after !== before;
}

/**
 * Closes a pop-up that covers the page and holds none of `keep`: Escape first, as a keyboard user
 * would, then its own close button ("Dismiss", "Close", ×). A pop-up with no such button is left
 * alone unless `any` (then only Escape is tried). Returns the words of a pop-up still open, else "".
 */
export async function closePopup(page: Page, keep: string[], any = false): Promise<string> {
  const look = async () => ((await page.evaluate(`(${CLOSE_DIALOG_JS})(${JSON.stringify(keep)})`).catch(() => "")) as string);
  for (let i = 0; i < 2; i++) {
    const open = await look();
    if (!open || (!any && open.startsWith("?"))) return open;
    await page.keyboard.press("Escape");
    await page.waitForTimeout(500);
    const still = await look();
    if (!still) return "";
    if (!still.startsWith("?")) await page.locator("[data-glv-kb-close]").first().click({ timeout: 3000 }).catch(() => {});
    await page.waitForTimeout(600);
  }
  return look();
}

/** What the keyboard-only journey saw (round 10, Part 3 C). */
export interface KeyboardReport {
  /** The fields Tab reached, in the order it reached them. */
  reached: string[];
  /** Fields a visitor can see that Tab never reached. */
  missed: string[];
  /** Fields that had focus, where typing (or the arrow keys, or Space) changed nothing. */
  untyped: string[];
  /** Tab reached the form's send button. */
  send: boolean;
  /** The form has a send button. */
  hasSend: boolean;
  /** The send button was still greyed out at the end (browsers never give a disabled button focus). */
  sendDisabled?: boolean;
  presses: number;
}

/**
 * Round 10, Part 3 C (Lucky: "keyboard-only task journeys"): fills a form the way someone who cannot
 * use a mouse does. Tab from the top of the page; when a field gets focus, type a valid value into it
 * (a drop-down gets the arrow key, a box Space); stop when Tab reaches the send button, which is not
 * pressed. A radio group is one Tab stop. A file box is left out (it opens a window).
 */
export async function keyboardForm(page: Page, scope: string | undefined, email: string, maxPresses = 250): Promise<KeyboardReport> {
  const state = (await page.evaluate(`${FORM_JS}(${JSON.stringify(scope ?? "")})`).catch(() => undefined)) as FormState | undefined;
  if (!state?.found) throw new Error("Could not find the form on the page");
  const fields = state.fields.filter((f) => f.shown && !f.disabled && f.type !== "file");
  if (!fields.length) throw new Error("Could not find a field a visitor can use in the form");
  const hasSend = (await page
    .evaluate(
      `(function () {
        var f = document.querySelector("[data-glv-form]");
        if (!f) return false;
        var b = f.querySelector("button[type=submit], input[type=submit], button:not([type])") || (f.id ? document.querySelector('button[form="' + f.id + '"]') : null);
        // A "Send" made of a div or a span with a click handler: a mouse can press it, Tab cannot reach it.
        if (!b) b = Array.prototype.slice.call(f.querySelectorAll("div, span, a, [role=button]")).filter(function (x) { return /^\\s*(send|submit|send message|submit form|send enquiry|get in touch|contact us)\\s*$/i.test(x.innerText || ""); }).pop() || null;
        if (!b) return false;
        b.setAttribute("data-glv-kb-send", "1");
        return true;
      })()`,
    )
    .catch(() => false)) as boolean;
  // A pop-up over the page (a welcome box, a newsletter offer) holds the keyboard: close it first, with
  // Escape as a keyboard user would, then its own close button. If it stays, the form cannot be tested.
  const left = await closePopup(page, ["[data-glv-form]"], true);
  if (left) throw new Error(`Could not close the pop-up over the page ("${left.replace(/^\?/, "").slice(0, 60)}"), so the keyboard cannot reach the form`);
  await page.evaluate("(function () { var a = document.activeElement; if (a && a.blur) a.blur(); window.scrollTo(0, 0); })()").catch(() => {});
  const byIndex = new Map(fields.map((f) => [f.i, f]));
  const groupOf = (f: RawField) => (f.type === "radio" ? `radio:${f.name || f.i}` : `f:${f.i}`);
  const reached = new Set<string>();
  const order: string[] = [];
  const untyped: string[] = [];
  let send = false;
  let presses = 0;
  for (; presses < maxPresses; presses++) {
    await page.keyboard.press("Tab");
    const at = (await page.evaluate(FOCUS_JS).catch(() => null)) as { f: string | null; send: boolean; seen: boolean; trapped: string; combo: string } | null;
    if (!at) continue;
    if (at.send) {
      send = true;
      break;
    }
    // Focus came back to a place it had been: it went all the way round, or a pop-up keeps it.
    if (at.seen) {
      // Practice run (Juice Shop): after the form, Tab went on into the cookie banner and round to it
      // again. That is the end of the page, not a trap: a trap keeps the keyboard from the form.
      if (at.trapped && !reached.size) throw new Error(`Could not test: the keyboard stays inside a pop-up ("${at.trapped}") and never reaches the form`);
      break;
    }
    if (at.f === null && at.combo) {
      if (reached.has(`combo:${at.combo}`)) continue;
      reached.add(`combo:${at.combo}`);
      order.push(at.combo);
      if (!(await keyboardPick(page))) untyped.push(`${at.combo} (a custom dropdown: the arrow keys, Enter and Space did not open it and choose an option)`);
      continue;
    }
    const f = at.f === null ? undefined : byIndex.get(Number(at.f));
    if (!f || reached.has(groupOf(f))) continue;
    reached.add(groupOf(f));
    order.push(f.label);
    const kind = fieldKind(f);
    const before = (await page.evaluate("(function (a) { return a ? (a.type === 'checkbox' || a.type === 'radio' ? String(a.checked) : a.value) : ''; })(document.activeElement)").catch(() => "")) as string;
    if (f.type === "select") await page.keyboard.press("ArrowDown");
    else if (f.type === "checkbox" || f.type === "radio") {
      if (!f.required && f.type === "checkbox") continue;
      await page.keyboard.press("Space");
    } else if (["date", "time", "datetime-local", "month", "week", "color", "range"].includes(f.type)) continue;
    else {
      if (before) continue;
      const value = validValues(f, email)[0] ?? "Test";
      await page.keyboard.type(kind === "message" ? value.slice(0, 120) : value, { delay: 5 });
    }
    const after = (await page.evaluate("(function (a) { return a ? (a.type === 'checkbox' || a.type === 'radio' ? String(a.checked) : a.value) : ''; })(document.activeElement)").catch(() => "")) as string;
    if (after === before) untyped.push(f.label);
  }
  const missed = [...new Map(fields.map((f) => [groupOf(f), f])).entries()].filter(([g]) => !reached.has(g)).map(([, f]) => f.label);
  const sendDisabled = hasSend && !send ? ((await page.evaluate("(function () { var b = document.querySelector('[data-glv-kb-send]'); return !!(b && (b.disabled || b.getAttribute('aria-disabled') === 'true')); })()").catch(() => false)) as boolean) : false;
  return { reached: order, missed, untyped, send, hasSend, presses, ...(sendDisabled ? { sendDisabled } : {}) };
}
