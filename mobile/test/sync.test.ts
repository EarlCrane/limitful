import { expect, test } from "vitest";

import { Engine, type FreeWhen } from "../src/engine";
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
    now: () => clock, sleep: async (ms) => void (clock += ms),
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
