import { accessibilityFindings, tapTargetFindings } from "../../runner/checks/accessibility.js";
import { collectSeoFacts, seoFindings } from "../../runner/checks/seo.js";
import { cookieFindings, headerFindings } from "../../runner/checks/security.js";
import { finding } from "../../runner/finding.js";
import { PUBLIC_WEB_PRODUCTS, WEB_PRODUCTS } from "../../products.js";
import type { Finding } from "../../types.js";
import type { PageAgent } from "../types.js";
import { toManual } from "../../manual-checks.js";

export const seoAgent: PageAgent = {
  id: "web.seo",
  name: "On-page SEO",
  description: "Title, meta description, headings, image alt text, canonical, language, viewport, noindex and social sharing tags.",
  category: "seo",
  engine: "web",
  products: PUBLIC_WEB_PRODUCTS,
  stage: "page",
  skipErrorPages: true,
  async run({ page, url, site }) {
    const facts = await collectSeoFacts(page);
    site.seo.set(url, { title: facts.title, description: facts.description, canonical: facts.canonical });
    return seoFindings(url, facts);
  },
};

export const accessibilityAgent: PageAgent = {
  id: "web.accessibility",
  name: "Accessibility (WCAG 2.2)",
  description: "Runs the axe-core rules for WCAG 2.0 to 2.2, levels A and AA: contrast, labels, alt text, keyboard names and more.",
  category: "accessibility",
  engine: "web",
  products: WEB_PRODUCTS,
  stage: "page",
  skipErrorPages: true,
  run: ({ page, url }) => accessibilityFindings(page, url),
};

export const securityHeadersAgent: PageAgent = {
  id: "web.security-headers",
  name: "Security headers and cookies",
  description: "Reads the server's security headers (HTTPS, HSTS, CSP, clickjacking, nosniff, referrer) and cookie flags. Passive only.",
  category: "security",
  engine: "web",
  products: WEB_PRODUCTS,
  stage: "page",
  async run({ url, response, isFirst, browser }) {
    if (!isFirst || !response) return [];
    return [...headerFindings(url, response.headers()), ...cookieFindings(url, await browser.cookies(url))];
  },
};

export const mobileAgent: PageAgent = {
  id: "web.mobile",
  name: "Phone layout",
  description: "Resizes to a 390 px phone: sideways scrolling, tap targets that are too small or too close (WCAG 2.2), and text too small to read.",
  category: "mobile",
  engine: "web",
  products: WEB_PRODUCTS,
  stage: "mobile",
  skipErrorPages: true,
  async run({ page, url }) {
    const out: Finding[] = [];
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    if (overflow > 5) {
      // Round 8 (Lucky: "page scrolls sideways came back after it was fixed"): measured again alone,
      // 3 times on a fresh phone-sized page, nothing clicked; the middle number counts. Runs that
      // disagree go to "needs confirmation" instead of the bug list.
      const runs = await overflowRuns(page, url);
      const mid = runs.length ? [...runs].sort((a, b) => a - b)[Math.floor(runs.length / 2)] : overflow;
      const wide = runs.filter((x) => x > 5).length;
      if (runs.length >= 2 && wide === 0) return [...out, ...(await restOfMobile(page, url))];
      const culprit = await widestElement(page);
      const f = finding({
        category: "mobile",
        rule: "mobile-overflow",
        severity: "medium",
        title: `Page scrolls sideways on phones (${mid}px too wide)`,
        detail: `Some element is wider than a 390px phone screen.${culprit ? ` The widest: ${culprit}.` : ""} Check fixed widths, large images and tables.`,
        pageUrl: url,
        evidence: `Measured alone 3 times at 390 x 844 (fresh page, nothing clicked): ${runs.length ? runs.map((x) => `${x}px`).join(", ") : "not measured again"}; during the main test: ${overflow}px.${culprit ? ` Widest element: ${culprit}.` : ""}`,
      });
      f.steps = [`Open ${url} on a phone (or a browser window 390 px wide)`, "Swipe the page left and right", "See whether the page moves sideways"];
      f.expected = "The page fits the phone's width: it does not move sideways.";
      f.actual = `The page is ${mid}px wider than the screen (middle of ${runs.length || 1} measurement${runs.length === 1 ? "" : "s"}).`;
      if (runs.length >= 2) {
        f.measure = { values: runs, median: mid, limit: 5, alone: true };
        f.reproduced = { tries: runs.length, failed: wide };
      }
      if (runs.length >= 2 && wide < runs.length) toManual(f, "needs-confirmation", `The 3 measurements disagree (${runs.map((x) => `${x}px`).join(", ")}): the page scrolled sideways in ${wide} of ${runs.length}. A person should check it on a phone before it counts as a bug.`, f.steps);
      out.push(f);
    }
    return [...out, ...(await restOfMobile(page, url))];
  },
};

