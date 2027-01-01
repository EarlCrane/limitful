import { afterEach, expect, test, vi } from "vitest";
import { ask, lookup } from "../src/ask";
import { assemble, type Block, Declined, Failed, fill, models, send, Stopped } from "../src/claude";
import { listen } from "../src/deepgram";
import { GAP_MS } from "../src/library";
import { prepare } from "../src/queue";
import { heard, talksOn } from "../src/shelf";
import { group } from "../src/talks";
import { due, writeTalk, writeUp } from "../src/write";
import { database } from "./db";

vi.mock("expo-sqlite", () => ({}));
afterEach(() => { vi.unstubAllGlobals(); });

const claude = { key: "made-up", model: "claude-opus-5-5" };
const HOUR = 3_600_000, MIN = 60_000;
const noon = new Date(2026, 11, 30, 12).getTime();

/** A reply as it is streamed, each text or input in two halves. */
function stream(content: Block[], stop_reason = "end_turn"): string {
  const events: object[] = [{ type: "message_start", message: {} }];
  content.forEach((block, index) => {
    const { text, input, ...rest } = block;
    events.push({ type: "content_block_start", index, content_block: text === undefined ? { ...rest, ...(input !== undefined && { input: {} }) } : { ...rest, text: "" } });
    const whole = text ?? (input !== undefined ? JSON.stringify(input) : ""), half = whole.length >> 1;
    for (const part of [whole.slice(0, half), whole.slice(half)]) {
      events.push({ type: "content_block_delta", index, delta: text !== undefined ? { type: "text_delta", text: part } : { type: "input_json_delta", partial_json: part } });
    }
    events.push({ type: "content_block_stop", index });
  });
  events.push({ type: "message_delta", delta: { stop_reason } }, { type: "message_stop" });
  return events.map((event) => `event: x\ndata: ${JSON.stringify(event)}\n\n`).join("");
}
const says = (value: unknown) => new Response(stream([{ type: "text", text: JSON.stringify(value) }]));
function serve(...replies: Response[]) {
  const fetch = vi.fn(async (_url: string, _init: RequestInit) => replies.shift()!);
  vi.stubGlobal("fetch", fetch);
  return { fetch, body: (n: number) => JSON.parse(fetch.mock.calls[n][1].body as string) };
}
const long = "We agreed that the pilot starts in March with two hundred vans and I will send Elena the proposal on Friday morning before the board meets again.";

async function phone(...talks: [start: number, text: string][]) {
  const queue = await prepare(database());
  for (const [start, text] of talks) {
    await queue.db.runAsync("INSERT INTO clips(start,duration,transcript,said) VALUES (?,?,?,?)", start, 2 * MIN, text, JSON.stringify([[1000, 9000, text]]));
  }
  return queue;
}

test("a streamed reply is put back together, and one cut short is not taken for a whole one", () => {
  const whole = stream([{ type: "thinking", thinking: "", signature: "abc" }, { type: "text", text: "Hello “there”" }, { type: "tool_use", id: "t1", name: "search_lines", input: { query: "bread" } }], "tool_use");
  expect(assemble(whole)).toEqual({ stop_reason: "tool_use", content: [{ type: "thinking", thinking: "", signature: "abc" },
    { type: "text", text: "Hello “there”" }, { type: "tool_use", id: "t1", name: "search_lines", input: { query: "bread" } }] });
  expect(() => assemble(whole.slice(0, whole.indexOf("event: x\ndata: {\"type\":\"message_stop")))).toThrow(Failed);
  expect(() => assemble('data: {"type":"error","error":{"type":"overloaded_error"}}\n\n')).toThrow(Stopped);
});

test("the key goes only to Anthropic, and what goes wrong is put in words", async () => {
  const error = (status: number, message = "") => Response.json({ type: "error", error: { message } }, { status });
  const { fetch, body } = serve(says({ ok: 1 }), error(401), error(400, "Your credit balance is too low"), error(429), error(529), error(400, "Bad"), new Response(stream([], "refusal")));
  expect(await fill(claude, { system: "S", schema: { type: "object" } }, "Hello")).toEqual({ ok: 1 });
  expect(fetch.mock.calls[0][0]).toBe("https://api.anthropic.com/v1/messages");
  expect(fetch.mock.calls[0][1].headers).toMatchObject({ "x-api-key": "made-up" });
  expect(body(0)).toMatchObject({ model: "claude-opus-5-5", stream: true, fallbacks: "default", output_config: { effort: "medium", format: { type: "json_schema" } } });
  const again = () => send(claude, { system: "S", messages: [] });
  await expect(again()).rejects.toThrow("did not accept the key");
  await expect(again()).rejects.toThrow("no credit left");
  await expect(again()).rejects.toThrow(Stopped);
  await expect(again()).rejects.toThrow(Stopped);
  await expect(again()).rejects.toThrow(Failed);
  await expect(again()).rejects.toThrow(Declined);
});

