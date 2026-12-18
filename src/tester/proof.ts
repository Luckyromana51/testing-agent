import type { ToolTask, TypeProof } from "../tools/types.js";
import { TOOL_ERROR_TEXT } from "./flows.js";
import type { CaseKind, CaseResult, TesterReport } from "./types.js";

/*
 * Proof for "Tested like a human" (Lucky, December 2026). The appendix said every AI row "Passed"
 * with the same text, and "File conversion output checks: Passed" on a company site with no file
 * conversion. Now each row says what was really done (which tasks, how many steps, what was
 * checked, with pictures), "Not applicable" when the site has nothing for it, and "Could not test"
 * when it should have run but could not.
 */

const FLOW_KINDS: CaseKind[] = [
  "login",
  "login-wrong-password",
  "logout",
  "forgot-password",
  "signup-validation",
  "contact-validation",
  "contact-submit",
  "newsletter",
  "search",
  "search-nothing",
  "filters-sort",
  "pagination",
  "cart-checkout",
  "store-journey",
  "tool-claim",
  "tool-controls",
  "tool-keyboard",
  "tool-browser",
  "cookie-banner",
  "chat-widget",
  "modal",
  "form-formats",
  "book-meeting",
  "main-menu",
  // Round 7: signed-in features, form combinations and error handling, emails.
  "open-record",
  "signed-out-blocked",
  "role-access",
  "create-edit-delete",
  "forgot-password-link",
  "form-combos",
  "form-offline",
  "form-server-error",
  "email-arrives",
  "slow-server",
  "retry-after-error",
  "double-submit",
  "cart-quantity",
  "cart-coupon",
  "shop-catalogue",
  "keyboard-form",
  // Round 9: state tests and the CRM suite.
  "form-timeout",
  "refresh-after-submit",
  "back-after-submit",
  "session-timeout",
  "two-tabs",
  "crm-duplicates",
  "crm-search",
  "crm-export",
  "crm-import",
  "crm-pipeline",
  "crm-bulk",
  "crm-notes",
  "crm-notify",
  "crm-field-rules",
  "crm-dashboard",
  "crm-privacy",
  // Round 12 (Lucky B14, B15): odd search text, 3D views, each control of a page.
  "search-hostile",
  "canvas-3d",
  "page-controls",
];

const steps = (cs: CaseResult[]) => cs.reduce((n, c) => n + c.steps.length, 0);
const count = (cs: CaseResult[], s: CaseResult["status"]) => cs.filter((c) => c.status === s).length;
const shotsOf = (cs: CaseResult[]) =>
  cs
    .filter((c) => c.status !== "skipped")
    .map((c) => [...c.steps].reverse().find((s) => s.screenshot)?.screenshot)
    .filter((x): x is string => Boolean(x))
    .slice(0, 4);
const list = (cs: CaseResult[], n = 5) => {
  const names = cs.slice(0, n).map((c) => `${c.title} (${c.status === "blocked" ? (/^Needs manual check/i.test(c.actual) ? "needs manual check" : "could not test") : c.status})`);
  return names.join("; ") + (cs.length > n ? `; and ${cs.length - n} more` : "");
};

/** One row's result from its cases: failed, passed with its log, could not test, or not applicable. */
function rowOf(type: string, cs: CaseResult[], none: { status: TypeProof["status"]; why: string }): TypeProof {
  // Round 11 (Lucky C1: our crash "moved Regression to needs a person"): a task stopped by our own
  // program error says nothing about the site, so it does not change a type's result.
  const ran = cs.filter((c) => c.status !== "skipped" && !c.actual.startsWith(TOOL_ERROR_TEXT));
  if (!ran.length) {
    const skipped = cs.find((c) => c.status === "skipped");
    // Round 11 (A3): a task whose feature the site does not have is "Not applicable", not "Not run".
    if (skipped && cs.every((c) => c.status === "skipped" && /^Not applicable/i.test(c.actual))) return { type, status: "not-applicable", proof: skipped.actual };
    return { type, status: skipped ? "not-run" : none.status, proof: skipped ? skipped.actual : none.why };
  }
  const failed = count(ran, "failed");
  const passed = count(ran, "passed");
  const blocked = count(ran, "blocked");
  // Round 8 (Lucky): "Passed" only when every task that ran was done and passed. Some done and some
  // not is "Partial"; none done is "Could not test".
  const status: TypeProof["status"] = failed ? "fails" : passed && blocked ? "partial" : passed ? "passes" : "not-run";
  return {
    type,
    status,
    proof: `${ran.length} task${ran.length === 1 ? "" : "s"}, ${steps(ran)} steps, each with a picture: ${list(ran)}. ${passed} passed, ${failed} failed${blocked ? `, ${blocked} could not test` : ""}.`,
    shots: shotsOf(ran),
  };
}

/*
 * Round 8 (Lucky: "stronger positive, negative, regression, smoke and sanity tests"): the tasks the
 * tester really did, sorted into the testing types of the handbook, so each type's row shows its own
 * log. A type with no task in this test gets no row here (its other checks decide its result).
 */
