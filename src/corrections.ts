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

export const CHECKS_VERSION = 10;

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
