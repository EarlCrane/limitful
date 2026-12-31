import { expect, test } from "vitest";

import { fromBase64, fromHex, toBase64, toHex } from "../src/pendant/bytes";
import {
  CommandEncoder,
  Reassembler,
  decodeVarint,
  encodePages,
  encodeVarint,
  pageTimestampMs,
  parseBlePacket,
  parseDeviceStatus,
  parsePendantMessage,
  parseRecording,
} from "../src/pendant/protocol";
// Written by tests/test_mobile_vectors.py from the Python implementation.
import vectors from "./vectors.json";


test("commands are byte for byte what the computer sends", () => {
  const encoder = new CommandEncoder();
  for (const { call, args, hex } of vectors.commands) {
    const packet = (encoder as any)[call](...args) as Uint8Array;
    expect(toHex(packet), call).toBe(hex);
  }
});

test("a fragmented message is joined and its pages read", () => {
  const reassembler = new Reassembler();
  let payload: Uint8Array | null = null;
  for (const hex of vectors.packets) {
    expect(payload).toBeNull();
    payload = reassembler.add(parseBlePacket(fromHex(hex))!);
  }
  expect(toHex(payload!)).toBe(vectors.message);
  const pages = parsePendantMessage(payload!);
  expect(pages.map((p) => ({ index: p.index, session: p.session, seq: p.seq, timestamp_ms: pageTimestampMs(p.data), data: toHex(p.data) })))
    .toEqual(vectors.pages);
});

test("pages are sent to the computer as the pendant sent them", () => {
  const pages = parsePendantMessage(fromHex(vectors.message));
  expect(toHex(encodePages(pages))).toBe(vectors.message);
});

test("storage status is found in a notification", () => {
  const { hex, oldest, newest, session, free, total } = vectors.status;
  const packet = fromHex(hex);
  const expected = {
    oldestFlashPage: oldest, newestFlashPage: newest, currentStorageSession: session,
    freeCapturePages: free, totalCapturePages: total,
  };
  expect(parseDeviceStatus(packet)).toEqual(expected);
  expect(parseDeviceStatus(parseBlePacket(packet)!.payload)).toEqual(expected);
  expect(parseDeviceStatus(new Uint8Array(30))).toBeNull();
});

test("varints past 32 bits survive", () => {
  for (const value of [0, 1, 127, 128, 300, 2 ** 31, 2 ** 32 + 5, 1_800_000_000_000, Number.MAX_SAFE_INTEGER]) {
    expect(decodeVarint(encodeVarint(value), 0)).toEqual([value, encodeVarint(value).length]);
  }
  expect(() => encodeVarint(-1)).toThrow();
});

test("a cut-off packet is refused, not misread", () => {
  const whole = fromHex(vectors.packets[0]);
  expect(parseBlePacket(whole.subarray(0, whole.length - 3))).toBeNull();
  expect(parseBlePacket(new Uint8Array(0))).toBeNull();
});

test("base64 both ways, at every length", () => {
  for (let length = 0; length < 40; length++) {
    const bytes = Uint8Array.from({ length }, (_, i) => (i * 37 + length) % 256);
    const text = toBase64(bytes);
    expect(text).toBe((globalThis as any).btoa(String.fromCharCode(...bytes)));
    expect(fromBase64(text)).toEqual(bytes);
  }
});

test("whether it is recording is read from what a real pendant said around a stop and a start", () => {
  // Firmware 1.1.20, copied from a run of scripts/pendant_stop_test.py.
  const said = {
    before: "08051801223b2a3512001a0308882720642a14088bb60710de950a18c1c80120ad88032880e80530003a02080140014a0c10de1e184e2025283a30e60132020805",
    stopped: "08051801221a2a182a14088bb60710df950a18c2c80120ac88032880e8053a00",
    startAsked: "0805180122082a023a003202080a",
    started: "08051801221c2a1a2a14088bb60710e0950a18c3c80120ab88032880e8053a020801",
  };
  const read = Object.values(said).map((hex) => parseRecording(parseBlePacket(fromHex(hex))!.payload));
  expect(read).toEqual([true, false, false, true]);
  expect(parseDeviceStatus(fromHex(said.stopped))).toMatchObject({ newestFlashPage: 166623, totalCapturePages: 95232 });
  expect(parseRecording(fromHex(vectors.message))).toBeNull(); // pages say nothing of it
});
