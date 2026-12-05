import type { Page } from "playwright";
import type { Finding } from "../../types.js";

/*
 * Pictures of the bug itself (Lucky, December 2026): a check marks the elements it found in the
 * page (data-glv-bug="<kind>"), and once the checks of that screen size are done the runner draws
 * a red box over each marked element (above any bar that covers it), scrolls to the first one and
 * takes a picture at the size the bug was seen: a phone bug gets a phone picture. The boxes and the
 * marks are removed straight after, so the page is left as it was.
 */

export const MARK_ATTR = "data-glv-bug";

/** For a check's in-page script: MARK(el, "consent") marks an element for the picture of that kind of bug. */
export const MARK_JS = `(function (el, kind, related) {
  try {
    if (!el || !el.setAttribute) return;
    var had = el.getAttribute("${MARK_ATTR}") || "";
    if ((" " + had + " ").indexOf(" " + kind + " ") < 0) el.setAttribute("${MARK_ATTR}", (had ? had + " " : "") + kind);
    // MARK(el, kind, true): an element related to the bug (what covers it), outlined in orange.
    if (related) el.setAttribute("data-glv-rel", "1");
  } catch (e) {}
})`;

/** Most pictures of one kind of bug in one test, so a bug on 200 pages does not take 200 pictures. */
export const SHOTS_PER_KIND = 3;

/** Draws red boxes over the marked elements of one kind, takes the picture, and removes the boxes. */
export async function highlightMarked(page: Page, dir: string, file: string, kind: string): Promise<boolean> {
  const drawn = (await page
    .evaluate(
      `(function (kind) {
        var all = Array.prototype.slice.call(document.querySelectorAll('[${MARK_ATTR}~="' + kind + '"]'));
        // The problem first, then the elements related to it.
        var els = all.filter(function (e) { return !e.hasAttribute("data-glv-rel"); }).concat(all.filter(function (e) { return e.hasAttribute("data-glv-rel"); })).slice(0, 6);
        if (!els.length) return false;
        els[0].scrollIntoView({ block: "center", inline: "nearest" });
        // Keep the problem and the element related to it (what covers it, its label) in one picture.
        if (els.length > 1) {
          var a = els[0].getBoundingClientRect(), b = els[1].getBoundingClientRect();
          var top = Math.min(a.top, b.top), bottom = Math.max(a.bottom, b.bottom);
          if (b.width > 0 && b.height > 0 && bottom - top < innerHeight * 0.9 && (top < 0 || bottom > innerHeight)) scrollBy(0, (top + bottom) / 2 - innerHeight / 2);
        }
        els.forEach(function (el, i) {
          var r = el.getBoundingClientRect();
          if (r.width < 1 || r.height < 1) return;
          var box = document.createElement("div");
          box.setAttribute("data-glv-overlay", "1");
          box.style.cssText = "position:fixed;z-index:2147483647;pointer-events:none;box-sizing:border-box;border:3px solid " + (i === 0 ? "#e53935" : "#fb8c00") + ";border-radius:4px;box-shadow:0 0 0 2px #fff;left:" + (r.left - 4) + "px;top:" + (r.top - 4) + "px;width:" + (r.width + 8) + "px;height:" + (r.height + 8) + "px";
          document.documentElement.appendChild(box);
          if (i < 2) {
            var tag = document.createElement("div");
            tag.setAttribute("data-glv-overlay", "1");
            tag.textContent = i === 0 ? "Bug here" : els[i].hasAttribute("data-glv-rel") ? "Covers it" : "Related";
            tag.style.cssText = "position:fixed;z-index:2147483647;pointer-events:none;background:" + (i === 0 ? "#e53935" : "#fb8c00") + ";color:#fff;font:bold 12px/1.4 sans-serif;padding:1px 6px;border-radius:3px;left:" + Math.max(0, r.left - 4) + "px;top:" + (i === 0 ? Math.max(0, r.top - 24) : Math.min(innerHeight - 20, r.bottom + 6)) + "px";
            document.documentElement.appendChild(tag);
          }
        });
        return true;
      })(${JSON.stringify(kind)})`,
    )
    .catch(() => false)) as boolean;
  if (!drawn) return false;
  try {
    await page.waitForTimeout(120);
    await page.screenshot({ path: `${dir}/${file}`, type: "jpeg", quality: 70 });
    return true;
  } catch {
    return false;
  } finally {
    await page.evaluate(`document.querySelectorAll("[data-glv-overlay]").forEach(function (b) { b.remove(); })`).catch(() => {});
  }
}

/**
 * Marks the elements a tool named by CSS selector (axe gives one per element) for the picture of
 * that kind of bug. Returns true when at least one was found on the page.
 */
export async function markSelectors(page: Page, selectors: string[], kind: string): Promise<boolean> {
  if (!selectors.length) return false;
  return (await page
    .evaluate(
      `(function (sels, kind) {
        var MARK = ${MARK_JS};
        var n = 0;
        sels.slice(0, 6).forEach(function (s) {
          try {
            var el = document.querySelector(s);
            if (el) { MARK(el, kind); n++; }
          } catch (e) {}
        });
        return n > 0;
      })(${JSON.stringify(selectors)}, ${JSON.stringify(kind)})`,
    )
    .catch(() => false)) as boolean;
}

/** Removes every mark the checks left in the page. */
export async function clearMarks(page: Page): Promise<void> {
  await page.evaluate(`document.querySelectorAll("[${MARK_ATTR}]").forEach(function (el) { el.removeAttribute("${MARK_ATTR}"); el.removeAttribute("data-glv-rel"); })`).catch(() => {});
}

const budgets = new WeakMap<object, Map<string, number>>();

/**
 * After the checks of one screen size: tag each new finding with the size it was seen at, and give
 * the findings whose elements were marked a highlighted picture (a few per kind of bug per test).
 */
export async function bugPictures(
  page: Page,
  found: Finding[],
  opts: { stage: "page" | "tablet" | "mobile" | "end"; index: number; dir: string; site: object },
): Promise<void> {
  const size = opts.stage === "mobile" ? "phone" : opts.stage === "tablet" ? "tablet" : opts.stage === "page" ? "desktop" : undefined;
  for (const f of found) if (size && !f.viewport) f.viewport = size;
  const kinds = [...new Set(found.filter((f) => f.marked && !f.screenshot).map((f) => f.marked!))];
  const budget = budgets.get(opts.site) ?? new Map<string, number>();
  budgets.set(opts.site, budget);
  for (const kind of kinds) {
    const k = `${opts.stage}:${kind}`;
    if ((budget.get(k) ?? 0) >= SHOTS_PER_KIND) continue;
    const file = `page-${opts.index}-${opts.stage === "page" ? "desktop" : opts.stage}-${kind.replace(/[^\w-]+/g, "-")}.jpg`;
    if (await highlightMarked(page, opts.dir, file, kind)) {
      budget.set(k, (budget.get(k) ?? 0) + 1);
      for (const f of found) if (f.marked === kind && !f.screenshot) f.screenshot = file;
    }
  }
  for (const f of found) delete f.marked;
  if (kinds.length) await clearMarks(page);
}
