import { couldNotAct } from "../manual-checks.js";
import type { Severity } from "../types.js";
import type { RunData } from "./runner.js";
import { TEST_COLOURS, type FileSet } from "./testfiles.js";
import { acceptVerdict, messageOf, sendGate, validationVerdict, type FormState } from "./forms.js";
import type { Action, CaseKind, Component, OutputExpectation, PageInfo, SiteMap, TestCase } from "./types.js";

/*
 * Plan (rules): the test cases a human tester would write from what the explorer found. A page
 * with an upload form gets "upload, convert, open the result"; a sign-in form gets "sign in, sign
 * in with a wrong password, sign out"; a shop gets "add to cart, go to checkout, stop before
 * paying"; and so on. The AI planner adds its own cases on top (planner.ts).
 */

/** Words a site uses when it refuses something politely. */
export const REFUSE = /invalid|not (a )?valid|not supported|unsupported|only .{0,30}(allowed|accepted|supported)|allowed|wrong|incorrect|error|failed|could not|couldn't|cannot|can't|please (select|choose|upload|add|enter|fill|provide)|required|must|too (short|weak|long)|no file|select (a )?file|choose (a )?file|doesn't match|do not match|mismatch|try again|not recogni[sz]ed|isn't|is not|unable/i;
/** Words a site uses when something worked. */
/**
 * Round 9 (Lucky: "'Failed to fetch' is not a refusal ... it is our test mode stopping the send"): what
 * a page shows when a send did not get through (the browser's own words), never the form's answer.
 */
/**
 * Round 10: a field's own message ("Budget: Please select an item in the list."), which says
 * nothing about the connection or a spam filter. "Could not convert: check your internet
 * connection" is the page's own news, not a field: only a known field's label or name before the
 * colon (or, with no form read, a field-check phrase after it) makes a line a field's.
 */
export function isFieldLine(m: string, form?: FormState): boolean {
  const fields = form?.fields ?? [];
  if (fields.some((f) => messageOf(f) && messageOf(f) === m)) return true;
  const hit = /^([^:]{1,40}): (.*)$/s.exec(m);
  if (!hit) return false;
  const head = hit[1].trim().toLowerCase().replace(/\s*\*$/, "");
  if (fields.some((f) => [f.label, f.name, f.id, f.placeholder].some((x) => x && x.trim().toLowerCase().replace(/\s*\*$/, "") === head))) return true;
  return !fields.length && /please (fill|select|enter|choose|match|include|lengthen)|is required|required field|not a valid|is invalid|must (be|contain|have)|at least \d|too (short|long)/i.test(hit[2]);
}

export const NETWORK_NOISE = /failed to fetch|networkerror|network ?error|load failed|network request failed|net::err_|err_blocked_by_client|err_failed|fetch failed|request failed|could not connect to the server|the internet connection appears to be offline/i;

