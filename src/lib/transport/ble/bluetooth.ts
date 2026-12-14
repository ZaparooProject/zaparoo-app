/**
 * Whether the phone can use Bluetooth LE right now, and the permission prompts
 * it takes to get there. Bluetooth is native only: the web build and the build
 * Core serves itself have no radio access.
 */

import { Capacitor, type PermissionState } from "@capacitor/core";
import { Device } from "@capacitor/device";
import { isNativePluginAvailable } from "@/lib/capacitorBridge";
import { logger } from "@/lib/logger";
import { BLUETOOTH_PLUGIN, BluetoothLe } from "./plugin";

export type BluetoothReadiness =
  /** Scanning and connecting can start. */
  | "ready"
  /** No Bluetooth LE on this phone or build. */
  | "unsupported"
  /** Bluetooth is switched off. */
  | "disabled"
  /** The user has not allowed the app to use Bluetooth. */
  | "denied"
  /** Android 11 and older need location services on to scan. */
  | "location_off";

let initialized: Promise<void> | null = null;

/**
 * True only where the native Bluetooth plugin is built into the app. A live
 * update can run this code on an app binary that predates the plugin; there
 * Bluetooth stays off and connections use the network as before.
 */
export function isBluetoothTransportSupported(): boolean {
  return isNativePluginAvailable(BLUETOOTH_PLUGIN);
}

/**
 * Starts the plugin. On Android this also asks for any Bluetooth permission
 * not yet granted, so callers that must not prompt check permissions first.
 */
function initialize(): Promise<void> {
  initialized ??= BluetoothLe.initialize({
    androidNeverForLocation: true,
  }).catch((error: unknown) => {
    initialized = null;
    throw error;
  });
  return initialized;
}

async function androidSdk(): Promise<number> {
  try {
    const info = await Device.getInfo();
    return info.androidSDKVersion ?? 31;
  } catch {
    return 31;
  }
}

/**
 * The plugin's permission aliases scanning and connecting need on this
 * Android, as the plugin's own initialize asks for them.
 */
function permissionsFor(sdk: number): string[] {
  return sdk >= 31
    ? ["BLUETOOTH_SCAN", "BLUETOOTH_CONNECT"]
    : [
        "ACCESS_COARSE_LOCATION",
        "ACCESS_FINE_LOCATION",
        "BLUETOOTH",
        "BLUETOOTH_ADMIN",
      ];
}

/**
 * Reads the permission states without asking. Every Capacitor plugin answers
 * checkPermissions for the aliases it declares, though this one leaves it out
 * of its types.
 */
async function checkPermissions(): Promise<Record<string, PermissionState>> {
  const plugin = BluetoothLe as unknown as {
    checkPermissions: () => Promise<Record<string, PermissionState>>;
  };
  return plugin.checkPermissions();
}

function allGranted(
  status: Record<string, PermissionState | undefined>,
  permissions: string[],
): boolean {
  return permissions.every((permission) => status[permission] === "granted");
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null && "message" in error) {
    return String((error as { message: unknown }).message);
  }
  return String(error);
}

/** Maps the iOS initialization failure, which is how iOS reports state. */
function iosReadinessFromError(error: unknown): BluetoothReadiness {
  const message = errorMessage(error);
  if (/unauthori[sz]ed|permission denied/i.test(message)) return "denied";
  if (/powered off|bluetooth.*off/i.test(message)) return "disabled";
  if (/unsupported/i.test(message)) return "unsupported";
  return "disabled";
}

/**
 * Checks, and with `request` asks for, everything scanning needs. Never
 * switches Bluetooth or location on itself; the caller shows the state and
 * offers the settings shortcut.
 */
export async function getBluetoothReadiness(
  options: { request?: boolean } = {},
): Promise<BluetoothReadiness> {
  if (!isBluetoothTransportSupported()) return "unsupported";
  const platform = Capacitor.getPlatform();

  if (platform === "android") {
    try {
      const sdk = await androidSdk();
      const permissions = permissionsFor(sdk);
      const status = await checkPermissions();
      if (!allGranted(status, permissions) && !options.request) {
        return "denied";
      }
      try {
        await initialize();
      } catch (error) {
        if (/permission denied/i.test(errorMessage(error))) return "denied";
        logger.warn("Bluetooth initialization failed", error, {
          category: "bluetooth",
          action: "initialize",
        });
        return "unsupported";
      }
      if (sdk < 31) {
        const { value: locationOn } = await BluetoothLe.isLocationEnabled();
        if (!locationOn) return "location_off";
      }
      const { value: enabled } = await BluetoothLe.isEnabled();
      return enabled ? "ready" : "disabled";
    } catch (error) {
      logger.warn("Bluetooth readiness check failed", error, {
        category: "bluetooth",
        action: "readiness",
      });
      return "unsupported";
    }
  }

  try {
    await initialize();
  } catch (error) {
    if (platform === "ios") return iosReadinessFromError(error);
    logger.warn("Bluetooth initialization failed", error, {
      category: "bluetooth",
      action: "initialize",
    });
    return "unsupported";
  }

  try {
    const { value: enabled } = await BluetoothLe.isEnabled();
    return enabled ? "ready" : "disabled";
  } catch (error) {
    logger.warn("Bluetooth readiness check failed", error, {
      category: "bluetooth",
      action: "readiness",
    });
    return "unsupported";
  }
}

/** Opens the settings screen that fixes a readiness problem, where one exists. */
export async function openBluetoothFixSettings(
  readiness: BluetoothReadiness,
): Promise<void> {
  const platform = Capacitor.getPlatform();
  try {
    if (readiness === "denied") {
      await BluetoothLe.openAppSettings();
    } else if (readiness === "disabled" && platform === "android") {
      await BluetoothLe.openBluetoothSettings();
    } else if (readiness === "location_off" && platform === "android") {
      await BluetoothLe.openLocationSettings();
    }
  } catch (error) {
    logger.warn("Could not open Bluetooth settings", error, {
      category: "bluetooth",
      action: "open-settings",
    });
  }
}

/** Whether a readiness state has a settings screen the app can open. */
export function canOpenBluetoothFixSettings(
  readiness: BluetoothReadiness,
): boolean {
  if (readiness === "denied") return true;
  return (
    Capacitor.getPlatform() === "android" &&
    (readiness === "disabled" || readiness === "location_off")
  );
}

export function __resetBluetoothReadinessForTests(): void {
  initialized = null;
}
