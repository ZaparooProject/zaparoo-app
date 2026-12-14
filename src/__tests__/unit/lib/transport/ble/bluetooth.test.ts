import { afterEach, describe, expect, it, vi } from "vitest";
import { Capacitor, type PermissionState } from "@capacitor/core";
import { Device } from "@capacitor/device";
import { BluetoothLe } from "@capacitor-community/bluetooth-le";
import {
  canOpenBluetoothFixSettings,
  getBluetoothReadiness,
  isBluetoothTransportSupported,
  openBluetoothFixSettings,
} from "@/lib/transport/ble/bluetooth";

/** Capacitor's base checkPermissions, which the plugin's types leave out. */
const checkPermissions = vi.mocked(
  (
    BluetoothLe as unknown as {
      checkPermissions: () => Promise<Record<string, PermissionState>>;
    }
  ).checkPermissions,
);

const bluetoothPluginBuiltIn = (pluginName: string) =>
  pluginName === "BluetoothLe" || pluginName === "Preferences";

function native(platform: "android" | "ios", sdk = 33): void {
  vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
  vi.mocked(Capacitor.isPluginAvailable).mockImplementation(
    bluetoothPluginBuiltIn,
  );
  vi.mocked(Capacitor.getPlatform).mockReturnValue(platform);
  vi.mocked(Device.getInfo).mockResolvedValue({
    androidSDKVersion: sdk,
  } as Awaited<ReturnType<typeof Device.getInfo>>);
}

const granted = {
  ACCESS_COARSE_LOCATION: "granted",
  ACCESS_FINE_LOCATION: "granted",
  BLUETOOTH: "granted",
  BLUETOOTH_ADMIN: "granted",
  BLUETOOTH_SCAN: "granted",
  BLUETOOTH_CONNECT: "granted",
} as const;

const denied = {
  ACCESS_COARSE_LOCATION: "denied",
  ACCESS_FINE_LOCATION: "denied",
  BLUETOOTH: "denied",
  BLUETOOTH_ADMIN: "denied",
  BLUETOOTH_SCAN: "denied",
  BLUETOOTH_CONNECT: "denied",
} as const;

