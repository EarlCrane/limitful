import { expect, test } from "vitest";

import { type Control, Engine, type FreeWhen, NO_CONTROL } from "../src/engine";
import { Pendant } from "../src/pendant/sync";
import { FakeComputer, FakePendant, FakeRadio, MemoryQueue, page } from "./fake";

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const fast = { stallTimeoutMs: 60, statusTimeoutMs: 200, checkpointEveryPages: 10 };
const acks = (pendant: FakePendant) => pendant.commands.filter(([field]) => field === 7).map(([, upTo]) => upTo);

function setup(freeWhen: FreeWhen = "computer", pages = range(100, 139)) {
  const pendant = new FakePendant();
  pendant.pages = pages.map((index) => page(index));
  const radio = new FakeRadio(pendant);
  const queue = new MemoryQueue();
  const computer = new FakeComputer();
  let clock = 1_800_000_000_000;
  const engine = new Engine({
    radio, queue, computer, freeWhen: () => freeWhen, sync: fast, scanMs: 10, pairingMs: 5000,
    settleMs: 1, now: () => clock, sleep: async (ms) => void (clock += ms),
  });
  return { pendant, radio, queue, computer, engine, tick: (ms: number) => (clock += ms) };
}

test("pages are saved before the pendant is told it may delete them", async () => {
  const pendant = new FakePendant();
  pendant.pages = range(1, 30).map((index) => page(index));
  const saved: number[] = [];
  const events: string[] = [];
  const result = await new Pendant(pendant).sync({
    ...fast,
    keep: async (pages) => {
      saved.push(...pages.map((p) => p.index));
      events.push(`keep ${pages.at(-1)!.index}`);
    },
    canFree: async (pages) => {
      expect(pages.every((p) => saved.includes(p.index))).toBe(true);
      events.push(`free ${pages.at(-1)!.index}`);
      return pages.map(() => true);
    },
  });
  expect(result).toMatchObject({ reason: "caught_up", pagesReceived: 30, ackedUpTo: 30 });
  expect(saved).toEqual(range(1, 30));
  expect(events.slice(0, 4)).toEqual(["keep 10", "free 10", "keep 20", "free 20"]);
  expect(acks(pendant)).toEqual([10, 20, 30]);
  expect(pendant.commands.at(-1)).toEqual([8, 0]); // handed back to recording
  expect(pendant.pages).toEqual([]);
});

test("nothing is freed past a page that went missing", async () => {
  const pendant = new FakePendant();
  pendant.pages = range(1, 30).map((index) => page(index));
  pendant.lose.add(14);
  const result = await new Pendant(pendant).sync({ ...fast, keep: async () => {}, canFree: async (pages) => pages.map(() => true) });
  expect(result.pagesReceived).toBe(29);
  expect(result.ackedUpTo).toBe(13);
  expect(pendant.pages.map((p) => p.index)).toEqual(range(14, 30));
});

test("an empty pendant is left alone", async () => {
  const pendant = new FakePendant();
  const result = await new Pendant(pendant).sync({ ...fast, keep: async () => {}, canFree: async () => [] });
  expect(result.reason).toBe("empty");
  expect(pendant.commands.map(([field]) => field)).toEqual([21]);
});

test("with the computer in reach, audio goes straight through and the pendant is emptied", async () => {
  const { pendant, computer, queue, engine } = setup();
  await engine.cycle();
  expect(pendant.clockMs).toBe(1_800_000_000_000);
  expect(computer.has).toEqual(range(100, 139));
  expect(computer.finished).toBe(1);
  expect(pendant.pages).toEqual([]);
  expect(await queue.waiting()).toBe(0);
  expect(engine.status).toMatchObject({ pendant: "idle", computer: "ok", waiting: 0, battery: 81, received: 40, total: 40 });
  // The computer is told how the pendant was left: emptied, so the 40 pages count as room again.
  expect(computer.readings).toEqual([{ battery: 81, pages: 0, freePages: 100_040, totalPages: 200_000 }]);
});

test("a reading taken away from the computer is passed on when it is back in reach", async () => {
  const { pendant, radio, computer, engine, tick } = setup();
  computer.state = "unreachable";
  await engine.cycle();
  expect(computer.readings).toEqual([]);
  computer.state = "ok";
  radio.near = false;
  tick(5 * 60_000);
  await engine.cycle();
  expect(computer.readings).toEqual([{ battery: 81, pages: 40, freePages: 100_000, totalPages: 200_000 }]);
  expect(pendant.pages.length).toBe(40);
});

