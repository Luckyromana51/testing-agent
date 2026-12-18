import path from "node:path";
import { passChallenge } from "../infra-noise.js";
import { UNSAFE_LOGGED_IN } from "../runner/urls.js";
import type { BrowserContext, Page } from "playwright";
import { z } from "zod";
import type { Brain } from "./llm.js";
import { tryAsk } from "./llm.js";
import type { Component, ComponentKind, PageInfo, PageKind, SiteMap } from "./types.js";

/*
 * Explore: open the site's pages like a new visitor, work out what each page is (home, login,
 * pricing, a tool...) and what is on it that a tester would try (an upload form, a search box,
 * add to cart, a cookie banner, a chat widget...). The AI model, when there is one, then says in
 * plain words what the site is for; without one, the page titles and headings are used.
 */

/** Runs in the page: marks every component with data-glv-c and describes it. */
export const COMPONENTS_JS = `(function () {
  var out = [], n = document.querySelectorAll("[data-glv-c]").length;
  function shown(el) { if (!el) return false; var r = el.getBoundingClientRect(); var s = getComputedStyle(el); return r.width > 1 && r.height > 1 && s.visibility !== "hidden" && s.display !== "none" && s.opacity !== "0"; }
  function txt(el) { return ((el && (el.innerText || el.value || el.getAttribute("aria-label") || el.getAttribute("title"))) || "").replace(/\\s+/g, " ").trim().slice(0, 80); }
  function mark(el) { if (!el.hasAttribute("data-glv-c")) el.setAttribute("data-glv-c", String(n++)); return '[data-glv-c="' + el.getAttribute("data-glv-c") + '"]'; }
  function add(kind, el, label, meta) { out.push({ kind: kind, label: label, selector: el ? mark(el) : undefined, meta: meta || {} }); }
  function btnOf(form) { var b = form.querySelector("button[type=submit], input[type=submit], button:not([type])") || form.querySelector("button, [role=button]"); return b; }
  var body = (document.body && document.body.innerText || "").toLowerCase();

  // File inputs, also hidden ones behind a drop zone or a styled button.
  var files = document.querySelectorAll("input[type=file]");
  for (var i = 0; i < files.length && i < 5; i++) {
    var f = files[i];
    var zone = f.closest("label, form, [class*=drop i], [class*=upload i], [id*=drop i], [id*=upload i], section, div");
    var hint = txt(zone && zone !== document.body ? zone : null) || txt(f);
    add("file-upload", f, "Upload: " + (hint || "file picker"), { accept: f.getAttribute("accept") || "", multiple: f.multiple, hidden: !shown(f), hint: hint });
  }

  // Forms, by what they are for.
  var forms = document.querySelectorAll("form");
  for (var j = 0; j < forms.length && j < 15; j++) {
    var fm = forms[j];
    if (!shown(fm)) continue;
    var t = (fm.innerText || "").toLowerCase() + " " + (fm.getAttribute("action") || "") + " " + (fm.id || "") + " " + (fm.className || "");
    var pw = fm.querySelectorAll("input[type=password]").length;
    var inputs = fm.querySelectorAll("input:not([type=hidden]):not([type=submit]):not([type=button]), textarea, select");
    var email = fm.querySelector("input[type=email], input[name*=email i]");
    var area = fm.querySelector("textarea");
    var search = fm.querySelector("input[type=search], input[name=q], input[name=s], input[name*=search i], input[name=query]") || fm.getAttribute("role") === "search";
    var b = btnOf(fm);
    // Round 10 (Lucky: "Learn each form's fields"): the fields a visitor can use, for the form tests.
    var fl = [];
    for (var q = 0; q < inputs.length && fl.length < 20; q++) {
      var x = inputs[q];
      var xt = (x.getAttribute("type") || x.tagName).toLowerCase();
      if (x.tagName === "SELECT") xt = "select";
      if (x.tagName === "TEXTAREA") xt = "textarea";
      var xl = x.labels && x.labels[0];
      if (!(shown(x) || ((xt === "checkbox" || xt === "radio") && shown(xl)))) continue;
      var lt = xl ? (xl.innerText || "") : "";
      if (x.tagName === "SELECT" && x.innerText) lt = lt.replace(x.innerText, "");
      lt = (lt.split("\\n").filter(function (y) { return y.trim(); })[0] || x.getAttribute("aria-label") || x.getAttribute("placeholder") || x.name || xt).replace(/\\s+/g, " ").replace(/\\s*\\((required|optional)\\)\\s*$/i, "").replace(/\\s*\\*+\\s*$/, "").trim().slice(0, 50);
      fl.push({ key: x.name || x.id || "", type: xt, name: x.name || "", id: x.id || "", label: lt, placeholder: (x.getAttribute("placeholder") || "").slice(0, 50), autocomplete: x.getAttribute("autocomplete") || "", required: !!x.required, minlength: Number(x.getAttribute("minlength") || 0), maxlength: Number(x.getAttribute("maxlength") || 0), min: x.getAttribute("min") || "", max: x.getAttribute("max") || "", options: x.tagName === "SELECT" ? x.options.length : 0 });
    }
    var meta = { fields: inputs.length, fl: JSON.stringify(fl), button: txt(b), method: (fm.getAttribute("method") || "get").toLowerCase(), csrf: !!fm.querySelector("input[type=hidden][name*=csrf i], input[type=hidden][name*=token i], input[type=hidden][name=_token], input[type=hidden][name=authenticity_token], input[type=hidden][name*=nonce i]") };
    if (pw >= 2 || (pw === 1 && /sign ?up|register|create (an |your )?account|join/.test(t))) add("signup-form", fm, "Sign-up form", meta);
    else if (pw === 1) add("login-form", fm, "Sign-in form", meta);
    else if (/forgot|reset (your )?password|lost password/.test(t) && email && inputs.length <= 3) add("forgot-form", fm, "Forgot password form", meta);
    else if (search && inputs.length <= 4) add("search-form", fm, "Search box", meta);
    else if (email && inputs.length <= 3 && !area && /subscri|newsletter|updates|notify/.test(t)) add("newsletter-form", fm, "Newsletter sign-up", meta);
    // Practice-site run (the-internet /chat): a chat box ("Message" and Send, one field) is not an
    // enquiry form. A form named for contact needs a way to reach the visitor or room to write.
    else if ((area && inputs.length >= 2) || (/contact|enquir|inquir|get in touch|message|quote|callback/.test(t) && (email || area || fm.querySelector("input[type=tel], input[name*=phone i], input[name*=mobile i]") || inputs.length >= 3) && !fm.closest("[role=log], [class*=chat i], [id*=chat i]") && !(inputs.length <= 1 && document.querySelector("[role=log]")))) add("contact-form", fm, "Contact or enquiry form", meta);
  }
  // Search boxes outside a form (many sites search with JavaScript).
  if (!out.some(function (c) { return c.kind === "search-form"; })) {
    var sb = document.querySelector("input[type=search], input[placeholder*=search i], input[aria-label*=search i]");
    if (sb && shown(sb)) add("search-form", sb, "Search box", { fields: 1, button: "" });
  }

  // Shopping.
  var clickable = document.querySelectorAll("button, a, [role=button], input[type=submit]");
  var seen = {};
  for (var k = 0; k < clickable.length; k++) {
    var c = clickable[k];
    if (!shown(c)) continue;
    var ct = txt(c).toLowerCase();
    if (!seen.cart && /^(add to (cart|bag|basket)|buy now|add)$|add to (cart|bag|basket)/.test(ct)) { seen.cart = 1; add("add-to-cart", c, "Add to cart: " + txt(c)); }
    else if (!seen.co && /^(proceed to )?checkout|^check out/.test(ct)) { seen.co = 1; add("checkout-button", c, "Checkout: " + txt(c)); }
    else if (!seen.cl && (c.tagName === "A" && /\\/(cart|basket|bag)\\b/.test(c.getAttribute("href") || ""))) { seen.cl = 1; add("cart-link", c, "Cart link"); }
    else if (!seen.lo && /^(log ?out|sign ?out)$/.test(ct)) { seen.lo = 1; add("logout", c, "Sign out: " + txt(c)); }
    else if (!seen.md && (c.getAttribute("data-toggle") === "modal" || c.getAttribute("data-bs-toggle") === "modal" || c.getAttribute("aria-haspopup") === "dialog")) { seen.md = 1; add("modal-trigger", c, "Opens a pop-up: " + (txt(c) || "button")); }
  }

  // Practice-site run (Sauce Demo): a list of products, each with its own add-to-cart button.
  var adds = 0;
  for (var pk = 0; pk < clickable.length; pk++) if (shown(clickable[pk]) && /^(add to (cart|bag|basket)|add)$/.test(txt(clickable[pk]).toLowerCase())) adds++;
  if (adds >= 3) add("product-list", null, "Product list (" + adds + " products)", { count: adds });

  // Round 7: records in a list or table (open one), and the button that adds a new record.
  var rowLinks = document.querySelectorAll("table tbody tr a[href], [role=grid] [role=row] a[href], [role=table] [role=row] a[href]");
  for (var rl = 0; rl < rowLinks.length; rl++) {
    var rk = rowLinks[rl];
    var rh = rk.getAttribute("href") || "";
    if (!shown(rk) || /^(mailto|tel|javascript):/i.test(rh) || /log-?out|sign-?out|delete|remove/i.test(rh + " " + txt(rk))) continue;
    add("record-list", rk, "Records list: " + (txt(rk) || "first row"), { rows: document.querySelectorAll("table tbody tr, [role=row]").length });
    break;
  }
  for (var ad = 0; ad < clickable.length; ad++) {
    var ab = clickable[ad];
    if (!shown(ab)) continue;
    var at = txt(ab);
    if (at.length < 40 && /^(\\+\\s*)?(new|add|create)\\b/i.test(at) && !/cart|bag|basket|wishlist|to /i.test(at)) { add("add-record", ab, "Adds a record: " + at); break; }
  }

  // Sort, filters, pages.
  var sort = document.querySelector("select[name*=sort i], select[name*=order i], select[id*=sort i], [aria-label*=sort i]");
  if (sort && shown(sort) && !sort.disabled && sort.getAttribute("aria-disabled") !== "true") add("sort", sort, "Sort control");
  var facet = document.querySelector("[class*=filter i] input[type=checkbox], [class*=facet i] input[type=checkbox], [id*=filter i] input[type=checkbox], [class*=filter i] select");
  if (facet) add("filters", facet, "Filters");
  var next = document.querySelector("a[rel=next], .pagination a, nav[aria-label*=pagination i] a, a.next, [class*=pagination i] a");
  if (next && shown(next)) add("pagination", next, "Page numbers");

  // Round 12 (Lucky B15): a large canvas or 3D view (at least 300 x 200, not a chart).
  var cvs = document.querySelectorAll("canvas"), bigC = null, bigA = 0;
  for (var cv = 0; cv < cvs.length; cv++) {
    var cr = cvs[cv].getBoundingClientRect();
    if (cr.width < 300 || cr.height < 200 || !shown(cvs[cv]) || cvs[cv].closest("[class*=chart i], [id*=chart i], [class*=graph i]")) continue;
    if (cr.width * cr.height > bigA) { bigA = cr.width * cr.height; bigC = cvs[cv]; }
  }
  if (bigC) { var bcr = bigC.getBoundingClientRect(); add("canvas", bigC, "Canvas or 3D view (" + Math.round(bcr.width) + " x " + Math.round(bcr.height) + ")", { width: Math.round(bcr.width), height: Math.round(bcr.height), engine: bigC.getAttribute("data-engine") || (window.THREE ? "three.js" : window.BABYLON ? "Babylon.js" : "") }); }

  // Round 12 (Lucky: "test every control: category filters, Save, AI assistant"): the page's own
  // controls a visitor uses, counted so the tester presses each once.
  var pcF = 0, pcS = 0, pcA = 0;
  var pcEls = document.querySelectorAll("button, [role=button], [role=tab], [aria-pressed]");
  for (var pc = 0; pc < pcEls.length; pc++) {
    var pe = pcEls[pc];
    if (!shown(pe) || pe.closest("[id*=cookie i], [class*=cookie i], [id*=consent i], [class*=consent i]")) continue;
    var pt = txt(pe) + " " + (pe.id || "") + " " + (typeof pe.className === "string" ? pe.className : "");
    var inChrome = pe.closest("nav, header, footer, [role=navigation], [role=banner], [role=contentinfo]");
    if (/assistant|ask (ai|us|a question)|\\bai (chat|help|guide)\\b|chat ?bot|\\bcopilot\\b|help ?bot/i.test(pt)) pcA++;
    else if (!inChrome && /^(save|saved|bookmark|favou?rite|like|♥|❤|♡|☆|★)\\b|\\b(save|bookmark|favou?rite|wishlist)\\b/i.test(txt(pe))) pcS++;
    else if (!inChrome && (pe.getAttribute("role") === "tab" || pe.hasAttribute("aria-pressed") || pe.closest("[class*=filter i], [id*=filter i], [class*=categor i], [id*=categor i], [class*=chip i], [role=tablist], [class*=tabs i], [class*=pills i]"))) pcF++;
  }
  if (pcF >= 2 || pcS || pcA) add("page-controls", null, "Page controls: " + [pcF >= 2 ? pcF + " filter or category buttons" : "", pcS ? pcS + " Save button" + (pcS === 1 ? "" : "s") : "", pcA ? "an assistant or chat button" : ""].filter(Boolean).join(", "), { filters: pcF, save: pcS, assistant: pcA });

  // Cookie banner, chat, pop-ups.
  var banners = document.querySelectorAll("[id*=cookie i], [class*=cookie i], [id*=consent i], [class*=consent i], [aria-label*=cookie i], #onetrust-banner-sdk, #CybotCookiebotDialog, .cky-consent-container");
  // Round 10: a form's own "I agree to the terms" box (class "consent") is not a cookie banner.
  for (var m = 0; m < banners.length; m++) { var bw = ((banners[m].innerText || "") + " " + (banners[m].getAttribute("aria-label") || "") + " " + (banners[m].id || "") + " " + (typeof banners[m].className === "string" ? banners[m].className : "")).toLowerCase(); if (shown(banners[m]) && !banners[m].closest("form") && !banners[m].querySelector("input[type=email], input[type=text], textarea") && /cookie|consent|privacy|gdpr|tracking/.test(bw) && /accept|agree|allow|reject|decline|got it|ok/i.test(banners[m].innerText || "")) { add("cookie-banner", banners[m], "Cookie banner"); break; } }
  var chat = document.querySelector("iframe[src*=tawk], iframe[title*=chat i], #tidio-chat, #crisp-chatbox, .intercom-launcher, #hubspot-messages-iframe-container, [id*=chat-widget i], [class*=chat-widget i], a[href*='wa.me/'], a[href*='api.whatsapp.com']");
  if (!chat) {
    // The site's own chat button ("Chat with us", a ?contact=chat link).
    for (var ch = 0; ch < clickable.length; ch++) {
      var cb = clickable[ch];
      if (!shown(cb)) continue;
      var cl = (txt(cb) + " " + (cb.getAttribute("aria-label") || "")).toLowerCase();
      if (/\\b(chat with us|live chat|start (a )?chat|chat now|open chat|chat)\\b/.test(cl) && cl.length < 40 || /[?&]contact=chat\\b/.test(cb.getAttribute("href") || "")) { chat = cb; break; }
    }
  }
  if (chat) add("chat-widget", chat, chat.tagName === "A" && /wa\\.me|whatsapp/.test(chat.getAttribute("href") || "") ? "WhatsApp chat button" : "Chat widget", chat.tagName === "A" ? { href: chat.getAttribute("href") || "" } : {});

  // Booking a meeting, a call or a demo (Calendly, Cal.com, HubSpot meetings or the site's own page).
  for (var bk = 0; bk < clickable.length; bk++) {
    var bb = clickable[bk];
    if (!shown(bb)) continue;
    var bt = txt(bb).toLowerCase();
    var bh = bb.getAttribute("href") || "";
    if ((/\\b(book|schedule)\\b.{0,20}\\b(meeting|call|demo|consultation|appointment|session|slot)\\b|\\bbook now\\b/.test(bt) && bt.length < 60) || /calendly\\.com|cal\\.com\\/|hubspot\\.com\\/meetings|youcanbook\\.me|tidycal\\.com|zcal\\.co|calendar\\.app\\.google/.test(bh)) {
      add("booking", bb, "Booking: " + (txt(bb) || bh), { href: bh });
      break;
    }
  }

  // Media and embeds.
  var vids = document.querySelectorAll("video"); for (var v = 0; v < vids.length && v < 3; v++) add("video", vids[v], "Video");
  var auds = document.querySelectorAll("audio"); for (var a = 0; a < auds.length && a < 3; a++) add("audio", auds[a], "Audio");
  var frs = document.querySelectorAll("iframe[src]");
  for (var q = 0; q < frs.length && q < 8; q++) { var src = frs[q].getAttribute("src") || ""; if (/^(about|javascript):/.test(src)) continue; var host = ""; try { host = new URL(src, location.href).host; } catch (e) {} add("iframe", frs[q], "Embedded: " + host, { host: host }); }

  // Social profiles and share buttons.
  var links = document.querySelectorAll("a[href]");
  var social = [], share = [];
  for (var s = 0; s < links.length; s++) {
    var h = links[s].getAttribute("href") || "";
    if (/facebook\\.com\\/sharer|twitter\\.com\\/intent|x\\.com\\/intent|linkedin\\.com\\/(sharing|shareArticle)|wa\\.me\\/\\?text|api\\.whatsapp\\.com\\/send\\?text|pinterest\\.com\\/pin\\/create/i.test(h)) share.push(h);
    else if (/^https?:\\/\\/(www\\.)?(facebook|instagram|twitter|x|linkedin|youtube|pinterest|threads)\\.com\\//i.test(h)) social.push(h);
  }
  if (social.length) add("social-links", null, social.length + " social profile link(s)", { links: social.slice(0, 10).join(" ") });
  if (share.length) add("share-buttons", null, share.length + " share button(s)", { links: share.slice(0, 10).join(" ") });

  // The main call to action: the biggest button-like link in the first screen.
  var best = null, area = 0;
  for (var z = 0; z < clickable.length; z++) {
    var el = clickable[z]; if (!shown(el)) continue;
    var r = el.getBoundingClientRect(); if (r.top > window.innerHeight || r.bottom < 0) continue;
    var st = getComputedStyle(el); var bg = st.backgroundColor;
    var looks = el.tagName === "BUTTON" || /btn|button|cta/i.test(el.className || "") || (bg && bg !== "rgba(0, 0, 0, 0)" && bg !== "transparent");
    if (!looks || !txt(el)) continue;
    var ar = r.width * r.height; if (ar > area) { area = ar; best = el; }
  }
  if (best) add("main-cta", best, "Main button: " + txt(best), { top: Math.round(best.getBoundingClientRect().top) });
  var nav = document.querySelector("header nav, nav, [role=navigation]");
  if (nav) {
    // Round 9 (Lucky: "The site has Services and Demo Panel, but the task lists only Work, Products,
    // About, Careers and Insights"): every top-level entry a visitor sees in the menu, in order:
    // links on this site or its own subdomains, and the parents of drop-down menus (with their first
    // item), as "words|address|kind|first item".
    var items = [], seenWords = {}, navLinks = nav.querySelectorAll("a[href]");
    var me = location.hostname.replace(/^www\\./, "").split(".");
    var base = me.slice(/^(co|com|org|net|gov|ac|edu)$/.test(me[me.length - 2] || "") && (me[me.length - 1] || "").length === 2 ? -3 : -2).join(".");
    function ownSite(u) { try { var h = new URL(u, location.href).hostname.replace(/^www\\./, ""); return h === base || h.slice(-base.length - 1) === "." + base; } catch (e) { return false; } }
    var entries = nav.querySelectorAll("a[href], button, [role=button], [aria-haspopup], [aria-expanded]");
    for (var ni = 0; ni < entries.length && items.length < 10; ni++) {
      var na = entries[ni];
      if (!shown(na)) continue;
      var words = txt(na).replace(/[|\\n]/g, " ").replace(/\\s+/g, " ").trim();
      if (!words || words.length > 40 || seenWords[words.toLowerCase()]) continue;
      if (/^(menu|open menu|close|close menu|search|toggle navigation|×|☰)$/i.test(words) || /hamburger|menu-toggle|nav-toggle|navbar-toggler/i.test(String(na.className || ""))) continue;
      var nh = na.getAttribute("href") || "";
      var li = na.closest("li") || na.parentElement;
      var sub = li && li.querySelector("ul, ol, [role=menu], [class*=dropdown i], [class*=submenu i], [class*=sub-menu i], [class*=mega i]");
      if (sub && sub.contains(na)) sub = null;
      var drop = (na.tagName !== "A" || /^(#|javascript:|$)/i.test(nh) || na.getAttribute("aria-haspopup") || na.hasAttribute("aria-expanded")) && sub;
      if (drop) {
        var firstChild = sub.querySelector("a[href]");
        items.push(words + "|#|dropdown|" + (firstChild ? txt(firstChild).replace(/[|\\n]/g, " ").slice(0, 40) : ""));
        seenWords[words.toLowerCase()] = 1;
        continue;
      }
      if (na.tagName !== "A" || /^(#|javascript:|mailto:|tel:)/i.test(nh) || !ownSite(na.href)) continue;
      try { if (new URL(na.href).href.split("#")[0] === location.href.split("#")[0]) continue; } catch (e) { continue; }
      items.push(words + "|" + nh + "|" + (new URL(na.href).origin === location.origin ? "link" : "subdomain"));
      seenWords[words.toLowerCase()] = 1;
    }
    add("nav", nav, "Menu with " + navLinks.length + " link(s)", { links: navLinks.length, items: items.join("\\n") });
  }

  var h1 = document.querySelector("h1");
  return { components: out, heading: txt(h1) || document.title, excerpt: body.replace(/\\s+/g, " ").slice(0, 600), links: Array.from(document.querySelectorAll("a[href]")).map(function (l) { return l.href; }).filter(function (u) { return u.indexOf(location.origin) === 0; }).slice(0, 300) };
})()`;

