import { CHECKS_VERSION } from "./corrections.js";
import { fixFor } from "./fixes.js";
import { groupFindings, issueKey, SEVERITY_ORDER, type IssueGroup } from "./group.js";
import { bugId, compareHistory, FalseAlarmSet, rulesOfGroup, snapOf, templateOf, testedOf, type BugChange, type HistoryCompare, type SiteSnapshot } from "./history.js";
import { isEnvDependent, scoreFindings } from "./runner/score.js";
import { classifyReason } from "./outcomes.js";
import { priorityOf } from "./priority.js";
import type { Category, Finding, Issue, PageResult, Run, Severity } from "./types.js";
import { isRawTool, plainLines, plainText } from "./plain.js";
import { shouldBeOf } from "./should-be.js";
export { isRawTool, plainLines, plainText };

/*
 * One bug list, used everywhere a client sees bugs (the online bug page, the short report, the
 * CSV and JSON for Jira or Linear): each bug once, with every page it is on, in one simple format.
 * Bugs a person marked as a false alarm are left out.
 */

export type { BugChange } from "./history.js";

/** What should happen, for the common checks. Every bug gets one: see expectedOf. */
const EXPECTED: [RegExp, string][] = [
  // Round 11 (Lucky A14, C8: "No cross-Domain Misconfiguration", "No sub Resource Integrity Attribute
  // Missing", "No font display", "Should be: No hTML error.", a reversed sitemap line): hand-written
  // "Should be" text for the rules whose titles do not turn into a sentence.
  [/^family:html-errors$|^html:error$/, "The HTML passes the W3C checker with no errors."],
  [/^family:js-only$|^seo:(js-only-content|js-only-links|js-only-tags|content-needs-js|links-need-js)$/, "The page's text, headings and links are in the HTML the server sends, so search engines and link previews see them without running JavaScript."],
  [/^family:form-no-notice$|^dpdp:form-no-notice$/, "Every form that asks for personal details has a short line under it saying what the data is used for, with a link to the privacy notice."],
  [/^seo:orphan-page$/, "Every page in the sitemap is linked from at least one other page (or is taken out of the sitemap)."],
  [/^testssl:ipv4_in_header$/, "The HTTP headers name no internal server addresses."],
  [/^testssl:(cert_|cert$|OCSP)/, "The HTTPS certificate is valid, trusted, matches the address and can be checked for revocation."],
  [/^testssl:HSTS/, "The site sends Strict-Transport-Security with a max-age of at least 180 days."],
  [/^testssl:(cipher|TLS1|SSLv|FS|RC4|BREACH|LUCKY13|SWEET32|BEAST|ROBOT|POODLE|FREAK|LOGJAM|DROWN|CRIME|TLS_session|session_ticket|secure_client_renego|renegotiation)/, "The server offers only TLS 1.2 and 1.3 with modern ciphers."],
  [/^zap:10098$/, "Only the site's own addresses may read its answers from a browser (no Access-Control-Allow-Origin: * on pages with private data)."],
  [/^zap:90003$/, "Scripts and styles loaded from other sites carry an integrity (SRI) hash, so a changed copy is refused."],
  [/^zap:10017$/, "Scripts from other sites come only from trusted sources and carry an integrity (SRI) hash."],
  [/^zap:10020$/, "The page tells browsers that other sites may not show it in a frame (CSP frame-ancestors or X-Frame-Options)."],
  [/^zap:10021$/, "Every answer sends X-Content-Type-Options: nosniff."],
  [/^zap:(10035|10035-\d)$/, "The site sends Strict-Transport-Security with a max-age of at least 180 days."],
  [/^zap:10036$/, "The Server header does not give away the server software or its version."],
  [/^zap:10037$/, "No X-Powered-By header gives away the software the site runs on."],
  [/^zap:10027$/, "The page's code holds no comments that give away how it works (passwords, to-dos, internal names)."],
  [/^zap:10015$/, "Pages with private data tell browsers not to keep a copy (Cache-Control: no-store)."],
  [/^zap:10049$/, "Pages with private data are not stored by shared caches."],
  [/^zap:10054$/, "Every cookie sets SameSite=Lax or SameSite=Strict."],
  [/^zap:10010$/, "Session cookies set HttpOnly, so scripts cannot read them."],
  [/^zap:10011$/, "Every cookie over HTTPS sets Secure."],
  [/^zap:10096$/, "Answers hold no server timestamps that give away internal details."],
  [/^zap:10063$/, "The site sends a Permissions-Policy header that turns off browser features it does not use (camera, microphone, location)."],
  [/^zap:10202$/, "Every form that changes data carries an anti-CSRF token."],
  [/^zap:10003$/, "The page loads no JavaScript library with known security holes."],
  [/^zap:10023$/, "Error pages show no debug details (stack traces, file paths, versions)."],
  [/^zap:(40012|40014|40016|40017|40026)$/, "Text typed into the page is shown as text, never run as code."],
  [/^zap:(40018|40019|40020|40021|40022|40024|40027)$/, "Text typed into the page never changes the database query."],
  [/^zap:10031$/, "Values from the address are never used inside the page's HTML attributes without escaping."],
  [/^zap:10044$/, "Redirect answers carry no page content."],
  [/^zap:10109$/, "This is a note that the site is a modern web application (no problem in itself)."],
  [/^zap:/, "The OWASP ZAP check passes: nothing it reports on this page."],
  [/^lighthouse:perf-font-display/, "Text stays visible while web fonts load (font-display: swap)."],
  [/^lighthouse:perf-dom-size/, "The page has fewer than 1,500 elements."],
  [/^lighthouse:perf-(cumulative-layout-shift|cls)/, "Nothing on the page jumps while it loads (CLS under 0.1)."],
  [/^lighthouse:perf-(uses-text-compression)/, "Text files (HTML, CSS, JavaScript) are sent compressed (gzip or Brotli)."],
  [/^lighthouse:perf-(uses-long-cache-ttl|cache-insight)/, "Pictures, scripts and styles are cached by the browser for a long time."],
  [/^lighthouse:perf-(uses-optimized-images|modern-image-formats|uses-responsive-images|offscreen-images|image-delivery-insight)/, "Pictures are compressed, in WebP or AVIF, at the size they are shown, and the ones below the first screen load later."],
  [/^lighthouse:perf-total-byte-weight/, "The page downloads less than 3 MB."],
  [/^lighthouse:perf-redirects/, "The page opens without extra redirects."],
  [/^lighthouse:perf-third-part/, "Scripts from other companies do not slow the page down."],
  [/^lighthouse:perf-(lcp-discovery-insight|prioritize-lcp-image)/, "The main picture is found and loaded first (preloaded, not lazy-loaded)."],
  [/^lighthouse:perf-document-latency-insight/, "The page's HTML arrives quickly, compressed and without redirects."],
  [/^ux:dead-end|dead-end/, "Every page has links to the rest of the site (sign-in screens excepted)."],
  [/^family:privacy-notice$/, "The privacy notice says, in plain words, what data is collected and why, how to withdraw consent and how to complain (the grievance officer and the Data Protection Board), in the languages its users read."],
  [/^perf:lcp$/, "The main content shows within 2.5 s."],
  // Round 8 (Lucky: "fix the backwards Expected line"): the title "PDF is a scanned image with no
  // text" turned into "PDF is a scanned image with text". Documents get their own words.
  // Round 8: Lighthouse's "Issues were logged in the Issues panel" read back as "Issues were not not logged".
  [/^lighthouse:bp-inspector-issues$/, "Chrome DevTools' Issues panel shows no problems for the page."],
  [/^lighthouse:bp-errors-in-console$/, "The browser console shows no errors while the page loads."],
  [/^lighthouse:bp-third-party-cookies$/, "The page sets no third-party cookies (they will be blocked by browsers)."],
  [/^(failed-request|broken-resource)$/, "Every file the page needs (scripts, styles, pictures, fonts) loads."],
  [/^server-error-response$/, "Every call the page makes to the server answers without a server error (no HTTP 500-599)."],
  [/^doc:pdf-scanned$/, "The PDF has real text that screen readers and search can read, not only pictures of pages."],
  [/^doc:pdf-untagged$/, "The PDF is tagged: headings, lists, tables and a reading order for screen readers."],
  [/^doc:pdf-no-language$/, "The PDF says its language, so screen readers use the right voice."],
  [/^doc:pdf-figure-no-alt$/, "Every picture in the PDF has alt text."],
  [/^doc:pdf-locked$/, "The PDF lets screen readers read its text (no copy lock that blocks them)."],
  [/^doc:pdf-no-title$/, "The PDF has a title that screen readers announce."],
  [/^doc:pdf-title-hidden$/, "The PDF shows its title, not its file name."],
  [/^doc:not-pdf$/, "The .pdf link opens a real PDF file."],
  [/^doc:office-image-no-alt$/, "Every picture in the file has alt text, or is marked as decorative."],
  [/^doc:/, "The document is accessible: real text, tagged, with a title, a language and alt text on pictures."],
  [/^perf:ttfb$/, "The server starts answering within 0.8 s."],
  [/^perf:cls$/, "Nothing on the page jumps while it loads (CLS under 0.1)."],
  [/^family:page-weight$|^heavy-page$/, "Each page downloads less than 3 MB."],
  [/^carbon:heavy-page$/, "Each page view produces less than 2 g of CO2 (the page downloads less than about 5 MB)."],
  [/^perf:dom-size$/, "The page has fewer than 3,000 elements."],
  [/^slow-page$/, "The page finishes loading within 10 s."],
  [/^family:slow-load$/, "Pages show their main content within 2.5 s and answer within 0.8 s."],
  [/^family:email-dns$/, "The domain's email and DNS records are set to protect: DMARC p=reject or p=quarantine, MTA-STS enforce, DNSSEC on, a CAA record."],
  [/^(missing-alt|axe:image-alt)$/, "Every meaningful image has alternative text for screen readers."],
  [/^family:contrast$|contrast/, "Text has a contrast of at least 4.5:1 with its background (3:1 for large text)."],
  [/^family:small-targets$|target-size|tap-target/, "Buttons and links are at least 24 x 24 pixels (44 x 44 is better on phones)."],
  [/^family:sideways$|overflow|sideways|off-canvas/, "The page fits the screen width; nothing sits off the side or scrolls sideways."],
  [/^family:text-overlap$|overlap/, "No text sits on top of other text."],
  [/^family:consent-agree$|consent-/, "The \"I agree\" button is visible and can be pressed on every screen size."],
  [/^family:csp$|csp-weak|no-csp/, "Every page sends a strict Content-Security-Policy header."],
  [/csp-violation/, "The page loads nothing its own Content-Security-Policy blocks."],
  [/^family:weak-tls$/, "The server offers only TLS 1.2 and 1.3 with modern ciphers."],
  [/^testssl:/, "The server's HTTPS setup passes this testssl.sh check."],
  [/^family:lookalike$|^lookalike:/, "No one else owns domains that look like the site's."],
  // Round 12 (real demo run): a bare "focus" here gave "shows a clear outline" to aria-hidden-focus and to
  // a focused item hidden under a sticky bar. Only the focus-outline rules get this line.
  [/^family:focus-visible$|^(a11y:focus-not-visible|screen:no-focus)$/, "Every link, button and field shows a clear outline when it is reached with the keyboard."],
  [/^family:small-text$|small-text|tiny-font/, "Body text is at least 16 px on a phone."],
  [/^dns:dmarc-none$/, "DMARC is set to p=quarantine or p=reject, so forged email is stopped."],
  [/^dns:no-dmarc$/, "The domain publishes a DMARC record."],
  [/^dns:(no-)?spf/, "The domain has one SPF record that ends in -all or ~all."],
  [/^dns:mta-sts-testing$/, "MTA-STS is in mode: enforce."],
  [/^dns:no-mta-sts$/, "The domain publishes an MTA-STS policy in mode: enforce."],
  [/^dns:no-dnssec$/, "The domain is signed with DNSSEC (a DS record at the registrar)."],
  [/caa/i, "The domain has a CAA record naming the certificate authority it uses."],
  [/^dns:dkim/, "Outgoing email is signed with a DKIM key of at least 2048 bits."],
  [/^dns:no-tls-rpt$/, "The domain publishes a TLS-RPT record for email delivery reports."],
  [/^dns:no-bimi$/, "The domain publishes a BIMI logo record."],
  [/^missing-meta-description|meta-description/, "Every page has a meta description of 120 to 160 characters."],
  [/^(missing-title|seo:title)/, "Every page has its own title."],
  [/^broken-link$/, "Every link opens a working page."],
  [/^page-error-status$|^page-load-failed$/, "The page opens without an error."],
  [/^forms:unnamed-fields$/, "Every form field has a name, so what visitors type is sent."],
  [/^form:accepts-bad-format$/, "Fields refuse values in the wrong format (an email without @, letters in a phone number)."],
  [/spaces|blank-required|whitespace/, "A required field filled with only spaces is refused."],
  [/^js-exception$|console-error/, "No errors in the browser console."],
  [/^hack:hidden-links$/, "No hidden links to other sites."],
  [/^sec:no-https|^no-https|http-only/, "Every page is served over HTTPS."],
  [/^missing-header:|^header:/, "The page sends the recommended security header."],
  [/^dark:(fake-timer|.*countdown)/, "A countdown shows the offer's real end time and keeps counting down when the page is opened again."],
  [/^dpdp:.*english|language/, "The privacy notice is offered in English and in Hindi or the region's language, or says how to get it in one."],
  [/^perf:no-cdn$/, "The site's files come from a CDN near each visitor."],
  [/immutable/, "Only files whose names change with their content are cached forever."],
  [/^game:low-fps$|fps/, "Animations run at 24 frames per second or more."],
  [/^ui:text-cut-off$|cut-off/, "Every label shows all of its words on a phone."],
  [/link.*colou?r|colou?r-only|link-in-text/, "Links in text are underlined or marked with something besides colour."],
  [/staging|exposed-host|demo-host|open-host/, "Staging, test and admin hosts ask for a login or are not reachable from the internet."],
  [/localbusiness/i, "The site has LocalBusiness structured data (name, address, phone, hours)."],
  [/published|updated-date|freshness/, "Content pages show when they were published and last updated."],
  [/^(seo:redirect-chain|redirect-chain)$/, "Each old address goes to its new page in one redirect."],
  [/^(app:login-open-redirect|probe:open-redirect|hack:search-redirect|iast:taint-redirect)$/, "The site sends visitors only to its own pages, never to an address written into the link."],
  [/^perf:redirected-file$/, "Files are linked by their final address, with no redirect."],
  [/^redirect:trailing-slash$/, "Each page has one address: the form with or without the trailing slash redirects to the other."],
  [/^redirect:www-both-live$/, "Only one of www and non-www shows the site; the other redirects to it with a 301."],
  [/^redirect:www-elsewhere$/, "The www and non-www addresses lead to the same site."],
  [/^redirect:www-temporary$/, "The www redirect is permanent (301 or 308)."],
  [/^sec:no-https-redirect$/, "Every http:// address redirects to https:// with a 301."],
  [/^seo:internal-redirect$/, "Internal links point straight to the final address, with no redirect."],
  [/^server:icmp-redirects$/, "The server ignores ICMP redirects."],
  [/^lighthouse:perf-tbt$/, "Total Blocking Time is under 200 ms on a phone."],
  [/^lighthouse:perf-mainthread/, "The browser's main thread works less than 2 s to show the page on a phone."],
];

