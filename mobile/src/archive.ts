import { sha256 } from "@noble/hashes/sha2.js";
import type { SQLiteDatabase } from "expo-sqlite";
import { pageId } from "./engine";
import type { FlashPage } from "./pendant/protocol";
import { fromBase64, toHex } from "./pendant/bytes";
import { askComputer, client } from "./server";

type Batch = { after: number; pages: { index: number; session: number; data: string; hash: string }[] };
type Day = { day: string; lines: number; talks: number; headline: string | null };
/** A conversation as the computer has it. */
export type Heard = {
  id: number; title: string; start: number; end: number; summary: string[];
  reminders?: { id: number; text: string; status: string }[];
};
export type Said = { start: number; end?: number; text: string; speaker?: { name: string } | null };
export type Snapshot = { talks: Heard[]; lines: Said[] };
export type Reminder = { id: number; text: string; status: string; from: string;
  start?: number; line?: { start: number | null } | null };
export type Answer = { answer: string; lines?: Record<string, Said> };
export const archiveSchema = `
  CREATE TABLE IF NOT EXISTS archive (
    owner TEXT, day TEXT, signature TEXT, body TEXT, refreshed INTEGER, PRIMARY KEY(owner,day)
  );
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
    async refresh(active: () => boolean) {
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
        const [lines, talks] = await Promise.all([
          request<Said[]>("/api/day/" + day), request<Heard[]>("/api/conversations/" + day),
        ]);
        if (active()) await store(day, current.get(day)!, { lines, talks });
      }
    },
    days: (q: string) => db.getAllAsync<{ day: string }>(
      "SELECT day FROM archive WHERE owner=? AND day!='' AND instr(lower(body),lower(?))>0 ORDER BY day DESC", owner, q),
    /** Every saved day, with how much was said on it. */
    async calendar() {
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
