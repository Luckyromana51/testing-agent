import type { Page } from "playwright";
import { readOnly } from "./guard.js";

/*
 * Pop-ups (Lucky, December 2026). A page can open with a dialog, a chat panel or a cookie notice on
 * top, sometimes on purpose (/contact?contact=chat opens the chat panel). What is behind an open
 * pop-up is meant to be covered, so a check never reports it as "covered": it checks inside the
 * pop-up, and checks the page behind it only after the pop-up has been closed the way a person
 * would close it (Escape, or its close button).
 */

/**
 * In-page function: the pop-ups open now. A dialog (role=dialog, role=alertdialog, aria-modal,
 * an open <dialog>), a fixed layer with a close button that covers a good part of the screen, a
 * chat panel, or a cookie notice. Returns the elements, outermost first.
 */
export const POPUPS_JS = `function () {
  var CLOSE = /^(×|✕|✖|╳|x|close|close chat|close dialog|close window|dismiss|no,? thanks|not now|maybe later|later|skip|minimi[sz]e|hide)$/i;
  var CHAT = /\\b(chat|messenger|live ?chat|tawk|intercom|crisp|zendesk|livechat|drift|tidio|freshchat|hubspot-messages|whatsapp)\\b/i;
  function seen(el) {
    if (!el || !el.getBoundingClientRect) return false;
    if (el.checkVisibility && !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    var r = el.getBoundingClientRect();
    return r.width > 20 && r.height > 20 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
  }
  function closer(el) {
    var bs = el.querySelectorAll("button, [role=button], a, [aria-label], [title], [class*=close], [class*=Close]");
    for (var i = 0; i < bs.length && i < 200; i++) {
      var b = bs[i];
      // A link to another page ("X" for a social profile) is not a close button.
      if (b.tagName === "A" && b.getAttribute("href") && !/^(#|javascript:)/i.test(b.getAttribute("href"))) continue;
      var aria = b.getAttribute("aria-label") || b.getAttribute("title") || "";
      var label = (aria || b.innerText || "").replace(/\\s+/g, " ").trim();
      if (CLOSE.test(label) || /\\b(close|dismiss)\\b/i.test(aria) || /(^|[-_ ])(close|dismiss)([-_ ]|$)/i.test(String(b.className && b.className.baseVal !== undefined ? b.className.baseVal : b.className))) return b;
    }
    return null;
  }
  var out = [];
  function add(el) {
    for (var i = 0; i < out.length; i++) if (out[i] === el || out[i].contains(el)) return;
    out = out.filter(function (o) { return !el.contains(o); });
    out.push(el);
  }
  var dialogs = document.querySelectorAll("dialog[open], [role=dialog], [role=alertdialog], [aria-modal=true]");
  for (var i = 0; i < dialogs.length; i++) if (seen(dialogs[i])) add(dialogs[i]);
  var all = document.body ? document.body.getElementsByTagName("*") : [];
  var area = innerWidth * innerHeight;
  for (var j = 0; j < all.length && j < 8000; j++) {
    var el = all[j];
    var cs = getComputedStyle(el);
    if (cs.position !== "fixed") continue;
    if (!seen(el)) continue;
    var r = el.getBoundingClientRect();
    var share = (Math.min(r.right, innerWidth) - Math.max(r.left, 0)) * (Math.min(r.bottom, innerHeight) - Math.max(r.top, 0)) / area;
    var name = (el.id || "") + " " + String(el.className && el.className.baseVal !== undefined ? el.className.baseVal : el.className || "") + " " + (el.getAttribute("aria-label") || "") + " " + (el.getAttribute("title") || "");
    var frame = el.tagName === "IFRAME" ? el : el.querySelector("iframe");
    var chat = CHAT.test(name) || (frame && CHAT.test((frame.getAttribute("title") || "") + " " + (frame.getAttribute("src") || "")));
    var text = (el.innerText || "").slice(0, 600);
    var cookie = /\\b(cookie|cookies|gdpr|consent to (the )?use)\\b/i.test(text);
    // A small chat bubble is not a pop-up; an open chat panel is. So is a large layer that can be closed.
    if ((chat && share >= 0.08) || (cookie && share >= 0.05) || (share >= 0.2 && closer(el))) add(el);
  }
  return out;
}`;

/** In-page: the button that closes a pop-up (exported for the tests). */
export const CLOSE_LABEL = /^(×|✕|✖|╳|x|close|close chat|close dialog|close window|dismiss|no,? thanks|not now|maybe later|later|skip|minimi[sz]e|hide)$/i;