/** Verbs a bug title uses in the present tense ("The API accepts...", "Trackers fire..."). */
const VERB =
  "accept|add|allow|answer|appear|ask|become|blink|block|break|carr(?:y|ie)|cause|change|charge|check|collect|come|contain|cost|count|cover|crash|cut|depend|describe|download|downgrade|drop|duplicate|echo|emit|expose|fail|find|fire|flash|flicker|freeze|get|give|go|hand|hang|hide|ignore|include|jump|keep|lack|land|lead|leak|let|link|list|load|lock|log|look|lose|make|miss|mix|move|need|offer|open|overflow|overlap|paste|play|point|print|put|reach|read|redirect|refresh|reload|repeat|request|reset|return|reveal|run|save|say|scroll|seem|sell|send|set|share|ship|show|sign|sit|skip|slow|spell|spill|start|stay|stop|store|take|tell|track|treat|trust|turn|upload|use|wait|work|wrap|write";
const ADVERB = "(?:(only|also|often|always|sometimes|already|still)\\s)?";
const SINGULAR = new RegExp(`^(.+?)\\s${ADVERB}(${VERB})(e?s)\\b(.*)$`, "i");
const PLURAL = new RegExp(`^(.+?s)\\s${ADVERB}(${VERB})\\b(.*)$`, "i");
/** A title with a verb in it ("Pages load slowly"), not just a name ("Spelling mistakes on the page"). */
const HAS_VERB = new RegExp(`\\b(is|are|was|were|has|have|can|cannot|may|does|do|${VERB})(e?s|ed)?\\b`, "i");

/**
 * Lower-cases a name's first letter for the middle of a sentence, except where it is an acronym or a
 * proper name ("HTML error", "Cross-Domain Misconfiguration" stay as they are: Lucky's "No hTML error").
 */
const keepCase = (s: string) => (/^[A-Z][A-Z0-9]|^[A-Z][a-z]+[-\s][A-Z]/.test(s) ? s : `${s.charAt(0).toLowerCase()}${s.slice(1)}`);

const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * Round 11 (Lucky A14, C8): a made-up "Should be" that reads wrong is not shown: one that repeats
 * the title word for word, a doubled or broken negative ("No no", "does not link…", "not not"),
 * a word with a capital inside it ("hTML"), or a name that still ends in "Missing". Pure, for tests.
 */
export function readsWrong(expected: string, title: string): boolean {
  const e = words(expected);
  const t = words(title.replace(/\s*\([^)]*\)\s*$/, ""));
  // "No spelling mistakes on the page." for "Spelling mistakes on the page" is a real expected result;
  // only the same words again (give or take "the") read wrong.
  if (!e || e === t || (t.length > 12 && e.replace(/^the /, "") === t.replace(/^the /, ""))) return true;
  if (/\b(no|not) (no|not|does|did|do)\b|\bnot not\b|\bdoes not (link|links)…|\bno does\b/i.test(expected)) return true;
  if (/(^|\s)(?!gRPC|iOS|macOS|tvOS|watchOS|iPadOS)[a-z][A-Z]{2,}/.test(expected)) return true;
  if (/^No .*\b(missing|absent)\.?$/i.test(expected)) return true;
  if (/^No (sub|cross|font|no)\b/.test(expected)) return true;
  // Round 12 (Lucky 17): "requests does not be refused", "Main content area is marked is in place",
  // "is not installed but sends no page view", "does not go to the home page, not your profile",
  // "anyone cannot open", "no longer does not get", "does not set no minimum".
  if (/\b(does|do) not be\b|\b(is|are) \w+ (is|are) in place\b|\bno longer (does|do|is|are) not\b|\b(does|do|is|are) not\b[^.]*\bbut\b|\b(does|do) not\b[^.]*, not\b|\banyone cannot\b|\bnot \w+ no\b/i.test(expected)) return true;
  return false;
}

/** "Privacy notice does not explain X" -> "The privacy notice explains X": the expected result from the bug's own words. */
/**
 * Round 12 (Lucky 9: "keep numbers out of titles"; real demo run: "1 request(s) failed to load",
 * "3 focused items are hidden behind a fixed bar"): a bug's title says what is wrong, not how many
 * times one page showed it. The count stays in the Actual line and the evidence. Measured values
 * ("5.2 MB page", "LCP 6.5 s") are kept: only a leading count of things goes.
 */
export function withoutCount(title: string): string {
  const plural = (t: string) => t.replace(/\b(\d[\d,]*)\s+((?:[a-z-]+\s+){0,2}[a-z-]+)\(s\)/gi, (_m, n: string, w: string) => (n === "1" ? `1 ${w}` : `${n} ${w}s`)).replace(/([a-z])\(s\)/gi, "$1s");
  // "Text is cut off when spacing is widened (1 place)", "Text is drawn over other text in 3 places".
  title = title.replace(/\s*\(\d[\d,]* (?:place|item|element|spot)s?\)/gi, "").replace(/ in \d[\d,]* (?:place|spot)s?\b/gi, "");
  // Round 12 again (demo /software: "The page makes 194 requests while loading", "Privacy notice is
  // hard to read: 6,989 words with no short summary", "(Est savings of 60 KiB)"): the count or
  // estimate is in the bug's Actual line, not its title.
  title = title
    .replace(/\s*\(est(?:imated)? savings of [^)]*\)/gi, "")
    .replace(/\bmakes [\d,]+ requests\b/i, "makes too many requests")
    .replace(/:\s*[\d,]+ words with no short summary/i, ": long, with no short summary");
  const m = /^(\d[\d,]*)\s+(?!(?:ms|s|sec|seconds?|minutes?|min|h|hours?|days?|kb|mb|gb|bytes?|px|%|g|kg|fps|x|times?|of|out|in|to|and|or)\b)([a-z][\w-]*)(.*)$/i.exec(title);
  if (!m) return plural(title);
  const [, , first, rest] = m;
  // A bug joins pages with different counts, so the title is plural: "Videos without captions".
  const word = /\(s\)$/.test(first) ? first.replace(/\(s\)$/, "s") : first;
  return plural(`${word.charAt(0).toUpperCase()}${word.slice(1)}${rest}`);
}

