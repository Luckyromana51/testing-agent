import { PREVIEW_SELECTOR } from "../../agents/web/preview.js";
import { AxeBuilder } from "@axe-core/playwright";
import type { Page } from "playwright";
import type { Finding, Severity } from "../../types.js";
import { markSelectors } from "../../agents/web/shot.js";
import { finding } from "../finding.js";

/** The CSS selectors of axe's nodes that are in the page itself (not inside a frame or shadow root). */
const selectorsOf = (nodes: { target: unknown[] }[]) => nodes.map((n) => (n.target.length === 1 && typeof n.target[0] === "string" ? n.target[0] : "")).filter(Boolean);


/**
 * Rules where axe's impact overstates the real-world effect. label-content-name-mismatch fires on
 * logo links whose aria-label differs from the styled text ("GLV Infotech Solutions home" vs
 * "GLVINFOTECH"); screen readers still work, only voice-control users are affected.
 */
const SEVERITY_OVERRIDE: Record<string, Severity> = {
  "label-content-name-mismatch": "medium",
  // axe calls a missing alt text "critical", but the page still works: a screen reader user misses
  // what the picture shows (round 11: Medium, a task is not blocked).
  "image-alt": "medium",
  "area-alt": "medium",
  "object-alt": "medium",
  "link-name": "medium",
  "color-contrast": "medium",
};

/**
 * Round 11 (Lucky A10, C5: "The accessibility tool's 'critical' is copied into Critical"; "an
 * aria-label on star icons (a 'serious' rule) became High and formed the NO-GO"): our severity is
 * the user's impact, not axe's. High only when a keyboard or screen-reader user cannot do a task
 * (an unnamed button or form field, a control they cannot reach); never Critical from axe alone.
 * Missing words for a picture or a link are Medium; ARIA misuse on decorative parts (icons, stars)
 * and structure rules are Low.
 */
const BLOCKS_TASK = new Set(["button-name", "input-button-name", "label", "select-name", "aria-input-field-name", "aria-toggle-field-name", "aria-command-name", "nested-interactive", "aria-hidden-focus", "scrollable-region-focusable", "frame-focusable-content", "input-image-alt", "keyboard"]);
const DECORATIVE = new Set(["aria-prohibited-attr", "aria-allowed-attr", "aria-allowed-role", "aria-deprecated-role", "presentation-role-conflict", "role-img-alt", "svg-img-alt", "aria-meter-name", "aria-progressbar-name", "aria-tooltip-name", "landmark-one-main", "region", "list", "listitem", "definition-list", "dlitem", "heading-order", "empty-heading", "empty-table-header", "image-redundant-alt", "duplicate-id-aria", "meta-viewport-large", "page-has-heading-one"]);

/** Our severity for an axe rule from what it stops a user doing. Pure, for tests. */
export function a11ySeverity(id: string, impact: string | null | undefined): Severity {
  if (SEVERITY_OVERRIDE[id]) return SEVERITY_OVERRIDE[id];
  if (BLOCKS_TASK.has(id)) return impact === "minor" ? "medium" : "high";
  if (DECORATIVE.has(id)) return "low";
  return impact === "critical" || impact === "serious" ? "medium" : "low";
}

/** For each selector: its own text's colour against the first solid background behind it (no picture, no see-through text). */
const CONTRAST_JS = `(sels) => {
  function rgb(c) { var m = /rgba?\\(([\\d.]+),\\s*([\\d.]+),\\s*([\\d.]+)(?:,\\s*([\\d.]+))?/.exec(c || ""); return m ? [ +m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4] ] : null; }
  function lum(c) { var a = c.slice(0, 3).map(function (v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }); return 0.2126 * a[0] + 0.7152 * a[1] + 0.0722 * a[2]; }
  function hex(c) { return "#" + c.slice(0, 3).map(function (v) { return Math.round(v).toString(16).padStart(2, "0"); }).join(""); }
  var out = [];
  for (var i = 0; i < sels.length; i++) {
    var el = document.querySelector(sels[i]); if (!el) continue;
    var own = ""; for (var k = 0; k < el.childNodes.length; k++) if (el.childNodes[k].nodeType === 3) own += el.childNodes[k].textContent;
    if (own.trim().length < 2) continue;
    var cs = getComputedStyle(el); if (cs.visibility === "hidden" || cs.display === "none" || +cs.opacity < 1) continue;
    var fg = rgb(cs.color); if (!fg || fg[3] < 1) continue;
    var bg = null, e = el, pic = false;
    while (e && e.nodeType === 1) { var s = getComputedStyle(e); if (s.backgroundImage && s.backgroundImage !== "none") { pic = true; break; } var c = rgb(s.backgroundColor); if (c && c[3] >= 1) { bg = c; break; } if (c && c[3] > 0) { pic = true; break; } e = e.parentElement; }
    if (pic) continue; if (!bg) bg = [255, 255, 255, 1];
    var l1 = lum(fg), l2 = lum(bg), ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    var size = parseFloat(cs.fontSize), bold = +cs.fontWeight >= 700, large = size >= 24 || (bold && size >= 18.66);
    var need = large ? 3 : 4.5;
    if (ratio < need) out.push({ sel: sels[i], ratio: ratio, need: need, fg: hex(fg), bg: hex(bg) });
  }
  return out;
}`;

// @axe-core/playwright pins its own playwright-core types; the runtime Page is compatible.
type AxePage = ConstructorParameters<typeof AxeBuilder>[0]["page"];

