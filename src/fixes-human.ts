import type { Fix } from "./fixes.js";

/** Written fixes for the "tested like a human" checks and the AI tester (December 2026). */
export const HUMAN_FIXES: Record<string, Fix> = {
  "track:ga4-silent": { steps: "Check the GA4 measurement ID in the tag, that gtag('config', ...) runs on every page, and that the cookie banner updates consent to 'granted' when visitors accept. Then open GA4 > Reports > Realtime and load the page to see the visit arrive.", effort: "minutes" },
  "track:double-page-view": { steps: "The page view is sent twice, usually because GA4 is installed both directly (gtag.js) and through Google Tag Manager, or a single-page app sends page_view on top of GA4's own. Keep one install and turn off the other.", effort: "minutes" },
  "track:two-ga4-properties": { steps: "Two GA4 properties receive the same visits. If both are wanted, leave them; if one is an old or test property, remove its tag so reports are not split.", effort: "minutes" },
  "track:meta-silent": { steps: "Make sure fbq('init', '<pixel id>') and fbq('track', 'PageView') run after consent. Check the Pixel ID in Meta Events Manager and use its Test Events tab to see the event arrive.", effort: "minutes" },
  "track:no-consent-mode": { steps: "Turn on Google Consent Mode v2: set default consent to 'denied' before the tags load and update it to 'granted' when visitors accept. Most cookie banner plugins (CookieYes, Complianz, Cookiebot) have a switch for it.", effort: "minutes" },
  "embed:failed": { steps: "Open the embed's address on its own: if it was removed or made private (a YouTube video, a map), replace it; if the other site refuses to be framed, link to it instead of embedding it.", effort: "minutes" },
  "embed:squashed": { steps: "Give the embed a responsive size: width: 100%; aspect-ratio: 16 / 9; height: auto, instead of a fixed width and height.", effort: "minutes" },
  "media:does-not-play": { steps: "Check that the video or audio file address works, and offer MP4 (H.264) for video and MP3 or AAC for audio, which every browser plays. Add the type attribute on each <source>.", effort: "minutes" },
  "social:placeholder-link": { steps: "Replace the placeholder (#, facebook.com/ alone, the theme's demo account) with the business's real profile address, or remove the icon.", effort: "minutes" },
  "social:dead-profile": { steps: "The profile page no longer exists or was renamed. Update the link to the current profile address, or remove the icon.", effort: "minutes" },
  "social:share-wrong-page": { steps: "Share buttons should share the page they are on: build the share link from the page's own address (or its canonical URL), not a fixed home page link.", effort: "minutes" },
  "redirect:www-both-live": { steps: "Pick one address (with or without www) and send the other there with a permanent 301 redirect, in the web server or the hosting panel (Hostinger: Websites > Redirects). Set the same address as canonical.", effort: "minutes" },
  "redirect:www-elsewhere": { steps: "The www (or non-www) address goes to a different page than the home page. Redirect it to the same path on the main address with a 301.", effort: "minutes" },
  "redirect:www-temporary": { steps: "Change the redirect from temporary (302/307) to permanent (301/308) so search engines move the ranking to the main address.", effort: "minutes" },
  "redirect:trailing-slash": { steps: "Make pages answer on one form only (with or without the trailing slash) and 301-redirect the other form to it.", effort: "minutes" },
  "error-page:raw-server-page": { steps: "Set up a branded error page with a link home and a search box: in WordPress the theme's 404.php, in Apache ErrorDocument 404 /404.html, in Nginx error_page 404 /404.html. Keep the 404 status code.", effort: "hours" },
  "form:accepts-bad-format": { steps: "Use the right input types (type=email, type=tel, type=number, type=date) with required and pattern where needed, and check the same rules on the server before saving.", effort: "minutes" },
  "sec:form-no-csrf": { steps: "Add a CSRF token to every form that changes something and check it on the server (WordPress: wp_nonce_field / check_admin_referer; Laravel: @csrf). Setting cookies to SameSite=Lax adds a second layer.", effort: "hours" },
  "sec:trace-enabled": { steps: "Turn TRACE off in the web server: Apache 'TraceEnable off'; Nginx does not support TRACE by default; on a CDN, block the TRACE method.", effort: "minutes" },
  "sec:risky-methods": { steps: "Allow only GET, HEAD and POST on public pages. If an API needs PUT or DELETE, allow them only on the API's paths and behind a login.", effort: "minutes" },
  "sec:secret-in-js": { steps: "Remove the key from the front-end code, revoke it at the provider and create a new one, and keep the new key on the server only (an environment variable), calling the service from the server.", effort: "hours" },
  "sec:weak-password-rule": { steps: "Accept passwords of at least 8 characters (12 is better), allow long passphrases, and check new passwords against a list of known leaked ones (Have I Been Pwned's free range API). Do not force odd character rules.", effort: "hours" },
  "perf:no-http2": { steps: "Turn on HTTP/2 (and HTTP/3 if offered) in the web server or hosting panel; on Hostinger and most CDNs it is a switch. It needs HTTPS.", effort: "minutes" },
  "perf:no-cdn": { steps: "Put the site behind a CDN (for example Cloudflare's free plan or Hostinger's CDN) so pictures and files load from a server near each visitor.", effort: "hours" },
  "infra:third-party-failed": { steps: "A script, font or widget from another site did not load. Check it still exists, host a copy on the site if allowed, and make the page work when it fails (load it with async or defer).", effort: "minutes" },
  "infra:domain-expiring": { steps: "Renew the domain at the registrar now and turn on auto-renew, with a payment card that will not expire.", effort: "minutes" },
  "ui:dark-mode-unreadable": { steps: "Phones in dark mode can make text unreadable. Either support dark mode properly with @media (prefers-color-scheme: dark) and set both text and background colours, or add <meta name=\"color-scheme\" content=\"light\"> so the browser keeps the light design.", effort: "hours" },
  "ai-tester:server-error-during-task": { steps: "The server failed while a visitor did this task. Look in the server's error log at the time shown in the steps, fix the cause, and show a friendly message instead of an error.", effort: "hours" },
  "ux:trust-signals": { steps: "Add what makes visitors trust a business: a contact page with a phone number and address, an About page, real reviews, and privacy and terms pages linked in the footer.", effort: "hours" },
};

/** The AI tester's tasks: the fix follows from the steps and the expected result. */
export function humanPatternFix(rule: string): Fix | undefined {
  if (rule.startsWith("ai-tester:"))
    return { steps: "Follow the steps above to see the problem, compare what happened with what should have happened, and fix the part of the page or server that gave the wrong result. Re-test with the AI tester to confirm the fix.", effort: "hours" };
  return undefined;
}
