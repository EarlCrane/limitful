/** Bluetooth: finding the pendant and holding a connection to it. Everything else is in pendant/. */

import { PermissionsAndroid, Platform } from "react-native";
import { BleATTErrorCode, BleError, BleManager, type Device, State } from "react-native-ble-plx";

import type { Connection, Radio } from "./engine";
import { fromBase64, toBase64 } from "./pendant/bytes";
import {
  BATTERY_CHAR_UUID,
  BATTERY_SERVICE_UUID,
  RX_CHAR_UUID,
  SERVICE_UUID,
  TX_CHAR_UUID,
} from "./pendant/protocol";
import { type Link, PendantError } from "./pendant/sync";

const SETTLE_MS = 1000; // the pendant needs a moment after connecting and after subscribing
const CONNECT_MS = 15_000; // iOS would otherwise wait for a pendant for ever
const WRITE_MS = 30_000; // long enough to accept the phone's request to pair
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** `work`, or a PendantError saying `what` if it takes longer than `ms`. */
function within<T>(ms: number, what: string, work: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new PendantError(what)), ms);
    work.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (err) => { clearTimeout(timer); reject(err); },
    );
  });
}

/** Why the app might want to sync now. On iOS these arrive even while the app is not on screen. */
export type Wake = "reconnected" | "disconnected" | "battery";

let shared: BleManager | null = null;
const wakers = new Set<(why: Wake) => void>();
const tell = (why: Wake) => { for (const each of wakers) each(why); };

/** The connection being held open, and the standing request to connect, if any. */
let live: { id: string; connection: Connection } | null = null;
let arming: { id: string; done: Promise<void>; claimed: boolean } | null = null;
let known: string | null = null; // the pendant last connected to

/**
 * Ask the phone to connect to the pendant whenever it is in reach. The request never times
 * out, and iOS keeps it while the app is suspended, waking the app when it connects.
 * Asking twice is an error in the library, so there is only ever one request.
 */
function arm(id: string): { done: Promise<void>; claimed: boolean } {
  if (arming?.id === id) return arming;
  const ble = manager();
  const done = (async () => {
    if (await ble.isDeviceConnected(id).catch(() => false)) return;
    // A bigger MTU means fewer, larger notifications. iOS settles this by itself.
    await ble.connectToDevice(id, Platform.OS === "android" ? { requestMTU: 517 } : undefined);
  })();
  const mine = { id, done, claimed: false };
  arming = mine;
  done.then(
    () => { if (arming === mine) arming = null; if (!mine.claimed) tell("reconnected"); },
    () => {
      if (arming === mine) arming = null;
      if (Platform.OS === "android") later();
    },
  );
  return mine;
}

// Android gives up on a connection after half a minute, and does not scan with the screen off, so ask again.
const AGAIN_MS = 3 * 60_000;
let retry: ReturnType<typeof setTimeout> | null = null;
function later(): void {
  retry ??= setTimeout(() => { retry = null; watch(); }, AGAIN_MS);
}

function manager(): BleManager {
  // The restore identifier lets iOS start the app again in the background when the pendant
  // connects. Nothing is done with the restored state: watch() and the next pass pick it up.
  shared ??= new BleManager({ restoreStateIdentifier: "limitful-pendant", restoreStateFunction: () => {} });
  return shared;
}

async function allowed(): Promise<boolean> {
  if (Platform.OS !== "android") return true;
  const wanted =
    Number(Platform.Version) >= 31
      ? [PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN, PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT]
      : [PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION];
  const answers = await PermissionsAndroid.requestMultiple(wanted);
  return wanted.every((name) => answers[name] === PermissionsAndroid.RESULTS.GRANTED);
}

/** Wait a little for Bluetooth to be ready; say why if it is not. */
async function ready(): Promise<void> {
  if (!(await allowed())) throw new PendantError("Allow Bluetooth for Limitful in the phone's settings.");
  const ble = manager();
  const state = await new Promise<State>((resolve) => {
    const timer = setTimeout(() => {
      subscription.remove();
      ble.state().then(resolve);
    }, 6000);
    const subscription = ble.onStateChange((now) => {
      if (now === State.Unknown || now === State.Resetting) return;
      clearTimeout(timer);
      subscription.remove();
      resolve(now);
    }, true);
  });
  if (state === State.Unauthorized) throw new PendantError("Allow Bluetooth for Limitful in the phone's settings.");
  if (state === State.PoweredOff) throw new PendantError("Bluetooth is off.");
  // Just installed, or just switched on: the phone has not said yet. The next pass will know.
  if (state !== State.PoweredOn) throw new PendantError("Bluetooth is not ready yet.");
}

function isPendant(device: Device): boolean {
  const name = (device.localName ?? device.name ?? "").toLowerCase();
  const services = (device.serviceUUIDs ?? []).map((uuid) => uuid.toLowerCase());
  return services.includes(SERVICE_UUID) || name.includes("limitless") || name.includes("pendant");
}

