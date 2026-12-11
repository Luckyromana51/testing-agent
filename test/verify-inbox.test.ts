import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { chromium } from "playwright";
import { runAiTester } from "../src/tester/index.js";
import { rulesBrain } from "../src/tester/llm.js";

/*
 * Round 10, item 15 (Lucky: "Handle the email Verify step (use a test inbox)"): a contact form whose
 * Send stays greyed out until the email is verified. With the test mailbox on and "Send forms"
 * allowed, the tester presses Verify, reads the code from the mailbox, types it, and the form can
 * then be sent. Without the mailbox it stays "Could not test (email verification needed)".
 */

const listen = (s: Server) => new Promise<string>((ok) => s.listen(0, "127.0.0.1", () => ok(`http://127.0.0.1:${(s.address() as AddressInfo).port}`)));
const bodyOf = (req: import("node:http").IncomingMessage) => new Promise<string>((ok) => {
  let b = "";
  req.on("data", (d) => (b += d));
  req.on("end", () => ok(b));
});

const PAGE = `<!doctype html><html lang="en"><head><title>Start a project</title></head><body><main><h1>Start a project</h1>
<form class="contact-form" id="vf"><label>Your name <input type="text" name="fullname" required></label>
<label>Email address <input type="email" name="email" required></label><button type="button" id="verify">Verify</button>
<p id="vmsg" role="status"></p><div id="codebox" hidden><label>Code <input type="text" name="code" inputmode="numeric" maxlength="6" autocomplete="one-time-code"></label><button type="button" id="confirm">Confirm</button></div>
<label>How can we help? <textarea name="message" required minlength="20"></textarea></label>
<button type="submit" disabled>Send message</button><p class="form-note"></p></form></main>
<script>
var f = document.getElementById("vf");
document.getElementById("verify").addEventListener("click", function () {
  fetch("/send-code", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "email=" + encodeURIComponent(f.email.value) })
    .then(function () { document.getElementById("vmsg").textContent = "We sent a 6-digit code to your email. Type it here to continue."; document.getElementById("codebox").hidden = false; });
});
document.getElementById("confirm").addEventListener("click", function () {
  fetch("/check-code", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "email=" + encodeURIComponent(f.email.value) + "&code=" + encodeURIComponent(f.code.value) })
    .then(function (r) { if (r.ok) { document.getElementById("vmsg").textContent = "Email verified."; f.querySelector("button[type=submit]").disabled = false; } else document.getElementById("vmsg").textContent = "That code is not right."; });
});
f.addEventListener("submit", function (e) {
  e.preventDefault();
  fetch("/enquiry", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(new FormData(f)).toString() })
    .then(function (r) { var n = f.querySelector(".form-note"); n.setAttribute("role", "status"); n.textContent = r.ok ? "Thank you! Your message has been sent." : r.status === 403 ? "Please verify your email first." : "Sorry, something went wrong. Please try again."; });
});
</script></body></html>`;

describe("round 10 item 15: the email Verify step with the test mailbox", () => {
  let site: Server;
  let mailpit: Server;
  let siteUrl = "";
  let mailUrl = "";
  const inbox: { ID: string; To: string; Subject: string; Text: string; HTML: string; Created: string }[] = [];
  const verified = new Set<string>();
  const enquiries: string[] = [];
  before(async () => {
    // A fake Mailpit: the two API calls the tester uses.
    mailpit = createServer((req, res) => {
      const u = new URL(req.url ?? "/", "http://x");
      res.setHeader("content-type", "application/json");
      if (u.pathname === "/api/v1/search") {
        const to = /to:"([^"]+)"/.exec(u.searchParams.get("query") ?? "")?.[1];
        return res.end(JSON.stringify({ messages: inbox.filter((m) => m.To === to).reverse().map((m) => ({ ID: m.ID, Subject: m.Subject, Created: m.Created })) }));
      }
      const m = inbox.find((x) => `/api/v1/message/${x.ID}` === u.pathname);
      if (!m) return res.writeHead(404).end("{}");
      res.end(JSON.stringify(m));
    });
    mailUrl = await listen(mailpit);
    site = createServer(async (req, res) => {
      const u = new URL(req.url ?? "/", "http://x");
      if (req.method === "POST") {
        const p = new URLSearchParams(await bodyOf(req));
        const email = p.get("email") ?? "";
        if (u.pathname === "/send-code") {
          inbox.push({ ID: `m${inbox.length}`, To: email, Subject: "Your code", Text: "Your verification code is 482913. It expires in 10 minutes.", HTML: "", Created: new Date().toISOString() });
          return res.writeHead(200).end("ok");
        }
        if (u.pathname === "/check-code") {
          if (p.get("code") === "482913") verified.add(email);
          return res.writeHead(verified.has(email) ? 200 : 400).end("");
        }
        if (u.pathname === "/enquiry") {
          if (!verified.has(email)) return res.writeHead(403).end("");
          enquiries.push(email);
          return res.writeHead(200).end("ok");
        }
      }
      res.setHeader("content-type", "text/html");
      res.end(PAGE);
    });
    siteUrl = await listen(site);
  });
  after(() => {
    site.close();
    mailpit.close();
  });

  it("presses Verify, types the code from the mailbox, and the form can be sent", { timeout: 300_000 }, async () => {
    process.env.ALLOW_PRIVATE_TARGETS = "1";
    const browser = await chromium.launch();
    const dir = await mkdtemp(path.join(tmpdir(), "glv-verify-inbox-"));
    try {
      const url = `${siteUrl}/`;
      const common = { startUrl: url, urls: [url], brain: rulesBrain, log: () => {}, maxPages: 1, sendForms: true, aiPlan: false, review: false, explore: false, browser };
      const on = await runAiTester({ ...common, artifactsDir: path.join(dir, "a"), workDir: path.join(dir, "w"), mailUrl });
      const submit = on.report.cases.find((c) => c.kind === "contact-submit");
      assert.ok(submit, on.report.cases.map((c) => c.kind).join(", "));
      assert.equal(submit.status, "passed", submit.actual);
      assert.ok(submit.steps.some((s) => /code 482913/.test(s.text)), submit.steps.map((s) => s.text).join(" | "));
      assert.ok(inbox.length >= 1 && enquiries.length >= 1);
      const stuck = on.report.cases.filter((c) => /email verification needed/.test(c.actual) && c.status === "blocked");
      assert.equal(stuck.length, 0, stuck.map((c) => `${c.kind}: ${c.actual}`).join(" | "));

      // Without the mailbox: the same form is "Could not test (email verification needed)", never a bug.
      const off = await runAiTester({ ...common, artifactsDir: path.join(dir, "b"), workDir: path.join(dir, "x") });
      const offSubmit = off.report.cases.find((c) => c.kind === "contact-submit");
      // The form's first task says "Could not test (email verification needed)"; the others say why they did not run.
      assert.ok(offSubmit && ["blocked", "skipped"].includes(offSubmit.status), offSubmit?.actual);
      assert.match(offSubmit!.actual, /email verification needed/);
      assert.equal(off.report.cases.filter((c) => c.status === "blocked" && /email verification needed/.test(c.actual)).length, 1);
      assert.ok(!off.report.cases.some((c) => c.status === "failed" && /^contact-/.test(c.kind)));
    } finally {
      await browser.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
