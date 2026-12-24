import { finding } from "../../runner/finding.js";
import { toManual } from "../../manual-checks.js";
import { PUBLIC_WEB_PRODUCTS, WEB_PRODUCTS } from "../../products.js";
import type { Finding } from "../../types.js";
import { SECRET_PATTERNS } from "../code/secrets.js";
import type { PageAgent, SiteAgent } from "../types.js";
import { NotTestedError } from "../../runner/coverage.js";
import { TRAP_JS } from "./traps.js";
import { isPrivateHost, platformNote, platformOf, registrableDomain } from "./domain.js";

/*
 * The checks a human tester does that the scanner did not have yet (December 2026, "test like a
 * human" list): analytics really firing after consent, embeds and media that actually play,
 * social links that work, redirects, the error page for a bad address, date/number/email fields
 * that accept rubbish, forms without a CSRF token, risky HTTP methods, secrets in the site's own
 * JavaScript, weak password rules, HTTP/2 and a CDN, third-party services that failed, domain
 * expiry, and text that disappears in dark mode. All read-only: nothing is sent or changed.
 */

const list = (items: string[], max = 8) => items.slice(0, max).join("\n") + (items.length > max ? `\n…and ${items.length - max} more` : "");
const sameSite = (a: string, b: string) => {
  try {
    return registrableDomain(new URL(a).hostname) === registrableDomain(new URL(b).hostname);
  } catch {
    return false;
  }
};

// ---------------------------------------------------------------------------------------------
// Analytics and tracking: do the tags the site installed actually send their events after consent?

/** The analytics tags a page loads, and the events they sent. Pure, for tests. */
export function analyticsSeen(
  requests: string[],
  pageIds: string[] = [],
): { loaded: string[]; events: string[]; ga4Ids: string[]; uaIds: string[]; types: TagType[]; pageViews: number; consentMode: boolean } {
  const loaded = new Set<string>();
  const events: string[] = [];
  const ids = new Set<string>();
  const ua = new Set<string>();
  const types = new Set<TagType>();
  // Round 11 (Lucky): the real tag type, from the IDs the page itself set up (google_tag_manager keys)
  // and from what it requested. GA4 IDs start with G-, Universal Analytics with UA-, GTM with GTM-.
  for (const id of pageIds) {
    if (/^G-/.test(id)) {
      types.add("GA4");
      loaded.add(`GA4 tag ${id}`);
    } else if (/^UA-/.test(id)) {
      types.add("Universal Analytics");
      ua.add(id);
    } else if (/^GTM-/.test(id)) types.add("Google Tag Manager");
    else if (/^AW-/.test(id)) types.add("Google Ads");
  }
  let pageViews = 0;
  let consentMode = false;
  for (const r of requests) {
    let u: URL;
    try {
      u = new URL(r);
    } catch {
      continue;
    }
    if (/googletagmanager\.com$/.test(u.host) && u.pathname === "/gtm.js") {
      loaded.add(`Google Tag Manager ${u.searchParams.get("id") ?? ""}`.trim());
      types.add("Google Tag Manager");
    }
    if (/googletagmanager\.com$/.test(u.host) && u.pathname === "/gtag/js") {
      const id = u.searchParams.get("id") ?? "";
      if (id.startsWith("G-")) types.add("GA4");
      else if (id.startsWith("UA-")) {
        types.add("Universal Analytics");
        ua.add(id);
      } else if (id.startsWith("AW-")) types.add("Google Ads");
      loaded.add(id.startsWith("G-") ? `GA4 tag ${id}` : id.startsWith("UA-") ? `Universal Analytics tag ${id}` : id.startsWith("AW-") ? `Google Ads tag ${id}` : `Google tag ${id}`);
    }
    if (/google-analytics\.com$/.test(u.host) && /^\/(analytics|ga|urchin)\.js$/.test(u.pathname)) {
      types.add("Universal Analytics");
      loaded.add(`Universal Analytics script (${u.pathname.slice(1)})`);
    }
    // Universal Analytics hits: /collect, /r/collect, /j/collect with v=1 and a UA- property.
    if (/google-analytics\.com$/.test(u.host) && /^\/(r\/|j\/)?collect$/.test(u.pathname) && u.searchParams.get("v") === "1") {
      const tid = u.searchParams.get("tid") ?? "";
      if (tid) ua.add(tid);
      types.add("Universal Analytics");
      events.push(`Universal Analytics ${u.searchParams.get("t") ?? "hit"}${tid ? ` (${tid})` : ""}`);
    }
    if (/connect\.facebook\.net$/.test(u.host) && /fbevents\.js/.test(u.pathname)) loaded.add("Meta Pixel");
    if (/(google-analytics\.com|analytics\.google\.com)$/.test(u.host) && /\/g\/collect$/.test(u.pathname)) {
      const en = u.searchParams.get("en") ?? "event";
      const tid = u.searchParams.get("tid") ?? "";
      if (tid) ids.add(tid);
      types.add("GA4");
      if (en === "page_view") pageViews++;
      if (u.searchParams.has("gcs") || u.searchParams.has("gcd")) consentMode = true;
      events.push(`GA4 ${en}${tid ? ` (${tid})` : ""}`);
    }
    if (/facebook\.com$/.test(u.host) && u.pathname.startsWith("/tr")) events.push(`Meta Pixel ${u.searchParams.get("ev") ?? "event"}`);
  }
  return { loaded: [...loaded], events, ga4Ids: [...ids], uaIds: [...ua], types: [...types], pageViews, consentMode };
}

export type TagType = "GA4" | "Universal Analytics" | "Google Tag Manager" | "Google Ads";

/** The tag IDs the page set up itself (Google's tag keeps one entry per ID it loaded). */
const TAG_IDS_JS = `(function () {
  var out = [];
  try { Object.keys(window.google_tag_manager || {}).forEach(function (k) { if (/^(G|UA|GTM|AW)-/.test(k)) out.push(k); }); } catch (e) {}
  try { if (window.ga && window.ga.getAll) window.ga.getAll().forEach(function (t) { var id = t.get("trackingId"); if (id) out.push(id); }); } catch (e) {}
  return out;
})()`;

const ACCEPT_JS = `(function () {
  var b = Array.from(document.querySelectorAll("button, a, [role=button], input[type=button], input[type=submit]")).find(function (x) {
    var t = (x.innerText || x.value || x.getAttribute("aria-label") || "").trim();
    var r = x.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && /^(accept( all)?( cookies)?|allow( all)?( cookies)?|i agree|agree|got it|ok(ay)?|i accept|yes,? i agree)$/i.test(t);
  });
  if (b) { b.click(); return (b.innerText || b.value || "").trim().slice(0, 40); }
  return "";
})()`;

