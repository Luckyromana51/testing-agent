import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";

/*
 * The AI tester's brain. In order:
 *  1. Claude, with the API key in the server's .env (ANTHROPIC_API_KEY). Sees screenshots too.
 *  2. A local Ollama model on GLV's own server (OLLAMA_URL, e.g. http://ollama:11434), free.
 *     OLLAMA_MODEL picks the model (default llama3.1), OLLAMA_VISION_MODEL a model that can see
 *     pictures (e.g. llava or qwen2.5vl); without one, screenshot reviews fall back to rules.
 *  3. No model: GLV's built-in rules plan and judge on their own. Every case still runs.
 */

export interface Picture {
  /** PNG or JPEG bytes. */
  data: Buffer;
  type: "image/png" | "image/jpeg";
}

export type BrainKind = "claude" | "ollama" | "rules";

export interface Brain {
  kind: BrainKind;
  /** Can look at screenshots. */
  vision: boolean;
  label: string;
  /** Asks for an answer in the given shape. Throws when the model fails or answers out of shape. */
  ask<T extends z.ZodType>(schema: T, prompt: string, pictures?: Picture[], opts?: { system?: string; maxTokens?: number }): Promise<z.infer<T>>;
}

const SYSTEM =
  "You are a careful senior QA tester at a software agency, testing a client's website in a real browser. " +
  "You think like a real user and a sceptical tester. Never invent facts: base every judgement on what you are shown. " +
  "Keep the website safe: never place a real order, never pay, never delete anything, never send messages to real people.";

function claudeBrain(): Brain {
  const client = new Anthropic();
  const model = process.env.CLAUDE_MODEL || "claude-opus-5-5";
  return {
    kind: "claude",
    vision: true,
    label: `Claude (${model})`,
    async ask(schema, prompt, pictures = [], opts = {}) {
      const content: Anthropic.Beta.Messages.BetaContentBlockParam[] = [
        ...pictures.map(
          (p) =>
            ({ type: "image", source: { type: "base64", media_type: p.type, data: p.data.toString("base64") } }) as Anthropic.Beta.Messages.BetaImageBlockParam,
        ),
        { type: "text", text: prompt },
      ];
      const effort = (["low", "medium", "high"] as const).find((e) => e === process.env.CLAUDE_EFFORT) ?? "low";
      const response = await client.beta.messages.parse({
        model,
        max_tokens: opts.maxTokens ?? 8000,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        system: opts.system ?? SYSTEM,
        output_config: { effort, format: betaZodOutputFormat(schema) },
        messages: [{ role: "user", content }],
      });
      if (response.stop_reason === "refusal") throw new Error("Claude declined this step.");
      if (!response.parsed_output) throw new Error("Claude's answer did not match the expected shape.");
      return response.parsed_output as z.infer<typeof schema>;
    },
  };
}

function ollamaBrain(base: string): Brain {
  const model = process.env.OLLAMA_MODEL || "llama3.1";
  const visionModel = process.env.OLLAMA_VISION_MODEL || "";
  return {
    kind: "ollama",
    vision: Boolean(visionModel),
    label: `Local model on GLV's server (${visionModel || model})`,
    async ask(schema, prompt, pictures = [], opts = {}) {
      const usePics = pictures.length > 0 && visionModel;
      const res = await fetch(`${base.replace(/\/$/, "")}/api/chat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        signal: AbortSignal.timeout(180_000),
        body: JSON.stringify({
          model: usePics ? visionModel : model,
          stream: false,
          format: z.toJSONSchema(schema),
          options: { temperature: 0.2 },
          messages: [
            { role: "system", content: opts.system ?? SYSTEM },
            { role: "user", content: prompt, ...(usePics ? { images: pictures.map((p) => p.data.toString("base64")) } : {}) },
          ],
        }),
      });
      if (!res.ok) throw new Error(`The local model answered ${res.status}.`);
      const body = (await res.json()) as { message?: { content?: string } };
      const text = body.message?.content ?? "";
      const parsed = schema.safeParse(JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1) || "{}"));
      if (!parsed.success) throw new Error("The local model's answer did not match the expected shape.");
      return parsed.data;
    },
  };
}

/** GLV's built-in rules, no AI model: the known-bug benchmark uses it so its result is the same every time. */
export const rulesBrain: Brain = {
  kind: "rules",
  vision: false,
  label: "GLV's built-in rules (no AI model set up)",
  async ask() {
    throw new Error("No AI model is set up.");
  },
};

/** The best brain this server has. Tests pass their own. */
export function pickBrain(): Brain {
  if (process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN) return claudeBrain();
  if (process.env.OLLAMA_URL) return ollamaBrain(process.env.OLLAMA_URL);
  return rulesBrain;
}

/** Asks the brain, and gives undefined instead of failing, so the rules can take over. */
export async function tryAsk<T extends z.ZodType>(
  brain: Brain,
  schema: T,
  prompt: string,
  pictures?: Picture[],
  log?: (m: string) => void,
): Promise<z.infer<T> | undefined> {
  if (brain.kind === "rules") return undefined;
  try {
    // Small local models sometimes answer in the wrong shape: check it, and fall back to rules.
    const got = schema.safeParse(await brain.ask(schema, prompt, brain.vision ? pictures : undefined));
    if (got.success) return got.data;
    log?.("AI answer was not in the expected shape, rules used instead");
    return undefined;
  } catch (e) {
    log?.(`AI step skipped, rules used instead: ${(e as Error).message}`);
    return undefined;
  }
}
