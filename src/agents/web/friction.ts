import { finding } from "../../runner/finding.js";
import { WEB_PRODUCTS } from "../../products.js";
import type { Finding } from "../../types.js";
import type { PageAgent } from "../types.js";

/*
 * Round 10 (Lucky: "Usability is now only fixed rules. Add ... checks for ... form friction"): an
 * enquiry form that asks too much before a visitor can send it. Each extra required field, a code
 * sent to the email before the form can go, and a puzzle (CAPTCHA) lose visitors. It measures, in the
 * page as a visitor sees it, and reports a Low usability note with what it counted.
 */

export interface FormFacts {
  /** Visible fields a visitor must fill in (required), and all visible fields. */
  required: number;
  fields: number;
  /** A "Verify" button for the email (a code is sent before the form can go). */
  emailCode: boolean;
  /** A puzzle (reCAPTCHA, hCaptcha, Turnstile) a visitor must solve. */
  captcha: boolean;
  /** A message box: an enquiry or contact form. */
  enquiry: boolean;
  what: string;
}

export const FRICTION_JS = `(function () {
  function shown(e) { if (!e) return false; var r = e.getBoundingClientRect(); var s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none"; }
  var out = [];
  var forms = document.querySelectorAll("form");
  for (var i = 0; i < forms.length && out.length < 5; i++) {
    var f = forms[i];
    if (!shown(f)) continue;
    var all = Array.from(f.querySelectorAll("input, select, textarea")).filter(function (x) {
      var t = (x.getAttribute("type") || "").toLowerCase();
      if (/^(hidden|submit|button|reset|image)$/.test(t)) return false;
      if (t === "checkbox" || t === "radio") return shown(x) || shown(x.labels && x.labels[0]);
      return shown(x) && x.tabIndex !== -1;
    });
    var req = all.filter(function (x) { return x.required || x.getAttribute("aria-required") === "true"; });
    var buttons = Array.from(f.querySelectorAll("button, input[type=button]")).map(function (b) { return (b.innerText || b.value || "").trim(); });
    var code = buttons.some(function (t) { return /^(verify|send code|get code|send otp|get otp)\\b/i.test(t); }) || !!f.querySelector("[autocomplete=one-time-code], input[name*=otp i]");
    var captcha = !!f.querySelector("iframe[src*=recaptcha], iframe[src*=hcaptcha], iframe[src*=turnstile], .g-recaptcha, .h-captcha, .cf-turnstile");
    var h = f.closest("section, main, article, div");
    var head = h ? (h.querySelector("h1, h2, h3") || {}).innerText || "" : "";
    out.push({ required: req.length, fields: all.length, emailCode: code, captcha: captcha, enquiry: !!f.querySelector("textarea"), what: (head || f.getAttribute("aria-label") || f.id || "form").trim().slice(0, 60) });
  }
  return out;
})()`;

/** What makes a form hard to send, in plain words; empty when it is easy. Pure, for tests. */
export function frictionOf(f: FormFacts): string[] {
  if (!f.enquiry) return [];
  const out: string[] = [];
  if (f.required > 6) out.push(`${f.required} required fields (a short enquiry needs about 3 to 5: name, email or phone, message)`);
  if (f.emailCode) out.push("a code is sent to the email address before the form can be sent (the visitor must leave the page to read it)");
  if (f.captcha) out.push("a puzzle (CAPTCHA) to solve");
  // One sign alone is ordinary; the note is for a form that asks a lot before a visitor can send it.
  return out.length >= 2 || f.required > 8 ? out : [];
}

export const formFrictionAgent: PageAgent = {
  id: "ux.form-friction",
  name: "Form friction",
  description: "Counts what an enquiry form asks before a visitor can send it: required fields, a code sent to the email first, a CAPTCHA. A form that asks several of these loses visitors; it is reported as a Low usability note with the counts.",
  category: "functional",
  engine: "web",
  products: WEB_PRODUCTS,
  stage: "page",
  skipErrorPages: true,
  async run({ page, url }) {
    const forms = ((await page.evaluate(FRICTION_JS).catch(() => [])) as FormFacts[]) ?? [];
    const out: Finding[] = [];
    for (const f of forms) {
      const why = frictionOf(f);
      if (!why.length) continue;
      out.push({
        ...finding({
          category: "functional",
          rule: "ux:form-friction",
          severity: "low",
          title: `The "${f.what}" form asks a lot before it can be sent`,
          detail: `Usability: ${why.join("; ")}. Every extra step loses visitors before they send an enquiry. Keep the required fields to what you need to reply, and check the email after the enquiry arrives (a reply or a link), not before it can be sent.`,
          pageUrl: url,
          evidence: `${f.what}: ${f.required} required of ${f.fields} fields${f.emailCode ? "; email code before sending" : ""}${f.captcha ? "; CAPTCHA" : ""}`,
        }),
        steps: [`Open ${url}`, `Look at the "${f.what}" form`, `Count what it asks before it can be sent: ${why.join("; ")}`],
        expected: "An enquiry form asks only what is needed to reply, and can be sent in one go.",
        actual: `It asks: ${why.join("; ")}.`,
      });
    }
    return out;
  },
};