export const analyticsAgent: SiteAgent = {
  id: "track.analytics",
  name: "Analytics and conversion tracking",
  description:
    "Opens the home page as a new visitor, accepts the cookie banner, and checks the analytics tags the site installed really send their events: GA4 page views, Google Tag Manager, Meta Pixel. Catches tags that load but send nothing, page views counted twice, two GA4 properties on one page, and Google Consent Mode missing. (Tracking before consent and a Reject that does not work are the consent-proof check's.)",
  category: "functional",
  engine: "web",
  products: PUBLIC_WEB_PRODUCTS,
  stage: "site",
  async run({ browser, startUrl, site }) {
    if (site.loggedIn) return [];
    const page = await browser.newPage();
    const requests: string[] = [];
    page.on("request", (r) => requests.push(r.url()));
    const out: Finding[] = [];
    try {
      await browser.clearCookies().catch(() => {});
      await page.goto(startUrl, { waitUntil: "domcontentloaded", timeout: 30_000 });
      await page.waitForTimeout(2500);
      const accepted = (await page.evaluate(ACCEPT_JS).catch(() => "")) as string;
      if (accepted) await page.waitForTimeout(3500);
      await page.waitForLoadState("networkidle", { timeout: 6000 }).catch(() => {});
      await page.waitForTimeout(1500);
      const pageIds = ((await page.evaluate(TAG_IDS_JS).catch(() => [])) as string[]) ?? [];
      const seen = analyticsSeen(requests, pageIds);
      if (!seen.loaded.length && !seen.types.length) return [];
      const evidence = `Tag types found: ${seen.types.length ? seen.types.join(", ") : "none"}\nTags loaded: ${seen.loaded.join(", ") || "none"}\nEvents sent: ${seen.events.length ? [...new Set(seen.events)].join(", ") : "none"}${accepted ? `\nCookie banner accepted with "${accepted}"` : ""}`;
      const isGa4 = seen.types.includes("GA4");
      const isUa = seen.types.includes("Universal Analytics");
      // Universal Analytics is its own rule: GA4 checks are never run on a UA-only site.
      if (isUa && !isGa4) {
        out.push(
          finding({
            category: "functional",
            rule: "track:universal-analytics",
            severity: "medium",
            title: "The site still uses Universal Analytics, which Google switched off",
            detail: `The page loads Universal Analytics${seen.uaIds.length ? ` (${seen.uaIds.join(", ")})` : ""} and no GA4 tag. Google stopped processing Universal Analytics data on 1 July 2023, so visits are not being counted anywhere. Create a GA4 property and install its tag (or turn the GA4 tag on in Tag Manager).`,
            pageUrl: startUrl,
            evidence,
            expected: "The site sends its visits to a GA4 property (a G- measurement ID).",
          }),
        );
      }
      if (isGa4 && seen.loaded.some((l) => l.startsWith("GA4 tag")) && seen.pageViews === 0 && !seen.events.some((e) => e.startsWith("GA4"))) {
        out.push(
          finding({
            category: "functional",
            rule: "track:ga4-silent",
            severity: "high",
            title: "Google Analytics 4 is installed but sends no page view",
            detail: `The GA4 tag loads${accepted ? " and the cookie banner was accepted" : ""}, but no page_view reached Google within about 8 seconds. Visits are not being counted, so reports and ad optimisation run on missing data. Check the measurement ID, that the config command runs, and that the consent banner updates consent to "granted" when visitors accept.`,
            pageUrl: startUrl,
            evidence,
          }),
        );
      }
      if (seen.pageViews > 1) {
        out.push(
          finding({
            category: "functional",
            rule: "track:double-page-view",
            severity: "medium",
            title: `One visit sends ${seen.pageViews} GA4 page views`,
            detail: "The page view is counted more than once for one page load (often GA4 in the page AND in Google Tag Manager). Visits and bounce rate in reports are wrong. Keep one of the two.",
            pageUrl: startUrl,
            evidence,
          }),
        );
      }
      if (seen.ga4Ids.length > 1) {
        out.push(
          finding({
            category: "functional",
            rule: "track:two-ga4-properties",
            severity: "low",
            title: "The page sends data to more than one GA4 property",
            detail: `Data goes to ${seen.ga4Ids.join(" and ")}. If one is an old or agency property, visitor data is being shared with it. Remove the one that is not yours.`,
            pageUrl: startUrl,
            evidence,
          }),
        );
      }
      if (seen.loaded.includes("Meta Pixel") && !seen.events.some((e) => e.startsWith("Meta Pixel"))) {
        out.push(
          finding({
            category: "functional",
            rule: "track:meta-silent",
            severity: "medium",
            title: "Meta Pixel loads but sends no PageView",
            detail: "Facebook and Instagram ads cannot measure or optimise without the PageView event. Check fbq('init', ...) and fbq('track', 'PageView') run after consent.",
            pageUrl: startUrl,
            evidence,
          }),
        );
      }
      if (seen.events.some((e) => e.startsWith("GA4")) && !seen.consentMode) {
        out.push(
          finding({
            category: "functional",
            rule: "track:no-consent-mode",
            severity: "low",
            title: "Google Consent Mode is not set up",
            detail: "GA4 sends data without Consent Mode signals. Since March 2024 Google needs Consent Mode v2 for visitors from the EU/UK to keep ads measurement and remarketing working. Add the consent default and update commands (most cookie banners have a switch for this).",
            pageUrl: startUrl,
            evidence,
          }),
        );
      }
    } catch {
      /* the site could not be opened again: the page checks already say why */
    } finally {
      await page.close().catch(() => {});
    }
    return out;
  },
};

// ---------------------------------------------------------------------------------------------
// Embeds and media

export const embedsAgent: PageAgent = {
  id: "func.embeds",
  name: "Embeds (maps, videos, payment widgets)",
  description: "Checks every embedded frame on the page shows something: YouTube and Vimeo videos, Google Maps, booking and payment widgets. Catches frames that failed to load, are blocked, or are squashed to nothing.",
  category: "functional",
  engine: "web",
  products: WEB_PRODUCTS,
  stage: "end",
  skipErrorPages: true,
  async run({ page, url, signals }) {
    const frames = (await page.evaluate(`(function () {
      return Array.from(document.querySelectorAll("iframe[src]")).map(function (f) {
        var r = f.getBoundingClientRect();
        return { src: f.src, w: Math.round(r.width), h: Math.round(r.height), hidden: getComputedStyle(f).display === "none" || getComputedStyle(f).visibility === "hidden" };
      }).filter(function (f) { return /^https?:/.test(f.src); }).slice(0, 20);
    })()`).catch(() => [])) as { src: string; w: number; h: number; hidden: boolean }[];
    if (!frames.length) return [];
    const bad: string[] = [];
    const squashed: string[] = [];
    for (const f of frames) {
      const host = new URL(f.src).host;
      // Tracking pixels and consent frames are tiny on purpose.
      if (/doubleclick|googletagmanager|facebook\.com\/tr|recaptcha|consent|cookie|stripe\.com\/.*(m-outer|controller)|hcaptcha|challenges\.cloudflare/i.test(f.src)) continue;
      const failed = signals.badResponses.find((r) => r.includes(f.src.split("?")[0])) ?? signals.failedRequests.find((r) => r.includes(f.src.split("?")[0]));
      if (failed) bad.push(`${host}: ${failed.slice(0, 160)}`);
      else if (!f.hidden && (f.w < 40 || f.h < 30) && /youtube|vimeo|maps|google\.com\/maps|calendly|typeform|razorpay|paypal|stripe|player|embed/i.test(f.src)) squashed.push(`${host} is ${f.w} x ${f.h} px`);
    }
    const out: Finding[] = [];
    if (bad.length)
      out.push(finding({ category: "functional", rule: "embed:failed", severity: "medium", title: "An embedded map, video or widget does not load", detail: "Visitors see an empty box or an error where the embed should be. Check the embed address is still valid (videos removed, map key expired, widget account closed) and that your security headers allow it.", pageUrl: url, evidence: list(bad) }));
    if (squashed.length)
      out.push(finding({ category: "functional", rule: "embed:squashed", severity: "low", title: "An embedded video or map is squashed too small to use", detail: "The frame is shown at a tiny size, often because its container has no height on this screen. Give the embed a fixed aspect ratio (CSS aspect-ratio: 16/9).", pageUrl: url, evidence: list(squashed) }));
    return out;
  },
};