/** Round 8: how far the page is too wide, measured 3 times on fresh phone-sized pages (nothing clicked). */
async function overflowRuns(page: import("playwright").Page, url: string): Promise<number[]> {
  const out: number[] = [];
  for (let i = 0; i < 3; i++) {
    const p = await page.context().newPage().catch(() => undefined);
    if (!p) break;
    try {
      await p.setViewportSize({ width: 390, height: 844 });
      await p.goto(url, { waitUntil: "load", timeout: 30_000 });
      await p.waitForTimeout(1200);
      out.push(Math.max(0, Math.round(await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth))));
    } catch {
      /* a failed load is not a measurement */
    } finally {
      await p.close().catch(() => {});
    }
  }
  return out;
}

/** The element that sticks out furthest on the right, described the way a developer finds it. */
async function widestElement(page: import("playwright").Page): Promise<string> {
  return (await page
    .evaluate(`(function () {
      var w = document.documentElement.clientWidth, best = null, right = w + 5;
      var els = document.querySelectorAll("body *");
      for (var i = 0; i < els.length && i < 4000; i++) {
        var r = els[i].getBoundingClientRect();
        if (r.width < 2 || r.height < 2) continue;
        if (r.right > right) { right = r.right; best = els[i]; }
      }
      if (!best) return "";
      var d = best.tagName.toLowerCase() + (best.id ? "#" + best.id : "") + (typeof best.className === "string" && best.className.trim() ? "." + best.className.trim().split(/\s+/).slice(0, 2).join(".") : "");
      var t = (best.innerText || best.getAttribute("alt") || best.getAttribute("src") || "").replace(/\s+/g, " ").trim().slice(0, 40);
      return d + (t ? ' ("' + t + '")' : "") + ", " + Math.round(right - w) + "px past the right edge";
    })()`)
    .catch(() => "")) as string;
}

/** The rest of the phone checks: small text and tap targets. */
async function restOfMobile(page: import("playwright").Page, url: string): Promise<Finding[]> {
  const out: Finding[] = [];
  {
    // Text smaller than 12px on a phone is hard to read. Count visible text blocks only.
    const tiny = (await page.evaluate(`(function () {
      var n = 0, samples = [];
      var els = document.querySelectorAll("p, li, span, a, td, label, small");
      for (var i = 0; i < els.length && i < 3000; i++) {
        var el = els[i];
        var own = "";
        for (var c = el.firstChild; c; c = c.nextSibling) if (c.nodeType === 3) own += c.textContent;
        own = own.trim();
        if (own.length < 20) continue;
        var r = el.getBoundingClientRect();
        if (!r.width || !r.height) continue;
        var size = parseFloat(getComputedStyle(el).fontSize);
        if (size && size < 12) { n++; if (samples.length < 3) samples.push(size + "px: " + own.slice(0, 60)); }
      }
      return { n: n, samples: samples };
    })()`)) as { n: number; samples: string[] };
    if (tiny.n >= 3) {
      out.push(
        finding({
          category: "mobile",
          rule: "mobile-small-text",
          severity: "low",
          title: `${tiny.n} blocks of text smaller than 12px on phones`,
          detail: "Small text is hard to read on a phone. Use at least 14px for body text and 12px for footnotes.",
          pageUrl: url,
          evidence: tiny.samples.join("\n"),
        }),
      );
    }
    // axe's WCAG 2.2 target-size rule, run at phone width. Unlike a plain size count it skips
    // links inside sentences and small targets that have enough space around them.
    out.push(...(await tapTargetFindings(page, url)));
  }
  return out;
}

