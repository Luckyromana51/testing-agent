/**
 * Round 11 (Lucky C2: "the tool typed into a hidden 'Website' field (label.honeypot,
 * aria-hidden="true") and reported 'Website field accepts text that is not an address'"): a field a
 * visitor never sees is a trap for bots (a honeypot). It is never filled, typed into or reported:
 * filling it can make the site drop the message without a word.
 *
 * In-page JavaScript (a function of one element), shared by every check that fills or tests fields.
 * Pure string, no imports: the web app and the page agents both use it.
 */
export const TRAP_JS = String.raw`function (el) {
  if (!el || !el.getBoundingClientRect) return false;
  var cls = function (n) { if (!n) return ""; var c = n.className; return (c && c.baseVal !== undefined ? c.baseVal : c) || ""; };
  if (el.getAttribute("aria-hidden") === "true" || (el.closest && el.closest("[aria-hidden=true]"))) return true;
  var lab = el.labels && el.labels[0];
  var words = [el.name, el.id, cls(el), el.getAttribute("autocomplete"), el.getAttribute("aria-label"), el.getAttribute("placeholder"), lab ? cls(lab) + " " + (lab.innerText || "") : ""].join(" ");
  for (var w = el.parentElement, k = 0; w && k < 3 && w.tagName !== "FORM"; w = w.parentElement, k++) words += " " + cls(w) + " " + (w.id || "");
  if (/(^|[\s_-])(hp|honeypot|honey|hpot|ohnohoney|apbct|nospam)([\s_-]|$)|leave (this )?(field )?(empty|blank)|do not fill|don.?t fill|bot[\s_-]?(field|trap|check)|if you are (a )?human/i.test(words)) return true;
  if (el.tabIndex < 0 && !el.required) return true;
  var r = el.getBoundingClientRect();
  if (r.right + window.scrollX <= 0 || r.bottom + window.scrollY <= 0 || r.left + window.scrollX > document.documentElement.scrollWidth + 50) return true;
  for (var a = el, d = 0; a && a !== document.body && d < 6; a = a.parentElement, d++) {
    var s = getComputedStyle(a);
    if (s.display === "none" || s.visibility === "hidden" || Number(s.opacity) < 0.05) return true;
    if (s.position === "absolute" || s.position === "fixed") { if (parseFloat(s.left) < -500 || parseFloat(s.top) < -500) return true; }
    if (s.clipPath === "inset(50%)" || /rect\(0(px)?,? 0(px)?,? 0(px)?,? 0(px)?\)/.test(s.clip || "")) return true;
    if ((s.height === "0px" || s.maxHeight === "0px" || s.width === "0px") && s.overflow === "hidden") return true;
  }
  if (!el.required && (r.width < 4 || r.height < 4) && el.type !== "checkbox" && el.type !== "radio") return true;
  return false;
}`;