test("the newest model of each line that can do the work", async () => {
  const can = { structured_outputs: { supported: true }, effort: { supported: true } };
  serve(Response.json({ data: [{ id: "a-2", display_name: "A 2", line: "a", lifecycle: "active", capabilities: can }, { id: "a-1", line: "a", lifecycle: "active", capabilities: can },
    { id: "b-1", line: "b", lifecycle: "deprecated", capabilities: can }, { id: "c-1", line: "c", lifecycle: "active", capabilities: { ...can, effort: { supported: false } } }, { id: "d-1" }] }));
  expect(await models("made-up", "a-1")).toEqual([{ id: "a-2", name: "A 2" }, { id: "d-1", name: "d-1" }, { id: "a-1", name: "a-1" }]);
});

test("a finished conversation gets a title, a summary and reminders, once", async () => {
  const local = await phone([noon, long]), now = noon + 2 * HOUR, updated = vi.fn();
  const { fetch, body } = serve(says({ title: " Pilot  plan ", summary: ["Two hundred vans.", "", "Starts in March."], reminders: [{ text: "Send Elena the proposal", line: 1 }, { text: "", line: 9 }] }));
  const run = () => writeUp({ local, linked: null, claude, active: () => true, updated, now });
  await run();
  await run();
  expect(fetch).toHaveBeenCalledOnce();
  expect(updated).toHaveBeenCalledOnce();
  expect(body(0).messages[0].content).toBe(`1. [12:00] Unknown: ${long}`);
  const [talk] = await talksOn(local, null, new Date(noon).setHours(0, 0, 0, 0));
  expect(talk).toMatchObject({ title: "Pilot plan", summary: "Two hundred vans. Starts in March.", told: true, reminders: [{ id: -1, text: "Send Elena the proposal", status: "suggested" }] });
  // It ticks, and is gone with the recording it came from.
  await local.library.settle(1, "done");
  expect(await heard(local, null)).toMatchObject([{ id: -1, status: "done", from: "Pilot plan", start: noon, line: { start: noon + 1000 } }]);
  await local.library.erase(talk.clips[0].id);
  expect(await heard(local, null)).toEqual([]);
  expect(await local.library.written(0, Infinity)).toEqual([]);
});

test("what is not over, too short, too old or the computer's to write is left alone", () => {
  const now = noon + 2 * HOUR;
  const talk = (start: number, text: string | null, more = {}) => group([{ id: 1, start, duration: 2 * MIN, title: "", transcript: text }], null, [], [])
    .map((each) => ({ ...each, ...more }))[0];
  expect(due(talk(noon, long), now, false)).toBe(true);
  expect(due(talk(now - 2 * MIN - GAP_MS + 1000, long), now, false)).toBe(false);
  expect(due(talk(noon, "Hello there."), now, false)).toBe(false);
  expect(due(talk(noon, long, { untold: 1 }), now, false)).toBe(false);
  expect(due(talk(noon, long), now, true)).toBe(false);
  expect(due(talk(noon, long), noon + 25 * HOUR, true)).toBe(true);
  expect(due(talk(noon, long, { id: 4, told: true }), noon + 25 * HOUR, true)).toBe(false);
  const note = { start: noon, end: noon + 2 * MIN, title: "", summary: [], tries: 2, reminders: [] };
  expect(due(talk(noon, long, { note }), now, false)).toBe(true);
  expect(due(talk(noon, long, { note: { ...note, tries: 3 } }), now, false)).toBe(false);
  // More of it came off the pendant since.
  expect(due(talk(noon, long, { note: { ...note, title: "Pilot", end: noon + 30_000 } }), now, false)).toBe(true);
});

test("a reply that is no use is counted, a lost connection is not, and neither loses an earlier title", async () => {
  const local = await phone([noon, long]), day = new Date(noon).setHours(0, 0, 0, 0);
  const [talk] = await talksOn(local, null, day);
  serve(says({ title: "" }), Response.json({}, { status: 500 }), new Response(stream([], "refusal")));
  await expect(writeTalk(local, claude, talk)).rejects.toThrow(Failed);
  expect((await talksOn(local, null, day))[0]).toMatchObject({ told: false, note: { tries: 1 } });
  await expect(writeTalk(local, claude, talk)).rejects.toThrow(Stopped);
  expect((await talksOn(local, null, day))[0].note!.tries).toBe(1);
  await expect(writeTalk(local, claude, talk)).rejects.toThrow(Declined);
  expect((await talksOn(local, null, day))[0].note!.tries).toBe(3);
});

