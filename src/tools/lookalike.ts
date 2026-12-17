import path from "node:path";
import { chromium } from "playwright";
import { isPrivateHost, platformNote, platformOf, registrableDomain, systemDns, type DnsLookup } from "../agents/web/domain.js";
import { WEB_PRODUCTS } from "../products.js";
import type { Tool, ToolContext, ToolFinding, ToolOutput } from "./types.js";

/**
 * Lookalike domains, in the way dnstwist works: typo and look-alike versions of the client's domain
 * (glvinfotech → glvlnfotech, glv-infotech, glvinfotech.co, glvinfotecch…) are looked up in public
 * DNS. A registered one with mail servers can send phishing email that looks like the client's; one
 * with a website can host a fake login page. Round 9 (Lucky): each registered lookalike's front page
 * is opened once, read-only, for a picture and to see whether it is parked, has a sign-in form or
 * copies the site. Nothing is filled in or clicked.
 */

const KEYBOARD: Record<string, string> = {
  q: "wa", w: "qes", e: "wrd", r: "etf", t: "ryg", y: "tuh", u: "yij", i: "uok", o: "ipl", p: "o",
  a: "qsz", s: "awdz", d: "sefx", f: "drgc", g: "fthv", h: "gyjb", j: "hukn", k: "jilm", l: "kop",
  z: "asx", x: "zsdc", c: "xdfv", v: "cfgb", b: "vghn", n: "bhjm", m: "njk",
};
const GLYPHS: Record<string, string[]> = { o: ["0"], l: ["1", "i"], i: ["1", "l"], e: ["3"], a: ["4"], s: ["5"], m: ["rn"], w: ["vv"], g: ["q"], b: ["d"], d: ["b", "cl"], n: ["m"], u: ["v"] };
export const LOOKALIKE_TLDS = ["com", "in", "co.in", "net", "org", "co", "info", "online", "site", "app", "io", "shop", "store", "biz", "xyz"];

/** The lookalike names of a domain, without the domain itself. Pure, for tests. */
export function lookalikes(domain: string, max = 600): string[] {
  const dot = domain.indexOf(".");
  const name = domain.slice(0, dot);
  const tld = domain.slice(dot + 1);
  const out = new Set<string>();
  const add = (n: string, t = tld) => {
    if (n && n !== name && /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(n)) out.add(`${n}.${t}`);
  };
  for (let i = 0; i < name.length; i++) {
    add(name.slice(0, i) + name.slice(i + 1)); // omission
    add(name.slice(0, i) + name[i] + name.slice(i)); // repetition
    if (i < name.length - 1) add(name.slice(0, i) + name[i + 1] + name[i] + name.slice(i + 2)); // swap
    for (const k of KEYBOARD[name[i]] ?? "") add(name.slice(0, i) + k + name.slice(i + 1)); // typo
    for (const g of GLYPHS[name[i]] ?? []) add(name.slice(0, i) + g + name.slice(i + 1)); // look-alike letters
    if (i > 0) add(`${name.slice(0, i)}-${name.slice(i)}`); // hyphen
  }
  for (const w of ["login", "secure", "support", "pay", "online", "app", "my", "account", "help", "official", "india", "verify"]) {
    add(`${name}-${w}`);
    add(`${w}-${name}`);
    add(`${name}${w}`);
  }
  for (const t of LOOKALIKE_TLDS) if (t !== tld) out.add(`${name}.${t}`);
  out.delete(domain);
  return [...out].slice(0, max);
}

export interface Lookalike {
  name: string;
  addresses: string[];
  mx: string[];
}

/** What the lookalike's front page showed, when it was opened once (read-only) for a picture. */
export interface LookalikePage {
  opened: boolean;
  /** Who parks it ("GoDaddy", "Sedo"…), or "a for-sale page", when it is a parked page. */
  parked?: string;
  /** A sign-in form (a password box): seen in the browser, and in the page's HTML too when `loginTwice`. */
  loginForm?: boolean;
  loginTwice?: boolean;
  /** It shows the client's own name or page title. */
  copiesSite?: boolean;
  /** It sends visitors on to the client's own site (so it is the client's). */
  redirectsHome?: boolean;
  title?: string;
  screenshot?: string;
}