function positive(title: string): string | undefined {
  // Counts and brackets are about this test, not the expected result: "40 tap target(s) are small" -> "Tap targets are not small".
  let t = title
    .replace(/\s*\([^)]*\)\s*$/, "")
    .replace(/\(s\)/g, "s")
    .replace(/^(\d[\d,]*|one|two|three|some|several|many)( of \d[\d,]*)?\s+/i, "")
    .trim();
  // "Open to anyone: /debug" -> the part before the colon carries the meaning.
  if (/:\s/.test(t) && t.indexOf(":") > 8) t = t.slice(0, t.indexOf(":")).trim();
  // Round 7 (Lucky): "Document doesn't have" read "doesn't do not have". Short forms first.
  t = t.replace(/\bdoesn't\b/gi, "does not").replace(/\bdon't\b/gi, "do not").replace(/\bisn't\b/gi, "is not").replace(/\baren't\b/gi, "are not").replace(/\bcan't\b/gi, "cannot").replace(/\bwon't\b/gi, "will not");
  // A rule stated as a requirement ("Buttons must have discernible text") is already the expected result.
  if (/\b(must|should|needs? to)\b/i.test(t)) return `${t.charAt(0).toUpperCase()}${t.slice(1)}${/[.!?]$/.test(t) ? "" : "."}`;
  // Round 9 (Lucky: "Demo.glvinfotechsolutions.com…"): a host name, address or code keeps its own letters.
  const cap = (x: string) => (/^([a-z0-9-]+\.)+[a-z]{2,}\b|^\/|^[a-z]+:\/\//.test(x) ? x : `${x.charAt(0).toUpperCase()}${x.slice(1)}`);
  const third = (v: string) => (/[^aeiou]y$/i.test(v) ? `${v.slice(0, -1)}ies` : /(s|sh|ch|x|z|o)$/i.test(v) ? `${v}es` : `${v}s`);
  const noun = (x: string) => (/s$/i.test(x.split(/\s+/).pop() ?? "") && !/(ss|us|is)$/i.test(x) ? "are" : "is");
  const early: [RegExp, (m: RegExpExecArray) => string][] = [
    // An advice title (Lighthouse's "Reduce unused JavaScript"): the advice done.
    [/^(?:reduce|minimi[sz]e|limit|shorten)\s+(.+)$/i, (m) => `${cap(m[1])} ${noun(m[1])} kept to a minimum`],
    [/^(?:eliminate|avoid|remove|get rid of)\s+(.+)$/i, (m) => `No ${m[1]}`],
    // Round 11 (Lucky: "No sub Resource Integrity Attribute Missing"): a name ending in "Missing".
    [/^(.+?)\s+(?:is\s+)?(?:missing|absent|not set|not found)$/i, (m) => `${m[1]} ${/s$/i.test(m[1].split(/\s+/).pop() ?? "") && !/(ss|us|is)$/i.test(m[1]) ? "are" : "is"} in place`],
    [/^properly\s+(\w+)\s+(.+)$/i, (m) => `The page ${third(m[1].toLowerCase())} ${m[2]} properly`],
    [/^efficiently\s+(\w+)\s+(.+)$/i, (m) => `The page ${third(m[1].toLowerCase())} ${m[2]} efficiently`],
    [/^(use|serve|enable|preload|preconnect|defer|minify|compress|ensure|add|set|provide|keep|make|optimi[sz]e|lazy-load|replace|include|specify|show|display|allow|uses?)\s+(.+)$/i, (m) => `The page ${third(m[1].toLowerCase().replace(/s$/, ""))} ${m[2]}`],
    // "Only 144 words on the page" -> enough of them.
    [/^only\s+(\d[\d,]*)\s+(.+)$/i, (m) => `Enough ${m[2]} (more than ${m[1]})`],
    [/^(.*?)\b(leads?|goes|go|points?)\s+nowhere\b(.*)$/i, (m) => `${m[1]}${/s$/i.test(m[1].trim()) ? "lead" : "leads"} to a working page${m[3]}`],
    [/^(.*?)\b(is|are) not (\w+) or (\w+)$/i, (m) => `${m[1]}${m[2]} ${m[3]}, not ${m[4]}`],
    [/^(.*?)\b(is|are) missing\s+(.+)$/i, (m) => `${m[1]}${m[2] === "is" ? "has" : "have"} ${m[3]}`],
    // Round 9 (Lucky: "No the phone number differs…"): "X differs between pages" -> "X is the same on every page".
    [/^(.+?)\s(differs?|varies|vary|changes?|is different|are different)\s+(between|across|on)\s+(.+)$/i, (m) => `${m[1]} ${/s$/i.test(m[1].split(/\s+/).pop() ?? "") && !/(ss|us|is)$/i.test(m[1]) ? "are" : "is"} the same ${/pages?$/i.test(m[4]) ? "on every page" : `across ${m[4]}`}`],
    [/^(.*?)\b(has|have) no\s(\w+)(.*)$/i, (m) => (/\b(is|are|was|were|has|have|can|cannot|may|does|do)\b/i.test(m[1]) ? "" : `${m[1]}${m[2]} ${/s$|^(text|data|content|information|access|support|alt)$/i.test(m[3]) ? "" : /^([aeiou]|h\d)/i.test(m[3]) ? "an " : "a "}${m[3]}${m[4]}`)],
  ];
  for (const [re, make] of early) {
    const m = re.exec(t);
    if (m) {
      const out = make(m).replace(/\s{2,}/g, " ").replace(/\s+([,.])(?=\s|$)/g, "$1").trim();
      if (out) return `${cap(out)}${/[.!?]$/.test(out) ? "" : "."}`;
    }
  }
  // A subject never ends with "or", "and" or a small word: "Buttons or links" is not "Buttons or" + "links".
  const SMALL_END = /\b(or|and|of|the|a|an|to|with|in|on|for|by|at|from)$/i;
  const rules: [RegExp, (m: RegExpExecArray) => string][] = [
    [/^(.*?)\bdoes not (have|has)\b(.*)$/i, (m) => `${m[1]}has${m[3]}`],
    [/^(.*?)\bdoes not (\w+)\b(.*)$/i, (m) => `${m[1]}${m[2]}${/(s|sh|ch|x|o)$/.test(m[2]) ? "es" : "s"}${m[3]}`],
    [/^(.*?)\bdo not (\w+)\b(.*)$/i, (m) => `${m[1]}${m[2]}${m[3]}`],
    [/^(.*?)\bcould not be (\w+)\b(.*)$/i, (m) => `${m[1]}can be ${m[2]}${m[3]}`],
    [/^could not (\w+)\b(.*)$/i, (m) => `The test can ${m[1]}${m[2]}`],
    [/^(.*?)\bcould not (\w+)\b(.*)$/i, (m) => `${m[1]}can ${m[2]}${m[3]}`],
    [/^(.*?)\bdid not (\w+)\b(.*)$/i, (m) => `${m[1]}${m[2]}${/(s|sh|ch|x|o)$/.test(m[2]) ? "es" : "s"}${m[3]}`],
    // Round 8: "Requests failed to load" became "Requests loads.": a plural subject takes a plural verb.
    [/^(.*?)\bfailed to (\w+)\b(.*)$/i, (m) => (/(s|\(s\))\s*$/i.test(m[1].trim()) ? `All ${m[1].trim().replace(/\(s\)$/i, "s").toLowerCase()} ${m[2]}${m[3]}` : `${m[1]}${m[2]}${/(s|sh|ch|x|o)$/.test(m[2]) ? "es" : "s"}${m[3]}`)],
    [/^(.+?)\s(failed|crashed)\b.*$/i, (m) => `${m[1]} ${m[2] === "crashed" ? "keeps running" : "passes"}`],
    [/^(.*?)\bcannot be (\w+)\b(.*)$/i, (m) => `${m[1]}can be ${m[2]}${m[3]}`],
    [/^(.*?)\bcannot (\w+)\b(.*)$/i, (m) => `${m[1]}can ${m[2]}${m[3]}`],
    [/^(.*?)\b(is|are|was|were) not\b(.*)$/i, (m) => `${m[1]}${m[2]}${m[3]}`],
    [/^(.*?)\b(is|are) missing\b(.*)$/i, (m) => `${m[1]}${m[2]} there${m[3]}`],
    [/^Missing (.+)$/i, (m) => `The ${m[1]} is there`],
    [/^No (.+)$/i, (m) => `${m[1].charAt(0).toUpperCase()}${m[1].slice(1)} is in place`],
    [/^(.+?)\s(without|with no)\s(.+)$/i, (m) => `${m[1]} with ${m[3]}`],
    [/^(.*?)\b(has|have) no\s(\w+)(.*)$/i, (m) => (HAS_VERB.test(m[1]) ? "" : `${m[1]}${m[2]} ${/s$|^(text|data|content|information|access|support|alt)$/i.test(m[3]) ? "" : /^[aeiou]/i.test(m[3]) ? "an " : "a "}${m[3]}${m[4]}`)],
    [/^(.*?)\b(is|are|was|were)\s(.*)$/i, (m) => (HAS_VERB.test(m[1]) ? "" : `${m[1]}${m[2]} not ${m[3]}`)],
    [/^(.*?)\bcan\s(.*)$/i, (m) => `${m[1]}cannot ${m[2]}`],
    [/^(.*?)\bmay\s(\w+)\b(.*)$/i, (m) => `${m[1]}does not ${m[2]}${m[3]}`],
    [/^(.*?)\b(has|have)\s(.*)$/i, (m) => `${m[1]}${m[2] === "has" ? "does" : "do"} not have ${m[3]}`],
    [PLURAL, (m) => (SMALL_END.test(m[1]) || (/^(the|a|an|this|it)\s/i.test(m[1]) && !/s$/i.test(m[1].split(" ").pop() ?? "")) ? "" : `${m[1]} do not ${m[2] && m[2] !== "still" ? `${m[2]} ` : ""}${m[3]}${m[4]}`)],
    [SINGULAR, (m) => (SMALL_END.test(m[1]) ? "" : `${m[1]} does not ${m[2] && m[2] !== "still" ? `${m[2]} ` : ""}${m[3]}${/^carr$/i.test(m[3]) ? "y" : ""}${m[5]}`)],
    [new RegExp(`^(${VERB})(e?s)\\b(.*)$`, "i"), (m) => `It does not ${m[1].toLowerCase()}${m[3]}`],
    // A name, not a sentence ("Spelling mistakes on the page"): the page has none of it.
    // Not for a sentence that starts with "The", "A" or "This" (Lucky: "No the phone number differs…").
    [/^(?!.*\b(?:is|are|has|have|can|may|does|do)\b)(.+)$/i, (m) => (HAS_VERB.test(m[1]) || /^(the|a|an|this|these|those|its?|your|our)\s/i.test(m[1]) ? "" : `No ${keepCase(m[1])}`)],
  ];
  for (const [re, make] of rules) {
    const m = re.exec(t);
    if (m) {
      const out = make(m).replace(/\s{2,}/g, " ").replace(/\s+([,.])(?=\s|$)/g, "$1").trim();
      if (!out) continue;
      return `${cap(out)}${/[.!?]$/.test(out) ? "" : "."}`;
    }
  }
  return undefined;
}

