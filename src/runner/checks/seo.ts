import type { Page } from "playwright";
import type { Finding } from "../../types.js";
import { finding } from "../finding.js";

interface SeoFacts {
  title: string;
  description: string | null;
  h1Count: number;
  imagesWithoutAlt: string[];
  canonical: string | null;
  lang: string | null;
  viewport: string | null;
  robotsNoindex: boolean;
  ogTitle: string | null;
}

export async function collectSeoFacts(page: Page): Promise<SeoFacts> {
  // No named helper functions inside evaluate(): bundlers such as tsx/esbuild wrap them
  // in a __name() helper that does not exist in the browser.
  const metaSelectors = {
    description: 'meta[name="description"]',
    robots: 'meta[name="robots"]',
    viewport: 'meta[name="viewport"]',
    ogTitle: 'meta[property="og:title"]',
  };
  return page.evaluate((sel) => {
    const m: Record<string, string | null> = {};
    for (const [key, selector] of Object.entries(sel)) {
      m[key] = document.querySelector(selector)?.getAttribute("content") ?? null;
    }
    return {
      title: document.title.trim(),
      description: m.description,
      h1Count: document.querySelectorAll("h1").length,
      imagesWithoutAlt: Array.from(document.images)
        .filter((img) => !img.hasAttribute("alt"))
        .map((img) => img.currentSrc || img.src)
        .slice(0, 20),
      canonical: document.querySelector<HTMLLinkElement>('link[rel="canonical"]')?.href ?? null,
      lang: document.documentElement.getAttribute("lang"),
      viewport: m.viewport,
      robotsNoindex: /noindex/i.test(m.robots ?? ""),
      ogTitle: m.ogTitle,
    };
  }, metaSelectors);
}

