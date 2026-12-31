/**
 * The syncing, apart from the screens. It starts when the app does, on screen or not: iOS
 * starts or wakes the app when the pendant connects, drops away, or its battery level moves,
 * and a pass runs from there. Timers do not run while the app is suspended, so in the
 * background those wakes are the only clock there is.
 */

import { AppState } from "react-native";

import * as background from "../modules/background-sync";
import { type Wake, letGo, onWake, radio, remember, remembered, watch } from "./ble";
import { Engine, type FreeWhen, type Status } from "./engine";
import { type Note, openQueue } from "./queue";
import { computer } from "./server";
import { type Saved, forget, load, loadControl, loadLast, loadPendant, saveControl, saveLast, savePendant } from "./settings";
import { tidy } from "./share";
import * as alerts from "./alerts";
import { dropOld, uninstall } from "./media";
import { configure, work } from "./work";

const FRONT_MS = 60_000; // how often to sync while the app is on screen
const BACK_MS = 5 * 60_000; // the least time between syncs while it is not
const AGAIN_MS = 60_000; // a pendant at the edge of reach comes and goes; do not sync every time

type Running = { linked: boolean; engine: Engine; note(what: string): Promise<void>; notes(limit: number): Promise<Note[]>; end(): void };

let running: Promise<Running> | null = null;
let runningKey: string | null = null;
let freeWhen: FreeWhen = "computer";
let live = false;
let alerting = true;
let staying = false; // Android: keep going off screen
let lastPassMs = 0;
let storedPendant: string | null = null;
let status: Status | null = null;
const listeners = new Set<(status: Status | null) => void>();

// At launch the state is not yet "active" even with the app on screen; only "background" means off screen.
const front = () => AppState.currentState !== "background";

let passing: Promise<void> | null = null;

/** One sync. Asked for again while one is running, it is that one. */
function pass(why: string): Promise<void> {
  passing ??= once(why).finally(() => { passing = null; work(); });
  return passing;
}

async function once(why: string): Promise<void> {
  const now = await running;
  if (!now) return;
  lastPassMs = Date.now();
  const where = front() ? "" : ", in the background";
  background.hold();
  try {
    await now.engine.cycle();
  } finally {
    background.release();
  }
  if (now !== await running) return;
  const { pendant, received, waiting, problem, ended, left } = now.engine.status;
  // Cut short with more to fetch: go again as soon as the pendant is back, not a minute later.
  const more = pendant === "idle" && left > 0 && (ended === "dropped" || ended === "stalled");
  if (more) lastPassMs = 0;
  const outcome =
    pendant === "error" ? `failed: ${problem}`
    : pendant === "away" ? "pendant not in range"
    : `${received} pages copied (${ended}), ${left} still on the pendant${!now.linked ? "" : ", " + waiting + " waiting for the computer"}`;
  if (!front() || why !== "timer" || received > 0) await now.note(`Sync (${why}${where}): ${outcome}`).catch(() => {});
  if (alerting && pendant === "idle") {
    await alerts.synced(Date.now(), now.engine.status.hoursFree).catch(() => {});
  }
  // The pendant answered, so Bluetooth is allowed, which Android wants to see before this starts.
  if (staying && front() && pendant === "idle") {
    background.start("Limitful is syncing your pendant", "Turn this off in Limitful, under Settings.");
  }
  const id = remembered();
  if (id && id !== storedPendant) {
    storedPendant = id;
    savePendant(id).catch(() => {});
  }
  watch();
}

/** A pause that should have ended by now. */
const due = () => status?.resumeAtMs != null && Date.now() >= status.resumeAtMs;
let resuming: ReturnType<typeof setTimeout> | null = null;

/** End a pause on time where the app is running then, and have a notification ready for where it is not. */
function plan(ms: number | null): void {
  if (resuming) clearTimeout(resuming);
  resuming = ms === null ? null : setTimeout(() => { pass("resume").catch(() => {}); }, Math.max(0, ms - Date.now()));
  alerts.resumeAt(ms).catch(() => {});
}

function woken(why: Wake | "audio"): void {
  const since = Date.now() - lastPassMs;
  if (why === "audio") {
    // Audio arrives many times a second while someone is talking. On screen the timer does the syncing.
    if (!front() && since >= BACK_MS) pass(why).catch(() => {});
    return;
  }
  running?.then((now) => {
    now.note(`Pendant ${why}`).catch(() => {});
    if (why === "disconnected") now.engine.dropped();
  });
  if (why === "disconnected") return; // the phone is already waiting for it to come back
  if (due() || front() ? since >= AGAIN_MS || why === "reconnected" : since >= (why === "reconnected" ? AGAIN_MS : BACK_MS)) {
    pass(why).catch(() => {});
  }
}

