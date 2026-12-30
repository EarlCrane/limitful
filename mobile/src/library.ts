import type { SQLiteDatabase } from "expo-sqlite";
import { shiftDay } from "./dates";
import { unpack } from "./audio";

export type Clip = { id: number; start: number; duration: number; title: string; transcript: string | null };
export type Month = { month: string; total: number; duration: number; bytes: number };
export type Task = { id: number; text: string; done: number };
type Page = { id: string; data: Uint8Array; idx: number; session: number; saved_ms: number };
type Tail = Clip & { idx: number; session: number; uptime: number };

export const schema = `
  CREATE TABLE IF NOT EXISTS clips (
    id INTEGER PRIMARY KEY AUTOINCREMENT, start INTEGER NOT NULL, duration INTEGER NOT NULL,
    title TEXT NOT NULL DEFAULT '', transcript TEXT, idx INTEGER, session INTEGER, uptime INTEGER
  );
  CREATE INDEX IF NOT EXISTS clips_time ON clips(start);
  CREATE TABLE IF NOT EXISTS parts (page TEXT PRIMARY KEY, clip INTEGER, position INTEGER);
  CREATE INDEX IF NOT EXISTS playback ON parts(clip,position);
  CREATE TABLE IF NOT EXISTS removed (page TEXT PRIMARY KEY);
  CREATE TABLE IF NOT EXISTS tasks (id INTEGER PRIMARY KEY, text TEXT NOT NULL, done INTEGER DEFAULT 0);
`;

// Bound playback memory and transcription work even for a pendant worn all day.
// Page ownership is committed with the recording so a retry cannot append audio twice.
export async function indexPages(db: SQLiteDatabase, rows: Page[]) {
  let last = await db.getFirstAsync<Tail>("SELECT * FROM clips ORDER BY id DESC LIMIT 1");
  for (const row of rows) {
    const { timestamp, uptime, duration } = unpack(row.data);
    if (!duration) {
      await db.runAsync("INSERT INTO parts(page) VALUES (?)", row.id);
      continue;
    }
    const adjacent = last && last.session === row.session && last.idx + 1 === row.idx && uptime >= last.uptime;
    const start = timestamp >= 1577836800000 && timestamp < 8640000000000000 ? timestamp :
      last && adjacent ? last.start + last.duration : row.saved_ms;
    if (!last || !adjacent || last.duration >= 120000 || last.transcript !== null ||
        Math.abs(last.start + last.duration - start) > 3000) {
      const result = await db.runAsync("INSERT INTO clips(start,duration) VALUES (?,0)", start);
      last = { id: result.lastInsertRowId, start, duration: 0, title: "", transcript: null,
        idx: row.idx, session: row.session, uptime };
    }
    await db.runAsync("INSERT INTO parts VALUES (?,?,?)", row.id, last.id, row.idx);
    last.duration += duration;
    last.idx = row.idx;
    last.uptime = uptime;
    await db.runAsync("UPDATE clips SET duration=?,idx=?,session=?,uptime=? WHERE id=?",
      last.duration, last.idx, last.session, uptime, last.id);
  }
}

export async function migrate(db: SQLiteDatabase) {
  await db.execAsync(schema);
  // Older builds kept only the hash after handoff. Only recover pages still present.
  for (;;) {
    const rows = await db.getAllAsync<Page>(`SELECT * FROM pages p WHERE data IS NOT NULL AND
      NOT EXISTS (SELECT 1 FROM parts WHERE page=p.id) ORDER BY rowid LIMIT 200`);
    if (!rows.length) return;
    await db.withExclusiveTransactionAsync(tx => indexPages(tx, rows));
  }
}

