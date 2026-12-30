/** One day as the computer's web page lays it out, and how the phone's own recordings fit into it. */

/** `stars`: when this line was starred. `marked`: it is part of what was said around a star. */
export type Line = { start: number; end: number; text: string; speaker?: { name: string } | null;
  id?: number; stars?: number[]; marked?: boolean };
/** A moment marked with the pendant's button, with the words around it. */
export type Star = { id: number; ts: number; line: number | null; conversation: number | null; title: string | null;
  day: string; lines: Line[] };
export type Talk = { id: number; title: string; start: number; end: number; summary: string[];
  kind?: string; event?: { title: string } | null };
export type Listed = { day: string; lines: number; talks: number; headline: string | null };
export type Group = { key: string; id?: number; title: string; start: number; end: number; summary: string[];
  kind?: string; event?: string; lines: Line[] };
export type Calendar = { start: number; total: number; duration: number; note?: string };
type Span = { id: number; start: number; duration: number };

const TALK_GAP_MS = 300_000; // the web page's: a longer silence starts another group
const SLACK_MS = 30_000; // the computer's clock for a line and the phone's for a recording differ a little

/** "2026-12-29", by the phone's own midnight. */
export function dayKey(ms: number) {
  const d = new Date(ms);
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, "0")).join("-");
}

const many = (n: number, one: string) => n + " " + one + (n === 1 ? "" : "s");

/** Every day either side knows, newest first. The computer's count wins for a day it has. */
export function calendar(local: Calendar[], server: Listed[]): Calendar[] {
  const days = new Map(local.map(d => [dayKey(d.start), d]));
  for (const { day, lines, talks } of server) {
    days.set(day, { start: new Date(day + "T12:00:00").getTime(), total: 0, duration: 0,
      note: talks ? many(talks, "conversation") : many(lines, "line") });
  }
  return [...days].sort(([a], [b]) => b.localeCompare(a)).map(([, value]) => value);
}

/** Conversations, plus runs of lines that are in none, oldest first. */
export function groups(lines: Line[], talks: Talk[]): Group[] {
  const out: Group[] = [], taken = new Set<Line>();
  for (const { event, ...talk } of talks) {
    const own = lines.filter(line => line.start >= talk.start && line.start <= talk.end);
    if (!own.length) continue;
    own.forEach(line => taken.add(line));
    out.push({ ...talk, key: "c" + talk.id, event: event?.title, lines: own });
  }
  let run: Group | null = null;
  for (const line of lines) {
    if (taken.has(line)) { run = null; continue; }
    if (!run || line.start - run.end > TALK_GAP_MS) {
      run = { key: "l" + line.start, title: "", start: line.start, end: line.end, summary: [], lines: [] };
      out.push(run);
    }
    run.lines.push(line);
    run.end = Math.max(run.end, line.end);
  }
  return out.sort((a, b) => a.start - b.start);
}

/** The stars that belong to a group, by the web page's rule. */
export function starsOf(group: Group, stars: Star[]) {
  return stars.filter(star => star.line ? group.lines.some(line => line.id === star.line)
    : (!!group.id && star.conversation === group.id) || (star.ts >= group.start && star.ts <= group.end));
}

/** The line a star was pressed on, else the last thing said before it. */
export const starredLine = (star: Star): Line | undefined =>
  star.lines.find(line => line.id === star.line) ?? star.lines[star.lines.length - 1];

/** As the web page folds them: a few stray words under no title are not a conversation. */
export function fold(all: Group[], stars: Star[] = []): (Group | Group[])[] {
  const stray = (g: Group) => !starsOf(g, stars).length && !g.title && g.lines.length <= 3 &&
    g.lines.reduce((n, line) => n + line.text.split(/\s+/).length, 0) < 25;
  if (all.every(stray)) return all; // unless they are all the day has
  const out: (Group | Group[])[] = [];
  for (const group of all) {
    const last = out[out.length - 1];
    if (!stray(group)) out.push(group);
    else if (Array.isArray(last)) last.push(group);
    else out.push([group]);
  }
  return out;
}

export function overlaps(clip: Span, span: { start: number; end: number }) {
  return clip.start < span.end + SLACK_MS && clip.start + clip.duration > span.start - SLACK_MS;
}

/** Recordings the day above does not already cover: not sent yet, or not transcribed there yet. */
export function onlyHere<T extends Span>(clips: T[], lines: Line[], waiting: Set<number>): T[] {
  return clips.filter(clip => waiting.has(clip.id) || !lines.some(line => overlaps(clip, line)))
    .sort((a, b) => a.start - b.start);
}