/** Begin syncing for this sign-in. Calling again with the same sign-in changes nothing. */
export function start(saved: Saved): void {
  freeWhen = saved.freeWhen;
  live = saved.live;
  alerting = saved.alerts;
  staying = saved.background;
  if (!staying) background.stop();
  if (!alerting) alerts.off().catch(() => {});
  else if (saved.local && !saved.demo && front()) alerts.allow().catch(() => {});
  if (!saved.local || saved.demo) return stop();
  configure(saved);
  const key = `${saved.address}\n${saved.token}`;
  if (runningKey === key) return;
  halt();
  runningKey = key;
  const token = saved.token;
  const mine = (async (): Promise<Running> => {
    const queue = await openQueue();
    let was = await loadControl();
    let last = await loadLast();
    const engine = new Engine({ control: was, last, onControl: (control) => {
        saveControl(control).catch(() => {});
        if (control.pausedMs !== was.pausedMs) {
          queue.note(control.pausedMs === null ? "Pendant recording again" : "Pendant paused").catch(() => {});
        }
        if (control.resumeAtMs !== was.resumeAtMs) plan(control.resumeAtMs);
        was = control;
      }, radio, queue, stopped: () => runningKey !== key,
      computer: token ? computer(saved.address, token) : undefined, freeWhen: () => freeWhen,
      live: () => live, onHeard: () => woken("audio"),
    });
    const unsubscribe = engine.subscribe((next) => {
      if (runningKey !== key) return;
      status = next;
      if (next.lastSyncMs !== last?.lastSyncMs || next.computerMs !== last?.computerMs || (last && next.hoursFree !== last.hoursFree)) {
        last = { lastSyncMs: next.lastSyncMs, computerMs: next.computerMs, battery: next.battery, hoursFree: next.hoursFree, stored: next.stored };
        saveLast(last).catch(() => {});
      }
      for (const each of listeners) each(next);
    });
    if (was.resumeAtMs !== null) plan(was.resumeAtMs);
    const stopWakes = onWake(woken);
    const timer = setInterval(() => {
      // Off screen this only runs where the app is kept going, which is Android.
      if (front() || (staying && Date.now() - lastPassMs >= BACK_MS)) pass("timer").catch(() => {});
    }, FRONT_MS);
    const appState = AppState.addEventListener("change", (state) => state === "active" && pass("opened").catch(() => {}));
    return {
      linked: !!token, engine, note: queue.note, notes: queue.notes,
      end: () => { unsubscribe(); stopWakes(); clearInterval(timer); appState.remove(); },
    };
  })();
  running = mine;
  mine.then(() => {
    if (running !== mine) return;
    watch();
    const begin = () => { if (running === mine) pass(front() ? "opened" : "started").catch(() => {}); };
    if (passing) passing.then(begin, begin);
    else begin();
  });
}

export function stop(): void {
  configure(null);
  halt();
}

function halt(): void {
  running?.then((was) => was.end()).catch(() => {});
  running = null;
  runningKey = null;
  status = null;
  if (resuming) clearTimeout(resuming);
  resuming = null;
  background.stop();
  for (const each of listeners) each(null);
}

/** Back to how the app was when first installed. */
export async function eraseEverything(): Promise<void> {
  stop();
  await passing?.catch(() => {}); // a page still being saved must not land after the erasing
  await configure(null); // nor must the words of one
  await letGo().catch(() => {});
  await alerts.off();
  await alerts.resumeAt(null);
  const { library } = await openQueue();
  await library.eraseAll();
  uninstall();
  tidy();
  await forget();
  storedPendant = null;
}

/** What the app does at launch, before any screen: iOS may have started it for the pendant alone. */
async function boot(): Promise<void> {
  // The keychain outlives the app: one just installed starts from nothing, not from the last install's sign-in.
  try { tidy(); dropOld(); } catch { /* files from the last share, tried again next time */ }
  const queue = await openQueue();
  if (queue.fresh) {
    await forget();
    await queue.note("Installed");
  }
  storedPendant = await loadPendant();
  remember(storedPendant);
  const saved = await load();
  if (saved?.local) start(saved);
}

/** Done once per launch. Settings are safe to read after it. */
export const booted = boot().catch(() => {});

export function subscribe(listener: (status: Status | null) => void): () => void {
  listeners.add(listener);
  listener(status);
  return () => listeners.delete(listener);
}

export const syncNow = () => pass("asked").catch(() => {});

async function ask(what: (engine: Engine) => Promise<void>): Promise<void> {
  const now = await running;
  if (!now) return;
  background.hold();
  try {
    await what(now.engine);
  } finally {
    background.release();
  }
}

/** Stop the pendant recording, or start it again. How it went is in the status. */
export const setPaused = (paused: boolean) => ask((engine) => engine.setRecording(!paused));

/** Take back a pause or a resume that is still waiting for the pendant. */
export const cancelPause = () => ask((engine) => engine.cancel());

/** When the pause is to end by itself, or null for never. */
export async function setResumeAt(ms: number | null): Promise<void> {
  if (ms !== null) await alerts.allow();
  await ask(async (engine) => engine.setResumeAt(ms));
}

/** Throws with words for the person if the pendant cannot be reached. */
export const setLight = (percent: number) => ask((engine) => engine.light(percent));

/** See how much is on the pendant now, without copying it. */
export const checkPendant = () => ask((engine) => engine.check()).catch(() => {});

/** Delete the audio on the pendant. Throws with words for the person unless the pendant has said it is gone. */
export async function erasePendant(copyFirst: boolean): Promise<void> {
  const now = await running;
  if (!now) throw new Error("The pendant is not connected.");
  const how = copyFirst ? "everything copied first" : "without copying the rest";
  try {
    await ask((engine) => engine.erase(copyFirst));
    await now.note(`Pendant erased, ${how}`).catch(() => {});
  } catch (err) {
    await now.note(`Erasing the pendant (${how}) failed: ${err instanceof Error ? err.message : err}`).catch(() => {});
    throw err;
  } finally {
    pass("erased").catch(() => {});
  }
}

/** Before the app is set up: whether there is a pendant nearby. */
export const look = async () => (await radio.find(15_000)) !== null;

/** Before the app is set up: pair with it, and copy nothing yet. */
export async function pair(): Promise<void> {
  await new Engine({ radio, queue: await openQueue(), freeWhen: () => "computer" }).meet();
  storedPendant = remembered();
  if (storedPendant) await savePendant(storedPendant);
}

/** The latest things that happened, newest first. */
export async function recent(limit = 30): Promise<Note[]> {
  const now = await running;
  return now ? now.notes(limit) : [];
}
