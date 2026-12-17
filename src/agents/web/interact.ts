import { TRAP_JS } from "./traps.js";
import { createHash } from "node:crypto";
import path from "node:path";
import type { BrowserContext, Page } from "playwright";
import { finding } from "../../runner/finding.js";
import { WEB_PRODUCTS } from "../../products.js";
import type { Finding, PageResult } from "../../types.js";
import type { PageAgent, SiteAgent } from "../types.js";
import { DESCRIBE_JS, readOnly } from "./guard.js";
import { countCases } from "../../runner/cases.js";

/**
 * Functional checks that use the site: form fields at their limits (without sending anything),
 * random clicking with every change blocked, screen sizes from phones to full HD, site search,
 * same-page links and the missing-page screen.
 */

/** A made-up word, the same for a site on every re-test, so its findings keep the same address. */
const madeUp = (origin: string, n: number) => createHash("sha1").update(new URL(origin).hostname).digest("hex").slice(0, n);

const list = (items: string[], max = 6) => items.slice(0, max).join("\n") + (items.length > max ? `\n…and ${items.length - max} more` : "");

/** Pages that loaded fine, first page first. */
const goodPages = (pages: PageResult[], max: number) => pages.filter((p) => !p.error && (p.status ?? 0) < 400).slice(0, max);

// ---------------------------------------------------------------------------------------------

interface FieldFacts {
  email: string[];
  negative: string[];
  edge: string[];
  phone: string[];
  pattern: string[];
  required: string[];
  /** Each field rule's failing cases, by rule. */
  more: Record<string, string[]>;
  /** Test cases tried and how many failed. */
  tried: number;
  failed: number;
  fields: number;
}

/**
 * The test cases each kind of field gets, from the test design techniques: boundary values (the
 * limits and one step past them), equivalence classes (one value from each kind of wrong input)
 * and negative cases (empty, only spaces, the wrong kind of text). Each case sets a value, asks the
 * browser's own form validation whether the form would accept it, and puts the old value back.
 * Nothing is typed, sent or submitted.
 */