// ---------------------------------------------------------------------------------------------

/**
 * Round 9 (Lucky: "Automating an undefined lifecycle stage" is a heading, not a bug): a value that
 * looks like code output, never the word inside a sentence. `text` is the text node, `whole` the
 * whole text of the element it sits in. Pure, for tests.
 */
export function codeLikeValue(text: string, whole: string): boolean {
  const t = text.trim();
  const w = whole.replace(/\s+/g, " ").trim();
  if (/\[object Object\]/.test(t)) return true;
  // A whole element (a price, a name, a count) that says only undefined, NaN or null.
  if (/^(undefined|NaN|null)$/.test(w)) return true;
  // Money or a percentage that failed to calculate: "$NaN", "₹ NaN", "NaN%", "Rs. undefined".
  if (/(?:[$₹€£]|\bRs\.?|\bINR)\s?(NaN|undefined)\b|\bNaN\s?%/.test(t)) return true;
  // Two empty values in a row ("undefined undefined" for a first and last name), or "NaN NaN".
  if (/\b(undefined|NaN)\s+(undefined|NaN)\b/.test(t)) return true;
  // A short label with an empty value: "Total: NaN", "Name: undefined".
  if (/^[^.!?]{1,30}:\s*(undefined|NaN|null)$/.test(w)) return true;
  // A value glued into a template: "Hello undefined,", "undefined items", "NaN days" in a short element.
  if (w.length <= 30 && /^(hello|hi|dear|welcome)\s+undefined\b|^(undefined|NaN)\s+(items?|days?|hours?|results?|products?|left)\b/i.test(w)) return true;
  return false;
}

/** Text left over from development: lorem ipsum, {{template}} tags, "undefined" and "NaN". */
export const contentAgent: PageAgent = {
  id: "web.content",
  name: "Content mistakes",
  description: 'Finds leftovers visitors should never see: lorem ipsum, unfilled {{template}} tags, "undefined", "NaN" or "[object Object]" on the page, and an out-of-date copyright year.',
  category: "functional",
  engine: "web",
  products: WEB_PRODUCTS,
  stage: "page",
  skipErrorPages: true,
  async run({ page, url }) {
    // Only visible prose counts: code examples (pre, code), form fields and scripts often show
    // {{ tags }} or "undefined" on purpose, as on a developer blog or a template guide.
    const facts = (await page.evaluate(`(function () {
      var parts = [];
      var size = 0;
      var bad = [];
      var skip = "script,style,noscript,template,pre,code,kbd,samp,var,textarea,[contenteditable],[translate=no]";
      var walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      var node;
      while ((node = walker.nextNode()) && size < 200000) {
        var t = (node.textContent || "").trim();
        var parent = node.parentElement;
        if (!t || !parent || parent.closest(skip)) continue;
        if (!parent.getClientRects().length) continue;
        parts.push(t);
        size += t.length + 1;
        if (bad.length < 20 && /undefined|NaN|null|\\[object/.test(t))
          bad.push({ text: t.slice(0, 120), whole: (parent.innerText || t).slice(0, 200) });
      }
      return { text: parts.join("\\n"), bad: bad };
    })()`)) as { text: string; bad: { text: string; whole: string }[] };
    // Round 9: only values that look like code output count, never the word inside a sentence.
    const broken = facts.bad.filter((b) => codeLikeValue(b.text, b.whole)).map((b) => b.whole.replace(/\s+/g, " ").slice(0, 80));

    const out: Finding[] = [];
    const add = (rule: string, severity: Finding["severity"], title: string, detail: string, evidence?: string) =>
      out.push(finding({ category: "functional", rule, severity, title, detail, pageUrl: url, evidence }));

    const lorem = facts.text.match(/.{0,40}\b(lorem ipsum|dolor sit amet)\b.{0,40}/i);
    if (lorem) {
      add("content:placeholder", "medium", "Placeholder text (lorem ipsum) on the page", "Dummy text from the design stage was never replaced with real content.", lorem[0]);
    }
    const token = facts.text.match(/\{\{\s*[\w.]+\s*\}\}|\{%\s*\w+[^%]*%\}|%%[A-Z_]+%%|\[\[[\w.]+\]\]/);
    if (token) {
      add("content:template-tag", "medium", "Unfilled template tag on the page", "A placeholder such as {{name}} is shown instead of real data. The template or the data behind it is broken.", token[0]);
    }
    if (broken.length) {
      add(
        "content:broken-value",
        "medium",
        'The page shows "undefined", "NaN" or "[object Object]"',
        "A value failed to load or calculate and the raw programming value is shown to visitors. This often hits prices, totals and names.",
        [...new Set(broken)].slice(0, 5).map((b) => `Shown: "${b}"`).join("\n"),
      );
    }
    const now = new Date();
    const years = [...facts.text.matchAll(/(?:©|&copy;|copyright)\s*(?:\d{4}\s*[-–]\s*)?(\d{4})/gi)].map((m) => Number(m[1]));
    const latest = Math.max(0, ...years);
    if (latest >= 1990 && latest < now.getFullYear() && now.getMonth() >= 1) {
      add("content:copyright-old", "low", `Copyright year is ${latest}`, "An old year in the footer makes the site look unmaintained. Show the current year (most site builders can do this automatically).", `© ${latest}`);
    }
    return out;
  },
};

