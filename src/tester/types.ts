import type { Severity } from "../types.js";

/*
 * The AI tester works like a human tester: it explores the site, writes its own test cases, does
 * them in a real browser (uploads, clicks, downloads), checks what came out, and reports each case
 * as passed or failed with the steps, screenshots and output file as proof.
 */

/** What kind of page it is, as a tester would name it. */
export type PageKind =
  | "home"
  | "tool"
  | "login"
  | "signup"
  | "forgot-password"
  | "contact"
  | "search"
  | "listing"
  | "product"
  | "cart"
  | "checkout"
  | "pricing"
  | "blog"
  | "article"
  | "about"
  | "policy"
  | "account"
  | "error"
  | "other";

/** Something on a page a tester would try. */
export type ComponentKind =
  | "file-upload"
  | "login-form"
  | "signup-form"
  | "forgot-form"
  | "contact-form"
  | "newsletter-form"
  | "search-form"
  | "filters"
  | "sort"
  | "pagination"
  | "add-to-cart"
  /** Practice-site run (Sauce Demo): a list of products, each with its own add-to-cart button. */
  | "product-list"
  | "cart-link"
  | "checkout-button"
  | "cookie-banner"
  | "chat-widget"
  | "modal-trigger"
  | "video"
  | "audio"
  | "iframe"
  | "social-links"
  | "share-buttons"
  | "logout"
  | "main-cta"
  | "nav"
  | "booking"
  /** Round 7: a list or table of records with links (open one). */
  | "record-list"
  /** Round 12 (B15): a large canvas or 3D view (at least 300 x 200, not a chart). */
  | "canvas"
  /** Round 12: buttons a visitor uses on the page itself: category filters, Save, an assistant. */
  | "page-controls"
  /** Round 7: "New", "Add" or "Create" (a record), for create, edit and delete on a test copy. */
  | "add-record";

export interface Component {
  kind: ComponentKind;
  /** A short description a person would understand ("Upload form: Choose images (jpg, png)"). */
  label: string;
  /** Selector the test made for it on that page (data-glv-c="n"), valid while the page is open. */
  selector?: string;
  /** Extra facts: the accept list of a file input, whether it takes several files, the form's button. */
  meta?: Record<string, string | number | boolean>;
}

export interface PageInfo {
  url: string;
  title: string;
  kind: PageKind;
  /** One line on what the page is for, in plain words. */
  purpose: string;
  components: Component[];
  /** The main heading and a short piece of the text, for the planner. */
  heading: string;
  excerpt: string;
  /** Desktop screenshot file name in the artifacts folder. */
  screenshot?: string;
}

export interface SiteMap {
  startUrl: string;
  /** What the whole site does ("Converts images to PDF files in the browser"). */
  purpose: string;
  pages: PageInfo[];
  /** How the purpose and kinds were worked out. */
  understoodBy: "ai" | "rules";
}

