import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Capacitor } from "@capacitor/core";
import { BluetoothLe } from "@capacitor-community/bluetooth-le";
import {
  __bluetoothListenerCount,
  __simulateScanResult,
} from "../../../../../../__mocks__/@capacitor-community/bluetooth-le";
import { BLE_SERVICE_UUID } from "@/lib/transport/ble/constants";
import {
  findBluetoothDevice,
  startBluetoothScan,
} from "@/lib/transport/ble/scanner";

const SERVICE = [BLE_SERVICE_UUID.toUpperCase()];

describe("startBluetoothScan", () => {
  beforeEach(() => {
    vi.mocked(Capacitor.getPlatform).mockReturnValue("android");
  });

  afterEach(() => {
    vi.mocked(Capacitor.getPlatform).mockReturnValue("web");
  });

  it("scans for the API service and reports each Core", async () => {
    const onDevice = vi.fn();
    await startBluetoothScan(onDevice);

    __simulateScanResult({
      deviceId: "A",
      name: "Fallback",
      localName: " Living Room ",
      rssi: -60,
      uuids: SERVICE,
    });

    expect(BluetoothLe.requestLEScan).toHaveBeenCalledWith({
      services: [BLE_SERVICE_UUID],
      allowDuplicates: true,
    });
    expect(onDevice).toHaveBeenCalledWith({
      peripheralId: "A",
      name: "Living Room",
      rssi: -60,
    });
  });

  it("reports a Core again only when its name or signal changes", async () => {
    const onDevice = vi.fn();
    await startBluetoothScan(onDevice);

    __simulateScanResult({
      deviceId: "A",
      name: "Core",
      rssi: -60,
      uuids: SERVICE,
    });
    __simulateScanResult({ deviceId: "A", rssi: -60, uuids: SERVICE });
    __simulateScanResult({ deviceId: "A", rssi: -50, uuids: SERVICE });

    expect(onDevice).toHaveBeenCalledTimes(2);
    expect(onDevice).toHaveBeenLastCalledWith({
      peripheralId: "A",
      name: "Core",
      rssi: -50,
    });
  });

  it("skips advertisements that list only other services", async () => {
    const onDevice = vi.fn();
    await startBluetoothScan(onDevice);

    __simulateScanResult({
      deviceId: "B",
      uuids: ["0000180d-0000-1000-8000-00805f9b34fb"],
    });
    __simulateScanResult({ deviceId: "", uuids: SERVICE });

    expect(onDevice).not.toHaveBeenCalled();
  });

  it.each(["android", "ios"] as const)(
    "trusts native service filtering on %s when the advertisement has no list",
    async (platform) => {
      vi.mocked(Capacitor.getPlatform).mockReturnValue(platform);
      const onDevice = vi.fn();
      await startBluetoothScan(onDevice);

      __simulateScanResult({ deviceId: "A" });
      __simulateScanResult({ deviceId: "B", uuids: [] });

      expect(onDevice).toHaveBeenCalledWith({
        peripheralId: "A",
        name: "",
        rssi: undefined,
      });
      expect(onDevice).toHaveBeenCalledWith({
        peripheralId: "B",
        name: "",
        rssi: undefined,
      });
    },
  );

  it("falls back to the device name and keeps a name learned earlier", async () => {
    const onDevice = vi.fn();
    await startBluetoothScan(onDevice);

    __simulateScanResult({ deviceId: "A", name: " Den ", uuids: SERVICE });
    __simulateScanResult({ deviceId: "A", rssi: -70, uuids: SERVICE });

    expect(onDevice).toHaveBeenNthCalledWith(1, {
      peripheralId: "A",
      name: "Den",
      rssi: undefined,
    });
    expect(onDevice).toHaveBeenNthCalledWith(2, {
      peripheralId: "A",
      name: "Den",
      rssi: -70,
    });
  });

  it("stops scanning and listening once", async () => {
    const scan = await startBluetoothScan(vi.fn());

    await scan.stop();
    await scan.stop();

    expect(BluetoothLe.stopLEScan).toHaveBeenCalledTimes(1);
    expect(__bluetoothListenerCount("onScanResult")).toBe(0);
  });

  it("removes its listener when the scan cannot start", async () => {
    vi.mocked(BluetoothLe.requestLEScan).mockRejectedValue(new Error("busy"));

    await expect(startBluetoothScan(vi.fn())).rejects.toThrow("busy");
    expect(__bluetoothListenerCount("onScanResult")).toBe(0);
  });
});

describe("findBluetoothDevice", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(Capacitor.getPlatform).mockReturnValue("android");
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.mocked(Capacitor.getPlatform).mockReturnValue("web");
  });

  it("resolves with the first device that matches and stops scanning", async () => {
    const match = vi.fn(
      async (device: { peripheralId: string }) => device.peripheralId === "B",
    );
    const finding = findBluetoothDevice(match, 5000);
    await vi.advanceTimersByTimeAsync(0);

    __simulateScanResult({ deviceId: "A", uuids: SERVICE });
    __simulateScanResult({ deviceId: "A", rssi: -40, uuids: SERVICE });
    __simulateScanResult({ deviceId: "B", uuids: SERVICE });

    await expect(finding).resolves.toMatchObject({ peripheralId: "B" });
    expect(match).toHaveBeenCalledTimes(2);
    expect(BluetoothLe.stopLEScan).toHaveBeenCalled();
  });

  it("checks a device only once it is accepted, even if its name comes later", async () => {
    const match = vi.fn(async () => true);
    const finding = findBluetoothDevice(
      match,
      5000,
      undefined,
      (device) => device.name === "Living Room",
    );
    await vi.advanceTimersByTimeAsync(0);

    __simulateScanResult({ deviceId: "A", uuids: SERVICE });
    __simulateScanResult({
      deviceId: "B",
      localName: "Kitchen",
      uuids: SERVICE,
    });
    expect(match).not.toHaveBeenCalled();

    __simulateScanResult({
      deviceId: "A",
      localName: "Living Room",
      uuids: SERVICE,
    });

    await expect(finding).resolves.toMatchObject({ peripheralId: "A" });
    expect(match).toHaveBeenCalledTimes(1);
  });

  it("resolves null after the timeout", async () => {
    const finding = findBluetoothDevice(async () => false, 5000);
    await vi.advanceTimersByTimeAsync(5000);

    await expect(finding).resolves.toBeNull();
    expect(BluetoothLe.stopLEScan).toHaveBeenCalled();
  });

  it("resolves null and stops scanning when aborted", async () => {
    const scanning = new AbortController();
    const finding = findBluetoothDevice(
      async () => false,
      5000,
      scanning.signal,
    );
    await vi.advanceTimersByTimeAsync(0);

    scanning.abort();

    await expect(finding).resolves.toBeNull();
    expect(BluetoothLe.stopLEScan).toHaveBeenCalled();
  });

  it("does not scan when already aborted", async () => {
    const scanning = new AbortController();
    scanning.abort();

    await expect(
      findBluetoothDevice(async () => true, 5000, scanning.signal),
    ).resolves.toBeNull();
    expect(BluetoothLe.requestLEScan).not.toHaveBeenCalled();
  });

  it("resolves null when the scan cannot start", async () => {
    vi.mocked(BluetoothLe.requestLEScan).mockRejectedValue(new Error("busy"));

    await expect(
      findBluetoothDevice(async () => true, 5000),
    ).resolves.toBeNull();
  });
});
