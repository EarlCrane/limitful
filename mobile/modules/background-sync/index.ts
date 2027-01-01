/**
 * Android stops an app soon after it leaves the screen unless it shows that it is working. This
 * runs a foreground service, with its notification, that keeps the Bluetooth connection and the
 * JavaScript timers going. On iOS the system wakes the app instead and this does nothing.
 */

import { requireOptionalNativeModule } from "expo";
import { AppRegistry, Platform } from "react-native";

type Native = {
  start(title: string, text: string): void;
  stop(): void;
  hold(): void;
  release(): void;
  charging(): boolean;
};

const native = Platform.OS === "android" ? requireOptionalNativeModule<Native>("BackgroundSync") : null;

// React Native pauses timers off screen unless a headless task is running, so this one never ends.
// The service finishes it when it stops.
if (native) AppRegistry.registerHeadlessTask("LimitfulSync", () => () => new Promise<void>(() => {}));

export const supported = native !== null;
/** Call with the app on screen, once Bluetooth has been allowed: Android refuses it otherwise. */
export const start = (title: string, text: string) => native?.start(title, text);
export const stop = () => native?.stop();
const holders = new Set<string>();
/** Keep the processor awake for one sync, or one piece of other work. Let go by itself after ten minutes. */
export const hold = (who = "sync") => { holders.add(who); native?.hold(); };
export const release = (who = "sync") => { holders.delete(who); if (!holders.size) native?.release(); };
/** Whether the phone is on its charger. On iOS see the charging module, which runs the app then. */
export const charging = () => native?.charging() ?? false;
