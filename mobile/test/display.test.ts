import { expect, test } from "vitest";
import { envelope } from "../src/audio";
import { elapsed, week } from "../src/dates";

test("a calendar week crosses months and years at local midnight", () => {
  const days = week(+new Date(2026, 0, 1, 13), +new Date(2026, 0, 15)).map(ms => new Date(ms));
  expect(days.map(day => day.getDate())).toEqual([29, 30, 31, 1, 2, 3, 4]);
  expect(days.every(day => day.getHours() === 0)).toBe(true);
  expect(elapsed(68.4)).toBe("1:08");
});

test("the last seven days stay in place when browsing recent recordings", () => {
  const now = +new Date(2026, 2, 9, 13);
  const days = week(now, now);
  expect(days.map(ms => new Date(ms).getDate())).toEqual([3, 4, 5, 6, 7, 8, 9]);
  expect(days.every(ms => new Date(ms).getHours() === 0)).toBe(true);
  expect(week(days[0], now)).toEqual(days);
});

test("waveform uses signed peaks across arbitrary packet boundaries and handles silence", () => {
  const pcm = new Uint8Array(new Int16Array([0, 0, 0, -100, 25, 0]).buffer);
  expect(envelope([pcm.subarray(0, 6), pcm.subarray(6)], 3)).toEqual([0, 1, 0.5]);
  expect(envelope([new Uint8Array(32)], 2)).toEqual([0, 0]);
});
