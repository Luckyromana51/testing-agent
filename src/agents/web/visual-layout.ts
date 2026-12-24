import { finding } from "../../runner/finding.js";
import { WEB_PRODUCTS } from "../../products.js";
import type { Finding } from "../../types.js";
import type { PageAgent, PageContext } from "../types.js";

/**
 * Layout-aware visual check for phones: instead of comparing pixels (which flags harmless colour and
 * text shifts), it reads the box geometry after the window is a phone and catches real layout breaks —
 * the page scrolling sideways, and blocks of content pushed off the side of the screen. A small shift
 * is ignored; only a break wide enough for a person to notice is reported.
 */

export interface BoxInfo {
  tag: string;
  left: number;
  right: number;
  width: number;
  /** Inside a slider, or a box that clips or scrolls sideways on its own: off-screen there is by design. */
  contained?: boolean;
}

/**
 * Real layout breaks at a phone width. Pure, for tests. Round 6 (Lucky: "10 blocks sit off the
 * side of the phone screen" was a carousel): blocks inside sliders and clipped or sideways-scrolling
 * boxes are left out, and blocks off the screen are only a problem when the page itself scrolls
 * sideways (`canScroll`: the browser really moved sideways when asked to).
 */
export function layoutBreaks(viewport: number, scrollWidth: number, boxes: BoxInfo[], canScroll = true): { sideScroll: number; offCanvas: BoxInfo[] } {
  const sideScroll = canScroll ? Math.max(0, scrollWidth - viewport) : 0;
  // Blocks that start well off the right edge, or whose own width is wider than the screen.
  const offCanvas = boxes.filter((b) => !b.contained && (b.left > viewport + 8 || b.right > viewport + 24) && b.width >= 80 && b.width <= viewport * 4).slice(0, 10);
  return { sideScroll: sideScroll > 8 ? sideScroll : 0, offCanvas };
}

const MEASURE = `(() => {
  const vw = innerWidth;
  const boxes = [];
  const SLIDER = /swiper|slick|carousel|slider|owl-|splide|glide|flickity|embla|keen-slider|marquee|ticker|scroller/i;
  const contained = (el) => {
    for (let a = el; a && a !== document.body && a !== document.documentElement; a = a.parentElement) {
      const cls = typeof a.className === "string" ? a.className : "";
      if (SLIDER.test(cls) || SLIDER.test(a.id || "") || a.getAttribute("aria-roledescription") === "carousel") return true;
      if (a === el) continue;
      const cs = getComputedStyle(a);
      if (/hidden|clip|scroll|auto/.test(cs.overflowX) || (cs.scrollSnapType && cs.scrollSnapType !== "none")) return true;
    }
    return false;
  };
  const els = Array.from(document.querySelectorAll("section, div, header, footer, nav, table, img, article, aside"));
  for (const el of els.slice(0, 1500)) {
    const r = el.getBoundingClientRect();
    if (r.width < 40 || r.height < 10) continue;
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || cs.position === "fixed") continue;
    if (r.right <= vw + 8 && r.left <= vw + 8) continue;
    boxes.push({ tag: (el.tagName.toLowerCase() + (el.id ? "#" + el.id : el.className && typeof el.className === "string" ? "." + el.className.split(/\\s+/)[0] : "")).slice(0, 50), left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width), contained: contained(el) });
  }
  // Does the page itself move sideways? Ask the browser to scroll right, read where it went, put it back.
  const x = scrollX, y = scrollY;
  scrollTo(100000, y);
  const canScroll = scrollX > 8;
  scrollTo(x, y);
  return { vw, scrollWidth: document.documentElement.scrollWidth, boxes, canScroll };
})()`;

async function visualLayoutFindings(ctx: PageContext): Promise<Finding[]> {
  const out: Finding[] = [];
  const data = (await ctx.page.evaluate(MEASURE).catch(() => null)) as { vw: number; scrollWidth: number; boxes: BoxInfo[]; canScroll: boolean } | null;
  if (!data) return out;
  const breaks = layoutBreaks(data.vw, data.scrollWidth, data.boxes, data.canScroll);
  if (breaks.sideScroll)
    out.push(
      finding({
        category: "mobile",
        rule: "layout:phone-side-scroll",
        severity: "medium",
        title: `The page scrolls sideways on a phone (${breaks.sideScroll}px too wide)`,
        detail: "At phone width something is wider than the screen, so the whole page scrolls sideways — a real layout break visitors notice. Usually a fixed-width container, a wide table or an oversized image. Use max-width: 100%, let tables scroll inside their own box, and let rows wrap.",
        pageUrl: ctx.url,
        evidence: `viewport ${data.vw}px, content ${data.scrollWidth}px${breaks.offCanvas.length ? `\nwidest off-screen: ${breaks.offCanvas.slice(0, 4).map((b) => `${b.tag} (${b.width}px)`).join(", ")}` : ""}`,
      }),
    );
  // Blocks off the screen while the page does not scroll sideways are hidden on purpose (a carousel's
  // next slides, a closed drawer): nothing a visitor misses, so nothing is reported (round 6).
  return out;
}

export const visualLayoutAgent: PageAgent = {
  id: "ui.visual-layout",
  name: "Phone layout breaks",
  description: "A layout-aware check at phone width: catches the page scrolling sideways and content pushed off the screen (real breaks), while ignoring the harmless colour and text shifts a pixel compare would flag.",
  category: "mobile",
  engine: "web",
  products: WEB_PRODUCTS,
  stage: "mobile",
  skipErrorPages: true,
  run: visualLayoutFindings,
};