export function library(db: SQLiteDatabase) {
  return {
    dates() {
      return db.getAllAsync<{ start: number; total: number; duration: number }>(
        `SELECT max(start) AS start, count(*) AS total, sum(duration) AS duration FROM clips
        GROUP BY date(start / 1000, 'unixepoch', 'localtime') ORDER BY max(start) DESC`);
    },
    clips(query: string, limit: number, day?: number) {
      if (day !== undefined && !query) {
        return db.getAllAsync<Clip>(`SELECT * FROM clips WHERE start >= ? AND start < ?
          ORDER BY start DESC, id DESC LIMIT ?`, day, shiftDay(day, 1), limit);
      }
      return db.getAllAsync<Clip>(`SELECT * FROM clips WHERE instr(lower(title || ' ' || coalesce(transcript,'')),lower(?)) > 0
        ORDER BY start DESC, id DESC LIMIT ?`, query, limit);
    },
    /** Recordings with audio the computer has not been given yet. */
    async unsent() {
      const rows = await db.getAllAsync<{ clip: number }>(
        "SELECT DISTINCT clip FROM parts JOIN pages ON page=pages.id WHERE uploaded_ms IS NULL AND clip IS NOT NULL");
      return new Set(rows.map(row => row.clip));
    },
    audio(id: number) {
      return db.getAllAsync<{ data: Uint8Array }>(`SELECT data FROM parts JOIN pages ON page=pages.id
        WHERE clip=? ORDER BY position`, id);
    },
    async erase(id: number) {
      await db.withExclusiveTransactionAsync(async tx => {
        await tx.runAsync("INSERT OR IGNORE INTO removed SELECT page FROM parts WHERE clip=?", id);
        await tx.runAsync("DELETE FROM pages WHERE id IN (SELECT page FROM parts WHERE clip=?)", id);
        await tx.runAsync("DELETE FROM parts WHERE clip=?", id);
        await tx.runAsync("DELETE FROM clips WHERE id=?", id);
      });
    },
    rename(id: number, title: string) {
      return db.runAsync("UPDATE clips SET title=? WHERE id=?", title.trim(), id);
    },
    transcribed(clip: Clip, text: string) {
      return db.runAsync("UPDATE clips SET transcript=? WHERE id=? AND duration=?", text, clip.id, clip.duration);
    },
    next(skip: number[] = []) {
      return db.getFirstAsync<Clip>(`SELECT * FROM clips WHERE transcript IS NULL
        AND id NOT IN (SELECT value FROM json_each(?)) ORDER BY start DESC LIMIT 1`, JSON.stringify(skip));
    },
    /** Months with recordings, newest first, with the size of their audio. */
    months() {
      return db.getAllAsync<Month>(`SELECT strftime('%Y-%m', start / 1000, 'unixepoch', 'localtime') AS month,
        count(*) AS total, sum(duration) AS duration, sum(coalesce((SELECT sum(length(data)) FROM parts
          JOIN pages ON page=pages.id WHERE clip=clips.id), 0)) AS bytes
        FROM clips GROUP BY month ORDER BY month DESC`);
    },
    inMonth(month: string) {
      return db.getAllAsync<Clip>(`SELECT * FROM clips
        WHERE strftime('%Y-%m', start / 1000, 'unixepoch', 'localtime') = ? ORDER BY start, id`, month);
    },
    /** Everything this phone keeps, gone. Nothing is remembered as deleted, so the pendant may offer its copies again. */
    async eraseAll() {
      await db.withExclusiveTransactionAsync(async tx => {
        for (const table of ["pages", "parts", "clips", "tasks", "removed", "notes", "work", "archive", "listing", "cursors", "actions"]) {
          await tx.runAsync(`DELETE FROM ${table}`);
        }
      });
      // Without these the deleted recordings could still be read out of the file.
      await db.execAsync("VACUUM");
      await db.execAsync("PRAGMA wal_checkpoint(TRUNCATE)");
    },
    tasks: () => db.getAllAsync<Task>("SELECT * FROM tasks ORDER BY done, id DESC"),
    add: (text: string) => db.runAsync("INSERT INTO tasks(text) VALUES (?)", text.trim()),
    toggle: (id: number) => db.runAsync("UPDATE tasks SET done=1-done WHERE id=?", id),
    remove: (id: number) => db.runAsync("DELETE FROM tasks WHERE id=?", id),
  };
}
