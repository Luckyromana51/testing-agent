import { createServer, type Server } from "node:http";

/**
 * Round 9: a small CRM (server pages, classic forms) for the CRM suite. With bugs on it has the
 * planted bugs the suite must find; with bugs off the same checks must pass (no false alarms):
 * - duplicates: the same email is saved twice with no warning (good: refused with a message)
 * - field rules: the email box is plain text and nothing is required (good: required + type=email)
 * - pipeline: the stage change is ignored when saving (good: saved)
 * - dashboard: the leads number is 3 more than the list (good: the same)
 * - bulk delete: deletes every lead, not just the ticked ones (good: only the ticked ones)
 */
export interface CrmSuiteSite {
  url: string;
  leads: () => { name: string; email: string; stage: string }[];
  close: () => Promise<void>;
}

interface Lead {
  id: number;
  name: string;
  email: string;
  stage: string;
  consent: boolean;
  notes: string[];
  files: string[];
}

const STAGES = ["New", "Contacted", "Qualified", "Proposal", "Won"];
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);

function page(title: string, body: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)} · Demo CRM</title></head><body>
<nav><a href="/dashboard">Dashboard</a> <a href="/leads">Leads</a></nav><main><h1>${esc(title)}</h1>${body}</main></body></html>`;
}

function read(req: import("node:http").IncomingMessage): Promise<string> {
  return new Promise((ok) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => ok(b));
  });
}

export async function startCrmSuiteSite(bugs: boolean): Promise<CrmSuiteSite> {
  let seq = 3;
  const leads: Lead[] = [
    { id: 1, name: "Priya Sharma", email: "priya@example.in", stage: "New", consent: true, notes: [], files: [] },
    { id: 2, name: "Rahul Mehta", email: "rahul@example.in", stage: "Contacted", consent: false, notes: [], files: [] },
    { id: 3, name: "Anita Rao", email: "anita@example.in", stage: "Qualified", consent: true, notes: [], files: [] },
  ];
  let flash = "";
  const form = (l?: Lead) => `<form method="post" action="${l ? `/leads/${l.id}/edit` : "/leads"}">
<label>Name <input name="name" value="${esc(l?.name ?? "")}"${bugs ? "" : " required"}></label>
<label>Email <input name="email" type="${bugs ? "text" : "email"}" value="${esc(l?.email ?? "")}"${bugs ? "" : " required"}></label>
<label>Stage <select name="stage">${STAGES.map((s) => `<option${(l?.stage ?? "New") === s ? " selected" : ""}>${s}</option>`).join("")}</select></label>
<label><input type="checkbox" name="consent"${l?.consent ? " checked" : ""}> Consent to marketing emails</label>
<button type="submit">Save</button></form>`;
  const server: Server = createServer(async (req, res) => {
    const u = new URL(req.url ?? "/", "http://x");
    const send = (html: string, code = 200) => {
      res.writeHead(code, { "content-type": "text/html; charset=utf-8" });
      res.end(html);
    };
    const go = (to: string) => {
      res.writeHead(303, { location: to });
      res.end();
    };
    const body = req.method === "POST" ? new URLSearchParams(await read(req)) : new URLSearchParams();
    const m = /^\/leads\/(\d+)(\/[\w-]+)?$/.exec(u.pathname);
    const lead = m ? leads.find((l) => l.id === Number(m[1])) : undefined;
    if (u.pathname === "/" || u.pathname === "/dashboard") return send(page("Dashboard", `<p class="stat">Leads ${leads.length + (bugs ? 3 : 0)}</p><p>Won ${leads.filter((l) => l.stage === "Won").length}</p>`));
    if (u.pathname === "/leads" && req.method === "GET") {
      const q = (u.searchParams.get("q") ?? "").toLowerCase();
      const shown = leads.filter((l) => !q || l.name.toLowerCase().includes(q) || l.email.includes(q));
      const msg = flash;
      flash = "";
      return send(
        page(
          "Leads",
          `${msg ? `<div role="alert">${esc(msg)}</div>` : ""}<a id="new-lead" href="/leads/new">+ New lead</a> <a href="/leads/export.csv">Export</a>