export const mediaPlaysAgent: PageAgent = {
  id: "func.media-plays",
  name: "Video and audio actually play",
  description: "Presses play (muted) on each video and audio player on the page and checks it really plays: the file loads and the time moves. Catches broken or missing media files and formats the browser cannot play.",
  category: "functional",
  engine: "web",
  products: WEB_PRODUCTS,
  stage: "page",
  interacts: true,
  skipErrorPages: true,
  async run({ page, url }) {
    const n = (await page.evaluate(`document.querySelectorAll("video, audio").length`).catch(() => 0)) as number;
    if (!n) return [];
    const results = (await page.evaluate(`(async function () {
      var out = [];
      var els = Array.from(document.querySelectorAll("video, audio")).slice(0, 4);
      for (var i = 0; i < els.length; i++) {
        var m = els[i];
        var src = m.currentSrc || m.src || (m.querySelector("source") || {}).src || "";
        // Practice-site run (the-internet's /permissions camera preview): a player with no file is a
        // place for a live camera or a stream the page sets by script, not a video that fails.
        if (!src && !m.querySelector("source")) continue;
        // Round 12 again (demo /brew-house, /saffron-table: a muted, hidden film the page scrubs as the
        // visitor scrolls): a video hidden from screen readers, or muted with no controls and no
        // autoplay, is a picture the page drives itself, not a player a visitor presses play on.
        if (m.getAttribute("aria-hidden") === "true" || m.closest('[aria-hidden="true"]') || (m.tagName === "VIDEO" && m.muted && !m.controls && !m.autoplay)) continue;
        // Round 7: the open-source test browser has no H.264, HEVC or AAC (a licence limit): a file
        // in those formats that "does not play" here may play for every visitor.
        var typ = ((m.querySelector("source") || {}).type || "").toLowerCase();
        var ext = (src.split("?")[0].split(".").pop() || "").toLowerCase();
        var licensed = /mp4|m4v|mov|m4a|aac|hevc|h264|avc|quicktime|mpeg/.test(typ + " " + ext);
        var codecGap = licensed && (m.tagName === "VIDEO" ? m.canPlayType('video/mp4; codecs="avc1.42E01E"') === "" : m.canPlayType('audio/mp4; codecs="mp4a.40.2"') === "");
        try {
          m.muted = true;
          var t0 = m.currentTime;
          var p = m.play();
          if (p && p.catch) await Promise.race([p, new Promise(function (r) { setTimeout(r, 4000); })]);
          await new Promise(function (r) { setTimeout(r, 2500); });
          var moved = m.currentTime > t0;
          if (m.error) out.push({ src: src, ok: false, codec: codecGap && (m.error.code === 3 || m.error.code === 4), why: "the file could not be played (error " + m.error.code + ")" });
          else if (!moved && m.readyState < 2) out.push({ src: src, ok: false, codec: codecGap, why: "it did not start: the file did not load" });
          else out.push({ src: src, ok: true, why: "" });
          m.pause();
        } catch (e) { out.push({ src: src, ok: false, why: String(e && e.message || e).slice(0, 100) }); }
      }
      return out;
    })()`).catch(() => [])) as { src: string; ok: boolean; why: string; codec?: boolean }[];
    const failed = results.filter((r) => !r.ok);
    if (!failed.length) return [];
    // A second method: the file's own address. A missing file is a bug; a file that answers but is
    // in a format the test browser cannot decode is "Could not test" (Round 7, Lucky).
    const broken: { src: string; why: string; http?: number }[] = [];
    const codecOnly: { src: string; why: string; http?: number }[] = [];
    // The player did not start, but its file answers (200 or 206): the two methods disagree.
    const loads: { src: string; why: string; http?: number }[] = [];
    for (const r of failed) {
      let http: number | undefined;
      if (/^https?:/.test(r.src)) {
        http = await page.request
          .get(r.src, { headers: { range: "bytes=0-1023" }, timeout: 15_000, maxRedirects: 5 })
          .then((x) => x.status())
          .catch(() => undefined);
      }
      if (r.codec && http !== undefined && http < 400) codecOnly.push({ ...r, http });
      else if (http !== undefined && http < 400 && /did not load/.test(r.why)) loads.push({ ...r, http });
      else broken.push({ ...r, ...(http !== undefined ? { http } : {}) });
    }
    const out: Finding[] = [];
    if (broken.length)
      out.push(
        finding({
          category: "functional",
          rule: "media:does-not-play",
          severity: "medium",
          title: `${broken.length} video or audio player(s) do not play`,
          detail: "When pressed, the player does not start. Check the file address, and offer MP4 (H.264) for video and MP3/AAC for audio, which every browser plays.",
          pageUrl: url,
          evidence: list(broken.map((b) => `${b.src.slice(0, 120)}: ${b.why}${b.http ? ` (the file answers HTTP ${b.http})` : ""}`)),
          ...(broken.some((b) => (b.http ?? 0) >= 400) ? { confirmedBy: "The file's own address answers with an error" } : {}),
        }),
      );
    if (loads.length) {
      const f = finding({
        category: "functional",
        rule: "media:does-not-play",
        severity: "medium",
        title: "A video or audio player did not start in the test",
        detail: "Pressing play did not start it, but its file loads from its own address. The page may start it only after a click or a scroll, so a person should check.",
        pageUrl: url,
        evidence: list(loads.map((b) => `${b.src.slice(0, 120)}: it did not start, but the file answers HTTP ${b.http}`)),
      });
      toManual(f, "not-confirmed", "Not confirmed: the player did not start when pressed, but its file loads, so the two checks disagree. Check by hand that it plays.", [`Open ${url}`, "Press play on each video or audio player (or scroll to it)", "Check the time moves and there is picture and sound"]);
      out.push(f);
    }
    if (codecOnly.length) {
      const f = finding({
        category: "functional",
        rule: "media:does-not-play",
        severity: "medium",
        title: `${codecOnly.length} video or audio player(s) could not be played by the test browser`,
        detail: "The file loads, but it is in a format (H.264, HEVC or AAC) the open-source test browser cannot decode for licence reasons. Normal Chrome, Safari and Edge play it, so this is most likely fine.",
        pageUrl: url,
        evidence: list(codecOnly.map((b) => `${b.src.slice(0, 120)}: the file answers HTTP ${b.http}, the test browser has no codec for it`)),
      });
      toManual(f, "could-not-test", "Could not test: the test browser has no H.264/AAC codec, and the file itself loads. Check it plays in a normal browser.", [`Open ${url} in Chrome or Safari`, "Press play on each video or audio player", "Check the time moves and there is picture and sound"]);
      out.push(f);
    }
    return out;
  },
};

