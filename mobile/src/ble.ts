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

let shared: BleManager | null = null;

function manager(): BleManager {
  // The restore identifier lets iOS hand a connection back if it restarts the app in the
  // background. Nothing is done with the restored state: the next pass connects afresh.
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
    }, 3000);
    const subscription = ble.onStateChange((now) => {
      if (now === State.Unknown || now === State.Resetting) return;
      clearTimeout(timer);
      subscription.remove();
      resolve(now);
    }, true);
  });
  if (state === State.Unauthorized) throw new PendantError("Allow Bluetooth for Limitful in the phone's settings.");
  if (state !== State.PoweredOn) throw new PendantError("Bluetooth is off.");
}

function isPendant(device: Device): boolean {
  const name = (device.localName ?? device.name ?? "").toLowerCase();
  const services = (device.serviceUUIDs ?? []).map((uuid) => uuid.toLowerCase());
  return services.includes(SERVICE_UUID) || name.includes("limitless") || name.includes("pendant");
}

async function open(id: string): Promise<Connection> {
  const ble = manager();
  let up = false;
  const link: Link = {
    onNotify: null,
    connected: () => up,
    write: async (packet) => {
      await within(WRITE_MS, "The pendant did not answer.",
        ble.writeCharacteristicWithResponseForDevice(id, SERVICE_UUID, TX_CHAR_UUID, toBase64(packet)));
    },
  };
  // A bigger MTU means fewer, larger notifications. iOS settles this by itself.
  try {
    await within(CONNECT_MS + 2000, "The pendant did not connect.",
      ble.connectToDevice(id, { timeout: CONNECT_MS, ...(Platform.OS === "android" ? { requestMTU: 517 } : {}) }));
  } catch (err) {
    await ble.cancelDeviceConnection(id).catch(() => {});
    throw err;
  }
  up = true;
  const gone = ble.onDeviceDisconnected(id, () => (up = false));
  try {
    await within(CONNECT_MS, "The pendant did not answer.", ble.discoverAllServicesAndCharacteristicsForDevice(id));
    await wait(SETTLE_MS);
  } catch (err) {
    gone.remove();
    await ble.cancelDeviceConnection(id).catch(() => {});
    throw err;
  }
  const notifications = ble.monitorCharacteristicForDevice(id, SERVICE_UUID, RX_CHAR_UUID, (error, characteristic) => {
    if (error || !characteristic?.value) return;
    link.onNotify?.(fromBase64(characteristic.value));
  });
  await wait(SETTLE_MS);
  return {
    link,
    battery: async () => {
      try {
        const read = await ble.readCharacteristicForDevice(id, BATTERY_SERVICE_UUID, BATTERY_CHAR_UUID);
        const level = read.value ? fromBase64(read.value)[0] : undefined;
        return level !== undefined && level <= 100 ? level : null;
      } catch {
        return null;
      }
    },
    close: async () => {
      up = false;
      notifications.remove();
      gone.remove();
      await ble.cancelDeviceConnection(id).catch(() => {});
    },
  };
}

export const radio: Radio = {
  async find(timeoutMs) {
    await ready();
    const ble = manager();
    // One this phone is already holding, say after iOS brought the app back.
    const held = await ble.connectedDevices([SERVICE_UUID]).catch(() => []);
    let id: string | null = held[0]?.id ?? null;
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
