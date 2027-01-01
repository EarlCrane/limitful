import { expect, test } from "vitest";

import { Engine, type FreeWhen } from "../src/engine";
import { FakeComputer, FakePendant, FakeRadio, MemoryQueue, page } from "./fake";

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const sent = (pendant: FakePendant, wanted: number) => pendant.commands.filter(([field]) => field === wanted).map(([, value]) => value);
const held = (queue: MemoryQueue) => [...queue.rows.values()].map((row) => row.page.index);

/** A pendant with pages 100 to 139, writing 140, and a phone that leaves them there until the computer has them. */
function setup(freeWhen: FreeWhen = "computer") {
  const pendant = new FakePendant();
  pendant.pages = range(100, 139).map((index) => page(index));
  pendant.writing = 140;
  const radio = new FakeRadio(pendant);
  radio.holds = true;
  const queue = new MemoryQueue();
  const computer = new FakeComputer();
  computer.state = "unreachable";
  const engine = new Engine({
    radio, queue, computer, freeWhen: () => freeWhen, scanMs: 10, settleMs: 1,
    sync: { stallTimeoutMs: 60, statusTimeoutMs: 200, checkpointEveryPages: 10 },
  });
  return { pendant, radio, queue, computer, engine };
}

test("copied audio is erased, and what was recorded since is copied before it goes too", async () => {
  const { pendant, queue, engine } = setup();
  await engine.cycle();
  expect(engine.status).toMatchObject({ stored: 40, uncopied: 0, connected: true });
  pendant.record(3);
  await engine.check();
  expect(engine.status).toMatchObject({ stored: 43, uncopied: 3 });

  pendant.commands = [];
  await engine.erase(true);
  expect(pendant.pages).toEqual([]);
  expect(held(queue)).toEqual(range(100, 142));
  expect(sent(pendant, 7)).toEqual([139, 142]); // the second only after the last three were kept
  expect(sent(pendant, 10).concat(sent(pendant, 25))).toEqual([]); // no factory reset, no clear storage
  expect(pendant.commands.filter(([field]) => field === 8).at(-1)).toEqual([8, 0]); // back to recording
  expect(engine.status).toMatchObject({ stored: 0, uncopied: 0, erasing: false, connected: true, hoursFree: 80.6 });
});

test("asked to copy first, nothing is erased that could not be kept", async () => {
  const { pendant, queue, engine } = setup();
  await engine.cycle();
  pendant.record(3);
  queue.save = async () => { throw new Error("No space"); };
  await expect(engine.erase(true)).rejects.toThrow("No space");
  expect(pendant.pages.map((p) => p.index)).toEqual([140, 141, 142]);
  expect(engine.status.erasing).toBe(false);
});

test("a page lost in the air is counted, and stops an erase that promised to keep everything", async () => {
  const { pendant, engine } = setup();
  pendant.lose.add(120);
  await engine.cycle();
  expect(engine.status).toMatchObject({ stored: 40, uncopied: 1, missing: 1 });
  await expect(engine.erase(true)).rejects.toThrow("Not everything could be copied");
  expect(pendant.pages[0].index).toBe(120);
  pendant.lose.clear();
  await engine.erase(true);
  expect(pendant.pages).toEqual([]);
});

test("without copying, all of it goes, and none is copied", async () => {
  const { pendant, queue, engine } = setup();
  await engine.erase(false);
  expect(pendant.pages).toEqual([]);
  expect(queue.rows.size).toBe(0);
  expect(sent(pendant, 7)).toEqual([139]); // not the page still being written
  await engine.cycle();
  expect(engine.status).toMatchObject({ stored: 0, uncopied: 0 });
});

test("a long copy under way is cut short for an erase that does not want it, and loses nothing it kept", async () => {
  const { pendant, queue, engine } = setup();
  const seen: number[] = [];
  engine.subscribe(({ received }) => seen.push(received));
  const cycle = engine.cycle();
  await expect.poll(() => seen.some((n) => n > 0), { interval: 0 }).toBe(true);
  await Promise.all([engine.erase(false), cycle]);
  expect(pendant.pages).toEqual([]);
  expect(held(queue)).toEqual(range(100, 99 + queue.rows.size));
});

test("it is never called empty unless the pendant says so", async () => {
  const { pendant, radio, engine } = setup();
  await engine.cycle();
  pendant.stubborn = true;
  await expect(engine.erase(false)).rejects.toThrow("did not confirm");
  expect(engine.status).toMatchObject({ stored: 40, connected: true });
  pendant.stubborn = false;

  pendant.leavesOnErase = true;
  await expect(engine.erase(false)).rejects.toThrow("disconnected before it confirmed");
  expect(engine.status.connected).toBe(false);

  radio.near = false;
  await expect(engine.erase(false)).rejects.toThrow("out of reach, so nothing was erased");
});

test("what an earlier connection copied is not taken as copied on a new one", async () => {
  const { pendant, engine } = setup();
  await engine.cycle();
  pendant.pages = range(0, 9).map((index) => page(index)); // reset by its button, and counting from nothing
  pendant.writing = 10;
  await engine.check();
  expect(engine.status).toMatchObject({ stored: 10, uncopied: 10 });
});

test("a pendant that is paused stays paused", async () => {
  const { pendant, engine } = setup("phone");
  await engine.cycle();
  await engine.setRecording(false);
  pendant.pages = range(140, 149).map((index) => page(index));
  pendant.writing = 150;
  await engine.erase(false);
  expect(pendant.idle).toBe(true);
  expect(engine.status.pausedMs).not.toBeNull();
});