const POSITIVE: CaseKind[] = ["upload-convert", "upload-several", "login", "logout", "contact-submit", "newsletter", "search", "filters-sort", "pagination", "cart-checkout", "store-journey", "cookie-banner", "chat-widget", "modal", "book-meeting", "main-menu", "open-record", "create-edit-delete", "forgot-password", "email-arrives"];
const NEGATIVE: CaseKind[] = ["upload-wrong-type", "upload-nothing", "upload-edge", "login-wrong-password", "signup-validation", "contact-validation", "contact-spam", "search-nothing", "form-formats", "form-combos", "signed-out-blocked", "role-access", "forgot-password-link", "cart-quantity", "cart-coupon", "search-hostile"];
/** The critical paths: the site's main task of each kind, the first thing to check after a release. */
export const SMOKE: CaseKind[] = ["main-menu", "upload-convert", "login", "cart-checkout", "contact-submit", "search", "open-record"];
const ERRORS: CaseKind[] = ["form-offline", "form-server-error", "slow-server", "retry-after-error", "form-timeout"];
/** Round 9 (Lucky: "refresh or back after submit, session timeout"): what happens to state after a send. */
const STATE: CaseKind[] = ["refresh-after-submit", "back-after-submit", "session-timeout", "two-tabs", "double-submit"];
const CRM: CaseKind[] = ["crm-duplicates", "crm-search", "crm-export", "crm-import", "crm-pipeline", "crm-bulk", "crm-notes", "crm-notify", "crm-field-rules", "crm-dashboard", "crm-privacy"];

/** A pairwise form task: two or more wrong fields at once, one of them a wrong value typed in (not only empty fields). Pure, for tests. */
export function isRealPairwise(c: Pick<CaseResult, "id" | "title">): boolean {
  if (!/^pair\d/.test(c.id)) return false;
  const inner = (/\(([^)]*)\)\s*$/.exec(c.title)?.[1] ?? "").split(";")[0];
  const parts = inner.split(/,\s*/);
  const wrong = parts.filter((p) => !/filled in$/.test(p));
  return wrong.length >= 2 && wrong.some((p) => /"/.test(p));
}

function typeRows(cs: CaseResult[], report: TesterReport): TypeProof[] {
  const of = (kinds: CaseKind[]) => cs.filter((c) => kinds.includes(c.kind));
  const smoke = SMOKE.map((k) => cs.find((c) => c.kind === k && c.status !== "skipped")).filter((c): c is CaseResult => Boolean(c));
  const groups: [string, CaseResult[]][] = [
    ["Positive testing", of(POSITIVE)],
    ["Negative testing", of(NEGATIVE)],
    ["Smoke testing", smoke],
    ["Exploratory testing", of(["ai-goal"])],
    ["Error handling (pages and tools)", of(ERRORS)],
    // Round 9 (Lucky: "Pairwise: Passed and Race conditions: Passed come from empty-field and
    // no-internet tests. Map only real tests"): a double press that really happened, and form
    // combinations with two wrong fields at once (one of them a wrong value typed in), that ran.
    ["Race conditions", cs.filter((c) => c.kind === "double-submit" && c.pressedTwice)],
    ["Business logic (stores)", of(["cart-quantity", "cart-coupon", "shop-catalogue"])],
    ["Keyboard-only journeys (accessibility)", of(["keyboard-form", "tool-keyboard"])],
    // Round 11 (Lucky B9 to B12): each tool's awkward files, own controls and promises.
    ["Edge-case files (password, damaged, empty, long, odd names, limits)", of(["upload-edge"])],
    ["Control coverage (each button and option of a tool)", of(["tool-controls"])],
    // Round 12 (Lucky: "test every control: category filters, Save, AI assistant"; B14; B15).
    ["Control coverage (filters, Save, assistant and other buttons of a page)", of(["page-controls"])],
    ["Input handling (odd and hostile text in the search box)", of(["search-hostile"])],
    ["3D and canvas journeys (drag, wheel, keyboard, WebGL off)", of(["canvas-3d"])],
    ["Claim testing (what the page promises)", of(["tool-claim"])],
    ["Cross-browser tasks (Firefox and WebKit)", of(["tool-browser"])],
    ["State tests (refresh, Back, session timeout, double send)", of(STATE).filter((c) => c.kind !== "double-submit" || c.pressedTwice)],
    ["CRM suite (test copy, cleaned up)", of(CRM)],
    ["Test data per field type", cs.filter((c) => c.kind === "form-formats" || (c.kind === "form-combos" && isRealPairwise(c)))],
    ["Pairwise / combinatorial for forms", cs.filter((c) => c.kind === "form-combos" && isRealPairwise(c) && c.status !== "blocked")],
  ];
  const out = groups.filter(([, g]) => g.some((c) => c.status !== "skipped")).map(([type, g]) => rowOf(type, g, { status: "not-applicable", why: "" }));
  // Regression: the tasks that failed in the last AI test, done again.
  const ch = report.changes;
  if (ch && ch.newFailures.length + ch.nowPassing.length + ch.stillFailing.length) {
    out.push({
      type: "Regression testing",
      status: ch.newFailures.length || ch.stillFailing.length ? "fails" : "passes",
      proof: `Compared with the last AI test: ${ch.newFailures.length} new failure${ch.newFailures.length === 1 ? "" : "s"}${ch.newFailures.length ? ` (${ch.newFailures.slice(0, 3).join("; ")})` : ""}, ${ch.nowPassing.length} now passing, ${ch.stillFailing.length} still failing.`,
    });
  }
  return out;
}

