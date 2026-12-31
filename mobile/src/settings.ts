/** What the app remembers: where the computer is, the session with it, and one choice. Kept in the keychain. */

import * as SecureStore from "expo-secure-store";

import type { FreeWhen } from "./engine";

export type Saved = {
  local: boolean;
  speech: boolean;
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
  /** Looking around with sample recordings. Nothing syncs. */
  demo: boolean;
};

const KEY = "limitful.settings";
const PENDANT = "limitful.pendant";
const PAUSED = "limitful.paused";
// Readable while the phone is locked, which is when the app syncs in the background.
const LOCKED_TOO = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK };

export async function load(): Promise<Saved | null> {
  try {
    const saved = JSON.parse((await SecureStore.getItemAsync(KEY, LOCKED_TOO)) ?? "null");
    if (!saved || typeof saved.address !== "string") return null;
    return {
      restore: saved.restore === true,
      speech: saved.speech === true,
      local: saved.local === true || !!saved.token,
      address: saved.address,
      token: typeof saved.token === "string" ? saved.token : null,
      freeWhen: saved.freeWhen === "phone" ? "phone" : "computer",
      alerts: saved.alerts !== false,
      live: saved.live === true,
      background: saved.background !== false,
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

/** When this phone paused the pendant, if it still is. */
export async function loadPaused(): Promise<number | null> {
  return Number(await SecureStore.getItemAsync(PAUSED, LOCKED_TOO).catch(() => null)) || null;
}

export async function savePaused(ms: number | null): Promise<void> {
  if (ms === null) await SecureStore.deleteItemAsync(PAUSED, LOCKED_TOO);
  else await SecureStore.setItemAsync(PAUSED, String(ms), LOCKED_TOO);
}

/** Forget everything, as a newly installed app should: the phone's keychain outlives the app. */
export async function forget(): Promise<void> {
  await SecureStore.deleteItemAsync(KEY, LOCKED_TOO).catch(() => {});
  await SecureStore.deleteItemAsync(PENDANT, LOCKED_TOO).catch(() => {});
  await SecureStore.deleteItemAsync(PAUSED, LOCKED_TOO).catch(() => {});
}
