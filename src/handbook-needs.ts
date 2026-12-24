import type { ConnectionKind } from "./connections/types.js";
import type { ModuleId } from "./modules.js";
import type { PermissionKind } from "./permission.js";
import type { ToolInfo } from "./tools/types.js";

// Plain copies of the labels (this file is also used by the web page, which cannot load the server modules).
const CONNECTION: Record<ConnectionKind, string> = { ssh: "SSH server", hostinger: "Hostinger account", mcp: "MCP server" };
const MODULE: Record<ModuleId, string> = {
  inspect: "Inspect screen",
  visual: "Visual compare",
  journeys: "User journeys",
  explorer: "App explorer",
  webhooks: "Webhook inbox",
  "journey-watch": "Journey watch",
  "own-checks": "Own checks folder",
  mail: "Test mailbox (Mailpit)",
  "load-charts": "Live load charts (Grafana)",
  "byo-tests": "Bring your own tests",
};
const PERMISSION: Record<PermissionKind, string> = { load: "load tests", attack: "attack tests", changes: "checks that change data" };

/*
 * Round 11 (Lucky C-B1: "the 36 'Not part of this test' types: each says exactly what to connect").
 * For a testing type none of whose checks ran, one line on what turns it on: the connection, the
 * permission, the module, the device, the file or address the tool needs, or the switch to press.
 */

/** Needs that a tool's options do not say (a key, a sandbox, an inbox). */
const EXTRA: Record<string, string> = {
  payments: "the payment provider's test-mode keys (Razorpay, Stripe or PayU test keys) and a test product",
  "email-render": "the email templates (HTML files), or the built-in test inbox switched on to catch the site's real emails",
  messaging: "the SMS or WhatsApp templates (an export from the provider), or a sandbox number",
  "ai-cost": "the AI endpoint's address and a test request; for cost, the provider's usage export",
  "rank-tracking": "the bundled SearXNG search (switch it on in the Owner panel), or the client's own free Google key",
  "ai-visibility": "the bundled local model (Ollama), or the client's own AI key",
  "windows-browser": "the address of GLV's Windows test machine (its WebDriver link)",
  "push-send": "the client's FCM or APNs test credentials and a test phone's token",
  "tracker-export": "a Jira or Linear token and project key (or download the CSV instead)",
  "voice-bot": "the speech add-on in the server image (built with WITH_WAVE4_SPEECH=1) and the voice bot's address",
  "store-listing": "the app's store listing export (Data safety form or App Privacy answers)",
  iap: "the app file and the store's test (sandbox) account",
  cloud: "a read-only cloud account (AWS, Google Cloud or Azure keys with view rights only)",
};

/** One line: what to connect or switch on so this testing type is tested next time. Pure, for tests. */
export function needsLine(toolIds: string[], agentIds: string[], tools: ToolInfo[]): string {
  const info = toolIds.map((id) => tools.find((t) => t.id === id)).filter((t): t is ToolInfo => Boolean(t));
  if (!info.length) return agentIds.length ? "Not chosen for this test: switch on its checks in the test's Advanced settings, then run again." : "Not chosen for this test.";
  const t = info[0];
  const name = `"${t.name}"`;
  const asks: string[] = [];
  if (t.needsConnection) asks.push(`the client's ${CONNECTION[t.needsConnection] ?? t.needsConnection} connection (project > Connections)`);
  if (t.needsMac) asks.push("GLV's Mac helper, paired and online (Owner panel > Mac helper)");
  if (t.needsDevice) asks.push("a test phone (Owner panel > Test phones)");
  if (t.module) asks.push(`the ${MODULE[t.module] ?? t.module} module (Owner panel > Modules)`);
  if (t.permission) asks.push(`the client's written permission for ${PERMISSION[t.permission]} with its proof file, or the owner unlock (Permissions screen)`);
  if (EXTRA[t.id]) asks.push(EXTRA[t.id]);
  else {
    const must = (t.options ?? []).filter((o) => o.required && (o.kind === "file" || o.kind === "text")).map((o) => o.label.replace(/\s*\(.*\)$/, "").toLowerCase());
    if (must.length) asks.push(must.join(" and "));
  }
  const how = t.manual ? `then start ${name} by hand in the Tools tab (it is never part of an automatic test)` : `then switch on ${name} in the Tools tab of the new test`;
  return asks.length ? `Needs: ${asks.join("; ")}. ${how.replace(/^./, (c) => c.toUpperCase())}.` : `Not chosen for this test: switch on ${name} in the Tools tab of the new test${t.manual ? " (it runs only when started by hand)" : ""}.`;
}
