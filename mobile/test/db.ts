/// <reference types="node" />
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { SQLiteDatabase } from "expo-sqlite";
import { concat, encodeVarint } from "../src/pendant/protocol";

// Run the phone SQL against SQLite with the same transaction boundary as the Expo adapter.
export function database() {
  const db = new DatabaseSync(":memory:");
  const api = {
    execAsync: (sql: string) => db.exec(sql),
    runAsync: (sql: string, ...args: SQLInputValue[]) => { const r = db.prepare(sql).run(...args); return { changes: r.changes, lastInsertRowId: r.lastInsertRowid }; },
    getAllAsync: (sql: string, ...args: SQLInputValue[]) => db.prepare(sql).all(...args),
    getFirstAsync: (sql: string, ...args: SQLInputValue[]) => db.prepare(sql).get(...args) ?? null,
    getEachAsync: (sql: string) => db.prepare(sql).iterate(),
    async withExclusiveTransactionAsync(run: (tx: unknown) => Promise<void>) {
      db.exec("BEGIN");
      try { await run(api); db.exec("COMMIT"); }
      catch (e) { db.exec("ROLLBACK"); throw e; }
    },
  };
  return api as unknown as SQLiteDatabase;
}

export const time = 1800000000000;
export function sample(index: number, start = time + index * 20) {
  const packet = Uint8Array.of(184,1,2,3,4,5,6,7,8,9);
  const data = concat(Uint8Array.of(8), encodeVarint(start), Uint8Array.of(16,index,26,14,18,12,10,10),packet);
  return { index, session: 1, seq: 0, data };
}
