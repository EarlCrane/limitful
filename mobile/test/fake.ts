/** A pretend pendant, phone queue and computer, for the sync and engine tests. */

import { type Computer, type Connection, type Queue, type Radio, type Reading, SignedOut, Unreachable, pageId } from "../src/engine";
import { type FlashPage, concat, decodeVarint, encodePages, encodeVarint, parseBlePacket } from "../src/pendant/protocol";
import type { Link } from "../src/pendant/sync";

const vi = (tag: number, value: number) => concat(Uint8Array.of(tag), encodeVarint(value));
const ld = (tag: number, body: Uint8Array) => concat(Uint8Array.of(tag), encodeVarint(body.length), body);

export function page(index: number, session = 7): FlashPage {
  const data = concat(vi(0x08, 1_800_000_000_000 + index * 1450), Uint8Array.from({ length: 60 }, (_, i) => (index + i) % 251));
  return { index, session, seq: 0, data };
}

export class FakePendant implements Link {
  onNotify: ((data: Uint8Array) => void) | null = null;
  pages: FlashPage[] = [];
  /** Commands received, as [field, first value]. */
  commands: [number, number][] = [];
  clockMs: number | null = null;
  up = true;
  paired = true;
  /** Drop the link after sending this many pages. */
  dropAfter = Infinity;
  /** Leave these page indexes out when sending, as if they were lost in the air. */
  lose = new Set<number>();
  /** Before these page indexes, say something that is not a page, as a recording pendant does. */
  chatter = new Set<number>();
  free = 100_000;
  /** Sending audio as it hears it, as asked. */
  live = false;
  brightness: number | null = null;

  /** Hear something: in live mode the pendant sends it on. */
  hear(): void {
    if (this.live) this.notify(Uint8Array.of(0x1a, 0x02, 0x01, 0x02));
  }
  private sent = 0;
  private out = 0;

  connected(): boolean {
    return this.up;
  }

  async write(packet: Uint8Array): Promise<void> {
    if (!this.up) throw new Error("not connected");
    if (!this.paired) throw new Error("Encryption is insufficient");
    const payload = parseBlePacket(packet)!.payload;
    const [tag, afterTag] = decodeVarint(payload, 0);
    const [length, start] = decodeVarint(payload, afterTag);
    const body = payload.subarray(start, start + length);
    const field = tag >> 3;
    const first = body.length ? decodeVarint(body, 1)[0] : 0;
    this.commands.push([field, first]);
    if (field === 6) this.clockMs = first;
    if (field === 21) queueMicrotask(() => this.notify(this.statusBytes()));
    if (field === 7) this.pages = this.pages.filter((p) => p.index > first);
    if (field === 8) this.live = first === 0 && decodeVarint(body, 3)[0] === 1;
    if (field === 26) this.brightness = first;
    if (field === 8 && first === 1) setTimeout(() => this.pour(), 0);
  }

  private statusBytes(): Uint8Array {
    const oldest = this.pages[0]?.index ?? 1;
    const newest = this.pages.at(-1)?.index ?? 0;
    const storage = concat(vi(0x08, oldest), vi(0x10, newest), vi(0x18, 7), vi(0x20, this.free), vi(0x28, 200_000));
    return ld(0x22, ld(0x2a, ld(0x2a, storage)));
  }

  private notify(payload: Uint8Array): void {
    if (!this.up) return;
    // Split in two, as a real notification over a small MTU would be.
    const half = Math.ceil(payload.length / 2);
    const index = this.out++;
    for (const [seq, chunk] of [payload.subarray(0, half), payload.subarray(half)].entries()) {
      this.onNotify?.(concat(vi(0x08, index), vi(0x10, seq), vi(0x18, 2), ld(0x22, chunk)));
    }
  }

  private pour(): void {
    for (const each of [...this.pages]) {
      if (!this.up) return;
      if (this.sent >= this.dropAfter) {
        this.up = false;
        return;
      }
      this.sent += 1;
      if (this.chatter.has(each.index)) this.notify(this.statusBytes());
      if (!this.lose.has(each.index)) this.notify(encodePages([each]));
    }
  }

  /** As after a reconnect. */
  again(): void {
    this.up = true;
    this.sent = 0;
    this.dropAfter = Infinity;
    this.commands = [];
  }
}

export class FakeRadio implements Radio {
  opened = 0;
  near = true;
  /** Whether a connection can be left open between passes, as the phone's can. */
  holds = false;
  rested = 0;
  closed = 0;
  constructor(public pendant: FakePendant) {}

  async find() {
    if (!this.near) return null;
    return {
      open: async (): Promise<Connection> => {
        this.opened += 1;
        this.pendant.up = true;
        return {
          link: this.pendant, battery: async () => 81,
          close: async () => { this.closed += 1; this.pendant.up = false; },
          ...(this.holds ? { rest: async () => void (this.rested += 1) } : {}),
        };
      },
    };
  }

  refused(err: unknown): boolean {
    return /encryption/i.test(String(err));
  }
}

export class MemoryQueue implements Queue {
  rows = new Map<string, { page: FlashPage; uploaded: boolean }>();

  async save(pages: FlashPage[]) {
    for (const each of pages) if (!this.rows.has(pageId(each))) this.rows.set(pageId(each), { page: each, uploaded: false });
  }
  async pending(maxBytes: number) {
    const out: FlashPage[] = [];
    let bytes = 0;
    for (const row of this.rows.values()) {
      if (row.uploaded) continue;
      if (out.length && bytes + row.page.data.length > maxBytes) break;
      out.push(row.page);
      bytes += row.page.data.length;
    }
    return out;
  }
  async markUploaded(ids: string[]) {
    for (const id of ids) this.rows.get(id)!.uploaded = true;
  }
  async uploaded(ids: string[]) {
    return ids.map((id) => this.rows.get(id)?.uploaded ?? false);
  }
  async waiting() {
    return [...this.rows.values()].filter((row) => !row.uploaded).length;
  }
}

export class FakeComputer implements Computer {
  has: number[] = [];
  finished = 0;
  state: "ok" | "unreachable" | "signed_out" = "ok";

  private check() {
    if (this.state === "unreachable") throw new Unreachable("no route");
    if (this.state === "signed_out") throw new SignedOut("401");
  }
  async upload(pages: FlashPage[]) {
    this.check();
    this.has.push(...pages.map((p) => p.index));
  }
  readings: Reading[] = [];
  async report(reading: Reading) {
    this.check();
    this.readings.push(reading);
  }
  async finish() {
    this.check();
    this.finished += 1;
  }
}
