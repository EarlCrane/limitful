import { expect, test, vi } from "vitest";
import { archive } from "../src/archive";
import { unpack, wavHeader } from "../src/audio";
import { Engine, pageId } from "../src/engine";
import { prepare } from "../src/queue";
import { database, sample, time } from "./db";
import { FakePendant, FakeRadio } from "./fake";

vi.mock("expo-sqlite", () => ({}));

test("Opus wrappers and 16 kHz mono WAV lengths", () => {
  const data = sample(1).data;
  expect(unpack(data)).toMatchObject({ duration: 20, timestamp: time + 20, uptime: 1 });
  expect(unpack(data.slice(0,-1)).packets).toHaveLength(0);
  const bytes = wavHeader(640);
  expect(bytes.byteLength).toBe(44);
  expect(new DataView(bytes.buffer).getUint32(40, true)).toBe(640);
  expect(new DataView(bytes.buffer).getUint32(4, true)).toBe(676);
});

test("legacy receipts, migration, retries and uploads preserve one playable copy", async () => {
  const db = database();
  await prepare(db);
  const a = sample(1), b = sample(2);
  await db.runAsync("INSERT INTO pages VALUES (?,1,1,0,?,?,NULL)", pageId(a), a.data, time);
  await db.runAsync("INSERT INTO pages VALUES (?,1,2,0,NULL,?,?)", pageId(b), time, time);
  const q = await prepare(db);
  await q.save([a,b,b]);
  expect(await q.pending(100)).toEqual([a]);
  await q.markUploaded([pageId(a)]);
  expect(await q.waiting()).toBe(0);
  const { library } = await prepare(db);
  const clips = await library.withWords([""], 100);
  expect(clips).toHaveLength(1);
  expect(clips[0].duration).toBe(40);
  expect(await library.audio(clips[0].id)).toEqual([{data:a.data}, {data:b.data}]);
  await library.transcribed(clips[0], [{ start: 0, end: 30, text: "Fresh bread" }]);
  expect(await library.withWords(["bread"])).toHaveLength(1);
  await q.save([sample(3), sample(4, time + 9000)]);
  expect(await library.withWords([""], 10)).toHaveLength(3);
});

test.each(["phone","computer"] as const)("unlinked phone honors %s release policy", async freeWhen => {
  const queue = await prepare(database());
  const pendant = new FakePendant();
  pendant.pages = [sample(1), sample(2)];
  const engine = new Engine({ radio: new FakeRadio(pendant), queue, freeWhen: () => freeWhen });
  await engine.cycle();
  expect(pendant.pages.length).toBe(freeWhen === "phone" ? 0 : 2);
  expect(await queue.waiting()).toBe(2);
  expect(await queue.library.next([], Infinity)).toMatchObject({ duration: 40 });
});

test("a failed library write rolls back the batch and never frees the pendant", async () => {
  const queue = await prepare(database());
  await queue.db.execAsync("CREATE TRIGGER full BEFORE INSERT ON clips BEGIN SELECT RAISE(ABORT,'full'); END");
  const pendant = new FakePendant();
  pendant.pages = [sample(1)];
  const engine = new Engine({ radio: new FakeRadio(pendant), queue, freeWhen: () => "phone" });
  await engine.cycle();
  expect(pendant.pages).toHaveLength(1);
  expect(await queue.waiting()).toBe(0);
  expect(engine.status.pendant).toBe("error");
});

