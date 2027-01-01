/**
 * Claude, asked directly from this phone with the person's own key. Anthropic's library does not
 * support React Native, so this speaks the API itself. Replies are streamed, as an iPhone gives up on a
 * connection that says nothing for a minute, and put back together here.
 */

const API = "https://api.anthropic.com/v1/";
const LONGEST_MS = 300_000;

/** Nothing more will work until something changes: the key, the credit, the connection. In words for the person. */
export class Stopped extends Error {}
/** This one request came to nothing. Another may do better. */
export class Failed extends Error {}
/** The model would not do it, and asking again will not help. */
export class Declined extends Error {}

export type Claude = { key: string; model: string; signal?: AbortSignal };
export type Block = { type: string; text?: string; id?: string; name?: string; input?: unknown; [more: string]: unknown };
export type Message = { role: "user" | "assistant"; content: string | Block[] };
export type Reply = { content: Block[]; stop_reason: string | null };

async function call(key: string, path: string, init: RequestInit & { headers?: Record<string, string> } = {}, signal?: AbortSignal): Promise<string> {
  const stop = new AbortController(), end = () => stop.abort();
  signal?.addEventListener("abort", end);
  if (signal?.aborted) end();
  const timer = setTimeout(() => stop.abort(), LONGEST_MS);
  let reply: Response, text: string;
  try {
    reply = await fetch(API + path, { ...init, signal: stop.signal,
      headers: { "x-api-key": key, "anthropic-version": "2026-10-21", "Content-Type": "application/json", ...init.headers } });
    text = await reply.text();
  } catch {
    throw new Stopped("Could not reach Claude. Check this phone’s connection.");
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", end);
  }
  if (reply.ok) return text;
  let said = "";
  try { said = JSON.parse(text).error.message; } catch { /* not from Anthropic itself */ }
  if (reply.status === 401) throw new Stopped("Claude did not accept the key. Check it in Settings.");
  if (reply.status === 402 || /credit balance/i.test(said)) throw new Stopped("The Anthropic account behind the key has no credit left.");
  if (reply.status === 403) throw new Stopped("That key is not allowed to use Claude.");
  if (reply.status === 404) throw new Stopped("That Claude model is not available. Choose another in Settings.");
  if (reply.status === 429) throw new Stopped("Claude is taking no more requests for now. Try again shortly.");
  if (reply.status >= 500) throw new Stopped("Claude is not answering properly. Try again shortly.");
  throw new Failed(`Claude refused the request (${reply.status}). ${said}`.trim());
}

/** The whole message, from the events it arrived as. */
export function assemble(stream: string): Reply {
  const content: Block[] = [], inputs = new Map<number, string>();
  let stop_reason: string | null = null, ended = false;
  for (const line of stream.split(/\r?\n/)) {
    if (!line.startsWith("data:")) continue;
    let event;
    try { event = JSON.parse(line.slice(5)); } catch { throw new Failed("Claude’s reply was cut short."); }
    if (event.type === "error") throw new Stopped("Claude stopped part of the way through. Try again shortly.");
    else if (event.type === "content_block_start") content[event.index] = { ...event.content_block };
    else if (event.type === "content_block_delta") {
      const block = content[event.index], { delta } = event;
      if (delta.type === "text_delta") block.text = (block.text ?? "") + delta.text;
      else if (delta.type === "thinking_delta") block.thinking = String(block.thinking ?? "") + delta.thinking;
      else if (delta.type === "signature_delta") block.signature = String(block.signature ?? "") + delta.signature;
      else if (delta.type === "input_json_delta") inputs.set(event.index, (inputs.get(event.index) ?? "") + delta.partial_json);
    } else if (event.type === "message_delta") stop_reason = event.delta.stop_reason ?? stop_reason;
    else if (event.type === "message_stop") ended = true;
  }
  if (!ended) throw new Failed("Claude’s reply was cut short.");
  for (const [index, text] of inputs) {
    if (!text.trim()) continue;
    try { content[index].input = JSON.parse(text); } catch { throw new Failed("Claude’s reply could not be read."); }
  }
  return { content: content.filter(Boolean), stop_reason };
}

export async function send({ key, model, signal }: Claude, body: { system: string; messages: Message[]; [more: string]: unknown }): Promise<Reply> {
  // If a safety check declines, another model may still answer. The small models have nothing to fall back on.
  const again = !model.includes("haiku");
  const { output_config, ...rest } = body;
  const reply = assemble(await call(key, "messages", { method: "POST", headers: again ? { "anthropic-beta": "server-side-fallback-2026-07-01" } : {},
    body: JSON.stringify({ model, max_tokens: 16000, stream: true, ...rest, output_config: { effort: "medium", ...(output_config as object) },
      ...(again && { fallbacks: "default" }) }) }, signal));
  if (reply.stop_reason === "refusal") throw new Declined("Claude declined.");
  if (reply.stop_reason === "max_tokens") throw new Failed("Claude’s reply was cut off for length.");
  if (reply.stop_reason === "schema_enforcement_failed") throw new Failed("Claude’s reply was not in the expected form.");
  return reply;
}

export const textOf = (reply: Reply) => reply.content.filter((block) => block.type === "text").map((block) => block.text ?? "").join("\n\n").trim();

/** One question with one answer, in a given shape. */
export async function fill(claude: Claude, { system, schema }: { system: string; schema: object }, content: string): Promise<any> {
  const reply = await send(claude, { system, messages: [{ role: "user", content }], output_config: { format: { type: "json_schema", schema } } });
  try {
    return JSON.parse(textOf(reply));
  } catch {
    throw new Failed("Claude’s reply was not in the expected form.");
  }
}

export type Model = { id: string; name: string };
/** The newest model of each line this key can use, newest first, and `chosen` even if there is a newer one. Costs nothing, so it also checks the key. */
export async function models(key: string, chosen?: string): Promise<Model[]> {
  const { data } = JSON.parse(await call(key, "models?limit=100"));
  const newest = new Map<string, Model>(), others: Model[] = [];
  for (const each of data) {
    const can = each.capabilities;
    if (each.lifecycle && each.lifecycle !== "active") continue;
    if (can && !(can.structured_outputs?.supported && can.effort?.supported)) continue;
    const line = each.line ?? each.id;
    const model = { id: each.id, name: each.display_name || each.id };
    if (!newest.has(line)) newest.set(line, model);
    else if (each.id === chosen) others.push(model);
  }
  return [...[...newest.values()].slice(0, 5), ...others];
}