<form method="get" action="/leads"><input type="search" name="q" placeholder="Search leads" value="${esc(q)}"><button>Search</button></form>
<form method="post" action="/leads/bulk-delete"><table><thead><tr><th></th><th>Name</th><th>Email</th><th>Stage</th><th></th></tr></thead><tbody>
${shown.map((l) => `<tr><td><input type="checkbox" name="ids" value="${l.id}" aria-label="Select ${esc(l.name)}"></td><td><a href="/leads/${l.id}">${esc(l.name)}</a></td><td>${esc(l.email)}</td><td>${esc(l.stage)}</td><td><a href="/leads/${l.id}/edit">Edit</a> <button type="submit" formaction="/leads/${l.id}/delete">Delete</button></td></tr>`).join("\n")}
</tbody></table><button type="submit">Delete selected</button></form><p>Showing 1-${shown.length} of ${shown.length} results</p>`,
        ),
      );
    }
    if (u.pathname === "/leads/new") return send(page("New lead", form()));
    if (u.pathname === "/leads" && req.method === "POST") {
      const name = (body.get("name") ?? "").trim();
      const email = (body.get("email") ?? "").trim();
      if (!bugs && (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) return send(page("New lead", `<div role="alert">Please enter a name and a valid email address.</div>${form()}`), 422);
      if (!bugs && leads.some((l) => l.email.toLowerCase() === email.toLowerCase())) return send(page("New lead", `<div role="alert">A lead with this email already exists.</div>${form()}`), 409);
      leads.push({ id: ++seq, name: name || "(no name)", email, stage: body.get("stage") ?? "New", consent: body.has("consent"), notes: [], files: [] });
      return go("/leads");
    }
    if (u.pathname === "/leads/export.csv") {
      res.writeHead(200, { "content-type": "text/csv", "content-disposition": 'attachment; filename="leads.csv"' });
      return res.end(`name,email,stage\n${leads.map((l) => `"${l.name}",${l.email},${l.stage}`).join("\n")}\n`);
    }
    if (u.pathname === "/leads/bulk-delete" && req.method === "POST") {
      const ids = body.getAll("ids").map(Number);
      if (bugs && ids.length) leads.splice(0, leads.length);
      else for (const id of ids) leads.splice(leads.findIndex((l) => l.id === id), 1);
      return go("/leads");
    }
    if (lead && m?.[2] === "/edit" && req.method === "GET") return send(page(`Edit ${lead.name}`, form(lead)));
    if (lead && m?.[2] === "/edit" && req.method === "POST") {
      lead.name = (body.get("name") ?? lead.name).trim();
      lead.email = (body.get("email") ?? lead.email).trim();
      if (!bugs) lead.stage = body.get("stage") ?? lead.stage;
      lead.consent = body.has("consent");
      return go("/leads");
    }
    if (lead && m?.[2] === "/delete" && req.method === "POST") {
      leads.splice(leads.indexOf(lead), 1);
      return go("/leads");
    }
    if (lead && m?.[2] === "/notes" && req.method === "POST") {
      lead.notes.push((body.get("note") ?? "").slice(0, 500));
      return go(`/leads/${lead.id}`);
    }
    if (lead && m?.[2] === "/anonymise" && req.method === "POST") {
      leads.splice(leads.indexOf(lead), 1);
      return go("/leads");
    }
    if (lead && !m?.[2])
      return send(
        page(
          lead.name,
          `<p>${esc(lead.email)} · Stage: ${esc(lead.stage)}</p><h2>Notes</h2><ul>${lead.notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>
<form method="post" action="/leads/${lead.id}/notes"><textarea name="note" placeholder="Add a note"></textarea><button type="submit">Add note</button></form>
<p><a href="/leads/${lead.id}/data.json">Export personal data</a></p><form method="post" action="/leads/${lead.id}/anonymise"><button type="submit">Anonymise</button></form>`,
        ),
      );
    if (lead && m?.[2] === "/data.json") {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify(lead));
    }
    send(page("Not found", "<p>No such page.</p>"), 404);
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const port = (server.address() as import("node:net").AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    leads: () => leads.map((l) => ({ name: l.name, email: l.email, stage: l.stage })),
    close: () => new Promise((ok) => server.close(() => ok())),
  };
}
