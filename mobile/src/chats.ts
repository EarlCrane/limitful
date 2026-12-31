/** Questions and their answers, kept on this phone as chats. Apart from the screens so it can be tested. */

import type { SQLiteDatabase } from "expo-sqlite";
import type { Answer, Said } from "./archive";
import { ask } from "./ask";
import type { Claude, Message } from "./claude";
import type { Linked, Local } from "./shelf";
import { unsourced } from "./words";

/** Who answered: this phone, with the person's Claude key, or the linked computer. */
export type By = "phone" | "computer";
export type Turn = { id: number; question: string; answer: string; lines: Record<string, Said>; by: By; at: number };
export type Chat = { id: number; title: string; used: number; total: number };
type Row = { id: number; theirs: number | null; owner: string | null };

/** How many questions back a new one is read with. */
const REMEMBERED = 20;

export function chats(db: SQLiteDatabase) {
  return {
    /** Every chat, last used first. */
    list: () => db.getAllAsync<Chat>("SELECT id, title, used, (SELECT count(*) FROM turns WHERE chat=chats.id) AS total FROM chats ORDER BY used DESC, id DESC"),
    async turns(chat: number): Promise<Turn[]> {
      const rows = await db.getAllAsync<Omit<Turn, "lines"> & { lines: string }>("SELECT id,question,answer,lines,by,at FROM turns WHERE chat=? ORDER BY id", chat);
      return rows.map((row) => ({ ...row, lines: JSON.parse(row.lines) }));
    },
    /** The computer's number for a chat, if everything in it was asked there. */
    async theirs(chat: number, owner: string): Promise<number | null> {
      const row = await db.getFirstAsync<Row>("SELECT id,theirs,owner FROM chats WHERE id=?", chat);
      return row?.owner === owner ? row.theirs : null;
    },
    async keep(chat: number | null, turn: Omit<Turn, "id">, theirs: number | null, owner: string | null): Promise<number> {
      let id = chat;
      await db.withExclusiveTransactionAsync(async (tx) => {
        const known = chat !== null && await tx.getFirstAsync("SELECT 1 FROM chats WHERE id=?", chat);
        if (known) await tx.runAsync("UPDATE chats SET used=?, theirs=?, owner=? WHERE id=?", turn.at, theirs, owner, chat);
        else id = (await tx.runAsync("INSERT INTO chats(title,used,theirs,owner) VALUES (?,?,?,?)", turn.question.slice(0, 200), turn.at, theirs, owner)).lastInsertRowId;
        await tx.runAsync("INSERT INTO turns(chat,question,answer,lines,by,at) VALUES (?,?,?,?,?,?)", id, turn.question, turn.answer, JSON.stringify(turn.lines), turn.by, turn.at);
      });
      return id!;
    },
    async remove(chat: number) {
      await db.withExclusiveTransactionAsync(async (tx) => {
        await tx.runAsync("DELETE FROM turns WHERE chat=?", chat);
        await tx.runAsync("DELETE FROM chats WHERE id=?", chat);
      });
    },
  };
}

/** Whether the computer can take another question in this chat. It has read only what was asked there. */
export async function computerCan(local: Local, linked: Linked, chat: number | null): Promise<boolean> {
  return !!linked && (chat === null || await chats(local.db).theirs(chat, linked.owner) !== null);
}

export type Asked = { chat: number | null; question: string; by: By; step?(what: string): void; signal?: AbortSignal };

/** Answer a question, reading it with what came before it in its chat, and keep both. Nothing is kept of one that failed or was stopped. */
export async function answerIn(local: Local, linked: Linked, claude: Claude | null, { chat, question, by, step, signal }: Asked): Promise<number> {
  const kept = chats(local.db);
  let found: Answer, theirs: number | null = null, owner: string | null = null;
  if (by === "computer") {
    if (!linked) throw new Error("No computer is linked any more.");
    if (!await computerCan(local, linked, chat)) throw new Error("Your computer has not read this chat. Start a new one to ask it.");
    const { chat: number, ...answer } = await linked.ask(question, { chat: chat === null ? null : await kept.theirs(chat, linked.owner), step, signal });
    [found, theirs, owner] = [answer, number, linked.owner];
  } else {
    if (!claude) throw new Error("Add a Claude key to ask from this phone.");
    const earlier = chat === null ? [] : (await kept.turns(chat)).slice(-REMEMBERED);
    // Lines are numbered afresh for each question, so the old numbers would name the wrong ones.
    const before = earlier.flatMap((turn): Message[] => [{ role: "user", content: turn.question }, { role: "assistant", content: unsourced(turn.answer).trim() || "No answer." }]);
    found = await ask(local, linked, { ...claude, signal }, question, step, before);
  }
  if (signal?.aborted) throw new Error("Stopped.");
  return kept.keep(chat, { question, answer: found.answer, lines: found.lines ?? {}, by, at: Date.now() }, theirs, owner);
}
