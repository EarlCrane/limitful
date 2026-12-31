import type { SQLiteDatabase } from "expo-sqlite";
import { shiftDay } from "./dates";
import { unpack } from "./audio";

export type Clip = { id: number; start: number; duration: number; title: string; transcript: string | null };
export type Month = { month: string; total: number; duration: number; bytes: number };
export type Task = { id: number; text: string; done: number; made_ms: number | null; done_ms: number | null };
/** A moment the person marked. */
export type Mark = { id: number; at: number };
/** A silence this long ends a conversation, as on the computer (CONVERSATION_GAP_MS in store.py). */
export const GAP_MS = 5 * 60_000;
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
  CREATE TABLE IF NOT EXISTS tasks (id INTEGER PRIMARY KEY, text TEXT NOT NULL, done INTEGER DEFAULT 0,
    made_ms INTEGER, done_ms INTEGER);
  CREATE TABLE IF NOT EXISTS marks (id INTEGER PRIMARY KEY, at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS peaks (clip INTEGER PRIMARY KEY, body TEXT NOT NULL);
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
  // Reminders written down by the first version do not say when.
  const columns = await db.getAllAsync<{ name: string }>("SELECT name FROM pragma_table_info('tasks')");
  for (const name of ["made_ms", "done_ms"]) {
    if (!columns.some((each) => each.name === name)) await db.execAsync(`ALTER TABLE tasks ADD COLUMN ${name} INTEGER`);
  }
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
    /** Days with recordings, newest first: how many conversations, and how long they were. */
    dates() {
      return db.getAllAsync<{ start: number; total: number; duration: number }>(
        `SELECT max(start) AS start, sum(opens) AS total, sum(duration) AS duration FROM (
          SELECT start, duration, day, coalesce(start - lag(start + duration) OVER (PARTITION BY day ORDER BY start, id) > ${GAP_MS}, 1) AS opens
          FROM (SELECT *, date(start / 1000, 'unixepoch', 'localtime') AS day FROM clips))
        GROUP BY day ORDER BY max(start) DESC`);
    },
    /** One day's recordings, in the order they were made. */
    day(ms: number) {
      return db.getAllAsync<Clip>("SELECT * FROM clips WHERE start >= ? AND start < ? ORDER BY start, id", ms, shiftDay(ms, 1));
    },
    /** Recordings with any of these words, newest first. */
    withWords(words: string[], limit = 400) {
      if (!words.length) return Promise.resolve([]);
      const each = "instr(lower(title || ' ' || coalesce(transcript,'')),?) > 0";
      return db.getAllAsync<Clip>(`SELECT * FROM clips WHERE ${words.map(() => each).join(" OR ")} ORDER BY start DESC, id DESC LIMIT ?`,
        ...words, limit);
    },
    async totals() {
      const row = await db.getFirstAsync<{ duration: number | null; untold: number | null }>(
        "SELECT sum(duration) AS duration, sum(transcript IS NULL) AS untold FROM clips");
      return { duration: row?.duration ?? 0, untold: row?.untold ?? 0 };
    },
    marks: (from: number, to: number) => db.getAllAsync<Mark>("SELECT * FROM marks WHERE at >= ? AND at < ? ORDER BY at", from, to),
    mark: (at: number) => db.runAsync("INSERT INTO marks(at) VALUES (?)", at),
    unmark: (id: number) => db.runAsync("DELETE FROM marks WHERE id=?", id),
    /** The shape of a recording's sound, once it has been worked out. */
    async peaks(id: number): Promise<number[] | null> {
      const row = await db.getFirstAsync<{ body: string }>("SELECT body FROM peaks WHERE clip=?", id);
      return row && JSON.parse(row.body);
    },
    keepPeaks: (id: number, values: number[]) => db.runAsync("INSERT OR REPLACE INTO peaks VALUES (?,?)",
      id, JSON.stringify(values.map((value) => Math.round(value * 100) / 100))),
    audio(id: number) {
      return db.getAllAsync<{ data: Uint8Array }>(`SELECT data FROM parts JOIN pages ON page=pages.id
        WHERE clip=? ORDER BY position`, id);
    },
    async erase(id: number) {
      await db.withExclusiveTransactionAsync(async tx => {
        await tx.runAsync("INSERT OR IGNORE INTO removed SELECT page FROM parts WHERE clip=?", id);
        await tx.runAsync("DELETE FROM pages WHERE id IN (SELECT page FROM parts WHERE clip=?)", id);
        await tx.runAsync("DELETE FROM parts WHERE clip=?", id);
        await tx.runAsync("DELETE FROM peaks WHERE clip=?", id);
        await tx.runAsync(`DELETE FROM marks WHERE EXISTS (SELECT 1 FROM clips WHERE id=?
          AND marks.at >= start AND marks.at < start + duration)`, id);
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
        for (const table of ["pages", "parts", "clips", "marks", "peaks", "tasks", "removed", "notes", "work", "archive", "cursors", "actions"]) {
          await tx.runAsync(`DELETE FROM ${table}`);
        }
      });
      // Without these the deleted recordings could still be read out of the file.
      await db.execAsync("VACUUM");
      await db.execAsync("PRAGMA wal_checkpoint(TRUNCATE)");
    },
    tasks: () => db.getAllAsync<Task>("SELECT * FROM tasks ORDER BY done, id DESC"),
    add: (text: string) => db.runAsync("INSERT INTO tasks(text,made_ms) VALUES (?,?)", text.trim(), Date.now()),
    toggle: (id: number) => db.runAsync("UPDATE tasks SET done=1-done, done_ms=CASE done WHEN 0 THEN ? END WHERE id=?", Date.now(), id),
    remove: (id: number) => db.runAsync("DELETE FROM tasks WHERE id=?", id),
  };
}
