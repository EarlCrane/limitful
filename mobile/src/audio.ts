import { concat, decodeVarint } from "./pendant/protocol";

// Same set as protocol.py. Only mono, single-frame 10 or 20 ms packets.
const toc = new Set([0xb8, 0x78, 0xf8, 0xb0, 0x70, 0xf0]);

export function unpack(data: Uint8Array) {
  let at = 0, timestamp = 0, uptime = 0;
  if (data[at] === 8) [timestamp, at] = decodeVarint(data, at + 1);
  if (data[at] === 16) [uptime, at] = decodeVarint(data, at + 1);
  const packets: Uint8Array[] = [];
  let duration = 0;
  function fields(pos: number, end: number, depth: number) {
    if (depth > 12) return;
    while (pos < end - 1) {
      const tag = data[pos++];
      if ((tag & 7) === 0) {
        [, pos] = decodeVarint(data, pos);
        continue;
      }
      if ((tag & 7) !== 2) return;
      const [size, start] = decodeVarint(data, pos);
      pos = start + size;
      if (pos > end) return;
      if (depth === 0) {
        if (tag === 18) fields(start, pos, 1);
      } else if (size >= 10 && size <= 200 && toc.has(data[start])) {
        packets.push(data.subarray(start, pos));
        duration += data[start] & 8 ? 20 : 10;
      } else if (size > 10) fields(start, pos, depth + 1);
    }
  }
  while (at < data.length - 2) {
    if (data[at++] !== 26) continue;
    const [size, start] = decodeVarint(data, at);
    at = start + size;
    if (at > data.length) break;
    fields(start, at, 0);
  }
  return { timestamp, uptime, duration, packets };
}

export function wav(pcm: Uint8Array[]) {
  const size = pcm.reduce((n, p) => n + p.length, 0);
  if (!size) throw new Error("No decodable audio in this recording.");
  const head = new Uint8Array(44);
  const view = new DataView(head.buffer);
  const word = (offset: number, value: number) => view.setUint32(offset, value, true);
  head.set([82,73,70,70], 0); // RIFF
  word(4, size + 36);
  head.set([87,65,86,69,102,109,116,32], 8); // WAVEfmt
  word(16, 16);
  word(20, 0x00010001); // mono, PCM
  word(24, 16000);
  word(28, 32000);
  word(32, 0x00100002); // 16 bits, two bytes per sample
  head.set([100,97,116,97], 36);
  word(40, size);
  return concat(head, ...pcm);
}

// Peak envelope of the decoded mono, 16-bit little-endian samples.
export function envelope(pcm: Uint8Array[], count: number) {
  const peaks = Array<number>(count).fill(0);
  const bytes = pcm.reduce((sum, chunk) => sum + chunk.length, 0);
  let offset = 0;
  for (const chunk of pcm) {
    const view = new DataView(chunk.buffer, chunk.byteOffset, chunk.length);
    for (let i = 0; i + 1 < chunk.length; i += 2) {
      const bucket = Math.floor(count * (offset + i) / bytes);
      peaks[bucket] = Math.max(peaks[bucket], Math.abs(view.getInt16(i, true)));
    }
    offset += chunk.length;
  }
  const max = Math.max(1, ...peaks);
  return peaks.map(p => Math.sqrt(p / max));
}
