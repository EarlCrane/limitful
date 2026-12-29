/** A small Ogg Opus writer (RFC 7845), ported from src/limitful/ogg.py. The pendant's own packets, not re-encoded. */

import { concat } from "./pendant/protocol";

const PACKETS_PER_PAGE = 50; // about a second of 20 ms frames
const SERIAL = 0x50454e44;

const table = Uint32Array.from({ length: 256 }, (_, i) => {
  let r = i << 24;
  for (let bit = 0; bit < 8; bit++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1;
  return r >>> 0;
});

function crc(data: Uint8Array): number {
  let sum = 0;
  for (const byte of data) sum = ((sum << 8) ^ table[((sum >>> 24) ^ byte) & 255]) >>> 0;
  return sum;
}

const ascii = (text: string) => Uint8Array.from(text, (letter) => letter.charCodeAt(0));

function page(seq: number, granule: number, flags: number, packets: Uint8Array[]): Uint8Array {
  const lacing: number[] = [];
  for (const packet of packets) {
    for (let left = packet.length; ; left -= 255) {
      lacing.push(Math.min(left, 255));
      if (left < 255) break;
    }
  }
  if (lacing.length > 255) throw new Error("Too many segments for one Ogg page.");
  const head = new Uint8Array(27);
  const view = new DataView(head.buffer);
  head.set(ascii("OggS"));
  head[5] = flags;
  view.setUint32(6, granule >>> 0, true);
  view.setUint32(10, Math.floor(granule / 2 ** 32), true);
  view.setUint32(14, SERIAL, true);
  view.setUint32(18, seq, true);
  head[26] = lacing.length;
  const out = concat(head, Uint8Array.from(lacing), ...packets);
  new DataView(out.buffer, out.byteOffset).setUint32(22, crc(out), true);
  return out;
}

/** `packets` are mono, one 10 or 20 ms frame each, which is all `unpack` lets through. */
export function oggOpus(packets: Uint8Array[]): Uint8Array {
  if (!packets.length) throw new Error("No audio in this recording.");
  const head = new Uint8Array(19);
  head.set(ascii("OpusHead"));
  head[8] = 1;
  head[9] = 1;
  new DataView(head.buffer).setUint32(12, 16000, true);
  const vendor = ascii("limitful");
  const pages = [
    page(0, 0, 2, [head]),
    page(1, 0, 0, [concat(ascii("OpusTags"), Uint8Array.of(vendor.length, 0, 0, 0), vendor, new Uint8Array(4))]),
  ];
  let granule = 0;
  for (let at = 0; at < packets.length; at += PACKETS_PER_PAGE) {
    const some = packets.slice(at, at + PACKETS_PER_PAGE);
    for (const packet of some) granule += packet[0] & 8 ? 960 : 480;
    pages.push(page(pages.length, granule, at + PACKETS_PER_PAGE >= packets.length ? 4 : 0, some));
  }
  return concat(...pages);
}
