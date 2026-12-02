import { finding } from "../../runner/finding.js";
import { WEB_PRODUCTS } from "../../products.js";
import type { Finding } from "../../types.js";
import type { PageAgent } from "../types.js";
import { DESCRIBE_JS } from "./guard.js";
import { closePopups, POPUPS_JS } from "./popups.js";
import { MARK_JS } from "./shot.js";

/**
 * Screens that block the app until the user accepts a policy or terms ("Read and accept the
 * communication policy before posting"). The test never presses the accept button: that records a
 * real acceptance for the account. It checks a person could: the button is there, and it is not
 * hidden behind a bar that stays on screen (a phone's bottom menu often covers the last thing on a
 * long page). It also says the rest of that screen was not tested behind the gate.
 *
 * Round 4 (Lucky, December 2026): only real consent controls count (a tick box whose label agrees
 * to terms or privacy, or an "I agree" button in a form, a dialog or a short gate screen next to
 * that wording), never article text that happens to say "accept". What is behind an open pop-up
 * (a dialog, a chat panel opened by ?contact=chat) is meant to be covered and is not reported: the
 * page is checked inside the pop-up, and behind it only after the pop-up is closed (see
 * runner/recheck.ts, which re-tests every High in the page's default state and after closing pop-ups).
 */

export interface ConsentGate {
  /** The sentence that asks for acceptance. */
  ask: string;
  /** Accept controls, with what covers each one when it is scrolled into view. */
  buttons: { label: string; covered?: string; offscreen?: boolean; behindPopup?: string }[];
  /** Other buttons on the gate (Try again, Refresh...), for the evidence. */
  others: string[];
  /** Pop-ups open on the page (a dialog, a chat panel, a cookie notice). */
  popups: string[];
  /** The screen asks to accept (a gate) rather than only offering a tick box in a form. */
  gate: boolean;
}