test("archive reads offline, sends queued edits and isolates sessions", async () => {
  const { db } = await prepare(database());
  const linked = archive(db, "https://example.com", "abc");
  const replies = [
    [{id:1, text:"Bring bread", status:"accepted"}], [{day:"2026-11-01", lines:1, talks:0}],
    [{text:"Dentist"}], [], {recap:null}, [], {}, [{id:1, text:"Bring bread", status:"done"}], [],
  ];
  const fetch = vi.fn(async () => Response.json(replies.shift()));
  vi.stubGlobal("fetch",fetch);
  try {
    await linked.refresh(() => true);
    expect(await linked.days("dentist")).toHaveLength(1);
    await linked.toggle((await linked.reminders())[0]);
    expect((await linked.reminders())[0].status).toBe("done");
    expect(await archive(db,"https://example.com","xyz").reminders()).toEqual([]);
    await linked.refresh(() => true);
    expect(fetch).toHaveBeenCalledWith("https://example.com/api/reminders/1", expect.objectContaining({body:'{"status":"done"}'}));
    expect(await linked.days("")).toEqual([]);
  } finally { vi.unstubAllGlobals(); }
});

test("every day is listed at once and loads when opened, then reads offline", async () => {
  const { db } = await prepare(database());
  const linked = archive(db, "https://example.com", "abc");
  const all = Array.from({ length: 12 }, (_, i) => ({ day: `2026-11-${String(i + 1).padStart(2, "0")}`, lines: 1, talks: 0,
    headline: i ? null : "Dentist" }));
  let reachable = true;
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (!reachable) throw new Error("offline");
    return Response.json(url.endsWith("/api/days") ? all : url.includes("/api/day/") ? [{ text: url.slice(-10) }] : []);
  }));
  try {
    const listed = vi.fn();
    await linked.refresh(() => true, listed);
    expect(listed).toHaveBeenCalled();
    const days = await linked.days("");
    expect(days.map(d => d.day)).toEqual(all.map(d => d.day).reverse());
    expect(days.filter(d => !d.saved).map(d => d.day)).toEqual(["2026-11-02", "2026-11-01"]);
    expect((await linked.days("dentist")).map(d => d.day)).toEqual(["2026-11-01"]);
    expect((await linked.open("2026-11-01")).lines[0].text).toBe("2026-11-01");
    reachable = false;
    expect((await linked.open("2026-11-01")).lines[0].text).toBe("2026-11-01");
    await expect(linked.open("2026-11-02")).rejects.toThrow();
    expect((await linked.open("2030-01-01")).lines).toEqual([]);
    expect((await linked.days("")).map(d => d.day)).not.toContain("2030-01-01");
  } finally { vi.unstubAllGlobals(); }
});

test("a computer not yet heard from is out of reach, not empty", async () => {
  const { db } = await prepare(database());
  const linked = archive(db, "https://example.com", "abc");
  vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
  try {
    expect(await linked.listing()).toBeNull();
    await expect(linked.open("2026-11-01")).rejects.toThrow();
    expect(await linked.search("dentist")).toEqual({ hits: [], saved: true });
  } finally { vi.unstubAllGlobals(); }
});

test("restored pages are checked, never reuploaded and resume from a committed cursor", async () => {
  const q = await prepare(database());
  const linked = archive(q.db, "https://example.com", "abc");
  const page = sample(1);
  const data = Buffer.from(page.data).toString("base64");
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ after: 4, pages: [{...page, data, hash: "wrong"}] }))
    .mockResolvedValueOnce(Response.json({ after: 4, pages: [{...page, data, hash: pageId(page)}] }))
    .mockResolvedValueOnce(Response.json({ after: 4, pages: [] }));
  vi.stubGlobal("fetch", fetch);
  try {
    await expect(linked.restore(q.restore, () => true)).rejects.toThrow("Incomplete audio");
    expect(await q.library.next([], Infinity)).toBeNull();
    await linked.restore(q.restore, () => true);
    expect(fetch.mock.calls.map(c => c[0].split("=")[1])).toEqual(["0","0","4"]);
    expect(await q.waiting()).toBe(0);
    expect((await q.library.audio(1))[0].data).toEqual(page.data);
  } finally { vi.unstubAllGlobals(); }
});