/** One thing to do in the browser. Targets are plain words (a button's text, a field's label) or a CSS selector. */
export type Action =
  | { do: "open"; url: string }
  /** label: what a person calls it ("the menu link About"), for the steps in the report. */
  /** twice: press it a second time 0.12 s later, like a double-click (round 8: race-condition tests). */
  | { do: "click"; target: string; label?: string; scope?: string; twice?: boolean }
  /**
   * target may be "@field:name", "@field:email", "@field:message", "@field:phone" or "@field:subject":
   * the field is found the way a person would (label, placeholder, role), also when it loads late,
   * sits in a pop-up or an iframe (round 6). scope: the form it should be in, when known.
   */
  | { do: "fill"; target: string; value: string; scope?: string }
  | { do: "select"; target: string; value: string }
  | { do: "check"; target: string }
  | { do: "press"; key: string }
  | { do: "upload"; target: string; files: string[] }
  | { do: "wait"; ms?: number; text?: string }
  | { do: "see"; text: string }
  /** After opening the phone menu: wait for its animation, then look for the text in the whole open menu (drawer, overlay, accessibility tree), any case. */
  | { do: "menu-has"; text: string }
  | { do: "not-see"; text: string }
  | { do: "url-has"; text: string }
  | { do: "hidden"; target: string }
  | { do: "download"; target: string; expect?: OutputExpectation; twice?: boolean }
  | { do: "screenshot"; label?: string }
  /** Round 11 (A7): counts the rows or items of the page's list, before and after a search. */
  | { do: "list-size"; phase: "before" | "after" }
  /** The page that is open now answered without an error and is not a "page not found" screen. */
  | { do: "page-ok" }
  /** Switch to a phone-sized screen (390 x 844) and load the page again. */
  | { do: "phone" }
  /** Round 7: the browser loses its connection (until "online"). */
  | { do: "offline" }
  | { do: "online" }
  /**
   * Round 7: from now on, the site's own sends (POST, PUT...) get a made-up "500 server error" in
   * the browser. Nothing reaches the site: it is how a tester sees the page handle a server failure.
   */
  | { do: "server-error"; times?: number }
  /** Round 8: the site's own sends wait this long before they go (a slow server), in the test browser. */
  | { do: "slow-server"; ms: number; any?: boolean }
  /** Round 8: in the cart, type this quantity into the first item's quantity box and update the cart. */
  | { do: "cart-quantity"; value: string }
  /** Round 8: in the cart, type a coupon code and apply it (opens "Have a coupon?" first when needed). */
  | { do: "coupon"; code: string }
  /** Practice-site run: open the cart by its link or icon (a shop's cart is not always at /cart). */
  | { do: "open-cart" }
  /** Round 11 (Lucky B11): press or change each control of the tool once (move, rotate, remove, options...). */
  | { do: "controls" }
  /** Round 11 (Lucky B13): with the keyboard only, reach the file picker, add the files, reach the main button and press it. */
  | { do: "keyboard-tool"; files: string[] }
  /** Round 11 (Lucky A6): in the cart, remove one product (its Remove, Delete or × button), if the cart has one. */
  | { do: "cart-remove" }
  /** Practice-site run: fill the checkout's details form (never a card or payment field) and read it back. Nothing is sent. */
  | { do: "fill-checkout" }
  /** Practice-site run (Sauce Demo): checks every product of the list on the page (at most 8). */
  | { do: "shop-catalogue"; check: "pictures" | "add-remove" | "open-each" }
  /** Round 10: Tab from the top of the page through the form, typing into each field as it gets focus, up to the send button. Nothing is sent. */
  | { do: "keyboard-form"; scope?: string; email?: string }
  /** Something a person can see: a field, a button (a CSS selector or plain words). */
  | { do: "visible"; target: string; label?: string }
  /**
   * Round 7: signed out, this signed-in page must ask for the sign-in (a sign-in form, a sign-in
   * address, or 401/403), not show the page. heading: the page's heading when signed in.
   */
  | { do: "needs-login"; heading?: string }
  /** Round 7: go on only when the form marks this field as required; otherwise the case is skipped. */
  | { do: "if-required"; target: string; scope?: string }
  /** Round 9: go on only when the form has this field (a phone field...); otherwise the case is skipped. */
  | { do: "if-field"; target: string; scope?: string }
  /**
   * Round 9: from now on, the site's own sends get a made-up "200 OK" answer in the test browser
   * (a thank-you page, or {"ok":true}). Nothing reaches the site; every send is counted.
   */
  | { do: "fake-success" }
  /** Round 9: reload the page, or go Back, and count any send it starts again. */
  | { do: "reload" }
  | { do: "back" }
  /** Round 9: the session ends (cookies and saved sign-in data cleared), as after a timeout. */
  | { do: "expire-session" }
  /** Round 11 (Lucky C-B3: "multiple tabs"): open the same page in a second tab and sign out there. */
  | { do: "other-tab-signout" }
  /** Round 9: click a link inside the app (its menu), as the next thing a user does. */
  | { do: "app-link" }
  /** Round 9: watch the page for this long for signs it is sending (a greyed-out button, "Sending…", a spinner). */
  | { do: "watch-busy"; ms: number }
  /**
   * Round 10 (Lucky: "Fill every required field with valid test data, change only the field under
   * test"): every field of the form a visitor can use gets valid test data (the drop-down gets its
   * first real choice, a required tick box is ticked), except the fields in `set` (by kind, name or
   * label), which get that value ("" = left empty, not ticked, nothing chosen).
   */
  | { do: "fill-form"; scope?: string; email: string; set?: Record<string, string> }
  /** Round 12 (Lucky B14): odd and hostile text in the search box (long, spaces, emoji, right-to-left, quotes, tags, 10,000 characters). */
  | { do: "hostile-search"; target: string }
  /** Round 12 (Lucky B15): the page's large canvas or 3D view: drag, wheel, keyboard, frame rate, WebGL errors, WebGL off. */
  | { do: "canvas-3d" }
  /** Round 12: each of the page's own controls once (filters, Save, an assistant, other buttons). */
  | { do: "page-controls" };