export const CONSENT_JS = `(function () {
  var describe = ${DESCRIBE_JS};
  var MARK = ${MARK_JS};
  var popups = (${POPUPS_JS})();
  var POLICY = /\\b(terms|conditions|privacy|policy|policies|rules|code of conduct|guidelines|eula|licen[cs]e agreement)\\b/i;
  var AGREE = /\\b(i agree|agree|accept|i accept|consent|acknowledge|i have read|i understand)\\b/i;
  var BUTTON = /^(i agree|agree|accept|i accept|accept and continue|agree and continue|i acknowledge|acknowledge|i have read( and agree| and accept)?.*|i understand|continue|accept terms|accept policy)$/i;
  // "I agree to the communication policy", "Accept the terms": an accept button that names what it accepts.
  var NAMED = /^(i )?(agree|accept|acknowledge|consent)\\b.{0,80}$/i;
  var NOT = /\\b(cookie|cookies|decline|reject|don.?t|do not|cancel|read more|continue reading|learn more|continue shopping)\\b/i;
  var ASK = /[^.\\n]{0,80}\\b(accept|agree to|acknowledge|consent to)\\b[^.\\n]{0,80}\\b(policy|policies|terms|conditions|rules|code of conduct|guidelines|privacy)\\b[^.\\n]{0,80}/i;
  var IMPERATIVE = /\\b(please|must|need to|have to|required|read and|before (you )?(can )?(continue|post|use|proceed|submit|join|sign|start)|to (continue|proceed|use))\\b/i;
  function text(el) { return ((el && el.innerText) || "").replace(/\\s+/g, " ").trim(); }
  function inPopup(el) { for (var i = 0; i < popups.length; i++) if (popups[i] === el || popups[i].contains(el)) return popups[i]; return null; }
  function inArticle(el) { return !!(el.closest && el.closest("article, [role=article], .post-content, .entry-content, .blog-post")); }
  // The block a control belongs to: its form, its dialog, or the nearest box of a few lines.
  function block(el) {
    var f = el.closest && el.closest("form, dialog, [role=dialog], [role=alertdialog], [aria-modal=true]");
    if (f) return f;
    var up = el.parentElement;
    for (var n = 0; up && up !== document.body && n < 4; n++, up = up.parentElement) if (text(up).length > 160) return up;
    return up || document.body;
  }
  var bodyText = text(document.body);
  // A short page (a gate screen) or a dialog that asks for acceptance in so many words.
  var askEl = null, ask = "";
  var cands = document.querySelectorAll("p, li, label, h1, h2, h3, h4, span, div, legend, dialog, [role=dialog]");
  for (var c = 0; c < cands.length && c < 3000; c++) {
    var t = text(cands[c]);
    if (t.length < 15 || t.length > 400) continue;
    var m = ASK.exec(t);
    if (!m || /cookie/i.test(m[0]) || inArticle(cands[c])) continue;
    askEl = cands[c]; ask = m[0].trim(); break;
  }
  var controls = [];
  var els = document.querySelectorAll('button, [role="button"], input[type="submit"], input[type="button"], input[type="checkbox"], [role="checkbox"]');
  var others = [];
  for (var i = 0; i < els.length && i < 400; i++) {
    var el = els[i];
    var cs = getComputedStyle(el);
    var r = el.getBoundingClientRect();
    var box = el.type === "checkbox" && el.labels && el.labels[0] ? el.labels[0] : el;
    var br = box.getBoundingClientRect();
    if (cs.display === "none" || cs.visibility === "hidden" || (br.width < 2 && r.width < 2) || (br.height < 2 && r.height < 2)) continue;
    var check = el.type === "checkbox" || el.getAttribute("role") === "checkbox";
    var label = check ? ((el.labels && el.labels[0] && text(el.labels[0])) || el.getAttribute("aria-label") || text(el.parentElement)) : (el.getAttribute("aria-label") || text(el) || el.value || "");
    label = String(label).replace(/\\s+/g, " ").trim().slice(0, 120);
    if (!label) continue;
    if (inArticle(el)) continue;
    var real = false;
    if (check) real = AGREE.test(label) && POLICY.test(label) && !/cookie/i.test(label);
    else if ((BUTTON.test(label) || (NAMED.test(label) && POLICY.test(label))) && !NOT.test(label)) {
      var b = block(el);
      var near = text(b).slice(0, 2000);
      var formLike = b.matches && b.matches("form, dialog, [role=dialog], [role=alertdialog], [aria-modal=true]");
      // A button counts next to terms or privacy wording in its form or dialog, or on a gate screen
      // that asks to accept in so many words.
      real = !/\\bcookie/i.test(near) && POLICY.test(near) && (formLike || (askEl && (b.contains(askEl) || askEl.contains(b) || IMPERATIVE.test(ask))));
    }
    if (!real) { if (!check && others.length < 6 && el.closest && (el.closest("form, dialog, [role=dialog]") || (askEl && block(askEl).contains(el)))) others.push(label.slice(0, 60)); continue; }
    controls.push({ el: el, box: box, label: label.slice(0, 80) });
  }
  if (!controls.length && !(askEl && IMPERATIVE.test(ask) && (bodyText.length < 2500 || inPopup(askEl) || (askEl.closest && askEl.closest("form"))))) return null;
  var buttons = [];
  var sx = scrollX, sy = scrollY;
  controls.forEach(function (c) {
    var el = c.el, target = c.box;
    // Behind an open pop-up: the pop-up is meant to cover it. Checked again once it is closed.
    var p = inPopup(el);
    // Probe the tick box itself when it is drawn (a label can wrap over several lines), else its label.
    var own = el.getBoundingClientRect();
    var probe = own.width >= 2 && own.height >= 2 && getComputedStyle(el).opacity !== "0" ? el : target;
    probe.scrollIntoView({ block: "center", inline: "nearest" });
    var r = probe.getBoundingClientRect();
    var item = { label: c.label };
    var x = r.left + r.width / 2, y = r.top + r.height / 2;
    if (y < 0 || y > innerHeight || x < 0 || x > innerWidth) item.offscreen = true;
    else {
      var top = document.elementFromPoint(x, y);
      if (top && top !== el && !el.contains(top) && !top.contains(el) && !(target !== el && (target === top || target.contains(top)))) {
        var cover = inPopup(top);
        if (cover && cover !== p) item.behindPopup = describe(cover);
        else {
          item.covered = describe(top);
          // For the picture: the button (or its label) first, then what covers it.
          MARK(probe, "consent");
          if (target !== probe) MARK(target, "consent");
          MARK(top, "consent", true);
        }
      }
    }
    buttons.push(item);
  });
  scrollTo(sx, sy);
  var gate = !!(askEl && IMPERATIVE.test(ask));
  return { ask: (ask || (controls[0] && controls[0].label) || "").slice(0, 200), buttons: buttons, others: others, popups: popups.map(describe).slice(0, 4), gate: gate };
})()`;

