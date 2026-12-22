import { untrusted } from "../ai.js";

/**
 * Multi-turn tool calling on Groq's OpenAI-compatible chat completions. The model may call tools for up to
 * `maxSteps` model calls; the last one is forced to answer in text. Every tool result goes back wrapped in
 * untrusted(...) and capped, so data can neither close the wrapper nor flood the context.
 */
export interface ToolSpec { name: string; description: string; parameters: Record<string, unknown> }
export type ChatMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };
interface ToolCall { id: string; type: "function"; function: { name: string; arguments: string } }

export interface LoopResult {
  /** The answer, or null when the model was unreachable or never produced text (the caller falls back). */
  text: string | null;
  calls: { name: string; args: unknown }[];
  steps: number;
}

export const TOOL_OUTPUT_CAP = 6000;
const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";

export async function runLoop(opts: {
  key: string;
  model: string;
  messages: ChatMessage[];
  tools: ToolSpec[];
  /** Runs one tool; throw to report an error to the model. Returns any JSON-serialisable value. */
  execute: (name: string, args: unknown) => Promise<unknown>;
  maxSteps?: number;
}): Promise<LoopResult> {
  const maxSteps = opts.maxSteps ?? 6;
  const messages = [...opts.messages];
  const calls: LoopResult["calls"] = [];
  for (let step = 1; step <= maxSteps; step++) {
    const last = step === maxSteps;
    const reply = await complete(opts.key, {
      model: opts.model,
      messages,
      tools: opts.tools.map((t) => ({ type: "function", function: t })),
      tool_choice: last ? "none" : "auto",
      reasoning_effort: "low",
      max_completion_tokens: 3000,
    });
    if (!reply) return { text: null, calls, steps: step };
    const toolCalls = reply.tool_calls?.filter((c) => c?.function?.name) ?? [];
    if (!toolCalls.length || last) {
      const text = reply.content?.trim() || null;
      return { text, calls, steps: step };
    }
    messages.push({ role: "assistant", content: reply.content ?? null, tool_calls: toolCalls });
    for (const call of toolCalls) {
      const name = call.function.name;
      let output: unknown;
      let args: unknown = null;
      try {
        args = JSON.parse(call.function.arguments || "{}");
      } catch {
        output = { error: "Your arguments were not valid JSON. Call the tool again with a JSON object." };
      }
      if (output === undefined) {
        if (!opts.tools.some((t) => t.name === name)) output = { error: `There is no tool named ${name}.` };
        else {
          calls.push({ name, args });
          try { output = await opts.execute(name, args); } catch (err) { output = { error: (err as Error).message.slice(0, 300) }; }
        }
      }
      messages.push({ role: "tool", tool_call_id: call.id, content: wrapToolOutput(name, output) });
    }
  }
  return { text: null, calls, steps: maxSteps };
}

/** JSON, capped at TOOL_OUTPUT_CAP characters, inside an untrusted block named after the tool. */
export function wrapToolOutput(name: string, output: unknown) {
  let json = JSON.stringify(output ?? null);
  if (json.length > TOOL_OUTPUT_CAP) json = `${json.slice(0, TOOL_OUTPUT_CAP)}… [truncated]`;
  return untrusted(`tool:${name.replace(/[^a-z_]/gi, "")}`, json);
}

async function complete(key: string, body: Record<string, unknown>) {
  const payload = JSON.stringify(body);
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await fetch(GROQ_URL, {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` }, body: payload, signal: AbortSignal.timeout(45_000),
      });
      if ((res.status === 429 || res.status >= 500) && attempt < 2) { await new Promise((r) => setTimeout(r, 800)); continue; }
      const json = (await res.json().catch(() => null)) as { error?: { message?: string }; choices?: { message?: { content?: string | null; tool_calls?: ToolCall[] } }[] } | null;
      if (!res.ok || !json) throw new Error(json?.error?.message ?? `HTTP ${res.status}`);
      const message = json.choices?.[0]?.message;
      if (!message) throw new Error("no message in the response");
      return message;
    } catch (err) {
      console.warn("[copilot] model call failed", (err as Error).message);
      return null;
    }
  }
  return null;
}
