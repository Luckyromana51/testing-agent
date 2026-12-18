import { randomFillSync } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { crc32, deflateSync } from "node:zlib";
import { GALLERY_LINKS, galleryApi, galleryPages } from "./gallery-site.js";
import { shopApi, shopPage } from "./shop-site.js";
import { TOOL_PAGES, toolApi } from "./tools-site.js";

/*
 * The known-bug test site (Lucky, December 2026): a small website with bugs planted on purpose,
 * and "traps": pages that look like a bug to a careless check but are fine (an article that talks
 * about a site being "hacked by" someone, a honeypot field, menu links that are hidden until opened,
 * a countdown to a real date, text cut with "…" on purpose, a strict Content-Security-Policy).
 * The tool is run against it after every change: every planted bug must be found, and nothing
 * may be reported on a trap page. See benchmark/index.ts for the list and the scorecard.
 */

const head = (title: string, extra = "") =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="description" content="${title}: a page of the GLV known-bug test site, used to check the testing tool finds planted bugs and raises no false alarms.">${extra}</head>`;

const nav = `<nav><a href="/">Home</a> · <a href="/terms">Terms</a> · <a href="/blog/security-story">Blog</a> · <a href="/offer">Offer</a> · <a href="/real-sale">Sale</a></nav>`;
const LINKS = ["/consent-tags", "/sticky-bar", "/terms", "/overlap", "/labels", "/images", "/broken", "/script-error", "/form", "/spam", "/slow", "/offer", "/blog/security-story", "/menu", "/real-sale", "/ellipsis", "/strict-csp", "/csp-inline", "/honeypot", "/contact-chat", "/insights/hiring-guide", "/sign-in-with", ...KNOWN_GOOD_LINKS()];
const policy = Array.from({ length: 30 }, (_, i) => `<p>Clause ${i + 1}. You agree to use the service fairly and to keep your account details private. We may update these terms and will tell you when we do.</p>`).join("");

/*
 * Round 6 (Lucky, December 2026): seven known-good cases, each one a false alarm the tool raised on a
 * real site. The tool must pass them with no High or Critical bug.
 */
function KNOWN_GOOD_LINKS(): string[] {
  // Round 8: the two PDF tools the AI tester could not finish on a real site, and a broken copy.
  // Round 8: and a small shop (its cart takes any coupon code: a planted bug).
  // Round 9: the false alarms and the missed bug Lucky saw on a real site, rebuilt here.
  // Round 11 (Lucky A11: "missed bugs: HTTP 500, random typos, CLS, a huge page"): one page for each.
  // Round 12 (Lucky, demo gallery runs): hostile search, 3D views, category filters, covering bars, console notices, noindex, ?os= views.
  return ["/phone-menu", "/late-form", "/spam-form", "/book", "/carousel", "/privacy-notice", "/busy", "/tools/merge-pdf", "/tools/remove-pages", "/tools/broken-merge", "/shop/widget", "/lifecycle", "/pricing", "/csp-connect", "/nav-dropdown", "/book-wizard", "/verify-form", "/typos", "/server-error", "/stats", "/jumpy", "/huge", ...GALLERY_LINKS];
}

/** The shared script of the two contact forms: sends with fetch and shows the site's answer. */
const FORM_JS = (endpoint: string) => `function wire(f) {
  f.addEventListener("submit", function (e) {
    e.preventDefault();
    var note = f.querySelector(".form-note"), btn = f.querySelector("button[type=submit]");
    // Round 8: a well-built form turns its button off while it sends (no double enquiries).
    if (btn.disabled) return;
    btn.disabled = true; btn.textContent = "Sending...";
    fetch("${endpoint}", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(new FormData(f)).toString() })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (x) {
        if (x.ok) { f.querySelectorAll("label, button").forEach(function (el) { el.style.display = "none"; }); note.className = "form-note success"; note.setAttribute("role", "status"); note.textContent = "Thank you! Your message has been sent. We will get back to you within one working day."; }
        else { note.className = "form-note error"; note.setAttribute("role", "alert"); note.textContent = x.j.error; }
        btn.disabled = false; btn.textContent = "Send message";
      })
      .catch(function () { note.className = "form-note error"; note.setAttribute("role", "alert"); note.textContent = "Your message could not be sent. Please check your connection and try again."; btn.disabled = false; btn.textContent = "Send message"; });
  });
}`;
const FORM_HTML = `<form class="contact-form" method="post" action="/api/enquiry"><input type="text" name="your_name_hp" tabindex="-1" autocomplete="off" aria-label="Leave this empty" style="position:absolute;left:-9999px;width:1px;height:1px"><label>Your name <input type="text" name="fullname" required></label><label>Email address <input type="email" name="email" required></label><label>How can we help? <textarea name="message" required minlength="20"></textarea></label><button type="submit">Send message</button><p class="form-note"></p></form>`;
const FORM_CSS = `<style>.contact-form label{display:block;margin:10px 0}.contact-form input,.contact-form textarea{display:block;width:100%;max-width:420px;padding:8px;font-size:16px}.contact-form textarea{height:110px}.contact-form button{padding:10px 18px;font-size:16px}</style>`;
const DPDP_NOTICE = [
  "This privacy notice explains how we handle your personal data under India's Digital Personal Data Protection Act 2023 and the DPDP Rules 2025.",
  "Purpose: we collect your name, email address and message only for the purpose of answering your enquiry. We use the following data for this purpose and nothing else.",
  "Consent: you can withdraw your consent at any time, as easily as you gave it, by writing to us at the address in the questions and grievances section below.",
  "Your rights: you have the right to access, correct, update and erase your personal data.",
  "If you are not satisfied, you can complain to the Data Protection Board of India.",
  "You can nominate another person to exercise your rights if you die or cannot act.",
  "Retention: we keep enquiries for one year and erase them after that.",
  "Children: we do not knowingly collect data of anyone under 18 without verifiable parental consent.",
  "If there is a personal data breach, we will tell you and the Board.",
]
  .map((t) => `<p>${t}</p>`)
  .join("") +
  // Round 9 (Lucky: "the page has a Privacy questions and grievances section with a Grievance Officer
  // contact", and the tool said there was none): the officer sits in a section with its own heading,
  // written with a no-break space, as on the real site.
  '<h2>Privacy questions and grievances</h2><p>If you have a question or a complaint about your data, write to our Grievance&nbsp;Officer, Priya Sharma, at <a href="mailto:privacy@known-bug.test">privacy@known-bug.test</a> or call +91 11 4000 0000. We answer within 7 days.</p>';

/** The pages, by path. Planted bugs and traps are listed in benchmark/index.ts. */
export const PAGES: Record<string, string> = {
  // Round 7 (Lucky): the home page loads Cloudflare's own bot-check file (it answers 403) and gets
  // Cloudflare's __cf_bm cookie, as a site behind Cloudflare does: neither is the site's bug.
  // Round 9 (Lucky: "+919041442356 vs 19071333190", the second number was part of the CSS file's
  // version, /assets/style.css?v=13d1e19071333190): the home page has that file and an address but
  // no phone number; /terms has the real number. One number, not two.
  "/": `${head("Known-bug test site", '<link rel="stylesheet" href="/assets/style.css?v=13d1e19071333190">')}<body>${nav}<main><h1>Known-bug test site</h1><p>Every page below has one planted bug or one trap.</p><p>Office: 4th floor, Sector 62, Noida 201301, India.</p><ul>${LINKS.map((l) => `<li><a href="${l}">${l}</a></li>`).join("")}</ul></main><script src="/cdn-cgi/challenge-platform/scripts/jsd/main.js" async></script></body></html>`,

  // Planted: on a phone, a fixed bottom bar covers the "I agree" tick box.
  "/terms": `${head("Terms of service", `<style>.bar{position:fixed;left:0;right:0;bottom:0;height:120px;background:#123;color:#fff;padding:10px;z-index:10}main{padding-bottom:0}@media(min-width:700px){.bar{display:none}}</style>`)}<body>${nav}<main><h1>Terms of service</h1><p>Please read and accept the terms and conditions before you continue.</p>${policy}<label style="display:block;margin:0 0 30px"><input type="checkbox" name="agree"> I agree to the Terms &amp; Conditions</label></main><div class="bar">Questions? Call us any time on <a href="tel:+919041442356" style="color:#fff">+91 90414 42356</a>.</div></body></html>`,

  // Planted: a heading drawn on top of a paragraph.
  "/overlap": `${head("Overlapping text")}<body>${nav}<main style="position:relative"><h1>Our services</h1><div style="position:relative;height:40px"><h2 style="position:absolute;top:0;left:0;margin:0;font-size:20px">Fast delivery to every city</h2><p style="position:absolute;top:4px;left:0;margin:0;font-size:18px">We ship every order within one working day of payment.</p></div></main></body></html>`,

  // Planted: a button label cut off by its own box, with no "…".
  "/labels": `${head("Cut-off labels")}<body>${nav}<main><h1>Plans</h1><button style="width:70px;height:22px;overflow:hidden;white-space:nowrap;font-size:16px">Start your free trial today</button></main></body></html>`,

  // Planted: a meaningful image with no alt text, and text with too little contrast.
  "/images": `${head("Our team")}<body>${nav}<main><h1>Our team</h1><img src="/pixel.png" width="200" height="120"><p style="color:#c8c8c8;background:#fff">Low contrast text that is hard to read for many people.</p></main></body></html>`,

  // Planted: a link to a page that does not exist.
  "/broken": `${head("Resources")}<body>${nav}<main><h1>Resources</h1><p><a href="/this-page-does-not-exist">Download our brochure</a></p></main></body></html>`,

  // Planted: a JavaScript error on load.
  // Round 11 (Lucky A11): typos no list of common misspellings has, in ordinary sentences.
  "/typos": `${head("Our services")}<body>${nav}<main><h1>Our services</h1><p>We build websites and mobile apps for small businesses across India. Our servies cover design, development, hosting and support.</p><p>Every project gets a dedicated team, a clear plan and weekly updates. We test each release on phones, tablets and computers before it goes live, so the quailty stays high.</p><p>Our webistes load fast, work with screen readers and rank well in search engines. Support is availble by phone and email from nine to six, Monday to Saturday.</p></main></body></html>`,
  // Round 11: a page the server cannot build (HTTP 500), and a page whose own data call fails with HTTP 500.
  "/server-error": `${head("Order status")}<body>${nav}<main><h1>Something went wrong</h1><p>Internal Server Error</p></main></body></html>`,
  "/stats": `${head("Our numbers")}<body>${nav}<main><h1>Our numbers</h1><p>Projects delivered this year: <span id="n">loading…</span></p></main><script>fetch("/api/stats").then(function (r) { return r.json(); }).then(function (d) { document.getElementById("n").textContent = d.projects; }).catch(function () {});</script></body></html>`,
  // Round 11: a banner that arrives after the page has drawn and pushes everything down (a real layout jump).
  "/jumpy": `${head("Latest news")}<body>${nav}<div id="promo"></div><main><h1>Latest news</h1>${Array.from({ length: 12 }, (_, i) => `<p>News item ${i + 1}: we opened a new office and hired more developers this month.</p>`).join("")}</main><script>setTimeout(function () { var d = document.getElementById("promo"); d.style.height = "320px"; d.style.background = "#ffe9a8"; d.textContent = "Big sale: 20% off all plans this week"; }, 700);</script></body></html>`,
  // Round 11: a huge page: a 4 MB uncompressed picture and 6,000 elements.
  "/huge": `${head("Product catalogue")}<body>${nav}<main><h1>Product catalogue</h1><img src="/huge-banner.png" width="1100" height="1100" alt="Every product we sell" style="max-width:100%;height:auto"><table>${Array.from({ length: 1000 }, (_, i) => `<tr><td>Item ${i + 1}</td><td><span>₹${(i + 1) * 10}</span></td><td><em>In stock</em></td></tr>`).join("")}</table></main></body></html>`,
  "/script-error": `${head("Calculator")}<body>${nav}<main><h1>Calculator</h1><p>Enter a number.</p></main><script>window.addEventListener("load", function () { notDefinedAnywhere(); });</script></body></html>`,

  // Planted: form fields with no name, so what visitors type is never sent.
  "/form": `${head("Contact us")}<body>${nav}<main><h1>Contact us</h1><form method="post" action="/thanks"><label>Your name <input type="text"></label><label>Your email <input type="email"></label><label>Message <textarea></textarea></label><button type="submit">Send</button></form></main></body></html>`,

  // Planted: hidden spam links to other sites, outside any menu (an injected SEO spam block).
  "/spam": `${head("About us")}<body>${nav}<main><h1>About us</h1><p>We are a small team building software.</p><div style="position:absolute;left:-9999px">${["cheap-pills.example", "casino-win.example", "payday-loans.example", "replica-watch.example", "bet-now.example", "free-crypto.example"].map((d) => `<a href="https://${d}/">best ${d.split(".")[0]}</a>`).join(" ")}</div></main></body></html>`,

  // Planted: the main picture arrives after 3.5 s (slow Largest Contentful Paint).
  "/slow": `${head("Gallery")}<body>${nav}<main><h1 style="font-size:14px">Gallery</h1><img src="/slow-hero.png" width="900" height="500" alt="Our workshop"></main></body></html>`,

  // Planted: a countdown that starts again on every visit (false urgency).
  "/offer": `${head("Limited offer")}<body>${nav}<main><h1>Limited offer</h1><p>Offer ends in <span id="t">09:59</span></p></main><script>var s = 599; setInterval(function () { s--; document.getElementById("t").textContent = String(Math.floor(s / 60)).padStart(2, "0") + ":" + String(s % 60).padStart(2, "0"); }, 1000);</script></body></html>`,

  // Trap: an article that quotes a defacer's message. Not a defaced page.
  "/blog/security-story": `${head("How a shop recovered from an attack")}<body>${nav}<main><article><h1>How a shop recovered from an attack</h1>${Array.from({ length: 12 }, () => "<p>Small businesses are attacked every day, and most attacks are not personal. Backups, updates and strong passwords stop most of them before they start.</p>").join("")}<p>One morning the owner found the words "hacked by" a stranger on the home page. They restored a clean backup within an hour and changed every password.</p></article></main></body></html>`,

  // Trap: a dropdown menu whose links are hidden until it is opened.
  "/menu": `${head("Menu")}<body><nav><a href="/">Home</a><ul style="display:none">${["partner-one.example", "partner-two.example", "partner-three.example", "partner-four.example", "partner-five.example", "partner-six.example"].map((d) => `<li><a href="https://${d}/">${d}</a></li>`).join("")}</ul></nav><main><h1>Menu</h1><p>Our partners are listed in the menu.</p></main></body></html>`,

  // Trap: a countdown to a real end date: it keeps counting down between visits.
  "/real-sale": `${head("Sale")}<body>${nav}<main><h1>Sale</h1><p>Sale ends in <span id="t">--:--</span></p></main><script>var end = Math.ceil(Date.now() / 3600000) * 3600000 + 3600000; function tick() { var s = Math.max(0, Math.round((end - Date.now()) / 1000)); document.getElementById("t").textContent = String(Math.floor(s / 3600)) + ":" + String(Math.floor(s % 3600 / 60)).padStart(2, "0") + ":" + String(s % 60).padStart(2, "0"); } tick(); setInterval(tick, 1000);</script></body></html>`,

  // Trap: a label cut with "…" on purpose.
  "/ellipsis": `${head("Articles")}<body>${nav}<main><h1>Articles</h1><a href="/" style="display:inline-block;width:120px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis">A very long article title that is shortened on purpose</a></main></body></html>`,

  // Trap: a bar that stays at the bottom of the screen; the page text scrolls under it by design.
  "/sticky-bar": `${head("Help centre", `<style>.help{position:fixed;left:0;right:0;bottom:0;background:#fff;border-top:1px solid #ccc;padding:12px;font-size:16px}</style>`)}<body>${nav}<main><h1>Help centre</h1>${Array.from({ length: 25 }, (_, i) => `<p>Answer ${i + 1}: most questions about orders, delivery and returns are answered here in plain words.</p>`).join("")}</main><div class="help">Need more help? Chat with us.</div></body></html>`,

  // Round 8 bug: the site's own Content-Security-Policy blocks its inline script (Lucky saw this in
  // Chrome's Console: "(index):276"). The card must show the message, the line and the hash.
  "/csp-inline": `${head("Order tracking")}<body>${nav}<main><h1>Order tracking</h1><p id="track">Loading your orders...</p></main>
