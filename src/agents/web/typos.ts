import nspell from "nspell";

/**
 * Round 11 (Lucky A11: "random typos were missed"): a dictionary spelling check, on top of the list of
 * common misspellings. It uses the free Hunspell dictionaries (US and British English, both accepted,
 * so "colour" and "color" are both right) that ship inside the tool: nothing is sent anywhere.
 *
 * To keep false alarms out, a word is a typo only when:
 *  - it is written in lower case (names, brands and the first word of a sentence are left alone),
 *  - neither dictionary knows it, nor the list of web, tech and Indian English words below,
 *  - it is on the page fewer than 3 times (a word used again and again is a term, not a slip),
 *  - and the dictionary suggests a word one or two letters away ("servies" → "services").
 * A page that is not in English, or has many unknown words (a page of code, or another language), is skipped.
 */

type Checker = { correct(word: string): boolean; suggest(word: string): string[] };

let loading: Promise<Checker[]> | null = null;

/** The US and British dictionaries, loaded once (about a second) and kept for the rest of the run. */
function checkers(): Promise<Checker[]> {
  loading ??= (async () => {
    const [us, gb] = await Promise.all([import("dictionary-en"), import("dictionary-en-gb")]);
    return [nspell(us.default as never), nspell(gb.default as never)] as Checker[];
  })();
  return loading;
}

/** Words dictionaries do not have that real business sites use every day (never typos). */
const KNOWN_TERMS = new Set(
  `app apps website websites webpage webpages ecommerce frontend backend fullstack plugin plugins login logins logout signup signin
  checkout dropdown dropdowns online offline email emails emailed emailing wordpress woocommerce shopify magento laravel django nodejs reactjs
  nextjs vuejs angularjs javascript typescript html css php mysql mongodb postgres postgresql api apis saas paas iaas crm erp cms seo sem smm
  ppc ui ux devops fintech edtech healthtech proptech insurtech chatbot chatbots whatsapp instagram facebook linkedin youtube twitter tiktok
  blockchain crypto nft nfts metaverse ai ml iot ar vr webinar webinars startups startup onboarding offboarding workflow workflows omnichannel
  hyperlocal upskill upskilling reskilling dashboard dashboards analytics microservices serverless kubernetes docker cybersecurity ransomware
  malware phishing firewall firewalls hosting subdomain subdomains homepage homepages favicon screenshot screenshots wireframe wireframes
  mockup mockups prototyping figma photoshop illustrator canva infographic infographics ebook ebooks podcast podcasts vlog vlogs blogger
  bloggers influencer influencers hashtag hashtags geotagging geolocation smartphone smartphones touchscreen bluetooth wifi hotspot
  cloud multi omni realtime timeline timelines inbox chatbox livechat helpdesk ticketing invoicing payroll fullscreen responsive
  lakh lakhs crore crores rupee rupees paise namaste ji seva yojana mandi kirana dhaba chai ayurveda ayurvedic yoga puja pooja diwali holi
  saree sarees kurta kurtas kurti kurtis lehenga lehengas paneer masala biryani tiffin ghee dosa idli samosa thali gst upi paytm razorpay
  aadhaar pan ifsc neft rtgs imps emi emis kyc ekyc otp otps sms
  gmail outlook hotline toll faqs faq covid wellbeing healthcare skincare haircare eyewear footwear activewear sportswear menswear womenswear
  kidswear bestseller bestsellers bestselling wishlist wishlists cart carts preorder preorders unsubscribe resubscribe dropshipping
  fulfillment fulfilment geofencing upsell upsells upselling cross-sell rebranding rebrand whitepaper whitepapers casestudy usecase usecases
  devs dev prod ops docs specs stats admin admins biz pics vids promo promos demo demos config configs repo repos env auth async todo todos
  pdf pdfs jpg jpeg png webp svg gif docx xlsx pptx csv json xml url urls http https ssl tls dns cdn vps cpanel hpanel`.split(/\s+/).filter(Boolean),
);

/** Edit distance with swaps counted as one ("teh" is one slip from "the"). */
export function slipDistance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  return d[a.length][b.length];
}

/** Most dictionary look-ups for suggestions on one page (each takes a few milliseconds). */
const MAX_LOOKUPS = 30;
const suggestions = new Map<string, string>();

/**
 * Likely typos in a page's visible text, as [wrong word, suggested word]. `skip` holds words that are
 * the site's own (its domain name, words already reported by the list of common misspellings).
 */
export async function findTypos(text: string, opts: { lang?: string; skip?: Iterable<string> } = {}): Promise<[string, string][]> {
  if (opts.lang && !/^en\b/i.test(opts.lang)) return [];
  const words = text.match(/\b[A-Za-z][a-z]+(?:'[a-z]+)?\b/g) ?? [];
  if (words.length < 20) return [];
  const dicts = await checkers();
  const known = (w: string) => KNOWN_TERMS.has(w) || dicts.some((d) => d.correct(w));
  const skip = new Set([...(opts.skip ?? [])].map((w) => w.toLowerCase()));
  const counts = new Map<string, number>();
  for (const w of words) counts.set(w, (counts.get(w) ?? 0) + 1);
  // Lower-case words only: a capital means a name, a brand or the start of a sentence.
  const lower = [...counts.keys()].filter((w) => /^[a-z]/.test(w));
  const unknown = lower.filter((w) => {
    const base = w.replace(/'s$/, "");
    return base.length >= 4 && !skip.has(base) && !known(base);
  });
  // Many unknown words: another language, code, or a list of names. Not a page to spell-check.
  if (lower.length && unknown.length / lower.length > 0.25) return [];
  const out: [string, string][] = [];
  let lookups = 0;
  for (const w of unknown) {
    const base = w.replace(/'s$/, "");
    if ((counts.get(w) ?? 0) >= 3) continue;
    let best = suggestions.get(base);
    if (best === undefined) {
      if (lookups++ >= MAX_LOOKUPS) break;
      // The closest words (up to two when they are as close: "servies" → services or series).
      const near = dicts[0]
        .suggest(base)
        .filter((s) => /^[a-z]+$/.test(s) && s.length >= 3)
        .map((s) => [s, slipDistance(base, s)] as const)
        .filter(([, d]) => d <= 2);
      const min = Math.min(...near.map(([, d]) => d));
      best = near
        .filter(([, d]) => d === min)
        // A slip rarely changes the first letter, and most often leaves a letter out: words that keep the
        // first letter come first, then words at least as long as the one typed (in the dictionary's order).
        .sort((a, b) => Number(b[0][0] === base[0]) - Number(a[0][0] === base[0]) || Number(b[0].length >= base.length) - Number(a[0].length >= base.length))
        .slice(0, 2)
        .map(([s]) => s)
        .join(" or ");
      if (suggestions.size < 5000) suggestions.set(base, best);
    }
    if (best) out.push([base, best]);
  }
  return out.slice(0, 12);
}
