/*
 * Round 7 (Lucky, December 2026): files and cookies that belong to the hosting network, not to the
 * site. Cloudflare's /cdn-cgi/ files (the bot check, email protection, analytics beacon) and its
 * __cf_bm, cf_clearance and _cfuvid cookies are set on every page of every site behind Cloudflare;
 * the site's owner cannot change them, so no check reports them.
 */

/** Hosting-network files: Cloudflare's /cdn-cgi/ path and its bot-check host. */
export function isInfraUrl(url: string): boolean {
  return /\/cdn-cgi\//i.test(url) || /^https?:\/\/challenges\.cloudflare\.com\//i.test(url);
}

/** Hosting-network cookies (Cloudflare's bot management, clearance and load balancing). */
export function isInfraCookie(name: string): boolean {
  return /^(__cf_bm|cf_clearance|_cfuvid|__cflb|__cfruid|__cfseq.*|__cfwaitingroom|cf_chl_.*|cf_ob_info|cf_use_ob)$/i.test(name);
}

const INFRA_COOKIE_NAMES = /\b(__cf_bm|cf_clearance|_cfuvid|__cflb|__cfruid|__cfseq\w*|__cfwaitingroom|cf_chl_\w*|cf_ob_info|cf_use_ob)\b/gi;

/**
 * Round 8 (Lucky: "ignore the __cf_bm cookie: SameSite None, HTTPS set-cookie"): a finding about
 * cookie settings (from any tool: ZAP, Nuclei, Lighthouse...) that names only hosting-network cookies.
 * The site's owner cannot change those, so it is dropped.
 */
export function onlyInfraCookies(f: { rule?: string; title: string; detail?: string; evidence?: string }): boolean {
  if (!/cookie|samesite|httponly|secure (flag|attribute)/i.test(`${f.rule ?? ""} ${f.title}`)) return false;
  const text = `${f.title}\n${f.evidence ?? ""}`;
  if (!INFRA_COOKIE_NAMES.test(text)) return false;
  INFRA_COOKIE_NAMES.lastIndex = 0;
  // Every cookie the finding names: "Set-Cookie: name=", 'Cookie "name"', or a line that starts "name:".
  const names = new Set<string>();
  for (const m of text.matchAll(/set-cookie:\s*([^=;\s]+)\s*=/gi)) names.add(m[1]);
  for (const m of text.matchAll(/cookie[s]?\s*["'\u201c]([^"'\u201d]+)["'\u201d]/gi)) names.add(m[1]);
  for (const m of (f.evidence ?? "").matchAll(/^\s*([A-Za-z0-9_.\-]+)\s*[:=]/gm)) if (!/^(set-cookie|cookie|evidence|parameter|seen|url|get|post)$/i.test(m[1])) names.add(m[1]);
  for (const m of text.matchAll(INFRA_COOKIE_NAMES)) names.add(m[1]);
  return names.size > 0 && [...names].every((n) => isInfraCookie(n));
}

/** Round 8 (Lucky: "ignore our own blocked requests"): the test's own blocks (safe mode, blocked addresses) show as ERR_BLOCKED_BY_CLIENT. */
export function isOwnBlock(text: string): boolean {
  return /ERR_BLOCKED_BY_CLIENT|blockedbyclient/i.test(text);
}

/**
 * Round 12 (real demo run: "static.cloudflareinsights.com failed (net::ERR_TUNNEL_CONNECTION_FAILED)"):
 * the test machine's own proxy refusing a host is the machine's network, not the site's. A visitor's
 * browser has no such proxy. A host that does not resolve or refuses is still the site's problem.
 */
export function isMachineProxy(text: string): boolean {
  return /ERR_(TUNNEL_CONNECTION_FAILED|PROXY_[A-Z_]+)/.test(text);
}

/**
 * Waits (up to 20 s) for Cloudflare's "Just a moment..." bot check to finish by itself, as it does
 * for a real browser. Returns false when it is still showing.
 */
export async function passChallenge(page: { title(): Promise<string>; waitForTimeout(ms: number): Promise<void> }, ms = 20_000): Promise<boolean> {
  const CHALLENGE = /just a moment|attention required|checking your browser|verify you are human|one more step/i;
  const end = Date.now() + ms;
  while (CHALLENGE.test(await page.title().catch(() => ""))) {
    if (Date.now() >= end) return false;
    await page.waitForTimeout(1000);
  }
  return true;
}

/**
 * Round 10 (Lucky: "Ignore Cloudflare noise (/cdn-cgi/, __cf_bm), third-party sites, and /examples/
 * demo files"): a finding that is only about a library's demo and sample files (/examples/, /demo/,
 * /samples/...) is not about the client's site. Kept when the test itself starts inside such a folder.
 */
const DEMO_FILES = /\/(examples?|demos?|samples?|playground|storybook|test-pages?|fixtures)\//i;
export function onlyDemoFiles(f: { pageUrl?: string; evidence?: string; title?: string }, startUrl: string): boolean {
  let startPath = "";
  try {
    startPath = new URL(startUrl).pathname;
  } catch {
    // No start page: nothing is left out.
  }
  if (DEMO_FILES.test(startPath)) return false;
  const pagePath = (() => {
    try {
      return new URL(f.pageUrl ?? "").pathname;
    } catch {
      return "";
    }
  })();
  if (pagePath && DEMO_FILES.test(pagePath)) return true;
  const urls = [...`${f.title ?? ""}\n${f.evidence ?? ""}`.matchAll(/https?:\/\/[^\s"'<>)]+|(?:^|[\s"'(])(\/[^\s"'<>)]+\.[a-z0-9]{1,5})\b/gi)].map((m) => m[1] ?? m[0]);
  return urls.length > 0 && urls.every((u) => DEMO_FILES.test(u));
}

/**
 * Practice-site runs (a local copy of the-internet, Sauce Demo and Juice Shop on 127.0.0.1): a copy
 * on this computer or a private network is served over plain HTTP and its sitemap names the live
 * site. That says nothing about the live site, so these checks become a note, not a bug. Pure.
 */
const LIVE_SITE_ONLY = /^(sec:no-https|sec:password-over-http|sec:hsts-missing|sec:no-https-redirect|seo:sitemap-wrong-host)$/;
export function isLocalCopy(startUrl: string): boolean {
  try {
    const h = new URL(startUrl).hostname.toLowerCase().replace(/^\[|\]$/g, "");
    return /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|0\.0\.0\.0$)/.test(h) || /\.(local|test|internal|localhost)$/.test(h);
  } catch {
    return false;
  }
}
export function localCopyNote<T extends { rule: string; severity: string; detail: string; title: string }>(f: T, startUrl: string): T {
  if (!LIVE_SITE_ONLY.test(f.rule) || !isLocalCopy(startUrl)) return f;
  return { ...f, severity: "info", title: `${f.title} (a local copy: check the live site)`, detail: `Not judged here: ${new URL(startUrl).host} is a copy on this computer or a private network, which is usually served over plain HTTP and points to the live site. ${f.detail}` };
}
