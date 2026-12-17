/**
 * Round 11: known advertising, analytics and tracking hosts, shared by every check that has to tell
 * "the site's own code" from "an ad or tracker it loads". A hidden frame or a failed request to one
 * of these is a privacy note, never malware and never the site's form failing.
 *
 * Plain module with no imports, so the web app and the runner can both use it.
 */

/** Ad networks: their scripts, frames and pictures are only ads (no part of the site's own features). */
const AD_NETWORKS = [
  "taboola.com",
  "outbrain.com",
  "criteo.com",
  "criteo.net",
  "adnxs.com",
  "rubiconproject.com",
  "pubmatic.com",
  "openx.net",
  "casalemedia.com",
  "indexww.com",
  "smartadserver.com",
  "adform.net",
  "teads.tv",
  "media.net",
  "33across.com",
  "sharethrough.com",
  "triplelift.com",
  "yieldmo.com",
  "gumgum.com",
  "sovrn.com",
  "lijit.com",
  "contextweb.com",
  "adsrvr.org",
  "bidswitch.net",
  "mathtag.com",
  "quantserve.com",
  "scorecardresearch.com",
  "moatads.com",
  "doubleverify.com",
  "adsafeprotected.com",
  "ezoic.net",
  "ezojs.com",
  "mediavine.com",
  "adthrive.com",
  "propellerads.com",
  "popads.net",
  "adsterra.com",
  "exoclick.com",
  "revcontent.com",
  "mgid.com",
  "infolinks.com",
  "bidvertiser.com",
  "adcash.com",
  "hilltopads.net",
  "a-ads.com",
  "yieldlove.com",
  "prebid.org",
  "id5-sync.com",
  "liadm.com",
  "rlcdn.com",
  "demdex.net",
  "everesttech.net",
  "krxd.net",
  "bluekai.com",
  "agkn.com",
  "tapad.com",
  "crwdcntrl.net",
  "eyeota.net",
  "sitescout.com",
  "zemanta.com",
  "undertone.com",
  "districtm.io",
  "onetag-sys.com",
  "seedtag.com",
  "unrulymedia.com",
  "stackadapt.com",
  "adroll.com",
  "perfectaudience.com",
  "adzerk.net",
];

const esc = (h: string) => h.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function hostsRe(hosts: string[]): RegExp {
  return new RegExp(`(^|\\.)(${hosts.map(esc).join("|")})$`);
}

/** [host pattern, name]. Patterns match the end of the host name. */
const KNOWN: [RegExp, string][] = [
  [/(^|\.)(doubleclick\.net|googlesyndication\.com|googleadservices\.com|adservice\.google\.[a-z.]+|googletagservices\.com|2mdn\.net|admob\.com)$/, "Google Ads"],
  [/(^|\.)(google-analytics\.com|googletagmanager\.com|analytics\.google\.com)$/, "Google Analytics / Tag Manager"],
  [/(^|\.)(fundingchoicesmessages\.google\.com|imasdk\.googleapis\.com)$/, "Google ad consent / video ads"],
  [/(^|\.)(facebook\.net|connect\.facebook\.net)$/, "Meta (Facebook) Pixel"],
  [/(^|\.)(hotjar\.com|hotjar\.io)$/, "Hotjar"],
  [/(^|\.)clarity\.ms$/, "Microsoft Clarity"],
  [/(^|\.)bat\.bing\.com$/, "Microsoft Ads"],
  [/(^|\.)(ads\.linkedin\.com|snap\.licdn\.com|px\.ads\.linkedin\.com)$/, "LinkedIn Insight"],
  [/(^|\.)(analytics\.tiktok\.com|ads\.tiktok\.com)$/, "TikTok Pixel"],
  [/(^|\.)(mc\.yandex\.ru|yandex\.ru\/ads)$/, "Yandex"],
  [/(^|\.)(amazon-adsystem\.com|assoc-amazon\.[a-z.]+)$/, "Amazon Ads"],
  [hostsRe(AD_NETWORKS), "Ad network"],
  [/(^|\.)(mixpanel\.com|segment\.com|segment\.io|amplitude\.com|heap\.io|heapanalytics\.com|fullstory\.com|mouseflow\.com|luckyorange\.com|crazyegg\.com|inspectlet\.com|smartlook\.com|logrocket\.com|matomo\.cloud|plausible\.io|statcounter\.com|histats\.com|quantcount\.com|chartbeat\.com|parsely\.com|newrelic\.com|nr-data\.net)$/, "Analytics"],
  [/(^|\.)(onesignal\.com|pushengage\.com|izooto\.com|pushcrew\.com|webpushr\.com)$/, "Push notifications"],
  [/(^|\.)(addthis\.com|sharethis\.com|addtoany\.com)$/, "Share buttons"],
  [/(^|\.)(intercom\.io|intercomcdn\.com|tawk\.to|crisp\.chat|zopim\.com|zdassets\.com|livechatinc\.com|freshchat\.com|drift\.com|hubspot\.com|hs-scripts\.com|hs-analytics\.net|hsforms\.(com|net)|usemessages\.com)$/, "Chat / marketing widget"],
  [/(^|\.)(cookiebot\.com|onetrust\.com|cookielaw\.org|cookieyes\.com|usercentrics\.eu|didomi\.io|quantcast\.com|consensu\.org|trustarc\.com|iubenda\.com|termly\.io|osano\.com)$/, "Cookie consent"],
];

/** The ad or tracker company behind a host name, or "" when it is not a known one. */
export function adHostName(host: string): string {
  const h = host.toLowerCase().replace(/^www\./, "");
  for (const [re, name] of KNOWN) if (re.test(h)) return name;
  // Generic ad sub-domains ("ads.", "adserver.", "pagead2.") on any site.
  if (/^(ads?|adserver|adservice|adsrv|pagead\d*|securepubads|pixel)\d*\./.test(h)) return "Ad server";
  return "";
}

/** The ad or tracker company behind a URL, or "" when it is not a known one. */
export function adUrlName(url: string): string {
  try {
    return adHostName(new URL(url).hostname);
  } catch {
    return "";
  }
}

/** True when the URL goes to a known ad, analytics or tracking host. */
export function isAdOrTracker(url: string): boolean {
  return adUrlName(url) !== "";
}

/** Names of the hosts that serve only ads: blocking them never removes a feature of the site. */
const ADS_ONLY = new Set(["Google Ads", "Ad network", "Ad server", "Amazon Ads"]);

/**
 * Round 11 (Lucky A5: "timeouts on ad-heavy pages"): true when the URL goes to a host that serves
 * only ads. Analytics, chat, consent banners and form services are not in it: they are the site's.
 */
export function isAdNetwork(url: string): boolean {
  return ADS_ONLY.has(adUrlName(url));
}

/** Lighthouse's --blocked-url-patterns for the ad-only hosts (a page that never paints with its ads). */
export function adBlockPatterns(): string[] {
  return ["*doubleclick.net*", "*googlesyndication.com*", "*googleadservices.com*", "*googletagservices.com*", "*2mdn.net*", "*amazon-adsystem.com*", ...AD_NETWORKS.map((h) => `*${h}*`)];
}
