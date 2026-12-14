/** Finds nearby Zaparoo Core devices advertising the API service. */

import type { ScanResult } from "@capacitor-community/bluetooth-le";
import { logger } from "@/lib/logger";
import { BLE_SERVICE_UUID } from "./constants";
import { BluetoothLe } from "./plugin";

export interface NearbyBluetoothDevice {
  /** The phone's handle for the peripheral: a MAC on Android, a UUID on iOS. */
  peripheralId: string;
  name: string;
  rssi?: number;
}

export interface BluetoothScan {
  stop: () => Promise<void>;
}

/** A scan result as the native plugin sends it, before any conversion. */
type ScannedEvent = Pick<ScanResult, "device" | "localName" | "rssi" | "uuids">;

/**
 * Both platforms filter the scan by service natively. An advertisement that
 * lists its services must still name this one, so a stray result from a
 * stack that ignores the filter is dropped.
 */
function advertisesService(event: ScannedEvent): boolean {
  const uuids = event.uuids;
  if (uuids === undefined || uuids.length === 0) return true;
  return uuids.some(
    (uuid) => uuid.toLowerCase() === BLE_SERVICE_UUID.toLowerCase(),
  );
}

/**
 * Starts scanning and reports each Core once per scan, with updates when its
 * name or signal changes. The caller must check readiness first.
 */
export async function startBluetoothScan(
  onDevice: (device: NearbyBluetoothDevice) => void,
): Promise<BluetoothScan> {
  const seen = new Map<string, NearbyBluetoothDevice>();
  const handle = await BluetoothLe.addListener(
    "onScanResult",
    (event: ScannedEvent) => {
      const id = event.device?.deviceId;
      if (!id || !advertisesService(event)) return;
      const previous = seen.get(id);
      const name =
        event.localName?.trim() ||
        event.device.name?.trim() ||
        previous?.name ||
        "";
      const device: NearbyBluetoothDevice = {
        peripheralId: id,
        name,
        rssi: event.rssi ?? previous?.rssi,
      };
      if (
        previous &&
        previous.name === device.name &&
        previous.rssi === device.rssi
      ) {
        return;
      }
      seen.set(id, device);
      onDevice(device);
    },
  );

  try {
    // Duplicates on: a name or signal that changes, or a name that only
    // arrives in a later scan response, must still be reported.
    await BluetoothLe.requestLEScan({
      services: [BLE_SERVICE_UUID],
      allowDuplicates: true,
    });
  } catch (error) {
    await handle.remove();
    throw error;
  }

  let stopped = false;
  return {
    stop: async () => {
      if (stopped) return;
      stopped = true;
      await handle.remove();
      try {
        await BluetoothLe.stopLEScan();
      } catch (error) {
        logger.debug("Stopping the Bluetooth scan failed", error);
      }
    },
  };
}

/**
 * Scans until a peripheral passes `match`, the timeout passes or `signal`
 * aborts. Used to find a known Core again when its peripheral handle has
 * changed or a connect to it hangs.
 *
 * `accept` is asked again on every update of a peripheral, so one whose
 * name arrives in a later scan response can still be accepted; `match` runs
 * once per peripheral, after `accept` passes it.
 */
export async function findBluetoothDevice(
  match: (device: NearbyBluetoothDevice) => Promise<boolean>,
  timeoutMs: number,
  signal?: AbortSignal,
  accept: (device: NearbyBluetoothDevice) => boolean = () => true,
): Promise<NearbyBluetoothDevice | null> {
  return new Promise((resolve) => {
    let settled = false;
    let scan: BluetoothScan | null = null;
    const checking = new Set<string>();
    const finish = (device: NearbyBluetoothDevice | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void scan?.stop();
      resolve(device);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    if (signal?.aborted) {
      finish(null);
      return;
    }
    signal?.addEventListener("abort", () => finish(null), { once: true });
    startBluetoothScan((device) => {
      if (settled || checking.has(device.peripheralId)) return;
      if (!accept(device)) return;
      checking.add(device.peripheralId);
      void match(device)
        .then((ok) => {
          if (ok) finish(device);
        })
        .catch(() => undefined);
    })
      .then((started) => {
        scan = started;
        if (settled) void started.stop();
      })
      .catch((error: unknown) => {
        logger.debug("Bluetooth scan failed", error);
        finish(null);
      });
  });
}