export const formsAgent: PageAgent = {
  id: "web.forms",
  name: "Forms",
  description: "Checks forms: passwords on pages without HTTPS, data sent over plain HTTP, fields that would not be submitted, and email fields that show the wrong phone keyboard.",
  category: "functional",
  engine: "web",
  products: WEB_PRODUCTS,
  stage: "page",
  skipErrorPages: true,
  async run({ page, url }) {
    const forms = (await page.evaluate(`(function () {
      var out = [];
      var forms = document.querySelectorAll("form");
      for (var i = 0; i < forms.length && i < 50; i++) {
        var f = forms[i];
        var actionAttr = f.getAttribute("action");
        var fields = f.querySelectorAll("input, select, textarea");
        var unnamed = 0, unnamedList = [], password = false, emailAsText = [];
        // Forms sent by a script (page builders, React, HubSpot, Contact Form 7 with Ajax) read the
        // fields themselves, so a missing name may not lose anything.
        var scripted = !!(f.getAttribute("onsubmit") || f.matches("[data-ajax], [data-react], .elementor-form, .wpcf7-form, .hs-form, .hbspt-form, .wpforms-form, .gform_wrapper form, [x-data], [data-action]"));
        for (var j = 0; j < fields.length; j++) {
          var el = fields[j];
          var type = (el.getAttribute("type") || "text").toLowerCase();
          if (/^(submit|button|reset|image|hidden)$/.test(type)) continue;
          if (type === "password") password = true;
          // Fields a browser would not send anyway (disabled, hidden honeypots, fields of another
          // form) are not counted; the rest are listed so the exact element can be checked.
          var gone = el.disabled || (el.getAttribute("form") && el.getAttribute("form") !== f.id) || !(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
          if (!el.getAttribute("name") && !gone) { unnamed++; if (unnamedList.length < 6) unnamedList.push(el.tagName.toLowerCase() + "[type=" + type + "]" + (el.id ? "#" + el.id : "") + (el.getAttribute("placeholder") ? ' placeholder="' + el.getAttribute("placeholder").slice(0, 40) + '"' : "") + (el.getAttribute("aria-label") ? ' aria-label="' + el.getAttribute("aria-label").slice(0, 40) + '"' : "")); }
          var hint = ((el.getAttribute("name") || "") + " " + (el.id || "") + " " + (el.getAttribute("placeholder") || "") + " " + (el.getAttribute("autocomplete") || "")).toLowerCase();
          if (el.tagName === "INPUT" && type === "text" && /e-?mail/.test(hint)) emailAsText.push(el.getAttribute("name") || el.id || "email");
        }
        out.push({ action: actionAttr ? f.action : "", hasAction: !!actionAttr && !/^(#|javascript:)/i.test(actionAttr), method: (f.getAttribute("method") || "get").toLowerCase(), unnamed: unnamed, unnamedList: unnamedList, scripted: scripted, fields: fields.length, password: password, emailAsText: emailAsText, id: f.id || f.getAttribute("name") || ("form " + (i + 1)) });
      }
      return out;
    })()`)) as {
      action: string;
      hasAction: boolean;
      method: string;
      unnamed: number;
      unnamedList: string[];
      scripted: boolean;
      fields: number;
      password: boolean;
      emailAsText: string[];
      id: string;
    }[];

    const out: Finding[] = [];
    const add = (category: Finding["category"], rule: string, severity: Finding["severity"], title: string, detail: string, evidence?: string) =>
      out.push(finding({ category, rule, severity, title, detail, pageUrl: url, evidence }));
    const pageIsHttps = url.startsWith("https://");

    for (const f of forms) {
      if (f.password && !pageIsHttps) {
        add("security", "sec:password-over-http", "critical", "Password field on a page without HTTPS", "Passwords typed here travel unencrypted and can be read on public Wi-Fi. Serve this page over HTTPS.", f.id);
      }
      if (pageIsHttps && f.hasAction && f.action.startsWith("http://")) {
        add("security", "sec:form-over-http", "high", "Form sends data over plain HTTP", "The page is secure but the form posts to an http:// address, so what visitors type is sent unencrypted. Change the form action to https://.", `${f.id}: ${f.action}`);
      }
      if (f.hasAction && f.method === "post" && f.unnamed > 0) {
        add(
          "functional",
          "forms:unnamed-fields",
          f.scripted ? "low" : "medium",
          `${f.unnamed} form field(s) have no name and will not be sent`,
          f.scripted
            ? "These fields have no name attribute. The form looks like it is sent by a script, which may read them anyway: send a test entry and check it arrives complete before changing anything."
            : "Browsers only submit fields that have a name attribute, so whatever visitors type in these is lost. Send a test entry to confirm, then add a name to each field.",
          `Form "${f.id}" → ${f.action}\nFields with no name: ${f.unnamedList.join("; ")}`,
        );
      }
      if (f.emailAsText.length) {
        add("mobile", "forms:email-type", "low", "Email field uses a plain text box", 'Use <input type="email"> so phones show the @ keyboard and the browser checks the address.', f.emailAsText.join(", "));
      }
    }
    return out;
  },
};

