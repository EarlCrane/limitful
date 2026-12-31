import { strFromU8, unzipSync } from "fflate";
import { expect, test, vi } from "vitest";

import { bundle, names } from "../src/bundle";
import { addDemo, removeDemo } from "../src/demo";
import { oggOpus } from "../src/ogg";
import { concat } from "../src/pendant/protocol";
import { fromHex, toHex } from "../src/pendant/bytes";
import { prepare } from "../src/queue";
import { megabytes, monthName } from "../src/words";
import { database, sample, time } from "./db";
import vectors from "./vectors.json";

vi.mock("expo-sqlite", () => ({}));

async function unzipped(queue: Awaited<ReturnType<typeof prepare>>, month: string) {
  const chunks: Uint8Array[] = [];
  const { problems } = await bundle({
    clips: await queue.library.inMonth(month), tasks: await queue.library.tasks(),
    audio: queue.library.audio, write: async (bytes) => { chunks.push(bytes); },
  });
  return { problems, files: unzipSync(concat(...chunks)) };
}

test("the phone writes the same Ogg file as the computer", () => {
  expect(toHex(oggOpus(vectors.ogg.packets.map(fromHex)))).toBe(vectors.ogg.hex);
  expect(() => oggOpus([])).toThrow();
});

test("a month exports as audio, a transcript per day and the reminders", async () => {
  const queue = await prepare(database());
  await queue.save([sample(1), sample(2), sample(9, time + 86_400_000)]);
  const [first] = await queue.library.inMonth(names(time).day.slice(0, 7));
  await queue.library.transcribed(first, [{ start: 0, end: 30, text: "Fresh bread" }]);
  await queue.library.rename(first.id, "Bakery");
  await queue.library.add("Buy flour");
  const months = await queue.library.months();
  expect(months).toEqual([{ month: names(time).day.slice(0, 7), total: 2, duration: 60, bytes: 3 * sample(1).data.length }]);

  const { files, problems } = await unzipped(queue, months[0].month);
  const { day, time: clock } = names(first.start);
  expect(problems).toBe(0);
  expect(Object.keys(files)).toHaveLength(5);
  expect(strFromU8(files[`audio/${day}/${day}_${clock}_${first.id}.ogg`].subarray(0, 4))).toBe("OggS");
  expect(strFromU8(files[`transcripts/${day}.md`])).toContain("Bakery\n\nFresh bread");
  expect(strFromU8(files["reminders.md"])).toBe("- [ ] Buy flour\n");
});

test("a recording with no readable audio is listed and does not end the export", async () => {
  const queue = await prepare(database());
  await queue.save([sample(1), sample(5, time + 60_000)]);
  await queue.db.runAsync("UPDATE pages SET data=x'00' WHERE idx=1");
  const { files, problems } = await unzipped(queue, names(time).day.slice(0, 7));
  expect(problems).toBe(1);
  expect(strFromU8(files["unreadable.txt"])).toContain(names(time).day);
  expect(Object.keys(files).filter((name) => name.endsWith(".ogg"))).toHaveLength(1);
});

test("sample recordings play, are never uploaded, and leave real ones alone when removed", async () => {
  const queue = await prepare(database());
  await queue.save([sample(1)]);
  await addDemo(queue);
  await addDemo(queue); // asked twice, still one set
  const clips = await queue.library.withWords([""], 10);
  expect(clips).toHaveLength(4);
  expect(clips.filter((clip) => clip.title && clip.transcript && clip.duration > 10_000)).toHaveLength(3);
  expect(await queue.waiting()).toBe(1);
  await removeDemo(queue);
  expect(await queue.library.withWords([""], 10)).toHaveLength(1);
  expect(await queue.library.tasks()).toEqual([]);
});

test("transcription can pass over a recording", async () => {
  const { library, save } = await prepare(database());
  await save([sample(1), sample(5, time + 60_000)]);
  const newest = await library.next([], Infinity);
  const other = await library.next([newest!.id], Infinity);
  expect(other!.id).not.toBe(newest!.id);
  expect(await library.next([newest!.id, other!.id], Infinity)).toBeNull();
});

test("erasing everything leaves nothing, and the app then starts as if new", async () => {
  const db = database();
  const queue = await prepare(db);
  await queue.save([sample(1), sample(2)]);
  await queue.library.erase(1);
  await queue.save([sample(9, time + 60_000)]);
  await queue.library.add("Buy flour");
  await queue.note("Synced");
  await queue.library.eraseAll();
  const again = await prepare(db);
  expect(again.fresh).toBe(true);
  expect(await again.library.months()).toEqual([]);
  expect(await again.library.tasks()).toEqual([]);
  await again.save([sample(1)]); // no memory of what was deleted before
  expect(await again.library.withWords([""], 10)).toHaveLength(1);
});

test("sizes and months in words", () => {
  expect(megabytes(1000)).toBe("1 MB");
  expect(megabytes(2_340_000_000)).toBe("2.3 GB");
  expect(monthName("2026-12")).toMatch(/2026/);
});
