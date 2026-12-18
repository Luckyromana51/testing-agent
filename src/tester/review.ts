import path from "node:path";
import type { Browser } from "playwright";
import { z } from "zod";
import type { Brain } from "./llm.js";
import { tryAsk } from "./llm.js";
import type { PageInfo, PageReview, SiteMap } from "./types.js";

/*
 * The human eye: each key page is shown to the AI model at desktop and phone size, and it answers
 * as a first-time visitor and a tester would. Does it look broken, unprofessional or confusing? Is
 * the page's purpose clear in 5 seconds? Is the main button obvious? Is the menu clear? Can the
 * visitor trust it (contact details, about, reviews, policies)? Where is the friction?
 * Without a model, GLV's rules answer the questions they can measure.
 */

const Review = z.object({
  looksBroken: z.boolean().describe("True only if something is visibly broken: overlapping or cut-off text, missing images, a layout falling apart."),
  purposeClear: z.boolean().describe("Would a first-time visitor know what this page is for within 5 seconds?"),
  ctaObvious: z.boolean().describe("Is the main thing to do (the main button) easy to spot?"),
  navClear: z.boolean().describe("Is the menu clear and easy to use?"),
  firstImpression: z.string().describe("One sentence, as a first-time visitor would say it."),
  issues: z
    .array(
      z.object({
        title: z.string().describe("Short name of the problem."),
        severity: z.enum(["high", "medium", "low"]),
        why: z.string().describe("What a visitor would feel or do because of it."),
        fix: z.string().describe("A concrete change."),
      }),
    )
    .describe("Up to 5 real problems visible in the pictures (broken layout, unprofessional look, confusing copy, form friction, dead ends). Empty if none."),
});

/** Runs in the page: what the rules can measure about clarity, trust and breakage. */
const FACTS_JS = `(function () {
  var links = Array.from(document.querySelectorAll("a[href]"));
  var hrefs = links.map(function (a) { return (a.getAttribute("href") || "").toLowerCase() + " " + (a.innerText || "").toLowerCase(); });
  var has = function (re) { return hrefs.some(function (h) { return re.test(h); }); };
  var body = (document.body ? document.body.innerText : "").toLowerCase();
  var imgs = Array.from(document.images).filter(function (i) { return i.complete && i.naturalWidth === 0 && i.getAttribute("src"); }).length;
  var h1 = document.querySelector("h1");
  var internal = links.filter(function (a) { return a.href.indexOf(location.origin) === 0; }).length;
  return {
    contact: has(/contact|tel:|mailto:|whatsapp|wa\\.me/) || /\\+?\\d[\\d\\s-]{8,}\\d/.test(body),
    about: has(/about|our story|who we are|team/),
    reviews: /review|testimonial|rated|stars|trustpilot|google reviews|what our (customers|clients) say/.test(body),
    policies: has(/privacy|terms|refund|return|policy/),
    brokenImages: imgs,
    h1: h1 ? (h1.innerText || "").trim().slice(0, 120) : "",
    internalLinks: internal,
    sideScroll: document.documentElement.scrollWidth > window.innerWidth + 4,
    password: Boolean(document.querySelector("input[type=password]")),
  };
})()`;

interface Facts {
  contact: boolean;
  about: boolean;
  reviews: boolean;
  policies: boolean;
  brokenImages: number;
  /** Round 11: the page has a password box (a sign-in screen). */
  password?: boolean;
  h1: string;
  internalLinks: number;
  sideScroll: boolean;
}

/** Which pages get the human-eye review: the start page and the pages that matter most. */
export function pagesToReview(site: SiteMap, max: number): PageInfo[] {
  const rank: Record<string, number> = { home: 0, tool: 1, product: 2, pricing: 3, contact: 4, signup: 5, login: 6, checkout: 7, cart: 7, listing: 8 };
  return [...site.pages].sort((a, b) => (rank[a.kind] ?? 20) - (rank[b.kind] ?? 20)).slice(0, max);
}