/** A "should" sentence from the check's own explanation ("LCP should be under 2.5 s"), as the expected result. */
function shouldOf(detail: string): string | undefined {
  const m = /(^|[.!?]\s)([A-Z][^.!?]{8,180}\b(should|must|needs? to|has to)\b[^.!?]{3,160}[.!?])/.exec(plainText(detail));
  return m ? m[2].trim() : undefined;
}

export function expectedFor(key: string, rule: string, title = "", detail = ""): string | undefined {
  // A family's own line first, then the rule's own hand-written line, then the table by rule, and only
  // then by the title's words (a key is "rule|title words", so a broad word must not beat the rule's line).
  const byFamily = key.startsWith("family:") ? EXPECTED.find(([re]) => re.test(key))?.[1] : undefined;
  const hand = byFamily ?? shouldBeOf(rule) ?? EXPECTED.find(([re]) => re.test(rule))?.[1] ?? EXPECTED.find(([re]) => re.test(key))?.[1];
  if (hand) return hand;
  const made = title ? positive(title) : undefined;
  if (made && !readsWrong(made, title)) return made;
  const should = detail ? shouldOf(detail) : undefined;
  return should && !readsWrong(should, title) ? should : undefined;
}

/** Root-cause fixes for joined bugs (one fix for all the checks that saw it). */
const FAMILY_FIX: Record<string, string> = {
  "family:privacy-notice": "Add the missing sections listed below to the privacy notice, each in a few plain sentences: what is collected and why, how to withdraw consent (as easy as giving it), the grievance officer's name and contact, the right to complain to the Data Protection Board of India, and a Hindi (or regional language) version. Put a one-screen summary at the top.",
  "family:consent-agree": "Make the \"I agree\" button part of the page flow, not hidden under fixed menus or below a scroll box: give the policy text a max height, keep the button below it with enough bottom padding (at least the height of any fixed bottom menu), and test on a phone.",
  "family:text-overlap": "Remove fixed heights and absolute positions from the text boxes that collide, and let them grow with their content; check at phone, tablet and desktop widths.",
  "family:lookalike": "Check who owns each lookalike domain (whois). Report ones used for fraud to the registrar's abuse contact and CERT-In, warn customers, buy the most likely typos, and set DMARC to p=reject on your own domain.",
  "family:csp": "Send one Content-Security-Policy header from the web server or CDN: start with Content-Security-Policy-Report-Only, list the scripts and styles the site really uses, remove 'unsafe-inline' and 'unsafe-eval', then switch it to enforcing.",
  "family:weak-tls": "Set the web server or CDN to Mozilla's \"intermediate\" TLS profile (ssl-config.mozilla.org): TLS 1.2 and 1.3 only, forward-secret AEAD ciphers, no CBC, session tickets rotated or off. This one change fixes all the HTTPS lines found.",
  "family:slow-load": "Start with the largest element in the first screen (usually the hero image): serve it as WebP or AVIF at the size it is shown, preload it and do not lazy-load it. Turn on full-page caching (LiteSpeed Cache on Hostinger) and put the site behind a CDN (Cloudflare's free plan or Hostinger's CDN), then defer or remove scripts that keep the browser busy (Total Blocking Time). Re-test: each line below should pass.",
  "family:page-weight": "Make the pages lighter: serve pictures as WebP or AVIF at the size they are shown, lazy-load pictures and videos below the first screen, load 3D models and videos only when the visitor opens them, and remove unused scripts and fonts. Re-test: each page should download less than 3 MB.",
  "family:email-dns": "Work through the lines below in the domain's DNS (Hostinger: Domains > DNS / Nameservers; Cloudflare: DNS): move DMARC from p=none to p=quarantine and then p=reject once reports show only your real senders, switch MTA-STS to mode: enforce, turn on DNSSEC and add the DS record at the registrar, and add a CAA record naming your certificate authority (for example 0 issue \"letsencrypt.org\").",
};

/** One line of a joined bug: the measured part, what it should be. */
const PARTS: [RegExp, string, string][] = [
  [/^(perf:lcp|lighthouse:perf-lcp)$/, "Main content (LCP)", "under 2.5 s"],
  [/^(perf:ttfb|lighthouse:perf-server-response-time)$/, "Server answer (TTFB)", "under 0.8 s"],
  [/^slow-page$/, "Full page load", "under 10 s"],
  [/^lighthouse:perf-tbt$/, "Total Blocking Time (simulated phone)", "under 200 ms"],
  [/^lighthouse:perf-fcp$/, "First content (FCP, simulated phone)", "under 1.8 s"],
  [/^lighthouse:perf-si$/, "Speed Index (simulated phone)", "under 3.4 s"],
  [/^lighthouse:perf-mainthread-work-breakdown$/, "Main-thread work (simulated phone)", "under 2 s"],
  [/^lighthouse:perf-bootup-time$/, "JavaScript run time (simulated phone)", "under 2 s"],
  [/^lighthouse:perf-render-blocking/, "Files that block the first paint", "none"],
  [/^heavy-page$/, "Page weight", "under 3 MB"],
  [/^lighthouse:perf-total-byte-weight$/, "Page weight (Lighthouse)", "under 3 MB"],
  [/^carbon:heavy-page$/, "CO2 per view", "under 2 g"],
  [/^perf:dom-size$/, "Elements on the page", "under 3,000"],
  [/^perf:no-cdn$/, "CDN", "files served from a CDN"],
  [/^perf:no-http2$/, "HTTP/2", "on"],
  [/^lighthouse:perf-unused-javascript$/, "Unused JavaScript", "under 20 KB per page"],
  [/^lighthouse:perf-unused-css-rules$/, "Unused CSS", "under 20 KB per page"],
  [/^lighthouse:perf-(uses-http2|modern-http-insight)$/, "Modern HTTP (HTTP/2 or HTTP/3)", "on for every file"],
  [/^lighthouse:perf-legacy-javascript/, "Old-browser JavaScript sent to modern browsers", "none"],
];

/**
 * Round 11 (Lucky B1: "'Pages load slowly' says 'The main content appears within 2.5 s', but the
 * value is 'Total Blocking Time is 480 ms', and the Fix talks about the hero image"): each speed
 * part has its own fix, and the card's "Should be" and "Fix" come from the parts really found.
 */
const PART_FIX: [RegExp, string][] = [
  [/^(perf:lcp|lighthouse:perf-lcp)$/, "Make the largest element in the first screen (usually the hero image or heading) appear sooner: serve the picture as WebP or AVIF at the size it is shown, preload it and do not lazy-load it."],
  [/^(perf:ttfb|lighthouse:perf-server-response-time)$/, "Make the server answer sooner: turn on full-page caching (LiteSpeed Cache on Hostinger) and put the site behind a CDN."],
  [/^lighthouse:perf-tbt$/, "Keep the browser free to react: defer or remove scripts that run while the page loads (chat widgets, trackers, big bundles), split long tasks, and load third-party scripts after the page is shown."],
  [/^lighthouse:perf-(mainthread-work-breakdown|bootup-time)$/, "Cut the JavaScript that runs on load: remove unused libraries, split the bundle by page, and defer what is not needed for the first screen."],
  [/^(perf:fcp|lighthouse:perf-fcp|lighthouse:perf-si)$/, "Show something sooner: inline the CSS for the first screen, and defer the scripts and styles that block the first paint."],
  [/^lighthouse:perf-render-blocking/, "Load the blocking scripts with defer or async, and inline the CSS the first screen needs."],
  [/^lighthouse:perf-unused-(javascript|css-rules)$/, "Remove the JavaScript and CSS the page does not use, or load it only on the pages that need it."],
  [/^lighthouse:perf-legacy-javascript/, "Build the scripts for modern browsers, without old-browser polyfills."],
  [/^(perf:no-cdn)$/, "Serve the site's files from a CDN near each visitor (Cloudflare's free plan or Hostinger's CDN)."],
  [/^(perf:no-http2|lighthouse:perf-(uses-http2|modern-http-insight))$/, "Turn on HTTP/2 or HTTP/3 in the web server or CDN."],
  [/^heavy-page$/, "Make the page lighter: compress pictures, remove unused files and load videos only when played."],
  [/^perf:dom-size$/, "Show long lists in pages or load them as the visitor scrolls, and remove hidden copies of menus and content."],
  [/^slow-page$/, "Find what keeps the page loading (a slow script, a large file, a third-party widget) in the browser's Network tab, and defer or remove it."],
];