/** Parking services, by the words and scripts on their pages and their name servers. */
const PARKERS: [RegExp, string][] = [
  [/godaddy|wsimg\.com\/parking|parking-lander|secureserver\.net|domaincontrol\.com|afternic/i, "GoDaddy"],
  [/sedo(parking)?\b|sedo\.com/i, "Sedo"],
  [/parkingcrew/i, "ParkingCrew"],
  [/bodis\.com|\bbodis\b/i, "Bodis"],
  [/\bdan\.com|undeveloped\.com/i, "Dan.com"],
  [/hugedomains/i, "HugeDomains"],
  [/above\.com/i, "Above.com"],
];
const PARKED_WORDS = /\b(domain (name )?(is |may be )?(for sale|parked)|this domain (is|may be) (for sale|available)|buy this domain|get this domain|is parked free|parked (domain|page)|make (an|us an) offer|inquire about this domain|domain has expired|this domain is available|domain (name )?for sale)\b/i;

/**
 * The addresses parking companies point parked domains at (Lucky, round 10: "lvinfotechsolutions.com
 * is a GoDaddy parked page"): GoDaddy's parking lander answers on these, whatever its page says.
 */
const PARK_IPS: Record<string, string> = { "76.223.105.230": "GoDaddy", "13.248.243.5": "GoDaddy", "34.102.136.180": "GoDaddy" };

/** Who parks a lookalike, from its page, its name servers and its addresses; undefined when it is not parked. Pure, for tests. */
export function parkedBy(html: string, ns: string[] = [], addresses: string[] = []): string | undefined {
  const parkNs = /parkingcrew|sedoparking|bodis|above\.com|dan\.com|afternic|parklogic|namebrightdns|hugedomains/i;
  const wordy = PARKED_WORDS.test(html) || /wsimg\.com\/parking|parking-lander|sedoparking|parkingcrew|\/lander\b/i.test(html);
  const byIp = addresses.map((a) => PARK_IPS[a]).find(Boolean);
  if (!wordy && !ns.some((n) => parkNs.test(n)) && !byIp) return undefined;
  const hay = `${html.slice(0, 200_000)} ${ns.join(" ")}`;
  return PARKERS.find(([re]) => re.test(hay))?.[1] ?? byIp ?? "a for-sale page";
}

/**
 * Mail records a registrar or parking company puts on every domain it sells (GoDaddy's
 * secureserver.net, Namecheap's forwarding): they exist whether or not anyone uses the mail, so they
 * prove nothing (Lucky, round 10: "the mail servers are GoDaddy's default records. 'Working mail
 * servers' is not proven").
 */
export const DEFAULT_MAIL = /secureserver\.net|domaincontrol\.com|registrar-servers\.com|parking|sedo|bodis|above\.com|dan\.com|afternic|namebright|hugedomains|^localhost|^127\.|^0\.0\.0\.0/i;

/** The lookalike's mail servers that are not a "no mail" record or a registrar's default. Pure, for tests. */
export const ownMailServers = (l: Pick<Lookalike, "mx">) => l.mx.filter((m) => m && m !== "." && !DEFAULT_MAIL.test(m));

/**
 * Whether a lookalike's mail really works, as far as public records can show it: two signs that
 * agree, never a registrar's defaults. Its own mail servers (not the registrar's default records)
 * AND a sending record (SPF) that names senders other than the registrar's defaults. A parked
 * domain's mail never counts: nobody set it up. Pure, for tests.
 */
export function activeMail(l: Lookalike, txt: string[], parked: boolean): boolean {
  if (parked) return false;
  if (!ownMailServers(l).length) return false;
  return txt.some((t) => {
    if (!/^v=spf1\b/i.test(t)) return false;
    const senders = t.split(/\s+/).slice(1).filter((x) => /^[+?~]?(include:|ip4:|ip6:|a\b|mx\b|redirect=)/i.test(x));
    return senders.some((x) => !DEFAULT_MAIL.test(x));
  });
}

