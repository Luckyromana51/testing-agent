import { featuresNamed } from "./tester/feature-detect.js";
import type { ProductType, TestPlan } from "./types.js";

/*
 * Round 9 (Lucky: "a visible test plan (purpose, users, main journeys, risks) that the owner can
 * edit, and requirements input that turns requirements into tests with expected results").
 *
 * The plan is the project's own: the tool drafts it from what the last test found (the site's
 * purpose, its pages, its tasks and its problems), the owner edits it, and every later test uses it:
 * the journeys and risks become the exploratory agent's goals, and the requirements become tasks
 * with expected results.
 */

/** Who usually uses each kind of product, for a first draft. */
const USERS: Record<ProductType, string[]> = {
  website: ["A first-time visitor who wants to know what the company does", "A possible client who wants to get in touch or book a meeting", "A visitor on a phone with a slow connection"],
  ecommerce: ["A shopper looking for a product", "A returning customer who signs in", "A shopper on a phone"],
  webapp: ["A new user signing up", "A signed-in user doing their daily work", "An administrator managing users"],
  saas: ["A new user on a free trial", "A paying user doing their daily work", "An account owner managing billing and team members"],
  crm: ["A sales person working their leads", "A manager watching the pipeline and dashboards", "An administrator managing users, roles and fields"],
  api: ["A developer calling the API with a valid key", "A client app with an expired or wrong key"],
  code: ["A developer changing the code", "The build and deploy pipeline"],
  android: ["A new user installing the app", "A signed-in user on a slow phone"],
  ios: ["A new user installing the app", "A signed-in user on an older iPhone"],
};

/** The usual main journeys of each kind of product. */
const JOURNEYS: Record<ProductType, string[]> = {
  website: ["Open the home page and understand what the company does", "Find a service and read about it", "Send the contact form", "Book a meeting"],
  ecommerce: ["Search for a product and open it", "Add a product to the cart and change the quantity", "Go to checkout (stop before paying)", "Sign in and see past orders"],
  webapp: ["Sign up and sign in", "Do the main task of the app", "Search and filter records", "Sign out and check signed-in pages stay closed"],
  saas: ["Sign up for a trial and sign in", "Do the main task of the product", "Invite a team member", "Open billing (no payment)"],
  crm: ["Sign in and open the dashboard", "Create, edit and delete a lead (test copy)", "Search and filter leads", "Move a deal along the pipeline", "Import and export contacts"],
  api: ["Call each endpoint with a valid key", "Call with a wrong key and get 401", "Send bad input and get a clear error"],
  code: ["Build the project", "Run the tests"],
  android: ["Open the app and sign in", "Do the main task", "Go offline and back online"],
  ios: ["Open the app and sign in", "Do the main task", "Go offline and back online"],
};

/** The usual risks of each kind of product. */
const RISKS: Record<ProductType, string[]> = {
  website: ["Contact or booking form loses enquiries", "Pages load slowly on phones", "Broken links or missing pages", "Privacy and cookie rules not met"],
  ecommerce: ["Cart total or discount is wrong", "Checkout fails", "Payment page not secure", "Stock or price shown wrong"],
  webapp: ["One user can see another user's data", "Data is lost after a save", "Sign-in or session problems", "Errors after a server failure"],
  saas: ["One account can see another account's data", "Billing or plan limits wrong", "Data is lost after a save", "Sign-in or session problems"],
  crm: ["A role can see or change records it should not", "Dashboard numbers do not match the records", "Duplicates are created", "Import or export loses data", "Personal data cannot be exported or deleted on request"],
  api: ["An endpoint works without a key", "Bad input crashes the server", "Responses leak personal data"],
  code: ["Known security holes in packages", "Secrets in the code", "Tests do not cover the main code"],
  android: ["Crashes on older phones", "Personal data stored unprotected", "Sign-in problems"],
  ios: ["Crashes on older iPhones", "Personal data stored unprotected", "Sign-in problems"],
};

/** Text into clean lines: no bullets or numbers, no empty or repeated lines, at most max. */
export function planLines(text: string | undefined, max = 20): string[] {
  const seen = new Set<string>();
  return (text ?? "")
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*([-*•]|\d+[.)])\s*/, "").trim().slice(0, 300))
    .filter((l) => l.length >= 3 && !seen.has(l.toLowerCase()) && seen.add(l.toLowerCase()))
    .slice(0, max);
}

/** What the last test found, for a draft: the site's purpose, its pages, tasks and problems. */
export interface PlanSource {
  purpose?: string;
  /** The tasks the AI tester ran (their titles and kinds). */
  tasks?: { kind: string; title: string; status: string }[];
  /** The problems found, by title. */
  problems?: { title: string; severity: string }[];
  /** Top menu entries of the site. */
  menu?: string[];
}

