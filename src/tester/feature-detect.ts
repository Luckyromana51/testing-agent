import type { ComponentKind, PageKind, SiteMap } from "./types.js";

/*
 * Round 11 (Lucky A3): "Tasks for features that don't exist." A journey from the test plan ("Send
 * the contact form", "Book a meeting") or a goal the AI wrote ran on a site without that feature and
 * came back as a failure. Now each feature is found on the pages first; a task for a feature the site
 * does not have shows "Not applicable" (never "Passed", never a bug), naming the pages looked at.
 */

export interface Feature {
  name: string;
  /** Words that name the feature in a journey or goal. */
  words: RegExp;
  /** Page parts that prove the site has it. */
  parts: ComponentKind[];
  /** Page kinds that prove it too. */
  pages?: PageKind[];
}

export const FEATURES: Feature[] = [
  { name: "contact form", words: /\bcontact\b(?! (details|number|info))|\benquiry form\b|\bsend (an? )?(enquiry|inquiry)\b/i, parts: ["contact-form"], pages: ["contact"] },
  { name: "meeting booking", words: /\bbook (a )?(meeting|call|demo|appointment|consultation)\b|\bschedule (a )?(meeting|call|demo)\b|\bbooking\b/i, parts: ["booking"] },
  { name: "search box", words: /\bsearch\b/i, parts: ["search-form"], pages: ["search"] },
  { name: "shopping cart", words: /\b(add (a )?(product )?to (the )?cart|cart|basket|checkout)\b/i, parts: ["add-to-cart", "cart-link", "checkout-button", "product-list"], pages: ["cart", "checkout", "product"] },
  { name: "forgot-password link", words: /\b(forgot|reset|lost)(ten)? (a |your )?(forgotten )?password\b|\breset a forgotten password\b/i, parts: ["forgot-form"], pages: ["forgot-password"] },
  { name: "chat", words: /\b(live )?chat\b|\bwhatsapp\b/i, parts: ["chat-widget"] },
  { name: "sort or filter controls", words: /\b(sort|filter)(s|ing)?\b/i, parts: ["sort", "filters"] },
  { name: "sign-up form", words: /\bsign(ing)? ?up\b|\bregister\b|\bcreate an account\b|\bfree trial\b/i, parts: ["signup-form"], pages: ["signup"] },
  { name: "sign-in form", words: /\bsign(ing)? ?in\b|\blog ?in\b/i, parts: ["login-form"], pages: ["login"] },
  { name: "file upload", words: /\bupload\b/i, parts: ["file-upload"] },
  { name: "newsletter sign-up", words: /\bnewsletter\b/i, parts: ["newsletter-form"] },
  { name: "records list", words: /\b(open a record|records?\b)/i, parts: ["record-list", "add-record"] },
];

/** The features a journey or goal names (the text before its first full stop). */
export function featuresNamed(text: string): Feature[] {
  const head = text.replace(/^(journey|risk|requirement \d+):\s*/i, "").replace(/\.\s.*$/s, "");
  return FEATURES.filter((f) => f.words.test(head));
}

/** True when any page of the maps has the feature. */
export function siteHas(maps: (SiteMap | undefined)[], f: Feature): boolean {
  for (const m of maps) {
    for (const p of m?.pages ?? []) {
      if (f.pages?.includes(p.kind)) return true;
      if (p.components.some((c) => f.parts.includes(c.kind))) return true;
    }
  }
  return false;
}

/**
 * Why a task cannot apply here, or "" when the site has every feature it names (or it names none).
 * Only for journeys, goals and AI cases: a requirement that names a missing feature is a requirement
 * not met, which the requirement check reports itself.
 */
export function notApplicable(text: string, maps: (SiteMap | undefined)[]): string {
  const named = featuresNamed(text);
  const missing = named.filter((f) => !siteHas(maps, f));
  // A risk names what it is about ("Contact or booking form loses enquiries"): it applies while the
  // site has any of them. A journey needs every feature it names.
  if (!missing.length || (/^risk:/i.test(text.trim()) && missing.length < named.length)) return "";
  const pages = maps.reduce((n, m) => n + (m?.pages.length ?? 0), 0);
  return `Not applicable: the site has no ${missing.map((f) => f.name).join(" or ")} (looked for it on ${pages} page${pages === 1 ? "" : "s"}), so this task was not run.`;
}
