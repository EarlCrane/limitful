/** Titles, summaries, suggested reminders and the day's recap, written by Claude from this phone. */

import { type Claude, Declined, Failed, fill } from "./claude";
import { dayKey, midnight, shiftDay } from "./dates";
import { GAP_MS } from "./library";
import prompts from "./prompts.json";
import { type Linked, type Local, talksOn } from "./shelf";
import type { Talk } from "./talks";

/** As on the computer: MIN_DIGEST_WORDS and MIN_RECAP_CONVERSATIONS in store.py. */
const FEWEST_WORDS = 25, FEWEST_TALKS = 2;
/** Older conversations are written up only when asked, so that adding a key does not run up a bill. */
const DAYS_BACK = 7;
const TRIES = 3;
/** A linked computer writes these itself. This long after, it is not going to. */
const LEAVE_MS = 24 * 3_600_000;

const two = (n: number) => String(n).padStart(2, "0");
export const hour = (ms: number) => `${two(new Date(ms).getHours())}:${two(new Date(ms).getMinutes())}`;
const tidy = (text: unknown) => typeof text === "string" ? text.trim().replace(/\s+/g, " ") : "";
const texts = (list: unknown, most: number) => (Array.isArray(list) ? list : []).map(tidy).filter(Boolean).slice(0, most);

export const words = (talk: Talk) => talk.lines.reduce((sum, line) => sum + line.text.split(/\s+/).filter(Boolean).length, 0);
/** What was written covers only part of it: the rest came off the pendant later. */
const outgrown = ({ note, start, end }: Talk) => !!note && (note.end < end - 60_000 || note.start > start + 60_000);

/** Whether a conversation is over, is all in words, and has not been written up. */
export function due(talk: Talk, now: number, linked: boolean): boolean {
  const ago = now - talk.end;
  return talk.clips.length > 0 && ago > (linked ? LEAVE_MS : GAP_MS) && !(talk.id !== null && talk.told)
    && (!talk.untold || ago > LEAVE_MS) && words(talk) >= FEWEST_WORDS
    && (!talk.note || outgrown(talk) || (!talk.note.title && talk.note.tries < TRIES));
}

export async function writeTalk(local: Local, claude: Claude, talk: Talk): Promise<void> {
  const transcript = talk.lines.map((line, i) => `${i + 1}. [${hour(line.start)}] ${line.who ?? "Unknown"}: ${line.text}`).join("\n");
  const stretch = { start: talk.start, end: talk.end };
  const tried = outgrown(talk) ? 0 : talk.note?.tries ?? 0;
  try {
    const made = await fill(claude, prompts.talk, transcript);
    const title = tidy(made.title).slice(0, 120);
    if (!title) throw new Failed("Claude gave it no title.");
    const reminders = (Array.isArray(made.reminders) ? made.reminders : []).slice(0, 10)
      .map((each: any) => ({ text: tidy(each?.text), at: talk.lines[each?.line - 1]?.start ?? null })).filter((each: { text: string }) => each.text);
    await local.library.write({ ...stretch, title, summary: texts(made.summary, 5), tries: tried + 1 }, reminders);
  } catch (error) {
    // Remembered, so that one it cannot do is not paid for again every minute.
    if (error instanceof Declined || error instanceof Failed) {
      if (!talk.note?.title) await local.library.write({ ...stretch, title: "", summary: [], tries: error instanceof Declined ? TRIES : tried + 1 }, []);
    }
    throw error;
  }
}

/** Write up what is ready, newest first. Ends early, with an error, only when nothing more would work. */
export async function writeUp({ local, linked, claude, active, updated, now = Date.now() }: {
  local: Local; linked: Linked; claude: Claude; active(): boolean; updated(): void; now?: number;
}): Promise<void> {
  const today = midnight(now);
  for (let back = 0; back <= DAYS_BACK; back++) {
    const day = shiftDay(today, -back);
    for (const talk of await talksOn(local, linked, day)) {
      if (!active()) return;
      if (!due(talk, now, !!linked)) continue;
      try {
        await writeTalk(local, claude, talk);
        updated();
      } catch (error) {
        if (!(error instanceof Declined || error instanceof Failed)) throw error;
      }
    }
    if (!active()) return;
    if (back && await recapDay(local, linked, claude, day, now)) updated();
  }
}

/** The recap of a day that is over, once everything in it is written up. Whether there is a new one. */
async function recapDay(local: Local, linked: Linked, claude: Claude, day: number, now: number): Promise<boolean> {
  if (linked && (now - shiftDay(day, 1) < LEAVE_MS || await linked.headline(dayKey(day)))) return false;
  const talks = (await talksOn(local, linked, day)).reverse();
  const told = talks.filter((talk) => talk.told);
  if (told.length < FEWEST_TALKS || talks.some((talk) => talk.untold && now - talk.end < LEAVE_MS)) return false;
  const text = told.map((talk) => [`${hour(talk.start)}, ${Math.max(1, Math.round((talk.end - talk.start) / 60_000))} min: ${talk.title}`, `- ${talk.summary}`].join("\n")).join("\n\n");
  // The words themselves say whether anything has changed since the last one.
  if ((await local.library.recap(day))?.signature === text) return false;
  const date = new Date(day).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" });
  const none = { headline: "", points: [], signature: text };
  try {
    const made = await fill(claude, prompts.day, `${date}\n\n${text}`);
    await local.library.keepRecap(day, { ...none, headline: tidy(made.headline).slice(0, 240), points: texts(made.points, 5) });
    return true;
  } catch (error) {
    if (!(error instanceof Declined || error instanceof Failed)) throw error;
    await local.library.keepRecap(day, none);
    return false;
  }
}
