import { expect, test } from "vitest";

import type { Status } from "../src/engine";
import { tidyAddress } from "../src/server";
import { ago, audioLength, computerLine, pendantLine } from "../src/words";

const base: Status = {
  pendant: "idle", problem: null, received: 0, total: 0, battery: null, hoursFree: null,
  waiting: 0, computer: "ok", lastSyncMs: null, ended: null, left: 0,
};
const now = 1_800_000_000_000;

test("the status line says what the pendant is doing", () => {
  expect(pendantLine(base, now)).toBe("Pendant not synced yet");
  expect(pendantLine({ ...base, lastSyncMs: now - 5 * 60_000 }, now)).toBe("Pendant synced 5 min ago");
  expect(pendantLine({ ...base, pendant: "syncing", received: 50, total: 200 }, now)).toBe("Copying from the pendant: 25%");
  expect(pendantLine({ ...base, pendant: "away", lastSyncMs: now - 3 * 3_600_000 }, now)).toBe("Pendant not in range, synced 3 h ago");
  expect(pendantLine({ ...base, pendant: "error", problem: "Bluetooth is off." }, now)).toBe("Bluetooth is off.");
});

test("audio waiting on the phone is given as time, and says where it is held up", () => {
  expect(computerLine(base)).toBeNull();
  expect(computerLine({ ...base, waiting: 414, computer: "unreachable" }))
    .toBe("10 min of audio waiting on this phone until the computer is in reach");
  expect(computerLine({ ...base, waiting: 5400 })).toBe("2 h 11 min of audio on its way to the computer");
  expect(computerLine({ ...base, computer: "signed_out" })).toBe("Signed out of the computer");
  expect(audioLength(1)).toBe("1 min");
  expect(ago(now - 2 * 86_400_000, now)).toBe("2 d ago");
});

test("an address typed without http still works", () => {
  expect(tidyAddress(" 192.168.1.20:4748/ ")).toBe("http://192.168.1.20:4748");
  expect(tidyAddress("https://lifelog.example")).toBe("https://lifelog.example");
});

test("a sync that left audio on the pendant says how much", () => {
  expect(pendantLine({ ...base, lastSyncMs: 1000, left: 2483 }, 1000)).toBe("Pendant synced just now, 1 h more to copy");
});
