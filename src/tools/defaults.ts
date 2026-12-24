import type { ConnectionKind } from "../connections/types.js";
import type { ProductType } from "../types.js";
import type { ToolInfo } from "./types.js";

/*
 * Which outside tools a test runs when nobody chose (Lucky, December 2026: on a Website the game,
 * watch/TV/car, SMS and server-connection checks were switched on and reported false bugs such as
 * "No game canvas found"). One rule, used by the server and the dashboard alike:
 *
 *  - a tool runs only for the project types in `products` (it cannot be chosen for others);
 *  - it is on by default only for the types in `defaultFor` (every type in `products` when not
 *    set, unless it is `manual`); a tester can still switch it on for the others;
 *  - a check that reads a client system (SSH, Hostinger, MCP...) is on only when the project has
 *    that connection (Connections tab);
 *  - load and attack tools, tools that need a file, the Mac helper or a test phone are never on
 *    by default.
 */

export type DefaultTool = Pick<ToolInfo, "products" | "safety" | "manual" | "needsMac" | "needsDevice" | "needsConnection" | "options"> & { defaultFor?: ProductType[] };

export function onByDefault(t: DefaultTool, product: ProductType, opts: { ready: boolean; connections?: ConnectionKind[] }): boolean {
  if (!opts.ready || !t.products.includes(product)) return false;
  if (t.safety !== "safe" || t.needsMac || t.needsDevice) return false;
  if ((t.options ?? []).some((o) => o.required)) return false;
  if (t.needsConnection) return !t.manual && (opts.connections ?? []).includes(t.needsConnection);
  return t.defaultFor ? t.defaultFor.includes(product) : !t.manual;
}

/** Why a tool is off by default for this project type, for the dashboard, or undefined when it is on (or off for another reason). */
export function offByDefaultWhy(t: DefaultTool, product: ProductType): string | undefined {
  if (t.needsConnection && !t.manual) return `Turns on by itself when the project has a${t.needsConnection === "ssh" ? "n SSH" : t.needsConnection === "mcp" ? "n MCP" : " Hostinger"} connection (Connections tab).`;
  if (t.defaultFor && !t.defaultFor.includes(product)) return "Off by default: it does not usually fit this kind of project. Switch it on if it does.";
  return undefined;
}