/**
 * How risky a registered lookalike is. Lucky, rounds 9 and 10: a parked page is Medium; High only
 * when the page has a sign-in form, copies the site, or its mail really works. A High needs two
 * signs that agree (the browser and the page's HTML, or the domain's own mail servers and its own
 * sending record); one sign alone is Medium. A lookalike is someone else's domain: it is listed as
 * a risk outside the release, never a reason to stop it. Pure, for tests.
 */
export function lookalikeRisk(
  l: Lookalike,
  ownAddresses: string[],
  page: LookalikePage = { opened: false },
  mailWorks = false,
): { severity: "high" | "medium" | "low"; why: string; confirmedBy?: string } | null {
  if (!l.addresses.length && !l.mx.length) return null;
  if (l.addresses.some((a) => ownAddresses.includes(a))) return null; // the client's own (same server)
  if (page.redirectsHome) return null; // it sends visitors to the client's own site
  if (page.loginForm && page.loginTwice) return { severity: "high", why: "its page shows a sign-in form (a password box), which can collect your customers' passwords", confirmedBy: "The password box was seen in a real browser and in the page's own HTML" };
  if (page.copiesSite && !page.parked) return { severity: "high", why: "its page shows your name or your page title, so it looks like a copy of your site", confirmedBy: "Your name or title was found on its page in a real browser and in the page's HTML" };
  if (mailWorks && !page.parked) return { severity: "high", why: "its own mail servers are set up and it names who may send its email, so it can send email in a look-alike name", confirmedBy: "Its own mail servers (not a registrar's default records) answer in DNS, and its sending record (SPF) names real senders" };
  if (page.loginForm) return { severity: "medium", why: "its page seems to show a sign-in form (seen once in a browser, not in its HTML): a person should look" };
  const defaults = l.mx.length > 0 && !ownMailServers(l).length;
  const mailNote = l.mx.length ? (defaults ? "; its mail records are the registrar's default records, which does not prove that mail works" : "; it has mail servers, but nothing shows they are used to send email") : "";
  if (page.parked) return { severity: "medium", why: `it is a parked page (${page.parked}): not used against you now, but anyone can buy it and use it for phishing${mailNote}` };
  if (l.mx.length) return { severity: "medium", why: defaults ? "it has only the registrar's default mail records, which does not prove that mail works" : "it has mail servers, but nothing shows they are used to send email" };
  return { severity: "medium", why: page.opened ? "it has a website that is not yours" : "it has a website, which could be a fake copy of yours" };
}

/** The client's name as people read it, from the home page title: "GLV Infotech Solutions". Pure, for tests. */
export function brandOf(title: string): string {
  const first = title.split(/\s[|\u2013\u2014-]\s|\s*[|\u2013\u2014:]\s*/)[0]?.trim() ?? "";
  return first.length >= 4 && !/^(home|welcome|index)$/i.test(first) ? first : "";
}