const FIELD_CASES_JS = `(function () {
  var describe = ${DESCRIBE_JS};
  var out = { email: [], negative: [], edge: [], phone: [], pattern: [], required: [], more: {}, tried: 0, failed: 0, fields: 0 };
  var more = function (rule, text) { (out.more[rule] = out.more[rule] || []).push(text); };
  var labelOf = function (el) {
    var t = "";
    if (el.labels && el.labels.length) t = el.labels[0].innerText;
    else if (el.getAttribute("aria-label")) t = el.getAttribute("aria-label");
    else if (el.id) { var l = document.querySelector('label[for="' + el.id + '"]'); if (l) t = l.innerText; }
    return (t || "").replace(/\\s+/g, " ").trim();
  };
  var isTrap = ${TRAP_JS};
  var visible = function (el) { var r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !isTrap(el); };
  var fields = document.querySelectorAll("input, textarea, select");
  for (var i = 0; i < fields.length && i < 300; i++) {
    var el = fields[i];
    var tag = el.tagName.toLowerCase();
    var type = tag === "select" ? "select" : tag === "textarea" ? "textarea" : (el.getAttribute("type") || "text").toLowerCase();
    if (["hidden", "submit", "button", "reset", "image", "file", "checkbox", "radio", "color", "range"].indexOf(type) >= 0) continue;
    if (el.disabled || el.readOnly || !visible(el)) continue;
    out.fields++;
    var label = labelOf(el);
    var words = (el.name + " " + el.id + " " + (el.getAttribute("autocomplete") || "") + " " + (el.placeholder || "") + " " + label).toLowerCase();
    var name = describe(el) + (label ? " (" + label.slice(0, 40) + ")" : "");
    var keep = el.value;
    var accepts = function (v) { el.value = v; return el.validity.valid; };
    /** One test case: the browser should refuse v (refuse=true) or accept it. A wrong answer fails the case. */
    var tryCase = function (v, refuse) { out.tried++; var ok = accepts(v); var bad = refuse ? ok : !ok; if (bad) out.failed++; return bad; };
    var required = el.required || el.getAttribute("aria-required") === "true";

    if (type === "select") {
      // A required list whose first choice ("Select...") has a value can never be left empty.
      if (el.required && el.options.length > 1) {
        var first = el.options[0];
        out.tried++;
        if (first && first.value !== "" && /select|choose|pick|--|please|चुन/i.test(first.text)) { out.failed++; more("form:select-placeholder-valid", name + ': "' + first.text.trim().slice(0, 30) + '" counts as an answer'); }
      }
      el.value = keep;
      continue;
    }

    // Required: empty must be refused; only spaces should be too.
    if (el.required) {
      if (tryCase("", true)) more("form:required-accepts-empty", name);
      if (type !== "password" && !el.pattern && tryCase("    ", true)) more("form:required-accepts-spaces", name);
    }
    // Lengths: a field whose shortest allowed length is longer than its longest can never be filled.
    var minL = el.getAttribute("minlength"), maxL = el.getAttribute("maxlength");
    if (minL !== null && maxL !== null && Number(minL) > Number(maxL)) { out.tried++; out.failed++; more("form:impossible-limits", name + ": minlength " + minL + " > maxlength " + maxL); }

    if ((type === "text" || type === "textarea") && /e-?mail/.test(words) && !el.pattern) {
      // One value from each kind of wrong address.
      var badEmails = ["not-an-email", "name@", "@example.com", "name example.com", "name@@example.com", "name@exa mple.com"];
      var taken = badEmails.filter(function (v) { return tryCase(v, true); });
      if (taken.length >= 3) out.email.push(name + ": accepted " + taken.length + " of " + badEmails.length + ' wrong addresses ("' + taken.slice(0, 3).join('", "') + '")');
    }
    if (type === "email") {
      // A real address must not be refused by a home-made pattern.
      var goodEmails = ["first.last@example.co.in", "name+tag@example.com", "o'neil@example.com"];
      var refused = goodEmails.filter(function (v) { return tryCase(v, false); });
      if (refused.length) more("form:email-refuses-valid", name + ': refuses "' + refused.join('", "') + '"');
    }
    if (type === "number") {
      var step = el.step && el.step !== "any" ? Number(el.step) : 1;
      var countish = /qty|quantity|age|count|people|guests|persons|amount|price|units|adults|children|nights|rooms|seats|items/.test(words);
      if (el.min === "" && countish) { if (tryCase("-1", true)) out.negative.push(name); }
      if (el.min !== "") {
        if (tryCase(el.min, false)) out.edge.push(name + ": its own lowest value " + el.min + " is refused");
        if (tryCase(String(Number(el.min) - step), true)) more("form:below-min-accepted", name + ": " + (Number(el.min) - step) + " is accepted below min " + el.min);
      }
      if (el.max !== "") {
        if (tryCase(el.max, false)) out.edge.push(name + ": its own highest value " + el.max + " is refused (step " + step + ")");
        if (tryCase(String(Number(el.max) + step), true)) more("form:above-max-accepted", name + ": " + (Number(el.max) + step) + " is accepted above max " + el.max);
      }
      if (el.min !== "" && el.max !== "" && Number(el.min) > Number(el.max)) { out.tried++; out.failed++; more("form:impossible-limits", name + ": min " + el.min + " > max " + el.max); }
      if (countish && el.max === "") { if (tryCase("99999999", true)) more("form:no-upper-limit", name + ": accepts 99999999"); }
      if (/qty|quantity|people|guests|persons|adults|children|rooms|seats|units|items/.test(words) && (el.step === "any" || (el.step !== "" && Number(el.step) < 1))) { if (tryCase("1.5", true)) more("form:fraction-quantity", name + ": accepts 1.5"); }
    }
    if (type === "date" || type === "datetime-local" || type === "month") {
      if (el.min && el.max && el.min > el.max) { out.tried++; out.failed++; more("form:impossible-limits", name + ": min " + el.min + " > max " + el.max); }
      if (type === "date") {
        if (el.min && tryCase(el.min, false)) out.edge.push(name + ": its own first date " + el.min + " is refused");
        if (el.max && tryCase(el.max, false)) out.edge.push(name + ": its own last date " + el.max + " is refused");
        if (/birth|dob|born/.test(words) && !el.max) { var next = new Date(Date.now() + 400 * 864e5).toISOString().slice(0, 10); if (tryCase(next, true)) more("form:future-birth-date", name + ": accepts " + next); }
      }
    }
    if ((type === "tel" || (type === "text" && /phone|mobile|whatsapp|contact.?no/.test(words))) && !el.pattern) {
      var badPhones = ["abcdefgh", "1", "1234567890123456789012345"];
      var takenP = badPhones.filter(function (v) { return tryCase(v, true); });
      if (takenP.indexOf("abcdefgh") >= 0) out.phone.push(name + (takenP.length > 1 ? ": also accepts " + takenP.filter(function (v) { return v !== "abcdefgh"; }).map(function (v) { return v.length + " digit" + (v.length > 1 ? "s" : ""); }).join(" and ") : ""));
      else if (takenP.length) more("form:phone-length", name + ": accepts " + takenP.map(function (v) { return v.length + " digit" + (v.length > 1 ? "s" : ""); }).join(" and "));
    }
    if (type === "text" && /pin.?code|postal|zip/.test(words) && !el.pattern) {
      if (tryCase("ABCDEF", true)) more("form:pincode-letters", name + ': accepts "ABCDEF"');
    }
    if (type === "text" && /website|homepage|\\burl\\b/.test(words) && !el.pattern) {
      if (tryCase("not a web address", true)) more("form:url-accepts-anything", name);
    }
    if (type === "password" && /new-password/.test(el.getAttribute("autocomplete") || "") && !el.pattern && el.getAttribute("minlength") === null) {
      if (tryCase("1", true)) more("form:short-password", name + ': accepts the one-character password "1"');
    }
    if (el.pattern) {
      try { new RegExp("^(?:" + el.pattern + ")$", "v"); } catch (e) { out.tried++; out.failed++; out.pattern.push(name + ' pattern="' + el.pattern.slice(0, 60) + '"'); }
    }
    if (!required && /\\*\\s*:?$|\\(required\\)|\\brequired\\b/i.test(label)) { out.tried++; out.failed++; out.required.push(name); }
    el.value = keep;
  }
  return out;
})()`;