async function open(id: string): Promise<Connection> {
  const ble = manager();
  if (live?.id === id && live.connection.link.connected()) return live.connection;
  known = id;
  const request = arm(id);
  request.claimed = true;
  try {
    await within(CONNECT_MS, "The pendant did not connect.", request.done);
  } catch (err) {
    request.claimed = false; // the request stands: whoever is listening hears when it connects
    throw err;
  }
  let up = true;
  const link: Link = {
    onNotify: null,
    connected: () => up,
    write: async (packet) => {
      await within(WRITE_MS, "The pendant did not answer.",
        ble.writeCharacteristicWithResponseForDevice(id, SERVICE_UUID, TX_CHAR_UUID, toBase64(packet)));
    },
  };
  const subscriptions: { remove(): void }[] = [];
  const drop = () => {
    up = false;
    for (const each of subscriptions.splice(0)) each.remove();
    if (live?.connection === connection) live = null;
  };
  let level: number | null = null;
  const connection: Connection = {
    link,
    battery: async () => {
      try {
        const read = await ble.readCharacteristicForDevice(id, BATTERY_SERVICE_UUID, BATTERY_CHAR_UUID);
        const now = read.value ? fromBase64(read.value)[0] : undefined;
        return now !== undefined && now <= 100 ? (level = now) : null;
      } catch {
        return null;
      }
    },
    // Finished for now. The connection stays, so the pendant can wake the app later.
    rest: async () => {},
    close: async () => {
      drop();
      await ble.cancelDeviceConnection(id).catch(() => {});
    },
  };
  subscriptions.push(ble.onDeviceDisconnected(id, () => {
    drop();
    tell("disconnected");
    arm(id); // and connect again when it is back in reach
  }));
  try {
    await within(CONNECT_MS, "The pendant did not answer.", ble.discoverAllServicesAndCharacteristicsForDevice(id));
    await wait(SETTLE_MS);
  } catch (err) {
    await connection.close();
    throw err;
  }
  subscriptions.push(ble.monitorCharacteristicForDevice(id, SERVICE_UUID, RX_CHAR_UUID, (error, characteristic) => {
    if (error || !characteristic?.value) return;
    link.onNotify?.(fromBase64(characteristic.value));
  }));
  // The battery level changing is the one thing the pendant says unasked, so it is the app's clock in the background.
  subscriptions.push(ble.monitorCharacteristicForDevice(id, BATTERY_SERVICE_UUID, BATTERY_CHAR_UUID, (error, characteristic) => {
    if (error || !characteristic?.value) return;
    const now = fromBase64(characteristic.value)[0];
    if (now === level) return;
    level = now;
    tell("battery");
  }));
  await wait(SETTLE_MS);
  if (!up) throw new PendantError("The pendant did not connect.");
  live = { id, connection };
  return connection;
}

/** Hear about the pendant coming, going, or its battery level moving. */
export function onWake(listener: (why: Wake) => void): () => void {
  wakers.add(listener);
  return () => wakers.delete(listener);
}

/** The pendant this phone last used, so it can be waited for without a scan. */
export function remember(id: string | null): void {
  known ??= id;
}
export const remembered = () => known;

/** Stop holding or asking for any pendant. */
export async function letGo(): Promise<void> {
  const id = known;
  known = null;
  if (retry) clearTimeout(retry);
  retry = null;
  if (live) await live.connection.close();
  else if (id) await manager().cancelDeviceConnection(id).catch(() => {});
}

/** Keep asking for the remembered pendant. Safe to call at any time. */
let listening = false;
export function watch(): void {
  if (!listening) {
    listening = true; // Bluetooth switched back on: ask again
    manager().onStateChange((state) => state === State.PoweredOn && watch());
  }
  if (!known || live?.connection.link.connected()) return;
  manager().state().then((state) => {
    if (state === State.PoweredOn && known) arm(known);
  }).catch(() => {});
}

export const radio: Radio = {
  async find(timeoutMs) {
    await ready();
    const ble = manager();
    // One this phone is already holding, say after iOS brought the app back.
    const held = await ble.connectedDevices([SERVICE_UUID]).catch(() => []);
    let id: string | null = live?.id ?? held[0]?.id ?? null;
    if (!id) {
      id = await new Promise<string | null>((resolve, reject) => {
        const timer = setTimeout(() => resolve(null), timeoutMs);
        ble
          .startDeviceScan(null, null, (error, device) => {
            if (error) {
              clearTimeout(timer);
              reject(new PendantError(error.reason ?? error.message));
            } else if (device && isPendant(device)) {
              clearTimeout(timer);
              resolve(device.id);
            }
          })
          .catch(reject);
      }).finally(() => ble.stopDeviceScan().catch(() => {}));
    }
    if (!id) return null;
    const found = id;
    return { open: () => open(found) };
  },

  refused(err) {
    if (!(err instanceof BleError)) return false;
    const att = err.attErrorCode;
    if (
      att === BleATTErrorCode.InsufficientAuthentication ||
      att === BleATTErrorCode.InsufficientAuthorization ||
      att === BleATTErrorCode.InsufficientEncryption
    ) {
      return true;
    }
    return /encryption|authentication/i.test(`${err.reason ?? ""} ${err.message}`);
  },
};