describe("getBluetoothReadiness", () => {
  afterEach(() => {
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(false);
    vi.mocked(Capacitor.getPlatform).mockReturnValue("web");
    vi.mocked(Capacitor.isPluginAvailable).mockImplementation(
      (pluginName: string) => pluginName === "Preferences",
    );
  });

  it("is unsupported on the web", async () => {
    expect(isBluetoothTransportSupported()).toBe(false);
    await expect(getBluetoothReadiness()).resolves.toBe("unsupported");
    expect(BluetoothLe.initialize).not.toHaveBeenCalled();
  });

  it("is unsupported on a native build without the Bluetooth plugin", async () => {
    // A live update can run on an app binary that predates the plugin.
    native("ios");
    vi.mocked(Capacitor.isPluginAvailable).mockImplementation(
      (pluginName: string) => pluginName === "Preferences",
    );

    expect(isBluetoothTransportSupported()).toBe(false);
    await expect(getBluetoothReadiness()).resolves.toBe("unsupported");
    expect(BluetoothLe.initialize).not.toHaveBeenCalled();
  });

  it("is ready when everything is granted and on", async () => {
    native("android");

    await expect(getBluetoothReadiness()).resolves.toBe("ready");
    expect(BluetoothLe.initialize).toHaveBeenCalledWith({
      androidNeverForLocation: true,
    });
    // Location services only matter before Android 12.
    expect(BluetoothLe.isLocationEnabled).not.toHaveBeenCalled();
  });

  it("is ready on iOS once the plugin starts", async () => {
    native("ios");

    await expect(getBluetoothReadiness()).resolves.toBe("ready");
    expect(BluetoothLe.initialize).toHaveBeenCalledWith({
      androidNeverForLocation: true,
    });
    expect(checkPermissions).not.toHaveBeenCalled();
  });

  it("initializes the plugin once", async () => {
    native("android");

    await getBluetoothReadiness();
    await getBluetoothReadiness();

    expect(BluetoothLe.initialize).toHaveBeenCalledTimes(1);
  });

  it("is disabled when Bluetooth is off", async () => {
    native("android");
    vi.mocked(BluetoothLe.isEnabled).mockResolvedValue({ value: false });

    await expect(getBluetoothReadiness()).resolves.toBe("disabled");
  });

  it("is disabled when Bluetooth is off on iOS", async () => {
    native("ios");
    vi.mocked(BluetoothLe.isEnabled).mockResolvedValue({ value: false });

    await expect(getBluetoothReadiness()).resolves.toBe("disabled");
  });

  it("reports denied without prompting unless told to", async () => {
    // The plugin's initialize asks for missing permissions on Android, so a
    // check that must not prompt never reaches it.
    native("android");
    vi.mocked(checkPermissions).mockResolvedValue(denied);

    await expect(getBluetoothReadiness()).resolves.toBe("denied");
    expect(BluetoothLe.initialize).not.toHaveBeenCalled();
    expect(BluetoothLe.isEnabled).not.toHaveBeenCalled();
  });

  it("needs only the Android 12 permissions on Android 12 and later", async () => {
    native("android", 31);
    vi.mocked(checkPermissions).mockResolvedValue({
      ...denied,
      BLUETOOTH_SCAN: "granted",
      BLUETOOTH_CONNECT: "granted",
    });

    await expect(getBluetoothReadiness()).resolves.toBe("ready");
  });

  it("is denied without prompting when one Android 12 permission is missing", async () => {
    native("android", 33);
    vi.mocked(checkPermissions).mockResolvedValue({
      ...granted,
      BLUETOOTH_CONNECT: "prompt",
    });

    await expect(getBluetoothReadiness()).resolves.toBe("denied");
    expect(BluetoothLe.initialize).not.toHaveBeenCalled();
  });

  it("needs the legacy permissions before Android 12", async () => {
    native("android", 30);
    vi.mocked(checkPermissions).mockResolvedValue({
      ...granted,
      ACCESS_FINE_LOCATION: "prompt",
    });

    await expect(getBluetoothReadiness()).resolves.toBe("denied");
    expect(BluetoothLe.initialize).not.toHaveBeenCalled();
  });

  it("asks for the Android 12 permissions through initialization", async () => {
    native("android", 33);
    vi.mocked(checkPermissions).mockResolvedValue(denied);

    await expect(getBluetoothReadiness({ request: true })).resolves.toBe(
      "ready",
    );
    expect(BluetoothLe.initialize).toHaveBeenCalledWith({
      androidNeverForLocation: true,
    });
  });

  it("asks for the legacy permissions and needs location on Android 11", async () => {
    native("android", 30);
    vi.mocked(checkPermissions).mockResolvedValue(denied);
    vi.mocked(BluetoothLe.isLocationEnabled).mockResolvedValue({
      value: false,
    });

    await expect(getBluetoothReadiness({ request: true })).resolves.toBe(
      "location_off",
    );
    expect(BluetoothLe.initialize).toHaveBeenCalled();
    expect(BluetoothLe.isEnabled).not.toHaveBeenCalled();
  });

  it("is ready on Android 11 with location on", async () => {
    native("android", 30);

    await expect(getBluetoothReadiness()).resolves.toBe("ready");
    expect(BluetoothLe.isLocationEnabled).toHaveBeenCalled();
  });

  it("stays denied when the user refuses", async () => {
    native("android");
    vi.mocked(checkPermissions).mockResolvedValue(denied);
    vi.mocked(BluetoothLe.initialize).mockRejectedValue(
      new Error("Permission denied."),
    );

    await expect(getBluetoothReadiness({ request: true })).resolves.toBe(
      "denied",
    );
  });

  it.each([
    ["BLE permission denied", "denied"],
    ["Bluetooth is unauthorized", "denied"],
    ["BLE powered off", "disabled"],
    ["Bluetooth LE is unsupported", "unsupported"],
    ["something else", "disabled"],
  ])("maps the iOS failure %s", async (message, readiness) => {
    native("ios");
    vi.mocked(BluetoothLe.initialize).mockRejectedValue(new Error(message));

    await expect(getBluetoothReadiness()).resolves.toBe(readiness);
  });

  it("tries to initialize again after a failure", async () => {
    native("ios");
    vi.mocked(BluetoothLe.initialize).mockRejectedValueOnce(
      new Error("BLE powered off"),
    );

    await expect(getBluetoothReadiness()).resolves.toBe("disabled");
    await expect(getBluetoothReadiness()).resolves.toBe("ready");
    expect(BluetoothLe.initialize).toHaveBeenCalledTimes(2);
  });

  it("is unsupported when Android initialization fails", async () => {
    native("android");
    vi.mocked(BluetoothLe.initialize).mockRejectedValue(
      new Error("BLE not available."),
    );

    await expect(getBluetoothReadiness()).resolves.toBe("unsupported");
  });

  it("is unsupported when a check throws", async () => {
    native("android");
    vi.mocked(BluetoothLe.isEnabled).mockRejectedValue(new Error("boom"));

    await expect(getBluetoothReadiness()).resolves.toBe("unsupported");
  });

  it("is unsupported when the permission check throws", async () => {
    native("android");
    vi.mocked(checkPermissions).mockRejectedValue(new Error("boom"));

    await expect(getBluetoothReadiness()).resolves.toBe("unsupported");
    expect(BluetoothLe.initialize).not.toHaveBeenCalled();
  });
});

describe("Bluetooth fix settings", () => {
  afterEach(() => {
    vi.mocked(Capacitor.getPlatform).mockReturnValue("web");
  });

  it("opens app settings for a denied permission on any platform", async () => {
    vi.mocked(Capacitor.getPlatform).mockReturnValue("ios");

    expect(canOpenBluetoothFixSettings("denied")).toBe(true);
    await openBluetoothFixSettings("denied");

    expect(BluetoothLe.openAppSettings).toHaveBeenCalled();
  });

  it("opens Bluetooth and location settings only on Android", async () => {
    vi.mocked(Capacitor.getPlatform).mockReturnValue("android");

    expect(canOpenBluetoothFixSettings("disabled")).toBe(true);
    expect(canOpenBluetoothFixSettings("location_off")).toBe(true);
    await openBluetoothFixSettings("disabled");
    await openBluetoothFixSettings("location_off");

    expect(BluetoothLe.openBluetoothSettings).toHaveBeenCalled();
    expect(BluetoothLe.openLocationSettings).toHaveBeenCalled();
  });

  it("has nothing to open for iOS Bluetooth off or unsupported", async () => {
    vi.mocked(Capacitor.getPlatform).mockReturnValue("ios");

    expect(canOpenBluetoothFixSettings("disabled")).toBe(false);
    expect(canOpenBluetoothFixSettings("unsupported")).toBe(false);
    await openBluetoothFixSettings("disabled");

    expect(BluetoothLe.openBluetoothSettings).not.toHaveBeenCalled();
  });

  it("swallows a settings failure", async () => {
    vi.mocked(BluetoothLe.openAppSettings).mockRejectedValue(new Error("nope"));

    await expect(openBluetoothFixSettings("denied")).resolves.toBeUndefined();
  });
});
