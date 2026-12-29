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
};

const native = Platform.OS === "android" ? requireOptionalNativeModule<Native>("BackgroundSync") : null;

// React Native pauses timers off screen unless a headless task is running, so this one never ends.
// The service finishes it when it stops.
if (native) AppRegistry.registerHeadlessTask("LimitfulSync", () => () => new Promise<void>(() => {}));

export const supported = native !== null;
/** Call with the app on screen, once Bluetooth has been allowed: Android refuses it otherwise. */
export const start = (title: string, text: string) => native?.start(title, text);
export const stop = () => native?.stop();
/** Keep the processor awake for one sync. Let go by itself after ten minutes. */
export const hold = () => native?.hold();
export const release = () => native?.release();
