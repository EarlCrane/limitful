/** Pages kept on the phone, in SQLite, until the computer has them. */

import * as SQLite from "expo-sqlite";

import { type Queue, pageId } from "./engine";
import type { FlashPage } from "./pendant/protocol";

const KEEP_SENT_DAYS = 60; // how long a page is remembered as passed on, so it is never sent twice

/** A line in the app's diary of what it did, mostly so background syncing can be checked afterwards. */
export type Note = { atMs: number; what: string };
const KEEP_NOTES = 500;

type Row = { session: number; idx: number; seq: number; data: Uint8Array };

export async function openQueue(): Promise<Queue & { clear(): Promise<void>; note(what: string): Promise<void>; notes(limit: number): Promise<Note[]>; fresh: boolean }> {
  const db = await SQLite.openDatabaseAsync("pages.db");
  await db.execAsync(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS pages (
      id TEXT PRIMARY KEY,           -- SHA-256 of the page, as the computer names it
      session INTEGER NOT NULL,
      idx INTEGER NOT NULL,
      seq INTEGER NOT NULL,
      data BLOB,                     -- dropped once the computer has the page
      saved_ms INTEGER NOT NULL,
      uploaded_ms INTEGER
    );
    CREATE INDEX IF NOT EXISTS pages_waiting ON pages (uploaded_ms) WHERE uploaded_ms IS NULL;
    CREATE TABLE IF NOT EXISTS notes (at_ms INTEGER NOT NULL, what TEXT NOT NULL);
  `);
  // Nothing ever written here means the app was just installed.
  const seen = await db.getFirstAsync<{ n: number }>("SELECT (SELECT COUNT(*) FROM pages) + (SELECT COUNT(*) FROM notes) AS n");
  const fresh = !seen?.n;
  await db.runAsync("DELETE FROM pages WHERE uploaded_ms < ?", Date.now() - KEEP_SENT_DAYS * 86_400_000);

  const marks = (count: number) => Array(count).fill("?").join(",");

  return {
    fresh,

    async save(pages) {
      await db.withExclusiveTransactionAsync(async (txn) => {
        for (const page of pages) {
          await txn.runAsync(
            "INSERT OR IGNORE INTO pages (id, session, idx, seq, data, saved_ms) VALUES (?, ?, ?, ?, ?, ?)",
            pageId(page), page.session, page.index, page.seq, page.data, Date.now(),
          );
        }
      });
    },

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
      for (let i = 0; i < ids.length; i += 500) {
        const some = ids.slice(i, i + 500);
        await db.runAsync(
          `UPDATE pages SET uploaded_ms = ?, data = NULL WHERE id IN (${marks(some.length)})`,
          Date.now(), ...some,
        );
      }
    },

    async uploaded(ids) {
      const sent = new Set<string>();
      for (let i = 0; i < ids.length; i += 500) {
        const some = ids.slice(i, i + 500);
        const rows = await db.getAllAsync<{ id: string }>(
          `SELECT id FROM pages WHERE uploaded_ms IS NOT NULL AND id IN (${marks(some.length)})`,
          ...some,
        );
        for (const row of rows) sent.add(row.id);
      }
      return ids.map((id) => sent.has(id));
    },

    async waiting() {
      const row = await db.getFirstAsync<{ n: number }>("SELECT COUNT(*) AS n FROM pages WHERE uploaded_ms IS NULL");
      return row?.n ?? 0;
    },

    async note(what) {
      await db.runAsync("INSERT INTO notes (at_ms, what) VALUES (?, ?)", Date.now(), what);
      await db.runAsync("DELETE FROM notes WHERE rowid <= (SELECT MAX(rowid) FROM notes) - ?", KEEP_NOTES);
    },

    async notes(limit) {
      return db.getAllAsync<Note>("SELECT at_ms AS atMs, what FROM notes ORDER BY rowid DESC LIMIT ?", limit);
    },

    /** Forget which pages were passed on. Pages still waiting are kept. */
    async clear() {
      await db.runAsync("DELETE FROM pages WHERE uploaded_ms IS NOT NULL");
    },
  };
}
