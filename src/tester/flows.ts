import { couldNotAct } from "../manual-checks.js";
import type { Severity } from "../types.js";
import type { RunData } from "./runner.js";
import type { FileSet } from "./testfiles.js";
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
      const n = c.meta?.multiple ? Math.min(3, set.good.length) : 1;
      const { expect, says } = toolExpectation(p, set, n);
      const fileIds = set.good.slice(0, n).map((f) => f.path);
      out.push({
        id: id("upload-convert"),
        kind: "upload-convert",
        title: `${p.heading || p.title}: upload ${n === 1 ? "a file" : `${n} files`}, convert, and check the result`,
        why: `${p.url} has an upload form (${c.label.replace(/^Upload: /, "")}). This is what visitors come for.`,
        url: p.url,
        steps: [
          { do: "upload", target: c.selector ?? "input[type=file]", files: fileIds },
          { do: "wait", ms: 1500 },
          { do: "screenshot", label: "files added" },
          { do: "download", target: "@action", expect },
        ],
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
        steps: [{ do: "upload", target: c.selector ?? "input[type=file]", files: [set.wrong.path] }, { do: "wait", ms: 1500 }, { do: "click", target: "@action" }, { do: "wait", ms: 3000 }],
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
            { do: "fill", target: `${login.selector} input[type=email], ${login.selector} input[type=text]`, value: creds.username as string },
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
          { do: "fill", target: `${login.selector} input[type=email], ${login.selector} input[type=text]`, value: creds?.username ?? "glv-test-nobody@example.com" },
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
          { do: "fill", target: `${forgot.selector} input[type=email], ${forgot.selector} input[type=text]`, value: "not-an-email" },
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
        steps: [
          { do: "fill", target: "@field:name", value: ENQUIRY.name, scope: contact.selector },
          { do: "fill", target: "@field:email", value: input.testEmail || ENQUIRY.email, scope: contact.selector },
          { do: "fill", target: "@field:message", value: ENQUIRY.message, scope: contact.selector },
          { do: "click", target: "@submit", scope: contact.selector },
          { do: "wait", ms: 4000 },
        ],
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
        steps: [
          { do: "fill", target: "@field:name", value: "test", scope: contact.selector },
          { do: "fill", target: "@field:email", value: input.testEmail || ENQUIRY.email, scope: contact.selector },
          { do: "fill", target: "@field:message", value: SPAM_TEXT, scope: contact.selector },
          { do: "click", target: "@submit", scope: contact.selector },
          { do: "wait", ms: 3000 },
        ],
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
          { do: "click", target: cart.selector as string },
          { do: "wait", ms: 2500 },
          { do: "open", url: "/cart" },
          { do: "wait", ms: 1500 },
          { do: "not-see", text: "cart is empty" },
          { do: "click", target: "Checkout" },
          { do: "wait", ms: 3000 },
          { do: "screenshot", label: "checkout (stopped before payment)" },
        ],
        expected: "The product is in the cart and the checkout page opens with its form. The test stops there: no order is placed.",
        severity: "critical",
        by: "rules",
      });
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
        steps: [{ do: "click", target: booking.selector as string }, { do: "wait", ms: 3500 }, { do: "page-ok" }, { do: "screenshot", label: "booking calendar (nothing booked)" }],
        expected: "A booking page or calendar opens with times to choose. The test stops there: nothing is booked.",
        severity: "medium",
        by: "rules",
      });
    }
    const nav = comps.find((c) => c.kind === "nav");
    const items = String(nav?.meta?.items ?? "")
      .split("\n")
      .map((l) => l.split("|"))
      .filter((x) => x.length === 2 && x[0] && x[1])
      .slice(0, 5);
    if (nav && items.length >= 2 && first("menu")) {
      out.push({
        id: id("main-menu"),
        kind: "main-menu",
        title: `Use the main menu: ${items.map((x) => x[0]).join(", ")}`,
        why: "The menu is how visitors find their way. Each menu link should open its page, and the menu should work on a phone too.",
        url: p.url,
        steps: [
          ...items.flatMap(([text, href]): Action[] => [
            // A plain selector, not the start page's marks: the start page is opened again between links.
            { do: "click", target: `css=:is(header nav, nav, [role=navigation]) a[href="${href.replace(/"/g, "")}"]:visible`, label: `the menu link "${text}"` },
            { do: "wait", ms: 1200 },
            { do: "page-ok" },
            { do: "open", url: p.url },
          ]),
          { do: "phone" },
          { do: "click", target: "@menu" },
          // Round 6 (Lucky): wait for the menu's animation, take the picture of the open menu, then
          // look for the item in the whole open menu, ignoring case.
          { do: "screenshot", label: "menu open on a phone" },
          { do: "menu-has", text: items[0][0] },
        ],
        expected: "Every menu link opens its page without an error, and on a phone the menu opens and shows its links.",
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

/** Decides whether a case passed, from what happened, the way a tester would read the screen. */
export function judge(tc: TestCase, d: RunData): Verdict {
  const failedStep = d.steps.find((s) => !s.ok);
  const outputsBad = d.outputs.flatMap((o) => o.checks.filter((c) => !c.ok).map((c) => c.text));
  const outputsGood = d.outputs.flatMap((o) => o.checks.filter((c) => c.ok).map((c) => c.text));
  const said = [...d.messages, d.finalText.slice(0, 1500)];
  const crashed = d.pageErrors.length > 0;
  const stoppedSend = d.stopped.length > 0;

  // Round 7: a combination the form does not need (the field is not marked required): skipped.
  if (failedStep && /^Skip: /.test(failedStep.error ?? "")) return { status: "skipped", actual: `Not needed: ${(failedStep.error ?? "").slice(6)}.` };
  // A button that is disabled until something is chosen (a page, a file) was not pressed: that is
  // the test's own order of steps, not a bug. Said as "could not test", never as a failure.
  if (failedStep && /is disabled/i.test(failedStep.error ?? "") && tc.kind !== "upload-nothing") {
    return { status: "blocked", actual: `Could not test: ${failedStep.error}.` };
  }
  // Round 6 (Lucky): when the test cannot find, fill, click or get an answer, it says "Could not
  // test" or "Needs manual check", never a bug. (A missing button is the expected result of two cases.)
  if (failedStep && /^Needs manual check/i.test(failedStep.error ?? "")) return { status: "blocked", actual: `${failedStep.error}.` };
  if (failedStep && couldNotAct(failedStep.error) && tc.kind !== "upload-wrong-type" && tc.kind !== "upload-nothing") {
    return { status: "blocked", actual: `Could not test: ${failedStep.text.replace(/^./, (c) => c.toLowerCase())}: ${failedStep.error}.` };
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
      return { status: "failed", actual: `The booking link opened ${d.finalUrl}, but no calendar, panel or times to choose showed.`, severity: "medium" };
    }
    case "main-menu":
      if (failedStep) return { status: "failed", actual: `${failedStep.text}: ${failedStep.error}` };
      return { status: "passed", actual: `Every menu link opened its page, and the menu opened on a phone (${d.steps.filter((s) => s.text.startsWith("Check the page opened")).length} pages checked).` };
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
      if (failedStep) return { status: "blocked", actual: `Could not test: ${failedStep.error}` };
      const told = d.messages.find((m) => REFUSE.test(m) || /offline|connection|network|internet|try again|unable to (send|connect)|went wrong/i.test(m));
      if (told) return { status: "passed", actual: `The page said it could not be sent: "${told.slice(0, 160)}".` };
      if (/^chrome-error:/.test(d.finalUrl) || /ERR_INTERNET_DISCONNECTED|no internet|you are offline|you're offline/i.test(d.finalText)) return { status: "passed", actual: 'The browser showed its own "no internet" page, so the visitor can see it was not sent.' };
      if (crashed) return { status: "failed", actual: `With no connection, the page broke with a JavaScript error and said nothing: ${d.pageErrors[0]}`, severity: "low" };
      if (has(d.messages, SUCCESS) || /thank(s| you) for (contacting|your (message|enquiry|inquiry))|message (has been |was )?sent/i.test(d.finalText)) return { status: "failed", actual: "With no connection, the page still said the message was sent: the visitor thinks it went, but nothing left the browser.", severity: "medium" };
      return { status: "failed", actual: "With no connection, nothing told the visitor the message could not be sent: they may think it went.", severity: "low" };
    }
    case "form-server-error": {
      if (failedStep) return { status: "blocked", actual: `Could not test: ${failedStep.error}` };
      if (!d.simulated) {
        return { status: "skipped", actual: stoppedSend ? `Not checked: the form sends to another service (${d.stopped[0].replace(/ — .*$/, "")}), whose answer the test does not make up.` : "Not checked: nothing was sent to the site's server (the page works in the browser, or sends in a way the test cannot see)." };
      }
      if (has(d.messages, SUCCESS) || /thank(s| you) for (contacting|your (message|enquiry|inquiry))|message (has been |was )?sent|converted successfully|download (is )?ready/i.test(d.finalText)) return { status: "failed", actual: "The server failed (500), but the page said it worked: the visitor thinks it went through, and it is lost.", severity: "medium" };
      const told = d.messages.find((m) => REFUSE.test(m) || /went wrong|server|try again|problem|unavailable|sorry/i.test(m));
      if (told) return { status: "passed", actual: `The page said something went wrong: "${told.slice(0, 160)}".` };
      if (/500|internal server error|something went wrong|try again later/i.test(d.finalText.slice(0, 1500))) return { status: "passed", actual: "The page showed the server's error, so the visitor can see it did not work." };
      if (crashed) return { status: "failed", actual: `The server failed (500), and the page broke with a JavaScript error instead of a message: ${d.pageErrors[0]}`, severity: "low" };
      return { status: "failed", actual: "The server failed (500), and nothing told the visitor: the page looks as if it is still working.", severity: "low" };
    }
    case "signup-validation":
    case "contact-validation":
    case "form-combos":
    case "forgot-password":
    case "newsletter":
      if (failedStep) return { status: "blocked", actual: `Could not fill the form: ${failedStep.error}` };
      if (has(d.messages, REFUSE) || d.messages.some((m) => /:/.test(m))) return { status: "passed", actual: `The form refused it: "${d.messages[0]}".` };
      if (stoppedSend) return { status: "failed", actual: `The form tried to send the bad details without any warning in the browser (safe mode stopped it: ${d.stopped[0]}).`, severity: tc.kind === "contact-validation" ? "medium" : "low" };
      return { status: "failed", actual: "Nothing showed what was wrong.", severity: "low" };
    case "contact-spam": {
      if (failedStep) return { status: "blocked", actual: `Could not test: ${failedStep.error}` };
      const said = d.messages.find((m) => SPAM_BLOCK.test(m) || REFUSE.test(m));
      if (said) return { status: "passed", actual: `The spam filter stopped the fake text: "${said}".` };
      if (tc.testMode) return { status: "skipped", actual: "Not checked in test mode: the request is stopped in the browser before the site's spam filter can answer. Turn on \"Send forms\" on a test site or your own site to check it." };
      if (has([d.finalText], SUCCESS)) return { status: "failed", actual: "The form accepted throw-away text (\"this is only for the testing purpose\") and said thank you: there is no spam filter.", severity: "low" };
      return { status: "passed", actual: "The fake text was not accepted (no thank-you message)." };
    }
    case "contact-submit": {
      if (failedStep) return { status: "failed", actual: `${failedStep.text}: ${failedStep.error}` };
      // A realistic enquiry stopped by a spam filter or bot check: the filter is not a bug, the test could not get past it.
      const spam = d.messages.find((m) => SPAM_BLOCK.test(m));
      if (spam) return { status: "blocked", actual: `Could not test (blocked by spam filter): the form refused a realistic enquiry with "${spam}". Ask the site owner to allow the test email address, or check the form by hand.` };
      if (tc.testMode) {
        if (crashed) return { status: "failed", actual: `Pressing Send gave a JavaScript error: ${d.pageErrors[0]}`, severity: "high" };
        const refused = d.messages.find((m) => REFUSE.test(m) || /:/.test(m));
        if (refused && !stoppedSend) return { status: "failed", actual: `The form refused real-looking details: "${refused}".`, severity: "high" };
        if (stoppedSend) return { status: "passed", actual: `Test mode: the form took the details and sent them (${d.stopped[0].replace(/ — .*$/, "")}); the request was stopped in the browser, so no enquiry reached the site.` };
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
      if (/no (results|matches|products|items)|nothing (was )?found|0 results|didn't match|did not match|try (a )?different/i.test(d.finalText)) return { status: "passed", actual: 'The page said there were no results.' };
      return { status: "failed", actual: 'No "no results" message: the visitor sees an empty or unchanged page.' };
    case "cart-checkout":
      if (failedStep) return { status: "failed", actual: `${failedStep.text}: ${failedStep.error}` };
      return { status: "passed", actual: `The product went into the cart and checkout opened (${d.finalUrl}). Stopped before payment.${d.stopped.length ? ` Safe mode stopped: ${d.stopped.join("; ")}.` : ""}` };
    default:
      if (failedStep) return { status: "failed", actual: `${failedStep.text}: ${failedStep.error}` };
      if (crashed) return { status: "failed", actual: `JavaScript error: ${d.pageErrors[0]}`, severity: "medium" };
      return { status: "passed", actual: "Worked as expected." };
  }
}