test("away from the computer, audio waits on the phone and stays on the pendant too", async () => {
  const { pendant, computer, queue, engine, tick } = setup();
  computer.state = "unreachable";
  await engine.cycle();
  expect(acks(pendant)).toEqual([]);
  expect(pendant.pages.length).toBe(40);
  expect(await queue.waiting()).toBe(40);
  expect(engine.status).toMatchObject({ pendant: "idle", computer: "unreachable", waiting: 40 });

  // Home again. The pendant sends the same pages; they are recognised, passed on once, then freed.
  computer.state = "ok";
  pendant.again();
  tick(5 * 60_000);
  await engine.cycle();
  expect(computer.has).toEqual(range(100, 139));
  expect(pendant.pages).toEqual([]);
  expect(await queue.waiting()).toBe(0);
  expect(computer.finished).toBe(1);
});

test("told to free the pendant early, the phone does, and still delivers later", async () => {
  const { pendant, computer, queue, engine, radio } = setup("phone");
  computer.state = "unreachable";
  await engine.cycle();
  expect(pendant.pages).toEqual([]);
  expect(await queue.waiting()).toBe(40);
  computer.state = "ok";
  radio.near = false;
  await engine.cycle();
  expect(computer.has).toEqual(range(100, 139));
  expect(engine.status).toMatchObject({ pendant: "away", computer: "ok", waiting: 0 });
});

test("a dropped link keeps what arrived, and the next pass finishes the job", async () => {
  const { pendant, computer, engine } = setup();
  pendant.dropAfter = 17;
  await engine.cycle();
  expect(computer.has).toEqual(range(100, 116));
  expect(pendant.pages.length).toBeGreaterThan(22); // only whole checkpoints were freed
  pendant.again();
  await engine.cycle();
  expect([...new Set(computer.has)].sort((a, b) => a - b)).toEqual(range(100, 139));
  expect(computer.has.length).toBe(40); // nothing sent twice
  expect(pendant.pages).toEqual([]);
});

test("a pendant paired with something else is reported, not retried for ever", async () => {
  const { pendant, radio, engine } = setup();
  pendant.paired = false;
  await engine.cycle();
  expect(engine.status.pendant).toBe("error");
  expect(engine.status.problem).toMatch(/still paired/);
  expect(radio.opened).toBeGreaterThan(1);
  expect(pendant.pages.length).toBe(40);
});

test("being signed out of the computer is told apart from not reaching it", async () => {
  const { computer, engine, queue } = setup();
  computer.state = "signed_out";
  await engine.cycle();
  expect(engine.status.computer).toBe("signed_out");
  expect(await queue.waiting()).toBe(40);
});

test("two calls at once share one pass", async () => {
  const { radio, engine } = setup();
  await Promise.all([engine.cycle(), engine.cycle()]);
  expect(radio.opened).toBe(1);
});

test("a connection that can be held is left open after a good sync, and closed after a dropped one", async () => {
  const { pendant, engine, radio } = setup();
  radio.holds = true;
  await engine.cycle();
  expect([radio.rested, radio.closed]).toEqual([1, 0]);
  expect(pendant.up).toBe(true);

  pendant.pages = range(200, 239).map((index) => page(index));
  pendant.again();
  pendant.dropAfter = 10;
  await engine.cycle();
  expect([radio.rested, radio.closed]).toEqual([1, 1]);
});

test("something other than a page, said mid-download, does not end the download", async () => {
  const { pendant, computer, engine } = setup();
  pendant.chatter = new Set([100, 120]); // the first arrives while the download is waiting for a page
  await engine.cycle();
  expect(computer.has).toEqual(range(100, 139));
  expect(engine.status).toMatchObject({ ended: "caught_up", left: 0 });
});

test("the newest page, still being written, is not waited for long", async () => {
  const { pendant, computer, engine } = setup();
  pendant.lose = new Set([139]); // the pendant counts it but does not send it yet
  await engine.cycle();
  expect(computer.has).toEqual(range(100, 138));
  expect(engine.status).toMatchObject({ pendant: "idle", ended: "caught_up", left: 0 });
});

test("asked to, the pendant says when it hears something between syncs, and not during one", async () => {
  const pendant = new FakePendant();
  pendant.pages = range(100, 119).map((index) => page(index));
  const radio = new FakeRadio(pendant);
  radio.holds = true;
  let heard = 0;
  let live = true;
  const engine = new Engine({
    radio, queue: new MemoryQueue(), computer: new FakeComputer(), freeWhen: () => "computer", sync: fast,
    scanMs: 10, live: () => live, onHeard: () => (heard += 1),
  });
  await engine.cycle();
  expect(pendant.live).toBe(true);
  pendant.hear();
  expect(heard).toBeGreaterThan(0);
  const before = heard;

  // Switched off: the next sync leaves the pendant quiet.
  live = false;
  await engine.cycle();
  expect(pendant.live).toBe(false);
  pendant.hear();
  expect(heard).toBe(before);
});