/** The extra field rules: title, detail, severity and category. */
const MORE_FIELD_RULES: Record<string, { severity: Finding["severity"]; title: string; detail: string; category?: Finding["category"] }> = {
  "form:select-placeholder-valid": { severity: "medium", title: "A required list can be left on \"Select...\"", detail: 'The list is required but its first choice ("Select...", "Choose...") has a value, so the form counts it as an answer. Give the first option value="" so the browser stops the form until a real choice is made.' },
  "form:required-accepts-empty": { severity: "medium", title: "A required field accepts an empty value", detail: "The field is marked required but the browser accepts it empty (a custom validity rule or novalidate overrides it). Check required fields on the server too." },
  "form:required-accepts-spaces": { severity: "low", title: "Required fields accept only spaces", detail: 'A required field is satisfied by "    " (only spaces), so blank names and messages get through. Trim the value before checking it, on the server and in the form (or add pattern="\\S.*").' },
  "form:impossible-limits": { severity: "high", title: "A field's limits make it impossible to fill", detail: "Its lowest allowed value or length is higher than its highest, so no value passes and the form can never be sent. Swap or fix the min/max (or minlength/maxlength) values." },
  "form:email-refuses-valid": { severity: "medium", title: "The email field refuses real addresses", detail: "A home-made pattern refuses addresses that are valid and common (a dot in the name, a + tag, .co.in, an apostrophe), so those customers cannot sign up or order. Use type=\"email\" without a pattern, and send a confirmation email to check the address." },
  "form:below-min-accepted": { severity: "medium", title: "A number field accepts a value below its minimum", detail: "One step below the field's min is accepted, so the min does not work (often a step that does not line up with min, or a script that resets validity). Check the limit on the server too." },
  "form:above-max-accepted": { severity: "medium", title: "A number field accepts a value above its maximum", detail: "One step above the field's max is accepted, so the max does not work. Check the limit on the server too." },
  "form:no-upper-limit": { severity: "low", title: "Quantity or age fields have no upper limit", detail: "The field accepts 99,999,999. A typo (an extra zero) books 10,000 rooms or orders 99 million units. Add a sensible max and check it on the server." },
  "form:fraction-quantity": { severity: "low", title: "A quantity field accepts fractions", detail: 'The field accepts 1.5 people or items. Use step="1" (the default) on fields that count whole things.' },
  "form:future-birth-date": { severity: "low", title: "A date of birth can be in the future", detail: "The birth date field has no max, so a date next year is accepted. Set max to today's date (and check age limits on the server)." },
  "form:phone-length": { severity: "low", title: "Phone field accepts numbers of any length", detail: 'The field accepts a 1-digit and a 25-digit number. Indian mobile numbers have 10 digits (12-13 with +91): add pattern="[0-9+ ]{10,15}" or minlength and maxlength.' },
  "form:pincode-letters": { severity: "low", title: "PIN code field accepts letters", detail: 'Indian PIN codes are 6 digits. Add pattern="[1-9][0-9]{5}" and inputmode="numeric" (international postcodes need a looser pattern).' },
  "form:url-accepts-anything": { severity: "low", title: "Website field accepts text that is not an address", detail: 'Use type="url" (the browser then checks it, and phones show a keyboard with / and .com).' },
  "form:short-password": { severity: "medium", title: "New passwords can be one character long", detail: 'The sign-up or change-password field accepts "1". Set minlength="8" (NIST and CERT-In advise at least 8) and check the length on the server.', category: "security" },
};

/**
 * Boundary values and wrong kinds of input, checked with the browser's own form validation.
 * Values are set and read back in one step and then restored; nothing is typed, sent or submitted.
 */
