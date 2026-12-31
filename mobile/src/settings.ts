/** What the app remembers: where the computer is, the session with it, the person's keys and their choices. Kept in the keychain. */

import * as SecureStore from "expo-secure-store";

import prompts from "./prompts.json";
import { type Control, type FreeWhen, type Last, NO_CONTROL } from "./engine";

/** The app's colours: as the phone is set, or always one of the two. */
export type Theme = "system" | "light" | "dark";

export type Saved = {
  local: boolean;
  /** Turn speech into text, and where: with a model on this phone, or by sending the audio to Deepgram. */
  speech: boolean;
  hears: "phone" | "deepgram";
  /** The person's own keys, sent only to the company each belongs to. No Claude key means no summaries and no Ask. */
  deepgramKey: string | null;
  claudeKey: string | null;
  claudeModel: string;
  restore: boolean;
  address: string;
  token: string | null;
  freeWhen: FreeWhen;
  /** Tell me, with a notification, when syncing has stopped or the pendant is nearly full. */
  alerts: boolean;
  /** Sync as audio is heard, not only when the pendant comes back or its battery level moves. */
  live: boolean;
  /** Android: keep running, with a notification, so syncing carries on off screen. */
  background: boolean;
  /** The light's brightness as last set from this phone: the pendant cannot be asked. */
  light: number | null;
  theme: Theme;
  /** Looking around with sample recordings. Nothing syncs. */
  demo: boolean;
};

const KEY = "limitful.settings";
const PENDANT = "limitful.pendant";
const CONTROL = "limitful.paused";
const LAST = "limitful.last";
// Readable while the phone is locked, which is when the app syncs in the background.
const LOCKED_TOO = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK };

export async function load(): Promise<Saved | null> {
  try {
    const saved = JSON.parse((await SecureStore.getItemAsync(KEY, LOCKED_TOO)) ?? "null");
    if (!saved || typeof saved.address !== "string") return null;
    return {
      restore: saved.restore === true,
      // Before there was a choice, speech meant a smaller model, which is not used any more. Turning it on again fetches the new one.
      speech: saved.speech === true && !!saved.hears,
      hears: saved.hears === "deepgram" ? "deepgram" : "phone",
      deepgramKey: typeof saved.deepgramKey === "string" ? saved.deepgramKey : null,
      claudeKey: typeof saved.claudeKey === "string" ? saved.claudeKey : null,
      claudeModel: typeof saved.claudeModel === "string" ? saved.claudeModel : prompts.model,
      local: saved.local === true || !!saved.token,
      address: saved.address,
      token: typeof saved.token === "string" ? saved.token : null,
      freeWhen: saved.freeWhen === "phone" ? "phone" : "computer",
      alerts: saved.alerts !== false,
      live: saved.live === true,
      background: saved.background !== false,
      light: typeof saved.light === "number" ? saved.light : null,
      theme: saved.theme === "light" || saved.theme === "dark" ? saved.theme : "system",
      demo: saved.demo === true,
    };
  } catch {
    return null;
  }
}

export async function save(saved: Saved): Promise<void> {
  await SecureStore.setItemAsync(KEY, JSON.stringify(saved), LOCKED_TOO);
}

/** The pendant this phone last used, as the phone names it. */
export async function loadPendant(): Promise<string | null> {
  return SecureStore.getItemAsync(PENDANT, LOCKED_TOO).catch(() => null);
}

export async function savePendant(id: string): Promise<void> {
  await SecureStore.setItemAsync(PENDANT, id, LOCKED_TOO);
}

async function read<T>(key: string): Promise<T | null> {
  try {
    return JSON.parse((await SecureStore.getItemAsync(key, LOCKED_TOO)) ?? "null");
  } catch {
    return null;
  }
}

/** Whether this phone paused the pendant, or means to. */
export async function loadControl(): Promise<Control> {
  const found = await read<Control | number>(CONTROL);
  // The first version kept only the time of the pause.
  return typeof found === "number" ? { ...NO_CONTROL, pausedMs: found } : { ...NO_CONTROL, ...found };
}

export async function saveControl(control: Control): Promise<void> {
  await SecureStore.setItemAsync(CONTROL, JSON.stringify(control), LOCKED_TOO);
}

/** What the pendant and the computer last said, for the moment before they are heard from again. */
export const loadLast = () => read<Last>(LAST);

export async function saveLast(last: Last): Promise<void> {
  await SecureStore.setItemAsync(LAST, JSON.stringify(last), LOCKED_TOO);
}

/** Forget everything, as a newly installed app should: the phone's keychain outlives the app. */
export async function forget(): Promise<void> {
  for (const key of [KEY, PENDANT, CONTROL, LAST]) await SecureStore.deleteItemAsync(key, LOCKED_TOO).catch(() => {});
}
