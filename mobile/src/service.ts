/**
 * The syncing, apart from the screens. It starts when the app does, on screen or not: iOS
 * starts or wakes the app when the pendant connects, drops away, or its battery level moves,
 * and a pass runs from there. Timers do not run while the app is suspended, so in the
 * background those wakes are the only clock there is.
 */

import { AppState } from "react-native";

import { type Wake, onWake, radio, remember, remembered, watch } from "./ble";
import { Engine, type FreeWhen, type Status } from "./engine";
import { type Note, openQueue } from "./queue";
import { computer } from "./server";
import { type Saved, forget, load, loadPendant, savePendant } from "./settings";
import * as alerts from "./alerts";

const FRONT_MS = 60_000; // how often to sync while the app is on screen
const BACK_MS = 5 * 60_000; // the least time between syncs while it is not
const AGAIN_MS = 60_000; // a pendant at the edge of reach comes and goes; do not sync every time

type Running = { key: string; engine: Engine; note(what: string): Promise<void>; notes(limit: number): Promise<Note[]>; end(): void };

let running: Promise<Running> | null = null;
let runningKey: string | null = null;
let freeWhen: FreeWhen = "computer";
let live = false;
let alerting = true;
let lastPassMs = 0;
let storedPendant: string | null = null;
let status: Status | null = null;
const listeners = new Set<(status: Status | null) => void>();

// At launch the state is not yet "active" even with the app on screen; only "background" means off screen.
const front = () => AppState.currentState !== "background";

let passing: Promise<void> | null = null;

/** One sync. Asked for again while one is running, it is that one. */
function pass(why: string): Promise<void> {
  passing ??= once(why).finally(() => (passing = null));
  return passing;
}

async function once(why: string): Promise<void> {
  const now = await running;
  if (!now) return;
  lastPassMs = Date.now();
  const where = front() ? "" : ", in the background";
  await now.engine.cycle();
  const { pendant, received, waiting, problem, ended, left } = now.engine.status;
  // Cut short with more to fetch: go again as soon as the pendant is back, not a minute later.
  const more = pendant === "idle" && left > 0 && (ended === "dropped" || ended === "stalled");
  if (more) lastPassMs = 0;
  const outcome =
    pendant === "error" ? `failed: ${problem}`
    : pendant === "away" ? "pendant not in range"
    : `${received} pages copied (${ended}), ${left} still on the pendant, ${waiting} waiting for the computer`;
  if (!front() || why !== "timer" || received > 0) await now.note(`Sync (${why}${where}): ${outcome}`).catch(() => {});
  if (alerting && pendant === "idle") {
    await alerts.synced(Date.now(), now.engine.status.hoursFree).catch(() => {});
  }
  const id = remembered();
  if (id && id !== storedPendant) {
    storedPendant = id;
    savePendant(id).catch(() => {});
  }
  watch();
}

function woken(why: Wake | "audio"): void {
  const since = Date.now() - lastPassMs;
  if (why === "audio") {
    // Audio arrives many times a second while someone is talking. On screen the timer does the syncing.
    if (!front() && since >= BACK_MS) pass(why).catch(() => {});
    return;
  }
  running?.then((now) => now.note(`Pendant ${why}`).catch(() => {}));
  if (why === "disconnected") return; // the phone is already waiting for it to come back
  if (front() ? since >= AGAIN_MS || why === "reconnected" : since >= (why === "reconnected" ? AGAIN_MS : BACK_MS)) {
    pass(why).catch(() => {});
  }
}

/** Begin syncing for this sign-in. Calling again with the same sign-in changes nothing. */
export function start(saved: Saved): void {
  freeWhen = saved.freeWhen;
  live = saved.live;
  alerting = saved.alerts;
  if (!alerting) alerts.off().catch(() => {});
  else if (saved.token && front()) alerts.allow().catch(() => {});
  if (!saved.token) return stop();
  const key = `${saved.address}\n${saved.token}`;
  if (runningKey === key) return;
  stop();
  runningKey = key;
  const token = saved.token;
  const mine = (async (): Promise<Running> => {
    const queue = await openQueue();
    const engine = new Engine({ radio, queue, computer: computer(saved.address, token), freeWhen: () => freeWhen,
      live: () => live, onHeard: () => woken("audio"),
    });
    const unsubscribe = engine.subscribe((next) => {
      if (runningKey !== key) return;
      status = next;
      for (const each of listeners) each(next);
    });
    const stopWakes = onWake(woken);
    const timer = setInterval(() => front() && pass("timer").catch(() => {}), FRONT_MS);
    const appState = AppState.addEventListener("change", (state) => state === "active" && pass("opened").catch(() => {}));
    return {
      key, engine, note: queue.note, notes: queue.notes,
      end: () => { unsubscribe(); stopWakes(); clearInterval(timer); appState.remove(); },
    };
  })();
  running = mine;
  mine.then(() => {
    if (running !== mine) return;
    watch();
    pass(front() ? "opened" : "started").catch(() => {});
  });
}

export function stop(): void {
  running?.then((was) => was.end()).catch(() => {});
  running = null;
  runningKey = null;
  status = null;
  for (const each of listeners) each(null);
}

/** What the app does at launch, before any screen: iOS may have started it for the pendant alone. */
async function boot(): Promise<void> {
  // The keychain outlives the app: one just installed starts from nothing, not from the last install's sign-in.
  const queue = await openQueue();
  if (queue.fresh) {
    await forget();
    await queue.note("Installed");
  }
  storedPendant = await loadPendant();
  remember(storedPendant);
  const saved = await load();
  if (saved?.token) start(saved);
}

/** Done once per launch. Settings are safe to read after it. */
export const booted = boot().catch(() => {});

export function subscribe(listener: (status: Status | null) => void): () => void {
  listeners.add(listener);
  listener(status);
  return () => listeners.delete(listener);
}

export const syncNow = () => pass("asked").catch(() => {});

/** Set the light's brightness, 0 to 100. Throws with words for the person if the pendant cannot be reached. */
export async function setLight(percent: number): Promise<void> {
  const now = await running;
  if (!now) throw new Error("Sign in first.");
  await passing?.catch(() => {});
  await now.engine.light(percent);
  await now.note(`Light set to ${percent}%`).catch(() => {});
}

/** The latest things that happened, newest first. */
export async function recent(limit = 30): Promise<Note[]> {
  const now = await running;
  return now ? now.notes(limit) : [];
}