export const formFieldsAgent: PageAgent = {
  id: "func.form-fields",
  name: "Form field limits",
  description:
    "Tries up to 12 test cases on every form field: boundary values (the lowest and highest allowed, one step past each), one value from each kind of wrong input (six wrong email addresses, letters and wrong lengths in phone and PIN code fields, future birth dates), empty and spaces-only required fields, and limits that make a field impossible to fill. Nothing is typed into the site or sent.",
  category: "functional",
  engine: "web",
  products: WEB_PRODUCTS,
  stage: "page",
  skipErrorPages: true,
  async run({ page, url }) {
    const f = (await page.evaluate(FIELD_CASES_JS)) as FieldFacts;
    countCases(f.tried, f.failed);

    const out: Finding[] = [];
    const add = (items: string[], rule: string, severity: Finding["severity"], title: string, detail: string, category: Finding["category"] = "functional") => {
      if (items.length) out.push(finding({ category, rule, severity, title, detail, pageUrl: url, evidence: list(items), count: items.length }));
    };
    add(f.email, "form:email-accepts-anything", "medium", "Email field accepts text that is not an email address",
      'The field accepts wrong addresses such as "not-an-email", so wrong addresses reach your inbox or CRM and replies bounce. Use type="email" (the browser then checks it, and phones show the @ keyboard).');
    add(f.negative, "form:negative-number", "medium", "Number field accepts -1",
      'A quantity, age or amount field accepts a negative number. Add min="0" (or min="1"), and check the value on the server too.');
    add(f.edge, "form:boundary-refused", "medium", "Number field refuses its own lowest or highest value",
      "The field's min or max does not fit its step, so the browser refuses a value the form says is allowed. Make max reachable from min in steps (or use step=\"any\").");
    add(f.phone, "form:phone-accepts-letters", "low", "Phone field accepts letters",
      'The field accepts "abcdefgh". Add a pattern, e.g. pattern="[0-9+ ]{10,15}" for Indian mobile numbers, with inputmode="tel".');
    add(f.pattern, "form:pattern-invalid", "medium", "A field's check pattern is broken, so nothing is checked",
      "The browser cannot read the pattern attribute, so it ignores it and accepts anything. Browsers read patterns with the regular expression v flag: escape characters such as - inside [ ].");
    add(f.required, "form:required-not-marked", "medium", "Fields marked * are not required for the browser or screen readers",
      "The label shows the field is required, but the field has no required attribute, so the form can be sent empty and screen readers do not say it is required (WCAG 3.3.2). Add required (or aria-required=\"true\").",
      "accessibility");
    for (const [rule, items] of Object.entries(f.more).sort((a, b) => a[0].localeCompare(b[0]))) {
      const r = MORE_FIELD_RULES[rule];
      if (r) add(items, rule, r.severity, r.title, r.detail, r.category);
    }
    return out;
  },
};

// ---------------------------------------------------------------------------------------------

