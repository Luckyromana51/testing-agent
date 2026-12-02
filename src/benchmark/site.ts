import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { crc32, deflateSync } from "node:zlib";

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
const LINKS = ["/sticky-bar", "/terms", "/overlap", "/labels", "/images", "/broken", "/script-error", "/form", "/spam", "/slow", "/offer", "/blog/security-story", "/menu", "/real-sale", "/ellipsis", "/strict-csp", "/honeypot", "/contact-chat", "/insights/hiring-guide", "/sign-in-with"];
const policy = Array.from({ length: 30 }, (_, i) => `<p>Clause ${i + 1}. You agree to use the service fairly and to keep your account details private. We may update these terms and will tell you when we do.</p>`).join("");

/** The pages, by path. Planted bugs and traps are listed in benchmark/index.ts. */
export const PAGES: Record<string, string> = {
  "/": `${head("Known-bug test site")}<body>${nav}<main><h1>Known-bug test site</h1><p>Every page below has one planted bug or one trap.</p><ul>${LINKS.map((l) => `<li><a href="${l}">${l}</a></li>`).join("")}</ul></main></body></html>`,

  // Planted: on a phone, a fixed bottom bar covers the "I agree" tick box.
  "/terms": `${head("Terms of service", `<style>.bar{position:fixed;left:0;right:0;bottom:0;height:120px;background:#123;color:#fff;padding:10px;z-index:10}main{padding-bottom:0}@media(min-width:700px){.bar{display:none}}</style>`)}<body>${nav}<main><h1>Terms of service</h1><p>Please read and accept the terms and conditions before you continue.</p>${policy}<label style="display:block;margin:0 0 30px"><input type="checkbox" name="agree"> I agree to the Terms &amp; Conditions</label></main><div class="bar">Questions? Call us any time.</div></body></html>`,

  // Planted: a heading drawn on top of a paragraph.
  "/overlap": `${head("Overlapping text")}<body>${nav}<main style="position:relative"><h1>Our services</h1><div style="position:relative;height:40px"><h2 style="position:absolute;top:0;left:0;margin:0;font-size:20px">Fast delivery to every city</h2><p style="position:absolute;top:4px;left:0;margin:0;font-size:18px">We ship every order within one working day of payment.</p></div></main></body></html>`,

  // Planted: a button label cut off by its own box, with no "…".
  "/labels": `${head("Cut-off labels")}<body>${nav}<main><h1>Plans</h1><button style="width:70px;height:22px;overflow:hidden;white-space:nowrap;font-size:16px">Start your free trial today</button></main></body></html>`,

  // Planted: a meaningful image with no alt text, and text with too little contrast.
  "/images": `${head("Our team")}<body>${nav}<main><h1>Our team</h1><img src="/pixel.png" width="200" height="120"><p style="color:#c8c8c8;background:#fff">Low contrast text that is hard to read for many people.</p></main></body></html>`,

  // Planted: a link to a page that does not exist.
  "/broken": `${head("Resources")}<body>${nav}<main><h1>Resources</h1><p><a href="/this-page-does-not-exist">Download our brochure</a></p></main></body></html>`,

  // Planted: a JavaScript error on load.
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
};

/** A 1x1 PNG. */
const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

/**
 * A detailed picture (random coloured noise), so the browser counts it as the main content: Chrome
 * leaves near-empty pictures (a stretched 1x1 pixel) out of Largest Contentful Paint.
 */
function noisePng(w: number, h: number): Buffer {
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) >>> 16) & 255;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w * 3; x++) raw[y * (w * 3 + 1) + 1 + x] = rnd();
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

/** Starts the known-bug site on a free local port. */
export async function startKnownBugSite(port = 0): Promise<{ server: Server; url: string; close: () => Promise<void> }> {
  const server = createServer((req, res) => {
    const path = (req.url ?? "/").split("?")[0];
    if (path === "/pixel.png") return void res.writeHead(200, { "content-type": "image/png" }).end(PIXEL);
    if (path === "/slow-hero.png") {
      setTimeout(() => res.writeHead(200, { "content-type": "image/png", "cache-control": "no-store" }).end(HERO), 3500);
      return;
    }
    // A link that sends the browser to another site (here "localhost" instead of 127.0.0.1).
    if (path === "/sign-in-with") return void res.writeHead(302, { location: `http://localhost:${(server.address() as AddressInfo).port}/outside` }).end();
    if (path === "/robots.txt") return void res.writeHead(200, { "content-type": "text/plain" }).end("User-agent: *\nAllow: /\n");
    const page = PAGES[path];
    if (!page) return void res.writeHead(404, { "content-type": "text/html" }).end(`${head("Page not found")}<body>${nav}<h1>Page not found</h1><a href="/">Home</a></body></html>`);
    const headers: Record<string, string> = { "content-type": "text/html; charset=utf-8" };
    if (path === "/strict-csp") headers["content-security-policy"] = "default-src 'self'; style-src 'self'; script-src 'self'";
    res.writeHead(200, headers).end(page);
  });
  await new Promise<void>((ok) => server.listen(port, "127.0.0.1", ok));
  const addr = server.address();
  const p = typeof addr === "object" && addr ? addr.port : port;
  return { server, url: `http://127.0.0.1:${p}/`, close: () => new Promise((ok) => server.close(() => ok())) };
}
