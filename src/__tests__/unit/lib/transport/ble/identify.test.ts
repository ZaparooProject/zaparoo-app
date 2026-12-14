import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BluetoothLe } from "@capacitor-community/bluetooth-le";
import {
  __bluetoothListenerCount,
  __simulateDisconnected,
  __toHex,
} from "../../../../../../__mocks__/@capacitor-community/bluetooth-le";
import {
  IDENTIFIED_LINK_HOLD_MS,
  identifyBluetoothDevice,
  takeIdentifiedLink,
} from "@/lib/transport/ble/identify";
import {
  BleLinkAbortedError,
  BleLinkDroppedError,
} from "@/lib/transport/ble/link";

const info = (value: unknown) =>
  __toHex(new TextEncoder().encode(JSON.stringify(value)));

/**
 * The next read, which is Bond's on a first connection, ends with the
 * peripheral dropping the link, as Core does to a phone that bonded but
 * stalled.
 */
const dropDuringBond = (then: () => void = () => undefined) =>
  vi.mocked(BluetoothLe.read).mockImplementationOnce(async () => {
    __simulateDisconnected("AA");
    then();
    throw new Error("Peripheral disconnected");
  });

describe("identifyBluetoothDevice", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(BluetoothLe.read).mockResolvedValue({
      value: info({ v: 1, deviceId: "core-1" }),
    });
  });

  afterEach(async () => {
    // Release whatever a test left held.
    await takeIdentifiedLink("AA")?.close();
    await takeIdentifiedLink("BB")?.close();
    vi.useRealTimers();
  });

  it("reads Info and holds the link for a while", async () => {
    await expect(identifyBluetoothDevice("AA")).resolves.toMatchObject({
      deviceId: "core-1",
    });
    expect(BluetoothLe.disconnect).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(IDENTIFIED_LINK_HOLD_MS);

    expect(BluetoothLe.disconnect).toHaveBeenCalledWith({
      deviceId: "AA",
    });
    expect(__bluetoothListenerCount("notification|")).toBe(0);
    expect(takeIdentifiedLink("AA")).toBeNull();
  });

  it("hands the held link over", async () => {
    await identifyBluetoothDevice("AA");

    const link = takeIdentifiedLink("AA");

    expect(link?.info.deviceId).toBe("core-1");
    expect(takeIdentifiedLink("AA")).toBeNull();
    await vi.advanceTimersByTimeAsync(IDENTIFIED_LINK_HOLD_MS);
    expect(BluetoothLe.disconnect).not.toHaveBeenCalled();
    expect(link?.closed).toBe(false);
  });

  it("holds only the link to the peripheral asked for", async () => {
    await identifyBluetoothDevice("AA");

    expect(takeIdentifiedLink("BB")).toBeNull();
    expect(takeIdentifiedLink("AA")).not.toBeNull();
  });

  it("closes the held link when another device is identified", async () => {
    await identifyBluetoothDevice("AA");
    await identifyBluetoothDevice("BB");

    expect(BluetoothLe.disconnect).toHaveBeenCalledWith({
      deviceId: "AA",
    });
    expect(takeIdentifiedLink("AA")).toBeNull();
    expect(takeIdentifiedLink("BB")).not.toBeNull();
  });

  it("forgets a held link that drops", async () => {
    await identifyBluetoothDevice("AA");

    __simulateDisconnected("AA");

    expect(takeIdentifiedLink("AA")).toBeNull();
  });

  it("connects again once when the peripheral drops while opening", async () => {
    dropDuringBond();

    await expect(identifyBluetoothDevice("AA")).resolves.toMatchObject({
      deviceId: "core-1",
    });
    expect(BluetoothLe.connect).toHaveBeenCalledTimes(2);
    expect(takeIdentifiedLink("AA")?.closed).toBe(false);
  });

  it("reports each step of a first connection", async () => {
    const onStep = vi.fn();

    await identifyBluetoothDevice("AA", { onStep });

    expect(onStep.mock.calls.map(([step]) => step)).toEqual([
      "connecting",
      "pairing",
      "reading",
    ]);
  });

  it("reports the second connection as securing", async () => {
    dropDuringBond();
    const onStep = vi.fn();

    await identifyBluetoothDevice("AA", { onStep });

    expect(onStep.mock.calls.map(([step]) => step)).toEqual([
      "connecting",
      "pairing",
      "securing",
      "reading",
    ]);
  });

  it("stops when cancelled while opening", async () => {
    // The Bond read waits on a pairing prompt nobody answers.
    vi.mocked(BluetoothLe.read).mockImplementation(
      () => new Promise<never>(() => undefined),
    );
    const controller = new AbortController();

    const identifying = identifyBluetoothDevice("AA", {
      signal: controller.signal,
    });
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();

    await expect(identifying).rejects.toBeInstanceOf(BleLinkAbortedError);
    expect(BluetoothLe.connect).toHaveBeenCalledTimes(1);
    expect(BluetoothLe.disconnect).toHaveBeenCalled();
    expect(takeIdentifiedLink("AA")).toBeNull();
  });

  it("does not connect again when cancelled as the peripheral drops", async () => {
    const controller = new AbortController();
    dropDuringBond(() => controller.abort());

    await expect(
      identifyBluetoothDevice("AA", { signal: controller.signal }),
    ).rejects.toBeInstanceOf(BleLinkAbortedError);
    expect(BluetoothLe.connect).toHaveBeenCalledTimes(1);
  });

  it("gives up when the peripheral drops while opening twice", async () => {
    dropDuringBond();
    dropDuringBond();

    await expect(identifyBluetoothDevice("AA")).rejects.toBeInstanceOf(
      BleLinkDroppedError,
    );
    expect(BluetoothLe.connect).toHaveBeenCalledTimes(2);
    expect(takeIdentifiedLink("AA")).toBeNull();
  });

  it("does not connect again after a failure other than a drop", async () => {
    vi.mocked(BluetoothLe.connect).mockRejectedValueOnce(new Error("timeout"));

    await expect(identifyBluetoothDevice("AA")).rejects.toThrow("timeout");
    expect(BluetoothLe.connect).toHaveBeenCalledTimes(1);
  });

  it("fails for a device that does not speak this protocol", async () => {
    vi.mocked(BluetoothLe.read).mockResolvedValue({
      value: info({ v: 9, deviceId: "core-1" }),
    });

    await expect(identifyBluetoothDevice("AA")).rejects.toThrow("version");
    expect(BluetoothLe.disconnect).toHaveBeenCalled();
  });
});