/** A small seeded random generator, so a monkey test does the same things on every re-test. */
function seeded(text: string): () => number {
  let a = 0;
  for (const c of text) a = (Math.imul(a ^ c.charCodeAt(0), 2654435761) >>> 0) || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ODD_VALUES = ["", "   ", "a".repeat(300), "😀 ñ 漢字 हिन्दी", "-1", "0", "99999999999999", "1.5", "test@example.com", "<b>x</b>"];

interface MonkeyResult {
  errors: { message: string; steps: string[] }[];
  crashed: string;
  frozen: string;
  /** Every step up to the freeze, to repeat it. */
  frozenSteps?: string[];
}

async function monkey(browser: BrowserContext, url: string, origin: string, loggedIn: boolean): Promise<MonkeyResult> {
  const page = await browser.newPage();
  const guard = await readOnly(page, { loggedIn, stayOnPage: true });
  const result: MonkeyResult = { errors: [], crashed: "", frozen: "" };
  const seen = new Set<string>();
  let steps: string[] = [];
  let loading = true;
  const own = (stack: string) => {
    const where = /(https?:\/\/[^\s)]+)/.exec(stack)?.[1];
    return !where || where.startsWith(origin);
  };
  page.on("pageerror", (err) => {
    if (loading || seen.has(err.message) || !own(err.stack ?? "")) return;
    seen.add(err.message);
    if (result.errors.length < 5) result.errors.push({ message: err.message.slice(0, 200), steps: steps.slice(-4) });
  });
  page.on("crash", () => (result.crashed = steps.slice(-4).join(" → ") || "while loading"));
  try {
    await page.goto(url, { waitUntil: "load", timeout: 30_000 });
    guard.stayOn(page.url());
    await page.waitForTimeout(500);
    loading = false;
    const random = seeded(url);
    for (let i = 0; i < 40 && !result.crashed; i++) {
      const pick = random();
      const value = ODD_VALUES[Math.floor(random() * ODD_VALUES.length)];
      let timer: NodeJS.Timeout | undefined;
      const action = (await Promise.race([
        page.evaluate(
          `(function (pick, value) {
            var describe = ${DESCRIBE_JS};
            var all = document.querySelectorAll('a[href], button, [role=button], input:not([type=hidden]):not([type=file]), select, textarea, summary, [onclick], [tabindex]:not([tabindex="-1"])');
            var shown = [];
            for (var i = 0; i < all.length; i++) {
              var r = all[i].getBoundingClientRect();
              if (r.width > 0 && r.height > 0 && !all[i].disabled) shown.push(all[i]);
            }
            if (!shown.length) return null;
            var el = shown[Math.floor(pick * shown.length)];
            el.scrollIntoView({ block: "center" });
            var r2 = el.getBoundingClientRect();
            var tag = el.tagName;
            var type = (el.getAttribute("type") || "").toLowerCase();
            if (tag === "SELECT" && el.options.length) {
              el.selectedIndex = Math.floor(pick * 997) % el.options.length;
              el.dispatchEvent(new Event("change", { bubbles: true }));
              return { what: "pick an option in " + describe(el) };
            }
            if ((tag === "INPUT" && ["checkbox", "radio", "submit", "button", "reset", "image"].indexOf(type) < 0) || tag === "TEXTAREA") {
              el.focus();
              return { what: 'type "' + value.slice(0, 20) + '" in ' + describe(el), type: true };
            }
            return { what: "click " + describe(el), x: r2.left + r2.width / 2, y: r2.top + r2.height / 2 };
          })(${JSON.stringify(pick)}, ${JSON.stringify(value)})`,
        ),
        new Promise((resolve) => (timer = setTimeout(() => resolve("frozen"), 8_000))),
      ]).finally(() => clearTimeout(timer))) as { what: string; type?: boolean; x?: number; y?: number } | "frozen" | null;
      if (action === "frozen") {
        result.frozen = steps.slice(-4).join(" → ") || "after loading";
        result.frozenSteps = [...steps];
        break;
      }
      if (!action) break;
      steps = [...steps, action.what];
      if (action.type) await page.keyboard.insertText(value).catch(() => {});
      else if (action.x !== undefined && action.y !== undefined) await page.mouse.click(action.x, action.y).catch(() => {});
      if (random() < 0.15) await page.keyboard.press("Escape").catch(() => {});
      await page.waitForTimeout(120);
    }
  } finally {
    await guard.off();
    await page.close().catch(() => {});
  }
  return result;
}

/** Random clicks and typing, like a curious or impatient visitor, with every change to the site blocked. */
export const monkeyAgent: SiteAgent = {
  id: "func.monkey",
  name: "Monkey testing",
  description:
    "Clicks, types and picks options at random on up to 3 pages (40 actions each, the same ones on every re-test) and reports JavaScript errors, crashes and freezes. Every request that could change data is blocked.",
  category: "functional",
  engine: "web",
  products: WEB_PRODUCTS,
  stage: "site",
  async run({ browser, pages, origin, site }) {
    const sample = goodPages(pages, 3);
    const results = await Promise.all(sample.map((p) => monkey(browser, p.url, origin, Boolean(site.loggedIn)).catch(() => null)));
    // Check twice: a page that froze is tried again with the same steps, alone, before it is reported.
    const again = new Map<string, MonkeyResult>();
    for (const [i, p] of sample.entries()) {
      if (!results[i]?.frozen) continue;
      const r2 = await monkey(browser, p.url, origin, Boolean(site.loggedIn)).catch(() => null);
      if (r2) again.set(p.url, r2);
    }
    const out: Finding[] = [];
    sample.forEach((p, i) => {
      const r = results[i];
      if (!r) return;
      if (r.crashed) {
        out.push(
          finding({
            category: "functional",
            rule: "monkey:crash",
            severity: "high",
            title: "The page crashed while it was being used",
            detail: "The browser tab crashed (usually it ran out of memory or got stuck in a loop) after these steps.",
            pageUrl: p.url,
            evidence: r.crashed,
          }),
        );
      }
      if (r.frozen && again.get(p.url)?.frozen) {
        const steps = again.get(p.url)?.frozenSteps ?? r.frozenSteps ?? [];
        out.push(
          finding({
            category: "functional",
            rule: "monkey:frozen",
            severity: "high",
            title: "The page froze while it was being used",
            detail: "The page stopped responding for more than 8 seconds after the steps below. It froze again when the same steps were repeated with nothing else running, so it is not caused by the test's own load. Look for a loop or heavy work on the main thread in what the last step starts.",
            pageUrl: p.url,
            evidence: r.frozen,
            steps: [`Open ${p.url}`, ...steps.map((x) => x.charAt(0).toUpperCase() + x.slice(1)), "Wait: the page stops responding for more than 8 seconds"],
            expected: "The page keeps responding after every click and every typed value.",
            actual: "The page stopped responding for more than 8 seconds, twice with the same steps.",
            reproduced: { tries: 2, failed: 2 },
            confidence: "high",
          }),
        );
      }
      for (const e of r.errors) {
        out.push(
          finding({
            category: "functional",
            rule: "monkey:js-error",
            severity: "medium",
            title: "Using the page causes a JavaScript error",
            detail: `The error "${e.message}" happened after the steps below. Visitors doing the same may find a button or form that stops working.`,
            pageUrl: p.url,
            evidence: e.steps.join(" → "),
          }),
        );
      }
    });
    return out;
  },
};

