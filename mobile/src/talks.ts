/**
 * Conversations, put together from what is on this phone: its own short recordings, and the
 * titles, summaries and speakers the computer has written, where it is linked. Pure functions.
 */

import type { Heard, Said, Snapshot } from "./archive";
import { clock, midnight } from "./dates";
import { type Clip, GAP_MS, type Mark, type Written } from "./library";

export type Line = { start: number; end: number; who: string | null; text: string };
export type Talk = {
  /** The computer's number for it, if it has one. */
  id: number | null;
  start: number;
  end: number;
  /** How much audio of it is on this phone, in ms. */
  audio: number;
  title: string;
  summary: string;
  clips: Clip[];
  lines: Line[];
  reminders: NonNullable<Heard["reminders"]>;
  marks: Mark[];
  /** How many of its recordings have not been turned into text. */
  untold: number;
  /** What this phone had written about it, whether or not anything came of it. */
  note: Written | null;
  /** Whether a model wrote the title and summary, here or on the computer. */
  told: boolean;
};

/** This phone's own reminders carry a number below zero, so they are never taken for the computer's. */
export const ours = (id: number) => id < 0;

/** The lines of a recording, at the time of day each was said. */
function spoken(clip: Clip): { start: number; end: number; text: string }[] {
  if (!clip.transcript) return [];
  const lines: [number, number, string][] = clip.said ? JSON.parse(clip.said) : [];
  return lines.length ? lines.map(([start, end, text]) => ({ start: clip.start + start, end: clip.start + end, text }))
    : [{ start: clip.start, end: endOf(clip), text: clip.transcript }];
}

const endOf = (each: Clip | Said) => "duration" in each ? each.start + each.duration : Math.max(each.end ?? 0, each.start + 1000);
const overlap = (a: number, b: number, from: number, to: number) => Math.min(b, to) - Math.max(a, from);

/** The first sentence, for a conversation nobody has named. */
export function opening(text: string, most = 52): string {
  const first = /^.*?[.?!](?=\s|$)/.exec(text.trim())?.[0] ?? text.trim();
  if (first.length <= most) return first.replace(/[.]$/, "");
  const cut = first.slice(0, most);
  return cut.slice(0, Math.max(cut.lastIndexOf(" "), most / 2)).replace(/[\s,;:.]+$/, "") + "…";
}

/** A day's conversations, newest first. */
export function group(clips: Clip[], snapshot?: Snapshot | null, marks: Mark[] = [], written: Written[] = []): Talk[] {
  const known = [...(snapshot?.talks ?? [])].sort((a, b) => a.start - b.start);
  const sets = known.map((heard) => ({ heard: heard as Heard | null, clips: [] as Clip[], said: [] as Said[], from: heard.start, to: heard.end }));
  const loose: (Clip | Said)[] = [];
  const place = (each: Clip | Said, kind: "clips" | "said") => {
    let best = null as (typeof sets)[number] | null, most = 0;
    for (const set of sets) {
      const shared = overlap(each.start, endOf(each), set.from, set.to + 1);
      if (shared > most) [best, most] = [set, shared];
    }
    if (best) (best[kind] as (Clip | Said)[]).push(each);
    else loose.push(each);
  };
  for (const clip of clips) place(clip, "clips");
  for (const line of snapshot?.lines ?? []) place(line, "said");

  // What the computer has not gathered into a conversation yet is one until there is a long silence.
  let last: (typeof sets)[number] | null = null;
  for (const each of loose.sort((a, b) => a.start - b.start)) {
    if (!last || each.start - last.to > GAP_MS) sets.push(last = { heard: null, clips: [], said: [], from: each.start, to: endOf(each) });
    if ("duration" in each) last.clips.push(each);
    else last.said.push(each);
    last.to = Math.max(last.to, endOf(each));
  }

  return sets.filter((set) => set.heard || set.clips.length || set.said.length).map(({ heard, clips, said, from, to }): Talk => {
    const lines: Line[] = said.map((line) => ({ start: line.start, end: endOf(line), who: line.speaker?.name ?? null, text: line.text }));
    for (const clip of clips) {
      if (said.some((line) => overlap(line.start, endOf(line), clip.start, endOf(clip)) > 0)) continue;
      for (const line of spoken(clip)) lines.push({ ...line, who: null });
    }
    lines.sort((a, b) => a.start - b.start);
    const start = Math.min(from, clips[0]?.start ?? from), end = Math.max(to, ...clips.map(endOf));
    const note = written.filter((each) => overlap(each.start, each.end, start, end + 1) > 0)
      .sort((a, b) => overlap(b.start, b.end, start, end) - overlap(a.start, a.end, start, end))[0] ?? null;
    const named = heard?.title || clips.find((clip) => clip.title)?.title || note?.title;
    const text = lines.map((line) => line.text).join(" ");
    const first = named ? "" : opening(text);
    const untold = clips.filter((clip) => clip.transcript === null).length;
    return {
      id: heard?.id ?? null, start, end, clips, lines, untold, note, told: !!(heard?.title || note?.title),
      reminders: (heard?.title ? heard.reminders ?? [] : (note?.reminders ?? []).map((each) => ({ ...each, id: -each.id }))).filter((each) => each.status !== "dismissed"),
      audio: clips.reduce((sum, clip) => sum + clip.duration, 0),
      title: named || first || "Recording at " + clock(start),
      summary: heard?.summary.length ? heard.summary.join(" ") : note?.summary.length ? note.summary.join(" ")
        : text ? (!first || first.endsWith("…") ? text : text.slice(first.length).replace(/^[.\s]+/, ""))
        : untold ? "Not turned into text yet." : "No speech heard.",
      marks: marks.filter(({ at }) => at >= start && at <= end + 60_000),
    };
  }).sort((a, b) => b.start - a.start);
}

