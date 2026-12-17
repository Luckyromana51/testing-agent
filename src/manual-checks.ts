import { plainLines } from "./plain.js";
import type { Finding, ManualCheck, ManualKind, Severity } from "./types.js";

/*
 * The general rules of Lucky's sixth round (December 2026):
 * - When the tool cannot find, fill, click or get a response, the result is "Could not test" or
 *   "Needs manual check", never a High or Critical bug.
 * - A High or Critical needs a second confirmation by a different method.
 * - What is not confirmed goes to a "Needs manual check" section of the report, separate from the
 *   confirmed bugs, with 2 or 3 steps for a person to check it. It is not in the score.
 */

/** Words that say the tool itself could not act: it found nothing to press, timed out, got no answer. */
export const COULD_NOT_ACT =
  /could not (find|fill|click|press|open|load|reach|read|get|see|type|test)|couldn't (find|fill|click|open|load|reach)|did not (find|answer|respond|load)|not find\b|no answer|no response|timed? ?out|timeout \d+ ?ms exceeded|waiting for (locator|selector|element)|element is not (visible|enabled|attached|editable)|not visible|outside of the viewport|intercepts pointer events|target (page, context or browser )?(has been )?closed|net::err_|econnreset|econnrefused|socket hang up|no menu button/i;

/** Whether a message says the tool could not act (as opposed to: it acted and saw a problem). */
export const couldNotAct = (text: string | undefined): boolean => Boolean(text && COULD_NOT_ACT.test(text));

const SEVERE = new Set<Severity>(["high", "critical"]);
export const isSevere = (f: Pick<Finding, "severity">) => SEVERE.has(f.severity);

/** Marks a finding "needs manual check" (it leaves the bug list and the score at the end of the test). */
export function toManual(f: Finding, kind: ManualKind, why: string, steps?: string[]): Finding {
  f.manual = { kind, why, ...(steps?.length ? { steps } : {}) };
  return f;
}

/** Two or three steps for a person, from what the check already says. */
export function manualSteps(f: Pick<Finding, "pageUrl" | "title" | "steps" | "expected" | "viewport">): string[] {
  const where = f.viewport === "phone" ? " on a phone (or a narrow browser window)" : f.viewport === "tablet" ? " on a tablet" : "";
  const own = (f.steps ?? []).map((s) => s.replace(/\s*\(failed: .*\)$/, "")).filter((s) => !/^(take a picture|wait \d)/i.test(s));
  const out = own.length >= 2 ? own.slice(0, 2) : [`Open ${f.pageUrl}${where}`];
  out.push(f.expected ? `Check that: ${f.expected.replace(/\.$/, "")}.` : `Look for this problem: ${f.title.replace(/^Needs a manual check: /i, "")}.`);
  return out.slice(0, 3);
}

const TITLE_OF: Record<ManualKind, string> = {
  "could-not-test": "Could not test",
  "not-confirmed": "Not confirmed",
  "needs-confirmation": "Needs confirmation",
  review: "Review",
};
export const MANUAL_LABEL = TITLE_OF;

/** The "Needs manual check" item of a finding. */
export function manualOf(f: Finding): ManualCheck {
  const m = f.manual ?? { kind: "not-confirmed" as const, why: "A second, different check did not confirm it." };
  return {
    title: f.title.replace(/^Needs a manual check: /i, "").replace(/^./, (c) => c.toUpperCase()),
    kind: m.kind,
    why: m.why,
    pageUrl: f.pageUrl,
    steps: m.steps?.length ? m.steps.slice(0, 3) : manualSteps(f),
    severity: f.severity,
    rule: f.rule,
    ...(f.agent ? { agent: f.agent } : {}),
    ...(f.screenshot ? { screenshot: f.screenshot } : {}),
    ...((): { evidence?: string[] } => {
      const ev = plainLines(f.evidence, 4);
      return ev.length ? { evidence: ev } : {};
    })(),
  };
}

/**
 * The final gate of a test:
 * - a High or Critical that says the tool could not act becomes "Could not test";
 * - a High or Critical observation (the tool tried something on the page) with no second, different
 *   method that agreed becomes "Not confirmed".
 * Findings read straight from the server's answer (a missing header, a certificate, a DNS record)
 * are facts, not observations, and are not touched.
 */
export function gateSevere(findings: Finding[], observed: (f: Finding) => boolean): void {
  for (const f of findings) {
    if (f.manual || !isSevere(f)) continue;
    if (couldNotAct(`${f.title} ${f.actual ?? ""}`)) {
      toManual(f, "could-not-test", `The test could not do this step, so it is not reported as a bug: ${f.actual ?? f.title}`);
      continue;
    }
    if (!f.confirmedBy && observed(f)) toManual(f, "not-confirmed", "Seen once, but a second, different check did not confirm it, so it is not counted as a bug.");
  }
}

/**
 * Round 11 (Lucky): one status per bug. When a check's problem was confirmed on some pages and not
 * on others (an ad that rotates, a slow third party), the same bug showed both as "confirmed High"
 * and as "Not confirmed". The confirmed bug stands; the pages where the repeats did not see it are
 * named on it instead of being a second, contradicting item. Changes `findings` in place.
 */
export function oneStatus(findings: Finding[]): void {
  const confirmed = new Map<string, Finding>();
  for (const f of findings) if (!f.manual && f.confirmedBy && !confirmed.has(f.rule)) confirmed.set(f.rule, f);
  const also = new Map<string, string[]>();
  for (let i = findings.length - 1; i >= 0; i--) {
    const f = findings[i];
    if (f.manual?.kind !== "not-confirmed" || !confirmed.has(f.rule)) continue;
    also.set(f.rule, [...(also.get(f.rule) ?? []), f.pageUrl]);
    findings.splice(i, 1);
  }
  for (const [rule, pages] of also) {
    const f = confirmed.get(rule)!;
    const list = [...new Set(pages)];
    f.detail += ` Also seen once on ${list.length} other page${list.length === 1 ? "" : "s"}, where the repeats did not see it again (it may come and go): ${list.slice(0, 5).join(", ")}${list.length > 5 ? ", …" : ""}.`;
  }
}

/** Takes the "needs manual check" findings out of the list, as report items. Changes `findings` in place. */
export function splitManual(findings: Finding[]): ManualCheck[] {
  oneStatus(findings);
  const out: ManualCheck[] = [];
  for (let i = findings.length - 1; i >= 0; i--) {
    if (!findings[i].manual) continue;
    out.unshift(manualOf(findings[i]));
    findings.splice(i, 1);
  }
  // One item per check and page.
  const seen = new Set<string>();
  return out.filter((m) => {
    const k = `${m.rule}|${m.pageUrl}|${m.title}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
