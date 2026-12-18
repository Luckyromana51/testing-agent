import type { Finding, Severity } from "./types.js";

export const SEVERITY_ORDER: Severity[] = ["critical", "high", "medium", "low", "info"];

/** Numbers with their unit ("6.7 s", "20,480 ms", "25 KiB", "0.18"), which change from run to run. */
// Round 12 (Lucky 9: "2.90g / 3.76g / 3.61g CO2 per view gave separate bugs"): a number glued to a
// unit the list did not know ("2.90g") was cut at its last digit, so each value made its own bug.
const MEASURE = /\d[\d,]*(\.\d+)?\s*(ms|s|kib|kb|mib|mb|gb|g|kg|px|fps|%)?(?![a-z\d])/gi;
const BE = /\b(is|are|was|were)\b/g;

/** "places" -> "place", "boxes" -> "box", "items are" -> "item": one problem counted 1 or 8 times reads the same. */
const singular = (w: string) =>
  w.length < 4 || w.endsWith("ss") || !w.endsWith("s") ? w : /(x|ch|sh|ss)es$/.test(w) ? w.slice(0, -2) : w.slice(0, -1);

/**
 * Two findings are the same issue when they come from the same rule and their titles match once
 * numbers, units, plurals and "is/are" are ignored: "1 focused item is hidden" and "8 focused items
 * are hidden" are one issue, and so are "takes 6.7 s" and "takes 4.8 s". Measured numbers change
 * from run to run on an unchanged site, so they must never make a new issue.
 */
/**
 * One bug, many checks: the same problem seen by different checks (phone, tablet, desktop, Safari,
 * the AI review) is one bug in the report, with every page it happens on. Each family has a plain
 * title used in place of the checks' own wording.
 */
export const FAMILIES: { key: string; title: string; rules: RegExp; titles?: RegExp; anyRule?: boolean }[] = [
  {
    key: "sideways",
    title: "The page scrolls sideways on small screens",
    rules: /^(mobile-overflow|tablet-overflow|layout:phone-side-scroll|layout:sideways-at-size|browser:sideways|safari:sideways|screen:overflow|winbrowser:overflow)$/,
    titles: /scrolls? sideways|side-?scroll/i,
  },
  { key: "text-overlap", title: "Text overlaps other text", rules: /^(overlap|ui:text-overlap(-tablet|-phone)?|device:(overlap|tablet-overlap|landscape-overlap|large-text-overlap)|ui:overlap(-phone)?)$/, titles: /text (over|on top of) (other )?text|overlapping text|text overlaps/i },
  // One root cause each (Lucky, December 2026): the same broken thing reported by several checks.
  { key: "consent-agree", title: "The \"I agree\" button for the terms cannot be used", rules: /^ui:consent-(no-button|button-covered|gate)$/ },
  { key: "lookalike", title: "Lookalike domains of the site are registered by others", rules: /^lookalike:/ },
  // Round 3 (Lucky, 2 December 2026): the speed numbers are one bug, and so are the email and DNS settings.
  {
    key: "slow-load",
    title: "Pages load slowly",
    // Round 7 (Lucky): "unused JavaScript", "unused CSS" and "Modern HTTP" are causes of the same slow load.
    // Round 12 (Lucky 6: "report page weight as its own bug"): page weight is no longer a part of it.
    rules: /^(perf:(lcp|ttfb|fcp|no-cdn|no-http2|dom-size)|slow-page|lighthouse:perf-(lcp|tbt|fcp|si|mainthread-work-breakdown|bootup-time|server-response-time|render-blocking-resources|render-blocking-insight|unused-javascript|unused-css-rules|uses-http2|modern-http-insight|legacy-javascript|legacy-javascript-insight))$/,
  },
  // Round 12 (Lucky 6 and 9): page weight is its own bug; the carbon estimate comes from the same weight.
  { key: "page-weight", title: "Pages are heavy to download", rules: /^(heavy-page|carbon:heavy-page|lighthouse:perf-total-byte-weight)$/ },
  { key: "email-dns", title: "Email and DNS hardening", rules: /^(dns:.+|testssl:DNS_CAArecord)$/, titles: /\bCAA\b|\bDMARC\b|\bMTA-STS\b|\bDNSSEC\b/, anyRule: true },
  { key: "csp", title: "The Content-Security-Policy is missing or weak", rules: /^(sec:csp-weak|header:content-security-policy|missing-header:content-security-policy|sec:no-csp|lighthouse:csp-xss)$/, titles: /content.security.policy|\bCSP\b(?!.*violation)/i, anyRule: true },
  { key: "weak-tls", title: "The HTTPS settings still allow old or weak encryption", rules: /^testssl:(cipherlist_|cipher_|FS|BREACH|LUCKY13|SWEET32|BEAST|ROBOT|POODLE|FREAK|LOGJAM|DROWN|RC4|CRIME|TLS_session_ticket|session_ticket|SSLv|TLS1$|TLS1_1|secure_client_renego|renegotiation)/ },
  { key: "small-targets", title: "Buttons and links are too small to tap", rules: /^(small-tap-targets|tablet-small-targets|small-target|device:small-target|screen:tiny-target|axe:target-size)$/ },
  { key: "contrast", title: "Some text has too little contrast to read easily", rules: /^(low-contrast|axe:color-contrast|device:low-contrast)$/ },
  { key: "focus-visible", title: "Keyboard users cannot see which item is selected", rules: /^(a11y:focus-not-visible|screen:no-focus)$/ },
  { key: "small-text", title: "Text is too small to read on a phone", rules: /^(mobile-small-text|a11y2:tiny-font)$/ },
  // Round 7: the AI tester's signed-in tasks and the app checks that see the same problem are one bug.
  { key: "private-page-public", title: "A signed-in page opens without signing in", rules: /^(app:private-page-public|ai-tester:signed-out-blocked)$/ },
  { key: "role-forbidden", title: "A role can open a screen it must not open", rules: /^(app:role-forbidden-screen|ai-tester:role-access)$/ },
  // Round 4 (Lucky, 2 December 2026): the missing items of one privacy notice are one bug, not six.
  // Round 10 (Lucky: "Show only the items really missing"): only missing items; the notice's length
  // (readability), its languages and a GDPR-only wording are their own bugs.
  { key: "privacy-notice", title: "The privacy notice is missing items India's DPDP Act asks for", rules: /^dpdp:notice-no-.+$/ },
  // Round 11 (Lucky A13: "Merge HTML validator messages into one bug with a list, the two 'appears
  // only after JavaScript runs' bugs, the two 'form asks for email with no privacy link' bugs").
  { key: "html-errors", title: "The HTML has errors (W3C checker)", rules: /^html:error$/ },
  { key: "js-only", title: "Content and links appear only after JavaScript runs", rules: /^seo:(js-only-content|js-only-links|js-only-tags|content-needs-js|links-need-js)$/ },
  { key: "form-no-notice", title: "Forms ask for personal details with no link to the privacy notice", rules: /^dpdp:form-no-notice$/ },
];

