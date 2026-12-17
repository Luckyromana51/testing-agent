import { adUrlName } from "../../ad-hosts.js";
import { finding } from "../../runner/finding.js";
import { WEB_PRODUCTS } from "../../products.js";
import type { Finding } from "../../types.js";
import type { PageAgent, SiteAgent, SiteContext } from "../types.js";
import { getText } from "./geo.js";

/**
 * Signs that a site was hacked: the spam, scripts and hidden links attackers plant on WordPress and
 * shared-hosting sites (casino, pharma and "slot gacor" links, the Japanese keyword hack, injected
 * redirect scripts, web skimmers, defacements). All read-only: the page as a visitor gets it.
 */

/** Words of the SEO spam attackers hide in hacked pages. */
export const SPAM_WORDS =
  /\b(viagra|cialis|levitra|tadalafil|sildenafil|pharmacy online|buy (cheap )?pills|casino online|online casino|slot gacor|slot online|situs slot|judi (bola|online)|togel|sbobet|poker online|bandar|rtp slot|maxwin|scatter hitam|payday loans?|replica (watches|handbags)|escort service|porn|xxx|crypto doubler|cheap (nike|jordans|ugg|oakley)|essay writing service)\b/i;

/** Script patterns that obfuscated injected malware uses, with what each usually means. */
export const SCRIPT_SIGNS: [RegExp, string][] = [
  [/eval\s*\(\s*(atob|unescape|decodeURIComponent|String\.fromCharCode)\s*\(/i, "eval of decoded text (obfuscated code)"],
  [/document\.write\s*\(\s*unescape\s*\(/i, "document.write of escaped text"],
  [/String\.fromCharCode\s*\(\s*(\d+\s*,\s*){30,}/i, "a long String.fromCharCode chain (hidden code)"],
  [/\\x[0-9a-f]{2}(\\x[0-9a-f]{2}){40,}/i, "a long run of \\x escapes (hidden code)"],
  [/navigator\.userAgent[\s\S]{0,120}(googlebot|bing|yandex)[\s\S]{0,200}location/i, "different behaviour for search engine bots (cloaking)"],
  [/document\.referrer[\s\S]{0,120}(google|bing|yahoo)[\s\S]{0,200}(location|window\.open)/i, "redirect only for visitors coming from Google (a classic hack)"],
  [/(coinhive|cryptonight|coin-hive|cryptoloot|webminepool|minero\.cc)/i, "a crypto-mining script"],
  [/(?:cc_?number|cardnumber|card-number|cvv|cvc)[\s\S]{0,300}(?:btoa|atob|XMLHttpRequest|fetch|new Image\(\)\.src|sendBeacon)\s*\(/i, "card fields read and sent away (a web skimmer, Magecart)"],
];

/**
 * Text that defacers leave. Only phrases that almost never appear in normal writing: "owned by"
 * and "greetz" were dropped (an article saying a company is "owned by" another is not a hack).
 */
export const DEFACE = /\b(hacked by|h4ck3d|hacked\s+by|defaced by|security is (just )?an illusion|was here\s*[-–]+\s*\w+)\b/i;

export interface DefaceFacts {
  title: string;
  /** Page text outside articles, blog posts and comments. */
  outsideArticle: string;
  /** Words on the whole page. */
  words: number;
  /** The page has an article, blog post or comment area. */
  hasArticle: boolean;
}

/**
 * Is the page defaced? Pure, for tests. Words alone are not enough: the defacer's phrase must be
 * in the title, or outside any article on a page that has lost almost all its content. A phrase on
 * a full page outside articles is "needs manual check" (High), never Critical.
 */
export function defacement(f: DefaceFacts): { level: "defaced" | "check" ; where: string; text: string } | null {
  const inTitle = DEFACE.exec(f.title);
  if (inTitle) return { level: "defaced", where: "the page title", text: f.title.slice(0, 160) };
  const m = DEFACE.exec(f.outsideArticle);
  if (!m) return null;
  const at = m.index;
  const text = f.outsideArticle.slice(Math.max(0, at - 70), at + m[0].length + 70).replace(/\s+/g, " ").trim();
  // Content replaced: a defaced page is a short message, not a full site page.
  if (f.words < 150) return { level: "defaced", where: "the page text (the page has almost no other content)", text };
  return { level: "check", where: "the page text, outside any article", text };
}

/** Pure: which injected-script signs a script's text has. */
export function scriptSigns(code: string): string[] {
  return SCRIPT_SIGNS.filter(([re]) => re.test(code)).map(([, what]) => what);
}

/** Marks the defacer's words in red on the page and takes a picture of them. */
async function highlightShot(page: import("playwright").Page, dir: string, index: number): Promise<string | undefined> {
  try {
    const found = await page.evaluate(`(function () {
      var re = new RegExp(${JSON.stringify(DEFACE.source)}, "i");
      var walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (var n = walker.nextNode(); n; n = walker.nextNode()) {
        var m = re.exec(n.nodeValue || "");
        if (!m) continue;
        var range = document.createRange();
        range.setStart(n, m.index); range.setEnd(n, m.index + m[0].length);
        var mark = document.createElement("mark");
        mark.setAttribute("data-glv-mark", "1");
        mark.style.cssText = "background:#ffeb3b;outline:4px solid #e53935;color:#000";
        range.surroundContents(mark);
        mark.scrollIntoView({ block: "center" });
        return true;
      }
      return false;
    })()`);
    const file = `page-${index}-defaced.jpg`;
    await page.screenshot({ path: `${dir}/${file}`, type: "jpeg", quality: 70 });
    if (found) await page.evaluate(`document.querySelectorAll("[data-glv-mark]").forEach(function (m) { m.replaceWith(document.createTextNode(m.textContent)); })`);
    return file;
  } catch {
    return undefined;
  }
}

interface DomFacts {
  hiddenLinks: { href: string; text: string; how: string; inMenu?: boolean }[];
  hiddenIframes: string[];
  inlineScripts: string[];
  externalScripts: string[];
  text: string;
  title: string;
  outsideArticle: string;
  words: number;
  hasArticle: boolean;
}

const DOM_SCRIPT = `(function () {
  var host = location.hostname.replace(/^www\\./, "");
  function hiddenHow(el) {
    for (var n = el; n && n !== document.body; n = n.parentElement) {
      var s = getComputedStyle(n);
      if (s.display === "none") return "display:none";
      if (s.visibility === "hidden") return "visibility:hidden";
      if (parseFloat(s.opacity) === 0) return "opacity:0";
      if (parseFloat(s.fontSize) < 2) return "font-size near 0";
      var r = n.getBoundingClientRect();
      if (r.right < -500 || r.bottom < -500 || r.left > 20000) return "moved off the screen";
      if ((s.overflow === "hidden" || s.clip !== "auto") && (r.width <= 1 || r.height <= 1)) return "squeezed to 1 pixel";
    }
    return "";
  }
  var hiddenLinks = [];
  var links = document.querySelectorAll("a[href]");
  for (var i = 0; i < links.length && hiddenLinks.length < 40; i++) {
    var a = links[i];
    var h = a.href;
    if (!/^https?:/.test(h)) continue;
    var other = new URL(h).hostname.replace(/^www\\./, "") !== host;
    if (!other) continue;
    var how = hiddenHow(a);
    // A closed menu, a phone-only menu or a cookie panel hides its links on purpose: that is a
    // template element, not injected spam (spam words are still checked below for every link).
    var inMenu = !!a.closest("nav, header, footer, [role=navigation], [role=menu], [role=dialog], .menu, .sub-menu, .dropdown, .dropdown-menu, .offcanvas, .mobile-menu, .mega-menu, .cookie, [class*=cookie], [aria-hidden=true]");
    if (how) hiddenLinks.push({ href: h, text: (a.textContent || "").trim().slice(0, 80), how: how, inMenu: inMenu });
  }
  var hiddenIframes = [];
  var frames = document.querySelectorAll("iframe[src]");
  for (var j = 0; j < frames.length; j++) {
    var f = frames[j];
    var r = f.getBoundingClientRect();
    var fs = getComputedStyle(f);
    if ((r.width <= 2 && r.height <= 2) || fs.display === "none" || fs.visibility === "hidden") {
      try { if (new URL(f.src).hostname.replace(/^www\\./, "") !== host) hiddenIframes.push(f.src); } catch (e) {}
    }
  }
  var inline = [], external = [];
  var scripts = document.querySelectorAll("script");
  for (var k = 0; k < scripts.length; k++) {
    if (scripts[k].src) external.push(scripts[k].src);
    else if (scripts[k].textContent && !/json|template/i.test(scripts[k].type || "")) inline.push(scripts[k].textContent.slice(0, 20000));
  }
  var ARTICLE = "article, [itemprop=articleBody], .entry-content, .post-content, .article-content, .blog-post, .post-body, .comments, #comments, .comment-list, blockquote";
  var hasArticle = !!document.querySelector(ARTICLE);
  var outside = "";
  if (document.body) {
    var copy = document.body.cloneNode(true);
    copy.querySelectorAll(ARTICLE + ", script, style, noscript, template").forEach(function (n) { n.remove(); });
    outside = (copy.textContent || "").replace(/\s+/g, " ");
  }
  var bodyText = document.body ? document.body.innerText : "";
  return { hiddenLinks: hiddenLinks, hiddenIframes: hiddenIframes, inlineScripts: inline.slice(0, 40), externalScripts: external.slice(0, 80), text: bodyText.slice(0, 20000), title: document.title, outsideArticle: outside.slice(0, 20000), words: bodyText.split(/\s+/).filter(Boolean).length, hasArticle: hasArticle };
})()`;

export const hackedAgent: PageAgent = {
  id: "sec.hacked",
  name: "Hacked site and SEO spam",
  description:
    "Looks for signs the site was hacked: hidden spam links (casino, pharma, slot), hidden iframes to other sites, obfuscated or redirecting scripts, crypto miners, card skimmers, and defacement text.",
  category: "security",
  engine: "web",
  products: WEB_PRODUCTS,
  stage: "end",
  skipErrorPages: true,
  async run({ page, url, artifactsDir, index }) {
    const facts = (await page.evaluate(DOM_SCRIPT)) as DomFacts;
    const out: Finding[] = [];
    const spamLinks = facts.hiddenLinks.filter((l) => SPAM_WORDS.test(`${l.text} ${l.href}`));
    if (spamLinks.length) {
      out.push(
        finding({
          category: "security",
          rule: "hack:hidden-spam-links",
          severity: "critical",
          title: `${spamLinks.length} hidden spam link${spamLinks.length === 1 ? "" : "s"} on the page`,
          detail:
            "The page has links to casino, pharma or similar sites that visitors cannot see but Google can: the classic sign of a hacked site (SEO spam). Google can drop the site from results or mark it as hacked. Clean the infected files or database rows, change all passwords and update every plugin.",
          pageUrl: url,
          evidence: spamLinks.slice(0, 8).map((l) => `${l.how}: "${l.text}" → ${l.href}`).join("\n"),
        }),
      );
    }
    // Hidden links inside menus, or to the usual social, app-store and map sites, are the theme's own.
    const COMMON = /(facebook|instagram|twitter|x\.com|linkedin|youtube|pinterest|tiktok|whatsapp|wa\.me|t\.me|telegram|apple\.com|google\.|goo\.gl|maps\.|play\.google|apps\.apple|github|medium|behance|dribbble|clutch\.co|g2\.com|trustpilot)/i;
    const odd = facts.hiddenLinks.filter((l) => !l.inMenu && !COMMON.test(l.href));
    if (!spamLinks.length && odd.length >= 5) {
      out.push(
        finding({
          category: "security",
          rule: "hack:hidden-links",
          severity: "medium",
          title: `${odd.length} hidden links to other sites`,
          detail: "Links to other sites that visitors cannot see are a common sign of injected SEO spam (or a theme selling hidden links). Check where they come from and remove them.",
          pageUrl: url,
          evidence: odd.slice(0, 8).map((l) => `${l.how}: "${l.text}" → ${l.href}`).join("\n"),
        }),
      );
    }
    const visibleSpam = facts.text.match(new RegExp(SPAM_WORDS.source, "gi")) ?? [];
    if (!spamLinks.length && visibleSpam.length >= 3 && !SPAM_WORDS.test(facts.title)) {
      out.push(
        finding({
          category: "security",
          rule: "hack:spam-text",
          severity: "high",
          title: "Spam words on the page",
          detail: "The page text has several gambling, pharma or loan spam words that do not match the site. Check whether comments, a plugin or an injected database row added them.",
          pageUrl: url,
          evidence: [...new Set(visibleSpam.map((w) => w.toLowerCase()))].slice(0, 10).join(", "),
        }),
      );
    }
    // Round 11 (Lucky): hidden frames from known ad, analytics and consent hosts are how ad and
    // tracking code works (a 0-pixel sync frame), not malware: a Low privacy note. Only a hidden
    // frame to an unknown host is the High "drive-by" sign.
    const adFrames = facts.hiddenIframes.filter((src) => adUrlName(src));
    const oddFrames = facts.hiddenIframes.filter((src) => !adUrlName(src));
    if (oddFrames.length) {
      out.push(
        finding({
          category: "security",
          rule: "hack:hidden-iframe",
          severity: "high",
          title: "Invisible frame loads an unknown site",
          detail: "A 0-pixel or hidden iframe loads a page from another site that is not a known ad, analytics or consent service. Attackers use these to load malware or fake ad clicks. Find the code that adds it and remove it if the site did not add it on purpose.",
          pageUrl: url,
          evidence: oddFrames.slice(0, 5).join("\n"),
        }),
      );
    }
    if (adFrames.length) {
      const names = [...new Set(adFrames.map((src) => adUrlName(src)))];
      out.push(
        finding({
          category: "security",
          rule: "privacy:ad-iframe",
          severity: "low",
          title: `Hidden ad or tracking frames (${names.join(", ")})`,
          detail: "The page loads invisible frames from known ad or tracking services. This is how their code works, not malware, but it shares visitor data with them: list them in the privacy notice and load them only after cookie consent.",
          pageUrl: url,
          evidence: adFrames.slice(0, 5).map((src) => `${adUrlName(src)}: ${src}`).join("\n"),
          expected: "Ad and tracking frames load only after the visitor agrees, and the privacy notice names them.",
        }),
      );
    }
    const signs = new Map<string, string>();
    for (const code of facts.inlineScripts) for (const s of scriptSigns(code)) if (!signs.has(s)) signs.set(s, code.replace(/\s+/g, " ").slice(0, 160));
    for (const [what, sample] of signs) {
      const skimmer = /skimmer/.test(what);
      out.push(
        finding({
          category: "security",
          rule: skimmer ? "hack:skimmer" : /mining/.test(what) ? "hack:cryptominer" : "hack:suspicious-script",
          severity: skimmer || /mining|Google|bots/.test(what) ? "critical" : "high",
          title: `Suspicious script: ${what}`,
          detail:
            "Code like this is rarely written by developers; it is how injected malware hides. Compare the page's template and the site's files with a clean copy (or a backup), remove the injected code, then change passwords and update the CMS and plugins.",
          pageUrl: url,
          evidence: sample,
        }),
      );
    }
    const miners = facts.externalScripts.filter((s) => /(coinhive|cryptoloot|webminepool|coin-hive|minero)/i.test(s));
    if (miners.length && !signs.size) {
      out.push(finding({ category: "security", rule: "hack:cryptominer", severity: "critical", title: "A crypto-mining script runs on the page", detail: "The page loads a crypto miner, which uses visitors' processors to make money for an attacker. Remove it and find how it got in.", pageUrl: url, evidence: miners.join("\n") }));
    }
    const deface = defacement(facts);
    if (deface) {
      // Check twice before reporting: load the page again (twice) and look for the same words.
      let seen = 0;
      for (let i = 0; i < 2; i++) {
        const again = await page.context().request.get(url, { timeout: 20_000, failOnStatusCode: false }).catch(() => null);
        const html = again ? await again.text().catch(() => "") : "";
        if (DEFACE.test(html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " "))) seen++;
      }
      if (seen === 2) {
        const shot = await highlightShot(page, artifactsDir, index);
        const sure = deface.level === "defaced";
        out.push(
          finding({
            category: "security",
            rule: sure ? "hack:defaced" : "hack:defaced-check",
            severity: sure ? "critical" : "high",
            title: sure ? "The page looks defaced" : "Defacement words on the page: needs a manual check",
            detail: sure
              ? `The page shows a defacer's message in ${deface.where}: "${deface.text}". Take the site offline, restore a clean backup, and find the hole before putting it back.`
              : `Words that defacers leave were found in ${deface.where}, but the rest of the page looks normal: "${deface.text}". Open the page and look at the highlighted text: if it is part of the site's own content, mark this as a false alarm.`,
            pageUrl: url,
            evidence: `Found in ${deface.where} (seen again in 2 of 2 re-loads): "${deface.text}"`,
            ...(shot ? { screenshot: shot } : {}),
            steps: [`Open ${url}`, `Find the text "${deface.text.slice(0, 90)}" (highlighted in the picture)`],
            expected: "The page shows the site's own content only.",
            actual: `The page shows "${deface.text.slice(0, 120)}" in ${deface.where}.`,
            confidence: sure ? "high" : "low",
            reproduced: { tries: 3, failed: 3 },
          }),
        );
      }
    }
    return out;
  },
};

// ---------------------------------------------------------------------------------------------
// Cloaking: a different page for Google than for people (the Japanese keyword and pharma hacks)

const GOOGLEBOT = "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Googlebot/2.1; +http://www.google.com/bot.html) Chrome/130.0.0.0 Safari/537.36";
const BROWSER = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";

const words = (html: string) =>
  new Set(
    html
      .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length > 2),
  );
const titleOf = (html: string) => html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1].trim() ?? "";
/** Japanese, Chinese and Korean characters, the usual language of keyword-hack spam on English sites. */
const CJK = /[぀-ヿ一-鿿가-힯]/g;

/** Compares what Google gets with what a person gets. Pure, for tests. */
export function cloakingSigns(forPeople: string, forGoogle: string): string[] {
  const out: string[] = [];
  const a = words(forPeople);
  const b = words(forGoogle);
  const extra = [...b].filter((w) => !a.has(w));
  const spam = extra.filter((w) => SPAM_WORDS.test(w) || /^(casino|slot|gacor|viagra|cialis|pharmacy|judi|togel|poker|loans?)$/.test(w));
  if (spam.length) out.push(`Google is shown spam words people never see: ${spam.slice(0, 8).join(", ")}`);
  const cjkPeople = (forPeople.match(CJK) ?? []).length;
  const cjkGoogle = (forGoogle.match(CJK) ?? []).length;
  if (cjkGoogle > 200 && cjkPeople < 20) out.push(`Google is shown ${cjkGoogle} Japanese or Chinese characters that people do not get (the "Japanese keyword hack")`);
  const ta = titleOf(forPeople);
  const tb = titleOf(forGoogle);
  if (ta && tb && ta !== tb && (SPAM_WORDS.test(tb) || /[\u3040-\u30ff\u4e00-\u9fff]/.test(tb))) out.push(`Google gets another title: "${tb.slice(0, 100)}" instead of "${ta.slice(0, 100)}"`);
  return out;
}

async function cloakingFindings({ browser, origin, pages }: SiteContext): Promise<Finding[]> {
  const out: Finding[] = [];
  const sample = [...new Set([`${origin}/`, ...pages.filter((p) => p.status !== null && p.status < 400).map((p) => p.url)])].slice(0, 5);
  let read = 0;
  for (const url of sample) {
    const people = await getText(browser.request, url, { "user-agent": BROWSER });
    const google = await getText(browser.request, url, { "user-agent": GOOGLEBOT });
    if (!people || !google) continue;
    read++;
    const signs = cloakingSigns(people.text, google.text);
    if (signs.length) {
      out.push(
        finding({
          category: "security",
          rule: "hack:cloaking",
          severity: "critical",
          title: "Google is shown a different, spammy page (cloaking)",
          detail:
            "The server answers Google's crawler with different content than people get: the sign of a hacked site (pharma, casino or Japanese keyword hack). People never see it, but Google indexes the spam and may mark the site as hacked. Look for code that checks the user agent in .htaccess, index.php, wp-config.php and the theme's functions.php.",
          pageUrl: url,
          evidence: signs.join("\n"),
        }),
      );
    }
    // Some hacks redirect only visitors who come from a Google search.
    try {
      const res = await browser.request.get(url, { headers: { "user-agent": BROWSER, referer: "https://www.google.com/" }, maxRedirects: 0, timeout: 15_000 });
      const loc = res.headers()["location"] ?? "";
      const plain = await browser.request.get(url, { headers: { "user-agent": BROWSER }, maxRedirects: 0, timeout: 15_000 });
      if (res.status() >= 300 && res.status() < 400 && loc && !plain.headers()["location"]) {
        const to = new URL(loc, url);
        if (to.hostname.replace(/^www\./, "") !== new URL(url).hostname.replace(/^www\./, "")) {
          out.push(
            finding({
              category: "security",
              rule: "hack:search-redirect",
              severity: "critical",
              title: "Visitors from Google are sent to another site",
              detail: "People who arrive from a Google search are redirected to another site, while direct visitors are not. This is a common hack that is hard to notice because the owner types the address directly. Check .htaccess and the PHP files for rules on HTTP_REFERER.",
              pageUrl: url,
              evidence: `Referer google.com → ${res.status()} ${to.href}`,
            }),
          );
        }
      }
    } catch {
      // Unreachable this way: nothing to compare.
    }
  }
  if (!read) throw new Error("No page could be read as Google and as a browser.");
  return out;
}

export const cloakingAgent: SiteAgent = {
  id: "sec.cloaking",
  name: "Cloaking and search redirects",
  description: "Fetches pages as Googlebot and as a browser, and with a Google referrer, to catch hacks that show spam only to Google or redirect only search visitors.",
  category: "security",
  engine: "web",
  products: WEB_PRODUCTS,
  stage: "site",
  run: cloakingFindings,
};