// ---------------------------------------------------------------------------------------------

/** Our own device lab: the phone (390 px) and desktop (1366 px) sizes are tested on every page already. */
export const DEVICES: { name: string; width: number; height: number }[] = [
  { name: "Android phone", width: 360, height: 800 },
  { name: "iPhone SE", width: 375, height: 667 },
  { name: "Pixel 7", width: 412, height: 915 },
  { name: "iPhone Pro Max", width: 430, height: 932 },
  { name: "Small tablet", width: 600, height: 960 },
  { name: "iPad, upright", width: 768, height: 1024 },
  { name: "iPad Air, upright", width: 820, height: 1180 },
  { name: "iPad, sideways", width: 1024, height: 768 },
  { name: "Laptop", width: 1280, height: 800 },
  { name: "Desktop", width: 1440, height: 900 },
  { name: "Full HD screen", width: 1920, height: 1080 },
];

export const devicesAgent: SiteAgent = {
  id: "func.devices",
  name: "Screen sizes (device lab)",
  description:
    "Opens up to 4 pages at 11 more screen sizes, from small Android phones and iPads to laptops and full HD screens, finds sizes where the page scrolls sideways, and saves a picture of the first page at each size.",
  category: "mobile",
  engine: "web",
  products: WEB_PRODUCTS,
  stage: "site",
  async run({ browser, pages, artifactsDir }) {
    const sample = goodPages(pages, 4);
    const out: Finding[] = [];
    await Promise.all(
      sample.map(async (p, n) => {
        const page = await browser.newPage();
        const bad: string[] = [];
        try {
          await page.setViewportSize({ width: DEVICES[0].width, height: DEVICES[0].height });
          await page.goto(p.url, { waitUntil: "load", timeout: 30_000 });
          for (const d of DEVICES) {
            await page.setViewportSize({ width: d.width, height: d.height });
            await page.waitForTimeout(200);
            const overflow = (await page.evaluate("document.documentElement.scrollWidth - document.documentElement.clientWidth")) as number;
            if (overflow > 5) bad.push(`${d.name} (${d.width} px): ${overflow} px too wide`);
            if (n === 0) {
              const file = `device-${d.width}x${d.height}.jpg`;
              await page.screenshot({ path: path.join(artifactsDir, file), type: "jpeg", quality: 55 });
              p.files = [...(p.files ?? []), { label: `${d.name} ${d.width}×${d.height}`, file }];
            }
          }
        } catch {
          // A page that cannot be opened again is reported by the crawler, not here.
        } finally {
          await page.close().catch(() => {});
        }
        if (bad.length) {
          const phones = bad.some((b) => Number(/\((\d+) px/.exec(b)?.[1]) < 1024);
          out.push(
            finding({
              category: phones ? "mobile" : "functional",
              rule: "layout:sideways-at-size",
              severity: "medium",
              title: `Page scrolls sideways on ${bad.length} screen size${bad.length === 1 ? "" : "s"}`,
              detail:
                "At these sizes something on the page is wider than the screen, so visitors must scroll sideways. Look for fixed widths, wide tables and images without max-width: 100%, and test between your CSS breakpoints.",
              pageUrl: p.url,
              evidence: list(bad, 11),
            }),
          );
        }
      }),
    );
    return out;
  },
};

// ---------------------------------------------------------------------------------------------

export const anchorsAgent: PageAgent = {
  id: "func.anchors",
  name: "Same-page links",
  description: "Finds links that should jump to a section of the same page (#section) but the section does not exist.",
  category: "functional",
  engine: "web",
  products: WEB_PRODUCTS,
  stage: "page",
  skipErrorPages: true,
  async run({ page, url }) {
    const missing = (await page.evaluate(`(function () {
      var describe = ${DESCRIBE_JS};
      var out = [];
      var as = document.querySelectorAll('a[href*="#"]');
      for (var i = 0; i < as.length; i++) {
        var a = as[i];
        var href = a.getAttribute("href") || "";
        if (href === "#" || /^#[!\\/]/.test(href) || /^javascript:/i.test(href)) continue;
        if (a.getAttribute("role") === "tab" || a.hasAttribute("data-toggle") || a.hasAttribute("data-bs-toggle") || a.hasAttribute("aria-controls")) continue;
        var u;
        try { u = new URL(a.href); } catch (e) { continue; }
        if (u.origin + u.pathname + u.search !== location.origin + location.pathname + location.search) continue;
        var id = "";
        try { id = decodeURIComponent(u.hash.slice(1)); } catch (e) { id = u.hash.slice(1); }
        if (!id || id === "top" || /^[\\/!]/.test(id)) continue;
        if (document.getElementById(id) || document.getElementsByName(id).length) continue;
        out.push(describe(a) + " → #" + id);
      }
      return out;
    })()`)) as string[];
    if (!missing.length) return [];
    return [
      finding({
        category: "functional",
        rule: "link:missing-anchor",
        severity: "low",
        title: `${missing.length} link${missing.length === 1 ? " jumps" : "s jump"} to a section that does not exist`,
        detail: "These links point to #section on this page, but nothing on the page has that id, so the click does nothing. Fix the id, or the link.",
        pageUrl: url,
        evidence: list([...new Set(missing)]),
        count: missing.length,
      }),
    ];
  },
};

// ---------------------------------------------------------------------------------------------

const NO_RESULTS = /\b(no (results|products|matches|items|records)|nothing (was )?found|0 results|did not match|didn't match|couldn't find|could not find)\b|कोई परिणाम नहीं/i;

/** The site's own search, through its GET search form: a word from the site, and a word that is nowhere. */
export const searchAgent: SiteAgent = {
  id: "func.search",
  name: "Site search",
  description:
    "Finds the site's search box and searches for a word from the site's own pages and for a made-up word: the results page must load without errors, find the real word, and say clearly when nothing matches.",
  category: "functional",
  engine: "web",
  products: WEB_PRODUCTS,
  stage: "site",
  async run({ browser, pages, origin }) {
    const sample = goodPages(pages, 3);
    type SearchForm = { action: string; params: [string, string][]; field: string; word: string; from: string };
    let found: SearchForm | null = null;
    for (const p of sample) {
      let form: SearchForm | null = null;
      const page = await browser.newPage();
      try {
        await page.goto(p.url, { waitUntil: "domcontentloaded", timeout: 30_000 });
        form = (await page.evaluate(`(function () {
          var inputs = document.querySelectorAll('form input[type=search], form input[name=q], form input[name=s], form input[name=search], form input[name=query], form input[name=keyword], form[role=search] input[type=text]');
          for (var i = 0; i < inputs.length; i++) {
            var input = inputs[i];
            var f = input.form;
            if (!f || !input.name || (f.getAttribute("method") || "get").toLowerCase() !== "get") continue;
            var params = [];
            for (var j = 0; j < f.elements.length; j++) {
              var e = f.elements[j];
              if (!e.name || e === input || e.disabled) continue;
              if ((e.type === "checkbox" || e.type === "radio") && !e.checked) continue;
              if (e.type === "submit" || e.type === "button") continue;
              params.push([e.name, e.value]);
            }
            var stop = ["home", "page", "welcome", "store", "shop", "about", "with", "your", "from", "this", "that", "best", "online", "india"];
            var source = ((document.querySelector("h1") || {}).innerText || "") + " " + document.title;
            var words = source.split(/[^A-Za-z]+/).filter(function (w) { return w.length >= 4 && stop.indexOf(w.toLowerCase()) < 0; });
            if (!words.length) continue;
            return { action: f.action || location.href, params: params, field: input.name, word: words[0], from: location.href };
          }
          return null;
        })()`)) as SearchForm | null;
      } catch {
        form = null;
      } finally {
        await page.close().catch(() => {});
      }
      if (form) {
        found = form;
        break;
      }
    }
    const form = found;
    if (!form || !form.action.startsWith(origin)) return [];

    const search = async (term: string) => {
      const u = new URL(form.action);
      for (const [k, v] of form.params) u.searchParams.set(k, v);
      u.searchParams.set(form.field, term);
      const page = await browser.newPage();
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message.slice(0, 160)));
      try {
        const started = Date.now();
        const res = await page.goto(u.toString(), { waitUntil: "load", timeout: 30_000 });
        const ms = Date.now() - started;
        const text = await page.evaluate("document.body ? document.body.innerText : ''").catch(() => "");
        return { url: u.toString(), status: res?.status() ?? 0, ms, errors, none: NO_RESULTS.test(String(text)) };
      } catch (err) {
        return { url: u.toString(), status: 0, ms: 0, errors: [(err as Error).message.split("\n")[0]], none: false };
      } finally {
        await page.close().catch(() => {});
      }
    };
    const real = await search(form.word);
    const nonsense = await search(`zqx${madeUp(origin, 6)}`);
    const out: Finding[] = [];
    for (const r of [real, nonsense]) {
      if (r.status === 0 || r.status >= 400) {
        out.push(
          finding({
            category: "functional",
            rule: "search:error",
            severity: r.status >= 500 || r.status === 0 ? "high" : "medium",
            title: `Site search answers ${r.status ? `HTTP ${r.status}` : "with an error"}`,
            detail: "Searching from the site's own search box shows an error page instead of results.",
            pageUrl: r.url,
            evidence: r.errors.join("\n") || undefined,
          }),
        );
        return out;
      }
    }
    if (real.none && nonsense.none) {
      out.push(
        finding({
          category: "functional",
          rule: "search:finds-nothing",
          severity: "medium",
          title: `Site search finds nothing for "${form.word}", a word on the site's own page`,
          detail: `The word comes from ${form.from}, yet the search says nothing matches. Check the search index is built and includes all pages or products.`,
          pageUrl: real.url,
        }),
      );
    }
    if (!nonsense.none) {
      out.push(
        finding({
          category: "functional",
          rule: "search:no-empty-message",
          severity: "low",
          title: "Site search does not say when nothing matches",
          detail: "A search for a made-up word shows no clear \"No results\" message. Tell visitors nothing matched, and suggest what to try instead.",
          pageUrl: nonsense.url,
        }),
      );
    }
    const errors = [...new Set([...real.errors, ...nonsense.errors])];
    if (errors.length) {
      out.push(
        finding({
          category: "functional",
          rule: "search:js-error",
          severity: "medium",
          title: "The search results page has JavaScript errors",
          detail: "The results page throws errors, so filters, sorting or \"load more\" may not work.",
          pageUrl: real.url,
          evidence: list(errors, 3),
        }),
      );
    }
    if (real.ms > 3000) {
      out.push(
        finding({
          category: "performance",
          rule: "search:slow",
          severity: "low",
          title: `Site search takes ${(real.ms / 1000).toFixed(1)} s`,
          detail: "Visitors expect results in under 2 seconds. Add a search index (database full-text index or a search engine) and cache common searches.",
          pageUrl: real.url,
        }),
      );
    }
    return out;
  },
};