export const consentGateAgent: PageAgent = {
  id: "ui.consent-gate",
  name: "Policy and terms screens",
  description:
    "Finds screens that block the app until the user accepts a policy or terms, and checks a person can accept: the button is there and no bar covers it on a phone. It never presses it.",
  category: "functional",
  engine: "web",
  products: WEB_PRODUCTS,
  stage: "mobile",
  skipErrorPages: true,
  interacts: true,
  recheck: true,
  async run({ page, url }) {
    let g = (await page.evaluate(CONSENT_JS).catch(() => null)) as ConsentGate | null;
    if (!g) return [];
    // Behind an open pop-up: close it the way a person would, then look again. Only what is still
    // covered after that is reported.
    let closed: { open: number; left: number } | undefined;
    if (g.buttons.some((b) => b.behindPopup)) {
      closed = await closePopups(page).catch(() => ({ open: g!.popups.length, left: g!.popups.length }));
      g = ((await page.evaluate(CONSENT_JS).catch(() => null)) as ConsentGate | null) ?? g;
    }
    const out: Finding[] = [];
    const others = g.others.length ? `\nOther buttons on the screen: ${g.others.join(", ")}` : "";
    const popupNote = closed?.open ? `\nA pop-up was open on top (${g.popups.join("; ") || "closed now"}): it was closed first, as a person would.` : "";
    if (!g.buttons.length && g.gate) {
      out.push(
        finding({
          category: "functional",
          rule: "ui:consent-no-button",
          severity: "high",
          title: "The screen asks to accept a policy but has no button to accept it",
          detail:
            "People are blocked here: the screen says to read and accept a policy, but no button or tick box to accept it is shown, so they cannot go on. Show an \"I agree\" button right under the policy (and near the top on a long policy), and make sure it appears even when the policy text loads slowly or fails.",
          pageUrl: url,
          evidence: `Asks: "${g.ask}"${others}`,
          steps: [`Open ${url}`, `Read the screen: it says "${g.ask}"`, "Look for an \"I agree\" button or tick box: there is none"],
          expected: "An \"I agree\" button or tick box is shown with the policy.",
          actual: "The screen asks to accept the policy but shows no way to accept it.",
        }),
      );
    }
    const covered = g.buttons.filter((b) => b.covered);
    if (covered.length) {
      out.push(
        finding({
          category: "mobile",
          rule: "ui:consent-button-covered",
          severity: "high",
          title: `The "${covered[0].label}" ${/tick|agree to|accept the/i.test(covered[0].label) ? "box" : "button"} is hidden behind ${covered[0].covered} on a phone`,
          detail:
            "On a phone the accept button sits under a bar that stays on screen, so a tap lands on the bar and people cannot accept the policy. Give the page room at the bottom (padding-bottom as tall as the bar), or put the button in the bar's place while the policy is open.",
          pageUrl: url,
          evidence: covered.map((b) => `"${b.label}" is covered by ${b.covered}`).join("\n") + `\nAsks: "${g.ask}"${popupNote}`,
          steps: [
            `Open ${url} on a phone (or Chrome DevTools at 390 pixels wide)`,
            ...(closed?.open ? ["Close the pop-up that opens on top"] : []),
            `Scroll down to "${covered[0].label}"`,
            `Try to tap it: ${covered[0].covered} sits on top of it, so the tap lands there and the policy cannot be accepted`,
          ],
          expected: `"${covered[0].label}" is fully visible and can be tapped on a phone.`,
          actual: `"${covered[0].label}" is under ${covered[0].covered}: a tap lands on that instead.`,
          viewport: "phone",
          marked: "consent",
        }),
      );
    }
    const stuck = g.buttons.filter((b) => b.behindPopup && !b.covered);
    if (stuck.length) {
      out.push(
        finding({
          category: "mobile",
          rule: "ui:consent-behind-popup",
          severity: "low",
          title: `Needs a manual check: "${stuck[0].label}" is behind a pop-up the test could not close`,
          detail:
            "A pop-up (a dialog or a chat panel) sits on top of the accept control, and the test could not find a way to close it. That is usually on purpose (the pop-up covers the page while it is open), so this is not counted as a bug. Open the page on a phone, close the pop-up, and check the control can be tapped.",
          pageUrl: url,
          evidence: stuck.map((b) => `"${b.label}" is behind ${b.behindPopup}`).join("\n"),
          steps: [`Open ${url} on a phone`, `Close ${stuck[0].behindPopup}`, `Check "${stuck[0].label}" can be tapped`],
          expected: `After the pop-up is closed, "${stuck[0].label}" can be tapped.`,
          actual: "Not known: the test could not close the pop-up.",
          viewport: "phone",
          confidence: "low",
        }),
      );
    }
    if (g.gate) {
      out.push(
        finding({
          category: "functional",
          rule: "ui:consent-gate",
          severity: "info",
          title: "This screen is behind a policy the test account has not accepted",
          detail:
            "The test does not accept policies or terms for the account (that records a real acceptance), so only the policy screen was tested here, not the screen behind it. To test it, sign in once with the test account, accept the policy by hand, and run the test again.",
          pageUrl: url,
          evidence: `Asks: "${g.ask}"\nAccept buttons: ${g.buttons.map((b) => b.label).join(", ") || "none"}${others}`,
        }),
      );
    }
    return out;
  },
};