/** The "Should be" and "Fix" of a speed bug from the parts it really has. Pure, for tests. */
export function speedTexts(items: Pick<Finding, "rule" | "lcpElement">[]): { expected?: string; fix?: string; lcp: boolean } {
  const rules = [...new Set(items.map((x) => x.rule))];
  const lcp = rules.some((r) => /^(perf:lcp|lighthouse:perf-lcp)$/.test(r));
  const lcpEl = items.find((x) => x.lcpElement)?.lcpElement;
  const limits = [...new Set(rules.map((r) => PARTS.find(([re]) => re.test(r))).filter((m): m is [RegExp, string, string] => Boolean(m)).map(([, name, limit]) => `${name.replace(/\s*\(.*\)$/, "")} ${limit}`))];
  const expected = lcp
    ? `The main content${lcpEl ? ` (${lcpEl})` : ""} appears within 2.5 s${rules.includes("perf:ttfb") ? ", and the server answers within 0.8 s" : ""}.`
    : limits.length
      ? `${limits.slice(0, 4).join("; ")}.`.replace(/^./, (c) => c.toUpperCase())
      : undefined;
  const fixes = [...new Set(rules.map((r) => PART_FIX.find(([re]) => re.test(r))?.[1]).filter((x): x is string => Boolean(x)))];
  return { ...(expected ? { expected } : {}), ...(fixes.length ? { fix: `${fixes.slice(0, 4).join(" ")} Re-test: each line should pass.` } : {}), lcp };
}

const NUM_UNIT = /(\d[\d,]*(?:\.\d+)?)\s?(ms|s|KB|MB|fps|px)\b/;
const toNum = (s: string) => Number(s.replace(/,/g, ""));
const fmt = (n: number, unit: string) => `${unit === "s" || unit === "MB" ? n.toFixed(1) : Math.round(n).toLocaleString("en-IN")} ${unit}`;
const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

/**
 * Round 12 (Lucky 9: "merge into one bug with the range and the page list"): when one bug has a
 * different number on each page (2.90 g, 3.76 g, 3.61 g), the range of the numbers in the evidence.
 */
const EVIDENCE_NUM = /(\d[\d,]*(?:\.\d+)?)\s?(g|kg|ms|s|KB|MB|GB|px|fps|%)(?![\w])/;
export function rangeOf(items: Pick<Finding, "evidence" | "pageUrl">[]): string | undefined {
  const vals = items.map((f) => EVIDENCE_NUM.exec(f.evidence ?? "")).filter((m): m is RegExpExecArray => Boolean(m));
  if (vals.length < 2) return undefined;
  const unit = vals[0][2];
  const same = vals.filter((m) => m[2] === unit);
  if (same.length < 2) return undefined;
  const nums = same.map((m) => ({ n: toNum(m[1]), text: m[1] })).sort((a, b) => a.n - b.n);
  if (nums[0].n === nums[nums.length - 1].n) return undefined;
  const pages = new Set(items.map((f) => f.pageUrl)).size;
  return `From ${nums[0].text} ${unit} to ${nums[nums.length - 1].text} ${unit} on ${pages} page${pages === 1 ? "" : "s"}.`;
}

/** "typical 4.0 s, worst 14.7 s" when the same bug has different numbers on different pages. */
function spread(items: Finding[]): { typical: string; worst: string } | null {
  const vals = items.map((f) => NUM_UNIT.exec(f.title)).filter((m): m is RegExpExecArray => Boolean(m));
  if (vals.length < 2) return null;
  const unit = vals[0][2];
  const nums = vals.filter((m) => m[2] === unit).map((m) => toNum(m[1])).sort((a, b) => a - b);
  if (nums[0] === nums[nums.length - 1]) return null;
  return { typical: fmt(nums[Math.floor(nums.length / 2)], unit), worst: fmt(unit === "fps" ? nums[0] : nums[nums.length - 1], unit) };
}

/**
 * The speed of one part, the way Lucky asked (December 2026): the median of 3 runs measured alone
 * when the test has it, and the numbers from the main test marked "measured under load".
 */
function speedOf(items: Finding[]): { headline?: string; value: string; alone: boolean } | null {
  const alone = items.filter((f) => f.measure?.alone);
  const loaded = items.filter((f) => !f.measure?.alone);
  const sp = spread(loaded);
  const under = loaded.some((f) => f.underLoad);
  // Round 9 (Lucky: "Show the LCP element and the value, for example img.glv-particle-poster, 2.9 s").
  const withEl = [...alone, ...loaded].find((f) => f.lcpElement);
  const elNote = withEl ? ` Main content element: ${withEl.lcpElement} on ${where(withEl.pageUrl)}.` : "";
  if (alone.length) {
    // The layout jump score (CLS) is a number, not seconds.
    const unit = (n: number) => (alone[0].measure!.unit === "cls" ? n.toFixed(2) : secs(n));
    const m = median(alone.map((f) => f.measure!.median));
    const runs = alone.slice(0, 3).map((f) => `${where(f.pageUrl)}: ${f.measure!.values.map(unit).join(", ")}`).join("; ");
    const extra = loaded.length ? ` During the main test ${under ? "(many pages loading at once, measured under load) " : ""}the other ${loaded.length} page${loaded.length === 1 ? "" : "s"} took ${sp ? `typical ${sp.typical}, worst ${sp.worst}` : NUM_UNIT.exec(loaded[0].title)?.[0] ?? "longer"}.` : "";
    return { headline: unit(m), value: `${unit(m)} (the median of 3 runs, one page at a time: ${runs}).${extra}${elNote}`, alone: true };
  }
  if (sp) return { headline: `typical ${sp.typical}, worst ${sp.worst}`, value: `typical ${sp.typical}, worst ${sp.worst} on ${items.length} pages${under ? " (measured under load: many pages were loading at once)" : ""}.${elNote}`, alone: false };
  const one = NUM_UNIT.exec(items[0].title)?.[0];
  return one ? { headline: one, value: `${one}${under ? " (measured under load)" : ""}.${elNote}`, alone: false } : null;
}

export interface BugPart {
  /** What was measured or found ("Main content (LCP)", "DMARC only watches (p=none)"). */
  name: string;
  /** The measured value or record. */
  value: string;
  expected?: string;
  pages: number;
}

export interface Bug {
  /** Round 12 (Lucky 3): a New bug on pages no earlier test opened: "New (page tested for the first time)". */
  newPage?: boolean;
  /** The stable bug ID (B-1A2B3C): a fingerprint of the rule, page template and element. */
  id: string;
  /** The grouping key of this version (also the false-alarm key). */
  key: string;
  /** The project's issue number (GLV-12), when the issue board has it. */
  ref?: string;
  issueId?: string;
  title: string;
  severity: Exclude<Severity, "info">;
  priority: "P1" | "P2" | "P3" | "P4";
  category: Category;
  /** Every page it was found on. */
  pages: string[];
  /** Why it matters, in plain words. */
  why: string;
  steps: string[];
  /** What should happen. */
  expected: string;
  /** What the test saw. */
  actual: string;
  /** The measured value (numbers, the record, the elements), when there is one. */
  measured?: string;
  /** The parts of a joined bug (each speed number, each DNS record), with its value. */
  parts?: BugPart[];
  /** The real values or elements found, plain (first lines of the evidence). */
  found?: string;
  /** The same element on most pages: part of the site template, so one fix fixes every page. */
  template?: boolean;
  screenshot?: string;
  /** "bug" when the picture shows the bug itself, "page" when it shows the page it was found on. */
  screenshotKind?: "bug" | "page";
  /** The size of the picture's screen. */
  view?: "phone" | "tablet" | "desktop";
  fix: string;
  effort: "minutes" | "hours" | "days";
  /** Under 30 minutes to fix. */
  quickWin: boolean;
  confidence?: "high" | "medium" | "low";
  /** The result depends on the test machine: shown, but not counted in the score. */
  envDependent?: boolean;
  /** Speed measured while many pages loaded at once, with no quieter measurement. */
  underLoad?: boolean;
  /** Compared with the last test. */
  change?: BugChange;
  /** How many tests in a row (this one included) the bug has been open, when more than one. */
  openRuns?: number;
  /**
   * Round 9 (Lucky: "demo.glvinfotechsolutions.com is a public gallery of 32 demos. Add a 'Mark as
   * intended public' button"): an open host that the owner may have made public on purpose.
   */
  maybePublic?: boolean;
  /**
   * Round 10 (Lucky: "Keep outside-the-release risks (other people's domains) separate from release
   * blockers, and do not let them alone cause a NO-GO"): a risk from something the client does not
   * own, such as a look-alike domain someone else registered. Listed apart, never blocks a release.
   */
  outside?: boolean;
}

/** Rules about things the client does not own (another party's look-alike domain). */
export const OUTSIDE_RULE = /^lookalike:/;

export const CATEGORY_NAME: Record<Category, string> = {
  functional: "Functional",
  accessibility: "Accessibility",
  seo: "SEO",
  security: "Security",
  performance: "Performance",
  mobile: "Mobile",
};

/** A tool's description and its "How to fix:" part, apart: the fix goes in the fix box, never inside the description. */
export function splitFix(detail: string): { about: string; fix?: string } {
  const m = /\s*\bHow to fix:\s*/i.exec(detail);
  if (!m) return { about: plainText(detail) };
  return { about: plainText(detail.slice(0, m.index)), fix: plainText(detail.slice(m.index + m[0].length)) || undefined };
}

const firstSentence = (s: string) => {
  const m = /^(.{20,240}?[.!?])(\s|$)/.exec(s);
  return (m ? m[1] : s.slice(0, 220)).trim();
};

const where = (url: string) => {
  try {
    const u = new URL(url);
    return u.pathname === "/" ? "the home page" : u.pathname + u.search;
  } catch {
    return url;
  }
};

const VIEWS = ["phone", "tablet", "desktop"] as const;
/** The screen a bug was seen on: the check's own size first, else its words. */
function viewOf(g: IssueGroup): (typeof VIEWS)[number] {
  for (const v of VIEWS) if (g.items.some((f) => f.viewport === v) && !g.items.some((f) => f.viewport && VIEWS.indexOf(f.viewport) < VIEWS.indexOf(v))) return v;
  const text = g.items.map((f) => `${f.title} ${f.rule}`).join(" ");
  return /phone|mobile|tap|small screen|390/i.test(text) ? "phone" : /tablet/i.test(text) ? "tablet" : "desktop";
}