test("removing a clip also removes queued bytes and prevents reimport", async () => {
  const q = await prepare(database());
  await q.save([sample(1)]);
  await q.library.erase(1);
  await q.save([sample(1)]);
  await q.restore([sample(1)]);
  expect(await q.waiting()).toBe(0);
  expect(await q.library.audio(1)).toEqual([]);
  expect(await q.library.withWords([""], 1)).toEqual([]);
});

test("a restart after upload still asks the computer to process its pages", async () => {
  const db = database();
  const q = await prepare(db);
  await q.save([sample(1)]);
  await q.markUploaded([pageId(sample(1))]);
  const queue = await prepare(db);
  const finish = vi.fn(async () => {});
  const computer = { finish, upload: vi.fn(), report: vi.fn() };
  const radio = new FakeRadio(new FakePendant());
  radio.near = false;
  await new Engine({ queue, radio, computer, freeWhen: () => "computer" }).cycle();
  expect(finish).toHaveBeenCalledOnce();
  expect(await queue.needsFinish!()).toBe(false);
});

test("local calendar counts conversations by day and searches across midnight", async () => {
  const { library, db } = await prepare(database());
  const day = new Date(2026, 2, 8).getTime();
  const next = new Date(2026, 2, 9).getTime();
  for (const start of [day - 1, day, next - 1, next]) {
    await db.runAsync("INSERT INTO clips(start,duration,title) VALUES (?,5000,'Sample')", start);
  }
  const dates = await library.dates();
  expect(dates.map(d => d.total)).toEqual([1, 2, 1]);
  expect(dates[1].duration).toBe(10000);
  expect((await library.day(day)).map(c => c.start)).toEqual([day, next - 1]);
  expect(await library.withWords(["sample", "nothing"])).toHaveLength(4);
  // Recordings a moment apart are one conversation; the day still counts all of their length.
  await db.runAsync("INSERT INTO clips(start,duration) VALUES (?,5000)", day + 5000);
  expect((await library.dates())[1]).toMatchObject({ total: 2, duration: 15000 });
});

test("the pendant, the computer and the person can all save at once", async () => {
  const q = await prepare(database());
  const pages = [0, 1, 2, 3].map(i => sample(i, time + i * 600000));
  await Promise.all([q.save(pages.slice(0, 2)), q.restore(pages.slice(2)), q.library.add("Call Ana"), q.note("Sync")]);
  expect(await q.library.withWords([""], 10)).toHaveLength(4);
  expect(await q.library.tasks()).toHaveLength(1);
  expect(await q.notes(10)).toHaveLength(1);
});

test("a save that fails does not hold up the next one", async () => {
  const q = await prepare(database());
  await q.db.execAsync("CREATE TRIGGER full BEFORE INSERT ON clips BEGIN SELECT RAISE(ABORT,'full'); END");
  const [failed, added] = await Promise.allSettled([q.save([sample(0)]), q.library.add("Call Ana")]);
  expect(failed.status).toBe("rejected");
  expect(added.status).toBe("fulfilled");
});

test("reminders from the first version are kept, and new ones say when they were made and done", async () => {
  const db = database();
  await db.execAsync("CREATE TABLE tasks (id INTEGER PRIMARY KEY, text TEXT NOT NULL, done INTEGER DEFAULT 0)");
  await db.runAsync("INSERT INTO tasks(text) VALUES ('Old one')");
  await prepare(db);
  const { library } = await prepare(db);
  await library.add("New one");
  expect(await library.tasks()).toMatchObject([{ text: "New one", made_ms: expect.any(Number), done_ms: null }, { text: "Old one", made_ms: null }]);
  await library.toggle(1);
  expect((await library.tasks())[1]).toMatchObject({ done: 1, done_ms: expect.any(Number) });
  await library.toggle(1);
  expect((await library.tasks())[1]).toMatchObject({ done: 0, done_ms: null });
});

