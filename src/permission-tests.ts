import type { PermissionKind } from "./permission.js";
import type { ToolInfo } from "./tools/types.js";

/*
 * Round 11 (Lucky C-B2: "one approval screen for every test that needs permission"). Every test that
 * needs the client's written permission (or the owner unlock on GLV's own system), grouped by the kind
 * of permission, each with its safe limits, and whether this project has it today. The gates do not
 * change: the proof is checked before every test, and these tests start only when someone presses
 * Start, never on the schedule. Frontend-safe (types only), so the web page uses it too.
 */

export interface PermissionTest {
  name: string;
  /** Its safe limits, in a person's words. */
  limit: string;
}

export interface PermissionGroup {
  kind: PermissionKind;
  label: string;
  /** What the permission lets the tests do. */
  what: string;
  tests: PermissionTest[];
  /** "unlocked" while an active permission of this kind covers the project. */
  status: "unlocked" | "locked";
  until?: string;
  /** The permission's own limits, when unlocked. */
  limits?: string;
}

const LABEL: Record<PermissionKind, string> = { load: "Load tests", attack: "Attack and penetration tests", changes: "Checks that change data" };
const WHAT: Record<PermissionKind, string> = {
  load: "Many simulated visitors at once, to find the point where the site slows or breaks.",
  attack: "Security tests that try to break in. They only read: nothing is changed or deleted.",
  changes: "Tests that create or change test data on a live system (on a test copy, tick \"test copy\" instead).",
};

/** Tests that need a permission but are not tools of their own (load shapes, data-changing checks). */
const EXTRA: Record<PermissionKind, PermissionTest[]> = {
  load: [
    { name: "Stress test (k6, 5 steps up to the breaking point)", limit: "stops at the permission's user limit" },
    { name: "Spike test (k6, a sudden rush, then back)", limit: "stops at the permission's user limit" },
    { name: "Soak test (k6, steady for the whole time)", limit: "stops at the permission's minute limit" },
  ],
  attack: [],
  changes: [
    { name: "Account lockout (wrong passwords on a spare account)", limit: "the spare account you mark for it, 10 wrong passwords" },
    { name: "File upload safety (harmless HTML and SVG test files)", limit: "harmless test files only, removed afterwards" },
    { name: "Mass assignment (extra fields such as role=admin on a save)", limit: "puts back what changed, deletes records it made" },
    { name: "Password reset and Salesforce guest checks", limit: "the test account and reading only" },
  ],
};

/** One line on a tool's own limits, from its options' defaults. */
function toolLimit(t: ToolInfo): string {
  const users = (t.options ?? []).find((o) => o.id === t.limits?.users || /users/i.test(o.id))?.default;
  const minutes = (t.options ?? []).find((o) => o.id === t.limits?.minutes || /minutes/i.test(o.id))?.default;
  const parts = [users ? `${users} users by default` : "", minutes ? `${minutes} minutes by default` : ""].filter(Boolean);
  return parts.length ? `${parts.join(", ")}, never over the permission's limits` : t.permission === "attack" ? "reads only; stops at the permission's minute limit" : "within the permission's limits";
}

/** The approval screen's groups for a project. Pure, for tests. */
export function permissionGroups(tools: ToolInfo[], permissions: { kinds: PermissionKind[]; status: string; until?: string; maxUsers?: number; maxMinutes?: number }[]): PermissionGroup[] {
  return (["load", "attack", "changes"] as PermissionKind[]).map((kind) => {
    const own = tools.filter((t) => t.permission === kind).map((t) => ({ name: t.name, limit: toolLimit(t) }));
    const active = permissions.find((p) => p.status === "active" && p.kinds.includes(kind));
    return {
      kind,
      label: LABEL[kind],
      what: WHAT[kind],
      tests: [...own, ...EXTRA[kind]],
      status: active ? "unlocked" : "locked",
      ...(active?.until ? { until: active.until } : {}),
      ...(active ? { limits: `up to ${active.maxUsers ?? "?"} users at once, ${active.maxMinutes ?? "?"} minutes a test` } : {}),
    };
  });
}