export function proofOf(report: TesterReport): { types: TypeProof[]; tasks: ToolTask[] } {
  const cs = report.cases;
  const uploads = cs.filter((c) => c.kind.startsWith("upload-"));
  const goals = cs.filter((c) => c.kind === "ai-goal");
  const flows = cs.filter((c) => FLOW_KINDS.includes(c.kind));
  const outputs = uploads.flatMap((c) => c.outputs);
  const conversion = rowOf("File conversion output checks", uploads, { status: "not-applicable", why: "Not applicable: the site has no file upload or conversion." });
  if (conversion.status !== "not-applicable" && outputs.length) {
    conversion.proof += ` ${outputs.length} output file${outputs.length === 1 ? "" : "s"} opened and checked: ${outputs
      .slice(0, 3)
      .map((o) => `${o.name} (${o.type}${o.pages ? `, ${o.pages} page${o.pages === 1 ? "" : "s"}` : ""}: ${o.checks.map((k) => k.text).slice(0, 3).join(", ")})`)
      .join("; ")}.`;
  }
  const reviews = report.reviews;
  const review: TypeProof = reviews.length
    ? {
        type: "AI visual and usability review",
        // Round 8 (Lucky): "Passed (rules, no AI)" is weak proof: without an AI model nobody really looked, so a person must.
        status: reviews.some((r) => r.issues.some((i) => i.severity !== "info") || r.looksBroken) ? "fails" : reviews[0].by === "ai" ? "passes" : "manual",
        proof: `${reviews.length} page${reviews.length === 1 ? "" : "s"} looked at like a first-time visitor (desktop and phone, ${reviews[0].by === "ai" ? "by the AI model" : "by GLV's rules: no AI model was set"}): ${reviews
          .slice(0, 4)
          .map((r) => `${r.url} (${r.issues.length ? `${r.issues.length} issue${r.issues.length === 1 ? "" : "s"}` : "no issues"})`)
          .join("; ")}. Checked: purpose clear in 5 seconds, main button, menu, trust signals, broken layout.${reviews[0].by === "ai" ? "" : " Needs manual check: GLV's rules can measure the layout, but only a person (or an AI model) can judge how it looks. Look at the pictures."}`,
        shots: reviews.flatMap((r) => report.site.pages.find((p) => p.url === r.url)?.screenshot ?? []).slice(0, 4),
      }
    : { type: "AI visual and usability review", status: "off", proof: "Not part of this test: the first-time-visitor review was switched off." };
  const types: TypeProof[] = [
    rowOf("AI task testing (human-like tester)", cs, { status: "not-applicable", why: "Not applicable: the tester found nothing a visitor could try on these pages (no forms, uploads, search, menu, chat or booking)." }),
    conversion,
    // Round 7 (Lucky): the exploratory agent runs by default, with its own goals when none are given.
    rowOf("AI exploratory agent", goals, { status: "off", why: "Not part of this test: the exploratory agent was switched off." }),
    rowOf("Auto-detected user flows", flows, { status: "not-applicable", why: "Not applicable: no sign-in, forms, search, menu, chat, booking, cart or pop-ups were found to try." }),
    review,
    ...(cs.some((c) => c.kind === "requirement" || c.id.startsWith("req"))
      ? [rowOf("Owner's requirements", cs.filter((c) => c.kind === "requirement" || c.id.startsWith("req")), { status: "not-applicable", why: "No requirements were given." })]
      : []),
    ...typeRows(cs, report),
  ];
  const tasks: ToolTask[] = cs.map((c) => ({
    title: c.title,
    kind: c.kind,
    status: c.status,
    ...(c.status === "blocked" && /^Needs manual check/i.test(c.actual) ? { manual: true } : {}),
    ...(c.actual.startsWith(TOOL_ERROR_TEXT) ? { toolError: true } : {}),
    steps: c.steps.length,
    checked: c.actual,
    ...((): { screenshot?: string } => {
      // Round 9: a failed task shows the picture of the step that failed.
      const s = (c.status === "failed" ? c.steps.find((x) => !x.ok && x.screenshot)?.screenshot : undefined) ?? [...c.steps].reverse().find((x) => x.screenshot)?.screenshot;
      return s ? { screenshot: s } : {};
    })(),
  }));
  return { types, tasks };
}
