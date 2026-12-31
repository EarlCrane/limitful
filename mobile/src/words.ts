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

export function ago(thenMs: number, nowMs: number): string {
  const minutes = Math.floor((nowMs - thenMs) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours} h ago` : `${Math.floor(hours / 24)} d ago`;
}

/** "Paused since 4:38 PM", with the day if that was not today. */
export function pausedLine(sinceMs: number, nowMs: number): string {
  const since = new Date(sinceMs);
  const time = since.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const today = since.toDateString() === new Date(nowMs).toDateString();
  return `Paused since ${today ? "" : since.toLocaleDateString([], { month: "short", day: "numeric" }) + ", "}${time}`;
}

export function pendantLine(status: Status, nowMs: number): string {
  switch (status.pendant) {
    case "looking":
      return "Looking for the pendant";
    case "connecting":
      return "Connecting to the pendant";
    case "syncing":
      return status.total
        ? `Copying from the pendant: ${Math.min(99, Math.floor((status.received * 100) / status.total))}%`
        : "Copying from the pendant";
    case "away":
      return status.lastSyncMs ? `Pendant not in range, synced ${ago(status.lastSyncMs, nowMs)}` : "Pendant not in range";
    case "error":
      return status.problem ?? "Something went wrong with the pendant";
    default:
      if (status.pausedMs !== null) return pausedLine(status.pausedMs, nowMs);
      if (!status.lastSyncMs) return "Pendant not synced yet";
      return `Pendant synced ${ago(status.lastSyncMs, nowMs)}${status.left ? `, ${audioLength(status.left)} more to copy` : ""}`;
  }
}

/** Null when there is nothing to say about the computer. */
export function computerLine(status: Status): string | null {
  if (status.computer === "signed_out") return "No longer linked to the web app";
  if (!status.waiting) return null;
  const amount = `${audioLength(status.waiting)} of audio`;
  return status.computer === "unreachable"
    ? `${amount} waiting on this phone until the computer is in reach`
    : `${amount} on its way to the computer`;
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
