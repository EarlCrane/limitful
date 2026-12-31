/** Reading what is on this phone, joined with what a linked computer has written. Apart from the screens, so work can go on without them. */

import type { archive, Reminder } from "./archive";
import { dayKey, fromKey, midnight, shiftDay } from "./dates";
import type { Recap } from "./library";
import type { prepare } from "./queue";
import { group, type Talk } from "./talks";

export type Local = Awaited<ReturnType<typeof prepare>>;
export type Linked = ReturnType<typeof archive> | null;

/** A day with something on it: how many conversations, and roughly how long they were in ms. */
export type Day = { day: number; talks: number; length: number };
/** About how long a line lasts, for a day the phone has words from but no audio. */
const LINE_MS = 4000;

/** Every day with something on it, newest first. */
export async function allDays(local: Local, linked: Linked): Promise<Day[]> {
  const [dates, archived] = await Promise.all([local.library.dates(), linked?.calendar() ?? []]);
  const found = new Map<number, Day>();
  for (const { start, total, duration } of dates) found.set(midnight(start), { day: midnight(start), talks: total, length: duration });
  for (const { day, lines, talks } of archived) {
    const ms = fromKey(day), here = found.get(ms);
    found.set(ms, { day: ms, talks: Math.max(talks, here && !talks ? here.talks : 0, 1), length: Math.max(here?.length ?? 0, lines * LINE_MS) });
  }
  return [...found.values()].sort((a, b) => b.day - a.day);
}

export async function talksOn(local: Local, linked: Linked, day: number): Promise<Talk[]> {
  const next = shiftDay(day, 1);
  const [clips, snapshot, marks, written] = await Promise.all([
    local.library.day(day), linked?.day(dayKey(day)), local.library.marks(day, next), local.library.written(day, next),
  ]);
  return group(clips, snapshot, marks, written);
}

/** Days with any of these words on them, newest first. */
export async function daysWith(local: Local, linked: Linked, words: string[]): Promise<number[]> {
  const wanted = new Set((await local.library.withWords(words)).map((clip) => midnight(clip.start)));
  if (linked) for (const word of words) for (const { day } of await linked.days(word)) wanted.add(fromKey(day));
  return [...wanted].sort((a, b) => b - a);
}

/** Reminders picked out of conversations: the computer's, and this phone's own from those the computer has not written up. */
export async function heard(local: Local, linked: Linked): Promise<Reminder[]> {
  const theirs = await linked?.reminders() ?? [];
  const mine: Reminder[] = [];
  const covered = new Map<number, { start: number; end: number }[]>();
  for (const vow of await local.library.vows()) {
    const day = midnight(vow.start);
    if (linked && !covered.has(day)) covered.set(day, ((await linked.day(dayKey(day)))?.talks ?? []).filter((talk) => talk.title));
    if (covered.get(day)?.some((talk) => talk.start < vow.end && talk.end > vow.start)) continue;
    mine.push({ id: -vow.id, text: vow.text, status: vow.status, from: vow.title, start: vow.start, line: { start: vow.at } });
  }
  return [...theirs, ...mine].sort((a, b) => (b.start ?? 0) - (a.start ?? 0));
}

/** The day in a sentence and a few points, from this phone or, as a sentence, from the computer. */
export async function recapOf(local: Local, linked: Linked, day: number): Promise<Omit<Recap, "signature"> | null> {
  const headline = await linked?.headline(dayKey(day));
  return headline ? { headline, points: [] } : local.library.recap(day);
}
