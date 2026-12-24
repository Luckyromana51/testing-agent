import type { Finding, PageResult } from "./types.js";

/*
 * Round 12 (Lucky 1 to 5, from two runs on GLV's demo gallery):
 *   1. Scope: "this page only", "this page and its direct links", "everything under this path", or
 *      the whole site. The header and the release summary say which, and the score, caps and NO-GO
 *      are for that scope.
 *   2. URL variants: ?os=ios and ?os=android are views of one page. The first is tested fully, a few
 *      more are sampled, and the report says "N pages (M variants)".
 *   3. The score trend compares only tests with the same scope.
 *   4. Page importance: a bug on the home page or a main task page weighs more than one on a deep
 *      gallery page, and only a Critical on an important page (or on many pages) caps the score.
 *   5. Site purpose: a showcase or demo site, and noindex pages, get SEO advice as information only,
 *      lighter gallery consistency checks and a higher page weight limit.
 * Pure functions, for tests.
 */

export type Scope = "site" | "page" | "links" | "path";
export type SitePurpose = "marketing" | "app" | "showcase" | "internal";

export const SCOPES: { value: Scope; label: string }[] = [
  { value: "site", label: "The whole site" },
  { value: "page", label: "This page only" },
  { value: "links", label: "This page and its direct links" },
  { value: "path", label: "Everything under this path" },
];

export const PURPOSES: { value: SitePurpose | "auto"; label: string }[] = [
  { value: "auto", label: "Work it out from the site" },
  { value: "marketing", label: "Public marketing site" },
  { value: "app", label: "Web app (people sign in)" },
  { value: "showcase", label: "Showcase or demo gallery" },
  { value: "internal", label: "Internal tool (not for search)" },
];

/** The folder of a start page that "everything under this path" keeps: /mobile/apps?os=ios -> /mobile/apps. */
export function pathPrefix(startUrl: string): string {
  try {
    const p = new URL(startUrl).pathname.replace(/\/(index\.\w+)?$/, "");
    return p || "/";
  } catch {
    return "/";
  }
}

/** Whether a found link belongs to the scope (the start page itself always does). */
export function inScope(url: string, startUrl: string, scope: Scope | undefined, depth: number): boolean {
  if (!scope || scope === "site") return true;
  if (scope === "page") return depth === 0;
  if (scope === "links") return depth <= 1;
  try {
    const a = new URL(url);
    const prefix = pathPrefix(startUrl);
    if (a.origin !== new URL(startUrl).origin) return false;
    return prefix === "/" || a.pathname === prefix || a.pathname.startsWith(`${prefix}/`) || a.pathname.startsWith(`${prefix}.`);
  } catch {
    return false;
  }
}

/** The scope in words, for the report's header and the release summary. */
export function scopeLabel(scope: Scope | undefined, startUrl: string): string {
  const where = (() => {
    try {
      const u = new URL(startUrl);
      return `${u.pathname}${u.search}` || "/";
    } catch {
      return startUrl;
    }
  })();
  switch (scope ?? "site") {
    case "page":
      return `This page only (${where})`;
    case "links":
      return `This page and its direct links (${where})`;
    case "path":
      return `Everything under ${pathPrefix(startUrl)}`;
    default:
      return where === "/" ? "The whole site" : `The whole site, starting at ${where}`;
  }
}

/** The same scope across tests: its kind and start page (without the query for the whole site). */
export function scopeKey(scope: Scope | undefined, startUrl: string): string {
  try {
    const u = new URL(startUrl);
    const kind = scope ?? "site";
    if (kind === "path") return `path|${u.host}${pathPrefix(startUrl)}`;
    if (kind === "site") return `site|${u.host}${u.pathname.replace(/\/$/, "") || "/"}`;
    return `${kind}|${u.host}${u.pathname.replace(/\/$/, "") || "/"}${u.search}`;
  } catch {
    return `${scope ?? "site"}|${startUrl}`;
  }
}