/** The conversation going on at this moment, or the nearest one. */
export function talkAt(talks: Talk[], ms: number): Talk | undefined {
  const away = (talk: Talk) => Math.max(talk.start - ms, ms - talk.end, 0);
  return [...talks].sort((a, b) => away(a) - away(b))[0];
}

/** How much was being said through the day, for the chart at the top of it. */
export function glance(talks: Talk[], day: number, now: number, bars = 70) {
  const today = midnight(now) === day;
  const starts = talks.map((talk) => talk.start), hour = 3_600_000;
  const from = Math.min(new Date(day).setHours(6), ...starts.map((ms) => new Date(ms).setMinutes(0, 0, 0)));
  const to = today ? Math.max(now, from + 4 * hour) : new Date(day).setHours(24);
  const step = (to - from) / bars;
  const levels = Array<number>(bars).fill(0), newest = Array<boolean>(bars).fill(false);
  talks.forEach((talk, order) => {
    // Speech runs at about 15 letters a second, so letters say how full a stretch was.
    const parts = talk.lines.length ? talk.lines.map((line) => ({ ...line, full: Math.min(1, line.text.length / ((line.end - line.start) / 1000) / 15) }))
      : talk.clips.length ? talk.clips.map((clip) => ({ start: clip.start, end: endOf(clip), full: 0.5 })) : [{ start: talk.start, end: talk.end, full: 0.5 }];
    for (const { start, end, full } of parts) {
      for (let i = Math.max(0, Math.floor((start - from) / step)); i < bars && from + i * step < end; i++) {
        levels[i] += full * overlap(start, end, from + i * step, from + (i + 1) * step) / step;
        if (!order) newest[i] = true;
      }
    }
  });
  const most = Math.max(...levels, 0.01);
  // Every three hours, or six in a long day, leaving room for the word at the end.
  const every = (to - from) / hour > 14 ? 6 : 3;
  const ticks = [{ at: 0, name: hourName(from, true) }];
  for (const at = new Date(from); at.getTime() < to; at.setHours(at.getHours() + 1, 0, 0, 0)) {
    const share = (at.getTime() - from) / (to - from);
    if (at.getHours() % every === 0 && share > 0.12 && share < 0.88) ticks.push({ at: share, name: hourName(at.getTime(), false) });
  }
  ticks.push({ at: 1, name: today ? "now" : "midnight" });
  return { bars: levels.map((level, i) => ({ level: Math.min(1, Math.sqrt(level / most)), newest: newest[i] })), ticks };
}

