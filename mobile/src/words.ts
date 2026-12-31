/** The status line, in words. Kept apart from the screens so it can be tested. */

import type { Status } from "./engine";
import { PAGE_SECONDS } from "./pendant/protocol";

/** "3 min", "2 h 10 min": how much audio this many pages is. */
export function audioLength(pages: number): string {
  const minutes = Math.max(1, Math.round((pages * PAGE_SECONDS) / 60));
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return rest ? `${Math.floor(minutes / 60)} h ${rest} min` : `${Math.floor(minutes / 60)} h`;
}

/** Less than this, in pages, is the last couple of minutes: the app copies that by itself, and again before erasing. */
const RECENT = 85;
/** Only what it has just heard. */
const NOTHING = 3;

/** How much audio is on the pendant, or null if it has never said. */
export function storedWords(status: Pick<Status, "stored"> | null): string | null {
  if (status?.stored == null) return null;
  return status.stored < NOTHING ? "Empty" : `${audioLength(status.stored)} of audio`;
}

/** What the page for erasing the pendant is to offer. */
export type EraseStep = "erasing" | "away" | "checking" | "empty" | "copying" | "copy first" | "hold";
export function eraseStep(status: Status | null, copying: boolean, without: boolean): EraseStep {
  if (status?.erasing) return "erasing";
  if (!status?.connected) return status && !status.tried ? "checking" : "away";
  if (status.stored === null || status.uncopied === null && !without) return copying || status.pendant === "syncing" ? "copying" : "checking";
  if (status.stored < NOTHING) return "empty";
  if (keepsAll(status)) return "hold";
  return copying ? "copying" : without ? "hold" : "copy first";
}
/** Whether all but the last moments are on this phone, so that erasing copies the rest and loses nothing. */
export const keepsAll = (status: Status | null) => status?.uncopied != null && status.uncopied < RECENT && !status.missing;

