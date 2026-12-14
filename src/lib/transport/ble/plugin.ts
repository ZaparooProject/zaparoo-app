/**
 * The native Bluetooth LE plugin and the conversions its calls need. The app
 * calls the plugin directly rather than through its BleClient wrapper:
 * BleClient runs every call for every peripheral through one queue, so a
 * connect the plugin never answers would hold up every later call.
 */

import { BluetoothLe } from "@capacitor-community/bluetooth-le";

export { BluetoothLe };

/** The name the plugin registers with the native bridge. */
export const BLUETOOTH_PLUGIN = "BluetoothLe";

/** Android's high connection priority, as the plugin numbers it. */
export const CONNECTION_PRIORITY_HIGH = 1;

/** Bytes as the plugin's hex strings. */
export function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return hex;
}

/**
 * A value the plugin returned. Native platforms answer with a hex string,
 * which may separate bytes with spaces; the web answers with a DataView.
 */
export function valueToBytes(value: unknown): Uint8Array {
  if (typeof value === "string") {
    const hex = value.replace(/\s+/g, "");
    const bytes = new Uint8Array(Math.floor(hex.length / 2));
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    }
    return bytes;
  }
  if (value instanceof DataView) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  return new Uint8Array(0);
}

/** The event the plugin sends when a peripheral disconnects. */
export function disconnectedEvent(deviceId: string): string {
  return `disconnected|${deviceId}`;
}

/** The event the plugin sends for each notification on a characteristic. */
export function notificationEvent(
  deviceId: string,
  service: string,
  characteristic: string,
): string {
  return `notification|${deviceId}|${service.toLowerCase()}|${characteristic.toLowerCase()}`;
}
