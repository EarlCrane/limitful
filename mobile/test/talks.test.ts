import { expect, test } from "vitest";

import type { Clip } from "../src/library";
import { find, glance, group, keywords, opening, shape, talkAt, toAudio, toMoment } from "../src/talks";

const day = new Date(2026, 11, 30).getTime(), MIN = 60_000;
const at = (hour: number, minute = 0) => new Date(2026, 11, 30, hour, minute).getTime();
let made = 0;
const clip = (start: number, minutes = 2, transcript: string | null = "Hello there.", title = ""): Clip =>
  ({ id: ++made, start, duration: minutes * MIN, title, transcript });

test("recordings close together are one conversation, and a long silence ends it", () => {
  const talks = group([clip(at(9)), clip(at(9, 2)), clip(at(9, 6)), clip(at(9, 14), 2, null)]);
  expect(talks.map((talk) => [talk.start, talk.clips.length])).toEqual([[at(9, 14), 1], [at(9), 3]]);
  expect(talks[0]).toMatchObject({ title: expect.stringMatching(/^Recording at 9:14/), summary: "Not turned into text yet.", untold: 1 });
  expect(talks[1].audio).toBe(6 * MIN);
});

test("a conversation nobody has named goes by how it opens", () => {
  expect(group([clip(at(9), 2, "Shall we go? It is late.")])[0]).toMatchObject({ title: "Shall we go?", summary: "It is late." });
  expect(group([clip(at(9), 2, "Shall we go?", "Leaving")])[0]).toMatchObject({ title: "Leaving", summary: "Shall we go?" });
  expect(opening("We have trackers in about nine thousand vehicles, and customers keep asking.")).toBe("We have trackers in about nine thousand vehicles…");
});

test("the computer's titles, speakers and reminders go with this phone's audio", () => {
  const clips = [clip(at(16, 12)), clip(at(16, 14)), clip(at(18), 1, "Only here.")];
  const snapshot = {
    talks: [{ id: 5, title: "What Elena needs", start: at(16, 12), end: at(16, 16), summary: ["A pilot.", "Then security."], reminders: [{ id: 1, text: "Send it", status: "suggested" }] },
      { id: 6, title: "On the computer alone", start: at(8), end: at(8, 9), summary: [] }],
    lines: [{ start: at(16, 13), end: at(16, 13) + 5000, text: "And when a van breaks down?", speaker: { name: "Elena" } },
      { start: at(8, 1), text: "Dinosaurs.", speaker: null }],
  };
  const talks = group(clips, snapshot, [{ id: 1, at: at(16, 13) }, { id: 2, at: at(12) }]);
  expect(talks.map((talk) => talk.title)).toEqual(["Only here", "What Elena needs", "On the computer alone"]);
  expect(talks[1]).toMatchObject({ id: 5, summary: "A pilot. Then security.", audio: 4 * MIN, marks: [{ id: 1 }], reminders: [{ id: 1 }] });
  // The phone's own words fill in where the computer has none, and are not said twice.
  expect(talks[1].lines.map((line) => [line.who, line.text])).toEqual([["Elena", "And when a van breaks down?"], [null, "Hello there."]]);
  expect(talks[2]).toMatchObject({ clips: [], audio: 0, summary: "Dinosaurs." });
  expect(talkAt(talks, at(16, 15))!.id).toBe(5);
  expect(talkAt(talks, at(17, 58))!.title).toBe("Only here");
});

test("a moment and its place in the audio agree across silences", () => {
  const clips = [clip(at(9), 1), clip(at(9, 3), 1)];
  expect(toAudio(clips, at(9) + 30_000)).toBe(30);
  expect(toAudio(clips, at(9, 2))).toBe(60); // in the silence: what comes next
  expect(toAudio(clips, at(9, 3) + 10_000)).toBe(70);
  expect(toMoment(clips, 70)).toEqual({ index: 1, seconds: 10, ms: at(9, 3) + 10_000 });
  expect(toMoment(clips, 500)).toMatchObject({ index: 1, seconds: 60 });
  expect(shape(clips, new Map([[clips[1].id, [0.5, 1]]]), 4)).toEqual([0.12, 0.12, 0.5, 1]);
});

test("the day's chart runs from six, or earlier, to now", () => {
  const talks = group([clip(at(8), 30, "word ".repeat(4000)), clip(at(16), 30, "word ".repeat(500))]);
  const { bars, ticks } = glance(talks, day, at(16, 38));
  expect(ticks.map((tick) => tick.name)).toEqual(["6 AM", "9", "noon", "3", "now"]);
  expect(bars).toHaveLength(70);
  expect(bars[0]).toEqual({ level: 0, newest: false });
  expect(Math.max(...bars.map((bar) => bar.level))).toBe(1);
  expect(bars.at(-3)!.newest).toBe(true);
  expect(glance(group([clip(at(3))]), day, at(16)).ticks[0].name).toBe("3 AM");
  expect(glance(talks, day, at(16) + 86_400_000).ticks.at(-1)!.name).toBe("midnight");
});

test("a question finds the conversations with the most of its words", () => {
  const words = keywords("What did Elena say about security?");
  expect(words).toEqual(["elena", "security"]);
  expect(keywords("What was that?")).toEqual(["what", "was", "that"]);
  const talks = group([clip(at(9), 2, "Security at the door."), clip(at(12), 2, "Elena called."), clip(at(15), 2, "Elena says they will not look at anything at all without a security questionnaire first.")]);
  const hits = find(talks, words);
  expect(hits.map((hit) => [hit.talk.start, hit.found])).toEqual([[at(15), 2], [at(12), 1], [at(9), 1]]);
  expect(hits[0]).toMatchObject({ match: "security", before: "…at anything at all without a ", after: " questionnaire first." });
  expect(find(talks, ["zebra"])).toEqual([]);
});