/** Turns a task's kind into a journey a person would name, or undefined. */
const KIND_JOURNEY: Record<string, string> = {
  "contact-submit": "Send the contact form",
  "contact-validation": "Send the contact form with missing details and see the warnings",
  "book-meeting": "Book a meeting",
  search: "Search the site and open a result",
  login: "Sign in",
  "signup-validation": "Sign up",
  "upload-convert": "Upload a file, convert it and download the result",
  "cart-checkout": "Add a product to the cart and go to checkout (stop before paying)",
  "store-journey": "Store journey: add products, remove one in the cart, go to checkout (stop before paying)",
  "main-menu": "Use the main menu to reach every section",
  "create-edit-delete": "Create, edit and delete a record (test copy)",
  "open-record": "Open a record",
  "filters-sort": "Filter and sort a list",
  "forgot-password": "Reset a forgotten password",
};

/**
 * A first draft of the plan, from the product type and what the last test found. The owner edits
 * it; a draft is marked so the page can say so. Pure, for tests.
 */
export function draftPlan(type: ProductType, name: string, src: PlanSource = {}): TestPlan {
  const journeys = [...new Set((src.tasks ?? []).map((t) => KIND_JOURNEY[t.kind]).filter(Boolean))];
  // Round 11 (Lucky A3): after a test, a usual journey whose feature the site does not have ("Book a
  // meeting" on a site with no booking) is left out of the draft: only what the site can do is planned.
  const tested = (src.tasks ?? []).filter((t) => t.status !== "skipped");
  const hasFeature = (j: string) => {
    const named = featuresNamed(j);
    if (!named.length || !tested.length) return true;
    return named.every((f) => tested.some((t) => f.words.test(`${t.title} ${KIND_JOURNEY[t.kind] ?? ""}`)));
  };
  for (const j of JOURNEYS[type]) if (journeys.length < 6 && !journeys.some((x) => x.toLowerCase() === j.toLowerCase()) && hasFeature(j)) journeys.push(j);
  const found = (src.problems ?? [])
    .filter((p) => p.severity === "critical" || p.severity === "high" || p.severity === "medium")
    .slice(0, 3)
    .map((p) => `Seen in the last test: ${p.title}`);
  const failing = (src.tasks ?? []).filter((t) => t.status === "failed").slice(0, 2).map((t) => `Failed in the last test: ${t.title}`);
  return {
    purpose: src.purpose?.trim() || `${name}: what it is for, in one line (the tool fills this in after the first test).`,
    users: USERS[type].join("\n"),
    journeys: journeys.slice(0, 8).join("\n"),
    risks: [...RISKS[type], ...failing, ...found].slice(0, 8).join("\n"),
    requirements: "",
    draft: true,
  };
}

/** The owner's edit, cleaned: plain text, lines kept, sizes capped. Throws on a wrong shape. */
export function cleanPlan(input: unknown, by?: string): TestPlan {
  if (!input || typeof input !== "object") throw new Error("Send the plan as purpose, users, journeys, risks and requirements.");
  const b = input as Record<string, unknown>;
  const text = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\r\n/g, "\n").slice(0, max).trim() : "");
  const plan: TestPlan = {
    purpose: text(b.purpose, 500),
    users: planLines(text(b.users, 3000), 12).join("\n"),
    journeys: planLines(text(b.journeys, 4000), 15).join("\n"),
    risks: planLines(text(b.risks, 4000), 15).join("\n"),
    requirements: planLines(text(b.requirements, 6000), 20).join("\n"),
    updatedAt: new Date().toISOString(),
    ...(by ? { by } : {}),
  };
  if (!plan.purpose && !plan.journeys && !plan.risks && !plan.requirements) throw new Error("The plan is empty: write at least the purpose or one journey.");
  return plan;
}

/**
 * The plan as goals for the exploratory agent: each journey is tried, each risk is looked for.
 * Pure, for tests.
 */
export function planGoals(plan: TestPlan | undefined, max = 5): string[] {
  if (!plan) return [];
  const j = planLines(plan.journeys).map((l) => `Journey: ${l}. Do it like a real user and report anything that stops it or looks wrong.`);
  const r = planLines(plan.risks)
    .filter((l) => !/^(seen|failed) in the last test:/i.test(l))
    .map((l) => `Risk: ${l}. Look for signs of it on the screens you can reach, without changing real data.`);
  // Journeys first (they are what users do), then risks, alternating once both run short.
  const out: string[] = [];
  for (let i = 0; out.length < max && (i < j.length || i < r.length); i++) {
    if (j[i]) out.push(j[i]);
    if (out.length < max && r[i] && i < 2) out.push(r[i]);
  }
  return out.slice(0, max);
}
