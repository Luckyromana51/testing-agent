import type { BrowserContext, Page } from "playwright";
import type { Login } from "../types.js";

/*
 * Round 7 (Lucky, December 2026): a wrong password on purpose. The first test failed correctly, but
 * the re-test said "Signed in as ..." and showed five signed-in screens, because the old check only
 * looked for "the password field is gone": on a one-page app a spinner, an error screen or a toast
 * hides the form too. Now a sign-in counts only when it is proven, every run:
 *
 *  1. no error message on the page (a toast that came and went counts too), and
 *  2. a sign of a signed-in page: the "text after signing in" from the login settings, the user
 *     name (or the part before the @), a sign-out button or link, or an account menu, and
 *  3. a new tab in the same browser opens the app without the sign-in form (the session is real,
 *     not only the screen that was left behind).
 *
 * Nothing from an earlier test is reused: every test signs in from a new, empty browser.
 */

/** Messages that say a sign-in was refused. */
export const REFUSED =
  /\b(incorrect|invalid|wrong|not (valid|correct|recogni[sz]ed|match)|does(n't| not) match|failed|denied|unauthori[sz]ed|too many (attempts|tries|requests)|(account|user) (is )?(locked|blocked|disabled|suspended)|try again|no (account|user) (found|exists)|(email|user ?name|password) (is )?(required|not found))\b/i;

/** Where sites show short messages: alerts, toasts, snackbars, notices. */
export const TOAST =
  '[role="alert"], [role="status"], [aria-live="assertive"], [aria-live="polite"], .toast, [class*="toast" i], [class*="snackbar" i], [class*="notif" i], [class*="flash" i], .Toastify__toast, [data-sonner-toast], .swal2-popup, .alert, .error, .alert-danger, .alert-error, .invalid-feedback, .text-danger, .notice-error, #login_error, [class*="error" i]';

/**
 * Records every short message a page shows, even one that disappears after two seconds (a toast).
 * Put on a browser context before the page opens; read with `messagesSeen(page)`.
 */
export const TOAST_WATCH = `(function () {
  if (window.__glvToasts) return;
  window.__glvToasts = [];
  var SEL = ${JSON.stringify(TOAST)};
  function note(el) {
    try {
      if (!el || !el.matches || !el.matches(SEL)) return;
      var t = (el.innerText || el.textContent || "").replace(/\\s+/g, " ").trim();
      if (t && t.length > 2 && t.length < 300 && window.__glvToasts.indexOf(t) < 0 && window.__glvToasts.length < 30) window.__glvToasts.push(t);
    } catch (e) {}
  }
  function scan(node) {
    if (!node || node.nodeType !== 1) return;
    note(node);
    var inner = node.querySelectorAll ? node.querySelectorAll(SEL) : [];
    for (var i = 0; i < inner.length && i < 20; i++) note(inner[i]);
  }
  function start() {
    var mo = new MutationObserver(function (list) {
      for (var i = 0; i < list.length; i++) {
        var m = list[i];
        if (m.type === "characterData" && m.target.parentElement) { var p = m.target.parentElement.closest(SEL); if (p) note(p); continue; }
        if (m.target && m.target.nodeType === 1) { var c = m.target.closest ? m.target.closest(SEL) : null; if (c) note(c); }
        for (var j = 0; j < m.addedNodes.length; j++) scan(m.addedNodes[j]);
      }
    });
    mo.observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["class", "style", "hidden"] });
  }
  if (document.documentElement) start(); else document.addEventListener("DOMContentLoaded", start);
})()`;

/** The messages the page showed since it opened, toasts that went away included. */
export async function messagesSeen(page: Page): Promise<string[]> {
  const now = (await page
    .evaluate(`(function () {
      var out = [];
      var els = document.querySelectorAll(${JSON.stringify(TOAST)});
      for (var i = 0; i < els.length && out.length < 20; i++) {
        var r = els[i].getBoundingClientRect();
        if (r.width < 2 || r.height < 2) continue;
        var t = (els[i].innerText || "").replace(/\\s+/g, " ").trim();
        if (t && t.length < 300 && out.indexOf(t) < 0) out.push(t);
      }
      return out.concat(window.__glvToasts || []);
    })()`)
    .catch(() => [])) as string[];
  return [...new Set(now)];
}

/**
 * Waits up to `ms` (5 s by default, Lucky) for a message saying the sign-in was refused, watching
 * toasts that appear and go. Returns the message, or undefined when none came.
 */
export async function waitForRefusal(page: Page, ms = 5000): Promise<string | undefined> {
  const end = Date.now() + ms;
  for (;;) {
    const said = (await messagesSeen(page)).find((m) => REFUSED.test(m));
    if (said) return said;
    if (Date.now() >= end) return undefined;
    await page.waitForTimeout(400);
  }
}

const LOGOUT = [
  'a[href*="logout" i]',
  'a[href*="log-out" i]',
  'a[href*="signout" i]',
  'a[href*="sign-out" i]',
  'a[href*="logoff" i]',
  'form[action*="logout" i]',
  'button:has-text("Log out")',
  'button:has-text("Logout")',
  'button:has-text("Sign out")',
  '[role=menuitem]:has-text("Log out")',
  '[role=menuitem]:has-text("Sign out")',
  'a:has-text("Log out")',
  'a:has-text("Logout")',
  'a:has-text("Sign out")',
  '[aria-label*="log out" i]',
  '[aria-label*="sign out" i]',
  '[title*="log out" i]',
  '[title*="sign out" i]',
  '[data-action*="logout" i]',
];
const ACCOUNT = '[aria-label*="account" i], [aria-label*="profile" i], [aria-label*="user menu" i], [class*="avatar" i], [class*="user-menu" i], [class*="usermenu" i], [class*="profile-menu" i], [id*="user-menu" i], a[href*="/profile" i], a[href*="/account" i], a[href*="/my-account" i]';
const PASSWORD = 'input[type="password"]';

export interface Proof {
  /** In plain words: how the test knows it is signed in. */
  how: string;
}

/** The signs of a signed-in page, on one page. Returns what was seen, or undefined. */
async function signsOn(page: Page, login: Login): Promise<string | undefined> {
  const text = ((await page.evaluate("document.body ? document.body.innerText : ''").catch(() => "")) as string).slice(0, 60_000);
  if (login.successText && text.toLowerCase().includes(login.successText.toLowerCase())) return `the page shows "${login.successText}"`;
  const user = (login.username ?? "").trim();
  if (user.length >= 3 && text.toLowerCase().includes(user.toLowerCase())) return "the user name shows on the page";
  const local = user.includes("@") ? user.split("@")[0] : "";
  if (local.length >= 3 && new RegExp(`\\b${local.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(text)) return "the user name shows on the page";
  for (const sel of LOGOUT) {
    if ((await page.locator(sel).count().catch(() => 0)) > 0) return "a sign-out button is on the page";
  }
  if (/\b(log ?out|sign ?out|log off)\b/i.test(text)) return "a sign-out button is on the page";
  if ((await page.locator(ACCOUNT).count().catch(() => 0)) > 0) return "an account menu is on the page";
  return undefined;
}

/**
 * Proves the sign-in worked, or throws an Error with the reason (the caller turns it into a
 * LoginError). `page` is the page the sign-in happened on; `landed` the address it ended on.
 */
export async function proveSignedIn(context: BrowserContext, page: Page, login: Login, landed: string, loginPath: string): Promise<Proof> {
  // 1 and 2, watched together for up to 6 s (Lucky: wait 5 s for a toast before saying "no
  // message"): a refusal, a toast that has gone included, or a sign of a signed-in page.
  let seen: string | undefined;
  let refused: string | undefined;
  for (let i = 0; i < 12; i++) {
    refused = (await messagesSeen(page)).find((m) => REFUSED.test(m));
    seen = await signsOn(page, login);
    const formStill = await page.locator(PASSWORD).first().isVisible().catch(() => false);
    if (refused && (formStill || !seen)) throw new Error(`The site refused the sign-in: "${refused.slice(0, 200)}".`);
    if (seen) break;
    await page.waitForTimeout(500);
  }
  // 3. A new tab: the session must be real, not only the screen left behind.
  const fresh = await context.newPage();
  try {
    const u = new URL(landed);
    const target = u.pathname === loginPath && !u.hash ? u.origin + "/" : landed;
    await fresh.goto(target, { waitUntil: "domcontentloaded", timeout: 30_000 });
    await fresh.waitForLoadState("networkidle", { timeout: 6000 }).catch(() => {});
    await fresh.waitForTimeout(800);
    const form = await fresh.locator(PASSWORD).first().isVisible().catch(() => false);
    const onLogin = (() => {
      try {
        return new URL(fresh.url()).pathname === loginPath && loginPath !== "/";
      } catch {
        return false;
      }
    })();
    if (form || onLogin) {
      throw new Error(
        seen
          ? "The page looked signed in, but a new tab showed the sign-in form again: the session did not last (it may be kept only in that one tab)."
          : "A new tab showed the sign-in form again: the sign-in did not work.",
      );
    }
    if (!seen) {
      for (let i = 0; i < 4 && !seen; i++) {
        seen = await signsOn(fresh, login);
        if (!seen) await fresh.waitForTimeout(1000);
      }
    }
  } finally {
    await fresh.close().catch(() => {});
  }
  if (!seen) {
    throw new Error(
      `The sign-in form went away, but nothing showed the test was signed in (no user name, sign-out button or account menu)${refused ? `, and the page said "${refused.slice(0, 150)}"` : ""}. If the sign-in is right, add the "Text that shows after signing in" (for example the dashboard's title) in the login settings.`,
    );
  }
  return { how: seen };
}
