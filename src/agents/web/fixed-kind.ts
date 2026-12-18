/**
 * Round 12 (Lucky, demo gallery: "'A pop-up covers the page on a phone' lists canvas#cv, canvas#gl,
 * div#app, div#stage and section#studio; 'Hidden behind a fixed bar' lists buttons under canvas#cv,
 * div#app and aside#rail"): what a fixed or sticky element really is. Only real dialogs and overlays
 * (role dialog, aria-modal, a backdrop, or a layer that hides the page's own text) count as pop-ups,
 * and only bars along the top or bottom edge count as bars. A full-screen 3D canvas, an app's root
 * box and a side rail are the page itself.
 *
 * A browser function (as a string) that takes an element and returns "dialog", "backdrop",
 * "overlay", "bar" or "" (nothing that covers the page).
 */
export const FIXED_KIND_JS = `(function (el) {
  var vw = innerWidth, vh = innerHeight;
  var tag = el.tagName;
  if (tag === "CANVAS" || tag === "VIDEO" || tag === "svg" || tag === "SVG" || tag === "IMG" || tag === "PICTURE") return "";
  if (el.matches("dialog, [role=dialog], [role=alertdialog], [aria-modal=true]") || el.querySelector("dialog[open], [role=dialog], [role=alertdialog], [aria-modal=true]")) return "dialog";
  var r = el.getBoundingClientRect();
  var cs = getComputedStyle(el);
  var name = ((el.id || "") + " " + (typeof el.className === "string" ? el.className : "")).toLowerCase();
  var named = /backdrop|overlay|modal|lightbox|pop-?up|interstitial|newsletter|subscribe/.test(name);
  var bg = cs.backgroundColor || "";
  var m = /rgba?\\(([^)]*)\\)/.exec(bg);
  var parts = m ? m[1].split(",") : [];
  var alpha = bg === "transparent" ? 0 : parts.length === 4 ? parseFloat(parts[3]) : m ? 1 : 0;
  var tall = Math.min(vh, r.bottom) - Math.max(0, r.top);
  var wide = Math.min(vw, r.right) - Math.max(0, r.left);
  var full = wide >= 0.9 * vw && tall >= 0.9 * vh;
  // A dimmed or blurred layer over the whole screen: a backdrop.
  if (full && ((alpha > 0.05 && alpha < 0.95) || (cs.backdropFilter && cs.backdropFilter !== "none"))) return "backdrop";
  if (named && tall > 0.5 * vh && alpha > 0.05) return "overlay";
  // A layer that hides the page's own headings and text (an opaque sign-up screen with no role).
  if (tall > 0.5 * vh && wide >= 0.6 * vw) {
    var texts = document.querySelectorAll("h1, h2, main p, article p, p");
    var hid = 0, seen = 0;
    // Round 12 (demo gallery): text drawn over a 3D stage often has pointer-events: none, so that a
    // drag reaches the canvas. The browser's hit test then skips the text and "finds" the stage under
    // it. While asking what is drawn on top, every element takes part in the hit test.
    var force = document.createElement("style");
    force.textContent = "*, *::before, *::after { pointer-events: auto !important; }";
    (document.head || document.documentElement).appendChild(force);
    for (var i = 0; i < texts.length && seen < 40; i++) {
      var t = texts[i];
      if (el.contains(t) || t.contains(el)) continue;
      var tr = t.getBoundingClientRect();
      if (!tr.width || !tr.height || tr.bottom <= 0 || tr.top >= vh || tr.right <= 0 || tr.left >= vw) continue;
      if (!(t.innerText || "").trim()) continue;
      seen++;
      var x = Math.min(vw - 1, Math.max(0, tr.left + Math.min(tr.width / 2, 40))), y = Math.min(vh - 1, Math.max(0, tr.top + Math.min(tr.height / 2, 10)));
      var hit = document.elementFromPoint(x, y);
      if (hit && (hit === el || el.contains(hit))) hid++;
    }
    force.remove();
    if (hid > 0 && hid >= Math.ceil(seen / 2)) return "overlay";
    return "";
  }
  // A bar: along the top or the bottom edge, across most of the width, not most of the height.
  var atEdge = r.top <= 4 || r.bottom >= vh - 4;
  if (atEdge && wide >= 0.5 * vw && tall > 0 && tall <= 0.5 * vh) return "bar";
  return "";
})`;
