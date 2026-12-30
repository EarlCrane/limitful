import { expect, test } from "vitest";
import { calendar, dayKey, fold, groups, onlyHere } from "../src/day";

const at = (minute: number) => new Date(2026, 10, 3, 9, minute).getTime();
const line = (minute: number, text: string) => ({ start: at(minute), end: at(minute) + 5000, text });

test("the calendar holds every day either side has, once", () => {
  const days = calendar([{ start: at(0), total: 2, duration: 1 }, { start: new Date(2026, 10, 5, 8).getTime(), total: 1, duration: 1 }],
    [{ day: "2026-11-03", lines: 4, talks: 1, headline: null }, { day: "2016-09-06", lines: 1, talks: 0, headline: null }]);
  expect(days.map(d => dayKey(d.start))).toEqual(["2026-11-05", "2026-11-03", "2016-09-06"]);
  expect(days.map(d => d.note)).toEqual([undefined, "1 conversation", "1 line"]);
});

test("lines group into conversations, and the rest by silences", () => {
  const out = groups([line(0, "a"), line(1, "b"), line(10, "c"), line(11, "d"), line(30, "e")],
    [{ id: 7, title: "Plans", start: at(10), end: at(12), summary: [] }]);
  expect(out.map(g => [g.key.slice(0, 1), g.lines.map(l => l.text).join("")])).toEqual([["l", "ab"], ["c", "cd"], ["l", "e"]]);
});

test("a recording is left over until the computer has its words", () => {
  const clips = [{ id: 1, start: at(0), duration: 60000 }, { id: 2, start: at(20), duration: 60000 },
    { id: 3, start: at(1), duration: 60000 }];
  expect(onlyHere(clips, [line(0, "a")], new Set([3])).map(c => c.id)).toEqual([3, 2]);
});

test("stray words between conversations fold into one row, unless they are all there is", () => {
  const talk = [{ id: 7, title: "Plans", start: at(20), end: at(21), summary: [] }];
  const out = fold(groups([line(0, "um"), line(10, "yes"), line(20, "so")], talk));
  expect(out.map(item => Array.isArray(item) ? item.length : item.key)).toEqual([2, "c7"]);
  expect(fold(groups([line(0, "um")], [])).every(item => !Array.isArray(item))).toBe(true);
});