interface RawPage {
  components: Component[];
  heading: string;
  excerpt: string;
  links: string[];
}

const KIND_RULES: [PageKind, RegExp][] = [
  ["forgot-password", /forgot|reset-?password|lost-?password/],
  ["signup", /sign-?up|register|create-?account|join\b/],
  ["login", /log-?in|sign-?in|\/account\/login|\/auth\b/],
  ["checkout", /checkout/],
  ["cart", /\/(cart|basket|bag)\b/],
  ["contact", /contact|enquir|inquir|get-?in-?touch/],
  ["pricing", /pricing|plans\b|price/],
  ["search", /[?&](q|s|search|query)=|\/search\b/],
  ["about", /about|our-?story|team\b/],
  ["policy", /privacy|terms|refund|return-?policy|shipping-?policy|cookie-?policy|disclaimer/],
  ["product", /\/(product|item|p)\/|\/products\//],
  ["listing", /\/(shop|category|collections?|catalog|store)\b/],
  ["blog", /\/blog\/?$|\/news\/?$|\/articles\/?$/],
  ["article", /\/(blog|news|articles?|posts?)\/.+/],
  ["account", /\/(account|dashboard|profile|my-?account)\b/],
];

/** What kind of page it is, from its address, title and what is on it. */
export function classify(url: string, title: string, comps: Component[], isStart: boolean): PageKind {
  const u = new URL(url);
  const key = `${u.pathname}${u.search}`.toLowerCase();
  const has = (k: ComponentKind) => comps.some((c) => c.kind === k);
  if (/\b(404|not found|page not found)\b/i.test(title)) return "error";
  for (const [kind, re] of KIND_RULES) if (re.test(key)) return kind;
  if (has("file-upload")) return "tool";
  if (has("login-form") && !has("signup-form")) return "login";
  if (has("signup-form")) return "signup";
  if (has("checkout-button") && !has("add-to-cart")) return "cart";
  if (has("add-to-cart")) return "product";
  if (has("contact-form")) return "contact";
  if (isStart || u.pathname === "/" || u.pathname === "") return "home";
  return "other";
}

const PURPOSE: Record<PageKind, string> = {
  home: "The front page",
  tool: "A tool page where visitors upload a file and get a result",
  login: "Sign in",
  signup: "Create an account",
  "forgot-password": "Reset a forgotten password",
  contact: "Contact the business",
  search: "Search results",
  listing: "A list of products or items",
  product: "One product, with a buy button",
  cart: "The shopping cart",
  checkout: "Checkout",
  pricing: "Prices and plans",
  blog: "Blog or news list",
  article: "An article",
  about: "About the business",
  policy: "A policy page (privacy, terms, refunds...)",
  account: "The visitor's account",
  error: "An error page",
  other: "A content page",
};

const SitePurpose = z.object({
  purpose: z.string().describe("One plain sentence: what this website lets visitors do."),
  pages: z.array(z.object({ n: z.number().describe("The page number from the list."), kind: z.string(), purpose: z.string().describe("One short plain line.") })),
});

export interface ExploreOptions {
  maxPages: number;
  artifactsDir: string;
  log: (m: string) => void;
  signal?: AbortSignal;
  /** Pages the crawl already found (the scanner's list); else the start page's links are followed. */
  urls?: string[];
  /** Round 7: exploring signed in: links that look like actions (cancel, archive, delete...) are not opened. */
  signedIn?: boolean;
  /** Round 7: the start of the screenshots' names ("explore", or "explore-in" for the signed-in pages). */
  prefix?: string;
}

async function readPage(page: Page): Promise<RawPage> {
  await page.waitForLoadState("domcontentloaded");
  await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => {});
  await page.waitForTimeout(600);
  // Practice run (Juice Shop): going from /#/ to /#/login keeps the same document, so the marks of the
  // page before stayed and the sign-in form got number 3 here but 0 when its task opened the page
  // fresh, and the task typed into the menu. Each page is numbered as a fresh load numbers it.
  await page.evaluate('document.querySelectorAll("[data-glv-c]").forEach(function (e) { e.removeAttribute("data-glv-c"); })').catch(() => {});
  const raw = (await page.evaluate(COMPONENTS_JS)) as RawPage;
  // Round 6 (Lucky): a form that loads late (after a script or a delay) is still a form. A page
  // that talks about contacting, booking or enquiring but shows no form yet gets a second look.
  if (!raw.components.some((c) => /-form$/.test(c.kind)) && /contact|get in touch|enquir|inquir|book|quote|message us/i.test(raw.excerpt)) {
    await page.waitForTimeout(3000);
    return (await page.evaluate(COMPONENTS_JS)) as RawPage;
  }
  return raw;
}

