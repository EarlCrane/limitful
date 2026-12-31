/**
 * Notifications for when syncing has quietly stopped. The app cannot run a timer while it is
 * off screen, so the warning is booked ahead after every sync and moved on by the next one:
 * it is only ever shown if no sync came in between.
 */

import * as Notifications from "expo-notifications";

import { Platform } from "react-native";

import { alertAt } from "./words";

const STALLED = "limitful-stalled";
const RESUME = "limitful-resume";
const FULL = "limitful-full";
const LOW_HOURS = 4;
const CHANNEL = "syncing";

let allowed: boolean | null = null;
let saidFull = false;

Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: false }),
});

/** Ask once for leave to notify. Call with the app on screen. */
export async function allow(): Promise<boolean> {
  if (allowed !== null) return allowed;
  try {
    // Android 13 and later ask for leave only once there is a channel.
    if (Platform.OS === "android") {
      await Notifications.setNotificationChannelAsync(CHANNEL, {
        name: "Syncing problems", importance: Notifications.AndroidImportance.DEFAULT,
      });
    }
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
    trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: new Date(alertAt(nowMs)), channelId: CHANNEL },
  }).catch(() => {});

  const low = hoursFree !== null && hoursFree < LOW_HOURS;
  if (low && !saidFull) {
    await Notifications.scheduleNotificationAsync({
      identifier: FULL,
      content: {
        title: "The pendant is nearly full",
        body: `It has room for about ${Math.max(0, Math.round(hoursFree))} more hours. Open Limitful to check your sync and storage settings.`,
      },
      trigger: Platform.OS === "android" ? { channelId: CHANNEL } : null,
    }).catch(() => {});
  }
  saidFull = low;
}

export async function off(): Promise<void> {
  await Notifications.cancelScheduledNotificationAsync(STALLED).catch(() => {});
}

/**
 * A pause is to end at this time. The app starts the pendant itself if it is running then. A phone may
 * have put it to sleep, so this is booked for just after, and called off when the pendant starts.
 */
export async function resumeAt(ms: number | null): Promise<void> {
  await Notifications.cancelScheduledNotificationAsync(RESUME).catch(() => {});
  if (ms === null || ms + 60_000 <= Date.now()) return;
  await Notifications.scheduleNotificationAsync({
    identifier: RESUME,
    content: { title: "The pendant is still paused", body: "Open Limitful near it to start recording again." },
    trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: new Date(ms + 60_000), channelId: CHANNEL },
  }).catch(() => {});
}
