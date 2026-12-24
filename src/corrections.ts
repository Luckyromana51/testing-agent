/**
 * Checks the tool corrected because they gave false alarms, release by release.
 *
 * Round 10 (Lucky: "'undefined' and 'Book a meeting' are listed under 'Fixed' but they were false
 * alarms. Show 'Removed (false alarm)' separately"). When a bug that an older version of the tool
 * reported disappears because its check was corrected, nothing on the site was fixed: the report
 * lists it under "Removed (false alarm): the check was corrected", never under "Fixed".
 *
 * Every release that corrects a check adds a line here and raises CHECKS_VERSION. Each test keeps
 * the version it ran with, so a bug last seen by an older version is matched against the
 * corrections made since.
 */

export const CHECKS_VERSION = 13;

export interface Correction {
  /** The CHECKS_VERSION that first had the corrected check. */
  version: number;
  /** The rules (rule of the finding, before "@") whose false alarms the correction removed. */
  rule: RegExp;
  /** What was corrected, in plain words. */
  what: string;
}

export const CORRECTIONS: Correction[] = [
  { version: 9, rule: /^content:broken-value$/, what: 'the words "undefined" and "NaN" inside normal sentences are no longer taken for broken values' },
  { version: 9, rule: /^ai-tester:book-meeting$/, what: 'a "Book a meeting" button that opens a booking wizard (with an email Verify step) is a pass' },
  { version: 9, rule: /^ai-tester:main-menu$/, what: "the main menu is read from the page, dropdowns and footer links included" },
  { version: 9, rule: /^seo:nap-phone-mismatch$/, what: "numbers inside file addresses (style.css?v=...) are not phone numbers" },
  { version: 9, rule: /^dpdp:notice-no-grievance$/, what: 'a "questions and grievances" section with a Grievance Officer counts' },
  { version: 10, rule: /^ai-tester:(contact-(validation|submit|spam)|form-(combos|offline|server-error|formats|timeout)|double-submit|refresh-after-submit|back-after-submit|slow-server|retry-after-error)$/, what: "form tests fill every field, change one, and read that field's own message" },
  { version: 10, rule: /^ai-tester:cookie-banner$/, what: 'a form\'s own "I agree to the terms" box is no longer taken for the cookie banner' },
  { version: 10, rule: /^cache:immutable-unversioned$/, what: "versions in folder names, query strings and hashes count as versioned file names" },
  { version: 10, rule: /^surface:exposed-non-production$/, what: "a public demo gallery is a Low check-it-is-meant-to-be-public note, not an exposed staging host" },
  { version: 10, rule: /^lookalike:registered$/, what: "a parked look-alike domain is Medium; a registrar's default mail records do not prove working mail" },
  { version: 10, rule: /^(dpdp:notice-[a-z-]+|family:privacy-notice)$/, what: "the privacy notice card lists only what is really missing" },
  { version: 10, rule: /^seo:no-localbusiness-schema$/, what: "LocalBusiness schema is asked for only on sites with a physical address" },
  { version: 10, rule: /^ui:long-lines$/, what: "line length on Hindi and other Indian-script text is measured by the column's width, not characters" },
  // Practice-site runs (the-internet, Sauce Demo, Juice Shop, W3C's BAD demo), 11 December 2026.
  { version: 11, rule: /^(page-error-status|broken-link|page-load-failed)$/, what: "a page that asks for a password (401) and a link that downloads a file are not broken pages; a link is opened as the site wrote it (with its trailing slash)" },
  { version: 11, rule: /^(sec:no-https|sec:password-over-http|sec:hsts-missing|sec:no-https-redirect|seo:sitemap-wrong-host)$/, what: "on a copy of the site on this computer or a private network, HTTPS and sitemap checks are a note to check the live site" },
  { version: 11, rule: /^a11y:keyboard-trap$/, what: "focus inside a shadow root and the parts of a date or time box are not a keyboard trap" },
  { version: 11, rule: /^(media:[a-z-]+|mediaa11y:no-captions|videoseo:no-schema)$/, what: "a camera preview or a video player with no file set is not a video that fails to play" },
  { version: 11, rule: /^dpdp:english-only$/, what: '"privacy notice only in English" is said only when there is a privacy notice' },
  { version: 11, rule: /^visual:[a-z-]+$/, what: "each screen of a one-page app (#/...) is compared with its own approved picture" },
  { version: 11, rule: /^ai-tester:(contact-[a-z]+|form-[a-z-]+|search-nothing)$/, what: 'a one-field chat box is not a contact form, and "No examples match." counts as a no-results message' },
  // Round 11 (Lucky, 2026-12-17).
  { version: 12, rule: /^surface:[a-z-]+$|^lookalike:[a-z-]+$|^email:[a-z0-9-]+$|^infra:domain-expiring$/, what: "a site on a shared platform (myshopify.com, hostingersite.com, a blog host) is tested by its exact address only: the platform's other names and its domain records belong to the platform" },
  { version: 12, rule: /^testssl:ipv4_in_header$/, what: 'a number like "1.0.1.1" in a CDN cookie is not a server address; only a private address in the headers is reported' },
  { version: 12, rule: /^ai-tester:(filters-sort|contact-[a-z]+|form-[a-z-]+|signup-validation|newsletter|double-submit|search-nothing|forgot-password-link|ai-goal)$/, what: "a program error of the test itself (a sort list it could not use) is \"Could not test (tool error)\", never the site's bug; hidden honeypot fields are no longer filled" },
  { version: 12, rule: /^(form:[a-z-]+|forms:[a-z-]+)$/, what: "hidden anti-spam (honeypot) fields are never filled or reported" },
  { version: 12, rule: /^hack:hidden-iframe$/, what: "hidden frames of known ad, analytics and consent services are a Low privacy note, not a malware sign" },
  { version: 12, rule: /^track:(ga4-silent|no-consent-mode|double-page-view)$/, what: "the real tag type is read first: a Universal Analytics site gets its own finding, not the GA4 checks" },
  { version: 12, rule: /^(small-tap-targets|tablet-small-targets)$/, what: "spans in a PDF preview, a canvas or an editor are not tap targets" },
  { version: 12, rule: /^(perf:hanging-request|page-load-failed)$/, what: "a request slow only while the test loaded the site is timed again alone (3 runs) before it is reported, and a download link is not a failed page" },
  { version: 12, rule: /^ux:(review|ai-review)$/, what: '"no links" is not a dead end on a sign-in screen' },
  // Round 12 (Lucky's demo gallery list, 18 and 24 December 2026).
  { version: 13, rule: /^(ui:intrusive-popup|ui:sticky-cover|a11y:focus-obscured)$/, what: "a full-screen 3D stage under see-through text, an app's own box or side rail, and a panel the link itself opens (?assistant=1) are not pop-ups or covering bars" },
  { version: 13, rule: /^visual:[a-z-]+$/, what: "each view is compared with its approved picture once per test: two links that land on the same address are not two changes" },
  { version: 13, rule: /^dark:fake-timer$/, what: "a seat, booking or session hold that counts down is not a fake offer countdown" },
  { version: 13, rule: /^(heavy-page|carbon:heavy-page|lighthouse:perf-total-byte-weight)$/, what: "page weight and CO2 are one bug, with a weight limit that follows the site's purpose" },
  { version: 13, rule: /^media:does-not-play$/, what: "a muted film the page drives itself (hidden from screen readers, or with no controls) is not a player, and a file that loads is not a broken player" },
  { version: 13, rule: /^mediaa11y:no-captions$/, what: "a muted video with no controls (no sound to turn on) or one hidden from screen readers needs no captions" },
  { version: 13, rule: /^ai-tester:main-menu$/, what: "menu labels are matched by their words; counts such as (12) are ignored" },
];

/** The rule of a history rule key ("rule|title words@template" or "rule@template"). Pure. */
const ruleOf = (key: string) => {
  const at = key.lastIndexOf("@");
  return (at < 0 ? key : key.slice(0, at)).split("|")[0];
};

/**
 * The correction that explains why a bug last seen with checks version `from` is gone now, if any.
 * Tests from before versions were kept count as version 8. Pure, for tests.
 */
export function correctionFor(ruleKeys: string[], from: number | undefined, to: number = CHECKS_VERSION): Correction | undefined {
  const since = from ?? 8;
  if (since >= to) return undefined;
  return CORRECTIONS.find((c) => c.version > since && c.version <= to && ruleKeys.some((k) => c.rule.test(ruleOf(k))));
}
