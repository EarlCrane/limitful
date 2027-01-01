import { sha256 } from "@noble/hashes/sha2.js";
import type { SQLiteDatabase } from "expo-sqlite";
import type { Line, Listed as Day, Star } from "./day";
import { pageId, SignedOut, Unreachable } from "./engine";
import type { FlashPage } from "./pendant/protocol";
import { fromBase64, toHex } from "./pendant/bytes";
import { askComputer, client } from "./server";

type Batch = { after: number; pages: { index: number; session: number; data: string; hash: string }[] };
/** A conversation as the computer has it. */
export type Heard = {
  id: number; title: string; start: number; end: number; summary: string[];
  reminders?: { id: number; text: string; status: string }[];
};
export type Said = { start: number; end?: number; text: string; speaker?: { name: string } | null };
export type Hit = Line & { day: string };
export type Recap = { headline: string; points: string[];
  starred?: { time: string; line_id: number | null; gist: string; kind: string }[] };
export type Snapshot = { talks: Heard[]; lines: Said[]; recap?: Recap | null; stars?: Star[] };
export const STARS_SHOWN = 200;
export type Reminder = { id: number; text: string; status: string; from: string;
  start?: number; line?: { start: number | null } | null };
export type Answer = { answer: string; lines?: Record<string, Said> };
export const archiveSchema = `
  CREATE TABLE IF NOT EXISTS archive (
    owner TEXT, day TEXT, signature TEXT, body TEXT, refreshed INTEGER, PRIMARY KEY(owner,day)
  );
  CREATE TABLE IF NOT EXISTS listing (owner TEXT PRIMARY KEY, body TEXT);
  CREATE TABLE IF NOT EXISTS cursors (owner TEXT PRIMARY KEY, after INTEGER);
  CREATE TABLE IF NOT EXISTS actions (owner TEXT, id INTEGER, status TEXT, PRIMARY KEY(owner,id));
`;