<script>document.getElementById("track").textContent = "No orders yet.";</script></body></html>`,

  // Trap: a strict Content-Security-Policy. The tool's own checks must not cause violations here.
  "/strict-csp": `${head("Secure page")}<body>${nav}<main><h1>Secure page</h1><p>This page allows only its own files.</p></main></body></html>`,

  // Trap: a honeypot field (hidden from people, for bots) and a disabled field, in a form sent with names.
  "/honeypot": `${head("Newsletter")}<body>${nav}<main><h1>Newsletter</h1><form method="post" action="/thanks"><label>Email <input type="email" name="email"></label><input type="text" style="display:none" tabindex="-1" autocomplete="off"><input type="text" disabled value="India"><button type="submit">Subscribe</button></form></main></body></html>`,
  // Trap: ?contact=chat style. The chat panel opens on top of the contact form on purpose. The
  // "I agree" box behind it is fine once the panel is closed: not a covered box.
  "/contact-chat": `${head("Contact", `<style>.chat-panel{position:fixed;left:0;right:0;bottom:0;height:88vh;background:#fff;border-top:2px solid #36c;box-shadow:0 -4px 20px #0003;z-index:50;padding:12px}.chat-panel[hidden]{display:none}</style>`)}<body>${nav}<main><h1>Contact us</h1><form method="post" action="/thanks"><label>Name <input type="text" name="name"></label><label>Email <input type="email" name="email"></label><label><input type="checkbox" name="agree"> I agree to the Privacy Policy</label><button type="submit">Send</button></form></main><div class="chat-panel" id="chat"><button type="button" aria-label="Close chat" onclick="document.getElementById('chat').hidden=true">×</button><p>Hi! How can we help you today?</p></div></body></html>`,

  // Trap: article text that says "accept the privacy policy" and a "Continue reading" button. Not a consent screen.
  // Another site (a "Sign in with..." page): full of problems, and never to be tested.
  "/outside": `<!doctype html><html><head></head><body><h1>Sign in</h1><form><input type="text"><input type="password"></form><img src="/pixel.png"><script>throw new Error("outside site error")</script></body></html>`,
  "/insights/hiring-guide": `${head("Hiring guide", `<style>header{position:sticky;top:0;background:#fff;border-bottom:1px solid #ddd;padding:8px}</style>`)}<body><header>${nav}</header><main><article><h1>A hiring guide for small teams</h1>${Array.from({ length: 8 }, () => "<p>Good hiring starts with a clear job description, a fair interview and a quick answer to every candidate.</p>").join("")}<p>Before you continue, please make sure candidates accept the privacy policy and the terms of your job portal, so their data is handled lawfully.</p><button type="button">Continue reading</button></article></main></body></html>`,

  // Known good (round 6, 1 of 7): on a phone the desktop menu is hidden and a drawer slides in when
  // the menu button is pressed. Its items are written in capitals ("WORK", not "Work").
  "/phone-menu": `${head("Our work", `<style>.top{display:flex;justify-content:space-between;align-items:center;padding:10px;border-bottom:1px solid #ddd}.desk a{margin-left:14px}.menu-toggle{display:none;font-size:22px;width:44px;height:44px}.mobile-menu{position:fixed;top:0;right:0;width:75vw;height:100vh;background:#fff;box-shadow:-4px 0 16px #0003;transform:translateX(100%);visibility:hidden;transition:transform .45s ease,visibility 0s .45s;z-index:20;padding:60px 20px;box-sizing:border-box}.mobile-menu.open{transform:none;visibility:visible;transition:transform .45s ease}.mobile-menu a{display:block;padding:12px 0;font-size:18px}@media(max-width:700px){.desk{display:none}.menu-toggle{display:block}}</style>`)}<body><header class="top"><a href="/">Known-bug site</a><nav class="desk"><a href="/work">Work</a><a href="/about">About</a><a href="/blog/security-story">Blog</a></nav><button type="button" class="menu-toggle" aria-label="Open menu" aria-controls="mobile-menu" aria-expanded="false">&#9776;</button></header><div id="mobile-menu" class="mobile-menu" aria-hidden="true"><nav aria-label="Phone menu"><a href="/work">WORK</a><a href="/about">ABOUT</a><a href="/blog/security-story">BLOG</a></nav></div><main><h1>Phone menu</h1><p>On a phone the menu hides behind a button and slides in from the side.</p></main><script>var b = document.querySelector(".menu-toggle"), m = document.getElementById("mobile-menu"); b.addEventListener("click", function () { var open = !m.classList.contains("open"); m.classList.toggle("open", open); b.setAttribute("aria-expanded", String(open)); m.setAttribute("aria-hidden", String(!open)); });</script></body></html>`,
  "/work": `${head("Work")}<body>${nav}<main><h1>Our work</h1><p>Websites, apps and testing for small and large teams.</p></main></body></html>`,
  "/about": `${head("About")}<body>${nav}<main><h1>About the team</h1><p>A small team in India that builds and tests software.</p></main></body></html>`,

  // Known good (2 of 7): the contact form loads 2.5 s after the page, and a honeypot field for bots
  // comes first. The form works and has a spam filter.
  "/late-form": `${head("Contact us", FORM_CSS)}<body>${nav}<main><h1>Contact us</h1><p>Tell us about your project and we will get back to you within one working day.</p><div id="slot">Loading the form…</div></main><script>${FORM_JS("/api/enquiry")} setTimeout(function () { document.getElementById("slot").innerHTML = ${JSON.stringify(FORM_HTML)}; wire(document.querySelector("form")); }, 2500);</script></body></html>`,

  // Known good (3 of 7): a spam filter that blocks throw-away text and made-up (example.com)
  // addresses. Blocked fake text is a pass; a realistic enquiry it blocks is "Could not test".
  "/spam-form": `${head("Send us a message", FORM_CSS)}<body>${nav}<main><h1>Send us a message</h1><p>We read every message ourselves.</p>${FORM_HTML.replace("/api/enquiry", "/api/enquiry-strict")}</main><script>${FORM_JS("/api/enquiry-strict")} wire(document.querySelector("form"));</script></body></html>`,

  // Known good (4 of 7): "Book a meeting" opens a panel on the same page, with date and time.
  "/book": `${head("Talk to us", `<style>#panel{border:1px solid #ccc;border-radius:8px;padding:12px;margin-top:12px;max-width:420px}#panel label{display:block;margin:8px 0}</style>`)}<body>${nav}<main><h1>Talk to our team</h1><p>Our team answers questions about projects, prices and support.</p><button type="button" id="book">Book a meeting</button><div id="panel" role="dialog" aria-label="Meeting panel" hidden><h2>Your meeting</h2><label>Date <input type="date" name="date"></label><label>Time <select name="time"><option>10:00</option><option>11:30</option><option>15:00</option></select></label><button type="button">Confirm</button></div></main><script>document.getElementById("book").addEventListener("click", function () { document.getElementById("panel").hidden = false; });</script></body></html>`,

  // Known good (5 of 7): two carousels (Swiper and Slick style). Their slides sit off the side of a
  // phone screen inside a clipped box; the page itself does not scroll sideways.
  "/carousel": `${head("Our projects", `<style>.swiper,.slick-list{overflow:hidden;width:100%}.swiper-wrapper{display:flex;transition:transform .5s}.swiper-slide{flex:0 0 100%;height:160px;display:flex;align-items:center;justify-content:center;font-size:18px;background:#eef;box-sizing:border-box}.slick-track{display:flex;width:500%}.slick-slide{width:20%;padding:16px;box-sizing:border-box;background:#efe}</style>`)}<body>${nav}<main><h1>Our projects</h1><div class="swiper"><div class="swiper-wrapper">${[1, 2, 3, 4, 5].map((n) => `<div class="swiper-slide">Project ${n}: a shop that sells online</div>`).join("")}</div></div><div class="slick-slider"><div class="slick-list"><div class="slick-track">${[1, 2, 3, 4, 5].map((n) => `<div class="slick-slide">Client story ${n}</div>`).join("")}</div></div></div></main><script>var i = 0, w = document.querySelector(".swiper-wrapper"); setInterval(function () { i = (i + 1) % 5; w.style.transform = "translateX(" + (-100 * i) + "%)"; }, 3000);</script></body></html>`,

  // Known good (6 of 7): the privacy notice. It opens at once in a browser, but a direct request
  // (no browser) waits 20 s, like a server that is slow for bots or under a firewall's check.
  "/privacy-notice": `${head("Privacy notice")}<body>${nav}<main><h1>Privacy notice</h1>${DPDP_NOTICE}</main></body></html>`,

  // Known good (7 of 7): slow only when the server is busy (many requests at once), fast alone; and a
  // block that appears only when the page is scrolled (a layout jump the visitor's first load never has).
  "/busy": `${head("Busy page")}<body>${nav}<div id="lazy"></div><main><h1 style="font-size:14px">Busy page</h1><img src="/busy-hero.png" width="900" height="500" alt="The team at work" style="max-width:100%;height:auto">${Array.from({ length: 20 }, (_, i) => `<p>Paragraph ${i + 1}: this page is fast when the server is quiet.</p>`).join("")}</main><script>window.addEventListener("scroll", function once() { window.removeEventListener("scroll", once); var d = document.getElementById("lazy"); d.style.height = "420px"; d.style.background = "#fde"; d.textContent = "An offer loaded while you scrolled"; }, { passive: true });</script></body></html>`,

  // Round 9 trap (Lucky: "Automating an undefined lifecycle stage" is a heading, not a bug): the
  // words undefined and NaN inside sentences.
  "/lifecycle": `${head("Lifecycle stages")}<body>${nav}<main><h1>Automating an undefined lifecycle stage</h1><p>When a new lead has no stage yet, the CRM treats it as undefined and asks its owner to choose one within a day.</p><p>Reports never show NaN or empty numbers: a stage with no leads counts as zero.</p></main></body></html>`,

  // Round 9 planted bug: prices and a name that failed to load show the raw value (a whole element
  // that says "₹NaN", "$NaN" and "undefined undefined").
  "/pricing": `${head("Pricing")}<body>${nav}<main><h1>Pricing</h1><p>Welcome back, <span class="user-name">undefined undefined</span></p><div class="plan"><h2>Starter</h2><p class="price">₹NaN</p><p>per month</p></div><div class="plan"><h2>Team</h2><p class="price">$NaN</p><p>per month</p></div></main></body></html>`,

  // Round 9 planted bug (Lucky: "Connecting to https://snofje0za8n8.cloud.run/events?cee=no violates the
  // Content Security Policy directive connect-src"): the page's own CSP blocks a tracking call. The
  // address ends in .invalid, and the browser blocks it before it leaves anyway.
  "/csp-connect": `${head("Our clients")}<body>${nav}<main><h1>Our clients</h1><p>We have built software for teams in 12 countries.</p></main><script>fetch("https://snofje0za8n8.cloud.run.invalid/events?cee=no", { method: "POST", body: "{}" }).catch(function () {});</script></body></html>`,

  // Round 9 trap (Lucky: "the site has Services and Demo Panel, but the task lists only Work, Products,
  // About, Careers and Insights"): the main menu has a dropdown (Services) and a Demo Panel link; the
  // footer has other links. The menu must be read from the header, dropdown included.
  // Round 10 (Lucky: "Chrome's Console shows 5 errors ... the tool says no errors"): a tag that loads
  // only after the cookie banner is accepted, and only for a browser that does not say it is
  // automated (as ad SDKs do). Its call is blocked by the page's own connect-src.
  "/consent-tags": `${head("Our services", `<style>#cb{position:fixed;left:0;right:0;bottom:0;background:#123;color:#fff;padding:12px;display:flex;gap:12px;align-items:center;z-index:30}#cb[hidden]{display:none}</style>`)}<body>${nav}<main><h1>Our services</h1><p>Websites, apps and CRMs for growing teams.</p></main><div id="cb" role="dialog" aria-label="Cookie consent" hidden><p>We use cookies to measure visits and show relevant ads.</p><button type="button" id="cb-accept">Accept</button><button type="button" id="cb-reject">Reject</button></div><script>var ok = document.cookie.indexOf("kb_consent=yes") >= 0; if (!ok && document.cookie.indexOf("kb_consent=no") < 0) document.getElementById("cb").hidden = false; document.getElementById("cb-accept").onclick = function () { document.cookie = "kb_consent=yes; path=/"; document.getElementById("cb").hidden = true; }; document.getElementById("cb-reject").onclick = function () { document.cookie = "kb_consent=no; path=/"; document.getElementById("cb").hidden = true; }; if (ok && !navigator.webdriver) fetch("https://snofje0za8n8.cloud.run.invalid/collect?ev=page_view", { method: "POST", body: "{}", keepalive: true }).catch(function () {});</script></body></html>`,
  "/nav-dropdown": `${head("GLV demo company", `<style>.site-head{display:flex;justify-content:space-between;align-items:center;padding:10px;border-bottom:1px solid #ddd}.menu{list-style:none;display:flex;gap:16px;margin:0;padding:0}.menu>li{position:relative}.sub{display:none;position:absolute;top:100%;left:0;list-style:none;margin:0;padding:8px;background:#fff;border:1px solid #ccc;min-width:160px;z-index:5}.sub a{display:block;padding:6px 0}.has-sub:hover .sub,.has-sub:focus-within .sub,.has-sub.open .sub{display:block}.has-sub button{font:inherit;background:none;border:0;cursor:pointer;padding:0}footer{margin-top:40px;border-top:1px solid #ddd;padding:10px}</style>`)}<body><header class="site-head"><a href="/">GLV demo</a><nav aria-label="Main"><ul class="menu"><li class="has-sub"><button type="button" aria-expanded="false" aria-haspopup="true">Services ▾</button><ul class="sub"><li><a href="/work">Web apps</a></li><li><a href="/about">CRM building</a></li></ul></li><li><a href="/demo-panel">Demo Panel</a></li><li><a href="/work">Work</a></li><li><a href="/about">About</a></li></ul></nav></header><main><h1>Software for growing teams</h1><p>We build websites, apps and CRMs, and test them.</p></main><footer><nav aria-label="Footer"><a href="/work">Products</a> · <a href="/about">Careers</a> · <a href="/blog/security-story">Insights</a></nav></footer><script>var hs = document.querySelector(".has-sub"), hb = hs.querySelector("button"); hb.addEventListener("click", function () { var open = !hs.classList.contains("open"); hs.classList.toggle("open", open); hb.setAttribute("aria-expanded", String(open)); });</script></body></html>`,
  "/demo-panel": `${head("Demo panel")}<body>${nav}<main><h1>Demo panel</h1><p>Try our demos: a shop, a CRM and a booking app.</p></main></body></html>`,

  // Round 9 trap (Lucky: "Book a meeting is a 2-step wizard, 1 Contact then 2 Schedule, with Google
  // Meet, Zoom or Calendly, name, email with a Verify button, phone, and a Choose a time button"):
  // the wizard opening is a pass; the test stops before confirming.
  "/book-wizard": `${head("Book a consultation", `<style>#wiz{border:1px solid #ccc;border-radius:8px;padding:12px;margin-top:12px;max-width:460px}#wiz label{display:block;margin:8px 0}.steps{display:flex;gap:8px;list-style:none;padding:0}.steps .on{font-weight:bold}</style>`)}<body>${nav}<main><h1>Book a consultation</h1><p>Pick a time to talk to our team about your project.</p><button type="button" id="open-book">Book a meeting</button><div id="wiz" role="dialog" aria-label="Book a meeting" hidden><ol class="steps"><li class="on">1 Contact</li><li aria-hidden="true">→</li><li>2 Schedule</li></ol><form id="step1"><fieldset><legend>Meet on</legend><label><input type="radio" name="via" value="meet" checked> Google Meet</label><label><input type="radio" name="via" value="zoom"> Zoom</label><label><input type="radio" name="via" value="calendly"> Calendly</label></fieldset><label>Name <input type="text" name="name" required></label><label>Email <input type="email" name="email" required></label><button type="button" id="verify-email">Verify</button><p id="vmsg" role="status"></p><label>Phone <input type="tel" name="phone" required></label><button type="submit">Choose a time</button></form><div id="step2" hidden><h2>Choose a time</h2><label>Date <input type="date" name="date"></label><label>Time <select name="time"><option>10:00</option><option>15:00</option></select></label><button type="button">Confirm booking</button></div></div></main><script>var verified = false; document.getElementById("open-book").addEventListener("click", function () { document.getElementById("wiz").hidden = false; }); document.getElementById("verify-email").addEventListener("click", function () { document.getElementById("vmsg").textContent = "We sent a 6-digit code to your email."; }); document.getElementById("step1").addEventListener("submit", function (e) { e.preventDefault(); if (!verified) { document.getElementById("vmsg").textContent = "Please verify your email first."; return; } document.getElementById("step2").hidden = false; });</script></body></html>`,

  // Round 9 trap (Lucky: "Handle the email Verify button, or report Could not test (email verification
  // needed)"): the Send button stays off until the email is verified with a code from the inbox.
  "/verify-form": `${head("Start a project", FORM_CSS)}<body>${nav}<main><h1>Start a project</h1><p>Verify your email, then tell us about your project.</p><form class="contact-form" id="vf"><label>Your name <input type="text" name="fullname" required></label><label>Email address <input type="email" name="email" required></label><button type="button" id="verify">Verify</button><p id="vmsg" role="status"></p><label>How can we help? <textarea name="message" required minlength="20"></textarea></label><button type="submit" disabled>Send message</button><p class="form-note"></p></form></main><script>document.getElementById("verify").addEventListener("click", function () { document.getElementById("vmsg").textContent = "We sent a 6-digit code to your email. Type it here to continue."; }); document.getElementById("vf").addEventListener("submit", function (e) { e.preventDefault(); });</script></body></html>`,
  // Round 12: the demo gallery's pages (see gallery-site.ts).
  ...galleryPages(head, nav),
};

/** Round 7: the test account of the small signed-in app (/app/...), for the wrong-password test. */
export const APP_USER = { email: "staff@known-bug.test", password: "Known-Bug-2026!" };

/*
 * Round 7 (Lucky): a small app behind a sign-in. The sign-in sends with JavaScript, and a wrong
 * password shows only a short message that disappears after 2 seconds (a toast). The signed-in
 * pages say who is signed in and have a sign-out link; /app/home has a planted bug (an image with
 * no alt text), so the history can be checked after a failed sign-in.
 */
const APP_LOGIN = `${head("Sign in")}<body><main><h1>Sign in to the team app</h1><form id="f"><label>Email <input type="email" name="email" autocomplete="username"></label><label>Password <input type="password" name="password" autocomplete="current-password"></label><button type="submit">Sign in</button></form><div id="toasts"></div></main><script>
document.getElementById("f").addEventListener("submit", function (e) {
  e.preventDefault();
  fetch("/app/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: this.email.value, password: this.password.value }) })
    .then(function (r) {
      if (r.ok) { location.href = "/app/home"; return; }
      var t = document.createElement("div"); t.className = "toast"; t.setAttribute("role", "alert"); t.textContent = "Email or password is incorrect.";
      document.getElementById("toasts").appendChild(t); setTimeout(function () { t.remove(); }, 2000);
    });
});
</script></body></html>`;
const appPage = (title: string, body: string) => `${head(title)}<body><header><a href="/app/home">Dashboard</a> · <a href="/app/reports">Reports</a> · <span>Signed in as ${APP_USER.email}</span> · <a href="/app/logout">Sign out</a></header><main><h1>${title}</h1>${body}</main></body></html>`;
const APP_PAGES: Record<string, string> = {
  "/app/home": appPage("Dashboard", `<p>Five tasks are waiting for you today.</p><img src="/pixel.png" width="120" height="60">`),
  "/app/reports": appPage("Reports", "<p>Attendance this month: 96%.</p>"),
};

/** A 1x1 PNG. */
const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

/**
 * A detailed picture (random coloured noise), so the browser counts it as the main content: Chrome
 * leaves near-empty pictures (a stretched 1x1 pixel) out of Largest Contentful Paint.
 */
function noisePng(w: number, h: number, incompressible = false): Buffer {
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) >>> 16) & 255;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  // Round 11: the huge page's picture needs real random bytes (the simple noise above compresses to little).
  if (incompressible) randomFillSync(raw);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    if (!incompressible) for (let x = 0; x < w * 3; x++) raw[y * (w * 3 + 1) + 1 + x] = rnd();
  }
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
const HERO = noisePng(300, 170);
let HUGE: Buffer | null = null;
/** Round 11: a 1100 x 1100 picture of noise (it does not compress): about 3.6 MB. Made on first use. */
const hugeBanner = () => (HUGE ??= noisePng(1100, 1100, true));

