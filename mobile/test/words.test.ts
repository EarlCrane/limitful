import { expect, test } from "vitest";

import type { Status } from "../src/engine";
import { tidyAddress } from "../src/server";
import { ago, alertAt, audioLength, computerLine, pausedLine, pendantLine } from "../src/words";

const base: Status = {
  pendant: "idle", problem: null, received: 0, total: 0, battery: null, hoursFree: null,
  waiting: 0, computer: "ok", lastSyncMs: null, ended: null, left: 0, pausedMs: null, changing: null, pauseProblem: null,
};
const now = 1_800_000_000_000;

test("the status line says what the pendant is doing", () => {
  expect(pendantLine(base, now)).toBe("Pendant not synced yet");
  expect(pendantLine({ ...base, lastSyncMs: now - 5 * 60_000 }, now)).toBe("Pendant synced 5 min ago");
  expect(pendantLine({ ...base, pendant: "syncing", received: 50, total: 200 }, now)).toBe("Copying from the pendant: 25%");
  expect(pendantLine({ ...base, pendant: "away", lastSyncMs: now - 3 * 3_600_000 }, now)).toBe("Pendant not in range, synced 3 h ago");
  expect(pendantLine({ ...base, pendant: "error", problem: "Bluetooth is off." }, now)).toBe("Bluetooth is off.");
});

test("a pause says since when, with the day once that is not today", () => {
  const at = new Date(2026, 0, 5, 16, 38).getTime();
  expect(pendantLine({ ...base, lastSyncMs: at, pausedMs: at }, at + 60_000)).toMatch(/^Paused since 4:38/);
  expect(pausedLine(at, at + 86_400_000)).toMatch(/^Paused since Jan 5, 4:38/);
});

test("audio waiting on the phone is given as time, and says where it is held up", () => {
  expect(computerLine(base)).toBeNull();
  expect(computerLine({ ...base, waiting: 414, computer: "unreachable" }))
    .toBe("10 min of audio waiting on this phone until the computer is in reach");
  expect(computerLine({ ...base, waiting: 5400 })).toBe("2 h 11 min of audio on its way to the computer");
  expect(computerLine({ ...base, computer: "signed_out" })).toBe("No longer linked to the web app");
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

test("the warning that syncing stopped comes four hours on, or in the morning if that is at night", () => {
  const at = (hour: number, minute = 0, day = 5) => new Date(2026, 0, day, hour, minute).getTime();
  expect(alertAt(at(10))).toBe(at(14));
  expect(alertAt(at(19, 30))).toBe(at(8, 30, 6)); // 11:30 at night: wait for morning
  expect(alertAt(at(23))).toBe(at(8, 30, 6)); // 3 in the morning
  expect(alertAt(at(5))).toBe(at(9));
});
