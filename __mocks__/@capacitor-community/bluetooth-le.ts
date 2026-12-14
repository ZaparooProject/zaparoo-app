import { vi } from "vitest";

type BleEventCallback = (event?: unknown) => void;
const listeners: Map<string, BleEventCallback[]> = new Map();

const ZAPAROO_SERVICE_UUID = "0da70001-b359-443b-836f-477d34b6a638";

function defaults() {
  return {
    initialize: () => Promise.resolve(undefined),
    isEnabled: () => Promise.resolve({ value: true }),
    isLocationEnabled: () => Promise.resolve({ value: true }),
    // Capacitor's base plugin method, answered for the plugin's aliases.
    checkPermissions: () =>
      Promise.resolve({
        ACCESS_COARSE_LOCATION: "granted",
        ACCESS_FINE_LOCATION: "granted",
        BLUETOOTH: "granted",
        BLUETOOTH_ADMIN: "granted",
        BLUETOOTH_SCAN: "granted",
        BLUETOOTH_CONNECT: "granted",
      }),
    openAppSettings: () => Promise.resolve(undefined),
    openBluetoothSettings: () => Promise.resolve(undefined),
    openLocationSettings: () => Promise.resolve(undefined),
    requestLEScan: () => Promise.resolve(undefined),
    stopLEScan: () => Promise.resolve(undefined),
    getDevices: () => Promise.resolve({ devices: [] }),
    connect: () => Promise.resolve(undefined),
    disconnect: () => Promise.resolve(undefined),
    getMtu: () => Promise.resolve({ value: 512 }),
    requestConnectionPriority: () => Promise.resolve(undefined),
    read: () => Promise.resolve({ value: "" }),
    write: () => Promise.resolve(undefined),
    startNotifications: () => Promise.resolve(undefined),
    stopNotifications: () => Promise.resolve(undefined),
  };
}

const methods = defaults();
type MethodName = keyof typeof methods;

export const BluetoothLe = {
  ...(Object.fromEntries(
    Object.entries(methods).map(([name, impl]) => [
      name,
      vi.fn().mockImplementation(impl),
    ]),
  ) as {
    [K in MethodName]: ReturnType<typeof vi.fn>;
  }),
  addListener: vi
    .fn()
    .mockImplementation(
      async (eventName: string, callback: BleEventCallback) => {
        const eventListeners = listeners.get(eventName) || [];
        eventListeners.push(callback);
        listeners.set(eventName, eventListeners);
        return {
          remove: vi.fn().mockImplementation(async () => {
            const current = listeners.get(eventName) || [];
            const index = current.indexOf(callback);
            if (index > -1) current.splice(index, 1);
          }),
        };
      },
    ),
  removeAllListeners: vi.fn().mockImplementation(async () => {
    listeners.clear();
  }),
};

function emit(eventName: string, event: unknown): void {
  for (const callback of [...(listeners.get(eventName) || [])]) {
    callback(event);
  }
}

/** Bytes as the hex string the native plugin sends. */
export function __toHex(bytes: ArrayLike<number>): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Simulates a notification on a characteristic of Core's service. */
export function __simulateNotification(event: {
  deviceId: string;
  characteristic: string;
  service?: string;
  value: ArrayLike<number>;
}): void {
  const service = (event.service ?? ZAPAROO_SERVICE_UUID).toLowerCase();
  emit(
    `notification|${event.deviceId}|${service}|${event.characteristic.toLowerCase()}`,
    { value: __toHex(event.value) },
  );
}

/** Simulates an advertisement seen during a scan. */
export function __simulateScanResult(event: {
  deviceId: string;
  name?: string;
  localName?: string;
  rssi?: number;
  uuids?: string[];
}): void {
  const { deviceId, name, ...rest } = event;
  emit("onScanResult", { device: { deviceId, name }, ...rest });
}

/** Simulates the peripheral dropping the connection. */
export function __simulateDisconnected(deviceId: string): void {
  emit(`disconnected|${deviceId}`, undefined);
}

/** Listeners registered for an event name, or for names starting with it. */
export function __bluetoothListenerCount(eventNameOrPrefix: string): number {
  let count = 0;
  for (const [name, callbacks] of listeners) {
    if (name === eventNameOrPrefix || name.startsWith(eventNameOrPrefix)) {
      count += callbacks.length;
    }
  }
  return count;
}

/** Reset the mock state between tests. */
export function __resetBluetoothMock(): void {
  listeners.clear();
  for (const [name, impl] of Object.entries(defaults())) {
    BluetoothLe[name as MethodName].mockReset().mockImplementation(impl);
  }
  BluetoothLe.addListener.mockClear();
  BluetoothLe.removeAllListeners.mockClear();
}
