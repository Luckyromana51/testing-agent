import { z } from "zod";
import type { Brain } from "./llm.js";
import { tryAsk } from "./llm.js";
import type { SiteMap, TestCase } from "./types.js";

/*
 * Plan (AI): the model reads what the explorer found and the cases the rules already wrote, and
 * adds the cases a thoughtful tester would add for this particular site ("the converter says it
 * keeps the picture order: upload 3 pictures and check the order"). Each one becomes a goal for
 * the exploratory tester, with a small step budget.
 */

const Plan = z.object({
  cases: z
    .array(
      z.object({
        title: z.string().describe("Short test case name."),
        why: z.string().describe("Why a tester would run it on this site, from what was found."),
        page: z.number().describe("The page number to start on."),
        goal: z.string().describe("What to try, as an instruction to a tester in a browser."),
        expected: z.string().describe("What should happen if the site works."),
        severity: z.enum(["critical", "high", "medium", "low"]).describe("How bad it would be if it fails."),
      }),
    )
    .describe("2 to 6 extra test cases, most important first. Do not repeat the existing cases."),
});

/** Adds the AI's own test cases. Returns none without a model. */
export async function aiCases(brain: Brain, site: SiteMap, existing: TestCase[], budget: number, sendForms: boolean, log: (m: string) => void): Promise<TestCase[]> {
  const pages = site.pages.map((p, i) => `${i + 1}. ${p.url} [${p.kind}] ${p.purpose} — has: ${p.components.map((c) => c.label).join("; ") || "nothing special"}`).join("\n");
  const prompt = `Website: ${site.startUrl}
What it does: ${site.purpose}
Pages:
${pages}

Test cases already planned:
${existing.map((c) => `- ${c.title}`).join("\n") || "- none"}

Write the extra test cases a senior human tester would add for THIS site: its main tasks end to end, edge cases (big or odd inputs, many files, going back mid-way, double clicks), and anything the page promises ("keeps quality", "free", "no sign-up"). Name each case by the task a user does (convert a file, reorder pages, clear the list, change the sort), never by a slogan or a heading. ${sendForms ? "Forms may be sent (this is a test or own site)." : "Do not plan sending contact, sign-up or order forms: safe mode only checks them."} Never plan paying or placing orders.`;
  const plan = await tryAsk(brain, Plan, prompt, undefined, log);
  if (!plan) return [];
  return plan.cases.slice(0, 6).map((c, i) => {
    const start = site.pages[c.page - 1]?.url ?? site.startUrl;
    return {
      id: `ai${i + 1}`,
      kind: "ai-goal" as const,
      title: c.title.slice(0, 140),
      why: c.why.slice(0, 300),
      url: start,
      steps: [],
      expected: c.expected.slice(0, 300),
      severity: c.severity,
      by: "ai" as const,
      goal: c.goal.slice(0, 500),
      budget,
    };
  });
}

/** Cases from goals the tester typed ("try to break the sign-up form"), one per line. */
export function goalCases(goals: string, site: SiteMap, budget: number): TestCase[] {
  return goals
    .split(/\r?\n/)
    .map((g) => g.trim())
    .filter(Boolean)
    .slice(0, 5)
    .map((goal, i) => {
      // Start on the page the goal names, if one matches ("signup", "contact"...).
      // Round 9: a goal from the test plan ("Journey: Send the contact form. Do it like...") is named by its first sentence.
      const head = goal.replace(/\.\s.*$/, "");
      const words = head.toLowerCase().replace(/^(journey|risk):\s*/, "").split(/\W+/).filter((w) => w.length > 3);
      const start = site.pages.find((p) => words.some((w) => p.url.toLowerCase().includes(w) || p.kind.includes(w) || p.heading.toLowerCase().includes(w)))?.url ?? site.startUrl;
      return {
        id: `goal${i + 1}`,
        kind: "ai-goal" as const,
        title: head.slice(0, 140),
        why: /^(journey|risk):/i.test(goal) ? "From the project's test plan." : "A goal the tester gave the exploratory agent.",
        url: start,
        steps: [],
        expected: "The site handles everything the tester tries without breaking.",
        severity: "high" as const,
        by: "ai" as const,
        goal,
        budget,
      };
    });
}