function hourName(ms: number, half: boolean) {
  const at = new Date(ms).getHours();
  if (at === 12) return "noon";
  return half ? `${at % 12 || 12} ${at < 12 ? "AM" : "PM"}` : String(at % 12 || 12);
}

// --- playing it back -------------------------------------------------------------

/** Where in the audio a moment is, in seconds. Between recordings, the start of the next. */
export function toAudio(clips: Clip[], ms: number): number {
  let before = 0;
  for (const clip of clips) {
    if (ms < endOf(clip)) return (before + Math.max(0, ms - clip.start)) / 1000;
    before += clip.duration;
  }
  return Math.max(0, before / 1000 - 1);
}

/** Which recording is playing this many seconds in, how far into it, and what time it was. */
export function toMoment(clips: Clip[], seconds: number) {
  let left = seconds * 1000;
  for (const [index, clip] of clips.entries()) {
    if (left < clip.duration || index === clips.length - 1) {
      const into = Math.min(left, clip.duration);
      return { index, seconds: into / 1000, ms: clip.start + into };
    }
    left -= clip.duration;
  }
  return { index: 0, seconds: 0, ms: 0 };
}

/** The shape of a whole conversation from that of its recordings. Low where one is not known yet. */
export function shape(clips: Clip[], peaks: Map<number, number[]>, bars = 64): number[] {
  const total = clips.reduce((sum, clip) => sum + clip.duration, 0) / 1000;
  return Array.from({ length: bars }, (_, i) => {
    const { index, seconds } = toMoment(clips, (i + 0.5) / bars * total);
    const values = clips[index] && peaks.get(clips[index].id);
    if (!values?.length) return 0.12;
    return values[Math.min(values.length - 1, Math.floor(seconds * 1000 / clips[index].duration * values.length))];
  });
}

// --- finding things ----------------------------------------------------------------

const COMMON = new Set(("a an and any are about as at be been but by can could did do does for from had has have he her him his how i in is it "
  + "its me my no not of on or our said say says she should so tell than that the their them then there they this to us was we were what "
  + "when where which who why will with would you your").split(" "));

/** The words worth looking for in what was typed. */
export function keywords(query: string): string[] {
  const all = [...new Set(query.toLowerCase().match(/[\p{L}\p{N}'’-]+/gu) ?? [])];
  const telling = all.filter((word) => !COMMON.has(word.replace(/['’]s$/, "")));
  return (telling.length ? telling : all).map((word) => word.replace(/['’]s$/, ""));
}

export type Hit = { talk: Talk; at: number; found: number; before: string; match: string; after: string };

/** The conversations with the most of these words, newest first among equals. */
export function find(talks: Talk[], words: string[]): Hit[] {
  const hits: Hit[] = [];
  for (const talk of talks) {
    const all = [talk.title, talk.summary, ...talk.lines.map((line) => line.text)].join(" ").toLowerCase();
    const found = words.filter((word) => all.includes(word)).length;
    if (!found) continue;
    // The line with the most of them, shown around the longest, which says the most.
    const count = (text: string) => words.filter((word) => text.toLowerCase().includes(word)).length;
    const line = talk.lines.reduce<Line | null>((best, each) => count(each.text) > (best ? count(best.text) : 0) ? each : best, null);
    const text = line?.text ?? talk.summary;
    const word = words.filter((each) => text.toLowerCase().includes(each)).sort((a, b) => b.length - a.length)[0];
    const at = word ? text.toLowerCase().indexOf(word) : 0;
    const from = at < 32 ? 0 : text.indexOf(" ", at - 30) + 1;
    hits.push({ talk, found, at: line?.start ?? talk.start,
      before: (from ? "…" : "") + text.slice(from, at), match: text.slice(at, at + (word?.length ?? 0)), after: text.slice(at + (word?.length ?? 0), at + 90) });
  }
  return hits.sort((a, b) => b.found - a.found || b.talk.start - a.talk.start);
}
