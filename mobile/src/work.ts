/**
 * Turning speech into text and having it written up, one run at a time. A run begins after each
 * sync, when the settings change, and while the phone charges, and goes on until there is nothing
 * left to do or the phone needs it to stop.
 */

import { AppState, Platform } from "react-native";

import * as background from "../modules/background-sync";
import * as charger from "../modules/charging";
import { archive } from "./archive";
import { Stopped } from "./claude";
import { listen } from "./deepgram";
import { install, installed, type Hearing, listenHere, oggOf } from "./media";
import { openQueue } from "./queue";
import type { Saved } from "./settings";
import type { Local } from "./shelf";
import { writeUp } from "./write";

export type Work = {
  doing: "" | "downloading" | "hearing";
  /** How much of the speech model has been downloaded, in MB. */
  got: number;
  /** What went wrong the last time, in words for the person. Null once it works again. */
  speech: string | null;
  claude: string | null;
  /** Goes up each time there is something new to show. */
  changes: number;
};
/** On screen, on the charger, or woken off screen for a moment. */
type When = "open" | "charging" | "away";

/** Off screen without a charger, only as long as iOS allows an app it woke. */
const AWAY_MS = 20_000;
/** After a problem, how long before trying again by itself. */
const REST_MS = 5 * 60_000;
/** Write up what is ready after this many recordings, so a long queue does not hold it back. */
const SOME = 10;

type Settings = Pick<Saved, "speech" | "hears" | "deepgramKey" | "claudeKey" | "claudeModel" | "address" | "token">;
let settings: Settings | null = null;
let key = "";
let running: Promise<void> | null = null;
let hearing: Hearing | null = null;
/** Ends what is on its way over the network when the settings change. */
let halt = new AbortController();
const rest = { speech: 0, claude: 0 };
/** Recordings that cannot be read. Tried again when the settings change or the app is next started. */
const skipped: number[] = [];

let state: Work = { doing: "", got: 0, speech: null, claude: null, changes: 0 };
const listeners = new Set<(state: Work) => void>();
function tell(next: Partial<Work>): void {
  state = { ...state, ...next };
  for (const each of listeners) each(state);
}
const updated = () => tell({ changes: state.changes + 1 });
export function onWork(listener: (state: Work) => void): () => void {
  listeners.add(listener);
  listener(state);
  return () => { listeners.delete(listener); };
}

const words = (error: unknown) => error instanceof Error ? error.message : String(error);

/** Follow these settings from now on. Null for nothing to do. Resolves once whatever was going on has stopped. */
export async function configure(next: Settings | null): Promise<void> {
  const now = next ? JSON.stringify([next.speech, next.hears, next.deepgramKey, next.claudeKey, next.claudeModel, next.address, next.token]) : "";
  if (now === key) return running ?? undefined;
  key = now;
  settings = next;
  rest.speech = rest.claude = 0;
  skipped.length = 0;
  hearing?.stop();
  halt.abort();
  halt = new AbortController();
  tell({ speech: null, claude: null });
  if (!next?.speech && !next?.claudeKey) charger.cancel();
  await running;
  if (key === now) work();
}

/** Do what there is to do. Asked for again while that is going on, it is the same run. */
export function work(): Promise<void> {
  if (!settings || (!settings.speech && !settings.claudeKey)) return Promise.resolve();
  const when: When = AppState.currentState !== "background" ? "open" : charger.given() || background.charging() ? "charging" : "away";
  running ??= run(settings, when).catch(() => {}).finally(() => {
    running = null;
    if (state.doing) tell({ doing: "" });
  });
  return running;
}

async function run(mine: Settings, when: When): Promise<void> {
  const began = Date.now(), { signal } = halt;
  const front = () => AppState.currentState !== "background";
  const active = () => settings === mine && (when === "open" ? front()
    : when === "charging" ? front() || charger.given() || background.charging() : Date.now() - began < AWAY_MS);
  const local = await openQueue();
  const linked = mine.token ? archive(local.db, mine.address, mine.token) : null;
  // iOS can freeze an app it woke at any moment, and an answer that is paid for would be lost.
  const claude = mine.claudeKey && (when !== "away" || Platform.OS === "android") ? { key: mine.claudeKey, model: mine.claudeModel, signal } : null;
  const going = () => {
    if (!active()) return false;
    if (!front()) background.hold("work");
    return true;
  };
  const attempt = async (what: "speech" | "claude", task: () => Promise<boolean>): Promise<boolean> => {
    if (Date.now() < rest[what] || !active()) return false;
    try {
      const more = await task();
      if (state[what] && active()) tell({ [what]: null });
      return more;
    } catch (error) {
      // Off screen the connection is often cut, which says nothing about the next time.
      if (active() && when === "open") {
        rest[what] = Date.now() + REST_MS;
        tell({ [what]: words(error) });
      }
      return false;
    }
  };
  try {
    for (let more = true; more;) {
      more = await attempt("speech", () => hearSome(local, mine, when, active, signal));
      if (claude) await attempt("claude", async () => { await writeUp({ local, linked, claude, updated, active: going }); return false; });
    }
  } finally {
    await hearing?.close().catch(() => {});
    hearing = null;
    if (when !== "open") background.release("work");
  }
}

/** Turn some recordings into text, newest first. Whether there may be more. */
async function hearSome(local: Local, mine: Settings, when: When, active: () => boolean, signal: AbortSignal): Promise<boolean> {
  if (!mine.speech) return false;
  const here = mine.hears === "phone";
  // A phone's own processor is kept busy only while the person is looking or it is on its charger.
  if (here ? when === "away" : !mine.deepgramKey) return false;
  if (here && !installed()) {
    if (when !== "open") return false;
    tell({ doing: "downloading", got: 0 });
    await install(signal, (megabytes) => { if (megabytes >= state.got + 5) tell({ got: megabytes }); });
  }
  for (let done = 0; done < SOME; done++) {
    const clip = await local.library.next(skipped);
    if (!clip || !active()) return false;
    if (state.doing !== "hearing") tell({ doing: "hearing" });
    if (when !== "open") background.hold("work");
    let lines;
    try {
      if (here) {
        hearing ??= await listenHere(when === "open");
        // Left the screen or changed the settings while the model was loading.
        if (!active()) return false;
        lines = await hearing.hear(clip.id);
      } else {
        lines = await listen(mine.deepgramKey!, await oggOf(clip.id), signal);
      }
    } catch (error) {
      if (error instanceof Stopped || (here && !hearing)) throw error;
      // One recording that cannot be read must not hold up every one behind it.
      if (active()) skipped.push(clip.id);
      continue;
    }
    if (!lines || settings !== mine) return false;
    await local.library.transcribed(clip, lines);
    updated();
  }
  return true;
}

/** Try again now, whatever went wrong before. */
export function retry(): void {
  rest.speech = rest.claude = 0;
  work();
}

AppState.addEventListener("change", (next) => {
  if (next !== "background") return;
  // iOS ends an app that uses the graphics chip off screen.
  hearing?.stop();
  if (settings?.speech || settings?.claudeKey) charger.schedule();
});
charger.whenCharging(async () => {
  await running;
  await work();
});