test("a day that is over is recapped from its summaries, and again only if they change", async () => {
  const local = await phone([noon, long], [noon + HOUR, long]), day = new Date(noon).setHours(0, 0, 0, 0);
  for (const start of [noon, noon + HOUR]) await local.library.write({ start, end: start + 2 * MIN, title: "Pilot", summary: ["Vans."], tries: 1 }, []);
  const { fetch, body } = serve(says({ headline: "All about vans.", points: ["The pilot."] }));
  const run = (now: number) => writeUp({ local, linked: null, claude, active: () => true, updated: () => {}, now });
  await run(noon + 3 * HOUR);
  expect(fetch).not.toHaveBeenCalled();
  await run(noon + 24 * HOUR);
  await run(noon + 24 * HOUR);
  expect(fetch).toHaveBeenCalledOnce();
  expect(body(0).messages[0].content).toBe("Wednesday, December 30, 2026\n\n12:00, 2 min: Pilot\n- Vans.\n\n13:00, 2 min: Pilot\n- Vans.");
  expect(await local.library.recap(day)).toMatchObject({ headline: "All about vans.", points: ["The pilot."] });
});

test("a question is answered from this phone, and names its lines", async () => {
  const local = await phone([noon, long], [noon - 24 * HOUR, "Buy bread."]);
  const tool = (name: string, input: object, id: string) => ({ type: "tool_use", id, name, input });
  const { body } = serve(new Response(stream([tool("search_lines", { query: "Elena proposal", start_date: "2026-12-30" }, "t1"), tool("nothing", {}, "t2")], "tool_use")),
    new Response(stream([{ type: "text", text: "On **Friday** [L1]." }])));
  const steps: string[] = [];
  const { answer, lines } = await ask(local, null, claude, "When do I send it?", (step) => steps.push(step));
  expect(answer).toBe("On **Friday** [L1].");
  expect(lines).toMatchObject({ 1: { start: noon + 1000, text: long } });
  expect(steps).toEqual(["Searching for “Elena proposal”"]);
  const [, turn, results] = body(1).messages;
  expect(turn.content[0].input).toEqual({ query: "Elena proposal", start_date: "2026-12-30" });
  expect(results.content[0]).toMatchObject({ type: "tool_result", tool_use_id: "t1", content: expect.stringContaining(`[L1] 2026-12-30 12:00 Unknown (conversation 1 "`) });
  expect(results.content[1].content).toBe("There is no tool called nothing.");
});

test("the lookups check what they are given and find reminders", async () => {
  const local = await phone([noon, long], [noon - 24 * HOUR, "Buy bread."]);
  await local.library.write({ start: noon, end: noon + 2 * MIN, title: "Pilot", summary: [], tries: 1 }, [{ text: "Send the proposal", at: noon + 1000 }]);
  await local.library.add("Call Ana");
  const look = lookup(local, null), run = (name: string, input: unknown) => look.run(name, input, () => {});
  expect(await run("search_lines", { query: 5 })).toBe("Give at least one word to search for.");
  expect(await run("search_lines", { query: "bread", start_date: "yesterday" })).toMatch(/^Dates must look/);
  expect(await run("search_lines", { query: "bread", start_date: "2026-12-30" })).toMatch(/^No line/);
  expect(await run("read_conversation", { conversation_id: 1 })).toBe("There is no conversation 1.");
  expect(await run("list_conversations", {})).toMatch(/2 conversations:\nconversation \d \| 2026-12-29 12:00 to 12:02 \| 1 lines \| Buy bread\n.*Pilot$/s);
  expect(await run("read_conversation", { conversation_id: 1 })).toContain("[L1] 12:00 Unknown: ");
  const all = await run("list_reminders", {});
  expect(all).toMatch(/suggested \| 2026-12-30 12:00 \| Send the proposal \| conversation \d "Pilot" \| said in \[L\d\]/);
  expect(all).toContain("Call Ana | written down by the owner");
  expect(await run("list_reminders", { status: "to do" })).not.toContain("proposal");
});

test("Deepgram gets the audio with no training, and its lines keep their times", async () => {
  const { fetch } = serve(Response.json({ results: { utterances: [{ start: 3.2, end: 4, transcript: " Later. " }, { start: 0.5, end: 1.5, transcript: "First." }, { start: 9, end: 9, transcript: "" }] } }),
    Response.json({}, { status: 401 }), Response.json({}, { status: 400 }));
  expect(await listen("made-up", Uint8Array.of(1, 2))).toEqual([{ start: 500, end: 1500, text: "First." }, { start: 3200, end: 4000, text: "Later." }]);
  expect(fetch.mock.calls[0][0]).toMatch(/^https:\/\/api\.deepgram\.com\/v1\/listen\?.*mip_opt_out=true/);
  expect(fetch.mock.calls[0][1].headers).toEqual({ Authorization: "Token made-up", "Content-Type": "audio/ogg" });
  await expect(listen("made-up", Uint8Array.of(1))).rejects.toThrow(Stopped);
  await expect(listen("made-up", Uint8Array.of(1))).rejects.toThrow(Failed);
});