/** Opens the pages and works out what the site is and what to test. */
export async function explore(context: BrowserContext, startUrl: string, brain: Brain, opts: ExploreOptions): Promise<SiteMap> {
  const page = await context.newPage();
  const pages: PageInfo[] = [];
  const queue: string[] = [startUrl, ...(opts.urls ?? [])];
  const seen = new Set<string>();
  const origin = new URL(startUrl).origin;
  const norm = (u: string) => {
    const x = new URL(u);
    // Round 7: "#/contacts" is a screen of a one-page app; "#work" is a place on the same page.
    if (!/^#!?\//.test(x.hash)) x.hash = "";
    return x.href.replace(/\/$/, "");
  };
  try {
    while (queue.length && pages.length < opts.maxPages) {
      opts.signal?.throwIfAborted();
      const url = queue.shift() as string;
      let key: string;
      try {
        key = norm(url);
      } catch {
        continue;
      }
      if (seen.has(key) || !url.startsWith(origin) || /\.(pdf|zip|jpe?g|png|gif|webp|svg|mp4|mp3|docx?|xlsx?)(\?|$)/i.test(url) || /log-?out|sign-?out/i.test(url)) continue;
      if (opts.signedIn && (UNSAFE_LOGGED_IN.test(url) || /\/(delete|remove|destroy)\b/i.test(url))) continue;
      seen.add(key);
      try {
        const res = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
        await passChallenge(page);
        if (res && res.status() >= 400 && pages.length > 0) continue;
        const raw = await readPage(page);
        const title = await page.title();
        const kind = classify(page.url(), title, raw.components, pages.length === 0);
        const shot = `tool-ai-tester-${opts.prefix ?? "explore"}-${pages.length + 1}.png`;
        await page.screenshot({ path: path.join(opts.artifactsDir, shot) }).catch(() => {});
        pages.push({ url: page.url(), title, kind, purpose: PURPOSE[kind], components: raw.components, heading: raw.heading, excerpt: raw.excerpt, screenshot: shot });
        opts.log(`Explored ${page.url()}: ${kind}, ${raw.components.length} thing(s) to try`);
        // Pages that look like tasks go to the front of the queue (a tester looks at those first).
        const interesting = raw.links.filter((l) => /tool|convert|upload|login|sign|register|contact|search|cart|shop|product|pricing|checkout|account/i.test(l));
        queue.push(...interesting, ...raw.links.filter((l) => !interesting.includes(l)));
        // Polite crawl: one page at a time, with a pause.
        await page.waitForTimeout(300);
      } catch (e) {
        opts.log(`Could not open ${url}: ${(e as Error).message.split("\n")[0]}`);
      }
    }
  } finally {
    await page.close().catch(() => {});
  }

  const list = pages.map((p, i) => `${i + 1}. ${p.url} — "${p.title}" — heading "${p.heading}" — guessed: ${p.kind} — has: ${p.components.map((c) => c.label).join("; ") || "nothing special"} — text: ${p.excerpt.slice(0, 200)}`).join("\n");
  const ai = await tryAsk(brain, SitePurpose, `Here are the pages of ${startUrl} a tester opened:\n${list}\n\nSay what the site is for, and for each page its kind (one of: ${Object.keys(PURPOSE).join(", ")}) and purpose.`, undefined, opts.log);
  if (ai) {
    for (const p of ai.pages) {
      const target = pages[p.n - 1];
      if (!target) continue;
      if (p.kind in PURPOSE) target.kind = p.kind as PageKind;
      target.purpose = p.purpose.slice(0, 200);
    }
  }
  const tools = pages.filter((p) => p.kind === "tool");
  const purpose =
    ai?.purpose ??
    (tools.length
      ? `A file tool site: ${tools.map((t) => t.heading || t.title).slice(0, 3).join(", ")}`
      : pages.some((p) => p.components.some((c) => c.kind === "add-to-cart"))
        ? "An online shop"
        : pages.some((p) => p.kind === "login" || p.kind === "signup")
          ? "A site with accounts (sign up and sign in)"
          : `A website: ${pages[0]?.heading || pages[0]?.title || startUrl}`);
  return { startUrl, purpose, pages, understoodBy: ai ? "ai" : "rules" };
}
