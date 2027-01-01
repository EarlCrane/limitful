import { expect, test } from "vitest";

import type { Status } from "../src/engine";
import { tidyAddress } from "../src/server";
import { ago, alertAt, audioLength, computerWords, dock, eraseStep, keepsAll, plain, storedWords, thisEvening } from "../src/words";

const now = new Date(2026, 11, 30, 16, 38).getTime(), MIN = 60_000;
const base: Status = {
  connected: true, tried: true, pendant: "idle", problem: null, received: 0, total: 0, startedMs: null, battery: 82, hoursFree: 38,
  waiting: 0, computer: "ok", computerMs: null, lastSyncMs: now - 2 * MIN, ended: null, left: 0, stored: 0, uncopied: 0, missing: 0, erasing: false,
  pausedMs: null, resumeAtMs: null, wish: null, changing: null, pauseProblem: null,
};
const says = (change: Partial<Status>, clears = true) => {
  const { tone, title, detail, action } = dock({ ...base, ...change }, now, clears);
  return [tone, title, detail, action];
};

test("the bar says connected only while the pendant is", () => {
  expect(says({})).toEqual(["on", "Connected", "Copied 2 min ago, 82% battery", "pause"]);
  // Between looks and while looking again, a pendant that is away stays not connected.
  for (const pendant of ["idle", "away", "looking", "connecting", "error"] as const) {
    expect(says({ connected: false, pendant, lastSyncMs: now - 40 * MIN })).toEqual(["off", "Not connected", "Last copied 40 min ago", "connect"]);
  }
  expect(says({ connected: false, pendant: "error", problem: "Bluetooth is off." })[2]).toBe("Bluetooth is off");
  // Neither is claimed before the first look.
  expect(says({ connected: false, tried: false, pendant: "looking" })[0]).toBe("looking");
  expect(dock(null, now).tone).toBe("looking");
});

test("a pause is shown as asked for, made or waiting, never as something it is not", () => {
  expect(says({ changing: "pausing" })).toEqual(["on", "Pausing", "Connected, still recording", "cancel"]);
  expect(says({ pausedMs: now, resumeAtMs: now + 60 * MIN })[1]).toMatch(/^Paused until 5:38\sPM$/);
  expect(says({ pausedMs: now - 60 * MIN })).toMatchObject(["on", expect.stringMatching(/^Paused since 3:38/), "Connected, not recording", "resume"]);
  expect(says({ pausedMs: now - 1440 * MIN })[1]).toMatch(/^Paused since Dec 29, 4:38/);
  expect(says({ connected: false, pendant: "away", wish: "pause" })).toEqual(["off", "Not connected", "Will pause when it’s back", "connect"]);
});

test("the bar says what needs doing, and does not announce every small copy", () => {
  expect(says({ pendant: "syncing", received: 0, total: 40 })[1]).toBe("Connected");
  expect(says({ pendant: "syncing", received: 500, total: 1000, startedMs: now - MIN })).toEqual(["on", "Copying 12 min", "Connected, about 1 min left", "pause"]);
  expect(says({ battery: 8 })[1]).toBe("8% battery left");
  expect(says({ hoursFree: 3.4 })).toEqual(["on", "Room for 3 more hours", "Connected. Sync to make space", "sync"]);
  expect(says({ hoursFree: 3.4 }, false)[2]).toBe("Connected. Link the web app");
});

test("what the computer has is said in a word or two", () => {
  expect(computerWords(base, true)).toBe("Up to date");
  expect(computerWords(base, false)).toBe("Not linked");
  expect(computerWords({ ...base, waiting: 414, computer: "unreachable" }, true)).toBe("10 min waiting");
  expect(computerWords({ ...base, waiting: 5400 }, true)).toBe("2 h 11 min to send");
  expect(computerWords({ ...base, computer: "signed_out" }, true)).toBe("Link it again");
  expect(audioLength(1)).toBe("1 min");
  expect(ago(now - 2 * 86_400_000, now)).toBe("2 d ago");
});

test("a pause until this evening ends at eight, or in the morning once it is late", () => {
  expect(thisEvening(now)).toEqual({ name: "Tonight", ms: new Date(2026, 11, 30, 20).getTime() });
  expect(thisEvening(now + 4 * 60 * MIN)).toEqual({ name: "Morning", ms: new Date(2026, 11, 31, 8).getTime() });
});

test("an address typed without http still works", () => {
  expect(tidyAddress(" 192.168.1.20:4748/ ")).toBe("http://192.168.1.20:4748");
  expect(tidyAddress("https://lifelog.example")).toBe("https://lifelog.example");
});

test("the warning that syncing stopped comes four hours on, or in the morning if that is at night", () => {
  const at = (hour: number, minute = 0, day = 5) => new Date(2026, 0, day, hour, minute).getTime();
  expect(alertAt(at(10))).toBe(at(14));
  expect(alertAt(at(19, 30))).toBe(at(8, 30, 6)); // 11:30 at night: wait for morning
  expect(alertAt(at(23))).toBe(at(8, 30, 6)); // 3 in the morning
  expect(alertAt(at(5))).toBe(at(9));
});

test("an answer is read as plain text, without its marks and sources", () => {
  expect(plain("Elena asked for **two things** [L2759]:\n\n- a pilot [L12, L14]\n- a form\n\nShe said [so].")).toBe("Elena asked for two things:\n\n• a pilot\n• a form\n\nShe said [so].");
});

test("erasing offers to copy first unless all but the last moments are on the phone", () => {
  const step = (change: Partial<Status>, copying = false, without = false) => eraseStep({ ...base, stored: 15_000, uncopied: 1, ...change }, copying, without);
  expect(step({})).toBe("hold");
  expect(step({ uncopied: 124 })).toBe("copy first");
  expect(step({ uncopied: 124 }, false, true)).toBe("hold");
  expect(keepsAll({ ...base, uncopied: 124 })).toBe(false);
  expect(step({ uncopied: 124 }, true)).toBe("copying");
  expect(step({ uncopied: null })).toBe("checking"); // never taken for copied
  expect(keepsAll({ ...base, uncopied: null })).toBe(false);
  expect(step({ missing: 1 })).toBe("copy first"); // a page that never arrives must not leave only a button that fails
  expect(step({ stored: 1 })).toBe("empty");
  expect(step({ connected: false })).toBe("away");
  expect(step({ erasing: true, connected: false })).toBe("erasing");
  expect([storedWords({ stored: 14_897 }), storedWords({ stored: 1 }), storedWords({ stored: null })]).toEqual(["6 h of audio", "Empty", null]);
});
