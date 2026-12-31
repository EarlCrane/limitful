// src/ble.ts, with the pretend pendant from the app's own tests in place of Bluetooth. The sync itself is the app's.
import { FakePendant, FakeRadio } from "../../../../mobile/test/fake";
import { encodePages, encodeVarint, concat } from "../../../../mobile/src/pendant/protocol";
import { clips } from "../recordings";

export type Wake = "reconnected" | "disconnected" | "battery";
const PAGE_MS = 1440, PACKET_MS = 20;
const vi = (tag: number, value: number) => concat(Uint8Array.of(tag), encodeVarint(value));
const ld = (tag: number, body: Uint8Array) => concat(Uint8Array.of(tag), encodeVarint(body.length), body);

/** A page as the pendant writes it: when it was heard, then packets that look like Opus and hold nothing. */
function page(index: number, session: number, at: number, ms: number) {
  const packet = ld(0x0a, Uint8Array.from({ length: 12 }, (_, i) => i ? (index * 7 + i) % 251 : 0xb8));
  const packets = Array.from({ length: Math.round(ms / PACKET_MS) }, () => ld(0x1a, ld(0x12, packet)));
  return { index, session, seq: 0, data: concat(vi(0x08, at), vi(0x10, index * PAGE_MS), ...packets) };
}

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

class Pendant extends FakePendant {
  free = 94_600;
  /** Hand pages over a few at a time, so there is a sync to watch. */
  async pour() {
    const me = this as any;
    const all = [...me.pages];
    const step = Math.max(1, Math.ceil(all.length / 60));
    for (let i = 0; i < all.length; i += step) {
      for (const each of all.slice(i, i + step)) me.notify(encodePages([each]));
      await wait(40);
    }
  }
}

const pendant = new Pendant();
let index = 1;
clips.forEach((clip, session) => {
  for (let ms = 0; ms < clip.seconds * 1000; ms += PAGE_MS) {
    pendant.pages.push(page(index++, session + 1, clip.start + ms, Math.min(PAGE_MS, clip.seconds * 1000 - ms)));
  }
  index += 5;
});

class Radio extends FakeRadio {
  holds = true;
  async find() { await wait(500); const found = await super.find(); return found && { open: async () => { await wait(500); return found.open(); } }; }
}
export const radio = new Radio(pendant);
let known: string | null = null;
export const onWake = (_: (why: Wake) => void) => () => {};
export const remember = (id: string | null) => { known = id; };
export const remembered = () => known;
export const watch = () => {};
export const letGo = async () => {};
