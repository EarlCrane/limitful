// expo-sqlite, as sql.js: the app's own queries run against a real SQLite, in memory.
import initSqlJs from "sql.js/dist/sql-wasm.js";

const flat = (args: any[]) => (args.length === 1 && Array.isArray(args[0]) ? args[0] : args).map((v: any) => v === undefined ? null : v);

export async function openDatabaseAsync() {
  const SQL = await initSqlJs({ locateFile: () => "/video/sql-wasm.wasm" });
  const db = new SQL.Database();
  let turn: Promise<unknown> = Promise.resolve();
  const api = {
    async execAsync(sql: string) { db.exec(sql); },
    async runAsync(sql: string, ...args: any[]) {
      db.run(sql, flat(args));
      return { changes: db.getRowsModified(), lastInsertRowId: Number(db.exec("SELECT last_insert_rowid()")[0].values[0][0]) };
    },
    async getAllAsync(sql: string, ...args: any[]) {
      const statement = db.prepare(sql, flat(args)), rows: any[] = [];
      while (statement.step()) rows.push(statement.getAsObject());
      statement.free();
      return rows;
    },
    async getFirstAsync(sql: string, ...args: any[]) { return (await api.getAllAsync(sql, ...args))[0] ?? null; },
    async *getEachAsync(sql: string, ...args: any[]) { yield* await api.getAllAsync(sql, ...args); },
    withExclusiveTransactionAsync(work: (tx: any) => Promise<void>) {
      const mine = turn.then(async () => {
        db.exec("BEGIN");
        try { await work(api); db.exec("COMMIT"); } catch (error) { db.exec("ROLLBACK"); throw error; }
      });
      turn = mine.catch(() => {});
      return mine;
    },
  };
  return api;
}
