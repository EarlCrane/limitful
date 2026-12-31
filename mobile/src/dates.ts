// Calendar days use local midnight boundaries, including days with a clock change.
export function midnight(ms: number) {
  return new Date(ms).setHours(0, 0, 0, 0);
}

export function shiftDay(ms: number, count: number) {
  const day = new Date(ms);
  return day.setDate(day.getDate() + count);
}

export function displayDay(ms: number) {
  return new Date(ms).toLocaleDateString([], { weekday: "long", month: "long", day: "numeric",
    year: new Date(ms).getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
}

/** "2026-12-30", as the computer names days. */
export function dayKey(ms: number) {
  const day = new Date(ms);
  return [day.getFullYear(), day.getMonth() + 1, day.getDate()].map((part) => String(part).padStart(2, "0")).join("-");
}
export const fromKey = (key: string) => new Date(key + "T00:00:00").getTime();

/** "Today", "Yesterday", or the date. */
export function dayName(ms: number, now: number) {
  const day = midnight(ms);
  return day === midnight(now) ? "Today" : day === shiftDay(midnight(now), -1) ? "Yesterday" : displayDay(ms);
}

/** The weeks of a month as rows of seven, Sunday first, with null outside it. */
export function monthGrid(ms: number): (number | null)[][] {
  const first = new Date(new Date(ms).getFullYear(), new Date(ms).getMonth(), 1);
  const cells: (number | null)[] = Array(first.getDay()).fill(null);
  for (let day = new Date(first); day.getMonth() === first.getMonth(); day.setDate(day.getDate() + 1)) cells.push(day.getTime());
  while (cells.length % 7) cells.push(null);
  return Array.from({ length: cells.length / 7 }, (_, row) => cells.slice(row * 7, row * 7 + 7));
}

/** "9 min", "1 h 35 min". */
export function span(ms: number) {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes} min`;
  return minutes % 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes / 60} h`;
}

export function elapsed(seconds: number) {
  const rest = String(Math.floor(seconds % 60)).padStart(2, "0");
  return seconds < 3600 ? Math.floor(seconds / 60) + ":" + rest
    : Math.floor(seconds / 3600) + ":" + String(Math.floor(seconds / 60) % 60).padStart(2, "0") + ":" + rest;
}

export const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
