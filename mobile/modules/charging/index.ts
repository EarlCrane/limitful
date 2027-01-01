/**
 * iOS lets an app work for some minutes, off screen, while the phone charges and is not in use. It
 * chooses when. This asks for that time and says when it begins and ends. On Android the
 * background service is running anyway, so there this does nothing.
 */

import { requireOptionalNativeModule } from "expo";
import { Platform } from "react-native";

type Native = {
  schedule(): Promise<void>;
  cancel(): Promise<void>;
  running(): Promise<boolean>;
  finished(): Promise<void>;
  addListener(name: "change", listener: (event: { on: boolean }) => void): { remove(): void };
};

const native = Platform.OS === "ios" ? requireOptionalNativeModule<Native>("Charging") : null;

let on = false;
/** Whether iOS is giving the app time at this moment. */
export const given = () => on;

/** `run` is called each time iOS gives the app time. It should end soon after `given` turns false. */
export function whenCharging(run: () => Promise<void>): void {
  if (!native) return;
  const begin = () => {
    if (on) return;
    on = true;
    run().catch(() => {}).finally(() => { if (on) native.finished().catch(() => {}); on = false; });
  };
  native.addListener("change", (event) => { if (event.on) begin(); else on = false; });
  // iOS may have started the app for this, before there was anything here to tell.
  native.running().then((already) => { if (already) begin(); }).catch(() => {});
}

export const schedule = () => { native?.schedule().catch(() => {}); };
export const cancel = () => { native?.cancel().catch(() => {}); };