/** The spam filter of the two contact forms. The strict one also refuses made-up (example.com) addresses. Pure, for tests. */
export function spamFilter(body: URLSearchParams, strict: boolean): string | null {
  const name = body.get("fullname") ?? "";
  const message = body.get("message") ?? "";
  if (body.get("your_name_hp")) return "Your message was flagged as spam and was not sent.";
  if (/testing purpose|\btest(ing)?\b/i.test(message) || /^test$/i.test(name.trim())) return "Your message was flagged as spam and was not sent.";
  if (strict && /@example\.(com|org|net)$/i.test((body.get("email") ?? "").trim())) return "Your message was flagged as spam: please use your real email address.";
  if (!name.trim() || !/@/.test(body.get("email") ?? "") || message.trim().length < 20) return "Please fill in your name, email and a message of at least 20 characters.";
  return null;
}

/** Starts the known-bug site on a free local port. */
export async function startKnownBugSite(port = 0): Promise<{ server: Server; url: string; close: () => Promise<void> }> {
  // Requests in the last 1.5 s: more than 8 means the site is busy (the /busy page gets slow).
  let recent: number[] = [];
  let heroServed = false;
  const server = createServer((req, res) => {
    const path = (req.url ?? "/").split("?")[0];
    const now = Date.now();
    recent = recent.filter((t) => now - t < 1500);
    recent.push(now);
    if (path === "/busy-hero.png") {
      // Busy: many requests at once, or the first visit (made while the test loads many pages at once).
      const busy = recent.length > 8 || !heroServed;
      heroServed = true;
      setTimeout(() => res.writeHead(200, { "content-type": "image/png", "cache-control": "no-store" }).end(HERO), busy ? 4000 : 0);
      return;
    }
    // The privacy notice: at once for a browser opening it, 20 s for a direct request.
    if (path === "/privacy-notice" && req.headers["sec-fetch-mode"] !== "navigate") {
      const t = setTimeout(() => res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(PAGES[path]), 20_000);
      res.on("close", () => clearTimeout(t));
      return;
    }
    if ((path === "/api/enquiry" || path === "/api/enquiry-strict") && req.method === "POST") {
      let raw = "";
      req.on("data", (c: Buffer) => (raw += c.toString("utf8").slice(0, 10_000)));
      req.on("end", () => {
        const refused = spamFilter(new URLSearchParams(raw), path === "/api/enquiry-strict");
        res.writeHead(refused ? 422 : 200, { "content-type": "application/json" }).end(JSON.stringify(refused ? { error: refused } : { ok: true }));
      });
      return;
    }
    if (path === "/pixel.png") return void res.writeHead(200, { "content-type": "image/png" }).end(PIXEL);
    if (path === "/assets/style.css") return void res.writeHead(200, { "content-type": "text/css" }).end("body{font-family:system-ui,sans-serif;line-height:1.5}");
    if (toolApi(path, req, res)) return;
    if (shopApi(path, req, res)) return;
    {
      const shop = shopPage(path, req);
      if (shop) return void res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(shop);
    }
    if (TOOL_PAGES[path]) return void res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(TOOL_PAGES[path]);
    // Round 7: Cloudflare's own files answer 403 to a test browser (the bot check).
    if (path.startsWith("/cdn-cgi/")) return void res.writeHead(403, { "content-type": "text/plain" }).end("Forbidden");
    // Round 7: the small signed-in app.
    if (path === "/app/api/login" && req.method === "POST") {
      let raw = "";
      req.on("data", (c: Buffer) => (raw += c.toString("utf8").slice(0, 4000)));
      req.on("end", () => {
        let body: { email?: string; password?: string } = {};
        try {
          body = JSON.parse(raw);
        } catch {
          /* empty */
        }
        if (body.email === APP_USER.email && body.password === APP_USER.password) return void res.writeHead(200, { "content-type": "application/json", "set-cookie": "kb_sid=signed-in; Path=/app; HttpOnly; SameSite=Lax" }).end('{"ok":true}');
        res.writeHead(401, { "content-type": "application/json" }).end('{"error":"Email or password is incorrect."}');
      });
      return;
    }
    if (path === "/app/login") return void res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(APP_LOGIN);
    if (path === "/app/logout") return void res.writeHead(302, { location: "/app/login", "set-cookie": "kb_sid=; Path=/app; Max-Age=0" }).end();
    if (path === "/app" || path === "/app/" || APP_PAGES[path]) {
      if (!/(^|;\s*)kb_sid=signed-in/.test(req.headers.cookie ?? "")) return void res.writeHead(302, { location: "/app/login" }).end();
      return void res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(APP_PAGES[path] ?? APP_PAGES["/app/home"]);
    }
    if (path === "/huge-banner.png") return void res.writeHead(200, { "content-type": "image/png", "cache-control": "no-store" }).end(hugeBanner());
    if (path === "/api/stats") return void res.writeHead(500, { "content-type": "application/json" }).end('{"error":"Internal Server Error"}');
    if (path === "/server-error") return void res.writeHead(500, { "content-type": "text/html; charset=utf-8" }).end(PAGES[path]);
    if (path === "/slow-hero.png") {
      setTimeout(() => res.writeHead(200, { "content-type": "image/png", "cache-control": "no-store" }).end(HERO), 3500);
      return;
    }
    // A link that sends the browser to another site (here "localhost" instead of 127.0.0.1).
    if (path === "/sign-in-with") return void res.writeHead(302, { location: `http://localhost:${(server.address() as AddressInfo).port}/outside` }).end();
    if (path === "/robots.txt") return void res.writeHead(200, { "content-type": "text/plain" }).end("User-agent: *\nAllow: /\n");
    // Round 12: the two search answers (the words typed are in the address).
    if (galleryApi(path, new URL(req.url ?? "/", "http://x").searchParams, res, (title, body) => `${head(title)}<body>${nav}${body}</body></html>`)) return;
    const page = PAGES[path];
    if (!page) return void res.writeHead(404, { "content-type": "text/html" }).end(`${head("Page not found")}<body>${nav}<h1>Page not found</h1><a href="/">Home</a></body></html>`);
    const headers: Record<string, string> = { "content-type": "text/html; charset=utf-8" };
    if (path === "/strict-csp") headers["content-security-policy"] = "default-src 'self'; style-src 'self'; script-src 'self'";
    if (path === "/csp-inline") headers["content-security-policy"] = "script-src 'self'";
    if (path === "/csp-connect") headers["content-security-policy"] = "default-src 'self'; script-src 'self' 'unsafe-inline'; connect-src 'self'";
    if (path === "/consent-tags") headers["content-security-policy"] = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'";
    if (path === "/") headers["set-cookie"] = "__cf_bm=known-bug-test-cloudflare; Path=/";
    res.writeHead(200, headers).end(page);
  });
  await new Promise<void>((ok) => server.listen(port, "127.0.0.1", ok));
  const addr = server.address();
  const p = typeof addr === "object" && addr ? addr.port : port;
  return { server, url: `http://127.0.0.1:${p}/`, close: () => new Promise((ok) => server.close(() => ok())) };
}