export async function reviewPages(browser: Browser, brain: Brain, pages: PageInfo[], artifactsDir: string, log: (m: string) => void, signal?: AbortSignal): Promise<PageReview[]> {
  const out: PageReview[] = [];
  const context = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const page = await context.newPage();
  try {
    for (const [i, p] of pages.entries()) {
      signal?.throwIfAborted();
      try {
        await page.setViewportSize({ width: 1366, height: 900 });
        await page.goto(p.url, { waitUntil: "domcontentloaded", timeout: 30_000 });
        await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});
        const facts = (await page.evaluate(FACTS_JS)) as Facts;
        const desk = await page.screenshot({ type: "jpeg", quality: 60 });
        await page.setViewportSize({ width: 390, height: 844 });
        await page.waitForTimeout(500);
        const phoneFacts = (await page.evaluate(FACTS_JS)) as Facts;
        const phone = await page.screenshot({ type: "jpeg", quality: 60 });
        const { writeFile } = await import("node:fs/promises");
        await writeFile(path.join(artifactsDir, `tool-ai-tester-review-${i + 1}-desktop.jpg`), desk);
        await writeFile(path.join(artifactsDir, `tool-ai-tester-review-${i + 1}-phone.jpg`), phone);
        const cta = p.components.find((c) => c.kind === "main-cta");
        const nav = p.components.find((c) => c.kind === "nav");
        const rules: PageReview = {
          url: p.url,
          by: "rules",
          looksBroken: facts.brokenImages > 0 || phoneFacts.sideScroll,
          purposeClear: facts.h1.length >= 3 ? true : null,
          ctaObvious: cta ? Number(cta.meta?.top ?? 9999) < 700 : false,
          navClear: nav ? Number(nav.meta?.links ?? 0) >= 2 && Number(nav.meta?.links ?? 0) <= 12 : null,
          trust: { contact: facts.contact, about: facts.about, reviews: facts.reviews, policies: facts.policies },
          issues: [],
          firstImpression: facts.h1 ? `The page says "${facts.h1}".` : "The page has no main heading saying what it is.",
        };
        if (facts.brokenImages) rules.issues.push({ title: `${facts.brokenImages} picture(s) do not load`, severity: "medium", why: "Broken pictures make the site look abandoned.", fix: "Fix the picture addresses or remove them." });
        if (phoneFacts.sideScroll) rules.issues.push({ title: "On a phone the page scrolls sideways", severity: "medium", why: "Phone visitors see a cut-off page.", fix: "Find the element wider than the screen (often a table, image or long word) and limit its width." });
        if (!facts.h1) rules.issues.push({ title: "No main heading saying what the page is", severity: "low", why: "Visitors and search engines cannot tell the page's purpose at a glance.", fix: "Add one clear H1 that says what the page offers." });
        if (!cta && ["home", "tool", "product", "pricing"].includes(p.kind)) rules.issues.push({ title: "No clear main button", severity: "low", why: "Visitors are not told what to do next.", fix: "Add one prominent button for the main action, high on the page." });
        // Round 11 (Lucky A12: "'Dead end: no links' on a login screen is not a bug"): sign-in, sign-up
        // and password screens have no menu on purpose.
        const authScreen = ["login", "signup", "forgot-password", "account"].includes(p.kind) || facts.password;
        if (facts.internalLinks === 0 && !authScreen) rules.issues.push({ title: "Dead end: no links to the rest of the site", severity: "medium", why: "Visitors who land here cannot go anywhere else.", fix: "Add the site menu and a link back to the home page." });
        const ai = await tryAsk(
          brain,
          Review,
          `These are screenshots of ${p.url} (a ${p.kind} page: ${p.purpose}), first at desktop size, then on a phone. Look at them as a first-time visitor and as a careful tester. Report only what you can see.`,
          [
            { data: desk, type: "image/jpeg" },
            { data: phone, type: "image/jpeg" },
          ],
          log,
        );
        if (ai) {
          out.push({
            ...rules,
            by: "ai",
            looksBroken: ai.looksBroken || rules.looksBroken,
            purposeClear: ai.purposeClear,
            ctaObvious: ai.ctaObvious,
            navClear: ai.navClear,
            firstImpression: ai.firstImpression,
            // The rules' measured problems stay; the AI adds what only an eye sees.
            issues: [...rules.issues, ...ai.issues.slice(0, 5).filter((x) => !rules.issues.some((r) => r.title.toLowerCase() === x.title.toLowerCase()) && !(authScreen && /dead end|no (other )?links|nowhere (else )?to go/i.test(x.title)))],
          });
        } else out.push(rules);
        log(`Reviewed ${p.url} like a first-time visitor`);
      } catch (e) {
        log(`Could not review ${p.url}: ${(e as Error).message.split("\n")[0]}`);
      }
    }
  } finally {
    await context.close().catch(() => {});
  }
  return out;
}