test("deleting a recording takes its marks and waveform, and nothing else's", async () => {
  const q = await prepare(database());
  await q.save([sample(1), sample(2, time + 900000)]);
  const [late, early] = await q.library.withWords([""]);
  await q.library.mark(early.start + 5);
  await q.library.mark(late.start + 5);
  await q.library.keepPeaks(early.id, [0.123, 1]);
  expect(await q.library.peaks(early.id)).toEqual([0.12, 1]);
  await q.library.erase(early.id);
  expect(await q.library.peaks(early.id)).toBeNull();
  expect((await q.library.marks(0, Number.MAX_SAFE_INTEGER)).map((mark) => mark.at)).toEqual([late.start + 5]);
});

test("audio from a pause that had to wait is not kept, and never comes back", async () => {
  const q = await prepare(database());
  await q.skip([pageId(sample(1))]);
  await q.save([sample(1), sample(2)]);
  await q.restore([sample(1)]);
  expect(await q.uploaded([pageId(sample(1)), pageId(sample(2))])).toEqual([true, false]);
  expect(await q.waiting()).toBe(1);
});

test("starred moments are saved with their day, and listed from saved days offline", async () => {
  const { db } = await prepare(database());
  const linked = archive(db, "https://example.com", "abc");
  const stars = [{ id: 1, ts: 5, line: null, conversation: null, title: null, day: "2026-11-01", lines: [] }];
  let reachable = true, knows = true;
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (!reachable) throw new Error("offline");
    if (url.includes("/api/stars")) return knows ? Response.json(stars) : new Response("Not found", { status: 404 });
    return Response.json(url.includes("/api/day/") ? [{ text: "a" }] : []);
  }));
  try {
    expect((await linked.open("2026-11-01")).stars).toEqual(stars);
    expect(await linked.starred()).toEqual({ stars, saved: false });
    reachable = false;
    expect(await linked.starred()).toEqual({ stars, saved: true });
    reachable = true; knows = false; // a computer from before stars still has the day
    await expect(linked.starred()).rejects.toThrow("Not found");
    const day = await linked.open("2026-11-02");
    expect([day.lines.length, day.stars]).toEqual([1, []]);
  } finally { vi.unstubAllGlobals(); }
});

test("a day with a star and no words yet is not shown as empty", async () => {
  const { db } = await prepare(database());
  const linked = archive(db, "https://example.com", "abc");
  const stars = [{ id: 1, ts: 5, line: null, conversation: null, title: null, day: "2026-11-02", lines: [] }];
  vi.stubGlobal("fetch", vi.fn(async (url: string) => Response.json(
    url.endsWith("/api/days") ? [{ day: "2026-11-01", lines: 1, talks: 0 }] : url.includes("/api/stars") ? stars : [])));
  try {
    await linked.refresh(() => true);
    expect((await linked.open("2026-11-02")).stars).toEqual(stars);
    expect((await linked.day("2026-11-02"))?.stars).toEqual(stars);
  } finally { vi.unstubAllGlobals(); }
});

test("desktop search finds uncached text, falls back offline, and reports server errors", async () => {
  const { db } = await prepare(database());
  const linked = archive(db, "https://example.com", "abc");
  const line = { start: 10, end: 15, text: "test phrase" };
  const hit = { ...line, day: "2026-11-02" };
  let mode = "live";
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (mode === "offline") throw new Error("offline");
    if (mode === "error") return new Response("Desktop error", { status: 500 });
    if (url.includes("/api/search?")) return Response.json([hit]);
    return Response.json(url.includes("/api/day/") ? [line] : []);
  }));
  try {
    expect(await linked.day(hit.day)).toBeNull();
    expect(await linked.search(line.text)).toEqual({ saved: false, hits: [hit] });
    await linked.open(hit.day);
    mode = "offline";
    expect(await linked.search(line.text)).toEqual({ saved: true, hits: [hit] });
    mode = "error";
    await expect(linked.search(line.text)).rejects.toThrow("Desktop error");
  } finally { vi.unstubAllGlobals(); }
});