export function archive(db: SQLiteDatabase, address: string, token: string) {
  // A new session must never send old edits to a different library.
  const owner = toHex(sha256(new TextEncoder().encode(token)));
  const request = client(address, token);
  async function actions() {
    return db.getAllAsync<{ id: number; status: string }>("SELECT id,status FROM actions WHERE owner=?", owner);
  }
  async function store(day: string, signature: string, data: unknown) {
    await db.runAsync("INSERT OR REPLACE INTO archive VALUES (?,?,?,?,?)",
      owner, day, signature, JSON.stringify(data), Date.now());
  }
  async function load<T>(day: string): Promise<T | null> {
    const row = await db.getFirstAsync<{ body: string }>("SELECT body FROM archive WHERE owner=? AND day=?", owner, day);
    return row && JSON.parse(row.body);
  }
  /** Every day the computer has, as last heard, whether or not its text is saved here. */
  /** Null until the computer has answered once: not knowing is not the same as having no days. */
  async function listing(): Promise<Day[] | null> {
    const row = await db.getFirstAsync<{ body: string }>("SELECT body FROM listing WHERE owner=?", owner);
    return row ? JSON.parse(row.body) : null;
  }
  async function download(day: string): Promise<Snapshot> {
    const [lines, talks, recap, stars] = await Promise.all([
      request<Line[]>("/api/day/" + day), request<Heard[]>("/api/conversations/" + day),
      // A computer without recaps still has the day.
      request<{ recap: Recap | null }>("/api/recap/" + day).then(r => r.recap, () => null),
      // Nor has one without stars.
      request<Star[]>(`/api/stars?start=${day}&end=${day}&context=1`).catch(() => []),
    ]);
    return { lines, talks, recap, stars };
  }
  return {
    async restore(keep: (pages: FlashPage[]) => Promise<void>, active: () => boolean) {
      const cursor = await db.getFirstAsync<{ after: number }>("SELECT after FROM cursors WHERE owner=?", owner);
      let after = cursor?.after ?? 0;
      // Keep each foreground pass bounded. Commit pages before the cursor so a crash only causes a retry.
      for (let i = 0; i < 8 && active(); i++) {
        const batch = await request<Batch>("/api/pages?after=" + after);
        if (!active() || !batch.pages.length) return;
        if (!Number.isSafeInteger(batch.after) || batch.after <= after) throw new Error("Invalid archive cursor.");
        const pages = batch.pages.map(row => {
          const page = { index: row.index, session: row.session, seq: 0, data: fromBase64(row.data) };
          if (pageId(page) !== row.hash) throw new Error("Incomplete audio from the computer. Will retry.");
          return page;
        });
        await keep(pages);
        after = batch.after;
        await db.runAsync("INSERT OR REPLACE INTO cursors VALUES (?,?)", owner, after);
      }
    },
    async refresh(active: () => boolean, listed?: () => void) {
      for (const { id, status } of await actions()) {
        if (!active()) return;
        await request("/api/reminders/" + id, { status });
      }
      const reminders = await request<Reminder[]>("/api/reminders?done=1");
      if (!active()) return;
      await store("", "", reminders);
      for (const { id, status } of await actions()) {
        const item = reminders.find(r => r.id === id);
        if (!item || item.status === status) {
          await db.runAsync("DELETE FROM actions WHERE owner=? AND id=? AND status=?", owner, id, status);
        }
      }
      const days = await request<Day[]>("/api/days");
      if (!active()) return;
      await db.runAsync("INSERT OR REPLACE INTO listing VALUES (?,?)", owner, JSON.stringify(days));
      listed?.();
      const cached = await db.getAllAsync<{ day: string; signature: string; refreshed: number }>(
        "SELECT day,signature,refreshed FROM archive WHERE owner=? AND day!='' ORDER BY refreshed", owner);
      const current = new Map(days.map(day => [day.day, JSON.stringify(day)]));
      const known = new Map(cached.map(day => [day.day, day.signature]));
      for (const old of cached) {
        if (!current.has(old.day)) await db.runAsync("DELETE FROM archive WHERE owner=? AND day=?", owner, old.day);
      }
      // Newest changes first, then revisit unchanged counts for renamed conversations or corrected lines.
      const changed = [...current.keys()].reverse().filter(day => current.get(day) !== known.get(day));
      const oldest = cached.find(d => current.has(d.day) && d.refreshed < Date.now() - 300000);
      if (oldest && !changed.includes(oldest.day)) changed.push(oldest.day);
      for (const day of changed.slice(0, 10)) {
        if (!active()) return;
        const snapshot = await download(day);
        if (active()) await store(day, current.get(day)!, snapshot);
      }
    },
    listing,
    /** Newest first. A search reads the text of saved days and the headlines of the rest. */
    async days(q: string): Promise<{ day: string; saved: boolean }[]> {
      const rows = await db.getAllAsync<{ day: string; found: number }>(
        "SELECT day, instr(lower(body),lower(?))>0 AS found FROM archive WHERE owner=? AND day!=''", q, owner);
      const saved = new Set(rows.map(row => row.day));
      const found = new Set(q ? rows.filter(row => row.found).map(row => row.day) : saved);
      const needle = q.toLowerCase();
      for (const { day, headline } of await listing() ?? []) {
        if (!q || headline?.toLowerCase().includes(needle)) found.add(day);
      }
      return [...found].sort().reverse().map(day => ({ day, saved: saved.has(day) }));
    },
    /** Every listed day, including ones whose transcripts have not been downloaded. */
    async calendar() {
      const days = await listing();
      if (days) return days;
      const rows = await db.getAllAsync<{ day: string; signature: string }>(
        "SELECT day,signature FROM archive WHERE owner=? AND day!='' ORDER BY day DESC", owner);
      return rows.map(({ day, signature }) => {
        const { lines = 0, talks = 0 }: Partial<Day> = signature ? JSON.parse(signature) : {};
        return { day, lines, talks };
      });
    },
    /** The computer's one line on a day, if it has written one. */
    async headline(day: string): Promise<string | null> {
      const row = await db.getFirstAsync<{ signature: string }>("SELECT signature FROM archive WHERE owner=? AND day=?", owner, day);
      return row?.signature ? (JSON.parse(row.signature) as Day).headline ?? null : null;
    },
    /** Reminder changes the computer has not been told about. */
    unsent: async () => (await actions()).length,
    day: (day: string) => load<Snapshot>(day),
    /** Lines holding these words, newest first: from the computer, or out of reach from the saved days. */
    async search(q: string): Promise<{ hits: Hit[]; saved: boolean }> {
      try {
        return { hits: await request<Hit[]>("/api/search?q=" + encodeURIComponent(q)), saved: false };
      } catch (error) {
        if (!(error instanceof Unreachable || error instanceof SignedOut)) throw error;
        const rows = await db.getAllAsync<{ day: string; body: string }>(
          "SELECT day,body FROM archive WHERE owner=? AND day!='' AND instr(lower(body),lower(?))>0 ORDER BY day DESC", owner, q);
        const needle = q.toLowerCase();
        return { saved: true, hits: rows.flatMap(row => (JSON.parse(row.body) as Snapshot).lines
          .filter(line => line.text.toLowerCase().includes(needle)).reverse()
          .map(line => ({ ...line, end: line.end ?? line.start, day: row.day }))) };
      }
    },
    /** Every starred moment, newest first: from the computer, or out of reach from the saved days. */
    async starred(): Promise<{ stars: Star[]; saved: boolean }> {
      try {
        return { stars: await request<Star[]>("/api/stars?context=1&limit=" + STARS_SHOWN), saved: false };
      } catch (error) {
        // A computer that answered and refused, say one from before stars, is not out of reach.
        if (!(error instanceof Unreachable || error instanceof SignedOut)) throw error;
        const rows = await db.getAllAsync<{ body: string }>(
          "SELECT body FROM archive WHERE owner=? AND day!='' ORDER BY day DESC", owner);
        const stars = rows.flatMap(row => (JSON.parse(row.body) as Snapshot).stars ?? []);
        // A star near midnight is saved with one day only, but never trust that it was listed once.
        const once = new Map(stars.map(star => [star.id, star]));
        return { saved: true, stars: [...once.values()].sort((a, b) => b.ts - a.ts).slice(0, STARS_SHOWN) };
      }
    },
    /** The day as the computer has it now, saved for later. Out of reach, the saved copy. */
    async open(day: string): Promise<Snapshot> {
      const row = await db.getFirstAsync<{ signature: string; body: string; refreshed: number }>(
        "SELECT signature,body,refreshed FROM archive WHERE owner=? AND day=?", owner, day);
      const all = await listing();
      const listed = all?.find(item => item.day === day);
      const signature = listed ? JSON.stringify(listed) : "";
      if (row && row.signature === signature && row.refreshed > Date.now() - 300000) return JSON.parse(row.body);
      try {
        const snapshot = await download(day);
        // A date with no words is not among the computer's days, yet may hold a star.
        if (listed || row || snapshot.lines.length || snapshot.stars?.length) await store(day, signature, snapshot);
        return snapshot;
      } catch (error) {
        if (row) return JSON.parse(row.body);
        // A date the computer says it does not have is empty, not out of reach.
        if (all && !listed) return { lines: [], talks: [] };
        throw error;
      }
    },
    async reminders() {
      const pending = new Map((await actions()).map(a => [a.id, a.status]));
      return (await load<Reminder[]>("") ?? []).map(item => ({ ...item, status: pending.get(item.id) ?? item.status }));
    },
    toggle: (item: Reminder) => db.runAsync("INSERT OR REPLACE INTO actions VALUES (?,?,?)",
      owner, item.id, item.status === "done" ? "accepted" : "done"),
    async rename(day: string, id: number, title: string) {
      await request("/api/conversations/" + id, { title });
      await db.runAsync("UPDATE archive SET signature='' WHERE owner=? AND day=?", owner, day);
    },
    /** Whose chats the computer's numbers for them belong to. */
    owner,
    ask: (question: string, how?: Parameters<typeof askComputer>[3]): Promise<Answer & { chat: number | null }> => askComputer(address, token, question, how),
  };
}
