import { registrableDomain } from "./agents/web/domain.js";
import type { SiteSnapshot } from "./history.js";
import { scoreFindings } from "./runner/score.js";
import type { Category, ScanResult } from "./types.js";

/*
 * Round 7 (Lucky, December 2026): lookalike domains, DNS and email records, and demo or staging
 * hosts belong to the domain (glvinfotechsolutions.com), not to each site on it. They appeared in
 * every site's report (the main site, team., the demo host...). Now they are shown once per
 * domain: the main site's report keeps them; a sub-site's report lists them in one line when
 * another site of the same domain reported them in the last 30 days, out of its bugs and score.
 */

export const DOMAIN_RULE = /^(dns:|lookalike:|testssl:DNS_CAArecord$|infra:domain-expir|surface:|hostinger:(dns-|domain-))/;

export const isDomainRule = (rule: string) => DOMAIN_RULE.test(rule);

/** The domain a site belongs to, and whether this site is the domain's own (example.com, www.example.com). */
export function domainOf(url: string): { domain: string; host: string; main: boolean } | undefined {
  try {
    const host = new URL(url).hostname.replace(/^www\./, "");
    const domain = registrableDomain(host);
    return { domain, host, main: host === domain };
  } catch {
    return undefined;
  }
}

/**
 * Moves the domain-level bugs out of a sub-site's result when another site of the same domain
 * already reported them (`others`: snapshots of the domain's other sites, newest first).
 */
export function shareDomainBugs(result: ScanResult, others: SiteSnapshot[]): ScanResult {
  const d = domainOf(result.startUrl);
  if (!d || d.main) return result;
  const mine = result.findings.filter((f) => isDomainRule(f.rule) && f.severity !== "info");
  if (!mine.length) return result;
  const where = others.find((s) => s.host !== d.host && s.bugs.some((b) => b.rules.some((r) => isDomainRule(r.split("@")[0]))));
  if (!where) return result;
  const findings = result.findings.filter((f) => !isDomainRule(f.rule));
  const categories = Object.keys(result.scores) as Category[];
  const { notTested: _n, incomplete: _i, ...score } = scoreFindings(findings, result.pages.length, [...new Set([...categories, ...(Object.keys(result.notTested ?? {}) as Category[])])], result.agentStats ?? [], { pages: result.pages, purpose: result.purpose?.kind });
  const titles = [...new Set(mine.map((f) => f.title))];
  return {
    ...result,
    findings,
    scores: score.scores,
    overallScore: score.overallScore,
    ...(score.cap ? { cap: score.cap } : {}),
    domainShared: { domain: d.domain, host: where.host, at: where.at, runId: where.runId, count: titles.length, titles: titles.slice(0, 12) },
  };
}
