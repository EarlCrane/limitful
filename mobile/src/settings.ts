/** What the app remembers: where the computer is, the session with it, and one choice. Kept in the keychain. */

import * as SecureStore from "expo-secure-store";

import type { FreeWhen } from "./engine";

export type Saved = { address: string; token: string | null; freeWhen: FreeWhen };

const KEY = "limitful.settings";
const PENDANT = "limitful.pendant";
// Readable while the phone is locked, which is when the app syncs in the background.
const LOCKED_TOO = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK };

export async function load(): Promise<Saved | null> {
  try {
    const saved = JSON.parse((await SecureStore.getItemAsync(KEY, LOCKED_TOO)) ?? "null");
    if (!saved || typeof saved.address !== "string") return null;
    return {
      address: saved.address,
      token: typeof saved.token === "string" ? saved.token : null,
      freeWhen: saved.freeWhen === "phone" ? "phone" : "computer",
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
