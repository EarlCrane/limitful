/** What the app remembers: where the computer is, the session with it, and one choice. Kept in the keychain. */

import * as SecureStore from "expo-secure-store";

import type { FreeWhen } from "./engine";

export type Saved = { address: string; token: string | null; freeWhen: FreeWhen };

const KEY = "limitful.settings";

export async function load(): Promise<Saved | null> {
  try {
    const saved = JSON.parse((await SecureStore.getItemAsync(KEY)) ?? "null");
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
  await SecureStore.setItemAsync(KEY, JSON.stringify(saved));
}
