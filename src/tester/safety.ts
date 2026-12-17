import { isAdNetwork, isAdOrTracker } from "../ad-hosts.js";
import type { BrowserContext, Request } from "playwright";
import { isInfraUrl } from "../infra-noise.js";
import { registrableDomain } from "../agents/web/domain.js";

/*
 * Safe mode: the AI tester behaves like a careful tester on a live site. It never places an
 * order, never pays, never deletes, never unsubscribes anyone, and only sends forms when the
 * tester allowed it (a test site or the client's own site). Uploading a test file to a converter
 * is allowed: that is what the tool is for. Everything it stopped is listed in the report.
 */

export type WriteMode =
  /** Only reading: any request that could send or change data is stopped (and noted). */
  | "none"
  /** Uploads and conversions may be sent; orders, payments, deletes never. */
  | "uploads"
  /** Forms may be sent too (test site or own site, "Send forms" on); orders, payments, deletes never. */
  | "forms"
  /**
   * Round 7 (Lucky): "This is a test copy". Forms are sent and the test's own records may be
   * created, changed and deleted (then cleaned up). Orders, payments and closing accounts: never.
   */
  | "test-copy";

/** Requests that are never sent in any mode: orders, payments, closing an account. */
export const NEVER_PAY =
  /\/(checkout\/(place|complete|confirm|submit)|place-?order|submit-?order|orders?\/(create|place|submit|new)|payment(s)?\/(create|confirm|capture|process)|charge|capture|refund|remove-?account|close-?account|unsubscribe|cancel-?(subscription|order|plan))\b|api\.stripe\.com\/v1\/(charges|payment_intents\/[^/]+\/confirm|payment_methods)|api\.razorpay\.com\/v1\/(payments|orders)|paypal\.com\/v\d\/(checkout\/orders|payments)|api\.cashfree|payu|instamojo|paytm\.in\/.*(transaction|order)/i;
/** Deletes: never sent, except on a test copy (where the test deletes only the record it made). */
export const DELETES = /\/(delete|destroy)\b/i;
/** Requests that are never sent outside a test copy. */
export const NEVER = new RegExp(`${NEVER_PAY.source}|${DELETES.source}`, "i");

/** Words on buttons that place orders or pay: the tester never clicks them. */
export const NEVER_CLICK = /\b(place (my )?order|confirm (and )?pay|pay now|pay ₹|pay \$|complete (purchase|order)|buy now and pay|submit payment|delete (my )?account|close (my )?account|unsubscribe|cancel (my )?(subscription|plan|order))\b/i;

/** Analytics and ad beacons always go through (the tracking checks need to see them). */
export const BEACON = /google-analytics\.com|googletagmanager\.com|analytics\.google\.com|facebook\.com\/tr|connect\.facebook\.net|doubleclick\.net|clarity\.ms|hotjar|linkedin\.com\/(px|li)|bat\.bing\.com|snap\.licdn|tiktok\.com\/(i18n|api\/v2\/pixel)|plausible|matomo|segment\.(io|com)|mixpanel|amplitude/i;

/**
 * Round 11 (Lucky A4: "a blocked ad-tracker request was blamed on the form"): a call to a known ad,
 * analytics or tracking host is never the form's send, whatever the test does with it.
 */
export function isAdCall(url: string): boolean {
  return BEACON.test(url) || isAdOrTracker(url);
}

const UPLOADISH = /upload|convert|process|merge|compress|split|resize|file|image|pdf|api|job|task|tool/i;
/** Requests that send a personal enquiry, a sign-up or a comment: only with "Send forms" on. */
const ENQUIRY = /contact|enquir|inquir|newsletter|subscribe|comment|feedback|lead|quote|callback|wpcf7|wpforms|gform|ninja-forms|formidable|elementor[-_]pro[-_]forms|hubspot\.com\/submissions|forms\.hsforms|mailchimp|list-manage|sendinblue|brevo|register|sign-?up|signup/i;