/** What the output file must be like. */
export interface OutputExpectation {
  /** "pdf", "png", "jpg", "zip", "docx"... (checked from the file's own bytes, not its name). */
  type?: string;
  pages?: number;
  /** For an image-to-PDF tool: the colours of the uploaded pictures, in order, one per page. */
  pageColours?: [number, number, number][];
  minBytes?: number;
  maxBytes?: number;
  /** Must be smaller than this many bytes (a compressor). */
  smallerThan?: number;
  /** Each page must have something on it. */
  noBlankPages?: boolean;
  /** Round 8: why that many pages ("3 files of 2 pages each"), for the check's own words. */
  pagesWhy?: string;
  /** Round 8: what the page order should follow ("the order the files were uploaded"). */
  coloursWhy?: string;
  /** Round 11 (B8): a rotate tool: page 1 must be turned. */
  rotated?: boolean;
  /** Round 11 (B8): an unlock tool: the result must open without a password. */
  unlocked?: boolean;
  /** Round 11 (B8): a resize tool: the picture must be exactly this size. */
  width?: number;
  height?: number;
}

export type CaseKind =
  | "upload-convert"
  | "upload-wrong-type"
  | "upload-nothing"
  | "upload-several"
  | "login"
  | "login-wrong-password"
  | "logout"
  | "forgot-password"
  | "signup-validation"
  | "contact-validation"
  | "contact-submit"
  | "contact-spam"
  | "newsletter"
  | "search"
  | "search-nothing"
  | "filters-sort"
  | "pagination"
  | "cart-checkout"
  | "store-journey"
  | "upload-edge"
  | "tool-claim"
  | "tool-controls"
  | "tool-keyboard"
  | "tool-browser"
  | "cookie-banner"
  | "chat-widget"
  | "modal"
  | "form-formats"
  | "book-meeting"
  | "main-menu"
  | "ai-goal"
  /** Round 7 (Lucky): tasks after signing in, per feature. */
  | "open-record"
  | "signed-out-blocked"
  | "role-access"
  | "create-edit-delete"
  | "forgot-password-link"
  /** Round 7: the owner's requirements, each with its expected result. */
  | "requirement"
  /** Round 7: form combinations and error handling. */
  | "form-combos"
  | "form-offline"
  | "form-server-error"
  | "email-arrives"
  /** Round 8: error handling for tools: a slow server (timeouts) and trying again after a server error. */
  | "slow-server"
  | "retry-after-error"
  /** Round 8: race conditions (a button pressed twice quickly) and a shop's business rules. */
  | "double-submit"
  | "cart-quantity"
  | "cart-coupon"
  /** Practice-site run (Sauce Demo): every product of a list has its own picture, goes in and out of the cart, and opens its own page. */
  | "shop-catalogue"
  /** Round 10, Part 3 C (Lucky: "keyboard-only task journeys"): fill a form with the keyboard alone, up to its send button. */
  | "keyboard-form"
  /** Round 9 (Lucky: "error and state tests"): a server that never answers, refresh or Back after sending, a session that ends. */
  | "form-timeout"
  | "refresh-after-submit"
  | "back-after-submit"
  | "session-timeout"
  | "two-tabs"
  /** Round 9 (Lucky: "a CRM suite, in test copy mode with clean-up"). */
  | "crm-duplicates"
  | "crm-search"
  | "crm-export"
  | "crm-import"
  | "crm-pipeline"
  | "crm-bulk"
  | "crm-notes"
  | "crm-notify"
  | "crm-field-rules"
  | "crm-dashboard"
  | "crm-privacy"
  /** Round 12 (Lucky B14, B15, every control). */
  | "search-hostile"
  | "canvas-3d"
  | "page-controls";

export interface TestCase {
  id: string;
  kind: CaseKind;
  title: string;
  /** Why a tester would run it, from what was found ("The page has an upload form"). */
  why: string;
  /** Where it starts. */
  url: string;
  steps: Action[];
  /** In plain words, what should happen. */
  expected: string;
  severity: Severity;
  /** Written by the AI planner, or by GLV's built-in flow rules. */
  by: "ai" | "rules";
  /** For an AI goal case: the goal and step budget the explorer works with. */
  goal?: string;
  budget?: number;
  /** It sends a form or changes data: only with "Send forms" on (test site or own site). */
  sends?: boolean;
  /** Round 7: runs in the signed-in browser (the sign-in proven in this test). */
  signedIn?: boolean;
  /** Round 11 (B9): an awkward-file case: what the file is, and what a careful tool does with it. */
  edge?: { kind: string; want: "result" | "refuse" | "either"; label: string };
  /** Round 11 (Lucky B13): run in this browser engine instead of Chromium. */
  engine?: "firefox" | "webkit";
  /** Round 11 (B12): the page's promises this case checks. */
  claims?: { kind: string; said: string; how: string }[];
  /** Round 7: a requirement's result comes from these cases (search, sign-in, upload...). */
  linked?: CaseKind[];
  /**
   * Test mode (safe mode on a live site): the form is filled with real-looking details and sent,
   * but the request is stopped in the browser, so no enquiry reaches the site. What can be checked
   * is that the form takes the details and tries to send them.
   */
  testMode?: boolean;
  /**
   * Round 10: the field(s) this case changes on purpose ("name", "email", a field's own name...), or
   * "*" for the whole form. Its result comes from that field's own message, never another field's.
   */
  field?: string[];
  /** Round 10: a positive (equivalence) test: the value in `field` is valid and must be accepted. */
  accept?: boolean;
  /**
   * Round 12: every wrong value is only short (a one-letter name or message) on a field that sets no
   * minimum length. A site may well accept it, so a send that test mode stopped is "Needs manual
   * check", not the Low "no check before sending" bug.
   */
  soft?: boolean;
}