// ---------------------------------------------------------------------------------------------

/** Known analytics, advertising and session-recording hosts. */
const TRACKERS: [RegExp, string][] = [
  [/(^|\.)google-analytics\.com$|(^|\.)googletagmanager\.com$|(^|\.)analytics\.google\.com$/, "Google Analytics / Tag Manager"],
  [/(^|\.)doubleclick\.net$|(^|\.)googleadservices\.com$|(^|\.)googlesyndication\.com$/, "Google Ads"],
  [/(^|\.)connect\.facebook\.net$/, "Meta (Facebook) Pixel"],
  [/(^|\.)hotjar\.com$|(^|\.)hotjar\.io$/, "Hotjar"],
  [/(^|\.)clarity\.ms$/, "Microsoft Clarity"],
  [/(^|\.)bat\.bing\.com$/, "Microsoft Ads"],
  [/(^|\.)snap\.licdn\.com$|(^|\.)px\.ads\.linkedin\.com$/, "LinkedIn Insight"],
  [/(^|\.)analytics\.tiktok\.com$/, "TikTok Pixel"],
  [/(^|\.)mc\.yandex\.ru$/, "Yandex Metrica"],
  [/(^|\.)mixpanel\.com$/, "Mixpanel"],
  [/(^|\.)cdn\.segment\.com$|(^|\.)api\.segment\.io$/, "Segment"],
];

/** Names of the trackers among the requested URLs. */
export function trackersIn(urls: string[]): string[] {
  const found = new Set<string>();
  for (const u of urls) {
    let host = "";
    try {
      host = new URL(u).hostname;
    } catch {
      continue;
    }
    for (const [re, name] of TRACKERS) if (re.test(host)) found.add(name);
  }
  return [...found];
}

