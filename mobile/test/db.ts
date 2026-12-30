/// <reference types="node" />
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { SQLiteDatabase } from "expo-sqlite";
import { concat, encodeVarint } from "../src/pendant/protocol";

const folder = mkdtempSync(join(tmpdir(), "limitful-"));
process.on("exit", () => rmSync(folder, { recursive: true, force: true }));
let made = 0;

// Run the phone SQL against SQLite as the Expo adapter does: each exclusive transaction has a connection
// of its own, which does not wait for a lock, so two writers at once fail here as they do on a phone.
export function database() {
  const path = join(folder, `${made++}.db`);
  const connect = () => {
    const db = new DatabaseSync(path);
    return { close: () => db.close(), api: {
      execAsync: async (sql: string) => db.exec(sql),
      runAsync: async (sql: string, ...args: SQLInputValue[]) => { const r = db.prepare(sql).run(...args); return { changes: r.changes, lastInsertRowId: r.lastInsertRowid }; },
      getAllAsync: async (sql: string, ...args: SQLInputValue[]) => db.prepare(sql).all(...args),
      getFirstAsync: async (sql: string, ...args: SQLInputValue[]) => db.prepare(sql).get(...args) ?? null,
      getEachAsync: (sql: string) => db.prepare(sql).iterate(),
    } };
  };
  return { ...connect().api,
    async withExclusiveTransactionAsync(run: (tx: unknown) => Promise<void>) {
      const { api: tx, close } = connect();
      try {
        await tx.execAsync("BEGIN");
        await run(tx);
        await tx.execAsync("COMMIT");
      } catch (e) {
        await tx.execAsync("ROLLBACK").catch(() => {});
        throw e;
      } finally { close(); }
    },
  } as unknown as SQLiteDatabase;
}

export const time = 1800000000000;
export function sample(index: number, start = time + index * 20) {
  const packet = Uint8Array.of(184,1,2,3,4,5,6,7,8,9);
  const data = concat(Uint8Array.of(8), encodeVarint(start), Uint8Array.of(16,index,26,14,18,12,10,10),packet);
  return { index, session: 1, seq: 0, data };
}