/** Opens a lookalike's front page once (read-only): a picture, and what it shows. */
async function lookAt(name: string, ownDomain: string, brand: string, outDir: string, browser: import("playwright").Browser): Promise<LookalikePage> {
  const url = `http://${name}/`;
  let html = "";
  try {
    const res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(12_000) });
    html = (await res.text()).slice(0, 500_000);
  } catch {
    // The page may still open in a browser.
  }
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  try {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 20_000 });
    await page.waitForLoadState("networkidle", { timeout: 6_000 }).catch(() => {});
    const finalHost = new URL(page.url()).hostname;
    const seen = (await page.evaluate(() => ({
      title: document.title,
      text: (document.body?.innerText ?? "").slice(0, 20_000),
      html: document.documentElement.outerHTML.slice(0, 300_000),
      password: Array.from(document.querySelectorAll('input[type="password"]')).some((e) => (e as HTMLElement).offsetWidth > 0),
    }))) as { title: string; text: string; html: string; password: boolean };
    const file = `lookalike-${name.replace(/[^a-z0-9.-]/gi, "_")}.png`;
    await page.screenshot({ path: path.join(outDir, file) }).catch(() => undefined);
    const all = `${seen.html} ${html}`;
    const parked = parkedBy(all);
    const mentions = (t: string) => Boolean(brand) && t.toLowerCase().includes(brand.toLowerCase());
    return {
      opened: true,
      title: seen.title,
      screenshot: file,
      ...(parked ? { parked } : {}),
      ...(seen.password ? { loginForm: true, loginTwice: /<input[^>]+type=["']?password/i.test(html) } : {}),
      ...(!parked && (mentions(seen.title) || mentions(seen.text)) && mentions(html) ? { copiesSite: true } : {}),
      ...(registrableDomain(finalHost) === ownDomain ? { redirectsHome: true } : {}),
    };
  } catch {
    // Round 10 (Lucky: "Add a screenshot of the lookalike page"): whatever the browser shows, even a half-loaded page.
    const file = `lookalike-${name.replace(/[^a-z0-9.-]/gi, "_")}.png`;
    const shot = page.url() !== "about:blank" ? await page.screenshot({ path: path.join(outDir, file), timeout: 8_000 }).then(() => file).catch(() => undefined) : undefined;
    const parked = html ? parkedBy(html) : undefined;
    return { opened: Boolean(html) || Boolean(shot), ...(shot ? { screenshot: shot } : {}), ...(parked ? { parked } : {}) };
  } finally {
    await context.close().catch(() => {});
  }
}

async function pool<T, R>(items: T[], size: number, fn: (x: T) => Promise<R>, signal: AbortSignal): Promise<R[]> {
  const out: R[] = [];
  let i = 0;
  await Promise.all(
    Array.from({ length: size }, async () => {
      while (i < items.length) {
        signal.throwIfAborted();
        const x = items[i++];
        out.push(await fn(x));
      }
    }),
  );
  return out;
}

export async function findLookalikes(domain: string, d: DnsLookup, signal: AbortSignal, max = 600): Promise<{ registered: Lookalike[]; checked: number }> {
  const names = lookalikes(domain, max);
  const found = await pool(
    names,
    16,
    async (name) => {
      const [addresses, mx] = await Promise.all([d.a(name).catch(() => []), d.mx(name).catch(() => [])]);
      return { name, addresses, mx: mx.map((m) => m.exchange) };
    },
    signal,
  );
  return { registered: found.filter((f) => f.addresses.length || f.mx.length), checked: names.length };
}

export const lookalikeTool: Tool = {
  id: "lookalike",
  name: "Lookalike domains",
  maker: "GLV Infotech (built in), in the way of dnstwist",
  description:
    "Makes the typo and look-alike versions of the client's domain (a missing letter, 0 for o, a hyphen, -login, another ending such as .co.in) and looks each up in public DNS. Registered ones with mail servers or a website are listed: phishers use them to send email and host fake login pages in the client's name.",
  checks: ["Typos, swapped and doubled letters, look-alike letters (0/o, rn/m), hyphens", "Added words (-login, secure-, -support) and other endings (.in, .co.in, .net, .shop…)", "Mail servers (phishing email) and websites (fake pages) on each", "Each registered lookalike's front page opened once (read-only) for a picture: parked or for sale (GoDaddy, Sedo), a sign-in form, a copy of the site"],
  products: WEB_PRODUCTS,
  category: "security",
  safety: "safe",
  takes: "1 to 2 minutes",
  licence: "GLV's own",
  homepage: "https://github.com/elceef/dnstwist",
  signedIn: "public",
  options: [{ id: "max", label: "Most names to check", choices: ["200", "600", "1200"].map((v) => ({ value: v, label: v })), default: "600" }],
  async ready() {
    return null;
  },
  async run(ctx: ToolContext): Promise<ToolOutput> {
    const host = new URL(ctx.startUrl).hostname;
    if (isPrivateHost(host)) return { findings: [], summary: ["The site is on a private address: nothing to check"], tested: "Nothing: private address" };
    const platform = platformOf(host);
    if (platform) throw new Error(platformNote(host, platform, "its domain name and names that look like it"));
    const domain = registrableDomain(host);
    const d = systemDns();
    const own = [...(await d.a(domain).catch(() => [])), ...(await d.a(host).catch(() => []))];
    const { registered, checked } = await findLookalikes(domain, d, ctx.signal, Number(ctx.options.max) || 600);
    const findings: ToolFinding[] = [];
    const rows: string[][] = [];
    const images: { file: string; label: string }[] = [];
    // The client's name, to spot a copy of the site.
    let brand = "";
    try {
      const home = await fetch(ctx.startUrl, { signal: AbortSignal.timeout(10_000) }).then((r) => r.text());
      brand = brandOf(/<title[^>]*>([^<]*)<\/title>/i.exec(home)?.[1]?.trim() ?? "");
    } catch {
      // No name: copies are not looked for.
    }
    const notOurs = registered.filter((l) => !l.addresses.some((a) => own.includes(a)));
    const browser = notOurs.some((l) => l.addresses.length) ? await chromium.launch().catch(() => undefined) : undefined;
    try {
      for (const l of registered) {
        if (ctx.signal.aborted) break;
        const ours = l.addresses.some((a) => own.includes(a));
        const looked = !ours && l.addresses.length && browser && images.length < 12 ? await lookAt(l.name, domain, brand, ctx.outDir, browser) : { opened: false };
        const [txt, ns] = await Promise.all([d.txt(l.name).catch(() => []), d.ns(l.name).catch(() => [])]);
        const parkedNow = looked.parked ?? parkedBy("", ns, l.addresses);
        const page: LookalikePage = { ...looked, ...(parkedNow ? { parked: parkedNow } : {}) };
        const risk = lookalikeRisk(l, own, page, activeMail(l, txt, Boolean(page.parked)));
        const shows = page.parked ? `parked (${page.parked})` : page.loginForm ? "sign-in form" : page.copiesSite ? "copy of your site" : page.opened ? "a website" : "-";
        rows.push([l.name, l.addresses.slice(0, 2).join(", ") || "-", l.mx.slice(0, 2).join(", ") || "-", shows, risk ? risk.severity : "yours"]);
        if (page.screenshot) images.push({ file: page.screenshot, label: `${l.name}: ${shows}` });
        if (!risk) continue;
        findings.push({
          category: "security",
          rule: "lookalike:registered",
          severity: risk.severity,
          title: page.parked ? `${l.name} looks like ${domain}: a parked page (${page.parked})` : `${l.name} looks like ${domain} and is registered`,
          detail: `Someone owns ${l.name}: ${risk.why}. Check who owns it (whois). If it is not yours, report it to the registrar's abuse contact and to CERT-In (incident@cert-in.org.in), warn customers, and consider buying the most likely typos yourself. A strict DMARC policy (p=reject) on your own domain also helps customers' mail servers.`,
          pageUrl: `https://${domain}/`,
          evidence: `${l.name}: website ${l.addresses.join(", ") || "none"}; mail servers ${l.mx.join(", ") || "none"}${page.opened ? `; its page: ${shows}${page.title ? ` ("${page.title.slice(0, 80)}")` : ""}` : ""}`,
          key: `lookalike:${l.name}`,
          ...(page.screenshot ? { screenshot: page.screenshot } : {}),
          ...(risk.confirmedBy ? { confirmedBy: risk.confirmedBy } : {}),
        });
      }
    } finally {
      await browser?.close().catch(() => {});
    }
    return {
      findings,
      summary: [`${checked} lookalike names of ${domain} checked, ${registered.length} registered, ${findings.length} not on your servers`],
      tested: `${checked} lookalike names of ${domain}`,
      table: { title: "Registered lookalikes", columns: ["Domain", "Website", "Mail", "Its page", "Risk"], rows },
      ...(images.length ? { images } : {}),
    };
  },
};