/** A page's address without its query and hash: ?os=ios and ?os=android are the same page. */
export function variantKey(url: string): string {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname.replace(/\/$/, "") || "/"}${u.hash.startsWith("#/") ? u.hash : ""}`;
  } catch {
    return url;
  }
}

/** Query parameters that are only tracking or paging, never a different view. */
const NOISE_PARAM = /^(utm_\w+|gclid|fbclid|msclkid|ref|source|mc_cid|mc_eid|_ga|page|p)$/i;

/** Whether two addresses are views of one page (the same path, different parameters). */
export function isVariant(a: string, b: string): boolean {
  if (a === b) return false;
  try {
    const x = new URL(a);
    const y = new URL(b);
    if (variantKey(a) !== variantKey(b)) return false;
    const real = (u: URL) => [...u.searchParams.keys()].filter((k) => !NOISE_PARAM.test(k));
    return real(x).length > 0 || real(y).length > 0;
  } catch {
    return false;
  }
}

/** How many more views of one page are tested after the first (a sample, not all of them). */
export const VARIANT_SAMPLE = 2;

/** Words of an address that make a page a main task page (contact, cart, sign-in...). */
const TASK_PAGE = /\/(contact|contact-us|enquir|inquir|book|booking|quote|checkout|cart|basket|login|log-in|signin|sign-in|signup|sign-up|register|pricing|plans|buy|order|apply|demo-request|get-started)(\b|\/|$|-)/i;

/**
 * How much a page counts (0.3 to 1): the start page 1, a main task page 1, a page one click away
 * 0.8, two clicks 0.5, deeper 0.3. A view of a page tested already (another ?os=) counts as that page.
 */
export function pageImportance(url: string, startUrl: string, depth = 9): number {
  if (variantKey(url) === variantKey(startUrl)) return 1;
  try {
    if (TASK_PAGE.test(new URL(url).pathname)) return 1;
  } catch {
    /* not an address */
  }
  return depth <= 1 ? 0.8 : depth === 2 ? 0.5 : 0.3;
}

/** The weight of a set of pages, each view of a page counted once at its highest importance. */
export function pagesWeight(pages: Pick<PageResult, "url" | "importance">[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const p of pages) {
    const k = variantKey(p.url);
    out.set(k, Math.max(out.get(k) ?? 0, p.importance ?? 1));
  }
  return out;
}

/**
 * Round 12 (Lucky 4: "two Critical accessibility bugs on /noor-atelier must not cap the whole score
 * at 69"): a Critical caps the score only on an important page (0.8 or more), or when it reaches at
 * least a quarter of the site's weight. Pages unknown to the list count as important.
 */
export function capsScore(f: Pick<Finding, "pageUrl">, weights: Map<string, number>, spread?: number): boolean {
  if (!weights.size) return true;
  const w = weights.get(variantKey(f.pageUrl));
  if (w === undefined || w >= 0.8) return true;
  return (spread ?? 0) >= 0.25;
}

/** Demo, showcase and portfolio sites, by their address. */
const SHOWCASE_HOST = /^(demo|demos|showcase|gallery|portfolio|preview|sandbox|playground|labs?)\./i;
const SHOWCASE_PATH = /\/(demo|demos|showcase|gallery|portfolio|examples?|playground|templates?)(\/|$)/i;
const INTERNAL_HOST = /^(admin|intranet|internal|staff|hr|erp|crm|ops|dashboard|portal)\./i;

/**
 * The site's purpose: the owner's choice, else worked out from the address, noindex and sign-in.
 * Most pages noindex: a showcase on a demo address, an internal tool otherwise.
 */
export function detectPurpose(input: { chosen?: SitePurpose | "auto"; startUrl: string; pages: Pick<PageResult, "url" | "noindex">[]; signedIn?: boolean }): SitePurpose {
  if (input.chosen && input.chosen !== "auto") return input.chosen;
  let host = "";
  let path = "/";
  try {
    const u = new URL(input.startUrl);
    host = u.hostname;
    path = u.pathname;
  } catch {
    /* not an address */
  }
  const shown = input.pages.filter((p) => p.noindex !== undefined);
  const hidden = shown.filter((p) => p.noindex).length;
  const mostlyHidden = shown.length >= 2 && hidden / shown.length >= 0.6;
  if (SHOWCASE_HOST.test(host) || SHOWCASE_PATH.test(path)) return "showcase";
  if (input.signedIn) return "app";
  if (INTERNAL_HOST.test(host)) return "internal";
  if (mostlyHidden) return "internal";
  return "marketing";
}

export const PURPOSE_WORD: Record<SitePurpose, string> = {
  marketing: "Public marketing site",
  app: "Web app",
  showcase: "Showcase or demo gallery",
  internal: "Internal tool",
};

/** Search and AI-search advice: information only on a showcase, an internal tool or a noindex page. */
const SEO_RULE = /^(seo:|geo:|aiseo:|ai-seo:|llms|news:|imgseo:|videoseo:|rank:|aivis:|logseo:|lighthouse:seo-|missing-meta|missing-title|meta-description|redirect:trailing-slash|redirect:www)/;
/** Checks that expect every page of a site to share one menu and look: relaxed on a gallery of separate demos. */
const GALLERY_CONSISTENCY = /^(nav:(menu-missing|menu-inconsistent|logo-not-home|no-current-page|no-breadcrumbs)|a11y:inconsistent-help|seo:nap-phone-mismatch)$/;

/** The page weight a page may have before it is a bug, by the site's purpose (bytes). */
export const WEIGHT_LIMIT: Record<SitePurpose, number> = {
  marketing: 3_000_000,
  app: 5_000_000,
  internal: 5_000_000,
  // 3D scenes, videos and big pictures are the point of a showcase.
  showcase: 10_000_000,
};

const MB = /(\d+(?:\.\d+)?)\s?MB/;
/** Why a purpose has its page weight limit, for the card. */
const PURPOSE_WORDS: Record<SitePurpose, string> = {
  marketing: "a public marketing site",
  app: "an app, whose screens load once and then work",
  internal: "an internal tool on a known network",
  showcase: "a showcase or demo, where 3D scenes, videos and big pictures are the point",
};

/**
 * Applies the site's purpose to the findings, in place. Search advice becomes information on a
 * showcase or internal tool and on noindex pages; gallery consistency checks become information on a
 * showcase; heavy pages under the purpose's weight limit are dropped. Returns how many changed.
 */
export function applyPurpose(findings: Finding[], purpose: SitePurpose, noindexPages: Set<string> = new Set()): number {
  let changed = 0;
  const note = (f: Finding, why: string) => {
    if (f.severity === "info") return;
    f.severity = "info";
    f.detail = `${f.detail} (${why}: shown as information, not a bug.)`;
    changed++;
  };
  for (let i = findings.length - 1; i >= 0; i--) {
    const f = findings[i];
    const seo = f.category === "seo" || SEO_RULE.test(f.rule);
    if (seo && (purpose === "showcase" || purpose === "internal")) note(f, purpose === "showcase" ? "A showcase or demo site is not meant to rank in search" : "An internal tool is not meant to be found in search");
    else if (seo && noindexPages.has(variantKey(f.pageUrl)) && f.rule !== "seo:noindex") note(f, "This page asks search engines not to index it (noindex)");
    else if (purpose === "showcase" && GALLERY_CONSISTENCY.test(f.rule)) note(f, "A gallery of separate demos does not share one menu and look");
    if (/^(heavy-page|carbon:heavy-page|lighthouse:perf-total-byte-weight)$/.test(f.rule) && purpose !== "marketing") {
      const mb = Number(MB.exec(`${f.evidence ?? ""} ${f.detail}`)?.[1] ?? "0");
      if (mb && mb * 1_000_000 < WEIGHT_LIMIT[purpose]) {
        findings.splice(i, 1);
        changed++;
      } else if (f.rule !== "carbon:heavy-page") {
        // Round 12 again (demo /talvora-talent: 13.1 MB was High, with "Should be: less than 3 MB"):
        // over the purpose's limit, the size is Medium at twice the limit and Low below that, never
        // High, and the card names the limit that applies.
        const limit = WEIGHT_LIMIT[purpose] / 1_000_000;
        const sev = mb && mb > 2 * limit ? "medium" : "low";
        if (f.severity !== sev && f.severity !== "info") {
          f.severity = sev;
          changed++;
        }
        if (!/The limit for this site is/.test(f.detail)) f.detail = `${f.detail} (The limit for this site is ${limit} MB a page: ${PURPOSE_WORDS[purpose]}.)`;
      }
    }
  }
  return changed;
}

/** The scope key of a test's result (older results: the whole site from their start page). */
export function resultScopeKey(r: { scope?: { key: string }; startUrl: string } | undefined): string | undefined {
  if (!r) return undefined;
  return r.scope?.key ?? scopeKey("site", r.startUrl);
}
