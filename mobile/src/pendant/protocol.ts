/**
 * Wire codec for the Limitless Pendant's protobuf-over-BLE protocol.
 *
 * A TypeScript port of src/limitful/protocol.py, which explains the format. The two are
 * held together by test/vectors.json: the Python tests write it and the tests here read it.
 * Pure functions, no I/O.
 */

export const SERVICE_UUID = "632de001-604c-446b-a80f-7963e950f3fb";
export const TX_CHAR_UUID = "632de002-604c-446b-a80f-7963e950f3fb"; // phone -> pendant (write)
export const RX_CHAR_UUID = "632de003-604c-446b-a80f-7963e950f3fb"; // pendant -> phone (notify)
export const BATTERY_SERVICE_UUID = "0000180f-0000-1000-8000-00805f9b34fb";
export const BATTERY_CHAR_UUID = "00002a19-0000-1000-8000-00805f9b34fb";

/** A flash page holds about this much audio (measured: 1.4 to 1.5 s). */
export const PAGE_SECONDS = 1.45;

const MAX_VARINT_BYTES = 10;

// Timestamps do not fit in 32 bits, so varints are built with arithmetic, not bit shifts.
// Numbers are exact up to 2^53, far past any millisecond timestamp or page index.

export function encodeVarint(value: number): Uint8Array {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError("varint must be a non-negative integer");
  const out: number[] = [];
  while (value > 0x7f) {
    out.push((value % 0x80) | 0x80);
    value = Math.floor(value / 0x80);
  }
  out.push(value);
  return Uint8Array.from(out);
}

/** Returns [value, next position]. Reads at most 10 bytes. */
export function decodeVarint(data: Uint8Array, pos: number): [number, number] {
  let result = 0;
  let scale = 1;
  for (let read = 0; pos < data.length && read < MAX_VARINT_BYTES; read++) {
    const byte = data[pos++];
    result += (byte & 0x7f) * scale;
    if (!(byte & 0x80)) break;
    scale *= 0x80;
  }
  return [result, pos];
}

export function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

const intField = (field: number, value: number) => concat(encodeVarint(field * 8), encodeVarint(value));
const bytesField = (field: number, value: Uint8Array) =>
  concat(encodeVarint(field * 8 + 2), encodeVarint(value.length), value);

/**
 * Builds command packets, owning the per-connection counters. Make a new one for every
 * connection: the pendant treats a reconnect as a new protocol session.
 */
export class CommandEncoder {
  private messageIndex = 0;
  private requestId = 0;

  private command(field: number, body: Uint8Array): Uint8Array {
    this.requestId += 1;
    const trailer = concat(intField(1, this.requestId), intField(2, 0));
    const payload = concat(bytesField(field, body), bytesField(30, trailer));
    const packet = concat(intField(1, this.messageIndex), intField(2, 0), intField(3, 1), bytesField(4, payload));
    this.messageIndex += 1;
    return packet;
  }

  /** Set the pendant clock (ms since the Unix epoch). */
  setTime(timestampMs: number): Uint8Array {
    return this.command(6, intField(1, timestampMs));
  }

  /**
   * download: push stored pages to the phone. realtime: send audio as it is heard, while
   * still recording to flash. Neither: record to flash and say nothing, the resting state.
   */
  setMode(download: boolean, realtime: boolean): Uint8Array {
    return this.command(8, concat(intField(1, Number(download)), intField(2, Number(realtime))));
  }

  /** Tell the pendant pages up to this index are safe. IT DELETES THEM. */
  acknowledge(upToIndex: number): Uint8Array {
    return this.command(7, intField(1, upToIndex));
  }

  getStatus(): Uint8Array {
    return this.command(21, new Uint8Array(0));
  }

  /** Wake the pendant from the idle mode stopRecording puts it in. */
  startRecording(): Uint8Array {
    return this.command(17, new Uint8Array(0));
  }

  /** Stop recording until told to start, or until the pendant's button is held. */
  stopRecording(): Uint8Array {
    return this.command(18, new Uint8Array(0));
  }

  /** How bright the pendant's light is, 0 (off) to 100. */
  setLedBrightness(percent: number): Uint8Array {
    return this.command(26, intField(1, Math.max(0, Math.min(100, Math.round(percent)))));
  }
}

export type BlePacket = { index: number; seq: number; numFrags: number; payload: Uint8Array };

