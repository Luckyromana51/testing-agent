import type { Page, Request } from "playwright";
import { isInfraUrl, isMachineProxy, isOwnBlock } from "../../infra-noise.js";
import { mixedContentFinding } from "../../runner/checks/security.js";
import { toManual } from "../../manual-checks.js";
import { finding } from "../../runner/finding.js";
import { WEB_PRODUCTS } from "../../products.js";
import type { Finding } from "../../types.js";
import type { PageAgent, PageSignals } from "../types.js";

/** The address a chain of redirects started from. */
const firstOf = (req: Request): string | undefined => {
  let r = req.redirectedFrom();
  if (!r) return undefined;
  while (r.redirectedFrom()) r = r.redirectedFrom()!;
  return r.url();
};

/**
 * Round 12 (Lucky 8): console lines that are notices, not failures: the browser refused a call until
 * the visitor taps (vibrate, audio), a ResizeObserver loop, deprecations and interventions, and a
 * Permissions-Policy feature the browser does not know. Pure, for tests.
 */
export const HARMLESS_CONSOLE =
  /Blocked call to navigator\.vibrate|navigator\.vibrate|ResizeObserver loop (limit exceeded|completed with undelivered notifications)|\[Deprecation\]|\bis deprecated\b|deprecated and will be removed|\[Intervention\]|The AudioContext was not allowed to start|play\(\) failed because the user didn't interact|Unrecognized feature: '|Error with Permissions-Policy header: (Unrecognized|Origin trial)|Third-party cookie will be blocked/i;

