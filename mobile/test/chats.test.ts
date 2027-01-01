import { afterEach, expect, test, vi } from "vitest";
import { archive } from "../src/archive";
import { answerIn, chats, computerCan } from "../src/chats";
import { prepare } from "../src/queue";
import { askComputer } from "../src/server";
import { database } from "./db";

vi.mock("expo-sqlite", () => ({}));
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

const claude = { key: "made-up", model: "claude-opus-5-5" };
const noon = new Date(2026, 11, 30, 12).getTime();

/** What Claude streams back for a plain answer. */
const says = (text: string) => new Response([{ type: "content_block_start", index: 0, content_block: { type: "text", text } },
  { type: "message_delta", delta: { stop_reason: "end_turn" } }, { type: "message_stop" }].map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""));
/** A computer that sends these bytes, a piece at a time. With `quiet` it then says nothing more. */
function streams(pieces: Uint8Array[], signal?: AbortSignal | null, quiet = false) {
  return new Response(new ReadableStream({ start(out) {
    for (const piece of pieces) out.enqueue(piece);
    if (!quiet) out.close();
    signal?.addEventListener("abort", () => { try { out.error(new Error("aborted")); } catch { /* closed */ } });
  } }));
}
const lines = (...items: object[]) => new TextEncoder().encode(items.map((item) => JSON.stringify(item) + "\n").join(""));
const never = (signal?: AbortSignal | null) => new Promise<Response>((_, fail) => signal?.addEventListener("abort", () => fail(new Error("aborted"))));

function net(answer: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const fetch = vi.fn(async (url: string, init: RequestInit) => url.endsWith("/api/status") ? Response.json({ running: false }) : answer(url, init));
  vi.stubGlobal("fetch", fetch);
  return (n: number) => { const sent = fetch.mock.calls.filter(([url]) => !url.endsWith("/api/status"))[n][1]; return JSON.parse(sent.body as string); };
}

test("a follow-up is read with what came before it, without the old numbers of lines", async () => {
  const local = await prepare(database());
  const body = net((() => { const all = ["On **Friday** [L1].", "To Elena."]; return () => says(all.shift()!); })());
  const chat = await answerIn(local, null, claude, { chat: null, question: "When do I send it?", by: "phone" });
  expect(await answerIn(local, null, claude, { chat, question: "To whom?", by: "phone" })).toBe(chat);
  expect(body(1).messages).toEqual([{ role: "user", content: "When do I send it?" }, { role: "assistant", content: "On **Friday**." }, { role: "user", content: "To whom?" }]);
  expect(await chats(local.db).list()).toMatchObject([{ id: chat, title: "When do I send it?", total: 2 }]);
  expect((await chats(local.db).turns(chat)).map((turn) => [turn.answer, turn.by])).toEqual([["On **Friday** [L1].", "phone"], ["To Elena.", "phone"]]);
  await chats(local.db).remove(chat);
  expect(await chats(local.db).list()).toEqual([]);
  expect(await chats(local.db).turns(chat)).toEqual([]);
});

test("the computer follows on only from a chat it has read, whole", async () => {
  const local = await prepare(database()), linked = archive(local.db, "http://mac", "token");
  const body = net((url, init) => url.startsWith("https://api.anthropic.com") ? says("Yes.") : streams([lines({ answer: "At four.", lines: {}, chat: 7 })], init.signal));
  const chat = await answerIn(local, linked, null, { chat: null, question: "When?", by: "computer" });
  await answerIn(local, linked, null, { chat, question: "Where?", by: "computer" });
  expect([body(0), body(1)]).toEqual([{ question: "When?", chat: null }, { question: "Where?", chat: 7 }]);
  // Linked afresh, perhaps to another computer, 7 may be somebody else's.
  expect(await computerCan(local, archive(local.db, "http://mac", "other"), chat)).toBe(false);
  await answerIn(local, linked, claude, { chat, question: "Sure?", by: "phone" });
  expect(body(2).messages).toHaveLength(5);
  expect(await computerCan(local, linked, chat)).toBe(false);
  await expect(answerIn(local, linked, null, { chat, question: "And?", by: "computer" })).rejects.toThrow("Start a new one");
  expect(await computerCan(local, linked, null)).toBe(true);
});

test("nothing is kept of a question that was stopped", async () => {
  const local = await prepare(database()), stop = new AbortController();
  net((_, init) => never(init.signal));
  const asked = answerIn(local, null, claude, { chat: null, question: "When?", by: "phone", signal: stop.signal });
  setTimeout(() => stop.abort(), 5);
  await expect(asked).rejects.toThrow();
  expect(await chats(local.db).list()).toEqual([]);
});

test("deleting a recording takes the answers that came from it, and a chat left empty", async () => {
  const local = await prepare(database()), kept = chats(local.db);
  await local.db.runAsync("INSERT INTO clips(start,duration) VALUES (?,?)", noon, 60_000);
  const turn = (at: number) => ({ question: "Q", answer: "A [L1]", lines: { 1: { start: at, text: "Hello" } }, by: "phone" as const, at: noon });
  const one = await kept.keep(null, turn(noon + 1000), null, null);
  const two = await kept.keep(null, turn(noon + 1000), null, null);
  await kept.keep(two, turn(noon + 90_000), null, null);
  await local.library.erase(1);
  expect((await kept.list()).map(({ id, total }) => [id, total])).toEqual([[two, 1]]);
  expect(await kept.turns(one)).toEqual([]);
  await local.library.eraseAll();
  expect(await kept.list()).toEqual([]);
});

test("the computer says what it is doing as it goes, however its reply is cut up", async () => {
  const all = lines({ step: "Searching for “café”" }, { text: "At" }, { text: null }, { answer: "At four.", lines: {}, chat: 3 });
  net((_, init) => streams(Array.from(all, (byte) => Uint8Array.of(byte)), init.signal));
  const steps: string[] = [];
  expect(await askComputer("http://mac", "t", "When?", { step: (what) => steps.push(what) })).toEqual({ answer: "At four.", lines: {}, chat: 3 });
  expect(steps).toEqual(["Reaching your computer", "Your computer is on it", "Searching for “café”", "Writing the answer"]);
});

test("a computer that is not there, goes quiet or refuses never leaves the question hanging", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", vi.fn((_: string, init: RequestInit) => never(init.signal)));
  const away = expect(askComputer("http://mac", "t", "When?")).rejects.toThrow("Could not reach your computer");
  await vi.advanceTimersByTimeAsync(10_000);
  await away;
  // It takes the question, begins to reply, and falls asleep.
  net((_, init) => streams([lines({ step: "Looking" })], init.signal, true));
  const asleep = expect(askComputer("http://mac", "t", "When?")).rejects.toThrow("stopped answering");
  await vi.advanceTimersByTimeAsync(121_000);
  await asleep;
  net(() => new Response("Ask needs a model.", { status: 400 }));
  await expect(askComputer("http://mac", "t", "When?")).rejects.toThrow("Ask needs a model.");
  net((_, init) => streams([lines({ error: "Anthropic rate limit reached" })], init.signal));
  await expect(askComputer("http://mac", "t", "When?")).rejects.toThrow("rate limit");
  vi.stubGlobal("fetch", vi.fn(async () => new Response("Sign in first.", { status: 401 })));
  await expect(askComputer("http://mac", "t", "When?")).rejects.toThrow("Link the web app again");
});