export function parseBlePacket(data: Uint8Array): BlePacket | null {
  let pos = 0;
  let index: number | null = null;
  let numFrags: number | null = null;
  let seq = 0;
  let payload: Uint8Array | null = null;
  while (pos < data.length) {
    const tag = data[pos++];
    const field = tag >> 3;
    const wire = tag & 0x07;
    if (wire === 0) {
      let value: number;
      [value, pos] = decodeVarint(data, pos);
      if (field === 1) index = value;
      else if (field === 2) seq = value;
      else if (field === 3) numFrags = value;
    } else if (wire === 2) {
      let length: number;
      [length, pos] = decodeVarint(data, pos);
      if (length > data.length - pos) {
        if (field === 4) return null;
        break;
      }
      if (field === 4) payload = data.slice(pos, pos + length);
      pos += length;
    } else {
      break;
    }
  }
  if (index === null || numFrags === null || payload === null) return null;
  return { index, seq, numFrags, payload };
}

/** Joins fragmented payloads. Feed packets; get a payload when one is complete. */
export class Reassembler {
  private pending = new Map<number, Map<number, Uint8Array>>();

  constructor(private maxPending = 64) {}

  add(packet: BlePacket): Uint8Array | null {
    let fragments = this.pending.get(packet.index);
    if (!fragments) this.pending.set(packet.index, (fragments = new Map()));
    fragments.set(packet.seq, packet.payload);
    if (fragments.size < packet.numFrags) {
      while (this.pending.size > this.maxPending) {
        this.pending.delete(this.pending.keys().next().value as number); // drop the oldest
      }
      return null;
    }
    this.pending.delete(packet.index);
    const parts: Uint8Array[] = [];
    for (let i = 0; i < packet.numFrags; i++) parts.push(fragments.get(i) ?? new Uint8Array(0));
    return concat(...parts);
  }

  clear(): void {
    this.pending.clear();
  }
}

/** One page of the pendant's flash. `data` is kept whole: the computer cuts the audio out of it. */
export type FlashPage = { index: number; session: number; seq: number; data: Uint8Array };

/** Every StorageBuffer (field 2) in a reassembled payload. */
export function parsePendantMessage(payload: Uint8Array): FlashPage[] {
  const pages: FlashPage[] = [];
  let pos = 0;
  while (pos < payload.length) {
    const tag = payload[pos++];
    const field = tag >> 3;
    const wire = tag & 0x07;
    if (wire === 2) {
      let length: number;
      [length, pos] = decodeVarint(payload, pos);
      if (length > payload.length - pos) break;
      if (field === 2) {
        const page = parseStorageBuffer(payload.subarray(pos, pos + length));
        if (page) pages.push(page);
      }
      pos += length;
    } else if (wire === 0) {
      [, pos] = decodeVarint(payload, pos);
    } else {
      pos += 1;
    }
  }
  return pages;
}

function parseStorageBuffer(buf: Uint8Array): FlashPage | null {
  let pos = 0;
  let session = 0; // fields holding zero are left out on the wire
  let seq = 0;
  let index = 0;
  let data: Uint8Array | null = null;
  while (pos < buf.length) {
    const tag = buf[pos++];
    const field = tag >> 3;
    const wire = tag & 0x07;
    if (wire === 0) {
      let value: number;
      [value, pos] = decodeVarint(buf, pos);
      if (field === 2) session = value;
      else if (field === 4) seq = value;
      else if (field === 5) index = value;
    } else if (wire === 2) {
      let length: number;
      [length, pos] = decodeVarint(buf, pos);
      if (length > buf.length - pos) break;
      if (field === 6) data = buf.slice(pos, pos + length);
      pos += length;
    } else {
      pos += 1;
    }
  }
  return data && data.length ? { index, session, seq, data } : null;
}

/**
 * Pages as the pendant itself sends them, one StorageBuffer after another. This is what
 * the computer takes at /api/pages, so it reads them with the parser it already has.
 */
export function encodePages(pages: FlashPage[]): Uint8Array {
  return concat(
    ...pages.map((page) =>
      bytesField(
        2,
        concat(
          page.session ? intField(2, page.session) : new Uint8Array(0),
          page.seq ? intField(4, page.seq) : new Uint8Array(0),
          page.index ? intField(5, page.index) : new Uint8Array(0),
          bytesField(6, page.data),
        ),
      ),
    ),
  );
}