/** The family a finding belongs to, if any. AI-review titles join a family by their wording. */
export function familyOf(f: Pick<Finding, "rule" | "title">): (typeof FAMILIES)[number] | undefined {
  // CSP violations in the console are a different problem from a weak policy: never joined.
  if (/csp-violation/.test(f.rule)) return undefined;
  return FAMILIES.find((x) => x.rules.test(f.rule) || (x.titles && (x.anyRule || f.rule.startsWith("ux:")) && x.titles.test(f.title)));
}

export function issueKey(f: Pick<Finding, "rule" | "title">): string {
  const fam = familyOf(f);
  if (fam) return `family:${fam.key}`;
  const words = f.title
    .toLowerCase()
    .replace(MEASURE, "#")
    .replace(BE, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.replace(/^([^a-z#]*)([a-z]+)([^a-z]*)$/, (_m, a: string, b: string, c: string) => a + singular(b) + c));
  return `${f.rule}|${words.join(" ")}`;
}

/** The key the platform used before numbers' units and plurals were ignored, to match older issues. */
export function oldIssueKey(f: Pick<Finding, "rule" | "title">): string {
  return `${f.rule}|${f.title.replace(/\d+(\.\d+)?/g, "#")}`;
}

export interface IssueGroup {
  key: string;
  /** The most severe finding in the group, used for its title and text. */
  first: Finding;
  severity: Severity;
  items: Finding[];
  /** Distinct pages the issue was found on. */
  pages: string[];
}

/** Groups findings into distinct issues, worst first, then by how many pages they affect. */
export function groupFindings(findings: Finding[]): IssueGroup[] {
  const groups = new Map<string, IssueGroup>();
  for (const f of findings) {
    const key = issueKey(f);
    const fam = familyOf(f);
    const shown = fam ? { ...f, title: fam.title } : f;
    const g = groups.get(key);
    if (!g) {
      groups.set(key, { key, first: shown, severity: f.severity, items: [f], pages: [f.pageUrl] });
      continue;
    }
    g.items.push(f);
    if (!g.pages.includes(f.pageUrl)) g.pages.push(f.pageUrl);
    if (SEVERITY_ORDER.indexOf(f.severity) < SEVERITY_ORDER.indexOf(g.severity)) {
      g.severity = f.severity;
      g.first = shown;
    }
  }
  return [...groups.values()].sort(
    (a, b) =>
      SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity) || b.pages.length - a.pages.length,
  );
}
