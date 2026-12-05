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
