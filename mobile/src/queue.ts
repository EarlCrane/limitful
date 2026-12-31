/** The local library and upload queue share one durable copy of each page. */

import * as SQLite from "expo-sqlite";

import { archiveSchema } from "./archive";
import { type Queue, pageId } from "./engine";
import type { FlashPage } from "./pendant/protocol";
import { indexPages, library, migrate } from "./library";

/** A line in the app's diary of what it did, mostly so background syncing can be checked afterwards. */
export type Note = { atMs: number; what: string };
const KEEP_NOTES = 500;

type Row = { session: number; idx: number; seq: number; data: Uint8Array };

let opened: ReturnType<typeof connect> | undefined;
export function openQueue() {
  return opened ??= connect().catch(error => { opened = undefined; throw error; });
}

async function connect() {
  const db = await SQLite.openDatabaseAsync("pages.db");
  return prepare(db);
}

/** Give writes a queue. Each exclusive transaction has its own connection, and one that meets another
 *  writer fails at once with "database is locked": `busy_timeout` below does not reach it.
 *  Inside a transaction use only its `txn`: a write to the database itself would wait for ever. */
function oneWriter(raw: SQLite.SQLiteDatabase): SQLite.SQLiteDatabase {
  let last: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(write: () => Promise<T>): Promise<T> => {
    const mine = last.then(write);
    last = mine.catch(() => {});
    return mine;
  };
  return Object.assign(Object.create(raw), {
    execAsync: (sql: string) => inTurn(() => raw.execAsync(sql)),
    runAsync: (sql: string, ...args: SQLite.SQLiteVariadicBindParams) => inTurn(() => raw.runAsync(sql, ...args)),
    withExclusiveTransactionAsync: (task: Parameters<typeof raw.withExclusiveTransactionAsync>[0]) =>
      inTurn(() => raw.withExclusiveTransactionAsync(task)),
  });
}

export async function prepare(raw: SQLite.SQLiteDatabase) {
  const db = oneWriter(raw);
  await db.execAsync(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    PRAGMA busy_timeout = 5000;
    ${archiveSchema}
    CREATE TABLE IF NOT EXISTS pages (
      id TEXT PRIMARY KEY,           -- SHA-256 of the page, as the computer names it
      session INTEGER NOT NULL,
      idx INTEGER NOT NULL,
      seq INTEGER NOT NULL,
      data BLOB,                     -- NULL only for historical upload receipts
      saved_ms INTEGER NOT NULL,
      uploaded_ms INTEGER
    );
    CREATE INDEX IF NOT EXISTS pages_waiting ON pages (uploaded_ms) WHERE uploaded_ms IS NULL;
    CREATE TABLE IF NOT EXISTS work (name TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS notes (at_ms INTEGER NOT NULL, what TEXT NOT NULL);
  `);
  // Nothing ever written here means the app was just installed.
  const seen = await db.getFirstAsync<{ n: number }>("SELECT (SELECT COUNT(*) FROM pages) + (SELECT COUNT(*) FROM notes) AS n");
  const fresh = !seen?.n;
  await migrate(db);

  const marks = (count: number) => Array(count).fill("?").join(",");

  async function keep(pages: FlashPage[], restored: boolean) {
    await db.withExclusiveTransactionAsync(async (txn) => {
      const added = [];
      for (const page of pages) {
        const id = pageId(page), saved_ms = Date.now();
        if (await txn.getFirstAsync("SELECT 1 FROM removed WHERE page=?", id)) continue;
        const { changes } = await txn.runAsync(
          `INSERT INTO pages (id, session, idx, seq, data, saved_ms, uploaded_ms) VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET data=excluded.data WHERE pages.data IS NULL`,
          id, page.session, page.index, page.seq, page.data, saved_ms, restored ? saved_ms : null,
        );
        if (changes) added.push({ id, session: page.session, idx: page.index, data: page.data, saved_ms });
      }
      if (added.length) await indexPages(txn, added);
    });
  }

  const queue: Queue = {
    save: pages => keep(pages, false),

    async pending(maxBytes) {
      const out: FlashPage[] = [];
      let bytes = 0;
      for await (const row of db.getEachAsync<Row>(
        "SELECT session, idx, seq, data FROM pages WHERE uploaded_ms IS NULL ORDER BY rowid",
      )) {
        if (out.length && bytes + row.data.length > maxBytes) break;
        out.push({ index: row.idx, session: row.session, seq: row.seq, data: row.data });
        bytes += row.data.length;
      }
      return out;
    },

    async markUploaded(ids) {
      await db.runAsync("INSERT OR IGNORE INTO work VALUES ('finish')");
      for (let i = 0; i < ids.length; i += 400) {
        const some = ids.slice(i, i + 400);
        await db.runAsync(
          `UPDATE pages SET uploaded_ms = ? WHERE id IN (${marks(some.length)})`,
          Date.now(), ...some,
        );
      }
    },

    async needsFinish() {
      return !!await db.getFirstAsync("SELECT 1 FROM work WHERE name='finish'");
    },
    async finished() {
      await db.runAsync("DELETE FROM work WHERE name='finish'");
    },

    async uploaded(ids) {
      const sent = new Set<string>();
      for (let i = 0; i < ids.length; i += 400) {
        const some = ids.slice(i, i + 400);
        const rows = await db.getAllAsync<{ id: string }>(
          `SELECT id FROM pages WHERE uploaded_ms IS NOT NULL AND id IN (${marks(some.length)})
           UNION ALL SELECT page AS id FROM removed WHERE page IN (${marks(some.length)})`,
          ...some, ...some,
        );
        for (const row of rows) sent.add(row.id);
      }
      return ids.map((id) => sent.has(id));
    },

    async skip(ids) {
      for (let i = 0; i < ids.length; i += 400) {
        const some = ids.slice(i, i + 400);
        await db.runAsync(`INSERT OR IGNORE INTO removed VALUES ${some.map(() => "(?)").join(",")}`, ...some);
      }
    },

    async waiting() {
      const row = await db.getFirstAsync<{ n: number }>("SELECT COUNT(*) AS n FROM pages WHERE uploaded_ms IS NULL");
      return row?.n ?? 0;
    },
  };
  return {
    ...queue, fresh, library: library(db), db,
    restore: (pages: FlashPage[]) => keep(pages, true),
    async note(what: string) {
      await db.runAsync("INSERT INTO notes (at_ms, what) VALUES (?, ?)", Date.now(), what);
      await db.runAsync("DELETE FROM notes WHERE rowid <= (SELECT MAX(rowid) FROM notes) - ?", KEEP_NOTES);
    },

    async notes(limit: number) {
      return db.getAllAsync<Note>("SELECT at_ms AS atMs, what FROM notes ORDER BY rowid DESC LIMIT ?", limit);
    },
  };
}