/** Starts recording console errors, crashes and requests. Call before the page loads. */
export function listen(page: Page): PageSignals {
  const s: PageSignals = {
    consoleErrors: [],
    pageErrors: [],
    failedRequests: [],
    badResponses: [],
    insecure: [],
    requests: [],
    responses: [],
    pending: new Map(),
    slow: [],
    nonGet: new Set(),
  };
  const done = (req: Request) => {
    const t0 = s.pending!.get(req.url());
    if (t0 === undefined) return;
    s.pending!.delete(req.url());
    const ms = Date.now() - t0;
    if (ms >= 10_000 && s.slow!.length < 20) s.slow!.push({ url: req.url(), ms });
  };
  // The page's own address (and its redirects) is reported by the crawler, not as a resource.
  const isMainDocument = (req: { isNavigationRequest(): boolean; frame(): unknown }) => {
    try {
      return req.isNavigationRequest() && req.frame() === page.mainFrame();
    } catch {
      return false;
    }
  };
  // Round 8: what the test blocked itself (safe mode, blocked addresses) is not the site's error.
  const ownBlocked = new Set<string>();
  page.on("console", (msg) => {
    if (msg.type() !== "error" || isInfraUrl(msg.location().url ?? "") || /\/cdn-cgi\//.test(msg.text())) return;
    if (isOwnBlock(msg.text()) || [...ownBlocked].some((u) => msg.text().includes(u))) return;
    const loc = msg.location();
    // Round 8 (Lucky): a CSP message is kept whole: it ends with the hash the browser asks for.
    const csp = /Content Security Policy/i.test(msg.text());
    s.consoleErrors.push({ text: msg.text().slice(0, csp ? 2000 : 300), source: loc.url, ...(typeof loc.lineNumber === "number" ? { line: loc.lineNumber + 1, column: (loc.columnNumber ?? 0) + 1 } : {}) });
  });
  page.on("pageerror", (err) => !/\/cdn-cgi\//.test(err.stack ?? "") && s.pageErrors.push(err.message.slice(0, 300)));
  page.on("requestfailed", (req) => {
    done(req);
    if (isInfraUrl(req.url())) return; // Cloudflare's own files (Round 7)
    const reason = req.failure()?.errorText ?? "failed";
    if (reason.includes("ERR_ABORTED")) return; // navigation away, not a real failure
    if (isOwnBlock(reason) || isMachineProxy(reason)) {
      // The test's own block (safe mode, a blocked address): not the site's failure.
      if (ownBlocked.size < 50) ownBlocked.add(req.url());
      return;
    }
    if (isMainDocument(req)) return; // the page itself failing is reported once, by the crawler
    s.failedRequests.push(`${req.url()} (${reason})`);
  });
  page.on("response", (res) => {
    if (res.status() >= 400 && !isMainDocument(res.request()) && !isInfraUrl(res.url())) s.badResponses.push(`${res.status()} ${res.url()}`);
  });
  page.on("request", (req) => {
    if (isInfraUrl(req.url())) return;
    if (!isMainDocument(req) && s.pending!.size < 500) s.pending!.set(req.url(), Date.now());
    if (req.method() !== "GET" && s.nonGet!.size < 500) s.nonGet!.add(req.url());
    s.requests.push(req.url());
    if (req.url().startsWith("http://") && !isMainDocument(req)) s.insecure.push(req.url());
  });
  // What the network inspector reads: every answer with its headers and size.
  page.on("requestfinished", (req) => {
    done(req);
    void (async () => {
      const res = await req.response().catch(() => null);
      if (!res || s.responses.length >= 1500 || isInfraUrl(req.url())) return;
      const sizes = await req.sizes().catch(() => null);
      s.responses.push({
        url: req.url(),
        status: res.status(),
        type: req.resourceType(),
        headers: res.headers(),
        bytes: sizes?.responseBodySize ?? Number(res.headers()["content-length"] ?? 0),
        redirected: Boolean(req.redirectedFrom()),
        redirectedFrom: firstOf(req),
      });
    })();
  });
  return s;
}

function group(
  url: string,
  items: string[],
  rule: string,
  severity: Finding["severity"],
  title: string,
  detail: string,
  category: Finding["category"] = "functional",
): Finding[] {
  const unique = [...new Set(items)];
  if (!unique.length) return [];
  return [
    finding({
      category,
      rule,
      severity,
      title: `${unique.length} ${title}`,
      detail,
      pageUrl: url,
      evidence: unique.slice(0, 15).join("\n"),
      count: unique.length,
    }),
  ];
}

export const jsErrorsAgent: PageAgent = {
  id: "web.js-errors",
  name: "JavaScript errors",
  description:
    "Catches crashes, scripts blocked by a wrong integrity hash, security-policy blocks and console errors, keeping your own code apart from third-party widgets.",
  category: "functional",
  engine: "web",
  products: WEB_PRODUCTS,
  stage: "end",
  run({ url, signals: s }) {
    // "Failed to load resource" lines repeat what the resources agent already reports.
    const consoleErrors = s.consoleErrors.filter((c) => !/^Failed to load resource/i.test(c.text));
    const sri = consoleErrors.filter((c) => /integrity/i.test(c.text) && /block/i.test(c.text));
    const csp = consoleErrors.filter((c) => /Content Security Policy/i.test(c.text));
    // Round 12 (Lucky 8: "'Blocked call to navigator.vibrate because user hasn't tapped' became a
    // Medium console error"): browser notices that block nothing are information only.
    const notices = consoleErrors.filter((c) => !sri.includes(c) && !csp.includes(c) && HARMLESS_CONSOLE.test(c.text));
    const rest = consoleErrors.filter((c) => !sri.includes(c) && !csp.includes(c) && !notices.includes(c));
    const pageOrigin = new URL(url).origin;
    const isThirdParty = (source: string) => {
      try {
        return Boolean(source) && new URL(source).origin !== pageOrigin;
      } catch {
        return false;
      }
    };
    return [
      ...group(
        url,
        s.pageErrors,
        "js-exception",
        "high",
        "uncaught JavaScript error(s)",
        "Uncaught errors can break buttons, forms and other features on the page.",
      ),
      ...group(
        url,
        sri.map((c) => c.text),
        "sri-blocked",
        "high",
        "script(s) or style(s) blocked by an integrity check",
        "The browser refused to run a file because its content does not match the integrity hash the page gave for it, so that feature does not work. This usually happens after a deploy when the file changed but the hash did not, or when the hash was copied wrongly.",
      ),
      ...cspFindings(url, csp),
      ...group(
        url,
        rest.filter((c) => !isThirdParty(c.source)).map((c) => c.text),
        "console-error",
        "medium",
        "console error(s)",
        "Errors logged in the browser console often point to broken scripts or missing files.",
      ),
      ...group(
        url,
        notices.map((c) => c.text),
        "console-notice",
        "info",
        "harmless browser notice(s) in the console",
        "The browser logged these as errors, but they block nothing: a call it refused until the visitor taps (vibration, sound), a layout observer that skipped a frame, or a feature that will change in a later browser version. Information only, not a bug.",
      ),
      ...group(
        url,
        rest.filter((c) => isThirdParty(c.source)).map((c) => `${c.text} (from ${c.source})`),
        "console-error-third-party",
        "low",
        "console error(s) from third-party scripts",
        "These come from code loaded from other sites (chat widgets, analytics, ads). They rarely break your page but are worth a look.",
      ),
    ];
  },
};

/** What a CSP console message says, in parts: what was blocked, where, the rule, and the hash the browser asks for. */
export function cspParts(c: { text: string; source: string; line?: number; column?: number }, pageUrl: string): { what: string; where: string; directive?: string; hash?: string; blocked?: string } {
  const t = c.text;
  // Round 9 (Lucky: "Connecting to 'https://snofje0za8n8.cloud.run/events?cee=no' violates the Content
  // Security Policy directive connect-src"): Chrome's newer wording, "Connecting to 'X' violates...",
  // "Loading the script 'X' violates...", next to the older "Refused to connect to 'X'".
  const file =
    /Refused to (?:load|execute|connect to|frame|apply)[^']*'([^']+)'/i.exec(t)?.[1] ??
    /(?:Connecting to|Loading(?: the)? (?:script|stylesheet|image|font|media|frame|worker|manifest|resource)?|Framing|Fetching) '([^']+)' violates/i.exec(t)?.[1];
  const connect = /Connecting to|connect to|connect-src/i.test(t);
  const what = /inline script|Executing inline script/i.test(t) ? "an inline script (a <script> written in the page)" : /inline (style|event handler)|Applying inline style/i.test(t) ? `an inline ${/style/i.test(t) ? "style" : "event handler (onclick=...)"}` : /eval/i.test(t) ? "eval() in a script" : file ? (connect ? `a connection to ${file}` : `the file ${file}`) : "something the page tried to load or run";
  let where = c.source || pageUrl;
  try {
    const u = new URL(where);
    if (u.href.split("#")[0] === pageUrl.split("#")[0] && c.line) where = `${u.pathname || "/"} (the page itself, Chrome shows it as "(index):${c.line}"), line ${c.line}${c.column ? `, column ${c.column}` : ""}`;
    else if (c.line) where = `${u.href}, line ${c.line}${c.column ? `, column ${c.column}` : ""}`;
  } catch {
    /* keep the source as given */
  }
  const directive = /directive:?\s*"([^"]+)"/i.exec(t)?.[1] ?? /directive:?\s*'?([a-z-]+-src(?:-elem|-attr)?)\b/i.exec(t)?.[1];
  const hash = /'(sha(?:256|384|512)-[A-Za-z0-9+/=]+)'/.exec(t)?.[1];
  return { what, where, ...(directive ? { directive } : {}), ...(hash ? { hash } : {}), ...(file && /^(https?:|wss?:|data:|blob:)/i.test(file) ? { blocked: file } : {}) };
}

/**
 * Round 8 (Lucky: "1 Content-Security-Policy violation(s)" is a real bug, Chrome shows "an inline
 * script at (index):276 is blocked"): the card shows the exact console message, where the script is
 * (page and line), the rule that blocked it and the hash Chrome asks for, so a developer can fix it
 * in one go. Each different message is its own line of proof.
 */
export function cspFindings(url: string, csp: PageSignals["consoleErrors"], note?: { when?: string; confirmedBy?: string }): Finding[] {
  const seen = new Map<string, PageSignals["consoleErrors"][number]>();
  for (const c of csp) if (!seen.has(c.text)) seen.set(c.text, c);
  // Chrome writes one blocked call twice ("Connecting to 'X' violates..." and "Fetch API cannot load X. Refused to connect..."): one line each.
  const list = [...seen.values()].filter((c) => {
    const again = /^(?:Fetch API|XMLHttpRequest) cannot load (\S+?)\.? Refused to connect/i.exec(c.text)?.[1];
    return !again || ![...seen.values()].some((o) => o !== c && o.text.includes(`'${again}'`));
  });
  if (!list.length) return [];
  const parts = list.map((c) => ({ c, p: cspParts(c, url) }));
  const first = parts[0];
  const hashes = [...new Set(parts.map((x) => x.p.hash).filter(Boolean))] as string[];
  const evidence = parts
    .slice(0, 8)
    .map(({ c, p }, i) =>
      [
        `${i + 1}. Console message: ${c.text}`,
        `   Blocked: ${p.what}`,
        ...(p.blocked ? [`   Blocked address: ${p.blocked}`] : []),
        ...(p.directive ? [`   Rule that blocked it: ${p.directive.split(" ")[0]}${p.directive.includes(" ") ? ` (the full rule: ${p.directive})` : ""}`] : []),
        `   ${p.blocked ? "Script that caused it" : "Where"}: ${p.where}`,
        ...(p.hash ? [`   Hash the browser asks for: '${p.hash}'`] : []),
      ].join("\n"),
    )
    .join("\n");
  const blockedHosts = [...new Set(parts.map((x) => x.p.blocked).filter(Boolean).map((b) => {
    try {
      return new URL(b!).origin;
    } catch {
      return b!;
    }
  }))];
  const fix = hashes.length
    ? `Add ${hashes.map((h) => `'${h}'`).join(" ")} to the ${first.p.directive?.split(" ")[0] ?? "script-src"} part of the Content-Security-Policy header, or move the script into a file on your own domain. (If the script is not yours, it was injected: find where it comes from before allowing it.)`
    : blockedHosts.length
      ? `If ${blockedHosts.join(" and ")} ${blockedHosts.length === 1 ? "is" : "are"} yours or a service you use, add ${blockedHosts.length === 1 ? "it" : "them"} to the ${first.p.directive?.split(" ")[0] ?? "connect-src"} part of the Content-Security-Policy header. If not, find the script that calls ${blockedHosts.length === 1 ? "it" : "them"} (named above) and remove it.`
      : "Allow that source in the Content-Security-Policy header, or remove what the page tries to load. If you do not recognise it, it was injected: find where it comes from first.";
  return [
    {
      ...finding({
        category: "security",
        rule: "csp-violation",
        severity: "medium",
        title: `${list.length} Content-Security-Policy violation(s)`,
        detail: `The site's own security policy blocked ${first.p.what}${first.p.blocked ? `, called from ${first.p.where}` : ` at ${first.p.where}`}${note?.when ? ` ${note.when}` : ""}, so it does not run. Either the policy is too strict for a feature you use, or something unexpected was injected. Fix: ${fix}`,
        pageUrl: url,
        evidence,
        count: list.length,
      }),
      ...(note?.confirmedBy ? { confirmedBy: note.confirmedBy } : {}),
      steps: [`Open ${url} in Chrome`, ...(note?.when && /cookie/i.test(note.when) ? ["Accept the cookie banner"] : []), "Open DevTools (F12) and the Console tab", `See the red line: "${first.c.text.slice(0, 200)}"`],
      expected: "Everything the page needs runs under its own Content-Security-Policy: the Console shows no \"Refused to ...\" lines.",
      actual: `${first.c.text.slice(0, 400)}${first.p.hash ? ` (Chrome asks for '${first.p.hash}')` : ""}`,
    },
  ];
}

export const resourcesAgent: PageAgent = {
  id: "web.resources",
  name: "Missing files",
  description: "Finds images, scripts, styles and fonts that fail to load or answer with an error.",
  category: "functional",
  engine: "web",
  products: WEB_PRODUCTS,
  stage: "end",
  run({ url, signals: s }) {
    // Practice-site run (the-internet /broken_images): say what is missing when it is only pictures.
    // Round 11 (Lucky A11: "HTTP 500 was missed"): the server failing (5xx) on a call the page makes is
    // its own bug, said plainly, apart from missing pictures and files (4xx).
    const serverErrors = s.badResponses.filter((r) => /^5\d\d\s/.test(r));
    const missing = s.badResponses.filter((r) => !/^5\d\d\s/.test(r));
    const pics = missing.length > 0 && missing.every((r) => /\.(jpe?g|png|gif|webp|avif|svg|ico|bmp)(\?|$)/i.test(r.replace(/^\d+\s+/, "")));
    const n = new Set(missing).size;
    return [
      ...group(
        url,
        serverErrors,
        "server-error-response",
        "medium",
        `request${new Set(serverErrors).size === 1 ? "" : "s"} the page made failed on the server (HTTP ${[...new Set(serverErrors.map((r) => r.slice(0, 3)))].join(", ")})`,
        "The site's server answered with an error (HTTP 500-599) while the page loaded, so part of the page (data, a list, a form's options) may be missing. Check the server's error log at the time of the test for the cause.",
      ),
      ...group(
        url,
        missing,
        "broken-resource",
        "medium",
        pics ? (n === 1 ? "image does not load (broken image)" : "images do not load (broken images)") : "resource(s) returned an error status",
        pics ? "The page shows a broken picture: the image file answers with an error. Fix the address or upload the file." : "Images, scripts or styles the page needs could not be loaded.",
      ),
      ...group(
        url,
        s.failedRequests,
        "failed-request",
        "medium",
        "request(s) failed to load",
        "The browser could not fetch these files at all (DNS, network or blocked).",
      ),
    ];
  },
};

/**
 * Practice-site run (the-internet /slow: "a rogue GET request that takes 30 seconds"): a request the
 * page makes that is still waiting after 10 s keeps the browser's loading sign on and holds back what
 * depends on it. A request already waiting for 3 s is given up to 12 s before it is judged.
 */
export const hangingRequestsAgent: PageAgent = {
  id: "web.hanging-requests",
  name: "Requests that hang",
  description: "Finds requests the page makes that take 10 seconds or more to answer (or never do), which keep the page loading.",
  category: "performance",
  engine: "web",
  products: WEB_PRODUCTS,
  stage: "end",
  async run({ url, signals: s, page }) {
    const old = () => [...(s.pending ?? new Map()).entries()].filter(([u]) => !isInfraUrl(u));
    const waiting = old().filter(([, t]) => Date.now() - t >= 3_000);
    if (waiting.length) {
      const until = Math.min(...waiting.map(([, t]) => t)) + 12_000;
      while (Date.now() < until && old().some(([, t]) => Date.now() - t >= 3_000)) await page.waitForTimeout(500);
    }
    const hung = old().filter(([, t]) => Date.now() - t >= 10_000).map(([u, t]) => ({ url: u, ms: Date.now() - t, still: true }));
    const all = [...(s.slow ?? []).map((x) => ({ ...x, still: false })), ...hung].filter((x) => !isInfraUrl(x.url));
    if (!all.length) return [];
    const worst = all.sort((a, b) => b.ms - a.ms)[0];
    const seen = all
      .slice(0, 5)
      .map((x) => `${x.url.replace(/^https?:\/\/[^/]+/, "")}  ${x.still ? `still waiting after ${Math.round(x.ms / 1000)} s` : `answered after ${Math.round(x.ms / 1000)} s`} (while the page and the other checks were loading)`)
      .join("\n");
    // Round 11 (Lucky C4: "A request takes 22 s" while the test was loading the server): the
    // slowest request is timed again on its own, 3 times, before anything is reported. A send (POST)
    // is never sent again: it needs confirmation by hand.
    const times = s.nonGet?.has(worst.url) ? [] : await aloneTimes(page, worst.url);
    const v = hangVerdict(worst.ms, times);
    const f = finding({
      category: "performance",
      rule: v.kind === "load" ? "perf:slow-under-load" : "perf:hanging-request",
      severity: v.kind === "load" ? "info" : "medium",
      title: v.kind === "load" ? `A request took ${Math.round(worst.ms / 1000)} s only while the test was loading the site` : `A request takes ${Math.round(v.median / 1000)} s or more (the page keeps loading)`,
      detail:
        v.kind === "load"
          ? `While the page and the test's other checks were loading, one request took ${Math.round(worst.ms / 1000)} s. Timed again on its own, 3 times, it took ${v.list}: a load effect, given for information only.`
          : "The page asks the server for something that takes 10 seconds or more to answer, so the browser keeps showing that the page is loading and anything waiting for it stays empty. Make it answer quickly, load it later, or give it a timeout.",
      pageUrl: url,
      evidence: `${seen}${times.length ? `\nTimed again on its own, 3 times: ${v.list} (median ${(v.median / 1000).toFixed(1)} s)` : ""}`,
      ...(v.kind === "slow" ? { confirmedBy: `Timed again on its own 3 times: ${v.list}` } : {}),
    });
    if (v.kind === "unsure") toManual(f, "needs-confirmation", v.why);
    return [f];
  },
};

/** Round 11 (C4): one GET of the address, alone, 3 times; each time in ms (12 s at most, a timeout counts as 12 s). */
async function aloneTimes(page: Page, url: string): Promise<number[]> {
  const out: number[] = [];
  for (let i = 0; i < 3; i++) {
    const t0 = Date.now();
    const ok = await page
      .context()
      .request.get(url, { timeout: 12_000, failOnStatusCode: false, maxRedirects: 5 })
      .then(async (r) => {
        await r.body().catch(() => undefined);
        return true;
      })
      .catch((e: Error) => (/timeout/i.test(e.message) ? true : false));
    if (!ok) return [];
    out.push(Math.min(Date.now() - t0, 12_000));
  }
  return out;
}

/**
 * Round 11 (C4): what 3 timings alone say about a request that was slow under load. Pure, for tests.
 * - all 3 at 10 s or more: slow for real;
 * - all 3 under 3 s: it was the load (information only);
 * - otherwise, or no timings (a send, or the request failed): needs confirmation.
 */
export function hangVerdict(loadedMs: number, times: number[]): { kind: "slow" | "load" | "unsure"; median: number; list: string; why: string } {
  const sorted = [...times].sort((a, b) => a - b);
  const median = sorted.length ? sorted[Math.floor(sorted.length / 2)] : loadedMs;
  const list = times.map((t) => `${(t / 1000).toFixed(1)} s`).join(", ");
  if (times.length === 3 && times.every((t) => t >= 10_000)) return { kind: "slow", median, list, why: "" };
  if (times.length === 3 && times.every((t) => t < 3_000)) return { kind: "load", median, list, why: "" };
  const why = times.length
    ? `It took ${Math.round(loadedMs / 1000)} s while the test was loading the site, and ${list} when timed again on its own: the runs differ, so it is not counted as a bug until a person times it.`
    : `It took ${Math.round(loadedMs / 1000)} s while the test was loading the site. It is a send (or could not be fetched again on its own), so the test did not time it again: check it by hand.`;
  return { kind: "unsure", median, list, why };
}

export const mixedContentAgent: PageAgent = {
  id: "web.mixed-content",
  name: "Mixed content",
  description: "Finds files loaded over plain HTTP on secure HTTPS pages.",
  category: "security",
  engine: "web",
  products: WEB_PRODUCTS,
  stage: "end",
  run({ url, signals }) {
    return mixedContentFinding(url, [...new Set(signals.insecure)]);
  },
};