/** The finding that stands for the bug in the card: re-measured, then with its own steps, then the worst. */
function representative(g: IssueGroup): Finding {
  // The finding itself, with its own words (a joined bug's first finding carries the family's title).
  const worst = g.items.find((f) => f.id === g.first.id && f.severity === g.severity) ?? g.items.find((f) => f.severity === g.severity) ?? g.first;
  return g.items.find((f) => f.measure?.alone) ?? g.items.find((f) => f.steps?.length && f.severity === g.severity) ?? worst;
}

/** Real steps by kind of check, when the check gave none of its own. */
function stepsFor(rule: string, url: string, v: (typeof VIEWS)[number], found?: string): string[] | undefined {
  const host = (() => {
    try {
      return new URL(url).hostname;
    } catch {
      return url;
    }
  })();
  if (/^dark:(fake-timer|.*countdown)/.test(rule)) return [`Open ${url}`, "Write down the time left on the countdown", "Reload the page a few seconds later", "The countdown shows the same time again instead of less"];
  if (/^dns:|caa/i.test(rule)) return [`Look up the DNS records of ${host.replace(/^www\./, "")} (for example dig TXT _dmarc.${host.replace(/^www\./, "")}, or any online DNS lookup)`, found ? `The record says: ${found.split("\n")[0].slice(0, 160)}` : "Compare the records with the expected result below"];
  if (/^(testssl:|family:weak-tls)/.test(rule)) return [`Test ${host} at ssllabs.com/ssltest (or with testssl.sh)`, "Look at the protocols and cipher suites the server offers"];
  if (/^lighthouse:/.test(rule)) return [`Open pagespeed.web.dev and test ${url} on Mobile`, "Look at the number in the Diagnose performance section"];
  if (/^lookalike:/.test(rule)) return [`Look up the lookalike domain${found ? ` (${found.split(":")[0].slice(0, 60)})` : ""} in a whois and DNS lookup`, "It is registered by someone else and has a website or mail servers"];
  if (/^sec:(hsts|csp|nosniff|referrer|clickjacking|version)/.test(rule))
    return [`Open ${url} in Chrome with the developer tools on the Network tab`, "Click the first request (the page itself) and look at its Response Headers", found ? `See: ${found.split("\n")[0].slice(0, 140)}` : "The header named in the title is not there or is too weak"];
  if (/^zap:/.test(rule)) return [`Open ${url} with the browser's developer tools on the Network tab`, found ? `Look at the request for ${found.split("\n")[0].slice(0, 120)}` : "Look at the server's answer"];
  if (rule === "family:privacy-notice") return [`Open the privacy notice: ${url}`, "Read it from top to bottom, looking for each item listed below", found ? `These are not there: ${found.split("\n").slice(0, 3).join("; ").slice(0, 200)}` : "The items listed below are not there"];
  if (/^dpdp:|^privacy:/.test(rule)) return undefined; // the check gives its own steps (or the generic ones below say what to look for)
  const open = `Open ${url}${v === "phone" ? " on a phone (or Chrome DevTools at 390 pixels wide)" : v === "tablet" ? " on a tablet (or 820 pixels wide)" : ""}`;
  const first = found?.split("\n")[0];
  if (first && /covered by|overlaps|\(cut at/.test(first)) {
    const [a, b] = first.split(/ is covered by |\s+overlaps\s+|\s+\(cut at/).map((x) => x.trim().slice(0, 120));
    const last = /covered by/.test(first)
      ? `Try to tap it: ${b?.slice(0, 100) ?? "another element"} is on top, so the tap lands there`
      : /overlaps/.test(first)
        ? `${a} and ${b} are drawn on top of each other, so neither can be read`
        : `Its words do not fit its box and are cut off ${/side/.test(first) ? "at the side" : "at the bottom"}, with no "…"`;
    return [open, `Scroll to ${a}`, last];
  }
  if (/^(page-error-status|page-load-failed|broken-link)$/.test(rule)) return [`Open ${url}`, "The server answers with an error page instead of the page"];
  return undefined;
}

/** The steps to see the bug: the check's own, else real steps for its kind, else open the page and look at what was found. */
function stepsOf(g: IssueGroup, rep: Finding, found: string | undefined, v: (typeof VIEWS)[number], expected?: string, joined = false): string[] {
  // A joined bug with several parts: one finding's own steps would show only one part.
  if (rep.steps?.length && !joined) return rep.steps;
  const rule = g.key === "family:email-dns" ? "dns:" : g.key === "family:weak-tls" || g.key === "family:privacy-notice" ? g.key : rep.rule;
  const known = stepsFor(rule, rep.pageUrl, v, g.key === "family:email-dns" ? undefined : found);
  if (known) return known;
  const open = `Open ${rep.pageUrl}${v === "phone" ? " on a phone (or Chrome DevTools at 390 pixels wide)" : v === "tablet" ? " on a tablet (or 820 pixels wide)" : ""}`;
  // Open the page, check what should be true, and what is seen instead.
  const first = found?.split("\n")[0];
  const should = expected ? `${expected.charAt(0).toLowerCase()}${expected.slice(1).replace(/\.$/, "")}` : undefined;
  const seen = plainText(rep.title).replace(/\.$/, "");
  // An element, a selector or an address can be found on the page; other text is quoted in the last step.
  const element = first && first.length <= 160 && /^([a-z][\w-]*([#.[ >:(]|$)|<|https?:\/\/|\/)/i.test(first) ? first : undefined;
  // Round 7 (Lucky): no "…" cut-offs: a long quote is left out (it is in the appendix), a short one kept whole.
  const quote = first && !element && !similar(first, seen) && first.length <= 140 && !/[A-Za-z0-9+/_-]{40,}/.test(first) ? ` (${first})` : "";
  if (element) return [open, `Find ${element} on the page`, should ? `Check that ${should}: it is not so (${seen})` : `It is not so: ${seen}`];
  return [open, should ? `Check that ${should}` : `Look for: ${seen}`, `It is not so: ${seen}${quote}`];
}

/** Two texts that say the same thing ("40 tap targets are small" and "40 tap targets are small: …"). */
function similar(a: string, b: string): boolean {
  const n = (x: string) => x.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().slice(0, 24);
  return n(a) === n(b) || n(a).startsWith(n(b)) || n(b).startsWith(n(a));
}

/** Bugs that cannot be seen on the page (headers, DNS, TLS, tags in the source): no page picture. */
const NO_PICTURE =
  /^(dns:|testssl:|tls:|lookalike:|zap:|nuclei:|dpdp:|privacy:|robots|sitemap|sec:(clickjacking|cookie-flags|csp|hsts|nosniff|referrer|version|no-https)|seo:(canonical|description|lang|noindex|og|title|viewport)|perf:ttfb|family:(weak-tls|email-dns|lookalike|csp))/;

/** The picture for the bug: its own (highlighted) screenshot, else the page where it was found at the size it was seen. */
function pictureOf(g: IssueGroup, v: (typeof VIEWS)[number], pages: PageResult[] = []): { file?: string; kind?: "bug" | "page" } {
  const own = g.items.find((f) => f.screenshot && (!f.viewport || f.viewport === v))?.screenshot ?? g.items.find((f) => f.screenshot)?.screenshot;
  if (own) return { file: own, kind: "bug" };
  // A server setting, a DNS record or a tag in the page source: a plain picture of the page shows nothing of it.
  if (NO_PICTURE.test(g.key) || g.items.every((f) => NO_PICTURE.test(f.rule))) return {};
  const p = pages.find((x) => x.url === g.pages[0]) ?? pages.find((x) => g.pages.includes(x.url));
  if (!p) return {};
  const file = (v === "phone" ? p.mobileScreenshot : v === "tablet" ? p.tabletScreenshot : undefined) ?? p.screenshot;
  return file ? { file, kind: "page" } : {};
}

const TIMING = /^(perf:(lcp|ttfb|cls|fcp)|slow-page|heavy-page|lighthouse:|game:|family:slow-load)/;

/** The same element on most pages: one element in the site template, not a bug per page. Never for speed numbers. */
function isTemplate(g: IssueGroup): boolean {
  if (g.pages.length < 5 || TIMING.test(g.key) || TIMING.test(g.first.rule)) return false;
  // Practice-site run (the-internet): six different missing pages are not "the same element in the
  // site template". A page that answers with an error has no element to share.
  if (/^(page-error-status|page-load-failed|broken-link)$/.test(g.first.rule) || g.items.every((f) => !f.evidence)) return false;
  const counts = new Map<string, number>();
  for (const f of g.items) {
    const k = (f.evidence ?? f.title).split("\n")[0].replace(/\d+/g, "#");
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return Math.max(...counts.values()) >= g.items.length * 0.8;
}

/** The parts of a joined bug: one line per thing measured or found, with its value and what it should be. */
function partsOf(g: IssueGroup): BugPart[] {
  if (!g.key.startsWith("family:")) return [];
  const byPart = new Map<string, Finding[]>();
  for (const f of g.items) {
    const meta = PARTS.find(([re]) => re.test(f.rule));
    // Round 12 again (demo /mobile: 14 lines "18 blocks of text smaller than 12px", "3 blocks ...", one
    // per page): the same problem on several pages is one line, whatever its count on each page.
    const name = meta ? meta[1] : withoutCount(plainText(f.title).replace(/\s*\([\w.-]+\.[a-z]{2,}\)$/i, ""));
    byPart.set(name, [...(byPart.get(name) ?? []), f]);
  }
  if (byPart.size < 2) return [];
  const parts = [...byPart.entries()].map(([name, items]) => {
    const meta = PARTS.find(([re]) => re.test(items[0].rule));
    const speed = meta ? speedOf(items) : null;
    const ev = plainLines(items[0].evidence, 1)[0]?.slice(0, 160) ?? "";
    const num = NUM_UNIT.exec(items[0].title)?.[0];
    // Round 12 again (demo /mobile: "Elements on the page: found"): evidence that repeats the part's
    // name ("Elements on the page: 4,214 (limit used: 3,000)") gives the value after its colon.
    const afterName = ev && similar(ev, name) && ev.includes(": ") ? ev.slice(ev.indexOf(": ") + 2).replace(/\s*\(limit used:[^)]*\)/, "").trim() : "";
    const value = speed?.value ?? (ev && !similar(ev, name) ? ev : /\d/.test(afterName) ? afterName : num ?? (/\b(does not|doesn't|no|not|missing|only)\b/i.test(name) ? "missing" : "found"));
    // Round 12 again: a page weight limit that follows the site's purpose is the one the card shows.
    const ownLimit = /The limit for this site is (\d+(?:\.\d+)?) MB/.exec(items.map((i) => i.detail).join(" "))?.[1];
    const expected = meta ? (ownLimit && /MB$/.test(meta[2]) ? `under ${ownLimit} MB` : meta[2]) : undefined;
    return { name, value, ...(expected ? { expected } : {}), pages: new Set(items.map((i) => i.pageUrl)).size };
  });
  // The same thing seen at two screen sizes is one line, not two.
  const unique = parts.filter((p, i) => /^(found|missing)$/.test(p.value) || parts.findIndex((q) => q.value === p.value) === i);
  return unique.length < 2 ? [] : unique;
}

const RANK: Exclude<Severity, "info">[] = ["low", "medium", "high", "critical"];

/**
 * Round 12 (Lucky 6: "LCP 3.0 s marked High"; "up to 2.5 s good, 2.5 to 4 s Medium, over 4 s High"):
 * a slow-page bug's severity follows the main-content number on its card (the median of the runs one
 * page at a time), and the other speed parts (simulated-phone Lighthouse lines, server answer, page
 * weight) never make it more than Medium. Other bugs keep their group's severity. Pure, for tests.
 */
export function speedBugSeverity(g: Pick<IssueGroup, "key" | "severity" | "items">, lcp: Finding[] = g.items.filter((x) => x.rule === "perf:lcp")): Exclude<Severity, "info"> {
  const own = (g.severity === "info" ? "low" : g.severity) as Exclude<Severity, "info">;
  if (g.key !== "family:slow-load" && !g.items.every((x) => x.rule === "perf:lcp")) return own;
  const alone = lcp.filter((f) => f.measure?.alone && f.measure.unit !== "cls");
  const head: Exclude<Severity, "info"> | undefined = alone.length
    ? ((m: number) => (m > 4000 ? "high" : m > 2500 ? "medium" : "low"))(median(alone.map((f) => f.measure!.median)))
    : undefined;
  const others = g.items.filter((x) => !alone.includes(x) && !(head && x.rule === "perf:lcp"));
  const capped = others.map((x) => (x.severity === "info" ? "low" : RANK.indexOf(x.severity as Exclude<Severity, "info">) > 1 ? "medium" : x.severity) as Exclude<Severity, "info">);
  const all = [...(head ? [head] : []), ...capped];
  return all.length ? all.reduce((a, b) => (RANK.indexOf(b) > RANK.indexOf(a) ? b : a)) : own;
}

export function bugOf(g: IssueGroup, issue?: Issue, runId?: string, pages?: PageResult[], change?: BugChange, age?: number): Bug {
  const rep = representative(g);
  const f: Finding = g.first;
  const split = splitFix(rep.detail);
  const fix = fixFor(rep);
  const foundList = plainLines(rep.evidence, 4);
  const found = foundList.length ? foundList.join("\n") : undefined;
  const template = isTemplate(g);
  const v = viewOf(g);
  const pic = pictureOf(g, v, pages);
  const parts = partsOf(g);
  const fam = g.key.startsWith("family:");
  const sev = speedBugSeverity(g);
  const ch = change;
  // Speed: the median of 3 runs alone leads; numbers from the main test are marked "measured under load".
  const speedItems = g.items.filter((x) => /^(perf:(lcp|ttfb)|slow-page)$/.test(x.rule));
  const lcp = g.items.filter((x) => x.rule === "perf:lcp");
  const speed = speedItems.length ? speedOf(lcp.length ? lcp : speedItems) : null;
  let title: string;
  const loadNote = speed && !speed.alone && g.items.some((x) => x.underLoad) ? " (measured under load)" : "";
  const speedText = g.key === "family:slow-load" || rep.rule === "perf:lcp" ? speedTexts(g.items) : undefined;
  if (g.key === "family:slow-load") {
    // Round 11 (Lucky B1): the title names the failing metric, its value and its limit.
    // Round 11 (Lucky C6: "'Pages load slowly' with no number"): with several parts and no LCP,
    // the title names the first part that has a number (in the order of PARTS), and how many more.
    const withNumber = !speedText?.lcp ? PARTS.map((p) => ({ p, items: g.items.filter((x) => p[0].test(x.rule)) })).find((x) => x.items.length && x.items.some((i) => NUM_UNIT.test(i.title) || NUM_UNIT.test(i.evidence ?? ""))) : undefined;
    const one = withNumber?.p;
    const its = withNumber?.items ?? [];
    const value = one ? (spread(its)?.worst ?? NUM_UNIT.exec(its[0].title)?.[0] ?? NUM_UNIT.exec(its[0].evidence ?? "")?.[0]) : undefined;
    const others = one ? new Set(g.items.filter((x) => !one[0].test(x.rule)).map((x) => PARTS.find(([re]) => re.test(x.rule))?.[1] ?? x.rule)).size : 0;
    title = speed?.headline && speedText?.lcp
      ? `Pages load slowly: main content takes ${speed.headline} to appear${loadNote}`
      : one && value
        ? `Pages load slowly: ${one[1].replace(/\s*\(.*\)$/, "")} is ${value} (should be ${one[2]})${others ? `, and ${others === 1 ? "one more speed problem" : "other speed problems"}` : ""}`
        : f.title;
  }
  else if (speed?.headline && !fam) title = rep.title.replace(NUM_UNIT, speed.headline) + loadNote;
  else if (fam) title = f.title;
  else {
    const sp = spread(g.items);
    title = sp ? rep.title.replace(NUM_UNIT, `typical ${sp.typical}, worst ${sp.worst}`) : rep.title;
  }
  title = withoutCount(plainText(title));
  const seenOn = g.pages.length > 1 ? ` Seen on ${g.pages.length} pages${template ? " (the same element each time: it is in the site template, so one fix fixes them all)" : ""}.` : "";
  // A joined bug with one part (only the LCP of the speed family) reads like a single bug.
  const useSpeed = Boolean(speed) && (!fam || !parts.length);
  const foundLines = found?.split("\n").slice(0, 2).join("; ");
  const range = !parts.length && !useSpeed ? rangeOf(g.items) : undefined;
  // Round 12 again (demo /software: "Measured: page 3, phone"): a picture change is measured by how
  // much of the picture changed, never by the picture's label.
  const shares = /^visual:/.test(rep.rule) ? g.items.map((x) => Number(/(\d+(?:\.\d+)?)% of the \w+ picture changed/.exec(x.detail)?.[1])).filter((n) => n > 0) : [];
  const visualMeasure = shares.length ? `${Math.max(...shares)}% of the picture changed${shares.length > 1 ? ` (the most on one page; ${Math.min(...shares)}% the least)` : ""}` : undefined;
  const measured = visualMeasure ?? (parts.length
    ? undefined
    : useSpeed
      ? speed!.value
      : range
        ? range
        : foundLines && /(^|[\s(:=,])\d/.test(foundLines)
          ? foundLines
          : NUM_UNIT.exec(rep.title)?.[0]);
  // One "Should be" per bug: the family's or the rule's, never one per part.
  const joined = fam && parts.length > 0;
  // Round 10 (Lucky: "'Pages load slowly' has a CDN 'Should be'. Show the LCP element and the
  // measured value"): a slow page's "Should be" names the main content element, never another part's rule.
  const slowExpected = g.key === "family:slow-load" || (rep.rule === "perf:lcp" && speed) ? speedText?.expected : undefined;
  // Round 12 again: the page weight limit that follows the site's purpose ("The limit for this site is 10 MB").
  const weightLimit = /^(family:page-weight|heavy-page\b)/.test(g.key) ? /The limit for this site is (\d+(?:\.\d+)?) MB/.exec(g.items.map((i) => i.detail).join(" "))?.[1] : undefined;
  const ownWeight = (t: string) => (weightLimit ? t.replace(/less than 3 MB/g, `less than ${weightLimit} MB`) : t);
  const expected = ownWeight(
    slowExpected ??
    (joined ? undefined : rep.expected) ??
    expectedFor(fam && !parts.length ? "" : g.key, rep.rule, rep.title, rep.detail) ??
    (parts.length ? `Each line below passes: ${parts.filter((p) => p.expected).map((p) => `${p.name.replace(/\s*\(.*\)$/, "")} ${p.expected}`).slice(0, 3).join(", ")}.` : undefined) ??
    // Round 11 (Lucky A14: "'The page no longer has this problem' on a bug that is still open"): plain
    // words that say what passing looks like, never that it is already fixed.
    "When the change in the Fix line is made, this check finds nothing on any page.");
  const actual =
    rep.actual && !useSpeed && !joined
      ? rep.actual
      : parts.length
        ? // The parts are listed one per line under the boxes: the Actual box only names them, short.
          `${parts.length} things to fix, listed below: ${parts
            .slice(0, 4)
            .map((p) => `${p.name.replace(/\s*\(.*\)$/, "")}${/^(found|missing)$/.test(p.value) ? "" : ` ${p.value.split(/\s\(|;/)[0].replace(/\.$/, "").slice(0, 40)}`}`)
            .join("; ")}${parts.length > 4 ? "; and more" : ""}.${seenOn}`
        : useSpeed
          ? `${(lcp.length ? "Main content appeared after " : "")}${speed!.value}${seenOn}`
          : `${plainText(rep.title).replace(/\.$/, "")}${foundLines && !similar(foundLines, plainText(rep.title)) && !measured ? `: ${foundLines}` : ""}${g.pages.length === 1 ? ` (on ${where(rep.pageUrl)})` : ""}.${seenOn}`;
  // Round 9: a page that answers with an error says which page links to it, so the link can be fixed.
  // Practice-site run (the-internet): /about and /contact-us were linked from /disappearing_elements,
  // /users/1 to 3 from /hovers. Each page that links to a missing one is named, with what it links to.
  const sources = new Map<string, string[]>();
  if (/^(page-error-status|page-load-failed)$/.test(rep.rule))
    for (const x of g.items) {
      const src = /Linked from (\S+?)\.?(?:\s|$)/.exec(x.detail)?.[1];
      if (src) sources.set(src, [...(sources.get(src) ?? []), where(x.pageUrl)]);
    }
  const linkedText = [...sources.entries()].map(([src, to]) => (sources.size === 1 && g.pages.length <= 1 ? where(src) : `${where(src)} (to ${to.slice(0, 4).join(", ")}${to.length > 4 ? "..." : ""})`)).join(" and ");
  // Several broken links on one page are one bug: each one is named, with its answer.
  const brokenList =
    rep.rule === "broken-link" && g.items.length > 1
      ? ` Broken links: ${[...new Set(g.items.map((x) => (x.evidence ?? "").split("\n")[0].replace(/\s+/g, " ").trim()).filter(Boolean))].slice(0, 6).map((e) => e.replace(/^https?:\/\/[^/]+/, "")).join("; ")}.`
      : "";
  const actualText = (linkedText && !actual.includes("Linked from") ? `${actual} Linked from ${linkedText}: fix or remove the link${sources.size > 1 || g.pages.length > 1 ? "s" : ""} there.` : actual) + brokenList;
  // Round 8: a CSP block's own fix names the exact hash to add; it beats the general advice.
  const ownFix = rep.rule === "csp-violation" ? /\bFix: (.+)$/s.exec(rep.detail)?.[1] : undefined;
  // Round 10 (Lucky: "The Fix text lists a grievance officer, which the notice already has"): the
  // privacy notice's fix names only the items this test did not find.
  const noticeFix =
    g.key === "family:privacy-notice"
      ? `Add a short, plain-language section to the privacy notice for each item that is missing: ${[...new Set(g.items.map((x) => /does not explain (.+?)\.?$/.exec(plainText(x.title))?.[1]).filter(Boolean))].join("; ")}. Keep what is already there.`
      : undefined;
  const fixText = ownWeight(noticeFix ?? (g.key === "family:slow-load" ? speedText?.fix : undefined) ?? FAMILY_FIX[g.key] ?? (ownFix ? plainText(ownFix) : fix.steps === rep.detail ? split.fix ?? split.about : plainText(fix.steps)));
  return {
    id: bugId(g),
    key: g.key,
    ref: issue?.key,
    issueId: issue?.id,
    title,
    severity: sev,
    priority: priorityOf({ ...g, severity: sev }),
    category: f.category,
    pages: g.pages,
    why: firstSentence(fam ? plainText(f.detail) : split.about),
    // The speed family keeps the re-measured page's own steps (they time the page 3 times).
    steps: stepsOf(g, rep, found, v, expected, joined && g.key !== "family:slow-load"),
    expected,
    actual: actualText,
    ...(measured ? { measured } : {}),
    ...(parts.length ? { parts } : {}),
    found,
    template,
    screenshot: pic.file,
    screenshotKind: pic.kind,
    view: v,
    fix: fixText,
    effort: fix.effort,
    quickWin: fix.effort === "minutes",
    confidence: rep.confidence,
    ...(g.items.every(isEnvDependent) ? { envDependent: true } : {}),
    ...(/^surface:exposed-non-production$|demo-host|exposed-host|open-host/.test(rep.rule) ? { maybePublic: true } : {}),
    ...(g.items.every((x) => OUTSIDE_RULE.test(x.rule)) ? { outside: true } : {}),
    ...(speed && !speed.alone && g.items.some((x) => x.underLoad) ? { underLoad: true } : {}),
    change: ch,
    ...(age && age > 1 ? { openRuns: age } : {}),
  };
}

/** The bugs of a test as history snapshots (with today's grouping). */
const snapsOf = (r: Pick<Run, "result">) => groupFindings((r.result?.findings ?? []).filter((f) => f.severity !== "info" && f.rule !== "check-error")).map(snapOf);

/**
 * New, still open, came back and fixed, by matching each bug's stable ID (and, across versions,
 * its rules and templates) against earlier tests of the same site, whatever project they ran in
 * and even when that project was deleted. Earlier tests are runs or kept snapshots, newest first.
 */
export function compareRuns(current: Pick<Run, "result">, earlier: (Pick<Run, "result"> | SiteSnapshot)[], hidden: Set<string> = new Set()): HistoryCompare | null {
  if (!earlier.length || !current.result) return null;
  const snaps: SiteSnapshot[] = earlier.map((e, i) => {
    if ("bugs" in e) return e;
    const t = e.result ? testedOf(e.result) : {};
    return { runId: `earlier-${i}`, at: "", host: "", product: "", bugs: snapsOf(e), ...(t.pages ? { pages: [...t.pages] } : {}), ...(t.agents ? { agents: [...t.agents] } : {}), checks: e.result?.checksVersion };
  });
  // What this test could not confirm ("Needs manual check") is not "Fixed".
  const unsure = new Set((current.result.manual ?? []).map((m) => `${m.rule}@${templateOf(m.pageUrl)}`));
  // Round 12 again: bugs of earlier tests that this test still finds but shows as information.
  const nowInfo = new Map(
    groupFindings(current.result.findings.filter((f) => f.severity === "info")).map((g) => {
      const why = /\(([^()]+): shown as information, not a bug\.\)/.exec(g.first.detail)?.[1];
      return [g.key, why ? `still found, now shown as information: ${why.charAt(0).toLowerCase()}${why.slice(1)}` : "still found, now shown as information, not a bug"] as const;
    }),
  );
  return compareHistory(snapsOf(current), snaps, hidden, unsure, testedOf(current.result), current.result.checksVersion ?? CHECKS_VERSION, nowInfo);
}

/** What a person marked as a false alarm in this project: by key, and by the rules and page templates it was marked on. */
export function falseAlarms(issues: Issue[]): FalseAlarmSet {
  return new FalseAlarmSet(issues.filter((i) => i.status === "false_alarm").map((i) => ({ key: i.fingerprint, rules: i.falseAlarm?.rules })));
}

/** Every bug of a test, worst first, without false alarms and info notes. Earlier tests of the site give New / Came back. */
export function bugList(run: Pick<Run, "id" | "result">, issues: Issue[] = [], earlier: (Pick<Run, "result"> | SiteSnapshot)[] = []): Bug[] {
  const hidden = falseAlarms(issues);
  const byKey = new Map(issues.map((i) => [i.fingerprint, i]));
  const cmp = compareRuns(run, earlier, hidden);
  const groups = groupFindings((run.result?.findings ?? []).filter((f) => f.severity !== "info")).filter((g) => !hidden.hides({ key: g.key, rules: rulesOfGroup(g) }));
  return groups
    .map((g) => ({ ...bugOf(g, byKey.get(g.key), run.id, run.result?.pages, cmp?.change.get(g.key), cmp?.age.get(g.key)), ...(cmp?.firstTime.has(g.key) ? { newPage: true } : {}) }))
    .sort((a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity) || a.priority.localeCompare(b.priority) || b.pages.length - a.pages.length);
}

/** Bugs fixed in this test (found before, not found now), from the issue board. */
export function fixedSince(runId: string, issues: Issue[]): { ref: string; title: string }[] {
  return issues.filter((i) => i.history.some((h) => h.runId === runId && h.type === "verified")).map((i) => ({ ref: i.key, title: plainText(i.title) }));
}

const SEV_WORD: Record<Bug["severity"], string> = { critical: "Critical", high: "High", medium: "Medium", low: "Low" };
const PRIORITY_JIRA: Record<Bug["priority"], string> = { P1: "Highest", P2: "High", P3: "Medium", P4: "Low" };

const csvCell = (v: unknown) => {
  let s = String(v ?? "");
  // A cell that starts with = + - @ would run as a formula in Excel: keep it text.
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/**
 * CSV that Jira's and Linear's CSV import read as-is: Summary/Title, Description, Priority,
 * Labels. The description holds the steps, expected and actual, the pages and the fix.
 */
export function bugsCsv(bugs: Bug[]): string {
  const head = ["Summary", "Description", "Priority", "Severity", "Labels", "Pages", "Steps to reproduce", "Expected", "Actual", "Measured", "How to fix", "Quick win", "Change since last test", "Bug ID", "Key"];
  const rows = bugs.map((b) => [
    b.title,
    [`Bug ID: ${b.id} · Severity: ${SEV_WORD[b.severity]} (${b.priority})${b.envDependent ? " · Environment dependent" : ""}`, b.why, "", "Steps:", ...b.steps.map((s, i) => `${i + 1}. ${s}`), "", `Expected: ${b.expected}`, `Actual: ${b.actual}`, ...(b.measured ? [`Measured: ${b.measured}`] : []), ...(b.parts ? ["", "What was found:", ...b.parts.map((p) => `- ${p.name}: ${p.value}${p.expected ? ` (should be ${p.expected})` : ""}`)] : []), "", `Pages: ${b.pages.join(" ")}`, "", `How to fix: ${b.fix}`].join("\n"),
    PRIORITY_JIRA[b.priority],
    SEV_WORD[b.severity],
    [CATEGORY_NAME[b.category].toLowerCase(), "glv-test", ...(b.quickWin ? ["quick-win"] : [])].join(" "),
    b.pages.join(" "),
    b.steps.join(" / "),
    b.expected,
    b.actual,
    b.measured ?? "",
    b.fix,
    b.quickWin ? "yes" : "",
    b.change ?? "",
    b.id,
    b.key,
  ]);
  return [head, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

/**
 * The scores as the client should see them: bugs marked as a false alarm no longer count, so a
 * false Critical stops capping the score. Same rules as the test's own scoring.
 */
export function effectiveScore(run: Pick<Run, "result">, issues: Issue[] = []): { overall: number; scores: Partial<Record<Category, number>>; cap?: { score: number; by: string[] } } {
  const r = run.result!;
  const hidden = falseAlarms(issues);
  if (!hidden.size || !r.findings.some((f) => hidden.hidesFinding(f, issueKey(f)))) return { overall: r.overallScore, scores: r.scores, cap: r.cap };
  const s = scoreFindings(r.findings.filter((f) => !hidden.hidesFinding(f, issueKey(f))), r.pages.length, [...new Set([...Object.keys(r.scores), ...Object.keys(r.notTested ?? {})])] as Category[], r.agentStats ?? [], { pages: r.pages, purpose: r.purpose?.kind });
  return { overall: s.overallScore, scores: s.scores, cap: s.cap };
}

/** Areas scored while some of their checks could not run: the score is "partial". */
export function partialAreas(r: Pick<NonNullable<Run["result"]>, "agentStats" | "tools">): Set<Category> {
  // Only checks that should have run: optional connections and permissions, and checks that do not fit the site, never make a score partial.
  return new Set((r.agentStats ?? []).filter((x) => x.untested && x.category && classifyReason(x.untested) === "could-not-test").map((x) => x.category as Category));
}