export const SUCCESS = /thank(s| you)|received|we('ll| will) (be in touch|get back|contact)|message (has been |was )?sent|success|submitted|subscribed|confirm(ation)? (email|link)|check your (email|inbox)|added to (your )?(cart|bag|basket)/i;

/** What the output of a file tool should be, from what the page says it does. */
export function toolExpectation(p: PageInfo, files: FileSet, uploaded: number): { expect: OutputExpectation; says: string } {
  const text = `${p.heading} ${p.title} ${p.url}`.toLowerCase();
  const total = files.good.slice(0, uploaded).reduce((n, f) => n + f.bytes, 0);
  if (/compress|reduce|shrink|optimi[sz]e/.test(text)) return { expect: { type: files.format === "pdf" ? "pdf" : undefined, smallerThan: total, minBytes: 100 }, says: "a smaller file than the one uploaded" };
  if (/(pdf|document).{0,12}(to|2|→).{0,12}(jpe?g|png|image|picture)/.test(text)) return { expect: { minBytes: 100 }, says: "pictures (one per page, or a ZIP of them)" };
  if (/(pdf).{0,12}(to|2).{0,12}(word|docx?)/.test(text)) return { expect: { type: "docx", minBytes: 100 }, says: "a Word file" };
  if (/(word|docx?).{0,12}(to|2).{0,12}pdf/.test(text)) return { expect: { type: "pdf", noBlankPages: true }, says: "a PDF" };
  if (/merge|combine|join/.test(text) && files.family === "pdf") return { expect: { type: "pdf", pages: uploaded * 2, noBlankPages: true }, says: `one PDF with all ${uploaded * 2} pages` };
  if (/split|extract/.test(text) && files.family === "pdf") return { expect: { minBytes: 100 }, says: "the pages as separate files (or a ZIP)" };
  if (files.family === "image" && /pdf/.test(text)) {
    return {
      expect: { type: "pdf", pages: uploaded, pageColours: files.good.slice(0, uploaded).map((f) => f.colour as [number, number, number]), noBlankPages: true },
      says: `one PDF with ${uploaded} page(s), one picture per page, in the order uploaded`,
    };
  }
  if (files.family === "image" && /(to|2) ?(jpe?g)/.test(text)) return { expect: { type: "jpg" }, says: "a JPG picture" };
  if (files.family === "image" && /(to|2) ?png/.test(text)) return { expect: { type: "png" }, says: "a PNG picture" };
  if (files.family === "image" && /(to|2) ?webp/.test(text)) return { expect: { type: "webp" }, says: "a WebP picture" };
  return { expect: { minBytes: 50 }, says: "a working file (not an error page)" };
}

/** Round 8: a PDF page tool (remove, extract, rotate pages): it needs a page chosen before it runs. */
export const PAGE_TOOL = /\b(remove|delete|extract|rotate|organi[sz]e|reorder|rearrange|select)[\s-]+(pdf[\s-]+)?pages?\b|\bpages?[\s-]+(remover|deleter|extractor)\b/i;
const MERGE_TOOL = /merge|combine|join/i;

/**
 * Round 8 (Lucky: "the agent could not complete the 3-file merge test", "Remove pages: the agent
 * could not download the file"): what a person would upload to the tool, and what must come back.
 * A merge tool gets 3 files of 2 pages each (one at a time when its picker takes one), so 6 pages in
 * that order must come back. A page tool gets one 4-page file; the test chooses page 2, so removing
 * gives pages 1, 3 and 4, and extracting gives page 2.
 */
export function toolTask(p: PageInfo, c: Component, set: FileSet): { files: string[]; n: number; expect: OutputExpectation; says: string; tool: "merge" | "pages" | "other" } {
  const text = `${p.heading} ${p.title} ${p.url}`;
  const c4 = set.pages4 ? TEST_COLOURS.slice(0, 4) : [];
  if (set.family === "pdf" && set.pages4 && PAGE_TOOL.test(text)) {
    const files = [set.pages4.path];
    if (/extract|select/i.test(text)) return { files, n: 1, tool: "pages", expect: { type: "pdf", pages: 1, pageColours: [c4[1]], noBlankPages: true, pagesWhy: "page 2 of the 4-page file", coloursWhy: "page 2 of the original" }, says: "a PDF with only page 2 of the 4-page file" };
    if (/rotate|organi[sz]e|reorder|rearrange/i.test(text)) return { files, n: 1, tool: "pages", expect: { type: "pdf", pages: 4, noBlankPages: true, pagesWhy: "all 4 pages of the file" }, says: "a PDF with all 4 pages" };
    return { files, n: 1, tool: "pages", expect: { type: "pdf", pages: 3, pageColours: [c4[0], c4[2], c4[3]], noBlankPages: true, pagesWhy: "the 4-page file with page 2 removed", coloursWhy: "pages 1, 3 and 4 of the original, in order" }, says: "a PDF with pages 1, 3 and 4 of the 4-page file (page 2 removed)" };
  }
  if (set.family === "pdf" && MERGE_TOOL.test(text)) {
    const n = Math.min(3, set.good.length);
    const colours = set.good.slice(0, n).flatMap((f, i) => [f.colour ?? TEST_COLOURS[i], TEST_COLOURS[(i + 1) % TEST_COLOURS.length]] as [number, number, number][]);
    return { files: set.good.slice(0, n).map((f) => f.path), n, tool: "merge", expect: { type: "pdf", pages: n * 2, pageColours: colours, noBlankPages: true, pagesWhy: `${n} files of 2 pages each`, coloursWhy: "the order the files were uploaded" }, says: `one PDF with all ${n * 2} pages, in the order the files were uploaded` };
  }
  const n = c.meta?.multiple ? Math.min(3, set.good.length) : 1;
  const { expect, says } = toolExpectation(p, set, n);
  return { files: set.good.slice(0, n).map((f) => f.path), n, tool: "other", expect, says };
}

/** The steps that get a tool to its result: add the files, wait, and press its button (which waits for the files to be read). */
export function toolSteps(c: Component, task: ReturnType<typeof toolTask>): Action[] {
  return [{ do: "upload", target: c.selector ?? "input[type=file]", files: task.files }, { do: "wait", ms: 1500 }, { do: "screenshot", label: "files added" }];
}

/** A realistic enquiry (round 6: spam filters block "test" text). The email is the owner's test address when given. */
export const ENQUIRY = {
  name: "Rahul Mehta",
  email: "glv-test@example.com",
  message: "Hello, I would like to know more about your services and pricing for a new project. Please share the details and the next steps. Thank you.",
};
/** Throw-away text a spam filter should stop. */
export const SPAM_TEXT = "this is only for the testing purpose";
/** A refusal that comes from a spam filter or bot check, not from the form's own checks. */
export const SPAM_BLOCK = /spam|suspicious|flagged|blocked|not allowed|bot\b|robot|captcha|recaptcha|hcaptcha|turnstile|security (check|question)|verify you are human|rejected|blacklist|banned word/i;

export interface PlanInput {
  site: SiteMap;
  /** Test files made for each upload component, by page url + selector. */
  fileSets: Map<string, FileSet>;
  /** The saved test login (sign-in page, user, password), when the tester gave one. */
  login?: { loginUrl?: string; username?: string; password?: string; successText?: string };
  sendForms: boolean;
  product: string;
  /** The owner's test email address for forms (round 6). */
  testEmail?: string;
}

let seq = 0;
const id = (kind: CaseKind) => `${kind.replace(/[^a-z]/g, "")}${++seq}`;

export function fileKey(url: string, c: Component): string {
  return `${url}|${c.selector ?? ""}`;
}

/** Builds the rules' test cases. Each case says why it is there. */
export function planCases(input: PlanInput): TestCase[] {
  seq = 0;
  const out: TestCase[] = [];
  const { site } = input;
  const once = new Set<string>();
  const first = (kind: string) => {
    if (once.has(kind)) return false;
    once.add(kind);
    return true;
  };

  for (const p of site.pages) {
    const comps = p.components;
    // Upload tools: the main task, then the two mistakes real users make.
    for (const c of comps.filter((x) => x.kind === "file-upload").slice(0, 1)) {
      const set = input.fileSets.get(fileKey(p.url, c));
      if (!set || out.filter((t) => t.kind === "upload-convert").length >= 4) continue;
      const task = toolTask(p, c, set);
      const { n, expect, says } = task;
      const verb = task.tool === "merge" ? "merge them" : task.tool === "pages" ? "choose a page as the page asks, run the tool" : "convert";
      out.push({
        id: id("upload-convert"),
        kind: "upload-convert",
        title: `${p.heading || p.title}: upload ${task.tool === "pages" ? "a 4-page PDF" : n === 1 ? "a file" : `${n} files`}, ${verb}, and check the result`,
        why: `${p.url} has an upload form (${c.label.replace(/^Upload: /, "")}). This is what visitors come for.`,
        url: p.url,
        steps: [...toolSteps(c, task), { do: "download", target: "@action", expect }],
        expected: `The site gives back ${says}.`,
        severity: "critical",
        by: "rules",
      });
      out.push({
        id: id("upload-wrong-type"),
        kind: "upload-wrong-type",
        title: `${p.heading || p.title}: upload a file of the wrong kind`,
        why: "Real users pick the wrong file. The tool should say so politely, not break or hand back a broken file.",
        url: p.url,
        // Round 8: a tool that needs 2 or more files gets the wrong file next to a good one, so its
        // button is not greyed out only for having too few files.
        steps: [{ do: "upload", target: c.selector ?? "input[type=file]", files: task.tool === "merge" || (c.meta?.multiple && n > 1) ? [set.wrong.path, set.good[0].path] : [set.wrong.path] }, { do: "wait", ms: 1500 }, { do: "click", target: "@action" }, { do: "wait", ms: 3000 }],
        expected: "A clear message that the file is not supported, and no broken file.",
        severity: "medium",
        by: "rules",
      });
      out.push({
        id: id("upload-nothing"),
        kind: "upload-nothing",
        title: `${p.heading || p.title}: press the button without choosing a file`,
        why: "An impatient user presses the button first. The page should say what to do.",
        url: p.url,
        steps: [{ do: "click", target: "@action" }, { do: "wait", ms: 2000 }],
        expected: 'A message like "Please choose a file", or the button is not clickable yet.',
        severity: "low",
        by: "rules",
      });
    }

    const login = comps.find((c) => c.kind === "login-form");
    if (login && first("login")) {
      const creds = input.login?.username && input.login.password ? input.login : undefined;
      if (creds) {
        out.push({
          id: id("login"),
          kind: "login",
          title: "Sign in with the test account",
          why: `${p.url} has a sign-in form and a test login was given.`,
          url: p.url,
          steps: [
            { do: "fill", target: `${login.selector} input[type=email], ${login.selector} input[type=text], ${login.selector} input:not([type])`, value: creds.username as string },
            { do: "fill", target: `${login.selector} input[type=password]`, value: creds.password as string },
            { do: "click", target: `${login.selector} button[type=submit], ${login.selector} input[type=submit], ${login.selector} button` },
            { do: "wait", ms: 3000 },
            ...(creds.successText ? [{ do: "see" as const, text: creds.successText }] : []),
          ],
          expected: "The test account is signed in (the sign-in form is gone, the account area shows).",
          severity: "critical",
          by: "rules",
          sends: false,
        });
      }
      out.push({
        id: id("login-wrong-password"),
        kind: "login-wrong-password",
        title: "Sign in with a wrong password",
        why: `${p.url} has a sign-in form. A wrong password must be refused with a clear message.`,
        url: p.url,
        steps: [
          { do: "fill", target: `${login.selector} input[type=email], ${login.selector} input[type=text], ${login.selector} input:not([type])`, value: creds?.username ?? "glv-test-nobody@example.com" },
          { do: "fill", target: `${login.selector} input[type=password]`, value: "Wrong-Password-GLV-1" },
          { do: "click", target: `${login.selector} button[type=submit], ${login.selector} input[type=submit], ${login.selector} button` },
          { do: "wait", ms: 3000 },
        ],
        expected: "A message says the details are wrong, and the visitor stays signed out.",
        severity: "high",
        by: "rules",
      });
    }
    const signup = comps.find((c) => c.kind === "signup-form");
    if (signup && first("signup")) {
      out.push({
        id: id("signup-validation"),
        kind: "signup-validation",
        title: "Sign up with a wrong email and a weak password",
        why: `${p.url} has a sign-up form. It should refuse "not-an-email" and the password "123" before creating anything.`,
        url: p.url,
        steps: [
          { do: "fill", target: `${signup.selector} input[type=email], ${signup.selector} input[name*=email i]`, value: "not-an-email" },
          { do: "fill", target: `${signup.selector} input[type=password]`, value: "123" },
          { do: "click", target: `${signup.selector} button[type=submit], ${signup.selector} input[type=submit], ${signup.selector} button` },
          { do: "wait", ms: 2000 },
        ],
        expected: "The form refuses both, with a message by each field, and nothing is sent.",
        severity: "medium",
        by: "rules",
      });
    }
    const forgot = comps.find((c) => c.kind === "forgot-form");
    if (forgot && first("forgot")) {
      out.push({
        id: id("forgot-password"),
        kind: "forgot-password",
        title: "Forgot password: send the form with a wrong email",
        why: `${p.url} has a forgot-password form.`,
        url: p.url,
        steps: [
          { do: "fill", target: `${forgot.selector} input[type=email], ${forgot.selector} input[type=text], ${forgot.selector} input:not([type])`, value: "not-an-email" },
          { do: "click", target: `${forgot.selector} button[type=submit], ${forgot.selector} input[type=submit], ${forgot.selector} button` },
          { do: "wait", ms: 2000 },
        ],
        expected: "The form asks for a real email address.",
        severity: "low",
        by: "rules",
      });
    }
    const contact = comps.find((c) => c.kind === "contact-form");
    if (contact && first("contact")) {
      out.push({
        id: id("contact-validation"),
        kind: "contact-validation",
        title: "Contact form: send it empty",
        why: `${p.url} has a contact form. Sent empty, it should point at the missing fields, not send an empty enquiry.`,
        url: p.url,
        steps: [{ do: "click", target: "@submit", scope: contact.selector }, { do: "wait", ms: 2000 }],
        expected: "The form shows which fields are needed, and nothing is sent.",
        severity: "medium",
        by: "rules",
        field: ["*"],
      });
      // Round 10, Part 3 C (Lucky: "keyboard-only task journeys").
      out.push({
        id: id("keyboard-form"),
        kind: "keyboard-form",
        title: "Contact form: fill it in with the keyboard only (nothing is sent)",
        why: `${p.url} has a contact form. People who cannot use a mouse (and many screen reader users) move with Tab and type: every field and the send button must be reachable that way, in a sensible order (WCAG 2.1.1).`,
        url: p.url,
        steps: [{ do: "keyboard-form", scope: contact.selector, email: input.testEmail || ENQUIRY.email }, { do: "screenshot", label: "the form filled with the keyboard" }],
        expected: "Tab reaches every field and then the send button, and typing fills each field. Nothing is sent.",
        severity: "medium",
        by: "rules",
      });
      const test = !input.sendForms;
      out.push({
        id: id("contact-submit"),
        kind: "contact-submit",
        title: test ? "Contact form: fill it in and send it (test mode, nothing reaches the site)" : "Contact form: send a real-looking enquiry",
        why: test
          ? "Leads are the reason the form exists. In test mode the form is filled with real-looking details and sent, and the request is stopped in the browser, so no enquiry reaches the site: the test checks the form takes the details and tries to send them."
          : "Leads are the reason the form exists. After sending, the visitor should see a thank-you message.",
        url: p.url,
        // Round 6 (Lucky): spam filters block text like "this is only for the testing purpose", so the
        // form gets a realistic enquiry (20+ characters) and the owner's test email address.
        // Round 10 (Lucky): every field the form has (the drop-down, the phone, the terms box...), not only name, email and message.
        steps: [{ do: "fill-form", scope: contact.selector, email: input.testEmail || ENQUIRY.email }, { do: "click", target: "@submit", scope: contact.selector }, { do: "wait", ms: 4000 }],
        expected: test
          ? "The form takes the details without a warning and sends them (the test stops the request, so no enquiry is sent)."
          : 'A thank-you or "message sent" note shows, with no error. (Check the lead arrived in the site\'s inbox or CRM.)',
        severity: "high",
        by: "rules",
        sends: true,
        ...(test ? { testMode: true } : {}),
      });
      out.push({
        id: id("contact-spam"),
        kind: "contact-spam",
        title: test ? "Contact form: does the spam filter stop fake text? (test mode)" : "Contact form: does the spam filter stop fake text?",
        why: "Spam filters should stop throw-away text like \"this is only for the testing purpose\". Blocked fake text means the filter works.",
        url: p.url,
        // Round 10: every other field valid, so only the fake text can stop it.
        steps: [{ do: "fill-form", scope: contact.selector, email: input.testEmail || ENQUIRY.email, set: { message: SPAM_TEXT } }, { do: "click", target: "@submit", scope: contact.selector }, { do: "wait", ms: 3000 }],
        expected: "The form refuses the fake text (a spam or error message), or does not send it.",
        severity: "low",
        by: "rules",
        sends: true,
        ...(test ? { testMode: true } : {}),
      });
    }
    const news = comps.find((c) => c.kind === "newsletter-form");
    if (news && first("news")) {
      out.push({
        id: id("newsletter"),
        kind: "newsletter",
        title: "Newsletter: subscribe with a wrong email",
        why: `${p.url} has a newsletter box. A typo like "name@" should be refused.`,
        url: p.url,
        steps: [
          { do: "fill", target: `${news.selector} input[type=email], ${news.selector} input[name*=email i]`, value: "name@" },
          { do: "click", target: `${news.selector} button[type=submit], ${news.selector} input[type=submit], ${news.selector} button` },
          { do: "wait", ms: 2000 },
        ],
        expected: "The box asks for a real email address.",
        severity: "low",
        by: "rules",
      });
    }
    const search = comps.find((c) => c.kind === "search-form");
    if (search && first("search")) {
      const word = (p.heading.split(/\s+/).find((w) => w.length > 4 && /^[a-z]+$/i.test(w)) ?? "about").toLowerCase();
      const field = search.selector?.includes("input") || !search.meta?.button ? search.selector ?? "input[type=search]" : `${search.selector} input:not([type=hidden])`;
      out.push({
        id: id("search"),
        kind: "search",
        title: `Search for "${word}"`,
        why: `${p.url} has a search box. Searching a word that is on the site should find it.`,
        url: p.url,
        steps: [{ do: "fill", target: field, value: word }, { do: "press", key: "Enter" }, { do: "wait", ms: 3000 }],
        expected: `Results that mention "${word}".`,
        severity: "high",
        by: "rules",
      });
      out.push({
        id: id("search-nothing"),
        kind: "search-nothing",
        title: "Search for a word that is nowhere",
        why: "A search with no matches should say so and suggest what to do, not show an empty page or an error.",
        url: p.url,
        steps: [{ do: "fill", target: field, value: "zzqxglvnothing" }, { do: "press", key: "Enter" }, { do: "wait", ms: 3000 }],
        expected: 'A "no results" message.',
        severity: "low",
        by: "rules",
      });
    }
    const sort = comps.find((c) => c.kind === "sort");
    if (sort && first("sort")) {
      out.push({
        id: id("filters-sort"),
        kind: "filters-sort",
        title: "Change the sort order",
        why: `${p.url} has a sort control.`,
        url: p.url,
        steps: [{ do: "select", target: sort.selector as string, value: "@next" }, { do: "wait", ms: 2500 }],
        expected: "The list changes order (or the address changes) without an error.",
        severity: "medium",
        by: "rules",
      });
    }
    const pages = comps.find((c) => c.kind === "pagination");
    if (pages && first("pagination")) {
      out.push({
        id: id("pagination"),
        kind: "pagination",
        title: "Go to the next page of the list",
        why: `${p.url} has page numbers.`,
        url: p.url,
        steps: [{ do: "click", target: pages.selector as string }, { do: "wait", ms: 2000 }],
        expected: "A different page of results opens, without an error.",
        severity: "medium",
        by: "rules",
      });
    }
    const cart = comps.find((c) => c.kind === "add-to-cart");
    if (cart && first("cart")) {
      out.push({
        id: id("cart-checkout"),
        kind: "cart-checkout",
        title: "Add to cart, open the cart, go to checkout (stop before paying)",
        why: `${p.url} has an add-to-cart button. Buying is the shop's main task.`,
        url: p.url,
        steps: [
          { do: "click", target: cart.selector as string, label: `the "${cart.label.replace(/^Add to cart: /, "")}" button` },
          { do: "wait", ms: 2500 },
          { do: "open-cart" },
          { do: "wait", ms: 1500 },
          { do: "not-see", text: "cart is empty" },
          { do: "click", target: "Checkout" },
          { do: "wait", ms: 3000 },
          { do: "fill-checkout" },
          { do: "screenshot", label: "checkout (stopped before payment)" },
        ],
        expected: "The product is in the cart and the checkout page opens with its form. The test stops there: no order is placed.",
        severity: "critical",
        by: "rules",
      });
      // Round 8 (Lucky: business-logic tests for shops). Only the cart changes: nothing is ordered or paid.
      const toCart: Action[] = [{ do: "click", target: cart.selector as string, label: `the "${cart.label.replace(/^Add to cart: /, "")}" button` }, { do: "wait", ms: 2500 }, { do: "open-cart" }, { do: "wait", ms: 1500 }, { do: "not-see", text: "cart is empty" }];
      out.push({
        id: id("cart-quantity"),
        kind: "cart-quantity",
        title: "Cart: a quantity of -1 is not accepted",
        why: `${p.url} has an add-to-cart button. A quantity below 1 must never lower the order total.`,
        url: p.url,
        steps: [...toCart, { do: "cart-quantity", value: "-1" }, { do: "screenshot", label: "the cart after typing -1" }],
        expected: "The cart refuses -1 (a message, or the box goes back to 1 or removes the item); no amount goes below zero.",
        severity: "medium",
        by: "rules",
      });
      out.push({
        id: id("cart-coupon"),
        kind: "cart-coupon",
        title: "Cart: a made-up coupon code is refused",
        why: `${p.url} has an add-to-cart button. A shop that accepts any coupon code gives discounts to anyone.`,
        url: p.url,
        steps: [...toCart, { do: "coupon", code: "GLV-NOT-A-REAL-CODE" }, { do: "screenshot", label: "the cart after the made-up code" }],
        expected: "The shop says the code is not valid, and the total stays the same.",
        severity: "medium",
        by: "rules",
      });
    }
    // Practice-site run (Sauce Demo, problem_user): every product showed the same picture, some Add to
    // cart and Remove buttons did nothing, and product names opened another product. A person checks
    // each product of the list, not only the first.
    const list = comps.find((c) => c.kind === "product-list");
    if (list && first("catalogue")) {
      const n = Math.min(Number(list.meta?.count ?? 3), 8);
      const shop = (check: "pictures" | "add-remove" | "open-each", title: string, why: string, expected: string): TestCase => ({
        id: `${id("shop-catalogue")}-${check}`,
        kind: "shop-catalogue",
        title,
        why,
        url: p.url,
        steps: [{ do: "shop-catalogue", check }, { do: "screenshot", label: "the product list after the check" }],
        expected,
        severity: "medium",
        by: "rules",
      });
      out.push(
        shop("pictures", "Product list: each product shows its own picture", `${p.url} lists ${n}+ products. A wrong or repeated picture makes visitors buy the wrong thing.`, "Every product has its own picture, and every picture loads."),
        shop("add-remove", `Product list: add each product to the cart, then remove it (${n} products)`, `${p.url} lists ${n}+ products, each with its own Add to cart button. The first one working does not prove the others do.`, "Each Add to cart puts that product in the cart (the cart count goes up or the button turns into Remove), and each Remove takes it out again. Nothing is ordered."),
        shop("open-each", `Product list: open each product and check it is the right one (${n} products)`, `${p.url} lists ${n}+ products. Each name or picture should open that product's own page.`, "Each product opens a page with that same product's name, never another product or a not-found page."),
      );
    }
    const banner = comps.find((c) => c.kind === "cookie-banner");
    if (banner && first("cookie")) {
      out.push({
        id: id("cookie-banner"),
        kind: "cookie-banner",
        title: "Accept the cookie banner, then reload",
        why: "The banner should go away when accepted, and stay away on the next page.",
        url: p.url,
        steps: [
          { do: "click", target: "@accept" },
          { do: "wait", ms: 1500 },
          { do: "open", url: p.url },
          { do: "wait", ms: 2000 },
          { do: "hidden", target: "@banner" },
        ],
        expected: "The banner closes and does not come back after reloading.",
        severity: "low",
        by: "rules",
      });
    }
    const chat = comps.find((c) => c.kind === "chat-widget");
    if (chat && first("chat")) {
      out.push({
        id: id("chat-widget"),
        kind: "chat-widget",
        title: "Open the chat button",
        why: `${p.url} has ${chat.label.toLowerCase()}.`,
        url: p.url,
        steps: chat.label.startsWith("WhatsApp") ? [{ do: "screenshot", label: "chat button" }] : [{ do: "click", target: chat.selector as string }, { do: "wait", ms: 2500 }, { do: "screenshot", label: "chat open" }],
        expected: "The chat opens (or the WhatsApp link has a real phone number).",
        severity: "low",
        by: "rules",
        goal: chat.label.startsWith("WhatsApp") ? String(chat.meta?.href ?? "") : undefined,
      });
    }
    const booking = comps.find((c) => c.kind === "booking");
    if (booking && first("booking")) {
      out.push({
        id: id("book-meeting"),
        kind: "book-meeting",
        title: `Book a meeting: open "${booking.label.replace(/^Booking: /, "")}" (stop before confirming)`,
        why: `${p.url} offers to book a meeting or a call. Visitors who want to talk should reach a calendar with free times.`,
        url: p.url,
        steps: [{ do: "click", target: booking.selector as string }, { do: "wait", ms: 3500 }, { do: "page-ok" }, { do: "screenshot", label: "booking opened (nothing booked)" }],
        // Round 9 (Lucky: "Accept a form or date and time fields as booking opened. Do not require a calendar").
        expected: "Booking opens: a booking page or calendar, date and time fields, or a booking form (name, email, phone, or a step-by-step form such as 1 Contact, 2 Schedule). The test stops there: nothing is sent or booked.",
        severity: "medium",
        by: "rules",
      });
    }
    const nav = comps.find((c) => c.kind === "nav");
    // Round 9: every top-level entry, drop-down parents (Services) and the site's own subdomains (Demo Panel) too.
    const entries = menuEntries(String(nav?.meta?.items ?? ""));
    const items = entries.filter((x) => x.kind !== "dropdown").slice(0, 7).map((x) => [x.text, x.href] as [string, string]);
    const drops = entries.filter((x) => x.kind === "dropdown").slice(0, 3);
    if (nav && items.length + drops.length >= 2 && items.length >= 1 && first("menu")) {
      out.push({
        id: id("main-menu"),
        kind: "main-menu",
        title: `Use the main menu: ${entries.map((x) => x.text).join(", ")}`,
        why: "The menu is how visitors find their way. Each menu link should open its page, each drop-down should open, and the menu should work on a phone too.",
        url: p.url,
        steps: [
          ...items.flatMap(([text, href]): Action[] => [
            // A plain selector, not the start page's marks: the start page is opened again between links.
            { do: "click", target: `css=:is(header nav, nav, [role=navigation]) a[href="${href.replace(/"/g, "")}"]:visible`, label: `the menu link "${text}"` },
            { do: "wait", ms: 1200 },
            { do: "page-ok" },
            { do: "open", url: p.url },
          ]),
          ...drops.flatMap((dd): Action[] => [
            { do: "click", target: `css=:is(header nav, nav, [role=navigation]) :is(button, a, [role=button], [aria-haspopup], [aria-expanded]):has-text("${dd.text.replace(/"/g, "")}"):visible`, label: `the drop-down "${dd.text}"` },
            { do: "wait", ms: 800 },
            ...(dd.child ? [{ do: "menu-has", text: dd.child } as Action] : []),
            { do: "screenshot", label: `the "${dd.text}" drop-down open` },
            { do: "open", url: p.url },
          ]),
          { do: "phone" },
          { do: "click", target: "@menu" },
          // Round 6 (Lucky): wait for the menu's animation, take the picture of the open menu, then
          // look for the item in the whole open menu, ignoring case.
          { do: "screenshot", label: "menu open on a phone" },
          { do: "menu-has", text: items[0][0] },
        ],
        expected: "Every menu link opens its page without an error, each drop-down opens and shows its items, and on a phone the menu opens and shows its links.",
        severity: "high",
        by: "rules",
      });
    }
    const modal = comps.find((c) => c.kind === "modal-trigger");
    if (modal && first("modal")) {
      out.push({
        id: id("modal"),
        kind: "modal",
        title: "Open the pop-up and close it with Escape",
        why: `${p.url} has a button that opens a pop-up.`,
        url: p.url,
        steps: [
          { do: "click", target: modal.selector as string },
          { do: "wait", ms: 1000 },
          { do: "screenshot", label: "pop-up open" },
          { do: "press", key: "Escape" },
          { do: "wait", ms: 800 },
          { do: "hidden", target: "[role=dialog], dialog[open], .modal.show, [aria-modal=true]" },
        ],
        expected: "The pop-up opens, and closes with the Escape key.",
        severity: "low",
        by: "rules",
      });
    }
  }
  return out;
}

export interface Verdict {
  status: "passed" | "failed" | "blocked" | "skipped";
  actual: string;
  severity?: Severity;
}

const has = (texts: string[], re: RegExp) => texts.some((t) => re.test(t));
const FAILED_RE = /went wrong|error|failed|could not|couldn't|unable|try again|problem/i;
/** Round 10: cases that need the form to go out (they cannot say anything when the form refused the test's details). */
const SEND_KINDS: CaseKind[] = ["contact-submit", "contact-spam", "form-offline", "form-server-error", "form-timeout", "retry-after-error", "refresh-after-submit", "back-after-submit", "double-submit"];
const slowMs = (tc: TestCase) => tc.steps.reduce((ms, s) => (s.do === "slow-server" ? s.ms : ms), 0);

/**
 * Round 9: after the session ended, the next screen did not ask to sign in. An error or a blank
 * screen is a bug; anything else may be what the page already loaded, so a person checks. Pure.
 */
export function sessionVerdict(d: Pick<RunData, "finalText" | "finalUrl" | "pageErrors">, error: string): Verdict {
  const text = d.finalText.replace(/\s+/g, " ").trim();
  if (/session (has )?(expired|timed out|ended)|please (log|sign) ?in again|you have been (logged|signed) out/i.test(text)) return { status: "passed", actual: `After the session ended, the next screen said so: "${(/[^.]*(session|log|sign)[^.]*\./i.exec(text)?.[0] ?? text).slice(0, 140).trim()}".` };
  if (text.length < 15) return { status: "failed", actual: `After the session ended, the next click left a blank screen at ${d.finalUrl}: the user is not told to sign in again.`, severity: "low" };
  if (/something went wrong|an error occurred|internal server error|\b500\b|unexpected error|exception/i.test(text.slice(0, 2000)) || d.pageErrors.length) return { status: "failed", actual: `After the session ended, the next click showed an error instead of the sign-in page${d.pageErrors.length ? ` (the browser's error log: ${d.pageErrors[0].slice(0, 160)})` : ` ("${(/[^.]*(went wrong|error|exception|500)[^.]*/i.exec(text)?.[0] ?? "").trim().slice(0, 140)}")`}.`, severity: "low" };
  return { status: "blocked", actual: `Needs manual check: after the session ended (cookies and saved sign-in data cleared), the next screen did not ask to sign in (${error.replace(/^Needs manual check: /, "").replace(/^Signed out, /, "")}). It may show what the page had already loaded. Check by hand that a timed-out session goes to the sign-in page.` };
}

/** Round 9: the contact form after one made-up server error, and a second press of Send. Pure. */
export function retryFormVerdict(d: Pick<RunData, "simulated" | "stopped" | "messages" | "seen" | "during" | "finalText">, failedStep: { text: string; error?: string } | undefined, bare: string): Verdict {
  // A classic form opens a new page when it sends: after the server's error page the visitor goes Back.
  if (d.simulated && failedStep && /Send button/i.test(failedStep.error ?? "") && /500 Internal Server Error/.test(d.finalText)) return { status: "skipped", actual: "Not needed: the form opens a new page when it sends, so after a server error the visitor sees the server's error page and goes Back to send again (the Back test covers that)." };
  if (!d.simulated) return { status: "skipped", actual: "Not checked: nothing was sent to the site's own server (the form sends to another service, or works in the browser), so there was no server error to recover from." };
  if (failedStep && /stayed disabled|disabled until/i.test(failedStep.error ?? "")) return { status: "failed", actual: `After the server error, the visitor cannot press Send again (${bare}): they must reload the page and type everything again.`, severity: "low" };
  if (failedStep) return { status: "blocked", actual: `Could not test: ${failedStep.text.replace(/^./, (c) => c.toLowerCase())}: ${bare}` };
  const said = [...(d.seen ?? []), ...d.messages].find((m) => FAILED_RE.test(m) && !NETWORK_NOISE.test(m));
  if (d.stopped.length) return { status: "passed", actual: `The first send failed (a server error made up in the browser)${said ? ` and the page said "${said.slice(0, 120)}"` : " (the page showed no message about it)"}; pressing Send again sent it again (stopped by test mode: nothing reached the site).` };
  return { status: "blocked", actual: "Needs manual check: after the server error, pressing Send again started no new send the test could see. Check by hand that a visitor can try again after an error." };
}

/** Decides whether a case passed, from what happened, the way a tester would read the screen. */
/** The menu's top-level entries from the page ("words|address|kind|first item" lines). Pure, for tests. */
export function menuEntries(raw: string): { text: string; href: string; kind: "link" | "subdomain" | "dropdown"; child?: string }[] {
  return raw
    .split("\n")
    .map((l) => l.split("|"))
    .filter((x) => x.length >= 2 && x[0] && x[1])
    .map(([text, href, kind, child]) => ({ text, href, kind: kind === "dropdown" ? ("dropdown" as const) : kind === "subdomain" ? ("subdomain" as const) : ("link" as const), ...(child ? { child } : {}) }));
}

/**
 * Round 9 (Lucky: "After the click, the page showed a form (name, email, phone). Accept a form or date
 * and time fields as booking opened. Do not require a calendar"): what the page showed that counts as
 * booking opened, in words, or undefined. Pure, for tests.
 */
export function bookingOpened(c: RunData["controls"]): string | undefined {
  if (!c) return undefined;
  const contact = c.contact ?? [];
  const names = contact.map((k) => (k === "phone" ? "phone" : k)).join(", ");
  const types = c.meetingTypes?.length ? ` with ${c.meetingTypes.join(", ")}` : "";
  const button = c.timeButton ? ` and a "${c.timeButton}" button` : "";
  if (c.wizard) return `A step-by-step booking form opened (${c.wizard})${types}${contact.length ? `, ${names}` : ""}${button}.`;
  if (c.timeButton && (contact.length || c.meetingTypes?.length)) return `A booking form opened${types}${contact.length ? `, ${names}` : ""}${button}.`;
  if (contact.length >= 2) return `A booking form opened${c.dialog ? " in a panel" : ""}, with ${names} fields${types}${button}.`;
  return undefined;
}

export function judge(tc: TestCase, d: RunData): Verdict {
  const failedStep = d.steps.find((s) => !s.ok);
  const outputsBad = d.outputs.flatMap((o) => o.checks.filter((c) => !c.ok).map((c) => c.text));
  const outputsGood = d.outputs.flatMap((o) => o.checks.filter((c) => c.ok).map((c) => c.text));
  const said = [...d.messages, d.finalText.slice(0, 1500)];
  const crashed = d.pageErrors.length > 0;
  // Round 10: in a form's case only a stopped send carrying the form's own values counts (the page's
  // "verification status" checks and other calls are not the form being sent).
  const sentList = d.formCase ? (d.formStopped ?? []) : d.stopped;
  const stoppedSend = sentList.length > 0;

  // Round 7: a combination the form does not need (the field is not marked required): skipped.
  if (failedStep && /^Skip: /.test(failedStep.error ?? "")) return { status: "skipped", actual: `Not needed: ${(failedStep.error ?? "").slice(6)}.` };
  // Practice-site run (Sauce Demo checkout): one field's typing landed in another. Read back from the
  // form itself after every field was filled, so it is what the visitor would see.
  if (d.filled?.crosstalk?.length && !tc.field?.length) return { status: "failed", actual: `${d.filled.crosstalk[0]}.${d.filled.crosstalk.length > 1 ? ` Also: ${d.filled.crosstalk.slice(1, 3).join("; ")}.` : ""} A visitor cannot fill in this form correctly.`, severity: "medium" };
  // Round 9: after the session ended, what the next screen showed (before the general "Needs manual check").
  if (tc.kind === "session-timeout" && failedStep && /asks to sign in/i.test(failedStep.text)) return sessionVerdict(d, failedStep.error ?? "");
  // A button that is disabled until something is chosen (a page, a file) was not pressed: that is
  // the test's own order of steps, not a bug. Said as "could not test", never as a failure.
  const bare = (failedStep?.error ?? "").replace(/^Could not test: /i, "");
  if (failedStep && /is disabled/i.test(failedStep.error ?? "") && tc.kind !== "upload-nothing") {
    return { status: "blocked", actual: `Could not test: ${bare}.` };
  }
  // Round 8: the button stayed greyed out although the test waited and did what the page asked.
  // The page's own words are in the message. A wrong file that keeps the button off is judged below.
  if (failedStep && /stayed disabled/i.test(failedStep.error ?? "") && tc.kind !== "upload-wrong-type" && tc.kind !== "retry-after-error") {
    return { status: "blocked", actual: `Could not test: ${bare}.` };
  }
  // Round 6 (Lucky): when the test cannot find, fill, click or get an answer, it says "Could not
  // test" or "Needs manual check", never a bug. (A missing button is the expected result of two cases.)
  if (failedStep && /^Needs manual check/i.test(failedStep.error ?? "")) return { status: "blocked", actual: `${failedStep.error}.` };
  // (Round 9: the contact form's retry judges a missing Send button itself: a classic form shows the server's error page.)
  if (failedStep && couldNotAct(failedStep.error) && tc.kind !== "upload-wrong-type" && tc.kind !== "upload-nothing" && tc.id !== "retry-form" && !(tc.kind === "retry-after-error" && /stayed disabled/i.test(bare))) {
    return { status: "blocked", actual: `Could not test: ${failedStep.text.replace(/^./, (c) => c.toLowerCase())}: ${bare}.` };
  }
  // Round 10 (Lucky: "If the message belongs to a different field, do not pass the test"): a case
  // that needs the form to go out, whose form refused the test's valid details, never tried to send.
  if (SEND_KINDS.includes(tc.kind) && d.form) {
    const spamHit = tc.kind === "contact-spam" ? d.form.fields.find((f) => SPAM_BLOCK.test(messageOf(f))) : undefined;
    if (spamHit) return { status: "passed", actual: `The spam filter stopped the fake text at the "${spamHit.label}" field: "${messageOf(spamHit).slice(0, 160)}".` };
    const formSent = stoppedSend || (d.sends ?? []).length > 0 || (d.tried ?? []).length > 0 || Boolean(d.docSend);
    const gate = sendGate(d, formSent);
    if (gate) return gate;
  }
  switch (tc.kind) {
    case "book-meeting": {
      if (failedStep) return { status: "failed", actual: `${failedStep.text}: ${failedStep.error}` };
      if (/calendly|cal\.com|hubspot\.com\/meetings|youcanbook|tidycal|zcal|calendar/i.test(d.finalUrl) || /\b(select|choose|pick) (a )?(date|day|time)|available (times|slots)|calendar|time ?zone|\b(mon|tue|wed|thu|fri)\b.*\b\d{1,2}(:\d\d)?\s?(am|pm)\b/i.test(d.finalText))
        return { status: "passed", actual: `The booking page opened with times to choose (${d.finalUrl}). Nothing was booked.` };
      // Round 6 (Lucky): the link may open a meeting panel on the same page, not a new page.
      const c = d.controls;
      if (c && (c.bookingFrame || c.dateTime >= 1 || c.calendar))
        return { status: "passed", actual: c.bookingFrame ? `A booking calendar opened on the same page (${c.bookingFrame.replace(/^https?:\/\//, "").split("/")[0]}). Nothing was booked.` : `A meeting panel opened on the same page, with ${c.dateTime ? "date and time fields" : "a calendar"} to choose. Nothing was booked.` };
      // Round 9 (Lucky): a booking form or a step-by-step booking form counts as "booking opened".
      const booked = bookingOpened(c);
      if (booked) return { status: "passed", actual: `${booked} Nothing was filled in, sent or booked.` };
      // Nothing recognised: a bug only when the click changed nothing at all (same page, no panel).
      const samePage = d.finalUrl.split("#")[0] === tc.url.split("#")[0];
      if (!samePage || c?.dialog)
        return { status: "blocked", actual: `Needs manual check: the booking link opened ${c?.dialog ? "a panel" : d.finalUrl}, but the test did not recognise a calendar, a booking form or times to choose in it. Look at the picture.` };
      return { status: "failed", actual: `The booking link was clicked, but nothing opened: the same page stayed, with no calendar, booking form or panel.`, severity: "medium" };
    }
    case "main-menu":
      if (failedStep) return { status: "failed", actual: `${failedStep.text}: ${failedStep.error}` };
      return { status: "passed", actual: `Every menu link opened its page${d.steps.some((s) => /drop-down/.test(s.text)) ? ", each drop-down opened" : ""}, and the menu opened on a phone (${d.steps.filter((s) => s.text.startsWith("Check the page opened")).length} pages checked).` };
    case "upload-convert":
      if (failedStep) return { status: "failed", actual: `${failedStep.text}: ${failedStep.error}.${d.pageErrors.length ? ` The page also had a JavaScript error: ${d.pageErrors[0]}` : ""}` };
      if (outputsBad.length) return { status: "failed", actual: `A file came back, but: ${outputsBad.join("; ")}.` };
      return { status: "passed", actual: `The file came back and checked out: ${outputsGood.join("; ")}.` };
    case "upload-wrong-type": {
      if (d.outputs.length) {
        const broken = outputsBad.length > 0;
        return { status: "failed", actual: broken ? `The tool accepted a text file posing as a picture and handed back a broken file (${outputsBad.join("; ")}).` : "The tool accepted a text file posing as the right kind and produced a file anyway, without a warning.", severity: broken ? "medium" : "low" };
      }
      if (crashed) return { status: "failed", actual: `The page broke with a JavaScript error instead of a message: ${d.pageErrors[0]}`, severity: "medium" };
      if (has(d.messages, REFUSE)) return { status: "passed", actual: `The tool refused it: "${d.messages.find((m) => REFUSE.test(m))}".` };
      if (failedStep && /not find "@action"/.test(failedStep.error ?? "")) return { status: "passed", actual: "The tool did not offer to convert the wrong file." };
      // Round 8: the button stayed off after the wrong file, but no message said why.
      if (failedStep && /stayed disabled/i.test(failedStep.error ?? "")) return { status: "blocked", actual: `Needs manual check: after the wrong file was added, the tool's button stayed greyed out (so nothing broken came back), but no message told the visitor the file is wrong.${failedStep.error?.includes("the page said") ? ` ${failedStep.error.slice(failedStep.error.indexOf("the page said")).replace(/^./, (c) => c.toUpperCase())}.` : ""}` };
      return { status: "failed", actual: "Nothing happened and no message explained why: a real user would be stuck.", severity: "low" };
    }
    case "upload-nothing":
      if (crashed) return { status: "failed", actual: `The page broke with a JavaScript error: ${d.pageErrors[0]}`, severity: "medium" };
      if (failedStep && /disabled|not enabled|not find/i.test(failedStep.error ?? "")) return { status: "passed", actual: "The button is not clickable until a file is chosen." };
      if (has(d.messages, REFUSE) || has(said, /choose|select|upload|add|drop/i)) return { status: "passed", actual: `The page asked for a file${d.messages[0] ? `: "${d.messages[0]}"` : "."}` };
      return { status: "failed", actual: "Pressing the button without a file did nothing and said nothing.", severity: "low" };
    case "login":
      if (failedStep) return { status: "failed", actual: `${failedStep.text}: ${failedStep.error}` };
      if (has(d.messages, /invalid|incorrect|wrong|failed|not match/i)) return { status: "failed", actual: `The site refused the test account: "${d.messages[0]}". Check the saved login.` };
      return { status: "passed", actual: `Signed in; the page is now ${d.finalUrl}.` };
    case "login-wrong-password":
      if (failedStep) return { status: "blocked", actual: `Could not fill the sign-in form: ${failedStep.error}` };
      if (crashed) return { status: "failed", actual: `A JavaScript error instead of a message: ${d.pageErrors[0]}`, severity: "medium" };
      if (d.failedRequests.some((r) => /^5\d\d/.test(r))) return { status: "failed", actual: `The server failed (${d.failedRequests.find((r) => /^5\d\d/.test(r))}) instead of saying the password is wrong.`, severity: "high" };
      if (has(said, REFUSE)) return { status: "passed", actual: `Refused with a message: "${d.messages.find((m) => REFUSE.test(m)) ?? "wrong details"}".` };
      return { status: "failed", actual: "No message said the details were wrong: the visitor cannot tell what happened.", severity: "medium" };
    case "open-record":
      if (failedStep) return { status: "failed", actual: `${failedStep.text}: ${failedStep.error}`, severity: "high" };
      if (crashed) return { status: "failed", actual: `The record opened with a JavaScript error: ${d.pageErrors[0]}`, severity: "medium" };
      return { status: "passed", actual: `The record opened without an error (${d.finalUrl}).` };
    case "signed-out-blocked":
      if (failedStep) return { status: "failed", actual: failedStep.error ?? "Signed out, the page still showed.", severity: "high" };
      return { status: "passed", actual: `Signed out, the page asked to sign in (${d.finalUrl}).` };
    case "forgot-password-link":
      if (failedStep) return { status: "failed", actual: `${failedStep.text}: ${failedStep.error}`, severity: "medium" };
      return { status: "passed", actual: `The reset form opened (${d.finalUrl}) and asks for the email address.` };
    case "requirement":
      if (failedStep) return { status: "failed", actual: `Not met: ${failedStep.error}.`, severity: tc.severity };
      return { status: "passed", actual: `Met: ${tc.expected}` };
    case "form-offline": {
      if (failedStep) return { status: "blocked", actual: `Could not test: ${bare}` };
      const tool = tc.id.startsWith("offline-tool");
      // Round 10 (Lucky: "Send with no internet passed without trying to send"): the form must have
      // tried to send its details (a send that failed for want of a connection, or the browser's own
      // "no internet" page). A field's own message is the form's checks, not news about the connection.
      const chromeOffline = /^chrome-error:/.test(d.finalUrl) || /ERR_INTERNET_DISCONNECTED|no internet|you are offline|you're offline/i.test(d.finalText);
      if (!tool && d.formCase && !(d.tried ?? []).length && !stoppedSend && !chromeOffline) return { status: "blocked", actual: "Could not test: with no connection, pressing Send started no send of the form's details that the test could see, so whether the visitor is told could not be checked. Check by hand: turn off the Wi-Fi, press Send, and see that the page says it did not go." };
      const told = [...(d.form?.banners ?? []), ...d.messages].find((m) => !isFieldLine(m, d.form) && (REFUSE.test(m) || /offline|connection|network|internet|try again|unable to (send|connect)|went wrong/i.test(m)));
      if (told) return { status: "passed", actual: tool ? `With no connection, the page said it could not finish: "${told.slice(0, 160)}".` : `The page said it could not be sent: "${told.slice(0, 160)}".` };
      // A tool that works in the browser needs no connection: its file is ready offline too.
      if (tool && (/\b(download|ready|done|converted|merged|finished)\b/i.test(d.messages.join(" ")) || /your (new |merged |converted )?(pdf|file) is ready/i.test(d.finalText))) return { status: "passed", actual: "The tool worked with no connection (it works in your browser), and its result was ready." };
      if (/^chrome-error:/.test(d.finalUrl) || /ERR_INTERNET_DISCONNECTED|no internet|you are offline|you're offline/i.test(d.finalText)) return { status: "passed", actual: 'The browser showed its own "no internet" page, so the visitor can see it was not sent.' };
      if (crashed) return { status: "failed", actual: `With no connection, the page broke with a JavaScript error and said nothing: ${d.pageErrors[0]}`, severity: "low" };
      if (has(d.messages, SUCCESS) || /thank(s| you) for (contacting|your (message|enquiry|inquiry))|message (has been |was )?sent/i.test(d.finalText)) return { status: "failed", actual: "With no connection, the page still said the message was sent: the visitor thinks it went, but nothing left the browser.", severity: "medium" };
      return { status: "failed", actual: "With no connection, nothing told the visitor the message could not be sent: they may think it went.", severity: "low" };
    }
    case "form-server-error": {
      if (failedStep) return { status: "blocked", actual: `Could not test: ${bare}` };
      if (!d.simulated) {
        if (tc.id.startsWith("error500tool")) return { status: "skipped", actual: "Not applicable: the tool works in your browser. Its button was pressed, but nothing was sent to the site's server, so a server failure cannot happen here." };
        return { status: "skipped", actual: stoppedSend ? `Not checked: the form sends to another service (${d.stopped[0].replace(/ — .*$/, "")}), whose answer the test does not make up.` : "Not checked: nothing was sent to the site's server (the page works in the browser, or sends in a way the test cannot see)." };
      }
      if (has(d.messages, SUCCESS) || /thank(s| you) for (contacting|your (message|enquiry|inquiry))|message (has been |was )?sent|converted successfully|download (is )?ready/i.test(d.finalText)) return { status: "failed", actual: "The server failed (500), but the page said it worked: the visitor thinks it went through, and it is lost.", severity: "medium" };
      const told = d.messages.find((m) => REFUSE.test(m) || /went wrong|server|try again|problem|unavailable|sorry/i.test(m));
      if (told) return { status: "passed", actual: `The page said something went wrong: "${told.slice(0, 160)}".` };
      if (/500|internal server error|something went wrong|try again later/i.test(d.finalText.slice(0, 1500))) return { status: "passed", actual: "The page showed the server's error, so the visitor can see it did not work." };
      if (crashed) return { status: "failed", actual: `The server failed (500), and the page broke with a JavaScript error instead of a message: ${d.pageErrors[0]}`, severity: "low" };
      return { status: "failed", actual: "The server failed (500), and nothing told the visitor: the page looks as if it is still working.", severity: "low" };
    }
    case "slow-server": {
      // Round 8 (Lucky: "test timeouts"): the server answers late. The page should show it is working, then give the file.
      const busy = [...(d.busy ?? []), ...(d.during ?? []).filter((m) => !FAILED_RE.test(m)).map((m) => `"${m.slice(0, 80)}"`)];
      if (!d.slowed && !failedStep) return { status: "skipped", actual: "Not applicable: the tool works in your browser; nothing was sent to the site's server, so a slow server cannot slow it down." };
      if (failedStep && /^The page said/i.test(failedStep.error ?? "")) return { status: "passed", actual: `The server was slow, and the page told the visitor: ${failedStep.error?.replace(/^The page said: /, "")}` };
      if (failedStep) return { status: "failed", actual: `With a slow server (${Math.round(slowMs(tc) / 1000)} s), ${failedStep.error?.replace(/^No file came back: /, "no file came back: ")}`, severity: "low" };
      if (outputsBad.length) return { status: "failed", actual: `With a slow server, a file came back, but: ${outputsBad.join("; ")}.`, severity: "medium" };
      if (!busy.length) return { status: "blocked", actual: `Needs manual check: the file came back after the slow answer (${Math.round(slowMs(tc) / 1000)} s), but the test saw no sign the tool was working while it waited (no message, spinner or greyed-out button). Check by eye that visitors can see it is working.` };
      return { status: "passed", actual: `The server answered ${Math.round(slowMs(tc) / 1000)} s late; while it waited the page showed ${busy.slice(0, 2).join(" and ")}, and then the file came back and checked out.` };
    }
    case "retry-after-error": {
      if (tc.id === "retry-form") return retryFormVerdict(d, failedStep, bare);
      // Round 8 (Lucky: "test the retry option"): the first send fails (500), the next works.
      if (!d.simulated) return { status: "skipped", actual: "Not applicable: the tool works in your browser; nothing was sent to the site's server, so there was no server error to recover from." };
      if (failedStep && /stayed disabled|not find/i.test(failedStep.error ?? "")) return { status: "failed", actual: `After the server error, the visitor cannot try again: ${bare}. They must reload the page and add the files again.`, severity: "low" };
      if (failedStep) return { status: "failed", actual: `Trying again after the server error did not work: ${failedStep.text}: ${bare}`, severity: "low" };
      if (outputsBad.length) return { status: "failed", actual: `After trying again, a file came back, but: ${outputsBad.join("; ")}.`, severity: "medium" };
      {
        const said = [...(d.seen ?? []), ...(d.during ?? [])].find((m) => FAILED_RE.test(m));
        return { status: "passed", actual: `The first try failed with a server error${said ? ` and the page said "${said.slice(0, 120)}"` : " (the page showed no message about it)"}; pressing again worked and the file came back and checked out.` };
      }
    }
    case "form-timeout": {
      if (failedStep) return { status: "blocked", actual: `Could not test: ${bare}` };
      if (!d.slowed) return { status: "skipped", actual: stoppedSend ? `Not checked: the form sends to another service (${d.stopped[0].replace(/ — .*$/, "")}), not the site's own server.` : "Not checked: nothing was sent to the site's own server (the form sends in a way the test cannot see)." };
      if (has(d.messages, SUCCESS) || /thank(s| you) for (contacting|your (message|enquiry|inquiry))|message (has been |was )?sent/i.test(d.finalText)) return { status: "failed", actual: "The server had not answered yet (the test held the answer for 25 s), but the page already said thank you: if the send then fails, the visitor never knows.", severity: "low" };
      if (d.busy?.length) return { status: "passed", actual: `While the server had not answered, the page showed it was sending: ${d.busy.slice(0, 2).join(" and ")}, and no thank-you.` };
      // A classic form (the whole page is sent) cannot say thank you before the answer, and the browser shows its own loading sign.
      if (d.docSend) return { status: "skipped", actual: "Not needed: this is a classic form (the whole page is sent), so it cannot say thank you before the server answers, and the browser shows its own loading sign while it waits. Whether a second press sends it twice is checked by the double-send test." };
      return { status: "blocked", actual: "Needs manual check: while the server had not answered (the test held it for 25 s), the test saw no sign the form was sending (no greyed-out button, \"Sending…\" or spinner). A visitor may press Send again or leave. Check by hand on a slow connection." };
    }
    case "refresh-after-submit": {
      if (failedStep) return { status: "blocked", actual: `Could not test: ${bare}` };
      const sends = (d.sends ?? []).length - (d.resent ?? []).length;
      if (sends <= 0) return { status: "blocked", actual: "Needs manual check: no send to the site's own server was seen (the form may send to another service, or in a way the test cannot see). Send the form by hand, press F5 and check only one message arrives." };
      // A classic form (the whole page is sent): the answer was made up in the test browser, so it
      // cannot show whether the real site redirects after sending. A browser always offers to send a
      // made-up page again on F5, so "sent again" here would be a false alarm.
      if (d.docSend && d.simulated) return { status: "skipped", actual: "Not checked in test mode: this is a classic form (the whole page is sent), and the site's answer is made up in the test browser, so the test cannot see whether your site redirects after sending (Post/Redirect/Get). To check: send the form once by hand, press F5 on the thank-you page, and see that the browser does not offer to send it again." };
      if (d.resent?.length) return { status: "failed", actual: `Refreshing the page after sending sent the form again (${d.resent[0].replace(/^(\w+) https?:\/\/[^/]+/, "$1 ")}): a visitor who presses F5 on the thank-you page sends the same enquiry twice. After a send, redirect to a thank-you address (Post/Redirect/Get). (Test mode: the answers were made up in the browser, nothing reached the site.)`, severity: "low" };
      return { status: "passed", actual: `After sending, refreshing the page did not send the form again (${d.afterNav?.url ?? d.finalUrl}).` };
    }
    case "back-after-submit": {
      if (failedStep) return { status: "blocked", actual: `Could not test: ${bare}` };
      if (!(d.sends ?? []).length) return { status: "blocked", actual: "Needs manual check: no send to the site's own server was seen. Send the form by hand, press Back and check the page comes back without a warning." };
      if (!d.docSend) return { status: "skipped", actual: "Not needed: the form sends without leaving the page, so Back would leave the page itself." };
      const nav = d.afterNav;
      if (nav && (/confirm form resubmission|ERR_CACHE_MISS|document expired|webpage has expired/i.test(`${nav.text} ${nav.error ?? ""}`) || /^chrome-error:/.test(nav.url))) return { status: "failed", actual: `Going Back after sending showed the browser's "Confirm Form Resubmission" page (${nav.error ?? nav.url}) instead of the form. After a send, redirect to a thank-you address (Post/Redirect/Get).`, severity: "low" };
      if (d.resent?.length) return { status: "failed", actual: `Going Back after sending sent the form again (${d.resent[0].replace(/^(\w+) https?:\/\/[^/]+/, "$1 ")}).`, severity: "low" };
      if (nav?.error) return { status: "blocked", actual: `Could not test: ${nav.error}` };
      if (nav && nav.status >= 400) return { status: "failed", actual: `Going Back after sending showed an error (HTTP ${nav.status}) at ${nav.url}.`, severity: "low" };
      return { status: "passed", actual: `After sending, Back returned to ${nav?.url ?? d.finalUrl} without a warning, and nothing was sent again.` };
    }
    case "session-timeout": {
      if (failedStep) return { status: "blocked", actual: `Could not test: ${failedStep.text.replace(/^./, (c) => c.toLowerCase())}: ${bare}` };
      return { status: "passed", actual: `After the session ended, the next click (${d.steps.find((s) => /link in the app/.test(s.text))?.text.replace(/^Click a link in the app's menu.*$/, "a menu link") ?? "a menu link"}) took the user to the sign-in page (${d.finalUrl}).` };
    }
    case "double-submit": {
      // Round 8 (Lucky: race conditions): the button pressed twice quickly.
      const tool = tc.id.startsWith("double-tool");
      const counts = new Map<string, number>();
      for (const s of d.sends ?? []) counts.set(s, (counts.get(s) ?? 0) + 1);
      const [most, times] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0] ?? ["", 0];
      const where = most ? most.replace(/^(\w+) https?:\/\/[^/]+/, "$1 ") : "";
      if (tool) {
        if (failedStep && /^The page said/i.test(failedStep.error ?? "")) return { status: "failed", actual: `After the button was pressed twice quickly, the tool gave an error instead of the file: ${failedStep.error?.replace(/^The page said: /, "")}`, severity: "medium" };
        if (failedStep && /No file came back/i.test(failedStep.error ?? "")) return { status: "failed", actual: `After the button was pressed twice quickly, ${failedStep.error?.replace(/^No file came back: /, "no file came back: ")}`, severity: "medium" };
        if (failedStep) return { status: "blocked", actual: `Could not test: ${bare}` };
        if (crashed) return { status: "failed", actual: `Pressing the button twice quickly caused a JavaScript error: ${d.pageErrors[0]}`, severity: "medium" };
        if (outputsBad.length) return { status: "failed", actual: `After the button was pressed twice quickly, a file came back, but: ${outputsBad.join("; ")}.`, severity: "medium" };
        const shown = [...outputsGood.filter((t) => /pages?|order|follow/i.test(t)), ...outputsGood].slice(0, 2);
        return { status: "passed", actual: `Pressed twice quickly${d.second ? ` (${d.second})` : ""}: the tool still gave back a correct file (${shown.join("; ")})${times >= 2 ? `. It sent the work to the server ${times} times (${where}), which costs the server double work but did no harm` : ""}.` };
      }
      if (failedStep) return { status: "blocked", actual: `Could not test: ${bare}` };
      if (times >= 2) return { status: "failed", actual: `Pressing Send twice quickly sent the form ${times} times (${times} × ${where}): a visitor who double-clicks sends the same enquiry ${times} times. Turn the button off (or show "Sending...") after the first press.${tc.testMode ? " (Test mode: the sends were stopped in the browser, nothing reached the site.)" : ""}`, severity: "low" };
      if (times === 1) return { status: "passed", actual: `Pressing Send twice quickly sent the form once (${where})${d.second ? `: ${d.second}` : ": the second press was ignored"}.` };
      const refused = d.messages.find((m) => REFUSE.test(m));
      if (refused) return { status: "blocked", actual: `Could not test: the form did not send at all (it said "${refused.slice(0, 120)}").` };
      return { status: "blocked", actual: "Needs manual check: no send was seen after pressing Send twice (the form may send in a way the test cannot see). Double-click Send by hand and check only one message arrives." };
    }
    case "cart-quantity": {
      // Round 8 (Lucky: business-logic tests for shops): a quantity below 1 must not be accepted.
      if (failedStep && /not-see|cart is empty/i.test(`${failedStep.text} ${failedStep.error}`)) return { status: "blocked", actual: `Could not test: the product did not go into the cart (${bare}).` };
      if (failedStep) return { status: "blocked", actual: `Could not test: ${bare}` };
      const c = d.cart;
      if (!c) return { status: "blocked", actual: "Could not test: the cart's quantity box could not be read." };
      if (c.negative) return { status: "failed", actual: `The cart took a quantity of -1 and now shows a negative amount ("${c.negative}"): a buyer could lower the order total.`, severity: "medium" };
      const told = d.messages.find((m) => REFUSE.test(m) || /at least|minimum|positive|greater than/i.test(m));
      if (told) return { status: "passed", actual: `The cart refused a quantity of -1: "${told.slice(0, 140)}".` };
      if (!c.valid) return { status: "passed", actual: "The quantity box does not accept -1 (the browser marks it as not allowed), so the cart was not changed." };
      const n = Number(c.value);
      if (c.value === "" || (Number.isFinite(n) && n >= 0)) return { status: "passed", actual: `The cart did not keep -1: the quantity box now shows ${c.value === "" ? "nothing" : c.value}${n === 0 ? " (the item was removed)" : ""}.` };
      return { status: "blocked", actual: `Needs manual check: the quantity box still shows ${c.value} and no message showed, but no negative amount was seen. Check the cart total by hand.` };
    }
    case "cart-coupon": {
      // Round 8: a made-up coupon code must be refused, and the total must not go down.
      if (failedStep && /not-see|cart is empty/i.test(`${failedStep.text} ${failedStep.error}`)) return { status: "blocked", actual: `Could not test: the product did not go into the cart (${bare}).` };
      if (failedStep) return { status: "blocked", actual: `Could not test: ${bare}` };
      const all = [...(d.seen ?? []), ...d.messages];
      const ok = all.find((m) => /(coupon|code|discount|promo).{0,30}(applied|accepted|added|success)|you saved|you save/i.test(m) && !/not (been )?applied|invalid|not valid|does not exist|doesn't exist|expired/i.test(m));
      const no = all.find((m) => /invalid|not valid|does not exist|doesn't exist|not found|expired|not (be )?applied|unknown|incorrect|wrong|isn't|is not/i.test(m));
      if (no) return { status: "passed", actual: `The shop refused the made-up code: "${no.slice(0, 140)}".` };
      if (ok) return { status: "failed", actual: `The shop accepted a made-up coupon code ("${ok.slice(0, 140)}"): anyone can get a discount by typing any code.`, severity: "medium" };
      return { status: "blocked", actual: "Needs manual check: after applying a made-up coupon code, no message showed (neither refused nor applied). Check by hand that the total did not change." };
    }
    case "signup-validation":
    case "contact-validation":
    case "form-combos":
    case "form-formats":
    case "forgot-password":
    case "newsletter": {
      if (failedStep) return { status: "blocked", actual: `Could not fill the form: ${failedStep.error}` };
      // Round 10: the message of the field under test, never another field's (the form read right after Send).
      if (tc.field?.length) {
        const v = tc.accept ? acceptVerdict(tc.field, d) : validationVerdict(tc.field, d);
        if (v) return v;
        // The browser let the form go out with the valid value in it (test mode stopped the request): it was accepted.
        if (tc.accept && stoppedSend) return { status: "passed", actual: `The form accepted the valid value and tried to send it (blocked by test mode: ${sentList[0].replace(/ — .*$/, "")}, nothing reached the site).` };
        if (tc.accept) return { status: "blocked", actual: "Needs manual check: the form could not be read after pressing Send, so whether it accepted the valid value is not known." };
      }
      // Round 9: the form's own words (the red text under each field, the banner), never the
      // browser's "Failed to fetch" when the test stopped the send.
      const real = d.form?.found ? [...d.form.fields.filter((f) => f.shown && (f.marked || f.own)).map((f) => `${f.label}: ${messageOf(f)}`), ...d.form.banners].filter((m) => !NETWORK_NOISE.test(m)) : d.messages.filter((m) => !NETWORK_NOISE.test(m));
      const fieldMsgs = real.filter((m) => /^[^:]{1,40}: /.test(m));
      const refusal = real.find((m) => REFUSE.test(m)) ?? fieldMsgs[0];
      if (refusal) {
        const banner = real.find((m) => m !== refusal && !fieldMsgs.includes(m) && REFUSE.test(m));
        return { status: "passed", actual: `The form refused it: "${refusal}"${fieldMsgs.length > 1 ? ` (and ${fieldMsgs.slice(1, 3).map((m) => `"${m}"`).join(", ")})` : ""}${banner ? `, with the message "${banner.slice(0, 160)}"` : ""}.` };
      }
      // Lucky: "If a request was sent, the form did not refuse it. Show Needs manual check, and add a
      // note: no validation message appeared before sending." Test mode stopped the send, so the
      // site's server never answered: it may still check the details itself.
      if (stoppedSend)
        return { status: "blocked", actual: `Needs manual check: blocked by test mode. The form sent the details (the test stopped the request in the browser: ${sentList[0].replace(/ — .*$/, "")}), so the site's server never answered. Note: no validation message appeared before sending.${d.messages.some((m) => NETWORK_NOISE.test(m)) ? ` The page then said "${d.messages.find((m) => NETWORK_NOISE.test(m))}", which is the browser's own message for the stopped request, not the form's.` : ""} Check by hand that the server refuses it, or run on a test copy with "Send forms" on.` };
      // Round 10: the form neither refused it nor sent it: nothing to go on (rule 12: never a bug).
      if (d.form?.found || tc.field?.length) return { status: "blocked", actual: `Needs manual check: after pressing Send, the form showed no message${tc.field?.length && !tc.field.includes("*") ? ` at the field under test (${tc.field.join(", ")})` : ""} and sent nothing the test could see. Check by hand that it asks for a correct value.` };
      return { status: "failed", actual: "Nothing showed what was wrong.", severity: "low" };
    }
    case "contact-spam": {
      if (failedStep) return { status: "blocked", actual: `Could not test: ${failedStep.error}` };
      // Round 10 (Lucky: "Spam filter stopped the fake text passed with the unrelated dropdown
      // message"): only words of a spam filter or bot check count, never a field's own message.
      const said = [...(d.form?.banners ?? []), ...d.messages].find((m) => SPAM_BLOCK.test(m) && !isFieldLine(m, d.form));
      if (said) return { status: "passed", actual: `The spam filter stopped the fake text: "${said.slice(0, 160)}".` };
      if (tc.testMode) return { status: "skipped", actual: "Not checked in test mode: the request is stopped in the browser before the site's spam filter can answer. Turn on \"Send forms\" on a test site or your own site to check it." };
      if (has([d.finalText], SUCCESS)) return { status: "failed", actual: "The form accepted throw-away text (\"this is only for the testing purpose\") and said thank you: there is no spam filter.", severity: "low" };
      return { status: "blocked", actual: "Needs manual check: after sending the fake text, no spam message and no thank-you showed. Check by hand whether the site's spam filter stops it." };
    }
    case "contact-submit": {
      if (failedStep) return { status: "failed", actual: `${failedStep.text}: ${failedStep.error}` };
      // A realistic enquiry stopped by a spam filter or bot check: the filter is not a bug, the test could not get past it.
      const spam = d.messages.find((m) => SPAM_BLOCK.test(m));
      if (spam) return { status: "blocked", actual: `Could not test (blocked by spam filter): the form refused a realistic enquiry with "${spam}". Ask the site owner to allow the test email address, or check the form by hand.` };
      if (tc.testMode) {
        if (crashed) return { status: "failed", actual: `Pressing Send gave a JavaScript error: ${d.pageErrors[0]}`, severity: "high" };
        // (A form the test could read was judged above: its fields' own messages.)
        const refused = d.form?.found ? undefined : d.messages.find((m) => !NETWORK_NOISE.test(m) && (REFUSE.test(m) || /:/.test(m)));
        if (refused && /verif(y|ied|ication)|confirm your e-?mail|otp|one.time code/i.test(refused)) return { status: "blocked", actual: `Could not test (email verification needed): the form says "${refused}". It needs a code from the inbox before it can be sent. Turn on the test mailbox for a test copy, or check it by hand.` };
        // Round 10 (rule 12): a refusal of the test's own details is "could not test", never a bug.
        if (refused && !stoppedSend) return { status: "blocked", actual: `Could not test: the form did not accept the test's details ("${refused.slice(0, 160)}"), so it never tried to send.` };
        // Round 10 (Lucky, rule 13: "If our test mode blocks a request, write blocked by test mode, not
        // Passed and not a bug"): the form took every field and tried to send; the answer was not seen.
        if (stoppedSend) return { status: "skipped", actual: `Blocked by test mode: the form took every field (${d.filled?.filled.length ?? "all"} filled with valid test data) and tried to send them (${sentList[0].replace(/ — .*$/, "")}). The test stopped the request in the browser, so no enquiry reached the site and its thank-you message was not checked. Turn on "Send forms" on a test copy to check the whole send.` };
        if (has(said, SUCCESS)) return { status: "passed", actual: "Test mode: a thank-you message showed." };
        return { status: "blocked", actual: "Could not test: pressing Send showed nothing and sent nothing the test could see (the form may send in a way the test cannot watch)." };
      }
      if (d.failedRequests.some((r) => /^5\d\d/.test(r))) return { status: "failed", actual: `The server failed while sending: ${d.failedRequests.find((r) => /^5\d\d/.test(r))}`, severity: "critical" };
      if (has(said, SUCCESS)) return { status: "passed", actual: `A thank-you message showed${d.tracking.length ? `, and tracking fired: ${[...new Set(d.tracking)].slice(0, 4).join(", ")}` : ""}.` };
      return { status: "failed", actual: "The enquiry was sent but no thank-you or confirmation showed: visitors will send it again or give up." };
    }
    case "search":
      if (failedStep) return { status: "failed", actual: `${failedStep.text}: ${failedStep.error}` };
      if (d.failedRequests.some((r) => /^5\d\d/.test(r))) return { status: "failed", actual: `Search failed on the server: ${d.failedRequests[0]}` };
      if (/no (results|matches|products)|nothing found|0 results/i.test(d.finalText)) return { status: "failed", actual: "Search found nothing for a word that is on the site." };
      return { status: "passed", actual: `Results showed (${d.finalUrl}).` };
    case "search-nothing":
      if (failedStep) return { status: "blocked", actual: failedStep.error ?? "" };
      // Practice-site run (the-internet home page filter): "No examples match." is a no-results message too.
      if (/no (results|matches|match|products|items)|\bno \w+(?: \w+)? match(es|ed)?\b|nothing (was )?(found|matches)|0 results|didn't match|did not match|try (a )?different/i.test(d.finalText)) return { status: "passed", actual: 'The page said there were no results.' };
      return { status: "failed", actual: 'No "no results" message: the visitor sees an empty or unchanged page.' };
    case "keyboard-form": {
      if (failedStep) return { status: "blocked", actual: `Could not test: ${failedStep.error}` };
      const k = d.keyboard;
      if (!k) return { status: "blocked", actual: "Could not test: the keyboard journey did not run." };
      const names = (l: string[]) => l.map((x) => `"${x}"`).join(", ");
      // Focus went all the way round (or reached the button) without these: a keyboard user cannot get there.
      const ranOut = k.presses >= 250 && !k.send;
      const problems = [
        k.missed.length && !ranOut ? `Tab never reaches ${names(k.missed)}, so a keyboard user cannot fill ${k.missed.length === 1 ? "it" : "them"} in` : "",
        k.hasSend && !k.send && !ranOut && !k.sendDisabled ? "Tab never reaches the send button, so a keyboard user cannot send the form" : "",
      ].filter(Boolean);
      if (problems.length) return { status: "failed", actual: `${problems.join("; ")}. Tab reached: ${names(k.reached) || "no field"}.`, severity: "medium" };
      // A greyed-out button never takes focus in any browser: the form still wants something (a correct
      // answer, a rating) the test could not give. Practice run: Juice Shop's feedback form.
      if (k.sendDisabled) return { status: "blocked", actual: `Needs manual check: Tab reached every field (${names(k.reached)}), but the send button stays greyed out until the form is complete (it wants something the test could not give, such as a correct answer or a rating), and a greyed-out button cannot take focus. Check by hand that Tab reaches it once the form is filled in.` };
      if (ranOut) return { status: "blocked", actual: `Needs manual check: after 250 presses of Tab the keyboard had not reached the form's send button (the page has a very long Tab order before it). Fields reached: ${names(k.reached) || "none"}.` };
      if (k.untyped.length) return { status: "blocked", actual: `Needs manual check: Tab reached every field, but typing with the keyboard changed nothing in ${names(k.untyped)} (it may be a custom box that needs another key).` };
      return { status: "passed", actual: `With the keyboard alone, Tab reached all ${k.reached.length} field${k.reached.length === 1 ? "" : "s"} in this order: ${names(k.reached)}${k.hasSend ? ", then the send button" : ""}, and typing filled each one. Nothing was sent.` };
    }
    case "shop-catalogue": {
      // Practice-site run: "Found:" is what the check saw itself, product by product; anything else
      // (safe mode stopped the cart, too few products to compare) is not the shop's fault.
      if (failedStep && /^Found: /.test(failedStep.error ?? "")) return { status: "failed", actual: (failedStep.error ?? "").slice(7), severity: "medium" };
      if (failedStep && /^Skip: /.test(failedStep.error ?? "")) return { status: "skipped", actual: `Not needed: ${(failedStep.error ?? "").slice(6)}.` };
      if (failedStep) return { status: "blocked", actual: `Needs manual check: Could not test: ${failedStep.error}` };
      return { status: "passed", actual: d.catalogue ?? "Every product worked." };
    }
    case "cart-checkout":
      if (failedStep) return { status: "failed", actual: `${failedStep.text}: ${failedStep.error}` };
      return { status: "passed", actual: `The product went into the cart and checkout opened (${d.finalUrl}). Stopped before payment.${d.stopped.length ? ` Safe mode stopped: ${d.stopped.join("; ")}.` : ""}` };
    default:
      if (failedStep) return { status: "failed", actual: `${failedStep.text}: ${failedStep.error}` };
      if (crashed) return { status: "failed", actual: `JavaScript error: ${d.pageErrors[0]}`, severity: "medium" };
      return { status: "passed", actual: "Worked as expected." };
  }
}