export function ago(thenMs: number, nowMs: number): string {
  const minutes = Math.floor((nowMs - thenMs) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours} h ago` : `${Math.floor(hours / 24)} d ago`;
}

/** "Paused until 5:38 PM", or since when if it does not end by itself, with the day if that is not today. */
export function pausedLine(status: Pick<Status, "pausedMs" | "resumeAtMs">, nowMs: number): string {
  if (status.resumeAtMs !== null && status.resumeAtMs > nowMs) return `Paused until ${timeOf(status.resumeAtMs, nowMs)}`;
  return `Paused since ${timeOf(status.pausedMs!, nowMs)}`;
}

function timeOf(ms: number, nowMs: number): string {
  const at = new Date(ms);
  const today = at.toDateString() === new Date(nowMs).toDateString();
  return (today ? "" : at.toLocaleDateString([], { month: "short", day: "numeric" }) + ", ")
    + at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

export type Dock = {
  /** on: connected. off: not connected, which is to be unmistakable. looking: not known yet. */
  tone: "on" | "off" | "looking" | "sample";
  title: string;
  detail: string;
  action: "pause" | "resume" | "cancel" | "connect" | "sync" | "setup" | null;
  /** The battery, unless something is wrong or under way. */
  ring: { share: number; colour: "green" | "gold" | "red" | "grey" | "none" };
};

const LOW_BATTERY = 10, LOW_HOURS = 4;
/** Fewer pages than this come across in moments, every minute or so: not worth announcing. */
const WORTH_SAYING = 60;

/** What the bar above the tabs says about the pendant. `clears` is whether syncing makes room on it. */
export function dock(status: Status | null, nowMs: number, clears = true): Dock {
  const none = { share: 0, colour: "none" as const };
  if (!status) return { tone: "looking", title: "Starting", detail: "", action: null, ring: none };
  const { battery, hoursFree, lastSyncMs, pausedMs, changing, wish, pendant } = status;
  const copied = lastSyncMs ? `Copied ${ago(lastSyncMs, nowMs)}` : "Nothing copied yet";
  const charge = { share: (battery ?? 0) / 100, colour: "green" as const };

  if (!status.connected) {
    if (!status.tried && !wish) return { tone: "looking", title: "Looking for your pendant", detail: copied, action: null, ring: none };
    return { tone: "off", title: "Not connected", action: "connect", ring: none,
      detail: wish === "pause" ? "Will pause when it’s back" : wish === "resume" ? "Will record when it’s back"
        : pendant === "error" && status.problem && status.problem.length < 34 ? status.problem.replace(/[.]$/, "")
        : pausedMs !== null ? "It was paused" : lastSyncMs ? `Last copied ${ago(lastSyncMs, nowMs)}` : copied };
  }
  if (changing === "pausing") return { tone: "on", title: "Pausing", detail: "Connected, still recording", action: "cancel", ring: { ...charge, colour: "gold" } };
  if (changing) return { tone: "on", title: "Starting again", detail: "Connected, waking the pendant", action: null, ring: none };
  if (pausedMs !== null) {
    return { tone: "on", title: pausedLine(status, nowMs), detail: "Connected, not recording", action: "resume", ring: { ...charge, colour: "grey" } };
  }
  if (pendant === "syncing" && status.total > WORTH_SAYING) {
    const left = status.total - status.received;
    const spent = nowMs - (status.startedMs ?? nowMs);
    const minutes = status.received > 20 && spent > 3000 ? Math.ceil((spent / status.received) * left / 60_000) : null;
    return { tone: "on", title: `Copying ${audioLength(left)}`, action: "pause",
      detail: minutes ? `Connected, about ${minutes} min left` : "Connected", ring: { share: status.received / status.total, colour: "gold" } };
  }
  if (battery !== null && battery <= LOW_BATTERY) {
    return { tone: "on", title: `${battery}% battery left`, detail: "Connected. Charge it soon", action: "pause", ring: { share: battery / 100, colour: "red" } };
  }
  if (hoursFree !== null && hoursFree < LOW_HOURS) {
    return { tone: "on", title: hoursFree < 1 ? "Almost no room left" : `Room for ${Math.floor(hoursFree)} more hour${Math.floor(hoursFree) === 1 ? "" : "s"}`,
      detail: clears ? "Connected. Sync to make space" : "Connected. Link the web app", action: "sync", ring: { share: 0.92, colour: "red" } };
  }
  return { tone: "on", title: "Connected", detail: battery === null ? copied : `${copied}, ${battery}% battery`, action: "pause", ring: battery === null ? none : charge };
}

/** What the computer has of what is on this phone, in a word or two. */
export function computerWords(status: Status | null, linked: boolean): string {
  if (!linked) return "Not linked";
  if (!status) return "Linked";
  if (status.computer === "signed_out") return "Link it again";
  if (status.waiting) return `${audioLength(status.waiting)} ${status.computer === "unreachable" ? "waiting" : "to send"}`;
  if (status.computer === "unreachable") return "Out of reach";
  return "Up to date";
}

/** When a pause that is to last until this evening ends: 8 at night, or 8 in the morning once that is near. */
export function thisEvening(nowMs: number): { name: "Tonight" | "Morning"; ms: number } {
  const at = new Date(nowMs);
  if (at.getHours() < 19) return { name: "Tonight", ms: at.setHours(20, 0, 0, 0) };
  at.setDate(at.getDate() + 1);
  return { name: "Morning", ms: at.setHours(8, 0, 0, 0) };
}

const QUIET_FROM = 22; // no warnings from 10 at night
const QUIET_TO = 8; // until 8 in the morning

/** When to warn that syncing has stopped: `afterMs` from now, or the morning if that is at night. */
export function alertAt(nowMs: number, afterMs = 4 * 3_600_000): number {
  const at = new Date(nowMs + afterMs);
  const hour = at.getHours();
  if (hour >= QUIET_TO && hour < QUIET_FROM) return at.getTime();
  if (hour >= QUIET_FROM) at.setDate(at.getDate() + 1);
  at.setHours(QUIET_TO, 30, 0, 0);
  return at.getTime();
}

export const megabytes = (bytes: number) => bytes < 1e9 ? `${Math.max(1, Math.round(bytes / 1e6))} MB` : `${(bytes / 1e9).toFixed(1)} GB`;

/** "2026-12" as "December 2026". */
export function monthName(month: string): string {
  const [year, number] = month.split("-").map(Number);
  return new Date(year, number - 1, 1).toLocaleDateString([], { month: "long", year: "numeric" });
}

/** An answer without the names of its sources, such as [L12]. */
export const unsourced = (answer: string) => answer.replace(/\s*\[L?\d+(?:\s*[,;–-]\s*L?\d+)*\]/g, "");
/** An answer as plain text: without the marks for bold and lists, or the names of its sources, such as [L12]. */
export const plain = (answer: string) => unsourced(answer).replace(/\*\*(.+?)\*\*/g, "$1")
  .replace(/^#+\s*/gm, "").replace(/^[ \t]*[-*]\s+/gm, "• ").trim();
