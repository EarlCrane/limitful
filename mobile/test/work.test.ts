import { beforeEach, expect, test, vi } from "vitest";
import type { Spoken } from "../src/library";
import { prepare } from "../src/queue";
import { database } from "./db";

const phone = vi.hoisted(() => ({ state: "active", change: (_: string) => {}, installed: true, charging: false, hear: (_: number): Promise<Spoken[] | null> => Promise.resolve([]), stop: () => {} }));
let queue: Awaited<ReturnType<typeof prepare>>;
vi.mock("expo-sqlite", () => ({}));
vi.mock("react-native", () => ({ Platform: { OS: "ios" }, AppState: { get currentState() { return phone.state; }, addEventListener: (_: string, change: (_: string) => void) => { phone.change = change; } } }));
vi.mock("../modules/background-sync", () => ({ hold() {}, release() {}, charging: () => phone.charging }));
vi.mock("../modules/charging", () => ({ given: () => false, schedule() {}, cancel() {}, whenCharging() {} }));
vi.mock("../src/queue", async (real) => ({ ...await real<object>(), openQueue: async () => queue }));
vi.mock("../src/media", () => ({ installed: () => phone.installed, install: vi.fn(async () => { phone.installed = true; }), oggOf: async () => new Uint8Array(1),
  listenHere: async () => ({ hear: (id: number) => phone.hear(id), stop: () => phone.stop(), close: async () => {} }) }));

const { configure, onWork, retry, work } = await import("../src/work");
const { install } = await import("../src/media");
let state: { doing: string; speech: string | null; changes: number };
onWork((next) => { state = next; });
const here = { speech: true, hears: "phone" as const, deepgramKey: null, claudeKey: null, claudeModel: "", address: "", token: null };
const told = async () => (await queue.library.withWords([""])).filter((clip) => clip.transcript !== null).length;

beforeEach(async () => {
  await configure(null);
  queue = await prepare(database());
  for (const start of [1e12, 1e12 + 1e7, 1e12 + 2e7]) await queue.db.runAsync("INSERT INTO clips(start,duration) VALUES (?,120000)", start);
  Object.assign(phone, { state: "active", installed: true, charging: false, stop: () => {}, hear: async () => [{ start: 0, end: 900, text: "Hello" }] });
});

test("on this phone: fetches the model, then turns every recording into text", async () => {
  phone.installed = false;
  configure(here);
  await vi.waitFor(async () => expect(await told()).toBe(3));
  await work();
  expect(install).toHaveBeenCalledOnce();
  expect(state).toMatchObject({ doing: "", speech: null });
});

test("off screen, this phone's processor is used only on the charger", async () => {
  phone.state = "background";
  await configure(here);
  await work();
  expect(await told()).toBe(0);
  phone.charging = true;
  await work();
  expect(await told()).toBe(3);
});

test("leaving the screen or changing the settings stops it at once, and what was under way is not kept", async () => {
  let end = (_: Spoken[] | null) => {};
  phone.hear = () => new Promise((done) => { end = done; });
  phone.stop = () => end(null);
  configure(here);
  await vi.waitFor(() => expect(state.doing).toBe("hearing"));
  phone.state = "background";
  phone.change("background");
  await work();
  phone.state = "active";
  work();
  await vi.waitFor(() => expect(state.doing).toBe("hearing"));
  await configure(null);
  expect(await told()).toBe(0);
  expect(state).toMatchObject({ doing: "", speech: null });
});

test("a recording that cannot be read does not hold up the rest", async () => {
  phone.hear = async (id) => { if (id === 2) throw new Error("damaged"); return []; };
  configure(here);
  await vi.waitFor(async () => expect(await told()).toBe(2));
  await work();
  expect(state.speech).toBeNull();
});

test("a refused key is said once, waits, and clears when it works", async () => {
  const fetch = vi.fn(async () => Response.json({}, { status: 401 }));
  vi.stubGlobal("fetch", fetch);
  await configure({ ...here, hears: "deepgram", deepgramKey: "made-up" });
  await work();
  expect(state.speech).toMatch(/did not accept the key/);
  await work();
  expect(fetch).toHaveBeenCalledOnce();
  fetch.mockImplementation(async () => Response.json({ results: { utterances: [] } }));
  retry();
  await vi.waitFor(() => expect(state).toMatchObject({ doing: "", speech: null }));
  expect(await told()).toBe(3);
  vi.unstubAllGlobals();
});