/** Round 10: the test's own values in a request body: the request sends the form, not a status check. */
export function isFormBody(body: string | null | undefined, marks: string[]): boolean {
  if (!body) return false;
  let text = body.slice(0, 20_000);
  try {
    text = `${text} ${decodeURIComponent(text.replace(/\+/g, " "))}`;
  } catch {
    /* not url-encoded */
  }
  return marks.some((m) => m && text.includes(m));
}

export interface Guard {
  /** What was stopped, in plain words. */
  stopped: string[];
  /** Round 10: the stopped sends that carried the form's own values (not a status check the page makes). */
  formStopped: string[];
  setMode(mode: WriteMode): void;
}

function describe(req: Request): string {
  try {
    const u = new URL(req.url());
    return `${req.method()} ${u.host}${u.pathname}`;
  } catch {
    return `${req.method()} ${req.url().slice(0, 120)}`;
  }
}

/** The page being tested itself (never blocked, even when the site is an ad company's). */
function isMainPage(req: Request): boolean {
  try {
    return req.isNavigationRequest() && !req.frame().parentFrame();
  } catch {
    return false;
  }
}

/** Puts the safety rules on a browser context. */
export async function guard(context: BrowserContext, mode: WriteMode, marks: string[] = []): Promise<Guard> {
  const g = { stopped: [] as string[], formStopped: [] as string[], mode };
  await context.route("**/*", (route) => {
    const req = route.request();
    const method = req.method();
    const url = req.url();
    // Round 7 (Lucky): Cloudflare's bot check (/cdn-cgi/challenge-platform/...) must answer, or the
    // page never opens past "Just a moment...": it sends no data of the visitor's, so it always goes through.
    // Round 11 (Lucky A5: tasks timed out on ad-heavy pages): scripts, frames and pictures from hosts
    // that serve only ads are not loaded during tasks. Analytics, chat, consent banners and form
    // services still load (they are the site's own features), and so does the page itself.
    if (method === "GET" && !BEACON.test(url) && isAdNetwork(url) && !isMainPage(req)) return route.abort("blockedbyclient");
    if (method === "GET" || method === "HEAD" || method === "OPTIONS" || BEACON.test(url) || isInfraUrl(url)) return route.continue();
    // Other ad and tracking calls are held back quietly in safe mode (no made-up ad conversions), and
    // are never listed as a stopped send: they are not the form's.
    if (isAdOrTracker(url)) return g.mode === "test-copy" ? route.continue() : route.abort("blockedbyclient");
    const stop = (why: string) => {
      const line = `${describe(req)} — ${why}`;
      if (!g.stopped.includes(line)) g.stopped.push(line);
      // A classic form's send is the page itself (a document POST): always the form, never a status check.
      if (marks.length && g.formStopped.length < 20 && (req.resourceType() === "document" || isFormBody(req.postData(), marks))) g.formStopped.push(line);
      return route.abort("blockedbyclient");
    };
    if (NEVER_PAY.test(url)) return stop("never sent (order, payment or closing an account)");
    if (g.mode === "test-copy") return route.continue();
    if (DELETES.test(url)) return stop("never sent (a delete): only on a test copy");
    if (g.mode === "none") return stop("not sent: safe mode reads only in this test");
    if (g.mode === "uploads") {
      // The site's own tool requests go through (upload, convert, status checks): safe mode stops only
      // harmful ones (orders, payments, deletes, above) and personal enquiries, sign-ups and comments.
      const multipart = /multipart\/form-data/i.test(req.headers()["content-type"] ?? "");
      if (multipart || UPLOADISH.test(new URL(url).pathname)) return route.continue();
      const body = (req.postData() ?? "").slice(0, 2000);
      let own = false;
      try {
        own = registrableDomain(new URL(url).hostname) === registrableDomain(new URL(req.frame().url()).hostname);
      } catch {
        own = false;
      }
      if (own && !ENQUIRY.test(url) && !/(^|[&"{,\s])(e-?mail|your-email|message|your-message|phone|mobile)["=:]/i.test(body)) return route.continue();
      return stop("not sent: safe mode does not send enquiries, sign-ups or comments (turn on \"Send forms\" for a test site or your own site)");
    }
    return route.continue();
  });
  return {
    stopped: g.stopped,
    formStopped: g.formStopped,
    setMode(m) {
      g.mode = m;
    },
  };
}