test("a missing first page blocks release even if every later page arrived", async () => {
  const { pendant, engine } = setup("phone");
  pendant.lose.add(100);
  await engine.cycle();
  expect(acks(pendant)).toEqual([]);
  expect(pendant.pages.length).toBe(40);
});

test("cleanup cannot acknowledge a checkpoint that failed to commit", async () => {
  const { pendant, queue, engine } = setup("phone");
  queue.save = async () => { throw new Error("No space"); };
  await engine.cycle();
  expect(acks(pendant)).toEqual([]);
  expect(pendant.commands.at(-1)).toEqual([8, 0]);
  expect(engine.status.problem).toBe("No space");
});

const told = (pendant: FakePendant) => pendant.commands.map(([field]) => field).filter((field) => field === 17 || field === 18);
const LATER = 10 * 60_000; // after everything the pretend pendant has stored was recorded

test("pause stops the pendant itself, resume starts it, and both wait for it to say so", async () => {
  const { pendant, engine, tick } = setup();
  tick(LATER);
  const seen: unknown[] = [];
  engine.subscribe(({ changing, pausedMs }) => seen.push(changing ?? (pausedMs !== null)));
  await engine.setRecording(false);
  expect(pendant.idle).toBe(true);
  expect(engine.status).toMatchObject({ changing: null, pauseProblem: null, pausedMs: 1_800_000_000_000 + LATER });
  expect(seen.filter((each, i) => each !== seen[i - 1])).toEqual([false, "pausing", true]);
  expect(told(pendant)).toEqual([18]);

  await engine.cycle(); // syncing does not end a pause
  expect(engine.status.pausedMs).not.toBeNull();

  await engine.setRecording(true);
  expect(pendant.idle).toBe(false);
  expect(engine.status).toMatchObject({ changing: null, pauseProblem: null, pausedMs: null });
});

test("a pendant that is away or does not obey is never shown as paused", async () => {
  const { pendant, radio, engine } = setup();
  radio.near = false;
  await engine.setRecording(false);
  expect(engine.status).toMatchObject({ pausedMs: null, changing: null, wish: "pause", connected: false, pauseProblem: null });
  await engine.cancel(); // taken back before the pendant ever heard of it
  radio.near = true;
  await engine.cycle();
  expect(told(pendant)).toEqual([]);

  pendant.deaf = true;
  await engine.setRecording(false);
  expect(engine.status).toMatchObject({ pausedMs: null, changing: null });
  expect(engine.status.pauseProblem).toMatch(/may still be recording/);
});

test("the pendant turned back on by its button ends the pause", async () => {
  const { pendant, radio, engine, tick } = setup();
  radio.holds = true;
  tick(LATER);
  await engine.setRecording(false);
  pendant.hold(); // while connected: it says so at once
  expect(engine.status.pausedMs).toBeNull();

  await engine.setRecording(false);
  expect(engine.status.pausedMs).not.toBeNull();
  // Out of reach, then found quiet, but with audio from after the pause.
  pendant.pages = [page(1000)];
  await engine.cycle();
  expect(engine.status.pausedMs).toBeNull();
});

test("a stop that woke the pendant instead is put right", async () => {
  const { pendant, engine, tick } = setup();
  tick(LATER);
  pendant.toggles = pendant.idle = true; // already switched off with its button
  await engine.setRecording(false);
  expect(pendant.idle).toBe(true);
  expect(told(pendant)).toEqual([18, 18]);
  expect(engine.status.pausedMs).not.toBeNull();
});

test("a pause in the middle of a download takes effect at once and loses nothing", async () => {
  const { pendant, computer, engine, tick } = setup();
  tick(LATER);
  let asked: Promise<void> | null = null;
  engine.subscribe(({ received }) => { if (received === 5) asked ??= engine.setRecording(false); });
  await engine.cycle();
  await asked;
  expect(engine.status.pausedMs).not.toBeNull();
  expect(pendant.idle).toBe(true);
  expect(computer.has).toEqual(range(100, 139));
});

test("a pause outlives the app being closed, and is kept only while it lasts", async () => {
  const pendant = new FakePendant();
  pendant.idle = true;
  const kept: (number | null)[] = [];
  const engine = new Engine({
    radio: new FakeRadio(pendant), queue: new MemoryQueue(), freeWhen: () => "computer", sync: fast, scanMs: 10, settleMs: 1,
    control: { ...NO_CONTROL, pausedMs: 1_800_000_000_000 }, onControl: ({ pausedMs }) => kept.push(pausedMs),
  });
  await engine.cycle();
  expect(engine.status.pausedMs).toBe(1_800_000_000_000);
  await engine.setRecording(true);
  expect(kept.at(-1)).toBeNull();
});

