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

/**
 * Round 9 (Lucky: "Write a real Fix for task failures"): what to change for each kind of task the AI
 * tester does, in plain words a developer can act on.
 */
export const TASK_FIXES: Record<string, Fix> = {
  "upload-convert": { steps: "Make the tool give back a correct file: check the conversion on the server with the same test files (the steps name them), return a clear error message when it fails, and never offer a broken or empty file for download.", effort: "hours" },
  "upload-several": { steps: "Make the tool take several files at once (the file input needs the multiple attribute), keep them in the order the visitor chose, and include every file in the result.", effort: "hours" },
  "upload-wrong-type": { steps: "Check the file type before uploading (the accept attribute on the file input, and a check in the page's script), and show a message such as \"Please choose a PDF file\". Check it again on the server.", effort: "minutes" },
  "upload-nothing": { steps: "Keep the main button greyed out until a file is chosen, or show \"Please choose a file first\" when it is pressed with none.", effort: "minutes" },
  login: { steps: "Make signing in work with a correct account: check the form sends to the right address, that the session cookie is set (Secure, SameSite=Lax), and that the visitor lands on their account page.", effort: "hours" },
  "login-wrong-password": { steps: "With a wrong password, stay on the sign-in page and show one message such as \"Email or password is wrong\" (the same for a wrong email, so attackers cannot tell which accounts exist).", effort: "minutes" },
  logout: { steps: "Make Sign out end the session on the server (not only in the page), clear the session cookie, and send the visitor to the home or sign-in page.", effort: "minutes" },
  "forgot-password": { steps: "Make the forgot-password form say \"If an account exists, we have emailed a link\" after sending, and send the email from a domain with SPF, DKIM and DMARC so it arrives.", effort: "hours" },
  "forgot-password-link": { steps: "Link \"Forgot password?\" from the sign-in form to a working reset page.", effort: "minutes" },
  "signup-validation": { steps: "Check the sign-up details in the browser before sending (required fields, a real email address, the password rules), show the message next to the field that is wrong, and check them again on the server.", effort: "minutes" },
  "contact-validation": { steps: "Mark the required fields (required attribute), use type=\"email\" for the email box, and show a message next to each wrong field before anything is sent. Check the same rules on the server.", effort: "minutes" },
  "form-combos": { steps: "Check every field before sending, not only the first wrong one: show a message next to each wrong field at once (a wrong email and an empty message together), and check the same rules on the server.", effort: "minutes" },
  "form-formats": { steps: "Accept the formats visitors really type (+91 98765 43210, spaces in phone numbers, upper-case emails) and refuse the wrong ones with a message next to the field.", effort: "minutes" },
  "contact-submit": { steps: "Make the contact form send: check the address it posts to answers 200, that the email or CRM entry is created, and show a thank-you message after sending.", effort: "hours" },
  "contact-spam": { steps: "Add a spam filter that does not bother real visitors: a hidden honeypot field, a time check (forms sent in under 3 seconds), and Cloudflare Turnstile or reCAPTCHA v3 if spam continues.", effort: "hours" },
  newsletter: { steps: "Make the newsletter form refuse a wrong email with a message, and say \"Check your inbox to confirm\" after a good one.", effort: "minutes" },
  search: { steps: "Make search find words that are on the site: check the search index includes all pages and products, and that it matches part of a word.", effort: "hours" },
  "search-nothing": { steps: "When search finds nothing, say so (\"No results for ...\") and suggest other words or the main pages.", effort: "minutes" },
  "filters-sort": { steps: "Make each filter and sort option change the list (and the address, so the result can be shared), and show how many items match.", effort: "hours" },
  pagination: { steps: "Make the next-page links open the next page of results, with no repeated or missing items.", effort: "hours" },
  "cart-checkout": { steps: "Make Add to cart put the product in the cart and let the visitor reach checkout; check the cart and checkout pages are not cached for visitors.", effort: "hours" },
  "cart-quantity": { steps: "Refuse a quantity below 1 in the cart, in the page and on the server; never show a negative price or total.", effort: "minutes" },
  "cart-coupon": { steps: "Check coupon codes on the server against the real list, refuse unknown or expired codes with a message, and never apply a discount for a made-up code.", effort: "hours" },
  // Round 9: state tests and the CRM suite.
  "form-timeout": { steps: "When Send is pressed, turn the button grey and show \"Sending…\" until the server answers; show \"Thank you\" only after a successful answer, and an error with a Try again button after a timeout (for example 20 s).", effort: "minutes" },
  "refresh-after-submit": { steps: "After a form is sent, redirect to a thank-you address (Post/Redirect/Get: answer the POST with 303 See Other), so a refresh opens the thank-you page instead of sending again.", effort: "minutes" },
  "back-after-submit": { steps: "Answer the form's POST with a redirect (303 See Other) to a thank-you page, so Back returns to the form without the browser's \"Confirm Form Resubmission\" page.", effort: "minutes" },
  "session-timeout": { steps: "When the server answers 401 (session ended), send the user to the sign-in page with a short message (\"Your session ended, please sign in again\") and bring them back to the same screen after signing in.", effort: "hours" },
  "crm-duplicates": { steps: "Before saving, look for a record with the same email or phone; warn (\"A lead with this email already exists\") and offer to open or merge it. Add a unique check on the server too.", effort: "hours" },
  "crm-search": { steps: "Make search include new records at once (update the search index when a record is saved), and search name, email and phone.", effort: "hours" },
  "crm-export": { steps: "Make Export give a real CSV or Excel file with every record the list shows (all pages, current filters), with a header row.", effort: "hours" },
  "crm-import": { steps: "Make Import take a CSV with a header row, show the column matching, report rows it could not import, and add the rest.", effort: "hours" },
  "crm-pipeline": { steps: "Save the stage field when the record is saved (check the form sends it and the server stores it), and show the new stage on the list and the record.", effort: "hours" },
  "crm-bulk": { steps: "Make bulk actions use only the ticked rows: send their ids, act on exactly those on the server, and show how many were changed. Ask to confirm before a bulk delete.", effort: "hours" },
  "crm-notes": { steps: "Save notes and files on the record and show them at once (newest first), with who added them and when.", effort: "hours" },
  "crm-notify": { steps: "Check the mail settings (SMTP or the mail service key), send template emails from a queue, and log each send with its result so failures show on the record.", effort: "hours" },
  "crm-field-rules": { steps: "Mark required fields (required attribute and a * in the label), use type=\"email\" for email, and check both again on the server before saving.", effort: "minutes" },
  "crm-dashboard": { steps: "Make the dashboard count the same records the list shows (same filters, no deleted or archived ones), and say what it counts (\"Open leads, this month\").", effort: "hours" },
  "crm-privacy": { steps: "Add a consent box for marketing on the record form, and on each record an \"Export personal data\" and an \"Erase personal data\" action (India's DPDP Act and GDPR give people both rights).", effort: "days" },
  "cookie-banner": { steps: "Make the cookie banner's buttons work: Accept and Reject both close it, and the choice is remembered on the next page.", effort: "minutes" },
  "chat-widget": { steps: "Make the chat button open the chat (or the WhatsApp link open with the right number), and make sure it does not cover the page's own buttons on a phone.", effort: "minutes" },
  modal: { steps: "Let visitors close the pop-up with Escape and with a visible close button, and give the keyboard focus back to the page afterwards.", effort: "minutes" },
  "book-meeting": { steps: "Make the booking link open the calendar or booking form (on the page or a booking site such as Calendly), with free times to choose.", effort: "hours" },
  "main-menu": { steps: "Fix the menu links that do not open their page (the steps name them), make each drop-down open on click and on keyboard focus, and check the menu button opens the menu on a phone.", effort: "hours" },
  "open-record": { steps: "Make the list's rows open their record: check the link or click handler of each row, and that the record page loads its data for the signed-in user.", effort: "hours" },
  "signed-out-blocked": { steps: "Check the session on the server for every private page: signed out, send the visitor to the sign-in page (or answer 401) instead of showing the page.", effort: "hours" },
  "role-access": { steps: "Check the user's role on the server for every screen and action, not only by hiding menu items: a role must get 403 for what it may not see.", effort: "days" },
  "create-edit-delete": { steps: "Make create, edit and delete each save on the server and show the change in the list straight away; show a message when saving fails.", effort: "hours" },
  "form-offline": { steps: "When sending fails because the connection dropped, keep what the visitor typed and show \"No connection: your message was not sent, please try again\" (catch the failed request in the page's script).", effort: "minutes" },
  "form-server-error": { steps: "When the server answers an error (500), show \"Something went wrong, please try again\" instead of a thank-you, keep what the visitor typed, and log the error on the server.", effort: "minutes" },
  "slow-server": { steps: "While waiting for the server, show that the tool is working (a spinner or \"Processing...\") and grey out the button; allow at least 60 seconds before giving up with a clear message.", effort: "minutes" },
  "retry-after-error": { steps: "After a failed try, keep the visitor's files and let them press the button again without reloading the page; reset the error message when they do.", effort: "hours" },
  "double-submit": { steps: "Turn the button off (or show \"Sending...\") after the first press, and make the server ignore a copy sent twice within a few seconds (a one-time token in the form).", effort: "minutes" },
  "email-arrives": { steps: "Make the site's emails arrive: send through a mail service with SPF, DKIM and DMARC set for the domain, and check the server's mail log for errors.", effort: "hours" },
  requirement: { steps: "Change the page so the requirement holds: the steps above show what the test did and what it saw, and the expected result is the requirement's own words.", effort: "hours" },
  "ai-goal": { steps: "Follow the steps above to see the problem: the goal could not be reached the way a visitor would try. Fix the step that failed (named in the steps), then re-test.", effort: "hours" },
};

/** The AI tester's tasks: a written fix per kind of task. */
export function humanPatternFix(rule: string): Fix | undefined {
  if (rule.startsWith("ai-tester:"))
    return TASK_FIXES[rule.slice("ai-tester:".length)] ?? { steps: "Follow the steps above to see the problem, compare what happened with what should have happened, and fix the part of the page or server that gave the wrong result. Re-test with the AI tester to confirm the fix.", effort: "hours" };
  return undefined;
}