export function seoFindings(url: string, f: SeoFacts): Finding[] {
  const out: Finding[] = [];
  const add = (
    rule: string,
    severity: Finding["severity"],
    title: string,
    detail: string,
    evidence?: string,
  ) => out.push(finding({ category: "seo", rule, severity, title, detail, pageUrl: url, evidence, ...(CARD[rule]?.(f) ?? {}) }));
  const source = "View the page source (Ctrl+U, or Cmd+Option+U on a Mac)";
  // Real steps, Expected and Actual for every SEO rule (Lucky, December 2026).
  const CARD: Record<string, (f: SeoFacts) => Pick<Finding, "steps" | "expected" | "actual">> = {
    "seo:title-missing": () => ({ steps: [`Open ${url}`, `${source} and search for <title>`, "There is no title, or it is empty"], expected: "The page has its own title of 10 to 70 characters.", actual: "The page has no title." }),
    "seo:title-length": (x) => ({ steps: [`Open ${url}`, "Look at the title on the browser tab (or <title> in the page source)", `It is ${x.title.length} characters long: "${x.title.slice(0, 70)}${x.title.length > 70 ? "…" : ""}"`], expected: "The title is 10 to 70 characters long.", actual: `The title is ${x.title.length} characters long (${x.title.length < 10 ? "too short" : "too long"}).` }),
    "seo:description-missing": () => ({ steps: [`Open ${url}`, `${source} and search for name="description"`, "There is no meta description"], expected: "The page has a meta description of 50 to 160 characters.", actual: "The page has no meta description." }),
    "seo:description-length": (x) => ({ steps: [`Open ${url}`, `${source} and search for name="description"`, `Count its characters: ${(x.description ?? "").length}`], expected: "The meta description is 50 to 160 characters long.", actual: `The meta description is ${(x.description ?? "").length} characters long (${(x.description ?? "").length < 50 ? "too short" : "too long"}).` }),
    "seo:h1-missing": () => ({ steps: [`Open ${url}`, "Right-click the main heading and choose Inspect, or search the page source for <h1", "There is no <h1> heading"], expected: "The page has one main <h1> heading.", actual: "The page has no <h1> heading." }),
    "seo:h1-multiple": (x) => ({ steps: [`Open ${url}`, "Search the page source for <h1", `There are ${x.h1Count}`], expected: "The page has one <h1> heading.", actual: `The page has ${x.h1Count} <h1> headings.` }),
    "seo:img-alt": (x) => ({ steps: [`Open ${url}`, "Right-click each picture and choose Inspect", `${x.imagesWithoutAlt.length} picture${x.imagesWithoutAlt.length === 1 ? " has" : "s have"} no alt="…" text`], expected: "Every meaningful picture has alt text.", actual: `${x.imagesWithoutAlt.length} picture${x.imagesWithoutAlt.length === 1 ? " has" : "s have"} no alt text.` }),
    "seo:canonical-missing": () => ({ steps: [`Open ${url}`, `${source} and search for rel="canonical"`, "There is none"], expected: 'The page names its main address with <link rel="canonical">.', actual: "The page has no canonical link." }),
    "seo:lang-missing": () => ({ steps: [`Open ${url}`, `${source} and look at the <html> tag at the top`, "It has no lang=\"…\""], expected: 'The <html> tag says the page\'s language (lang="en").', actual: "The <html> tag has no lang attribute." }),
    "seo:viewport-missing": () => ({ steps: [`Open ${url} on a phone`, "The page shows at desktop width and must be zoomed", `${source} and search for name="viewport": there is none`], expected: 'The page has <meta name="viewport" content="width=device-width, initial-scale=1">.', actual: "The page has no viewport tag, so phones show it zoomed out." }),
    "seo:noindex": () => ({ steps: [`Open ${url}`, `${source} and search for noindex`, 'It says <meta name="robots" content="noindex"> (or the server sends X-Robots-Tag: noindex)'], expected: "Pages meant to be found in Google do not say noindex.", actual: "The page tells search engines not to list it." }),
  };

  if (!f.title) {
    add(
      "seo:title-missing",
      "high",
      "Page has no title",
      "Search engines show the <title> as the result headline.",
    );
  } else if (f.title.length < 10 || f.title.length > 70) {
    add(
      "seo:title-length",
      "low",
      `Title is ${f.title.length < 10 ? "too short" : "too long"} (${f.title.length} characters)`,
      "Google shows about 60 characters of a title before cutting it off. Keep titles between 10 and 70 characters.",
      f.title,
    );
  }
  if (!f.description) {
    add(
      "seo:description-missing",
      "medium",
      "Missing meta description",
      'Add <meta name="description"> with 50 to 160 characters describing the page.',
    );
  } else if (f.description.length < 50 || f.description.length > 160) {
    add(
      "seo:description-length",
      "low",
      `Meta description is ${f.description.length < 50 ? "too short" : "too long"} (${f.description.length} characters)`,
      "Google shows about 160 characters of a description before cutting it off. Aim for 50 to 160.",
      f.description,
    );
  }
  if (f.h1Count === 0) {
    add("seo:h1-missing", "medium", "No <h1> heading", "Each page should have one main <h1> heading.");
  } else if (f.h1Count > 1) {
    add("seo:h1-multiple", "low", `${f.h1Count} <h1> headings`, "Use a single <h1> per page.");
  }
  if (f.imagesWithoutAlt.length) {
    add(
      "seo:img-alt",
      "medium",
      `${f.imagesWithoutAlt.length} image(s) without alt text`,
      "Alt text helps search engines and screen-reader users understand images.",
      f.imagesWithoutAlt.join("\n"),
    );
  }
  if (!f.canonical) {
    add(
      "seo:canonical-missing",
      "low",
      "No canonical URL",
      'Add <link rel="canonical"> to avoid duplicate-content issues.',
    );
  }
  if (!f.lang) {
    add(
      "seo:lang-missing",
      "low",
      "No lang attribute on <html>",
      'Set <html lang="en"> (or the right language).',
    );
  }
  if (!f.viewport) {
    add(
      "seo:viewport-missing",
      "high",
      "No viewport meta tag",
      'Without <meta name="viewport"> the page will not scale on phones, which hurts mobile ranking.',
    );
  }
  // Sign-in, sign-up, account, cart, checkout, search and thank-you pages are SUPPOSED to be noindex.
  const privatePage = /\/(log-?in|sign-?in|sign-?up|register|account|my-?account|dashboard|admin|wp-admin|cart|basket|checkout|search|thank-?you|password|reset|auth)\b/i.test(new URL(url).pathname);
  // Pages that are often left out of Google on purpose (a roadmap, a changelog, tag and author lists):
  // noindex there "needs review" by a person, not a High bug.
  const maybeOnPurpose = /\/(roadmap|changelog|change-log|release-notes|releases|status|beta|preview|draft|staging|test|demo|examples?|samples?|internal|tag|tags|category|categories|author|authors|feed|archive|archives|page\/\d+|privacy|terms|cookie|disclaimer|legal)\b/i.test(new URL(url).pathname);
  if (f.robotsNoindex && !privatePage) {
    add(
      "seo:noindex",
      maybeOnPurpose ? "low" : "high",
      maybeOnPurpose ? "Page is set to noindex: needs review (it may be on purpose)" : "Page is set to noindex",
      maybeOnPurpose
        ? "This page tells search engines not to list it. Pages like this are often left out of Google on purpose, so a person should confirm it: remove noindex only if the page should be found."
        : "This page tells search engines not to index it. Remove noindex if the page should be found.",
    );
  }
  if (!f.ogTitle) {
    add(
      "seo:og-missing",
      "info",
      "No Open Graph tags",
      "Add og:title, og:description and og:image so links look good when shared on social media and WhatsApp.",
    );
  }
  return out;
}