test("a pause that had to wait is made when the pendant is back, and what it recorded meanwhile is deleted", async () => {
  const { pendant, radio, queue, computer, engine, tick } = setup("computer", range(100, 139));
  tick(120 * 1450 + 500); // page 120 is being recorded now
  radio.near = false;
  await engine.setRecording(false);
  expect(engine.status.wish).toBe("pause");
  tick(60_000);
  radio.near = true;
  await engine.cycle();
  expect(pendant.idle).toBe(true);
  expect(engine.status).toMatchObject({ wish: null, pauseProblem: null });
  expect(engine.status.pausedMs).not.toBeNull();
  // Recorded before the pause: kept and sent. After it: on neither, and gone from the pendant.
  expect(computer.has).toEqual(range(100, 120));
  expect([...queue.rows.values()].map((row) => row.page.index)).toEqual(range(100, 120));
  expect(pendant.pages).toEqual([]);
});

test("a pause that waited most of a day is dropped, and nothing is deleted", async () => {
  const { pendant, radio, computer, engine, tick } = setup();
  tick(100 * 1450);
  radio.near = false;
  await engine.setRecording(false);
  tick(13 * 3_600_000);
  radio.near = true;
  await engine.cycle();
  expect(pendant.idle).toBe(false);
  expect(engine.status).toMatchObject({ wish: null, pausedMs: null });
  expect(engine.status.pauseProblem).toMatch(/is kept/);
  expect(computer.has).toEqual(range(100, 139));
});

test("a pause ends by itself at the first sync after its time", async () => {
  const { pendant, engine, tick } = setup();
  tick(LATER);
  await engine.setRecording(false);
  engine.setResumeAt(1_800_000_000_000 + LATER + 3_600_000);
  tick(3_000_000);
  await engine.cycle();
  expect(pendant.idle).toBe(true);
  tick(700_000);
  await engine.cycle();
  expect(pendant.idle).toBe(false);
  expect(engine.status).toMatchObject({ pausedMs: null, resumeAtMs: null });
});

test("a timed pause that went by out of reach leaves the pendant recording, without the paused stretch", async () => {
  const { pendant, radio, computer, engine, tick } = setup("computer", range(100, 139));
  tick(110 * 1450);
  radio.near = false;
  const paused = engine.setRecording(false);
  engine.setResumeAt(1_800_000_000_000 + 130 * 1450);
  await paused;
  tick(3_600_000);
  radio.near = true;
  await engine.cycle();
  expect(told(pendant)).toEqual([]);
  expect(engine.status).toMatchObject({ wish: null, pausedMs: null, resumeAtMs: null });
  expect(computer.has).toEqual([...range(100, 109), ...range(130, 139)]);
});

test("what is to be left out is remembered until the pendant has given up all it had", async () => {
  const { pendant, radio, engine, tick } = setup();
  const kept: Control[] = [];
  const again = new Engine({ ...(engine as any).options, onControl: (control: Control) => kept.push(control) });
  tick(110 * 1450);
  radio.near = false;
  await again.setRecording(false);
  tick(60_000);
  radio.near = true;
  pendant.dropAfter = 5;
  await again.cycle();
  expect(kept.at(-1)!.skips).toHaveLength(1);
  pendant.again();
  await again.cycle();
  expect(kept.at(-1)!.skips).toHaveLength(0);
});

test("whether the pendant is connected is known at every moment", async () => {
  const { pendant, radio, engine } = setup();
  radio.holds = true;
  expect(engine.status).toMatchObject({ connected: false, tried: false });
  await engine.cycle();
  expect(engine.status).toMatchObject({ connected: true, tried: true });
  engine.dropped(); // a warning that turned out to be about an earlier connection
  expect(engine.status.connected).toBe(true);
  pendant.up = false;
  engine.dropped();
  expect(engine.status.connected).toBe(false);
  radio.near = false;
  await engine.cycle();
  expect(engine.status).toMatchObject({ connected: false, pendant: "away" });
});

test("a pause just made can be taken back, and the light is set while connected", async () => {
  const { pendant, radio, engine, tick } = setup();
  radio.holds = true;
  tick(LATER);
  await expect(engine.light(40)).rejects.toThrow("not connected");
  await engine.cycle();
  await engine.light(40);
  expect(pendant.commands.at(-1)).toEqual([26, 40]);
  const pausing = engine.setRecording(false);
  await engine.cancel();
  await pausing;
  expect(pendant.idle).toBe(false);
  expect(engine.status).toMatchObject({ pausedMs: null, changing: null });
});

test("pairing connects and copies nothing", async () => {
  const { pendant, radio, queue, engine } = setup();
  radio.holds = true;
  await engine.meet();
  expect(pendant.clockMs).not.toBeNull();
  expect(queue.rows.size).toBe(0);
  radio.near = false;
  await expect(engine.meet()).rejects.toThrow("out of reach");
});