/** In-page: clicks the close button of each element given (or of each open pop-up). */
const CLICK_CLOSE = `function (popups) {
  var COOKIE_NO = /^(reject all|reject|decline|decline all|only necessary|necessary only|use necessary cookies only)$/i;
  var COOKIE_OK = /^(accept all|accept|allow all|got it|ok|okay|i understand)$/i;
  var clicked = 0;
  popups.forEach(function (p) {
    var bs = p.querySelectorAll("button, [role=button], a, [aria-label], [title], [class*=close], [class*=Close]");
    var best = null, no = null, ok = null;
    var cookie = /cookie/i.test(p.innerText || "");
    for (var i = 0; i < bs.length && i < 200; i++) {
      var b = bs[i];
      if (b.checkVisibility && !b.checkVisibility({ visibilityProperty: true })) continue;
      if (b.tagName === "A" && b.getAttribute("href") && !/^(#|javascript:)/i.test(b.getAttribute("href"))) continue;
      var aria = b.getAttribute("aria-label") || b.getAttribute("title") || "";
      var label = (aria || b.innerText || "").replace(/\\s+/g, " ").trim();
      var cls = String(b.className && b.className.baseVal !== undefined ? b.className.baseVal : b.className || "");
      if (${CLOSE_LABEL.toString()}.test(label) || /\\b(close|dismiss|minimi[sz]e)\\b/i.test(aria) || /(^|[-_ ])(close|dismiss)([-_ ]|$)/i.test(cls)) { best = b; break; }
      // A cookie notice: say no if it lets us, otherwise accept (a test browser: nothing is kept).
      if (cookie && !no && COOKIE_NO.test(label)) no = b;
      if (cookie && !ok && COOKIE_OK.test(label)) ok = b;
    }
    // Links that leave the page were skipped above, so this never follows one.
    var hit = best || no || ok;
    if (hit) { try { hit.click(); clicked++; } catch (e) {} }
  });
  return clicked;
}`;

const CLOSE_JS = `(${CLICK_CLOSE})((${POPUPS_JS})())`;
/** Inside a chat frame: the panel itself is the whole frame, so look at the whole document. */
const FRAME_CLOSE_JS = `(${CLICK_CLOSE})(document.body ? [document.body] : [])`;

/**
 * Closes the pop-ups that are open, the way a person would: Escape, then each pop-up's close
 * button (in the page and inside chat frames). A link that leaves the page is never followed.
 * Returns how many were open and how many are still open afterwards.
 */
export async function closePopups(page: Page): Promise<{ open: number; left: number }> {
  const count = async () => ((await page.evaluate(`(${POPUPS_JS})().length`).catch(() => 0)) as number);
  const open = await count();
  if (!open) return { open: 0, left: 0 };
  // Closing a pop-up must not change anything on the site: only reads go out meanwhile.
  const guard = await readOnly(page, { stayOnPage: true });
  guard.stayOn(page.url());
  try {
    await closeRounds(page, count);
  } finally {
    await guard.off();
  }
  return { open, left: await count() };
}

async function closeRounds(page: Page, count: () => Promise<number>): Promise<void> {
  for (let round = 0; round < 2; round++) {
    await page.keyboard.press("Escape").catch(() => {});
    await page.waitForTimeout(250);
    if (!(await count())) break;
    await page.evaluate(CLOSE_JS).catch(() => null);
    // Chat panels often live in a frame of their own: try the close button in there too, but
    // only in frames that are part of an open pop-up.
    for (const frame of page.frames()) {
      if (frame === page.mainFrame()) continue;
      const el = await frame.frameElement().catch(() => null);
      let inPopup = false;
      if (el && (await el.evaluate((f) => (f as Element).setAttribute("data-glv-frame", "1")).then(() => true, () => false))) {
        inPopup = (await page
          .evaluate(`(function () { var f = document.querySelector("[data-glv-frame]"); if (!f) return false; f.removeAttribute("data-glv-frame"); return (${POPUPS_JS})().some(function (p) { return p === f || p.contains(f); }); })()`)
          .catch(() => false)) as boolean;
      }
      await el?.dispose().catch(() => {});
      if (inPopup) await frame.evaluate(FRAME_CLOSE_JS).catch(() => null);
    }
    await page.waitForTimeout(500);
    if (!(await count())) break;
  }
}
