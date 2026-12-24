import { couldNotAct } from "../manual-checks.js";
import type { Severity } from "../types.js";
import type { RunData } from "./runner.js";
import { TEST_COLOURS, type FileSet } from "./testfiles.js";
import { acceptVerdict, messageOf, sendGate, validationVerdict, type FormState } from "./forms.js";
import type { Action, CaseKind, Component, OutputExpectation, PageInfo, SiteMap, StepRecord, TestCase } from "./types.js";
import { timingLine, TOO_SLOW_TOOL_MS } from "./tool-coverage.js";
import { saysFailed, withoutFileNames } from "./tool-steps.js";
import { SQL_ERROR } from "./journeys.js";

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

/** Round 12 again: a form's own line that only says the send failed ("Could not send, please try again"). */
export const SEND_FAILED = /could ?n[o']t (be )?(send|sent|submit)|(failed|unable) to (send|submit)|not (be(en)? )?sent|(send|sending|submission) failed|something went wrong|please try again|try again later|network (error|problem)|server error/i;
/** Words that name what is wrong with a value: such a line is the form's check, not a failed send. */
const VALUE_WORDS = /\b(e-?mail|phone|number|name|address|field|valid|invalid|required|format|characters?|digits?|too (short|long)|missing|enter|@)\b/i;
export const NETWORK_NOISE = /failed to fetch|networkerror|network ?error|load failed|network request failed|net::err_|err_blocked_by_client|err_failed|fetch failed|request failed|could not connect to the server|the internet connection appears to be offline/i;

export const SUCCESS = /thank(s| you)|received|we('ll| will) (be in touch|get back|contact)|message (has been |was )?sent|success|submitted|subscribed|confirm(ation)? (email|link)|check your (email|inbox)|added to (your )?(cart|bag|basket)/i;

/** What the output of a file tool should be, from what the page says it does. */
export function toolExpectation(p: PageInfo, files: FileSet, uploaded: number): { expect: OutputExpectation; says: string } {
  const text = `${p.heading} ${p.title} ${p.url}`.toLowerCase();
  const total = files.good.slice(0, uploaded).reduce((n, f) => n + f.bytes, 0);
  // Round 11 (Lucky B8): rotate turns the pages; unlock gives a PDF with no password.
  if (/rotate/.test(text) && files.family === "pdf") return { expect: { type: "pdf", rotated: true, noBlankPages: true }, says: "the PDF with its pages turned" };
  if (/unlock|remove (the )?password|decrypt/.test(text) && files.family === "pdf") return { expect: { type: "pdf", unlocked: true }, says: "the PDF, opening without a password" };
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

/** Round 11 (B7): tool pages whose main journey runs, whose two mistakes run, and that get the deeper tests. */
export const MAX_TOOL_PAGES = 40;
export const MISTAKE_TOOL_PAGES = 10;
export const DEEP_TOOL_PAGES = 6;
export const ENGINE_TOOL_PAGES = 2;
export const ENGINE_NAME = { firefox: "Firefox", webkit: "WebKit (Safari's engine)" } as const;
/** Promises the test checks itself (the others go to a person, in the notes). */
export const AUTO_CLAIMS = ["in-browser", "secure", "no-signup", "free"];

/**
 * Round 11 (Lucky B9 to B13): the deeper tests of one tool page. The awkward files (password,
 * damaged, empty, long, odd names, at the page's limits), its promises ("works in your browser",
 * "no sign-up"), each of its own controls, and the whole task with the keyboard only.
 */
/** Whether a file input's accept list takes this type ("" or "image/*" takes every picture). */
export function takesType(accept: string, mime: string, ext: string): boolean {
  const list = accept.toLowerCase().split(",").map((x) => x.trim()).filter(Boolean);
  if (!list.length) return true;
  return list.some((x) => x === mime || x === ext || (ext === ".jpg" && x === ".jpeg") || x === `${mime.split("/")[0]}/*` || x === "*/*");
}

export function deepToolCases(p: PageInfo, c: Component, set: FileSet, task: ReturnType<typeof toolTask>): TestCase[] {
  const out: TestCase[] = [];
  const name = p.heading || p.title || p.url;
  const target = c.selector ?? "input[type=file]";
  const loose: OutputExpectation = { minBytes: 50, ...(task.expect.type ? { type: task.expect.type } : {}), ...(task.expect.rotated ? { rotated: true } : {}), ...(task.expect.unlocked ? { unlocked: true } : {}) };
  for (const e of set.edge ?? []) {
    if ((e.kind === "same-name" || e.kind === "many") && !c.meta?.multiple) continue;
    // A JPG must work only where the picker says it takes JPGs (a PNG-only tool may refuse it).
    let want = e.want;
    if (e.kind === "jpg" && !takesType(String(c.meta?.accept ?? ""), "image/jpeg", ".jpg")) want = "either";
    if (e.kind === "webp" && !takesType(String(c.meta?.accept ?? ""), "image/webp", ".webp")) want = "either";
    // A merge tool needs two files: the awkward one goes next to a good one.
    const files = task.tool === "merge" && e.files.length < 2 && set.good[0] ? [e.files[0].path, set.good[0].path] : e.files.map((f) => f.path);
    const label = e.kind === "same-name" ? "Two different files with the same name" : e.files.length > 2 ? `${e.files.length} files at once` : e.files[0].label;
    out.push({
      id: id("upload-edge"),
      kind: "upload-edge",
      title: `${name}: upload ${label.replace(/^(A|An|Two) /, (w) => w.toLowerCase())}`,
      why: `Real visitors bring awkward files. ${e.expected}`,
      url: p.url,
      steps: [{ do: "upload", target, files }, { do: "wait", ms: 1500 }, { do: "screenshot", label: "awkward file added" }, { do: "download", target: "@action", expect: loose }],
      expected: e.expected,
      severity: want === "result" ? "medium" : "low",
      by: "rules",
      edge: { kind: e.kind, want, label },
    });
  }
  const claims = (set.claims ?? []).filter((x) => AUTO_CLAIMS.includes(x.kind));
  if (claims.length) {
    out.push({
      id: id("tool-claim"),
      kind: "tool-claim",
      title: `${name}: check what the page promises (${claims.map((x) => x.kind.replace(/-/g, " ")).join(", ")})`,
      why: `The page says ${claims.map((x) => `"${x.said}"`).join(" and ")}. Visitors choose the tool for that, so it is tested, not taken on trust.`,
      url: p.url,
      steps: [...toolSteps(c, task), { do: "download", target: "@action", expect: task.expect }],
      expected: claims.map((x) => `${x.kind.replace(/-/g, " ")}: ${x.how}`).join("; "),
      severity: "medium",
      by: "rules",
      claims: claims.map((x) => ({ kind: x.kind, said: x.said, how: x.how })),
    });
  }
  out.push({
    id: id("tool-controls"),
    kind: "tool-controls",
    title: `${name}: press each of the tool's own buttons and options once`,
    why: "Every control a visitor can press must work: move, rotate, remove, the options lists and switches. A broken one is only found by pressing it.",
    url: p.url,
    steps: [...toolSteps(c, task), { do: "controls" }, { do: "screenshot", label: "after every control" }],
    expected: "Each control does its job without a page error, a blank page or a server error.",
    severity: "medium",
    by: "rules",
  });
  out.push({
    id: id("tool-keyboard"),
    kind: "tool-keyboard",
    title: `${name}: use the tool with the keyboard only`,
    why: "Keyboard and screen-reader users must be able to add a file, press the button and be told the result is ready (WCAG 2.1.1 and 4.1.3).",
    url: p.url,
    steps: [{ do: "keyboard-tool", files: task.files }, { do: "screenshot", label: "keyboard only" }],
    expected: "Tab reaches the file picker and Enter opens it, Tab reaches the main button, and the result is announced (aria-live or role=status).",
    severity: "medium",
    by: "rules",
  });
  return out;
}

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
      // Round 11 (Lucky B7: "every tool page tested"): the main journey on up to 40 tool pages; the
      // mistakes on the first 10, and the awkward files, promises, controls and keyboard on the first 6.
      const toolNo = out.filter((t) => t.kind === "upload-convert").length + 1;
      if (!set || toolNo > MAX_TOOL_PAGES) continue;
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
      if (toolNo <= DEEP_TOOL_PAGES) out.push(...deepToolCases(p, c, set, task));
      // Round 11 (Lucky B13): the main task in Firefox and in WebKit (Safari's engine), on the first 2 tool pages.
      if (toolNo <= ENGINE_TOOL_PAGES)
        for (const engine of ["firefox", "webkit"] as const)
          out.push({
            id: id("tool-browser"),
            kind: "tool-browser",
            title: `${p.heading || p.title}: the main task in ${ENGINE_NAME[engine]}`,
            why: `Visitors use ${engine === "firefox" ? "Firefox" : "Safari on iPhone and Mac"} too. The same upload, run and download must work there.`,
            url: p.url,
            steps: [...toolSteps(c, task), { do: "download", target: "@action", expect }],
            expected: `In ${ENGINE_NAME[engine]}, the site gives back ${says}.`,
            severity: "medium",
            by: "rules",
            engine,
          });
      if (toolNo > MISTAKE_TOOL_PAGES) continue;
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
        steps: [{ do: "list-size", phase: "before" }, { do: "fill", target: field, value: "zzqxglvnothing" }, { do: "press", key: "Enter" }, { do: "wait", ms: 3000 }, { do: "list-size", phase: "after" }],
        expected: 'A "no results" message (or an empty list, for a filter box).',
        severity: "low",
        by: "rules",
      });
      // Round 12 (Lucky B14: "a hostile-input search task"): odd text a real visitor (or a bot) types.
      out.push({
        id: id("search-hostile"),
        kind: "search-hostile",
        title: "Search with odd and hostile text (long, spaces, emoji, right-to-left, quotes, tags, 10,000 characters)",
        why: "Visitors paste long text, emoji and other alphabets, and bots try quotes and tags. The search must not crash, show a raw error, or put the typed text into the page as HTML.",
        url: p.url,
        steps: [{ do: "hostile-search", target: field }, { do: "screenshot", label: "after the last odd search" }],
        expected: "Each search gives results or a no-results message: no server error, no raw error text (database errors, stack traces), and typed tags are shown as plain text.",
        severity: "medium",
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
      // Round 11 (Lucky A6: "store flow: browse, add and remove from the cart, checkout to payment"):
      // one journey a shopper makes, end to end. Two products when the page has two, then one removed.
      const adds = comps.filter((c) => c.kind === "add-to-cart").slice(0, 2);
      const label = (c: (typeof adds)[number]) => `the "${c.label.replace(/^Add to cart: /, "")}" button`;
      out.push({
        id: id("store-journey"),
        kind: "store-journey",
        title: adds.length > 1 ? "Store journey: add two products, remove one in the cart, go to checkout (stop before paying)" : "Store journey: add a product, open the cart, go to checkout (stop before paying)",
        why: `${p.url} sells products. A shopper's whole path (product, cart, checkout) has to work end to end, not only each part.`,
        url: p.url,
        steps: [
          ...adds.flatMap((c): Action[] => [{ do: "click", target: c.selector as string, label: label(c) }, { do: "wait", ms: 2000 }]),
          { do: "open-cart" },
          { do: "wait", ms: 1500 },
          { do: "not-see", text: "cart is empty" },
          ...(adds.length > 1 ? ([{ do: "cart-remove" }, { do: "not-see", text: "cart is empty" }] as Action[]) : []),
          { do: "click", target: "Checkout" },
          { do: "wait", ms: 3000 },
          { do: "fill-checkout" },
          { do: "screenshot", label: "checkout reached (stopped before payment)" },
        ],
        expected: "Each product goes into the cart, Remove takes one out and leaves the other, and checkout opens with its form. The test stops there: no order is placed.",
        severity: "high",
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
        // Round 12 (demo run: "Use the main menu: All demos 88, Websites 34"): a label's count is left out.
        title: `Use the main menu: ${entries.map((x) => x.text.replace(/\s*\(?\d[\d,]*\)?$/, "") || x.text).join(", ")}`,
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
    // Round 12 (Lucky B15): a large canvas or 3D view, on up to 2 pages.
    const canvas = comps.find((c) => c.kind === "canvas");
    if (canvas && out.filter((t) => t.kind === "canvas-3d").length < 2 && first(`canvas|${p.title}`)) {
      out.push({
        id: id("canvas-3d"),
        kind: "canvas-3d",
        title: `Use the ${String(canvas.meta?.engine ?? "") ? `${canvas.meta?.engine} ` : ""}3D or canvas view: drag, wheel, keyboard, and WebGL off`,
        why: `${p.url} has a large canvas (${canvas.label.replace(/^Canvas or 3D view /, "")}). Visitors drag and zoom it; keyboard users need another way; and some browsers have no WebGL.`,
        url: p.url,
        steps: [{ do: "canvas-3d" }, { do: "screenshot", label: "the 3D view after the journey" }],
        expected: "Dragging and the mouse wheel move the view (or the page says how to use it), there is a keyboard way (the view takes focus, or buttons move it), no WebGL errors, and with WebGL off the page says so or shows a picture instead.",
        severity: "medium",
        by: "rules",
      });
    }
    // Round 12 (Lucky: "test every control: category filters, Save, AI assistant"): one page of each kind, up to 3.
    const controls = comps.find((c) => c.kind === "page-controls");
    if (controls && !comps.some((c) => c.kind === "file-upload") && out.filter((t) => t.kind === "page-controls").length < 3 && first(`page-controls|${p.kind}`)) {
      out.push({
        id: id("page-controls"),
        kind: "page-controls",
        title: `Press each control of the page once (${controls.label.replace(/^Page controls: /, "")})`,
        why: `${p.url} has its own controls. A filter that does not filter, a Save that does nothing or an assistant that does not open is only found by pressing it.`,
        url: p.url,
        steps: [{ do: "page-controls" }, { do: "screenshot", label: "after every control" }],
        expected: "Each control does something a visitor can see (the list changes, the button changes state, a panel or box opens), without a page error or a blank page.",
        severity: "medium",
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

/**
 * Round 11 (Lucky B9, B10): an awkward file. A file that should work must give a good result; one
 * that cannot work (empty, damaged, over the limit) must get a clear message. A crash, a server
 * error or a broken file is a bug either way; silence is a small one.
 */
export function edgeVerdict(tc: TestCase, d: RunData, failedStep: StepRecord | undefined, outputsBad: string[], outputsGood: string[]): Verdict {
  const want = tc.edge?.want ?? "either";
  const what = tc.edge?.label ?? "The awkward file";
  const err = failedStep?.error ?? "";
  // The page's own refusal: the wait's "The page said" (an error line or alert after the press), or a
  // message that reads as one once our file names are taken out ("glv-damaged.pdf: 1 pages" is not).
  const pageSaid = /The page said: "([^"]+)"/.exec(err)?.[1] ?? d.messages.find((m) => saysFailed(m) || REFUSE.test(withoutFileNames(m)));
  const server = d.failedRequests.find((r) => /^5\d\d/.test(r) && !/\.(js|css|png|jpe?g|gif|svg|woff2?)(\?|$)/i.test(r));
  const took = d.timing ? ` ${timingLine(d.timing.ms, d.timing.inBytes, d.timing.outBytes)}` : "";
  if (!d.outputs.length && d.pageErrors.length && !pageSaid) return { status: "failed", actual: `${what}: the page broke with a JavaScript error instead of a message: ${d.pageErrors[0]}`, severity: "medium" };
  if (!d.outputs.length && server) return { status: "failed", actual: `${what}: the server failed (${server}) instead of a message.`, severity: "medium" };
  if (d.outputs.length) {
    if (outputsBad.length) return { status: "failed", actual: `${what}: a file came back, but it is broken: ${outputsBad.join("; ")}.`, severity: "medium" };
    if (want === "refuse" && tc.edge?.kind === "many") return { status: "failed", actual: `The page says how many files it takes, but all ${tc.steps.find((x) => x.do === "upload")?.do === "upload" ? (tc.steps.find((x) => x.do === "upload") as { files: string[] }).files.length : "the"} files were taken and a file came back: the limit is not enforced (or the page's words are out of date).`, severity: "low" };
    if (want === "refuse") return { status: "blocked", actual: `Needs manual check: ${what.replace(/^./, (x) => x.toLowerCase())} gave back a file (${outputsGood.join("; ") || "it opens"}). Open it: a careful tool says the file is empty or damaged instead of making something from it.` };
    return { status: "passed", actual: `${what}: the tool handled it and the file checked out: ${outputsGood.join("; ")}.${took}` };
  }
  if (pageSaid) {
    if (want === "result") return { status: "failed", actual: `${what} was refused: "${pageSaid.slice(0, 160)}". ${tc.expected}`, severity: tc.edge?.kind === "near-limit" || tc.edge?.kind === "jpg" || tc.edge?.kind === "unicode-name" ? "medium" : "low" };
    return { status: "passed", actual: `The tool said so clearly: "${pageSaid.slice(0, 160)}".` };
  }
  if (failedStep && /stayed disabled|is disabled/i.test(err)) {
    if (want === "result") return { status: "blocked", actual: `Could not test: after ${what.replace(/^./, (x) => x.toLowerCase())} was added, the tool's button stayed greyed out and no message said why.` };
    return { status: "blocked", actual: `Needs manual check: after ${what.replace(/^./, (x) => x.toLowerCase())} was added, the tool's button stayed greyed out (so nothing broken came back), but no message told the visitor what is wrong.` };
  }
  if (failedStep && /^No file came back/i.test(err)) {
    if (want === "result") return { status: "failed", actual: `${what}: no file came back and no message said why. ${err}`, severity: "low" };
    return { status: "failed", actual: `${what}: nothing happened and no message said why, so a visitor would be stuck. ${err}`, severity: "low" };
  }
  if (failedStep) return { status: "blocked", actual: `Could not test: ${failedStep.text.replace(/^./, (x) => x.toLowerCase())}: ${err.replace(/^Could not test: /i, "")}.` };
  return { status: "blocked", actual: "Needs manual check: no file came back and nothing went wrong that the test could see." };
}

/** What a page shows when the task stops for a sign-in or a payment ("Sign in to download", "Upgrade to Pro"). */
export const WALL = /(sign|log) ?in to (continue|download|convert|use|get)|create (a free |an |your )?account to|sign ?up to (continue|download|convert|use)|upgrade to (pro|premium|continue|download)|go pro\b|premium (plan|feature|users?) only|subscribe to (continue|download)|payment required|buy (a )?(plan|credits)|daily limit reached|out of credits/i;

/**
 * Round 11 (Lucky B12): the page's promises. "Works in your browser": no copy of the file may leave
 * the browser. "Secure": no send over plain HTTP. "No sign-up" and "free": the task runs to the end
 * without a sign-in or payment wall.
 */
export function claimVerdict(tc: TestCase, d: RunData, failedStep: StepRecord | undefined): Verdict {
  const bad: string[] = [];
  const ok: string[] = [];
  const check: string[] = [];
  const uploaded = d.steps.some((x) => x.ok && /^Upload /.test(x.text));
  const said = [...d.messages, d.finalText.slice(0, 3000), failedStep?.error ?? ""];
  for (const cl of tc.claims ?? []) {
    if (cl.kind === "in-browser") {
      if (d.fileSentTo?.length) bad.push(`The page says "${cl.said}", but the file itself was sent to a server: ${d.fileSentTo.slice(0, 2).join("; ")}`);
      else if (d.dataSentTo?.length) check.push(`the page says "${cl.said}"; no copy of the file was sent, but file-sized data was (${d.dataSentTo.slice(0, 2).join("; ")}). Check what it is`);
      else if (uploaded) ok.push(`"${cl.said}": the page's sends were watched and no copy of the file left the browser`);
    }
    if (cl.kind === "secure") {
      const plain = tc.url.startsWith("http:") ? [tc.url] : (d.insecureSends ?? []);
      if (plain.length) bad.push(`The page says "${cl.said}", but this went over plain HTTP (not encrypted): ${plain.slice(0, 2).join("; ")}`);
      else ok.push(`"${cl.said}": the page and every send used HTTPS`);
    }
    if (cl.kind === "no-signup" || cl.kind === "free") {
      const wall = said.map((t) => WALL.exec(t)?.[0]).find(Boolean);
      if (failedStep && wall) bad.push(`The page says "${cl.said}", but the task stopped at "${wall}"`);
      else if (!failedStep) ok.push(`"${cl.said}": the task ran to the end with no sign-in and no payment`);
    }
  }
  // Two promises in one sentence ("Free, no sign-up") give one line, not the same line twice.
  const once = (xs: string[]) => [...new Set(xs)];
  if (bad.length) return { status: "failed", actual: `${once(bad).join(". ")}.`, severity: "medium" };
  if (check.length) return { status: "blocked", actual: `Needs manual check: ${once(check).join("; ")}.${ok.length ? ` Checked: ${once(ok).join("; ")}.` : ""}` };
  if (!ok.length) return { status: "blocked", actual: `Could not test the promises: ${failedStep ? `${failedStep.text.replace(/^./, (x) => x.toLowerCase())}: ${(failedStep.error ?? "").replace(/^Could not test: /i, "")}` : "the task did not get far enough"}.` };
  return { status: "passed", actual: `${once(ok).join(". ")}.${failedStep ? ` (The task itself stopped at "${failedStep.text}"; see the main journey.)` : ""}` };
}

/** Round 11 (Lucky B13): the tool used with the keyboard only. */
export function keyboardToolVerdict(d: RunData): Verdict {
  const k = d.keyboardTool;
  if (!k) return { status: "blocked", actual: "Could not test: the keyboard-only run did not happen." };
  const more = k.notes.length ? ` (${k.notes.slice(0, 2).join("; ")})` : "";
  if (!k.reachedPicker) {
    if (k.pickerReach === "none") return { status: "skipped", actual: "Not applicable: the page had no file picker when the keyboard run started." };
    if (k.pickerTried) return { status: "failed", actual: `With the keyboard alone the file picker does not open: Tab reaches it, but Enter and Space do nothing${more}. Keyboard and screen-reader users cannot add a file.`, severity: "medium" };
    if (k.pickerReach === "unreachable") return { status: "failed", actual: `With the keyboard alone the file picker cannot be reached: it is hidden, and the box around it cannot take focus (no button, link or tabindex). ${k.tabs} presses of Tab never got there. Keyboard and screen-reader users cannot add a file.`, severity: "medium" };
    return { status: "blocked", actual: `Needs manual check: after ${k.tabs} presses of Tab the test did not recognise a file picker (it may be a custom button the test does not know). Check by hand that Tab reaches it and Enter opens it.` };
  }
  if (k.buttonDisabled) return { status: "blocked", actual: `Needs manual check: Tab reached the file picker and Enter opened it, but${more.replace(/^ \(/, " ").replace(/\)$/, "")}. A greyed-out button cannot take focus, so the rest is for a person.` };
  if (!k.reachedButton) return { status: "failed", actual: `With the keyboard alone the files were added, but Tab never reached the tool's main button (${k.tabs} presses)${more}. Keyboard users cannot run the tool.`, severity: "medium" };
  if (!k.resultShown && !k.announced) return { status: "blocked", actual: `Needs manual check: Tab and Enter added the files and pressed the main button, but no result appeared within 45 s${more}.` };
  if (k.resultShown && !k.announced) return { status: "failed", actual: "With the keyboard alone the whole task works (picker, button, result), but the result is not announced: no aria-live or role=\"status\" message, so a screen-reader user is not told the file is ready (WCAG 4.1.3).", severity: "low" };
  return { status: "passed", actual: `With the keyboard alone: Tab reached the file picker and Enter opened it, Tab reached the main button and Enter pressed it, and the result was announced: "${k.announced.slice(0, 120)}" (${k.tabs} Tab presses in all).` };
}
const FAILED_RE = /went wrong|error|failed|could not|couldn't|unable|try again|problem/i;
/** Round 10: cases that need the form to go out (they cannot say anything when the form refused the test's details). */
const SEND_KINDS: CaseKind[] = ["contact-submit", "contact-spam", "form-offline", "form-server-error", "form-timeout", "retry-after-error", "refresh-after-submit", "back-after-submit", "double-submit"];
const slowMs = (tc: TestCase) => tc.steps.reduce((ms, s) => (s.do === "slow-server" ? s.ms : ms), 0);

/**
 * Round 9: after the session ended, the next screen did not ask to sign in. An error or a blank
 * screen is a bug; anything else may be what the page already loaded, so a person checks. Pure.
 */
const SEV_ORDER: Severity[] = ["critical", "high", "medium", "low", "info"];
const worse = (a: Severity, b: Severity): Severity => (SEV_ORDER.indexOf(a) <= SEV_ORDER.indexOf(b) ? a : b);
const quoted = (x: string, n = 140) => `"${x.replace(/\s+/g, " ").slice(0, n)}"`;

/** Round 12 (Lucky B14): odd and hostile text in the search box. */
export function hostileVerdict(d: Pick<RunData, "hostile">): Verdict {
  const h = d.hostile;
  if (!h) return { status: "blocked", actual: "Could not test: the odd-text searches did not run." };
  const typed = h.tries.filter((t) => t.typed);
  if (!typed.length) return { status: "blocked", actual: `Could not test: the test could not type into the search box (${h.tries[0]?.error ?? "no box"}).` };
  const problems: { sev: Severity; text: string }[] = [];
  if (typed.some((t) => t.injected))
    problems.push(
      h.reflected
        ? { sev: "high", text: "The search puts what was typed into the page as real HTML: the made-up tag <glvprobe> became part of the page, and the server's own answer has it as HTML too. A script typed the same way would run (cross-site scripting)." }
        : { sev: "medium", text: "The page's script puts the typed search words into the page as real HTML: the made-up tag <glvprobe> became part of the page instead of being shown as text. A script typed the same way may run (cross-site scripting in the browser)." },
    );
  const sql = typed.find((t) => t.rawError && SQL_ERROR.test(t.rawError));
  if (sql) problems.push({ sev: h.sqlConfirmed ? "high" : "medium", text: `A database error showed after searching ${sql.label}: ${quoted(sql.rawError ?? "")}. The quote reaches the database query unescaped${h.sqlConfirmed ? " (confirmed: a quote alone brought the error back, and the same search without the quote did not)" : ""}.` });
  for (const t of typed.filter((x) => x.rawError && x !== sql)) problems.push({ sev: "medium", text: `Raw error text showed after searching ${t.label}: ${quoted(t.rawError ?? "")}.` });
  for (const t of typed.filter((x) => x.crash && !x.tooLong)) problems.push({ sev: "medium", text: `Searching ${t.label} broke the search: ${t.crash}.` });
  for (const t of typed.filter((x) => x.tooLong)) problems.push({ sev: "low", text: `Searching ${t.label} gave the server's own "too long" error page (HTTP ${t.status}) instead of a friendly message.` });
  const notTyped = h.tries.filter((t) => !t.typed).map((t) => t.label);
  const skipped = notTyped.length ? ` Not typed (the box refused it): ${notTyped.join(", ")}.` : "";
  if (problems.length) return { status: "failed", actual: `${problems.map((x) => x.text).join(" ")}${skipped}`, severity: problems.map((x) => x.sev).reduce(worse) };
  return { status: "passed", actual: `${typed.length} odd searches (${typed.map((t) => t.label).join(", ")}) gave no server error, no raw error text, no page error and no blank page, and the typed tag ${typed.some((t) => t.echoed) ? "was shown as plain text" : "did not become part of the page"}.${skipped}` };
}

/** Round 12 (Lucky B15): the 3D or canvas journey. */
export function canvasVerdict(d: Pick<RunData, "canvas">): Verdict {
  const c = d.canvas;
  if (!c) return { status: "blocked", actual: "Could not test: the 3D journey did not run." };
  if (!c.found) return { status: "skipped", actual: "Not applicable: when the test opened the page, it had no canvas of at least 300 x 200 (a chart or a small decoration does not count)." };
  const word = (x?: string) => (x === "moved" ? "moves the view" : x === "nothing" ? "changed nothing the test could see" : x === "unclear" ? "the view moves on its own, so the test cannot tell" : "not done");
  const kb = c.keyboard;
  const did = [
    `Canvas ${c.size}${c.webgl ? `, ${c.webgl}` : ""}${c.engine ? ` (${c.engine})` : ""}${c.decorative ? ", a background that takes no clicks" : ""}.`,
    `Drag: ${word(c.drag)}. Mouse wheel: ${word(c.wheel)}${c.wheelScrolledPage ? " (it scrolled the page)" : ""}.`,
    `Keyboard: ${kb?.moved ? "the view takes focus and the arrow keys move it" : kb?.buttons.length ? `buttons move it (${kb.buttons.slice(0, 4).join(", ")})` : kb?.focusable ? "it takes focus, but the arrow keys do not move it" : "no keyboard way found"}.`,
    `WebGL off: ${c.fallback ? (c.fallback.message ? `the page said ${quoted(c.fallback.message, 120)}` : c.fallback.image ? "a picture shows instead" : "no message and no picture") : c.webgl || /three|babylon|playcanvas/i.test(c.engine ?? "") ? "not checked" : "not a WebGL view"}.`,
    c.fps ? `About ${c.fps} frames per second on the test server, which draws with software graphics and no graphics card: this depends on the test machine, so it is shown and not scored.` : "",
  ]
    .filter(Boolean)
    .join(" ");
  const problems: { sev: Severity; text: string }[] = [];
  if (c.lost) problems.push({ sev: "medium", text: `The browser reported the WebGL context lost ${c.lost} time${c.lost === 1 ? "" : "s"}: the 3D view goes blank or freezes.` });
  if (c.glErrors.length) problems.push({ sev: "medium", text: `The browser logged WebGL errors while the 3D view ran: ${c.glErrors.slice(0, 2).map((x) => quoted(x)).join(" | ")}.` });
  const mouse = [c.drag === "moved" && "dragging", c.wheel === "moved" && "the mouse wheel"].filter(Boolean).join(" and ");
  if ((mouse || c.invites) && !c.decorative && !kb?.moved && !kb?.buttons.length)
    problems.push({ sev: "medium", text: `The view moves with ${mouse || "the mouse (the page says to drag it)"}, but there is no keyboard way: it ${kb?.focusable ? "takes focus, but the arrow keys do not move it" : "never takes keyboard focus"}, and no buttons rotate or zoom it. Keyboard and switch users cannot use it (WCAG 2.1.1).` });
  if (c.fallback && !c.decorative && !c.fallback.message && !c.fallback.image)
    problems.push({ sev: "low", text: c.fallback.errors.length ? `With WebGL turned off (old computers, some company laptops, hardware acceleration off), the page throws an error and says nothing: ${quoted(c.fallback.errors[0])}.` : "With WebGL turned off (old computers, some company laptops, hardware acceleration off), the 3D area stays empty and no message or picture says why." });
  if (problems.length) return { status: "failed", actual: `${problems.map((x) => x.text).join(" ")} ${did}`, severity: problems.map((x) => x.sev).reduce(worse) };
  if (c.invites && c.drag === "nothing" && c.wheel !== "moved") return { status: "blocked", actual: `Needs manual check: the page says to drag the view, but a drag across its middle changed nothing the test could see. ${did}` };
  return { status: "passed", actual: did };
}

const EFFECT_WORD: Record<string, string> = { changed: "the page changed", opened: "a box or panel opened", stopped: "test mode stopped what it sends", left: "it opened another page", nothing: "nothing changed", error: "could not be pressed" };

/** Round 12 (Lucky: "test every control: category filters, Save, AI assistant"). */
export function pageControlsVerdict(d: Pick<RunData, "pageControls">, failedStep?: StepRecord): Verdict {
  const r = d.pageControls;
  if (!r) return { status: "blocked", actual: failedStep ? `Could not test: ${failedStep.text.replace(/^./, (x) => x.toLowerCase())}: ${(failedStep.error ?? "").replace(/^Could not test: /i, "")}.` : "Could not test: the controls were not reached." };
  if (r.total === 0) return { status: "skipped", actual: "Not applicable: when the test opened the page, it had no filters, Save buttons, assistant or other buttons of its own." };
  const tried = r.tried.filter((t) => t.effect !== "error");
  const list = tried.slice(0, 10).map((t) => `${t.label} (${EFFECT_WORD[t.effect]})`).join(", ") + (tried.length > 10 ? "..." : "");
  const summary = `Controls pressed: ${tried.length} of ${r.total}${tried.length ? ` (${list})` : ""}.`;
  if (r.broke) return { status: "failed", actual: `${r.broke}. ${summary}`, severity: "medium" };
  if (!tried.length) return { status: "blocked", actual: `Needs manual check: the page has ${r.total} control${r.total === 1 ? "" : "s"}, but none could be pressed (greyed out or covered).` };
  const dead = tried.filter((t) => t.effect === "nothing");
  if (dead.length) {
    const core = dead.some((t) => t.kind === "filter" || t.kind === "assistant");
    return { status: "failed", actual: `${dead.length} control${dead.length === 1 ? "" : "s"} did nothing a visitor can see, pressed with the mouse and again with Enter (no change on the page, no new address, nothing sent): ${dead.map((t) => `"${t.label}"`).join(", ")}. ${summary}`, severity: core ? "medium" : "low" };
  }
  const assistant = tried.find((t) => t.kind === "assistant");
  if (assistant?.note && /no answer showed/.test(assistant.note)) return { status: "blocked", actual: `Needs manual check: ${assistant.note}. ${summary}` };
  return { status: "passed", actual: `${summary}${assistant?.note ? ` Assistant: ${assistant.note}.` : ""} None caused a page error or a blank page.` };
}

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

/** An email address, a phone number or a WhatsApp link on the page: another way to reach the business. Pure. */
export const OTHER_CONTACT = /[\w.+-]+@[\w-]+\.[\w.]{2,}|(\+\d{1,3}[\s-]?)?(\(?\d{2,5}\)?[\s-]?){2,4}\d{3,5}\b|whatsapp|wa\.me\/|call us|tel:/i;

/**
 * Round 12 (Lucky 13: "'no internet' and 'server fails (500)' correctly detected that nothing told the
 * visitor, but both are Low. A visitor who loses an enquiry without knowing should be Medium, or High
 * if the form is the only way to contact"). A tool's lost file is Medium. Pure.
 */
export function silentLossSeverity(tc: Pick<TestCase, "title">, d: Pick<RunData, "finalText">, tool: boolean): { severity: "medium" | "high"; why: string } {
  if (tool || !/contact|enquir|inquir|booking|book a|quote|callback|get in touch|message/i.test(tc.title)) return { severity: "medium", why: "" };
  const phoneOrMail = OTHER_CONTACT.exec(d.finalText ?? "");
  return phoneOrMail
    ? { severity: "medium", why: ` The page also gives another way to reach the business ("${phoneOrMail[0].trim().slice(0, 40)}"), so this is Medium.` }
    : { severity: "high", why: " The page gives no other way to reach the business (no email, phone or WhatsApp), so a lost enquiry is a lost customer: High." };
}

/**
 * Round 11 (Lucky C1: "Choose @next ...: Cannot read properties of undefined (reading 'find')" is
 * a crash in our code): a program error in the test itself. It is "Could not test (tool error)",
 * logged for us, and never a bug of the site.
 */
export const TOOL_ERROR = /cannot read propert|cannot set propert|is not a function|is not iterable|is not defined\b|undefined is not|\b(TypeError|ReferenceError|SyntaxError|RangeError)\b|Maximum call stack|Unexpected token/i;
export const isToolError = (error?: string) => Boolean(error && TOOL_ERROR.test(error));
/** Round 11 (Lucky A7): the usual words of an empty search or list. */
export const EMPTY_STATE =
  /\bno (search )?(results?|matches|match|products|items|records|rows|entries|data|documents|files|posts|articles|pages|hits)( (were |was )?(found|available|to (show|display)|match(ed)?))?\b|\bno \w+(?: \w+)? match(es|ed)?\b|\bnothing (was )?(found|matches|to (show|display))\b|\b0 (results?|items|matches|records|rows|products)\b|\bdidn't match|\bdid not match|\b(couldn't|could not|can't|cannot|we couldn't) find (any(thing)?|a match|what)|\btry (a )?different (word|search|keyword)|\bsorry,? (we )?(found )?no\b|\breturned no\b|\bempty (list|results)\b|\bno .{1,30} found\b/i;

/** Round 11 (Lucky A4): a form handled on the page that sends no request. */
export const NO_REQUEST_TEXT = "This form works on the page (no request)";

export const TOOL_ERROR_TEXT = "Could not test (tool error)";

export function judge(tc: TestCase, d: RunData): Verdict {
  const failedStep = d.steps.find((s) => !s.ok);
  if (failedStep && isToolError(failedStep.error)) {
    return { status: "blocked", actual: `${TOOL_ERROR_TEXT}: the test itself stopped with a program error at "${failedStep.text}" (${(failedStep.error ?? "").slice(0, 160)}). This is GLV's bug, logged for us, not the site's.` };
  }
  // Round 11 (Lucky A3): no "Forgot password" link on the sign-in page: the feature is not there.
  if (tc.kind === "forgot-password-link" && failedStep && failedStep === d.steps[0] && /^Could not find/i.test(failedStep.error ?? ""))
    return { status: "skipped", actual: 'Not applicable: the sign-in page has no "Forgot password" link. If users can reset a password another way (an email to support, an admin), nothing is needed.' };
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
  // Round 11 (C-B3): the same reading after signing out in a second tab.
  if (tc.kind === "two-tabs" && failedStep && /asks to sign in/i.test(failedStep.text)) {
    const v = sessionVerdict(d, failedStep.error ?? "");
    return { ...v, actual: v.actual.replace(/After the session ended( \(cookies and saved sign-in data cleared\))?/g, "After signing out in a second tab").replace("Check by hand that a timed-out session goes to the sign-in page.", "Check by hand that the other tabs ask to sign in again after a sign-out.") };
  }
  // A button that is disabled until something is chosen (a page, a file) was not pressed: that is
  // the test's own order of steps, not a bug. Said as "could not test", never as a failure.
  const bare = (failedStep?.error ?? "").replace(/^Could not test: /i, "");
  if (failedStep && /is disabled/i.test(failedStep.error ?? "") && tc.kind !== "upload-nothing" && tc.kind !== "upload-edge") {
    return { status: "blocked", actual: `Could not test: ${bare}.` };
  }
  // Round 8: the button stayed greyed out although the test waited and did what the page asked.
  // The page's own words are in the message. A wrong file that keeps the button off is judged below.
  if (failedStep && /stayed disabled/i.test(failedStep.error ?? "") && tc.kind !== "upload-wrong-type" && tc.kind !== "retry-after-error" && tc.kind !== "upload-edge") {
    return { status: "blocked", actual: `Could not test: ${bare}.` };
  }
  // Round 6 (Lucky): when the test cannot find, fill, click or get an answer, it says "Could not
  // test" or "Needs manual check", never a bug. (A missing button is the expected result of two cases.)
  if (failedStep && /^Needs manual check/i.test(failedStep.error ?? "")) return { status: "blocked", actual: `${failedStep.error}.` };
  // (Round 9: the contact form's retry judges a missing Send button itself: a classic form shows the server's error page.)
  if (failedStep && couldNotAct(failedStep.error) && tc.kind !== "upload-wrong-type" && tc.kind !== "upload-nothing" && tc.kind !== "upload-edge" && tc.id !== "retry-form" && !(tc.kind === "retry-after-error" && /stayed disabled/i.test(bare))) {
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
      // Round 12 (Lucky 11): a menu label not seen is for a person to look at, with no High guess.
      if (failedStep && /^Needs manual check/.test(failedStep.error ?? "")) return { status: "blocked", actual: `${failedStep.error}. Every menu link before it opened its page. Look at the picture of the open menu.`, severity: "low" };
      if (failedStep) return { status: "failed", actual: `${failedStep.text}: ${failedStep.error}` };
      return { status: "passed", actual: `Every menu link opened its page${d.steps.some((s) => /drop-down/.test(s.text)) ? ", each drop-down opened" : ""}, and the menu opened on a phone (${d.steps.filter((s) => s.text.startsWith("Check the page opened")).length} pages checked).` };
    case "upload-convert": {
      // Round 11 (Lucky B14): how long the tool took, for the size that went in.
      const took = d.timing ? ` ${timingLine(d.timing.ms, d.timing.inBytes, d.timing.outBytes)}` : "";
      if (failedStep) return { status: "failed", actual: `${failedStep.text}: ${failedStep.error}.${d.pageErrors.length ? ` The page also had a JavaScript error: ${d.pageErrors[0]}` : ""}` };
      if (outputsBad.length) return { status: "failed", actual: `A file came back, but: ${outputsBad.join("; ")}.${took}` };
      if (d.timing && d.timing.ms > TOO_SLOW_TOOL_MS) return { status: "failed", actual: `The file came back and checked out, but only after ${Math.round(d.timing.ms / 1000)} s: visitors give up long before.${took}`, severity: "low" };
      return { status: "passed", actual: `The file came back and checked out: ${outputsGood.join("; ")}.${took}` };
    }
    case "upload-edge":
      return edgeVerdict(tc, d, failedStep, outputsBad, outputsGood);
    case "tool-browser": {
      const where = ENGINE_NAME[tc.engine ?? "firefox"];
      if (d.engineMissing) return { status: "blocked", actual: `Could not test: ${where} is not installed where this test ran (${d.engineMissing}). It is in GLV's server image, so it runs there.` };
      if (failedStep) return { status: "failed", actual: `In ${where}: ${failedStep.text}: ${failedStep.error}.${d.pageErrors.length ? ` The page also had a JavaScript error: ${d.pageErrors[0]}` : ""}`, severity: "medium" };
      if (outputsBad.length) return { status: "failed", actual: `In ${where} a file came back, but: ${outputsBad.join("; ")}.`, severity: "medium" };
      return { status: "passed", actual: `In ${where} the file came back and checked out: ${outputsGood.join("; ")}.${d.timing ? ` ${timingLine(d.timing.ms, d.timing.inBytes, d.timing.outBytes)}` : ""}` };
    }
    case "tool-claim":
      return claimVerdict(tc, d, failedStep);
    case "tool-controls": {
      const c = d.toolControls;
      if (!c) return { status: "blocked", actual: failedStep ? `Could not test: ${failedStep.text.replace(/^./, (x) => x.toLowerCase())}: ${(failedStep.error ?? "").replace(/^Could not test: /i, "")}.` : "Could not test: the controls were not reached." };
      if (c.broke) return { status: "failed", actual: `${c.broke}. Controls tried: ${c.tried.length} of ${c.total}${c.tried.length ? ` (${c.tried.slice(0, 8).join(", ")})` : ""}.`, severity: "medium" };
      if (c.total === 0) return { status: "skipped", actual: "Not applicable: besides the file picker and its main button, the tool has no buttons, lists or switches of its own." };
      if (!c.tried.length) return { status: "blocked", actual: `Needs manual check: the tool has ${c.total} control${c.total === 1 ? "" : "s"}, but none could be pressed (greyed out or covered).` };
      return { status: "passed", actual: `Controls tested: ${c.tried.length} of ${c.total} (${c.tried.slice(0, 10).join(", ")}${c.tried.length > 10 ? "..." : ""}). None caused an error, a blank page or a server error.` };
    }
    case "tool-keyboard":
      return keyboardToolVerdict(d);
    case "search-hostile":
      return hostileVerdict(d);
    case "canvas-3d":
      return canvasVerdict(d);
    case "page-controls":
      return pageControlsVerdict(d, failedStep);
    case "upload-wrong-type": {
      if (d.outputs.length) {
        const broken = outputsBad.length > 0;
        return { status: "failed", actual: broken ? `The tool accepted a text file posing as a picture and handed back a broken file (${outputsBad.join("; ")}).` : "The tool accepted a text file posing as the right kind and produced a file anyway, without a warning.", severity: broken ? "medium" : "low" };
      }
      if (crashed) return { status: "failed", actual: `The page broke with a JavaScript error instead of a message: ${d.pageErrors[0]}`, severity: "medium" };
      if (has(d.messages, REFUSE)) return { status: "passed", actual: `The tool refused it: "${d.messages.find((m) => REFUSE.test(m))}".` };
      if (failedStep && /not find "@action"/.test(failedStep.error ?? "")) return { status: "passed", actual: "The tool did not offer to convert the wrong file." };
      // Round 11: the wait ended on the page's own error line or alert ("Add at least 2 PDFs to merge").
      const refusedWith = /The page said: "([^"]+)"/.exec(failedStep?.error ?? "")?.[1];
      if (refusedWith) return { status: "passed", actual: `The tool refused it: "${refusedWith}".` };
      // A multi-file tool that drops the wrong file and then asks for more ("Add at least 2 PDFs to
      // merge") did not take it: it counted only the good file.
      const askedMore = d.messages.find((m) => /\b(add|choose|select|upload)\b.{0,12}\bat least\b/i.test(withoutFileNames(m)));
      if (askedMore) return { status: "passed", actual: `The tool did not take the wrong file and said: "${askedMore}".` };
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
      // Round 12 again (demo /mobile/contact/): the form's own "Could not send, please try again" after
      // Send with no connection is the visitor being told, even when its failed send was not seen.
      const failSaid = [...(d.form?.banners ?? []), ...d.messages].find((m) => !isFieldLine(m, d.form) && SEND_FAILED.test(m) && !VALUE_WORDS.test(m));
      if (!tool && d.formCase && !(d.tried ?? []).length && !stoppedSend && !chromeOffline && !failSaid) return { status: "blocked", actual: "Could not test: with no connection, pressing Send started no send of the form's details that the test could see, so whether the visitor is told could not be checked. Check by hand: turn off the Wi-Fi, press Send, and see that the page says it did not go." };
      const told = [...(d.form?.banners ?? []), ...d.messages].find((m) => !isFieldLine(m, d.form) && (REFUSE.test(m) || /offline|connection|network|internet|try again|unable to (send|connect)|went wrong/i.test(m)));
      if (told) return { status: "passed", actual: tool ? `With no connection, the page said it could not finish: "${told.slice(0, 160)}".` : `The page said it could not be sent: "${told.slice(0, 160)}".` };
      // A tool that works in the browser needs no connection: its file is ready offline too.
      if (tool && (/\b(download|ready|done|converted|merged|finished)\b/i.test(d.messages.join(" ")) || /your (new |merged |converted )?(pdf|file) is ready/i.test(d.finalText))) return { status: "passed", actual: "The tool worked with no connection (it works in your browser), and its result was ready." };
      if (/^chrome-error:/.test(d.finalUrl) || /ERR_INTERNET_DISCONNECTED|no internet|you are offline|you're offline/i.test(d.finalText)) return { status: "passed", actual: 'The browser showed its own "no internet" page, so the visitor can see it was not sent.' };
      // Round 12 (Lucky 13): an enquiry lost without the visitor knowing is Medium, and High when the
      // form is the only way to reach the business (no email, phone or WhatsApp on the page).
      const lost = silentLossSeverity(tc, d, tool);
      if (crashed) return { status: "failed", actual: `With no connection, the page broke with a JavaScript error and said nothing: ${d.pageErrors[0]}.${lost.why}`, severity: lost.severity };
      if (has(d.messages, SUCCESS) || /thank(s| you) for (contacting|your (message|enquiry|inquiry))|message (has been |was )?sent/i.test(d.finalText)) return { status: "failed", actual: `With no connection, the page still said the message was sent: the visitor thinks it went, but nothing left the browser.${lost.why}`, severity: lost.severity };
      return { status: "failed", actual: `With no connection, nothing told the visitor the message could not be sent: they may think it went.${lost.why}`, severity: lost.severity };
    }
    case "form-server-error": {
      if (failedStep) return { status: "blocked", actual: `Could not test: ${bare}` };
      if (!d.simulated) {
        if (tc.id.startsWith("error500tool")) return { status: "skipped", actual: "Not applicable: the tool works in your browser. Its button was pressed, but nothing was sent to the site's server, so a server failure cannot happen here." };
        return { status: "skipped", actual: stoppedSend ? `Not checked: the form sends to another service (${d.stopped[0].replace(/ — .*$/, "")}), whose answer the test does not make up.` : "Not checked: nothing was sent to the site's server (the page works in the browser, or sends in a way the test cannot see)." };
      }
      const lost = silentLossSeverity(tc, d, tc.id.startsWith("error500tool"));
      if (has(d.messages, SUCCESS) || /thank(s| you) for (contacting|your (message|enquiry|inquiry))|message (has been |was )?sent|converted successfully|download (is )?ready/i.test(d.finalText)) return { status: "failed", actual: `The server failed (500), but the page said it worked: the visitor thinks it went through, and it is lost.${lost.why}`, severity: lost.severity };
      const told = d.messages.find((m) => REFUSE.test(m) || /went wrong|server|try again|problem|unavailable|sorry/i.test(m));
      if (told) return { status: "passed", actual: `The page said something went wrong: "${told.slice(0, 160)}".` };
      if (/500|internal server error|something went wrong|try again later/i.test(d.finalText.slice(0, 1500))) return { status: "passed", actual: "The page showed the server's error, so the visitor can see it did not work." };
      if (crashed) return { status: "failed", actual: `The server failed (500), and the page broke with a JavaScript error instead of a message: ${d.pageErrors[0]}.${lost.why}`, severity: lost.severity };
      return { status: "failed", actual: `The server failed (500), and nothing told the visitor: the page looks as if it is still working.${lost.why}`, severity: lost.severity };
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
    case "two-tabs":
      if (failedStep) return { status: "blocked", actual: `Could not test: ${failedStep.text.replace(/^./, (c) => c.toLowerCase())}: ${bare}` };
      return { status: "passed", actual: `After signing out in a second tab, the next click in the first tab took the user to the sign-in page (${d.finalUrl}).` };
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
      // Round 12 again (demo /mobile/contact/: "a wrong email address" on a form with no email field):
      // the value under test went nowhere, so there is nothing to judge.
      const wanted = tc.steps.find((s): s is Extract<Action, { do: "fill-form" }> => s.do === "fill-form")?.set;
      if (tc.field?.length && wanted && Object.keys(wanted).length && d.filled && !d.filled.changed.length)
        return { status: "skipped", actual: `Not applicable: the form has no ${tc.field.join(" or ")} field, so the value under test could not be typed anywhere.` };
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
      // Round 12 again (demo /mobile/contact/: "The form refused it: 'Could not send, please try again'"):
      // after test mode stopped the send, the form's own "could not send" line is about the stopped
      // request, not the value. Only a line that names what is wrong is a refusal.
      const sendFailed = (m: string) => SEND_FAILED.test(m) && !VALUE_WORDS.test(m);
      const refusal = real.find((m) => REFUSE.test(m) && !sendFailed(m)) ?? fieldMsgs.find((m) => !sendFailed(m));
      const failLine = real.find(sendFailed);
      if (refusal) {
        const banner = real.find((m) => m !== refusal && !fieldMsgs.includes(m) && REFUSE.test(m));
        return { status: "passed", actual: `The form refused it: "${refusal}"${fieldMsgs.length > 1 ? ` (and ${fieldMsgs.slice(1, 3).map((m) => `"${m}"`).join(", ")})` : ""}${banner ? `, with the message "${banner.slice(0, 160)}"` : ""}.` };
      }
      // Lucky: "If a request was sent, the form did not refuse it. Show Needs manual check, and add a
      // note: no validation message appeared before sending." Test mode stopped the send, so the
      // site's server never answered: it may still check the details itself.
      // Round 12 (Lucky 12: "The form sent the details. That already proves nothing stopped the value
      // before sending"): a Low bug, "no check before sending". The server may still refuse it.
      if (stoppedSend && tc.soft)
        return { status: "blocked", actual: `Needs manual check: the form sent the details (the test stopped the request in the browser: ${sentList[0].replace(/ — .*$/, "")}), and no validation message appeared before sending. The wrong values here are only short (a one-letter name or message) and the form sets no minimum length, so the site may allow them: check by hand whether it should.` };
      if (stoppedSend)
        return { status: "failed", severity: "low", actual: `No check before sending: the form sent the details with the wrong value in them (the test stopped the request in the browser: ${sentList[0].replace(/ — .*$/, "")}), and no message appeared before sending. The site's server may still refuse it; run on a test copy with "Send forms" on to see its answer.${failLine ? ` The page then said "${failLine.slice(0, 120)}", which is its message for the stopped request, not a check of the value.` : d.messages.some((m) => NETWORK_NOISE.test(m)) ? ` The page then said "${d.messages.find((m) => NETWORK_NOISE.test(m))}", which is the browser's own message for the stopped request, not the form's.` : ""}` };
      // Round 10: the form neither refused it nor sent it: nothing to go on (rule 12: never a bug).
      if (failLine) return { status: "blocked", actual: `Needs manual check: after pressing Send, the page said only "${failLine.slice(0, 120)}", which says the send failed, not what is wrong with the value. Check by hand that the form asks for a correct value.` };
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
        // Round 11 (Lucky A4): the form answered on the page and sent nothing anywhere (a calculator,
        // a filter, a form handled in the browser): it works on the page; no send to check.
        const onPage = d.messages.find((m) => !NETWORK_NOISE.test(m) && !REFUSE.test(m) && !FAILED_RE.test(m));
        if (onPage && !(d.sends ?? []).length && !d.docSend) return { status: "passed", actual: `${NO_REQUEST_TEXT}: pressing Send showed "${onPage.slice(0, 120)}" and sent nothing to any server.` };
        return { status: "blocked", actual: "Could not test: pressing Send showed nothing and sent nothing the test could see (the form may send in a way the test cannot watch)." };
      }
      if (d.failedRequests.some((r) => /^5\d\d/.test(r))) return { status: "failed", actual: `The server failed while sending: ${d.failedRequests.find((r) => /^5\d\d/.test(r))}`, severity: "critical" };
      if (has(said, SUCCESS)) return { status: "passed", actual: `A thank-you message showed${d.tracking.length ? `, and tracking fired: ${[...new Set(d.tracking)].slice(0, 4).join(", ")}` : ""}.` };
      return { status: "failed", actual: "The enquiry was sent but no thank-you or confirmation showed: visitors will send it again or give up." };
    }
    case "search":
      if (failedStep) return { status: "failed", actual: `${failedStep.text}: ${failedStep.error}` };
      if (d.failedRequests.some((r) => /^5\d\d/.test(r))) return { status: "failed", actual: `Search failed on the server: ${d.failedRequests[0]}` };
      if (EMPTY_STATE.test(d.finalText)) return { status: "failed", actual: `Search found nothing for a word that is on the site ("${EMPTY_STATE.exec(d.finalText)?.[0].trim()}").` };
      return { status: "passed", actual: `Results showed (${d.finalUrl}).` };
    case "search-nothing":
      if (failedStep) return { status: "blocked", actual: failedStep.error ?? "" };
      // Practice-site run (the-internet home page filter): "No examples match." is a no-results message too.
      {
        // Round 11 (Lucky A7): every usual empty-state text counts ("No rows found", "0 results",
        // "Nothing found", "No records", "Couldn't find"), in a message or on the page.
        const empty = [...d.messages, d.finalText].map((t) => EMPTY_STATE.exec(t)?.[0]).find(Boolean);
        if (empty) return { status: "passed", actual: `The page said there were no results ("${empty.trim()}").` };
        if (d.emptyList) return { status: "passed", actual: `The list emptied (${d.emptyList}): the search found nothing, as it should. A short "No results" line would help visitors.` };
      }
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
    case "filters-sort":
      if (failedStep) return { status: "failed", actual: `${failedStep.text}: ${failedStep.error}` };
      // Round 11 (Lucky A3: tasks "passed" by chance): passed only when the list really changed.
      if (d.sortChanged === false) return { status: "blocked", actual: "Needs manual check: the sort control was used, but nothing on the page changed (the list may hold one item, or be empty)." };
      if (crashed) return { status: "failed", actual: `JavaScript error: ${d.pageErrors[0]}`, severity: "medium" };
      return { status: "passed", actual: "A new sort order was chosen and the list changed." };
    case "store-journey": {
      if (failedStep) return { status: "failed", actual: `${failedStep.text}: ${failedStep.error}` };
      const removed = d.cartRemoved === "removed" ? ", one was removed in the cart and the other stayed" : d.cartRemoved === "no-button" ? " (the cart has no Remove button, so removing was not tried)" : "";
      return { status: "passed", actual: `The products went into the cart${removed}, and checkout opened (${d.finalUrl}). Stopped before payment.${d.stopped.length ? ` Safe mode stopped: ${d.stopped.join("; ")}.` : ""}` };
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
