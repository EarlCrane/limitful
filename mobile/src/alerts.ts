/**
 * Notifications for when syncing has quietly stopped. The app cannot run a timer while it is
 * off screen, so the warning is booked ahead after every sync and moved on by the next one:
 * it is only ever shown if no sync came in between.
 */

import * as Notifications from "expo-notifications";

import { alertAt } from "./words";

const STALLED = "limitful-stalled";
const FULL = "limitful-full";
const LOW_HOURS = 4;

let allowed: boolean | null = null;
let saidFull = false;

Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: false }),
});

/** Ask once for leave to notify. Call with the app on screen. */
export async function allow(): Promise<boolean> {
  if (allowed !== null) return allowed;
  try {
    const now = await Notifications.getPermissionsAsync();
    allowed = now.granted || (now.canAskAgain && (await Notifications.requestPermissionsAsync()).granted);
  } catch {
    allowed = false;
  }
  return allowed;
}

/** The pendant synced just now: move the "not syncing" warning on, and warn if it is filling up. */
export async function synced(nowMs: number, hoursFree: number | null): Promise<void> {
  await Notifications.cancelScheduledNotificationAsync(STALLED).catch(() => {});
  const at = new Date(nowMs).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  await Notifications.scheduleNotificationAsync({
    identifier: STALLED,
    content: {
      title: "The pendant has stopped syncing",
      body: `Nothing has come from it since ${at}. Open Limitful near the pendant.`,
    },
    trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: new Date(alertAt(nowMs)) },
  }).catch(() => {});

  const low = hoursFree !== null && hoursFree < LOW_HOURS;
  if (low && !saidFull) {
    await Notifications.scheduleNotificationAsync({
      identifier: FULL,
      content: {
        title: "The pendant is nearly full",
        body: `It has room for about ${Math.max(0, Math.round(hoursFree))} more hours. It is emptied once your computer has its recordings.`,
      },
      trigger: null,
    }).catch(() => {});
  }
  saidFull = low;
}

export async function off(): Promise<void> {
  await Notifications.cancelScheduledNotificationAsync(STALLED).catch(() => {});
}
