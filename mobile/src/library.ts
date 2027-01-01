import type { SQLiteDatabase } from "expo-sqlite";
import { midnight, shiftDay } from "./dates";
import { unpack } from "./audio";

export type Clip = { id: number; start: number; duration: number; title: string; transcript: string | null;
  /** When each line of the transcript was said, as JSON: [start, end, text], in ms from the start of the recording. */
  said?: string | null };
/** A line of speech, in ms from the start of its recording. */
export type Spoken = { start: number; end: number; text: string };
/** What this phone had Claude write about a conversation. No title means it was tried and nothing came of it. */
export type Written = { start: number; end: number; title: string; summary: string[]; tries: number; reminders: Vow[] };
/** Something somebody said they would do. `status` is as on the computer. */
export type Vow = { id: number; text: string; at: number | null; status: string };
export type Recap = { headline: string; points: string[]; signature: string };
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
  CREATE TABLE IF NOT EXISTS written (start INTEGER PRIMARY KEY, end INTEGER NOT NULL, title TEXT NOT NULL, summary TEXT NOT NULL, tries INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS vows (id INTEGER PRIMARY KEY, talk INTEGER NOT NULL, text TEXT NOT NULL, at INTEGER, status TEXT NOT NULL DEFAULT 'suggested');
  CREATE TABLE IF NOT EXISTS recaps (day INTEGER PRIMARY KEY, headline TEXT NOT NULL, points TEXT NOT NULL, signature TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS chats (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, used INTEGER NOT NULL, theirs INTEGER, owner TEXT);
  CREATE TABLE IF NOT EXISTS turns (id INTEGER PRIMARY KEY, chat INTEGER NOT NULL, question TEXT NOT NULL, answer TEXT NOT NULL,
    lines TEXT NOT NULL, by TEXT NOT NULL, at INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS turns_chat ON turns(chat);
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
  const parts = await db.getAllAsync<{ name: string }>("SELECT name FROM pragma_table_info('clips')");
  if (!parts.some((each) => each.name === "said")) await db.execAsync("ALTER TABLE clips ADD COLUMN said TEXT");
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
    /** Recordings with audio the computer has not been given yet. */
    async unsent() {
      const rows = await db.getAllAsync<{ clip: number }>(
        "SELECT DISTINCT clip FROM parts JOIN pages ON page=pages.id WHERE uploaded_ms IS NULL AND clip IS NOT NULL");
      return new Set(rows.map(row => row.clip));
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
        // What was written from it says what it said.
        const clip = await tx.getFirstAsync<Clip>("SELECT * FROM clips WHERE id=?", id);
        if (clip) {
          const from = clip.start, to = clip.start + clip.duration;
          await tx.runAsync("DELETE FROM vows WHERE talk IN (SELECT start FROM written WHERE start < ? AND end > ?)", to, from);
          await tx.runAsync("DELETE FROM written WHERE start < ? AND end > ?", to, from);
          await tx.runAsync("DELETE FROM recaps WHERE day=?", midnight(from));
          await tx.runAsync(`DELETE FROM turns WHERE EXISTS (SELECT 1 FROM json_each(turns.lines)
            WHERE json_extract(value,'$.start') >= ? AND json_extract(value,'$.start') < ?)`, from, to);
          await tx.runAsync("DELETE FROM chats WHERE id NOT IN (SELECT chat FROM turns)");
        }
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
    transcribed(clip: Clip, lines: Spoken[]) {
      return db.runAsync("UPDATE clips SET transcript=?,said=? WHERE id=? AND duration=?", lines.map((line) => line.text).join(" "),
        JSON.stringify(lines.map((line) => [Math.round(line.start), Math.round(line.end), line.text])), clip.id, clip.duration);
    },
    /** The newest recording with no transcript. One that may still be added to is left until it has been quiet a while. */
    next(skip: number[] = [], now = Date.now()) {
      return db.getFirstAsync<Clip>(`SELECT * FROM clips WHERE transcript IS NULL
        AND (duration >= 120000 OR id < (SELECT max(id) FROM clips) OR start + duration < ?)
        AND id NOT IN (SELECT value FROM json_each(?)) ORDER BY start DESC LIMIT 1`, now - 3 * 60_000, JSON.stringify(skip));
    },
    /** What Claude has written about the conversations in this stretch. */
    async written(from: number, to: number): Promise<Written[]> {
      const rows = await db.getAllAsync<Omit<Written, "summary" | "reminders"> & { summary: string }>(
        "SELECT * FROM written WHERE start < ? AND end >= ? ORDER BY start", to, from);
      const vows = rows.length ? await db.getAllAsync<Vow & { talk: number }>("SELECT * FROM vows WHERE talk >= ? AND talk <= ? ORDER BY id",
        rows[0].start, rows[rows.length - 1].start) : [];
      return rows.map((row) => ({ ...row, summary: JSON.parse(row.summary), reminders: vows.filter((vow) => vow.talk === row.start) }));
    },
    /** Keep what was written, in place of anything written before about the same stretch. Reminders already dealt with stay. */
    async write(note: Omit<Written, "reminders">, reminders: { text: string; at: number | null }[]) {
      await db.withExclusiveTransactionAsync(async tx => {
        const over = "SELECT start FROM written WHERE start < ? AND end > ?";
        await tx.runAsync(`DELETE FROM vows WHERE status='suggested' AND talk IN (${over})`, note.end, note.start);
        await tx.runAsync(`UPDATE vows SET talk=? WHERE talk IN (${over})`, note.start, note.end, note.start);
        await tx.runAsync("DELETE FROM written WHERE start < ? AND end > ?", note.end, note.start);
        await tx.runAsync("INSERT OR REPLACE INTO written VALUES (?,?,?,?,?)", note.start, note.end, note.title, JSON.stringify(note.summary), note.tries);
        for (const { text, at } of reminders) {
          await tx.runAsync("INSERT INTO vows(talk,text,at) SELECT ?,?,? WHERE NOT EXISTS (SELECT 1 FROM vows WHERE talk=? AND text=?)",
            note.start, text, at, note.start, text);
        }
      });
    },
    /** Every reminder this phone picked out, newest first, with the conversation it came from. */
    vows: () => db.getAllAsync<Vow & { start: number; end: number; title: string }>(`SELECT vows.*, written.start, written.end, written.title
      FROM vows JOIN written ON written.start=talk WHERE status != 'dismissed' ORDER BY talk DESC, vows.id`),
    settle: (id: number, status: "accepted" | "done" | "dismissed") => db.runAsync("UPDATE vows SET status=? WHERE id=?", status, id),
    async recap(day: number): Promise<Recap | null> {
      const row = await db.getFirstAsync<{ headline: string; points: string; signature: string }>("SELECT * FROM recaps WHERE day=?", day);
      return row && { ...row, points: JSON.parse(row.points) };
    },
    keepRecap: (day: number, { headline, points, signature }: Recap) => db.runAsync("INSERT OR REPLACE INTO recaps VALUES (?,?,?,?)",
      day, headline, JSON.stringify(points), signature),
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
        for (const table of ["pages", "parts", "clips", "marks", "peaks", "written", "vows", "recaps", "chats", "turns", "tasks", "removed", "notes", "work", "archive", "listing", "cursors", "actions"]) {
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
