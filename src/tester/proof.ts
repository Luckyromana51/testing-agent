import type { ToolTask, TypeProof } from "../tools/types.js";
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
  const names = cs.slice(0, n).map((c) => `${c.title} (${c.status === "blocked" ? "could not test" : c.status})`);
  return names.join("; ") + (cs.length > n ? `; and ${cs.length - n} more` : "");
};

/** One row's result from its cases: failed, passed with its log, could not test, or not applicable. */
function rowOf(type: string, cs: CaseResult[], none: { status: TypeProof["status"]; why: string }): TypeProof {
  const ran = cs.filter((c) => c.status !== "skipped");
  if (!ran.length) {
    const skipped = cs.find((c) => c.status === "skipped");
    return { type, status: skipped ? "not-run" : none.status, proof: skipped ? skipped.actual : none.why };
  }
  const failed = count(ran, "failed");
  const passed = count(ran, "passed");
  const blocked = count(ran, "blocked");
  const status: TypeProof["status"] = failed ? "fails" : passed ? "passes" : "not-run";
  return {
    type,
    status,
    proof: `${ran.length} task${ran.length === 1 ? "" : "s"}, ${steps(ran)} steps, each with a picture: ${list(ran)}. ${passed} passed, ${failed} failed${blocked ? `, ${blocked} could not test` : ""}.`,
    shots: shotsOf(ran),
  };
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
        status: reviews.some((r) => r.issues.some((i) => i.severity !== "info") || r.looksBroken) ? "fails" : "passes",
        proof: `${reviews.length} page${reviews.length === 1 ? "" : "s"} looked at like a first-time visitor (desktop and phone, ${reviews[0].by === "ai" ? "by the AI model" : "by GLV's rules: no AI model was set"}): ${reviews
          .slice(0, 4)
          .map((r) => `${r.url} (${r.issues.length ? `${r.issues.length} issue${r.issues.length === 1 ? "" : "s"}` : "no issues"})`)
          .join("; ")}. Checked: purpose clear in 5 seconds, main button, menu, trust signals, broken layout.`,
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
  ];
  const tasks: ToolTask[] = cs.map((c) => ({
    title: c.title,
    status: c.status,
    steps: c.steps.length,
    checked: c.actual,
    ...((): { screenshot?: string } => {
      const s = [...c.steps].reverse().find((x) => x.screenshot)?.screenshot;
      return s ? { screenshot: s } : {};
    })(),
  }));
  return { types, tasks };
}