export interface StepRecord {
  n: number;
  /** What was done, in plain words. */
  text: string;
  ok: boolean;
  ms: number;
  /** Screenshot file after the step. */
  screenshot?: string;
  error?: string;
  /** For an AI step: what the tester was thinking. */
  thought?: string;
  url?: string;
}

export interface OutputCheck {
  /** The file as it was downloaded (in the artifacts folder). */
  file: string;
  name: string;
  bytes: number;
  type: string;
  pages?: number;
  pageSizes?: string[];
  /** One line per check: "4 pages, as uploaded" / "Page 2 is blank". */
  checks: { ok: boolean; text: string }[];
  /** Pictures of the output's pages (page-by-page preview). */
  previews?: string[];
}

export type CaseStatus = "passed" | "failed" | "blocked" | "skipped";

export interface CaseResult {
  /** Round 11 (B11): how many of the tool's controls were pressed or changed. */
  controls?: { total: number; tried: number };
  id: string;
  kind: CaseKind;
  title: string;
  url: string;
  why: string;
  expected: string;
  actual: string;
  status: CaseStatus;
  severity: Severity;
  by: "ai" | "rules";
  steps: StepRecord[];
  outputs: OutputCheck[];
  consoleErrors: string[];
  failedRequests: string[];
  /** Round 8 (Lucky): what the page itself said during the case (alerts, error and status text), as evidence. */
  messages?: string[];
  /** The network log of the case (HAR), in the artifacts folder. */
  har?: string;
  /** The page's accessibility tree at the end of the case. */
  tree?: string;
  /** Tracking events seen during the case (GA4 page_view, Meta Lead...). */
  tracking?: string[];
  /** How many times it ran and failed (a failure is re-run to rule out a one-off). */
  tries: number;
  failures: number;
  confidence: "high" | "medium" | "low";
  ms: number;
  /** Why it was blocked or skipped (safe mode, no login given...). */
  note?: string;
  /** How a second, different method confirmed the failure (round 6: needed for a High or Critical). */
  confirmedBy?: string;
  /** Round 7: a requirement's result came from these cases (their own bug is reported once, by them). */
  linkedTo?: string[];
  /**
   * Round 9 (Lucky: "Do not claim coverage that was not tested"): a double press really happened (the
   * second press reached the button, or the button turned off or went away after the first).
   */
  pressedTwice?: boolean;
}

/** An AI or rules opinion of how a page looks and reads, like a person seeing it for the first time. */
export interface PageReview {
  url: string;
  by: "ai" | "rules";
  looksBroken: boolean;
  purposeClear: boolean | null;
  ctaObvious: boolean | null;
  navClear: boolean | null;
  trust: { contact: boolean; about: boolean; reviews: boolean; policies: boolean };
  issues: { title: string; severity: Severity; why: string; fix: string }[];
  /** One sentence, the way a first-time visitor would put it. */
  firstImpression: string;
}

export interface TesterReport {
  version: 1;
  startedAt: string;
  finishedAt: string;
  site: SiteMap;
  brain: string;
  cases: CaseResult[];
  reviews: PageReview[];
  /** Compared with the last AI test of the same project. */
  changes?: { newFailures: string[]; nowPassing: string[]; stillFailing: string[] };
  safeMode: boolean;
  notes: string[];
  /** Round 7: who wrote the exploratory agent's goals: the tester, or the tool itself. */
  goalsBy?: "you" | "tool" | "plan";
  /** Round 7: the project is a test copy: data was created, changed and deleted, then cleaned up. */
  testCopy?: boolean;
  /** Round 7: what the test made on a test copy and could not remove: clean these up by hand. */
  leftovers?: string[];
  /** Round 7: the sign-in this test used (proven in this run), or why it failed. */
  signIn?: { ok: boolean; how?: string; error?: string; pages?: number };
}
