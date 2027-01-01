/** Sample recordings, for looking around without a pendant. Kept apart by a session no pendant uses, and never uploaded. */

import { samples } from "./demo-audio";
import { shiftDay } from "./dates";
import { fromBase64 } from "./pendant/bytes";
import { type FlashPage, concat, encodeVarint } from "./pendant/protocol";
import type { openQueue } from "./queue";

const SESSION = -1;
const FRAMES = 72; // about as many as the pendant puts on a page
const REMINDER = "Send Elena the pilot proposal and the security questionnaire by Friday";

type Store = Awaited<ReturnType<typeof openQueue>>;
const field = (tag: number, body: Uint8Array) => concat(Uint8Array.of(tag), encodeVarint(body.length), body);

function packetsOf(audio: string): Uint8Array[] {
  const bytes = fromBase64(audio);
  const out: Uint8Array[] = [];
  for (let at = 0; at < bytes.length; at += 1 + bytes[at]) out.push(bytes.subarray(at + 1, at + 1 + bytes[at]));
  return out;
}

export async function addDemo(queue: Store, now = Date.now()): Promise<void> {
  await removeDemo(queue);
  let at = new Date(shiftDay(now, -1)).setHours(10, 5, 0, 0);
  let index = 0;
  for (const sample of samples) {
    const packets = packetsOf(sample.audio);
    const pages: FlashPage[] = [];
    for (let i = 0; i < packets.length; i += FRAMES) {
      const audio = concat(...packets.slice(i, i + FRAMES).map((packet) => field(0x22, packet)));
      const data = concat(Uint8Array.of(8), encodeVarint(at + i * 20), Uint8Array.of(16), encodeVarint(at % 1e8 + i * 20),
        field(0x1a, concat(Uint8Array.of(8, 0), field(0x12, audio))));
      pages.push({ index: index++, session: SESSION, seq: 0, data });
    }
    await queue.restore(pages);
    await queue.db.runAsync("UPDATE clips SET title=?, transcript=? WHERE session=? AND start=?",
      sample.title, sample.transcript, SESSION, at);
    at += packets.length * 20 + 2.5 * 3_600_000; // long enough apart to be conversations of their own
    index += 10; // a gap, so the next one is its own recording
  }
  await queue.library.add(REMINDER);
}

export async function removeDemo({ db }: Store): Promise<void> {
  await db.withExclusiveTransactionAsync(async (tx) => {
    await tx.runAsync("DELETE FROM parts WHERE clip IN (SELECT id FROM clips WHERE session=?)", SESSION);
    await tx.runAsync("DELETE FROM clips WHERE session=?", SESSION);
    await tx.runAsync("DELETE FROM pages WHERE session=?", SESSION);
    await tx.runAsync("DELETE FROM tasks WHERE text=?", REMINDER);
  });
}