/** axe rules outside the WCAG tags that find real screen-reader barriers (all "minor" in axe). */
export const EXTRA_AXE_RULES = ["empty-heading", "empty-table-header", "image-redundant-alt"];

/** Runs axe-core against WCAG 2.x A and AA rules and turns each violation into a finding. */
export async function accessibilityFindings(page: Page, url: string): Promise<Finding[]> {
  const results = await new AxeBuilder({ page: page as unknown as AxePage })
    .options({
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
      rules: {
        // Tap target size is checked at phone width instead, where it matters (see tapTargetFindings).
        "target-size": { enabled: false },
        // GOV.UK accessibility audit run (12 December 2026): three barriers axe files under "best
        // practice", so the WCAG tags alone never ran them. A screen reader announces an empty
        // heading or table header as a blank, and reads an image's alt twice when it repeats its link.
        ...Object.fromEntries(EXTRA_AXE_RULES.map((id) => [id, { enabled: true }])),
      },
    })
    .analyze();

  const out = results.violations.map((v) =>
    finding({
      category: "accessibility",
      rule: `axe:${v.id}`,
      severity: a11ySeverity(v.id, v.impact),
      title: v.help,
      detail: `${v.description} (${v.helpUrl})`,
      pageUrl: url,
      evidence: v.nodes
        .slice(0, 5)
        .map((n) => n.target.join(" "))
        .join("\n"),
      count: v.nodes.length,
    }),
  );
  // Practice-site run (the-internet, /accessibility_issues): axe left every contrast check "incomplete"
  // because another element overlapped the page, so light grey #ccc text on white was never reported.
  // For those, the contrast is worked out from the text colour and the background behind it.
  const unsure = results.incomplete.find((v) => v.id === "color-contrast");
  if (unsure && !results.violations.some((v) => v.id === "color-contrast")) {
    const sels = (unsure.nodes as { target: unknown[]; any: { message?: string }[] }[]).filter((n) => /overlapped|could not be determined/i.test(n.any?.[0]?.message ?? "")).map((n) => (n.target.length === 1 && typeof n.target[0] === "string" ? n.target[0] : "")).filter(Boolean).slice(0, 60);
    const low = sels.length ? (((await page.evaluate(`(${CONTRAST_JS})(${JSON.stringify(sels)})`).catch(() => [])) ?? []) as { sel: string; ratio: number; need: number; fg: string; bg: string }[]) : [];
    if (low.length) {
      out.push(
        finding({
          category: "accessibility",
          rule: "axe:color-contrast",
          severity: "medium",
          title: "Elements must meet minimum color contrast ratio thresholds",
          detail: `Some text is too faint to read easily. The accessibility checker (axe) could not decide here because another element overlaps the page, so the contrast was worked out from the text colour and the background colour behind it: ${low
            .slice(0, 3)
            .map((l) => `${l.fg} on ${l.bg} is ${l.ratio.toFixed(2)}:1 (needs ${l.need}:1)`)
            .join("; ")}. Make the text darker or the background lighter.`,
          pageUrl: url,
          evidence: low
            .slice(0, 5)
            .map((l) => `${l.sel}  ${l.ratio.toFixed(2)}:1`)
            .join("\n"),
          count: low.length,
        }),
      );
    }
  }
  // Mark the elements of the worse problems, so their picture shows them outlined.
  for (const [i, v] of results.violations.entries()) {
    if (out[i].severity === "low" || out[i].severity === "info") continue;
    const kind = `axe-${v.id}`;
    if (await markSelectors(page, selectorsOf(v.nodes as { target: unknown[] }[]), kind)) out[i].marked = kind;
  }
  return out;
}

/** WCAG 2.2 target size (24 x 24 px, with axe's spacing and inline-link exceptions), run at phone width. */
export async function tapTargetFindings(page: Page, url: string): Promise<Finding[]> {
  const results = await new AxeBuilder({ page: page as unknown as AxePage }).withRules(["target-size"]).analyze();
  const all = results.violations.flatMap((v) => v.nodes);
  // Round 11 (Lucky B3): spans in a PDF preview, page thumbnails, canvases and editors are not the
  // page's buttons: only the page's own controls are measured.
  const inPreview = (await page
    .evaluate(
      ([sels, preview]) =>
        sels.map((sel) => {
          try {
            const el = document.querySelector(sel);
            return Boolean(el && el.closest(preview));
          } catch {
            return false;
          }
        }),
      [all.map((n) => String(n.target[0] ?? "")), PREVIEW_SELECTOR] as [string[], string],
    )
    .catch(() => all.map(() => false))) as boolean[];
  const nodes = all.filter((_, i) => !inPreview[i]);
  if (!nodes.length) return [];
  const marked = await markSelectors(page, selectorsOf(nodes as { target: unknown[] }[]), "tap-targets");
  return [
    finding({
      category: "mobile",
      rule: "small-tap-targets",
      severity: "low",
      title: `${nodes.length} tap target(s) too small or too close together on phones`,
      detail:
        "Buttons and links should be at least 24 x 24 px, or have enough space around them, so they can be tapped without hitting a neighbour (WCAG 2.2, 2.5.8).",
      pageUrl: url,
      evidence: nodes
        .slice(0, 8)
        .map((n) => n.target.join(" "))
        .join("\n"),
      count: nodes.length,
      ...(marked ? { marked: "tap-targets" } : {}),
    }),
  ];
}