export const privacyAgent: PageAgent = {
  id: "web.privacy",
  name: "Privacy and cookie consent",
  description: "Lists the analytics and ad trackers the site loads, and checks there is a cookie consent banner when it does (GDPR, India's DPDP Act).",
  category: "security",
  engine: "web",
  products: WEB_PRODUCTS,
  stage: "end",
  async run({ page, url, isFirst, signals }) {
    if (!isFirst) return [];
    const trackers = trackersIn(signals.requests);
    if (!trackers.length) return [];
    const hasConsent = (await page.evaluate(`(function () {
      var cmp = /cookiebot|onetrust|cookieyes|iubenda|termly|complianz|usercentrics|quantcast|didomi|cookie-?law|osano|klaro|tarteaucitron|consent/i;
      var scripts = document.querySelectorAll("script[src]");
      for (var i = 0; i < scripts.length; i++) if (cmp.test(scripts[i].src)) return true;
      var els = document.querySelectorAll("[id*=cookie i], [class*=cookie i], [id*=consent i], [class*=consent i], [aria-label*=cookie i]");
      for (var j = 0; j < els.length; j++) if (els[j].getClientRects().length) return true;
      return /accept (all )?cookies|cookie (settings|preferences)|we use cookies/i.test(document.body ? document.body.innerText : "");
    })()`)) as boolean;
    if (hasConsent) return [];
    return [
      finding({
        category: "security",
        rule: "privacy:no-consent",
        severity: "medium",
        title: "Tracking starts without a cookie consent banner",
        detail: "The site loads trackers but shows no way to accept or refuse them. The EU's GDPR and India's DPDP Act expect consent first. Add a consent banner and load trackers only after visitors agree (Google Consent Mode can help).",
        pageUrl: url,
        evidence: trackers.join("\n"),
      }),
    ];
  },
};

export const structuredDataAgent: PageAgent = {
  id: "web.structured-data",
  name: "Structured data",
  description: "Checks schema.org JSON-LD for syntax errors, and that store product pages describe their product for Google rich results.",
  category: "seo",
  engine: "web",
  products: PUBLIC_WEB_PRODUCTS,
  stage: "page",
  skipErrorPages: true,
  async run({ page, url, product }) {
    const data = (await page.evaluate(`(function () {
      var blocks = [];
      var s = document.querySelectorAll('script[type="application/ld+json"]');
      for (var i = 0; i < s.length; i++) blocks.push(s[i].textContent || "");
      var og = document.querySelector('meta[property="og:type"]');
      return { blocks: blocks, ogType: og ? og.getAttribute("content") : "", hasPrice: !!document.querySelector('[itemprop="price"], .price, .woocommerce-Price-amount, [data-product-price]') };
    })()`)) as { blocks: string[]; ogType: string; hasPrice: boolean };

    const out: Finding[] = [];
    const types: string[] = [];
    const broken: string[] = [];
    for (const b of data.blocks) {
      try {
        const json = JSON.parse(b);
        const nodes = [json, ...(Array.isArray(json) ? json : []), ...(json?.["@graph"] ?? [])];
        for (const n of nodes) {
          const t = n?.["@type"];
          if (t) types.push(...(Array.isArray(t) ? t : [t]));
        }
      } catch (e) {
        broken.push(`${(e as Error).message.slice(0, 80)}: ${b.trim().slice(0, 80)}`);
      }
    }
    if (broken.length) {
      out.push(
        finding({
          category: "seo",
          rule: "seo:structured-data-invalid",
          severity: "medium",
          title: "Structured data (JSON-LD) has a syntax error",
          detail: "Google ignores structured data it cannot read, so rich results (stars, prices, FAQs) will not show. Test it at search.google.com/test/rich-results and fix the JSON.",
          pageUrl: url,
          evidence: broken.join("\n"),
        }),
      );
    }
    const looksLikeProduct = /product/i.test(data.ogType) || (/\/products?\//i.test(new URL(url).pathname) && data.hasPrice);
    if (product === "ecommerce" && looksLikeProduct && !types.some((t) => /product/i.test(String(t)))) {
      out.push(
        finding({
          category: "seo",
          rule: "seo:product-schema-missing",
          severity: "low",
          title: "Product page has no Product structured data",
          detail: "Without schema.org/Product, Google cannot show price, stock and reviews in search results. Shopify themes and WooCommerce SEO plugins can add it.",
          pageUrl: url,
        }),
      );
    }
    return out;
  },
};
