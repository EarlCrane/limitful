// Calendar days use local midnight boundaries, including days with a clock change.
export function midnight(ms: number) {
  return new Date(ms).setHours(0, 0, 0, 0);
}

export function shiftDay(ms: number, count: number) {
  const day = new Date(ms);
  return day.setDate(day.getDate() + count);
}

export function week(ms: number, now: number) {
  const selected = midnight(ms);
  const today = midnight(now);
  const first = shiftDay(today, -6);
  const start = selected >= first && selected <= today
    ? first
    : shiftDay(selected, -((new Date(selected).getDay() + 6) % 7));
  return Array.from({ length: 7 }, (_, i) => shiftDay(start, i));
}

export function displayDay(ms: number) {
  return new Date(ms).toLocaleDateString([], { weekday: "long", month: "long", day: "numeric",
    year: new Date(ms).getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
}

export function elapsed(seconds: number) {
  return Math.floor(seconds / 60) + ":" + String(Math.floor(seconds % 60)).padStart(2, "0");
}

export const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
