import { expect, test } from "vitest";
import { envelope } from "../src/audio";
import { dayKey, dayName, elapsed, fromKey, monthGrid, span } from "../src/dates";

test("a month is laid out in weeks from Sunday", () => {
  const grid = monthGrid(+new Date(2026, 11, 30, 13));
  expect(grid).toHaveLength(5);
  expect(grid.map((row) => row.map((ms) => ms && new Date(ms).getDate()))[0]).toEqual([null, null, 1, 2, 3, 4, 5]);
  expect(grid[4][6]).toBeNull();
  expect(monthGrid(+new Date(2026, 2, 9)).flat().every((ms) => ms === null || new Date(ms).getHours() === 0)).toBe(true);
});

test("days and lengths in words", () => {
  const now = +new Date(2027, 0, 1, 9);
  expect(dayName(now, now)).toBe("Today");
  expect(dayName(+new Date(2026, 11, 31, 23), now)).toBe("Yesterday");
  expect(dayKey(now)).toBe("2027-01-01");
  expect(fromKey("2027-01-01")).toBe(+new Date(2027, 0, 1));
  expect([span(20_000), span(95 * 60_000), span(120 * 60_000)]).toEqual(["1 min", "1 h 35 min", "2 h"]);
  expect([elapsed(68.4), elapsed(3725)]).toEqual(["1:08", "1:02:05"]);
});

test("waveform uses signed peaks across arbitrary packet boundaries and handles silence", () => {
  const pcm = new Uint8Array(new Int16Array([0, 0, 0, -100, 25, 0]).buffer);
  expect(envelope([pcm.subarray(0, 6), pcm.subarray(6)], 3)).toEqual([0, 1, 0.5]);
  expect(envelope([new Uint8Array(32)], 2)).toEqual([0, 0]);
});