/** When the page was recorded by the pendant's clock (ms), or 0 if it does not say. */
export function pageTimestampMs(data: Uint8Array): number {
  return data.length && data[0] === 0x08 ? decodeVarint(data, 1)[0] : 0;
}

export type StorageState = {
  oldestFlashPage: number;
  newestFlashPage: number;
  currentStorageSession: number;
  freeCapturePages: number;
  totalCapturePages: number;
};

export const pageCount = (state: StorageState) => Math.max(0, state.newestFlashPage - state.oldestFlashPage + 1);

/**
 * Finished pages the pendant holds. The newest it counts is the one it is still writing: its
 * free space (total less free) comes to this and not to pageCount, recording or stopped.
 */
export const storedPages = (state: StorageState) => Math.max(0, state.newestFlashPage - state.oldestFlashPage);

/** Find a DeviceStatus (0x22 -> 0x2a -> 0x2a storage struct) in a notification. */
export function parseDeviceStatus(data: Uint8Array): StorageState | null {
  const n = data.length;
  if (n < 20) return null;
  let pos = 0;
  while (pos < n - 5) {
    if (data[pos] !== 0x22) {
      pos += 1;
      continue;
    }
    let payloadLen: number;
    [payloadLen, pos] = decodeVarint(data, pos + 1);
    if (payloadLen < 10 || payloadLen > n - pos) return null;
    const payloadEnd = pos + payloadLen;
    let inner = pos;
    while (inner < payloadEnd - 5) {
      if (data[inner] !== 0x2a) {
        inner += 1;
        continue;
      }
      let statusLen: number;
      [statusLen, inner] = decodeVarint(data, inner + 1);
      if (statusLen < 5 || statusLen > 500 || statusLen > n - inner) return null;
      return parseStorageState(data, inner, inner + statusLen);
    }
    return null;
  }
  return null;
}

/** The value of a length-delimited field, or null if the message does not hold it. */
function field(data: Uint8Array, wanted: number): Uint8Array | null {
  let pos = 0;
  while (pos < data.length) {
    let tag: number;
    [tag, pos] = decodeVarint(data, pos);
    if ((tag & 7) === 0) {
      [, pos] = decodeVarint(data, pos);
    } else if ((tag & 7) === 2) {
      let length: number;
      [length, pos] = decodeVarint(data, pos);
      if (length > data.length - pos) return null;
      if (tag >> 3 === wanted) return data.subarray(pos, pos + length);
      pos += length;
    } else {
      return null;
    }
  }
  return null;
}

/**
 * Whether the pendant is recording at this moment, or null if this message does not say.
 * It says so in its status (field 5, then 7), by itself when that changes and when asked.
 * False means stopped or only hearing silence: it does not say which.
 */
export function parseRecording(payload: Uint8Array): boolean | null {
  const status = field(payload, 5);
  const state = status && field(status, 7);
  if (!state) return null;
  return state.length > 1 && state[0] === 0x08 && state[1] !== 0; // zero is left out on the wire
}

const STORAGE_FIELDS: Record<number, keyof StorageState> = {
  0x08: "oldestFlashPage",
  0x10: "newestFlashPage",
  0x18: "currentStorageSession",
  0x20: "freeCapturePages",
  0x28: "totalCapturePages",
};

function parseStorageState(data: Uint8Array, start: number, end: number): StorageState | null {
  const n = data.length;
  let pos = start;
  while (pos < end - 1 && pos < n) {
    if (data[pos] !== 0x2a) {
      pos += 1;
      continue;
    }
    let storageLen: number;
    [storageLen, pos] = decodeVarint(data, pos + 1);
    if (storageLen > 200 || storageLen > n - pos) return null;
    const storageEnd = pos + storageLen;
    const state: StorageState = {
      oldestFlashPage: 0,
      newestFlashPage: 0,
      currentStorageSession: 0,
      freeCapturePages: 0,
      totalCapturePages: 0,
    };
    let found = false;
    while (pos < storageEnd - 1 && pos < n) {
      const marker = data[pos++];
      if (pos >= n) break;
      const name = STORAGE_FIELDS[marker];
      if (name) {
        [state[name], pos] = decodeVarint(data, pos);
        found = true;
      }
    }
    return found ? state : null;
  }
  return null;
}