// ---------------------------------------------------------------------------------------------
// Social links and share buttons

export const socialLinksAgent: SiteAgent = {
  id: "func.social-links",
  name: "Social links and share buttons",
  description: "Checks the site's links to its Facebook, Instagram, X, LinkedIn and YouTube pages lead to a real profile (not a deleted page or the platform's home page), and that share buttons share the page they are on.",
  category: "functional",
  engine: "web",
  products: PUBLIC_WEB_PRODUCTS,
  stage: "site",
  async run({ browser, pages, startUrl }) {
    const page = await browser.newPage();
    const out: Finding[] = [];
    try {
      await page.goto(startUrl, { waitUntil: "domcontentloaded", timeout: 30_000 });
      const links = (await page.evaluate(`(function () {
        var social = [], share = [];
        Array.from(document.querySelectorAll("a[href]")).forEach(function (a) {
          var h = a.href;
          if (/facebook\\.com\\/sharer|twitter\\.com\\/intent|x\\.com\\/intent|linkedin\\.com\\/(sharing|shareArticle)|wa\\.me\\/\\?text|api\\.whatsapp\\.com\\/send\\?text|pinterest\\.com\\/pin\\/create/i.test(h)) share.push(h);
          else if (/^https?:\\/\\/(www\\.)?(facebook|instagram|twitter|x|linkedin|youtube|pinterest)\\.com(\\/|$)/i.test(h)) social.push(h);
        });
        return { social: Array.from(new Set(social)).slice(0, 8), share: Array.from(new Set(share)).slice(0, 8) };
      })()`)) as { social: string[]; share: string[] };
      const homeOnly = links.social.filter((h) => /^https?:\/\/(www\.)?[a-z]+\.com\/?(#.*)?$/i.test(h) || /\/(yourpage|yourcompany|username|your-?handle|#)$/i.test(h));
      if (homeOnly.length)
        out.push(finding({ category: "functional", rule: "social:placeholder-link", severity: "low", title: "A social media link goes to the platform's home page, not your profile", detail: "The link was left as a template placeholder. Point it at your real profile, or remove the icon.", pageUrl: startUrl, evidence: list(homeOnly) }));
      const dead: string[] = [];
      for (const h of links.social.filter((x) => !homeOnly.includes(x)).slice(0, 6)) {
        const res = await browser.request.get(h, { timeout: 15_000, maxRedirects: 5, failOnStatusCode: false }).catch(() => null);
        // Most platforms refuse automated visits (403/429/999): only a clear 404 or 410 counts.
        if (res && (res.status() === 404 || res.status() === 410)) dead.push(`${h} → ${res.status()}`);
      }
      if (dead.length)
        out.push(finding({ category: "functional", rule: "social:dead-profile", severity: "medium", title: "A social media link leads to a page that does not exist", detail: "The profile was renamed or deleted. Visitors who click it think the business has closed. Update the link.", pageUrl: startUrl, evidence: list(dead) }));
      const wrongShare = links.share.filter((h) => {
        const enc = decodeURIComponent(h);
        return !pages.some((p) => enc.includes(new URL(p.url).host)) && !/\{\{|%7B%7B|\[url\]/i.test(h);
      });
      if (wrongShare.length)
        out.push(finding({ category: "functional", rule: "social:share-wrong-page", severity: "low", title: "A share button does not share this site's page", detail: "The share link carries another address (often a theme demo), so people share the wrong page. Make the share buttons use the current page's address.", pageUrl: startUrl, evidence: list(wrongShare) }));
    } catch {
      /* page could not be opened */
    } finally {
      await page.close().catch(() => {});
    }
    return out;
  },
};

// ---------------------------------------------------------------------------------------------
// Redirects and the error page

export const redirectsAgent: SiteAgent = {
  id: "func.redirects",
  name: "Address redirects (www, trailing slash)",
  description: "Checks the site answers on one address only: www and non-www should send visitors to the same one, and a page with and without a trailing slash should not both be live (duplicate pages for search engines). The http-to-https redirect is checked by the HTTPS check.",
  category: "seo",
  engine: "web",
  products: PUBLIC_WEB_PRODUCTS,
  stage: "site",
  async run({ browser, startUrl, pages }) {
    const u = new URL(startUrl);
    if (isPrivateHost(u.hostname) || /^\d+\.\d+\.\d+\.\d+$/.test(u.hostname)) return [];
    const out: Finding[] = [];
    const other = u.hostname.startsWith("www.") ? u.hostname.slice(4) : `www.${u.hostname}`;
    const res = await browser.request.get(`${u.protocol}//${other}/`, { timeout: 15_000, maxRedirects: 0, failOnStatusCode: false }).catch(() => null);
    if (res) {
      const loc = res.headers()["location"] ?? "";
      if (res.status() === 200) out.push(finding({ category: "seo", rule: "redirect:www-both-live", severity: "medium", title: `Both ${u.hostname} and ${other} show the site`, detail: `The site answers on both addresses without sending one to the other, so search engines see two copies and links split their value. Redirect ${other} to ${u.hostname} with a 301.`, pageUrl: startUrl, evidence: `${u.protocol}//${other}/ → 200 (no redirect)` }));
      else if (res.status() >= 300 && res.status() < 400 && loc && !loc.includes(u.hostname)) out.push(finding({ category: "seo", rule: "redirect:www-elsewhere", severity: "medium", title: `${other} redirects somewhere other than ${u.hostname}`, detail: "Visitors who type the other form of the address end up on a different site or page.", pageUrl: startUrl, evidence: `${u.protocol}//${other}/ → ${res.status()} ${loc}` }));
      else if (res.status() === 302 || res.status() === 307) out.push(finding({ category: "seo", rule: "redirect:www-temporary", severity: "low", title: `${other} redirects with a temporary (${res.status()}) redirect`, detail: "Use a permanent 301 redirect so search engines merge the two addresses.", pageUrl: startUrl, evidence: `${u.protocol}//${other}/ → ${res.status()} ${loc}` }));
    }
    const sample = pages.map((p) => p.url).filter((x) => new URL(x).pathname.length > 1 && !/\.\w{2,5}$/.test(new URL(x).pathname)).slice(0, 3);
    const both: string[] = [];
    for (const p of sample) {
      const x = new URL(p);
      x.pathname = x.pathname.endsWith("/") ? x.pathname.slice(0, -1) : `${x.pathname}/`;
      const r = await browser.request.get(x.href, { timeout: 15_000, maxRedirects: 0, failOnStatusCode: false }).catch(() => null);
      if (r?.status() === 200) {
        const html = await r.text().catch(() => "");
        if (!/rel=["']canonical["']/i.test(html)) both.push(`${p} and ${x.href} both answer 200`);
      }
    }
    if (both.length) out.push(finding({ category: "seo", rule: "redirect:trailing-slash", severity: "low", title: "Pages answer both with and without a trailing slash", detail: "Each page exists twice for search engines. Redirect one form to the other, or add a canonical tag.", pageUrl: startUrl, evidence: list(both) }));
    return out;
  },
};

export const errorPageAgent: SiteAgent = {
  id: "func.error-page",
  name: "Error page for a bad address",
  description: "Asks for a malformed address (as a broken link or a bot would) and checks the site answers with its own friendly error page, not a raw server page that shows the server software, file paths or a stack trace.",
  category: "security",
  engine: "web",
  products: PUBLIC_WEB_PRODUCTS,
  stage: "site",
  async run({ browser, origin }) {
    const res = await browser.request.get(`${origin}/glv-test-%E0%A4%A`, { timeout: 15_000, failOnStatusCode: false }).catch(() => null);
    if (!res) return [];
    const body = (await res.text().catch(() => "")).slice(0, 20_000);
    const leak = /(stack trace|traceback \(most recent call last\)|at [\w.$]+\([\w/.-]+:\d+:\d+\)|Fatal error:|Warning: .* on line \d+|Exception in thread|java\.lang\.|org\.springframework|Microsoft \.NET Framework|ASP\.NET|Werkzeug|Django|Laravel|Whoops!|SQLSTATE|\/var\/www\/|C:\\inetpub|Apache\/\d|nginx\/\d|Server at .* Port \d+)/i.exec(body);
    if (leak && res.status() >= 400) {
      return [
        finding({
          category: "security",
          rule: "error-page:raw-server-page",
          severity: res.status() >= 500 ? "medium" : "low",
          title: `A bad address shows a raw server error page (${res.status()})`,
          detail: "Instead of the site's own error page, the server's default page shows, naming its software or code. That looks broken to visitors and tells attackers what to aim at. Set a custom error page for 400 and 500 errors and turn off debug output.",
          pageUrl: `${origin}/glv-test-%E0%A4%A`,
          evidence: `${res.status()}: …${body.slice(Math.max(0, (leak.index ?? 0) - 60), (leak.index ?? 0) + 120).replace(/\s+/g, " ")}…`,
        }),
      ];
    }
    return [];
  },
};

// ---------------------------------------------------------------------------------------------
// Form fields: dates, numbers, emails, phones and amounts that accept rubbish

export const formFormatsAgent: PageAgent = {
  id: "func.form-formats",
  name: "Date, number, email and amount fields",
  description: "Types wrong values into date, number, email, phone, PIN code and amount fields (without sending the form) and checks the form refuses them: 31/02 as a date, letters in a number or price, an email without @, a negative quantity.",
  category: "functional",
  engine: "web",
  products: WEB_PRODUCTS,
  stage: "page",
  interacts: true,
  skipErrorPages: true,
  async run({ page, url }) {
    const r = (await page.evaluate(`(function () {
      var out = [];
      var isTrap = ${TRAP_JS};
      var fields = Array.from(document.querySelectorAll("form input, form textarea")).slice(0, 60);
      function label(el) { var l = el.getAttribute("aria-label") || el.getAttribute("placeholder") || el.name || el.id || el.type; if (el.id) { var f = document.querySelector('label[for="' + CSS.escape(el.id) + '"]'); if (f) l = f.innerText; } return (l || "").replace(/\\s+/g, " ").trim().slice(0, 40); }
      for (var i = 0; i < fields.length; i++) {
        var el = fields[i];
        var r = el.getBoundingClientRect(); if (r.width < 2 || r.height < 2 || el.disabled || el.readOnly || isTrap(el)) continue;
        var t = (el.type || "text").toLowerCase(); var hint = ((el.name || "") + " " + (el.id || "") + " " + label(el)).toLowerCase();
        var bad = null, what = "";
        if (t === "email" || (t === "text" && /e-?mail/.test(hint))) { bad = "name@"; what = "email"; }
        else if (t === "number" || /qty|quantity/.test(hint)) { bad = t === "number" ? "-5" : "abc"; what = t === "number" ? "quantity/number (negative)" : "number"; }
        else if (/price|amount|budget|salary|rupee|₹/.test(hint)) { bad = "abc"; what = "amount"; }
        else if (t === "tel" || /phone|mobile|whatsapp/.test(hint)) { bad = "abcdef"; what = "phone"; }
        else if (/pin ?code|pincode|zip|postal/.test(hint)) { bad = "12ab"; what = "PIN code"; }
        else if (t === "date" || /\\bdate\\b|dob|birth/.test(hint)) { bad = t === "date" ? null : "31/02/2024"; what = "date"; if (t === "date") continue; }
        if (bad === null) continue;
        var old = el.value;
        el.value = bad;
        el.dispatchEvent(new Event("input", { bubbles: true }));
        var refused = !el.checkValidity() || (t === "number" && el.min !== "" && Number(bad) < Number(el.min));
        if (t === "number" && !refused && el.min === "" ) refused = false;
        el.value = old;
        el.dispatchEvent(new Event("input", { bubbles: true }));
        if (!refused) out.push(label(el) + " (" + what + ") accepts \\"" + bad + "\\"");
      }
      return out;
    })()`).catch(() => [])) as string[];
    if (!r.length) return [];
    return [
      finding({
        category: "functional",
        rule: "form:accepts-bad-format",
        severity: "low",
        title: `${r.length} form field(s) accept values in the wrong format`,
        detail: 'The browser lets these through with no warning, so visitors only find out after sending (or bad data reaches your inbox and CRM). Use the right field type (type="email", "tel", "number" with min, "date") or a pattern, with a clear message next to the field.',
        pageUrl: url,
        evidence: list(r),
      }),
    ];
  },
};

// ---------------------------------------------------------------------------------------------
// Security: forms without CSRF tokens, HTTP methods, secrets in JavaScript, password rules

export const publicCsrfAgent: PageAgent = {
  id: "sec.form-csrf",
  name: "CSRF tokens on public forms",
  description: "Checks forms that send data with POST (contact, sign-up, sign-in, newsletter) carry a CSRF token or rely on SameSite cookies, so another website cannot send them in a visitor's name. Nothing is sent. Signed-in forms are the app CSRF check's.",
  category: "security",
  engine: "web",
  products: WEB_PRODUCTS,
  stage: "page",
  skipErrorPages: true,
  async run({ page, url, site, browser }) {
    if (site.loggedIn) return [];
    const forms = (await page.evaluate(`(function () {
      return Array.from(document.querySelectorAll("form")).filter(function (f) { return (f.getAttribute("method") || "get").toLowerCase() === "post"; }).map(function (f) {
        var act = f.getAttribute("action") || location.href; try { act = new URL(act, location.href).href; } catch (e) {}
        var token = !!f.querySelector("input[type=hidden][name*=csrf i], input[type=hidden][name*=token i], input[type=hidden][name=_token], input[type=hidden][name=authenticity_token], input[type=hidden][name*=nonce i], input[type=hidden][name=__RequestVerificationToken], input[type=hidden][name*=xsrf i]");
        var pw = !!f.querySelector("input[type=password]");
        return { action: act, token: token, pw: pw, fields: f.querySelectorAll("input:not([type=hidden]), textarea").length };
      }).slice(0, 10);
    })()`).catch(() => [])) as { action: string; token: boolean; pw: boolean; fields: number }[];
    const own = forms.filter((f) => !f.token && f.fields > 0 && sameSite(f.action, url));
    if (!own.length) return [];
    const cookies = await browser.cookies(url).catch(() => []);
    const strict = cookies.length > 0 && cookies.filter((c) => /sess|sid|auth|token/i.test(c.name)).every((c) => c.sameSite === "Strict" || c.sameSite === "Lax");
    if (strict && cookies.some((c) => /sess|sid|auth|token/i.test(c.name))) return [];
    const withPw = own.some((f) => f.pw);
    return [
      finding({
        category: "security",
        rule: "sec:form-no-csrf",
        severity: withPw ? "medium" : "low",
        title: `${own.length} form(s) that send data have no CSRF token`,
        detail: withPw
          ? "A sign-in or sign-up form has no CSRF token. Another site could sign visitors into an attacker's account (login CSRF) or send the form for them. Add a CSRF token (every framework has one) and set session cookies SameSite=Lax."
          : "Another website could send this form in a visitor's name (spam, fake leads). Add a CSRF token or a SameSite=Lax session cookie, and a spam guard (honeypot or captcha).",
        pageUrl: url,
        evidence: list(own.map((f) => `POST ${f.action}${f.pw ? " (has a password field)" : ""}`)),
      }),
    ];
  },
};

export const httpMethodsAgent: SiteAgent = {
  id: "sec.http-methods",
  name: "Allowed HTTP methods",
  description: "Asks the server which HTTP methods it accepts (OPTIONS) and whether TRACE echoes requests back. Risky methods open to everyone (PUT, DELETE, TRACE) are reported. Nothing is uploaded or deleted, but these are not reading requests, so it runs only on a test copy or with the client's permission for checks that change data.",
  category: "security",
  engine: "web",
  products: PUBLIC_WEB_PRODUCTS,
  stage: "site",
  // A normal scan sends only GET and HEAD: OPTIONS and TRACE wait for permission.
  needsConsent: true,
  async run({ browser, startUrl }) {
    const out: Finding[] = [];
    const opt = await browser.request.fetch(startUrl, { method: "OPTIONS", timeout: 15_000, failOnStatusCode: false }).catch(() => null);
    const allow = (opt?.headers()["allow"] ?? opt?.headers()["access-control-allow-methods"] ?? "").toUpperCase();
    const risky = ["PUT", "DELETE", "TRACE", "CONNECT", "PATCH"].filter((m) => new RegExp(`\\b${m}\\b`).test(allow));
    const trace = await browser.request.fetch(startUrl, { method: "TRACE", timeout: 15_000, failOnStatusCode: false, headers: { "X-GLV-Trace": "glv-echo-check" } }).catch(() => null);
    const echoes = trace?.status() === 200 && (await trace.text().catch(() => "")).includes("glv-echo-check");
    if (echoes)
      out.push(finding({ category: "security", rule: "sec:trace-enabled", severity: "medium", title: "The server echoes requests back (TRACE is on)", detail: "TRACE sends the request, cookies included, back to the caller, which old cross-site tracing attacks use to steal cookies. Turn TRACE off in the web server (Apache: TraceEnable off).", pageUrl: startUrl, evidence: `TRACE ${startUrl} → 200, request echoed` }));
    if (risky.filter((m) => m !== "TRACE").length && opt && opt.status() < 400)
      out.push(finding({ category: "security", rule: "sec:risky-methods", severity: "low", title: `The server says it accepts ${risky.join(", ")} on the home page`, detail: "Methods that change files should not be open on public pages. If they are not used, turn them off in the web server; if an API needs them, allow them only on the API's paths and behind a login.", pageUrl: startUrl, evidence: `OPTIONS ${startUrl} → Allow: ${allow}` }));
    return out;
  },
};

/** Secrets that are public by design in front-end code: never reported as leaks. */
const PUBLIC_KEYS = new Set(["generic", "google-api-key", "firebase", "stripe-publishable", "razorpay-key-id", "jwt"]);

/** Secrets in a JavaScript file. Pure, for tests. */
export function secretsInJs(text: string): { what: string; severity: Finding["severity"]; sample: string }[] {
  const out: { what: string; severity: Finding["severity"]; sample: string }[] = [];
  for (const p of SECRET_PATTERNS) {
    if (PUBLIC_KEYS.has(p.id) || p.fileHas) continue;
    const m = p.re.exec(text);
    if (!m) continue;
    const value = (p.group ? m[p.group] : m[0]) ?? m[0];
    if (/example|xxxx|your[_-]|placeholder|dummy|test_/i.test(value)) continue;
    out.push({ what: p.what, severity: p.severity, sample: value.length > 8 ? `${value.slice(0, 4)}***${value.slice(-2)}` : "***" });
  }
  return out;
}

export const jsSecretsAgent: SiteAgent = {
  id: "sec.js-secrets",
  name: "Secrets in the site's JavaScript",
  description: "Reads the site's own JavaScript files (the ones every visitor downloads) for private keys and API secrets: AWS, Stripe live secret keys, GitHub, Slack, OpenAI and Anthropic keys, database passwords. Public-by-design keys (Google Maps, Firebase config, Stripe publishable) are not reported.",
  category: "security",
  engine: "web",
  products: WEB_PRODUCTS,
  stage: "site",
  async run({ browser, startUrl, pages }) {
    const page = await browser.newPage();
    const scripts = new Set<string>();
    page.on("response", (r) => {
      if (r.request().resourceType() === "script" && sameSite(r.url(), startUrl)) scripts.add(r.url());
    });
    try {
      for (const p of pages.slice(0, 3)) await page.goto(p.url, { waitUntil: "load", timeout: 30_000 }).catch(() => {});
    } finally {
      await page.close().catch(() => {});
    }
    const hits: string[] = [];
    let worst: Finding["severity"] = "low";
    for (const s of [...scripts].slice(0, 25)) {
      const res = await browser.request.get(s, { timeout: 20_000, failOnStatusCode: false }).catch(() => null);
      if (!res || res.status() >= 400) continue;
      const text = (await res.text().catch(() => "")).slice(0, 3_000_000);
      for (const h of secretsInJs(text)) {
        hits.push(`${s.split("?")[0]}: ${h.what} (${h.sample})`);
        if (h.severity === "critical" || (h.severity === "high" && worst !== "critical")) worst = h.severity;
      }
    }
    if (!hits.length) return [];
    return [
      finding({
        category: "security",
        rule: "sec:secret-in-js",
        severity: worst === "low" ? "medium" : worst,
        title: "The site's JavaScript contains a secret key",
        detail: "Every visitor downloads this file, so anyone can copy the key and use it on your account (cloud bills, payments, data). Revoke the key now, make a new one, and keep it on the server: the browser should call your server, which uses the key.",
        pageUrl: startUrl,
        evidence: list(hits),
      }),
    ];
  },
};

export const passwordPolicyAgent: PageAgent = {
  id: "sec.password-policy",
  name: "Password rules on sign-up",
  description: "Reads sign-up and change-password forms (nothing is typed or sent) for a minimum password length. Forms that accept any password, even one letter, are reported; NIST and India's CERT-In ask for at least 8 characters.",
  category: "security",
  engine: "web",
  products: WEB_PRODUCTS,
  stage: "page",
  skipErrorPages: true,
  async run({ page, url }) {
    const r = (await page.evaluate(`(function () {
      var out = [];
      Array.from(document.querySelectorAll("form")).forEach(function (f) {
        var pws = f.querySelectorAll("input[type=password]");
        var t = (f.innerText || "").toLowerCase() + " " + (f.getAttribute("action") || "");
        var signup = pws.length >= 2 || /sign ?up|register|create (an |your )?account|new password|change password|join/.test(t);
        if (!signup || !pws.length) return;
        var pw = pws[0];
        var min = Number(pw.getAttribute("minlength") || 0);
        var pattern = pw.getAttribute("pattern") || "";
        var hint = /at least \\d+|minimum \\d+|\\d+ or more characters|\\d+\\+ characters|8 characters/.test(t);
        if (min < 8 && !pattern && !hint) out.push((f.getAttribute("action") || location.pathname) + (min ? " (minlength " + min + ")" : " (no minimum length)"));
      });
      return out;
    })()`).catch(() => [])) as string[];
    if (!r.length) return [];
    return [
      finding({
        category: "security",
        rule: "sec:weak-password-rule",
        severity: "low",
        title: "The sign-up form sets no minimum password length",
        detail: 'Nothing in the form asks for a password of at least 8 characters, so it may accept "1" or "123". Check the server refuses short passwords too, add minlength="8" and say the rule next to the field. (The AI tester tries "123" on sign-up forms to see what really happens.)',
        pageUrl: url,
        evidence: list(r),
      }),
    ];
  },
};

// ---------------------------------------------------------------------------------------------
// Performance and infrastructure

export const protocolCdnAgent: PageAgent = {
  id: "perf.protocol-cdn",
  name: "HTTP/2 or HTTP/3, and a CDN",
  description: "Checks the home page is served over HTTP/2 or HTTP/3 (many files at once over one connection) and whether the site's files come through a CDN, which makes them faster for visitors far from the server.",
  category: "performance",
  engine: "web",
  products: PUBLIC_WEB_PRODUCTS,
  stage: "end",
  async run({ page, url, isFirst, signals }) {
    if (!isFirst || isPrivateHost(new URL(url).hostname)) return [];
    const proto = (await page.evaluate(`(function () { var n = performance.getEntriesByType("navigation")[0]; return n ? n.nextHopProtocol : ""; })()`).catch(() => "")) as string;
    const doc = signals.responses.find((r) => r.type === "document") ?? signals.responses[0];
    const h = doc?.headers ?? {};
    const cdn = h["cf-ray"] ? "Cloudflare" : h["x-amz-cf-id"] ? "Amazon CloudFront" : h["x-akamai-transformed"] || /akamai/i.test(h["server"] ?? "") ? "Akamai" : h["x-fastly-request-id"] || /fastly/i.test(h["via"] ?? "") ? "Fastly" : h["x-vercel-id"] ? "Vercel" : h["x-nf-request-id"] ? "Netlify" : /bunny/i.test(h["server"] ?? "") ? "BunnyCDN" : h["x-hcdn-request-id"] || /hcdn/i.test(h["server"] ?? "") ? "Hostinger CDN" : h["x-cache"] || h["cdn-cache"] || h["x-served-by"] ? "a CDN" : "";
    const out: Finding[] = [];
    if (/^http\/1/i.test(proto))
      out.push(finding({ category: "performance", rule: "perf:no-http2", severity: "medium", title: "The site is served over old HTTP/1.1", detail: "HTTP/1.1 loads files a few at a time, so pages with many files load slowly, worst on phones. Turn on HTTP/2 (and HTTP/3 if offered) in the web server or hosting panel; most hosts and every CDN support it for free.", pageUrl: url, evidence: `Protocol: ${proto}` }));
    const own = signals.responses.filter((r) => sameSite(r.url, url) && ["script", "stylesheet", "image", "font"].includes(r.type));
    if (!cdn && own.length >= 15)
      out.push(finding({ category: "performance", rule: "perf:no-cdn", severity: "low", title: "No CDN in front of the site", detail: `The page's ${own.length} own files all come straight from one server. A CDN (Cloudflare's free plan, or the host's own) serves them from near each visitor and absorbs traffic spikes.`, pageUrl: url, evidence: `Protocol ${proto || "unknown"}; server: ${h["server"] ?? "not named"}` }));
    return out;
  },
};

export const thirdPartyDownAgent: PageAgent = {
  id: "infra.third-party-down",
  name: "Outside services that failed",
  description: "Lists outside services the page relies on that failed while it loaded (a font host, a chat widget, a payment or review script, an API): their failure can break part of the page for everyone.",
  category: "functional",
  engine: "web",
  products: WEB_PRODUCTS,
  stage: "end",
  skipErrorPages: true,
  run({ url, signals }) {
    const failed = [...signals.failedRequests, ...signals.badResponses].filter((r) => {
      const m = /(https?:\/\/[^\s]+)/.exec(r);
      if (!m) return false;
      return !sameSite(m[1], url) && !/google-analytics|googletagmanager|doubleclick|facebook\.com\/tr|clarity\.ms|hotjar|bat\.bing|adservice|ads\.|pagead/i.test(m[1]);
    });
    if (!failed.length) return [];
    const hosts = [...new Set(failed.map((r) => new URL((/(https?:\/\/[^\s]+)/.exec(r) as RegExpExecArray)[1]).host))];
    return [
      finding({
        category: "functional",
        rule: "infra:third-party-failed",
        severity: "low",
        title: `An outside service failed to load: ${hosts.slice(0, 2).join(", ")}${hosts.length > 2 ? "…" : ""}`,
        detail: "Part of the page depends on another company's server, and it did not answer properly. Check the service is still active (expired account, removed file), and load it so the page still works without it.",
        pageUrl: url,
        evidence: list(failed.map((f) => f.slice(0, 200))),
      }),
    ];
  },
};

/** Days until a domain expires, from RDAP (the free, public successor of WHOIS). */
export async function domainExpiry(domain: string, fetcher: typeof fetch = fetch): Promise<{ expires: Date; registrar?: string } | null> {
  const res = await fetcher(`https://rdap.org/domain/${encodeURIComponent(domain)}`, { headers: { accept: "application/rdap+json" }, signal: AbortSignal.timeout(15_000), redirect: "follow" });
  if (!res.ok) return null;
  const j = (await res.json()) as { events?: { eventAction: string; eventDate: string }[]; entities?: { roles?: string[]; vcardArray?: [string, [string, unknown, string, string][]] }[] };
  const ev = j.events?.find((e) => e.eventAction === "expiration");
  if (!ev) return null;
  const reg = j.entities?.find((e) => e.roles?.includes("registrar"))?.vcardArray?.[1]?.find((v) => v[0] === "fn")?.[3];
  return { expires: new Date(ev.eventDate), ...(reg ? { registrar: String(reg) } : {}) };
}

export const domainExpiryAgent: SiteAgent = {
  id: "infra.domain-expiry",
  name: "Domain expiry",
  description: "Looks up when the domain name runs out (RDAP, the public registry record). A domain that expires takes the website and email down with it, and someone else can buy it.",
  category: "security",
  engine: "web",
  products: PUBLIC_WEB_PRODUCTS,
  stage: "site",
  async run({ startUrl }) {
    const host = new URL(startUrl).hostname;
    if (isPrivateHost(host) || /^\d+\.\d+\.\d+\.\d+$/.test(host)) return [];
    const platform = platformOf(host);
    if (platform) throw new NotTestedError(platformNote(host, platform, "the domain name and its renewal"));
    const domain = registrableDomain(host);
    const info = await domainExpiry(domain).catch(() => null);
    if (!info) return [];
    const days = Math.floor((info.expires.getTime() - Date.now()) / 86_400_000);
    if (days > 45) return [];
    return [
      finding({
        category: "security",
        rule: "infra:domain-expiring",
        severity: days < 0 ? "critical" : days <= 14 ? "high" : "medium",
        title: days < 0 ? `The domain ${domain} has expired` : `The domain ${domain} expires in ${days} day(s)`,
        detail: "When a domain expires the website and email stop, and after a grace period anyone can register it. Renew it now and turn on auto-renew with the registrar.",
        pageUrl: startUrl,
        evidence: `Expires ${info.expires.toISOString().slice(0, 10)}${info.registrar ? ` (registrar: ${info.registrar})` : ""}`,
      }),
    ];
  },
};

// ---------------------------------------------------------------------------------------------
// Dark mode

export const darkModeAgent: PageAgent = {
  id: "ui.dark-mode",
  name: "Dark mode",
  description: "For sites that change colours in dark mode (prefers-color-scheme), opens the page in dark mode and finds text that becomes invisible or hard to read: dark text on a dark background, or light on light.",
  category: "accessibility",
  engine: "web",
  products: WEB_PRODUCTS,
  stage: "page",
  interacts: true,
  skipErrorPages: true,
  async run({ page, url, isFirst }) {
    if (!isFirst) return [];
    const supports = (await page.evaluate(`(function () {
      for (var i = 0; i < document.styleSheets.length; i++) { try { var rules = document.styleSheets[i].cssRules; for (var j = 0; j < rules.length; j++) if (rules[j].media && /prefers-color-scheme:\\s*dark/.test(rules[j].media.mediaText)) return true; } catch (e) {} }
      var m = document.querySelector('meta[name="color-scheme"]'); return !!(m && /dark/.test(m.content));
    })()`).catch(() => false)) as boolean;
    if (!supports) return [];
    await page.emulateMedia({ colorScheme: "dark" });
    await page.waitForTimeout(400);
    const bad = (await page.evaluate(`(function () {
      function rgb(s) { var m = /rgba?\\(([\\d.]+), ([\\d.]+), ([\\d.]+)(?:, ([\\d.]+))?/.exec(s); return m ? [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]] : null; }
      function lum(c) { var a = c.slice(0, 3).map(function (v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }); return 0.2126 * a[0] + 0.7152 * a[1] + 0.0722 * a[2]; }
      function bgOf(el) { while (el && el.nodeType === 1) { var c = rgb(getComputedStyle(el).backgroundColor); if (c && c[3] > 0.5) return c; el = el.parentElement; } return rgb(getComputedStyle(document.documentElement).backgroundColor) || [255, 255, 255, 1]; }
      var out = [];
      var els = document.querySelectorAll("p, li, h1, h2, h3, h4, a, span, label, td, button");
      for (var i = 0; i < els.length && out.length < 8; i++) {
        var el = els[i]; var t = (el.innerText || "").trim(); if (!t || el.children.length > 2) continue;
        var r = el.getBoundingClientRect(); if (r.width < 4 || r.height < 4 || r.top > 3000) continue;
        var fg = rgb(getComputedStyle(el).color); var bg = bgOf(el); if (!fg || !bg) continue;
        var a = lum(fg), b = lum(bg); var ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        if (ratio < 2) out.push('"' + t.slice(0, 40) + '" (contrast ' + ratio.toFixed(1) + ":1)");
      }
      return out;
    })()`).catch(() => [])) as string[];
    await page.emulateMedia({ colorScheme: "light" }).catch(() => {});
    if (!bad.length) return [];
    return [
      finding({
        category: "accessibility",
        rule: "ui:dark-mode-unreadable",
        severity: "medium",
        title: "Text becomes unreadable in dark mode",
        detail: "Visitors whose phone or computer is set to dark mode see text with almost no contrast. Set both the text and background colours inside the dark-mode styles, not only one of them.",
        pageUrl: url,
        evidence: list(bad),
      }),
    ];
  },
};

export const HUMAN_CHECK_AGENTS = [
  analyticsAgent,
  embedsAgent,
  mediaPlaysAgent,
  socialLinksAgent,
  redirectsAgent,
  errorPageAgent,
  formFormatsAgent,
  publicCsrfAgent,
  httpMethodsAgent,
  jsSecretsAgent,
  passwordPolicyAgent,
  protocolCdnAgent,
  thirdPartyDownAgent,
  domainExpiryAgent,
  darkModeAgent,
];
