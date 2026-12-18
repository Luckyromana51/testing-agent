import type { BrowserContext } from "playwright";

/*
 * Opening a page the careful way (Lucky, December 2026: "The privacy notice link does not open"
 * was reported as High, but the page loads fine; the test got no answer, likely a timeout). A
 * direct request first; if it gives no answer or an error, a pause, then a real browser with a
 * longer wait, then one more direct request with the longer wait. A page counts as broken only when
 * the server answered with an error (4xx or 5xx) twice, by two different methods. No answer at all
 * is "Could not check", never a bug.
 */

export type OpenResult =
  | { state: "ok"; status: number; text: string; how: string }
  | { state: "error"; status: number; how: string }
  | { state: "no-answer"; why: string };

export interface OpenOptions {
  /** The first, normal wait (ms). */
  firstTimeout?: number;
  /** The longer wait of the second and third tries (ms). */
  longTimeout?: number;
  /** The pause before trying again (ms), so a brief hiccup or a busy moment has passed. */
  pause?: number;
  maxBytes?: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const firstLine = (e: unknown) => (e as Error).message.split("\n")[0].slice(0, 200);

const text = (html: string) =>
  html
    .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;|&#xa0;/gi, " ")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();

async function direct(context: BrowserContext, url: string, timeout: number, maxBytes: number): Promise<{ status: number; text: string } | { error: string }> {
  try {
    const res = await context.request.get(url, { timeout, maxRedirects: 5 });
    const length = Number(res.headers()["content-length"] ?? 0);
    const body = length > maxBytes ? "" : (await res.text()).slice(0, maxBytes);
    return { status: res.status(), text: text(body) };
  } catch (e) {
    return { error: firstLine(e) };
  }
}

async function inBrowser(context: BrowserContext, url: string, timeout: number): Promise<{ status: number; text: string } | { error: string }> {
  const page = await context.newPage();
  try {
    const res = await page.goto(url, { waitUntil: "domcontentloaded", timeout });
    await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => {});
    const body = ((await page.evaluate("document.body ? document.body.innerText : ''").catch(() => "")) as string).replace(/\s+/g, " ").trim();
    return { status: res?.status() ?? 0, text: body };
  } catch (e) {
    return { error: firstLine(e) };
  } finally {
    await page.close().catch(() => {});
  }
}

/**
 * Round 9 (Lucky: "Privacy notice has no grievance officer", but the page has one): the page's text
 * as a browser shows it, plus the text of closed sections (accordions, tabs) that are in the page but
 * not shown. For checks that look for words on a page built by JavaScript.
 */
export async function textInBrowser(context: BrowserContext, url: string, timeout = 30_000): Promise<string> {
  const page = await context.newPage();
  try {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout });
    await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => {});
    const t = (await page.evaluate("document.body ? document.body.innerText + ' ' + document.body.textContent : ''").catch(() => "")) as string;
    return t.replace(/\s+/g, " ").trim();
  } catch {
    return "";
  } finally {
    await page.close().catch(() => {});
  }
}

/** The verdict from up to three tries. Pure, for tests. */
export function openVerdict(tries: { how: string; got: { status: number; text: string } | { error: string } }[]): OpenResult {
  for (const t of tries) if ("status" in t.got && t.got.status > 0 && t.got.status < 400 && t.got.text) return { state: "ok", status: t.got.status, text: t.got.text, how: t.how };
  const errors = tries.filter((t) => "status" in t.got && t.got.status >= 400);
  const methods = new Set(errors.map((t) => t.how.split(" ")[0]));
  if (errors.length >= 2 && methods.size >= 2) {
    const last = errors[errors.length - 1].got as { status: number };
    return { state: "error", status: last.status, how: errors.map((t) => `${t.how}: HTTP ${(t.got as { status: number }).status}`).join("; ") };
  }
  const why = tries.map((t) => `${t.how}: ${"error" in t.got ? t.got.error : t.got.status >= 400 ? `HTTP ${t.got.status}` : "an empty page"}`).join("; ");
  return { state: "no-answer", why };
}

/** Opens an address the careful way (see above). */
export async function openCarefully(context: BrowserContext, url: string, o: OpenOptions = {}): Promise<OpenResult> {
  const first = o.firstTimeout ?? 15_000;
  const long = o.longTimeout ?? 45_000;
  const maxBytes = o.maxBytes ?? 2_000_000;
  const tries: Parameters<typeof openVerdict>[0] = [];
  tries.push({ how: "request (direct)", got: await direct(context, url, first, maxBytes) });
  let v = openVerdict(tries);
  if (v.state === "ok") return v;
  await sleep(o.pause ?? 3_000);
  tries.push({ how: "browser (real page, longer wait)", got: await inBrowser(context, url, long) });
  v = openVerdict(tries);
  if (v.state !== "no-answer") return v;
  tries.push({ how: "request (again, longer wait)", got: await direct(context, url, long, maxBytes) });
  return openVerdict(tries);
}