// ---------------------------------------------------------------------------------------------

/** The page visitors see after a broken link: it should say so and offer a way on. */
export const notFoundPageAgent: SiteAgent = {
  id: "func.not-found-page",
  name: "Missing-page screen",
  description: "Opens an address that does not exist and checks the error page says the page was not found and offers a way back (a link home, the menu or search).",
  category: "functional",
  engine: "web",
  products: WEB_PRODUCTS,
  stage: "site",
  async run({ browser, origin }) {
    const url = `${origin}/glv-missing-${madeUp(origin, 10)}`;
    const page: Page = await browser.newPage();
    try {
      const res = await page.goto(url, { waitUntil: "load", timeout: 30_000 });
      const status = res?.status() ?? 0;
      if (status !== 404 && status !== 410) return []; // 200 is the soft-404 agent's finding; other answers are the server's
      const facts = (await page.evaluate(`(function () {
        var text = (document.body ? document.body.innerText : "").replace(/\\s+/g, " ").trim();
        var links = 0;
        var as = document.querySelectorAll("a[href]");
        for (var i = 0; i < as.length; i++) { try { if (new URL(as[i].href).origin === location.origin) links++; } catch (e) {} }
        return { words: text ? text.split(" ").length : 0, links: links, search: Boolean(document.querySelector("input[type=search], input[name=q], input[name=s]")) };
      })()`)) as { words: number; links: number; search: boolean };
      if (facts.links > 0 || facts.search) return [];
      return [
        finding({
          category: "functional",
          rule: "ux:dead-end-404",
          severity: "low",
          title: facts.words < 5 ? "The missing-page screen is blank" : "The missing-page screen has no way back",
          detail:
            "Visitors who follow an old or mistyped link land on this page with no link to the home page, no menu and no search, so most of them leave. Use the site's normal layout with a short message and a link home.",
          pageUrl: url,
        }),
      ];
    } catch {
      return [];
    } finally {
      await page.close().catch(() => {});
    }
  },
};
