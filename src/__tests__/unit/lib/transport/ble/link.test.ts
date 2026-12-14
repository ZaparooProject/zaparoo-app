import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Capacitor } from "@capacitor/core";
import { BluetoothLe } from "@capacitor-community/bluetooth-le";
import {
  __bluetoothListenerCount,
  __simulateDisconnected,
  __simulateNotification,
  __toHex,
} from "../../../../../../__mocks__/@capacitor-community/bluetooth-le";
import {
  BLE_BOND_CHAR_UUID,
  BLE_DEFAULT_MTU,
  BLE_INFO_CHAR_UUID,
  BLE_IOS_ASSUMED_MTU,
  BLE_RX_CHAR_UUID,
  BLE_SERVICE_UUID,
  BLE_TX_CHAR_UUID,
} from "@/lib/transport/ble/constants";
import { Chunker, encodeAck, parseChunk } from "@/lib/transport/ble/frame";
import {
  BLE_BOND_TIMEOUT_MS,
  BLE_CONNECT_TIMEOUT_MS,
  BLE_WRITE_TIMEOUT_MS,
  BleLink,
  BleLinkAbortedError,
  BleLinkDroppedError,
  BleLinkOtherCoreError,
  type BleLinkHandlers,
} from "@/lib/transport/ble/link";

const PERIPHERAL = "AA:BB:CC:DD:EE:FF";
const TAG = 0x1234;

/** Lets every pending promise callback run, for checks that nothing happened. */
const flushPromises = () =>
  new Promise<void>((resolve) => setTimeout(resolve, 0));

function infoBytes(overrides: Record<string, unknown> = {}): Uint8Array {
  return new TextEncoder().encode(
    JSON.stringify({
      v: 1,
      deviceId: "core-1",
      preferredMtu: 247,
      window: 4,
      ...overrides,
    }),
  );
}

/** Info as the native plugin answers a read: a hex string. */
function infoRead(overrides: Record<string, unknown> = {}) {
  return { value: __toHex(infoBytes(overrides)) };
}

function handlers() {
  return {
    onMessage: vi.fn<(message: Uint8Array) => void>(),
    onClose: vi.fn<(reason: string) => void>(),
    onActivity: vi.fn<() => void>(),
    onThroughput: vi.fn<(bytesPerSecond: number) => void>(),
  } satisfies BleLinkHandlers;
}

function notify(chunk: Uint8Array, deviceId = PERIPHERAL): void {
  __simulateNotification({
    deviceId,
    characteristic: BLE_TX_CHAR_UUID.toUpperCase(),
    value: chunk,
  });
}

function hexBytes(hex: string): Uint8Array {
  return Uint8Array.from(hex.match(/../g) ?? [], (byte) => parseInt(byte, 16));
}

function writtenChunks(): Uint8Array[] {
  return vi
    .mocked(BluetoothLe.write)
    .mock.calls.map(([options]) => hexBytes(options.value as string));
}

const text = (value: string) => new TextEncoder().encode(value);

/** Answers each Bond read with `bond`; every other read gets Info. */
function bondReads(bond: () => Promise<{ value: string }>) {
  vi.mocked(BluetoothLe.read).mockImplementation(
    async (options: { characteristic: string }) =>
      options.characteristic === BLE_BOND_CHAR_UUID ? bond() : infoRead(),
  );
}

function readsOf(characteristic: string): number {
  return vi
    .mocked(BluetoothLe.read)
    .mock.calls.filter(
      ([options]: [{ characteristic: string }]) =>
        options.characteristic === characteristic,
    ).length;
}

/** A connect the test finishes itself. */
function pendingConnect() {
  let finish = () => {};
  const started = new Promise<void>((resolveStarted) => {
    vi.mocked(BluetoothLe.connect).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
          resolveStarted();
        }),
    );
  });
  return { started, finish: () => finish() };
}

describe("BleLink", () => {
  beforeEach(() => {
    vi.mocked(Capacitor.getPlatform).mockReturnValue("android");
    vi.mocked(BluetoothLe.read).mockResolvedValue(infoRead());
  });

  afterEach(() => {
    vi.mocked(Capacitor.getPlatform).mockReturnValue("web");
  });

  it("opens, reads Info and subscribes to TX", async () => {
    const link = await BleLink.open(PERIPHERAL, handlers(), { tag: TAG });

    expect(link.info.deviceId).toBe("core-1");
    expect(link.tag).toBe(TAG);
    expect(BluetoothLe.startNotifications).toHaveBeenCalledWith(
      expect.objectContaining({
        deviceId: PERIPHERAL,
        service: BLE_SERVICE_UUID,
        characteristic: BLE_TX_CHAR_UUID,
      }),
    );
    expect(BluetoothLe.read).toHaveBeenCalledWith(
      expect.objectContaining({
        deviceId: PERIPHERAL,
        service: BLE_SERVICE_UUID,
        characteristic: BLE_INFO_CHAR_UUID,
      }),
    );
  });

  it("reads Info the plugin sends as hex with spaces", async () => {
    vi.mocked(BluetoothLe.read).mockResolvedValue({
      value: __toHex(infoBytes({ deviceId: "core-9" })).replace(
        /(..)(?!$)/g,
        "$1 ",
      ),
    });

    const link = await BleLink.open(PERIPHERAL, handlers(), { tag: TAG });

    expect(link.info.deviceId).toBe("core-9");
  });

  it("connects with the pairing prompt's time and without descriptor discovery", async () => {
    // The plugin's connect discovers services too, which iOS holds until
    // the pairing prompt is answered.
    expect(BLE_CONNECT_TIMEOUT_MS).toBe(BLE_BOND_TIMEOUT_MS);

    await BleLink.open(PERIPHERAL, handlers(), { tag: TAG });

    expect(BluetoothLe.connect).toHaveBeenCalledExactlyOnceWith({
      deviceId: PERIPHERAL,
      timeout: BLE_CONNECT_TIMEOUT_MS,
      skipDescriptorDiscovery: true,
    });
  });

  it("connects within the caller's timeout", async () => {
    await BleLink.open(PERIPHERAL, handlers(), {
      tag: TAG,
      connectTimeoutMs: 5000,
    });

    expect(BluetoothLe.connect).toHaveBeenCalledWith(
      expect.objectContaining({ timeout: 5000 }),
    );
  });

  it("hands iOS the peripheral before connecting to it", async () => {
    vi.mocked(Capacitor.getPlatform).mockReturnValue("ios");

    await BleLink.open(PERIPHERAL, handlers(), { tag: TAG });

    expect(BluetoothLe.getDevices).toHaveBeenCalledExactlyOnceWith({
      deviceIds: [PERIPHERAL],
    });
    expect(
      vi.mocked(BluetoothLe.getDevices).mock.invocationCallOrder[0],
    ).toBeLessThan(vi.mocked(BluetoothLe.connect).mock.invocationCallOrder[0]!);
  });

  it("connects on Android without asking for the peripheral first", async () => {
    await BleLink.open(PERIPHERAL, handlers(), { tag: TAG });

    expect(BluetoothLe.getDevices).not.toHaveBeenCalled();
    expect(BluetoothLe.connect).toHaveBeenCalled();
  });

  it("cleans up and throws when iOS cannot find the peripheral", async () => {
    vi.mocked(Capacitor.getPlatform).mockReturnValue("ios");
    vi.mocked(BluetoothLe.getDevices).mockRejectedValue(
      new Error("Device not found"),
    );

    await expect(
      BleLink.open(PERIPHERAL, handlers(), { tag: TAG }),
    ).rejects.toThrow("Device not found");
    expect(BluetoothLe.connect).not.toHaveBeenCalled();
    expect(__bluetoothListenerCount("disconnected|")).toBe(0);
    expect(__bluetoothListenerCount("notification|")).toBe(0);
  });

  it("waits for the bond before reading Info and subscribing", async () => {
    const order: string[] = [];
    vi.mocked(BluetoothLe.read).mockImplementation(
      async (options: { characteristic: string }) => {
        order.push(`read:${options.characteristic}`);
        return infoRead();
      },
    );
    vi.mocked(BluetoothLe.startNotifications).mockImplementation(async () => {
      order.push("subscribe");
    });

    await BleLink.open(PERIPHERAL, handlers(), { tag: TAG });

    expect(order).toEqual([
      `read:${BLE_BOND_CHAR_UUID}`,
      `read:${BLE_INFO_CHAR_UUID}`,
      "subscribe",
    ]);
    expect(BluetoothLe.read).toHaveBeenCalledWith({
      deviceId: PERIPHERAL,
      service: BLE_SERVICE_UUID,
      characteristic: BLE_BOND_CHAR_UUID,
      timeout: BLE_BOND_TIMEOUT_MS,
    });
  });

  it("reports each step as opening reaches it", async () => {
    const onStep = vi.fn();

    await BleLink.open(PERIPHERAL, handlers(), { tag: TAG, onStep });

    expect(onStep.mock.calls.map(([step]) => step)).toEqual([
      "connecting",
      "pairing",
      "reading",
    ]);
  });

  it("reads Info before the bond when a Core is expected", async () => {
    const order: string[] = [];
    vi.mocked(BluetoothLe.read).mockImplementation(
      async (options: { characteristic: string }) => {
        order.push(`read:${options.characteristic}`);
        return infoRead();
      },
    );

    const link = await BleLink.open(PERIPHERAL, handlers(), {
      tag: TAG,
      expectedDeviceId: "core-1",
    });

    expect(link.info.deviceId).toBe("core-1");
    expect(order).toEqual([
      `read:${BLE_INFO_CHAR_UUID}`,
      `read:${BLE_BOND_CHAR_UUID}`,
      `read:${BLE_INFO_CHAR_UUID}`,
    ]);
  });

  it("closes a different Core before the phone pairs with it", async () => {
    const opening = BleLink.open(PERIPHERAL, handlers(), {
      tag: TAG,
      expectedDeviceId: "core-2",
    });

    const error = await opening.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BleLinkOtherCoreError);
    expect((error as BleLinkOtherCoreError).deviceId).toBe("core-1");
    expect(readsOf(BLE_BOND_CHAR_UUID)).toBe(0);
    expect(BluetoothLe.disconnect).toHaveBeenCalledWith({
      deviceId: PERIPHERAL,
    });
    expect(BluetoothLe.startNotifications).not.toHaveBeenCalled();
  });

  it("opens without a bond when Bond cannot be read", async () => {
    bondReads(async () => {
      throw new Error("characteristic not found");
    });

    const link = await BleLink.open(PERIPHERAL, handlers(), { tag: TAG });

    expect(link.info.deviceId).toBe("core-1");
    expect(link.closed).toBe(false);
    expect(readsOf(BLE_BOND_CHAR_UUID)).toBe(1);
  });

  it("reads Bond once and goes on when the pairing prompt's time passes", async () => {
    bondReads(async () => {
      throw new Error("Read timeout.");
    });

    const link = await BleLink.open(PERIPHERAL, handlers(), { tag: TAG });

    expect(link.closed).toBe(false);
    expect(readsOf(BLE_BOND_CHAR_UUID)).toBe(1);
    expect(readsOf(BLE_INFO_CHAR_UUID)).toBe(1);
    expect(BluetoothLe.startNotifications).toHaveBeenCalled();
  });

  it("stops at once when the peripheral drops during the Bond read", async () => {
    // The read waits on a pairing prompt; the drop must not wait for it.
    bondReads(() => {
      queueMicrotask(() => __simulateDisconnected(PERIPHERAL));
      return new Promise<never>(() => undefined);
    });

    await expect(
      BleLink.open(PERIPHERAL, handlers(), { tag: TAG }),
    ).rejects.toBeInstanceOf(BleLinkDroppedError);
    expect(readsOf(BLE_BOND_CHAR_UUID)).toBe(1);
    expect(readsOf(BLE_INFO_CHAR_UUID)).toBe(0);
    expect(BluetoothLe.disconnect).toHaveBeenCalledWith({
      deviceId: PERIPHERAL,
    });
  });

  it("stops at once when cancelled during the Bond read", async () => {
    const controller = new AbortController();
    bondReads(() => {
      queueMicrotask(() => controller.abort());
      return new Promise<never>(() => undefined);
    });

    await expect(
      BleLink.open(PERIPHERAL, handlers(), {
        tag: TAG,
        signal: controller.signal,
      }),
    ).rejects.toBeInstanceOf(BleLinkAbortedError);
    expect(readsOf(BLE_BOND_CHAR_UUID)).toBe(1);
    expect(readsOf(BLE_INFO_CHAR_UUID)).toBe(0);
    expect(BluetoothLe.disconnect).toHaveBeenCalledWith({
      deviceId: PERIPHERAL,
    });
  });

  it("takes the MTU the plugin negotiated on Android and caps it at Core's preference", async () => {
    const link = await BleLink.open(PERIPHERAL, handlers(), { tag: TAG });

    expect(BluetoothLe.getMtu).toHaveBeenCalledWith({ deviceId: PERIPHERAL });
    expect(BluetoothLe.requestConnectionPriority).toHaveBeenCalledWith({
      deviceId: PERIPHERAL,
      connectionPriority: 1,
    });
    expect(link.chunkMtu).toBe(247);
  });

  it("chunks for a negotiated MTU below Core's preference", async () => {
    vi.mocked(BluetoothLe.getMtu).mockResolvedValue({ value: 185 });

    const link = await BleLink.open(PERIPHERAL, handlers(), { tag: TAG });

    expect(link.chunkMtu).toBe(185);
  });

  it.each([
    ["the MTU is unknown", () => Promise.reject(new Error("not connected"))],
    ["the MTU is below the default", () => Promise.resolve({ value: 0 })],
  ])("uses the default MTU when %s", async (_case, getMtu) => {
    vi.mocked(BluetoothLe.getMtu).mockImplementation(getMtu);

    const link = await BleLink.open(PERIPHERAL, handlers(), { tag: TAG });

    expect(link.chunkMtu).toBe(BLE_DEFAULT_MTU);
  });

  it("opens even when Android refuses the connection priority", async () => {
    vi.mocked(BluetoothLe.requestConnectionPriority).mockRejectedValue(
      new Error("refused"),
    );

    const link = await BleLink.open(PERIPHERAL, handlers(), { tag: TAG });

    expect(link.closed).toBe(false);
  });

  it("assumes the iOS MTU without asking", async () => {
    vi.mocked(Capacitor.getPlatform).mockReturnValue("ios");
    vi.mocked(BluetoothLe.read).mockResolvedValue(
      infoRead({ preferredMtu: 512 }),
    );

    const link = await BleLink.open(PERIPHERAL, handlers(), { tag: TAG });

    expect(BluetoothLe.getMtu).not.toHaveBeenCalled();
    expect(BluetoothLe.requestConnectionPriority).not.toHaveBeenCalled();
    expect(link.chunkMtu).toBe(BLE_IOS_ASSUMED_MTU);
  });

  it("cleans up and throws when connecting fails", async () => {
    vi.mocked(BluetoothLe.connect).mockRejectedValue(new Error("timeout"));

    const opening = BleLink.open(PERIPHERAL, handlers(), { tag: TAG });

    await expect(opening).rejects.toThrow("timeout");
    await expect(opening).rejects.not.toBeInstanceOf(BleLinkDroppedError);
    expect(__bluetoothListenerCount("notification|")).toBe(0);
    expect(__bluetoothListenerCount("disconnected|")).toBe(0);
    expect(BluetoothLe.disconnect).toHaveBeenCalled();
  });

  it("listens only to its own peripheral and Core's TX characteristic", async () => {
    await BleLink.open(PERIPHERAL, handlers(), { tag: TAG });

    expect(__bluetoothListenerCount(`disconnected|${PERIPHERAL}`)).toBe(1);
    expect(
      __bluetoothListenerCount(
        `notification|${PERIPHERAL}|${BLE_SERVICE_UUID}|${BLE_TX_CHAR_UUID}`,
      ),
    ).toBe(1);
  });

  it("throws when the peripheral drops while opening", async () => {
    vi.mocked(BluetoothLe.getMtu).mockImplementation(async () => {
      __simulateDisconnected(PERIPHERAL);
      return { value: 512 };
    });
    const h = handlers();

    await expect(
      BleLink.open(PERIPHERAL, h, { tag: TAG }),
    ).rejects.toBeInstanceOf(BleLinkDroppedError);
    expect(h.onClose).not.toHaveBeenCalled();
  });

  it("throws when the peripheral drops while connecting", async () => {
    vi.mocked(BluetoothLe.connect).mockImplementation(() => {
      queueMicrotask(() => __simulateDisconnected(PERIPHERAL));
      return new Promise<void>(() => undefined);
    });

    await expect(
      BleLink.open(PERIPHERAL, handlers(), { tag: TAG }),
    ).rejects.toBeInstanceOf(BleLinkDroppedError);
    expect(BluetoothLe.getMtu).not.toHaveBeenCalled();
    expect(BluetoothLe.disconnect).toHaveBeenCalled();
  });

  it("reports a drop at once while a step is still waiting", async () => {
    vi.mocked(BluetoothLe.getMtu).mockImplementation(
      () => new Promise<never>(() => undefined),
    );
    vi.mocked(BluetoothLe.connect).mockImplementation(async () => {
      queueMicrotask(() => __simulateDisconnected(PERIPHERAL));
    });

    await expect(
      BleLink.open(PERIPHERAL, handlers(), { tag: TAG }),
    ).rejects.toBeInstanceOf(BleLinkDroppedError);
    expect(BluetoothLe.read).not.toHaveBeenCalled();
    expect(BluetoothLe.disconnect).toHaveBeenCalled();
  });

  it("refuses to open once already cancelled", async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(
      BleLink.open(PERIPHERAL, handlers(), {
        tag: TAG,
        signal: controller.signal,
      }),
    ).rejects.toBeInstanceOf(BleLinkAbortedError);
    expect(BluetoothLe.connect).not.toHaveBeenCalled();
  });

  it("ends a waiting step when cancelled and cleans up", async () => {
    vi.mocked(BluetoothLe.getMtu).mockImplementation(
      () => new Promise<never>(() => undefined),
    );
    const controller = new AbortController();
    vi.mocked(BluetoothLe.connect).mockImplementation(async () => {
      queueMicrotask(() => controller.abort());
    });

    await expect(
      BleLink.open(PERIPHERAL, handlers(), {
        tag: TAG,
        signal: controller.signal,
      }),
    ).rejects.toBeInstanceOf(BleLinkAbortedError);
    expect(BluetoothLe.read).not.toHaveBeenCalled();
    expect(BluetoothLe.disconnect).toHaveBeenCalled();
    expect(__bluetoothListenerCount("disconnected|")).toBe(0);
  });

  it("leaves nothing behind when cancelled while its listeners are added", async () => {
    const addListener = vi.mocked(BluetoothLe.addListener);
    const add = addListener.getMockImplementation()!;
    const controller = new AbortController();
    let finishAdding = () => {};
    const added = new Promise<void>((resolve) => {
      finishAdding = resolve;
    });
    addListener
      .mockImplementationOnce(add)
      .mockImplementationOnce(async (...args: Parameters<typeof add>) => {
        controller.abort();
        await added;
        return add(...args);
      });

    await expect(
      BleLink.open(PERIPHERAL, handlers(), {
        tag: TAG,
        signal: controller.signal,
      }),
    ).rejects.toBeInstanceOf(BleLinkAbortedError);
    finishAdding();
    const late = (await addListener.mock.results[1]!.value) as {
      remove: ReturnType<typeof vi.fn>;
    };

    await vi.waitFor(() => expect(late.remove).toHaveBeenCalled());
    expect(__bluetoothListenerCount("disconnected|")).toBe(0);
    expect(__bluetoothListenerCount("notification|")).toBe(0);
    expect(BluetoothLe.connect).not.toHaveBeenCalled();
  });

  it("disconnects a connect that completes after the link was cancelled", async () => {
    // The plugin's disconnect cannot end a connect still under way, so the
    // cancel's own disconnect may come too early.
    const controller = new AbortController();
    const connect = pendingConnect();
    const opening = BleLink.open(PERIPHERAL, handlers(), {
      tag: TAG,
      signal: controller.signal,
    });
    await connect.started;

    controller.abort();
    await expect(opening).rejects.toBeInstanceOf(BleLinkAbortedError);
    expect(BluetoothLe.disconnect).toHaveBeenCalledTimes(1);
    connect.finish();

    await vi.waitFor(() =>
      expect(BluetoothLe.disconnect).toHaveBeenCalledTimes(2),
    );
    expect(BluetoothLe.disconnect).toHaveBeenLastCalledWith({
      deviceId: PERIPHERAL,
    });
    expect(BluetoothLe.getMtu).not.toHaveBeenCalled();
    expect(BluetoothLe.read).not.toHaveBeenCalled();
  });

  it("leaves a late connect alone once a newer link to the peripheral has started", async () => {
    const controller = new AbortController();
    const stale = pendingConnect();
    const opening = BleLink.open(PERIPHERAL, handlers(), {
      tag: TAG,
      signal: controller.signal,
    });
    await stale.started;
    controller.abort();
    await expect(opening).rejects.toBeInstanceOf(BleLinkAbortedError);

    const h = handlers();
    const newer = await BleLink.open(PERIPHERAL, h, { tag: TAG });
    const disconnects = vi.mocked(BluetoothLe.disconnect).mock.calls.length;
    stale.finish();
    await flushPromises();

    expect(BluetoothLe.disconnect).toHaveBeenCalledTimes(disconnects);
    expect(newer.closed).toBe(false);
    expect(h.onClose).not.toHaveBeenCalled();
  });

  it("ignores a cancel that comes after the link opened", async () => {
    const controller = new AbortController();
    const h = handlers();
    const link = await BleLink.open(PERIPHERAL, h, {
      tag: TAG,
      signal: controller.signal,
    });

    controller.abort();

    expect(link.closed).toBe(false);
    expect(h.onClose).not.toHaveBeenCalled();
  });

  it("reports a drop when a step fails because the peripheral dropped", async () => {
    vi.mocked(BluetoothLe.startNotifications).mockImplementation(async () => {
      __simulateDisconnected(PERIPHERAL);
      throw new Error("Not connected.");
    });

    await expect(
      BleLink.open(PERIPHERAL, handlers(), { tag: TAG }),
    ).rejects.toBeInstanceOf(BleLinkDroppedError);
  });

  it("runs one GATT request at a time", async () => {
    const link = await BleLink.open(PERIPHERAL, handlers(), { tag: TAG });
    let finishRead = () => {};
    vi.mocked(BluetoothLe.read).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishRead = () => resolve(infoRead());
        }),
    );

    const reading = link.readInfo();
    const sending = link.send(text("hi"));
    await flushPromises();
    expect(BluetoothLe.write).not.toHaveBeenCalled();

    finishRead();
    await reading;
    await sending;
    expect(BluetoothLe.write).toHaveBeenCalledTimes(1);
  });

  it("never starts GATT work queued before the link dropped", async () => {
    const link = await BleLink.open(PERIPHERAL, handlers(), { tag: TAG });
    let finishRead = () => {};
    vi.mocked(BluetoothLe.read).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishRead = () => resolve(infoRead());
        }),
    );

    const reading = link.readInfo();
    const sending = link.send(text("hi"));
    await flushPromises();
    __simulateDisconnected(PERIPHERAL);
    finishRead();
    await reading.catch(() => undefined);
    await expect(sending).rejects.toThrow("closed");
    await flushPromises();

    expect(BluetoothLe.write).not.toHaveBeenCalled();
  });

  it("hands messages and closes to new handlers after rebind", async () => {
    const first = handlers();
    const link = await BleLink.open(PERIPHERAL, first, { tag: TAG });
    const next = handlers();

    expect(link.rebind(next)).toBe(true);
    for (const chunk of new Chunker(TAG).split(text("hi"), 23)) notify(chunk);
    __simulateDisconnected(PERIPHERAL);

    expect(next.onMessage).toHaveBeenCalledWith(text("hi"));
    expect(next.onClose).toHaveBeenCalledWith("peripheral disconnected");
    expect(first.onMessage).not.toHaveBeenCalled();
    expect(first.onClose).not.toHaveBeenCalled();
  });

  it("refuses to rebind a closed link", async () => {
    const link = await BleLink.open(PERIPHERAL, handlers(), { tag: TAG });
    await link.close();

    expect(link.rebind(handlers())).toBe(false);
  });

  it("reads Info again", async () => {
    const link = await BleLink.open(PERIPHERAL, handlers(), { tag: TAG });
    vi.mocked(BluetoothLe.read).mockResolvedValueOnce(
      infoRead({ deviceId: "core-2" }),
    );

    await expect(link.readInfo()).resolves.toMatchObject({
      deviceId: "core-2",
    });
    expect(link.closed).toBe(false);
  });

  it("closes the link when reading Info fails", async () => {
    const h = handlers();
    const link = await BleLink.open(PERIPHERAL, h, { tag: TAG });
    vi.mocked(BluetoothLe.read).mockRejectedValueOnce(new Error("timed out"));

    await expect(link.readInfo()).rejects.toThrow("timed out");
    expect(link.closed).toBe(true);
    expect(h.onClose).toHaveBeenCalledWith("info read failed");
    await expect(link.readInfo()).rejects.toThrow("closed");
  });

  it("reassembles a message Core sends in several chunks", async () => {
    const h = handlers();
    await BleLink.open(PERIPHERAL, h, { tag: TAG });
    const message = text("x".repeat(100));

    for (const chunk of new Chunker(TAG).split(message, 23)) notify(chunk);

    expect(h.onMessage).toHaveBeenCalledTimes(1);
    expect(h.onMessage.mock.calls[0]![0]).toEqual(message);
    expect(h.onActivity).toHaveBeenCalled();
  });

  it("ignores chunks for another session or peripheral", async () => {
    const h = handlers();
    await BleLink.open(PERIPHERAL, h, { tag: TAG });

    for (const chunk of new Chunker(0x9999).split(text("hi"), 23)) {
      notify(chunk);
    }
    for (const chunk of new Chunker(TAG).split(text("hi"), 23)) {
      notify(chunk, "11:22:33:44:55:66");
    }

    expect(h.onMessage).not.toHaveBeenCalled();
    expect(h.onActivity).not.toHaveBeenCalled();
  });

  it("acknowledges every half window", async () => {
    await BleLink.open(PERIPHERAL, handlers(), { tag: TAG });
    const chunks = new Chunker(TAG).split(text("y".repeat(60)), 23);
    expect(chunks.length).toBeGreaterThanOrEqual(4);

    notify(chunks[0]!);
    expect(BluetoothLe.write).not.toHaveBeenCalled();
    notify(chunks[1]!);

    await vi.waitFor(() =>
      expect(writtenChunks()).toEqual([encodeAck(TAG, 2)]),
    );
    expect(BluetoothLe.write).toHaveBeenCalledWith(
      expect.objectContaining({
        deviceId: PERIPHERAL,
        service: BLE_SERVICE_UUID,
        characteristic: BLE_RX_CHAR_UUID,
        timeout: BLE_WRITE_TIMEOUT_MS,
      }),
    );
  });

  it("never sends acknowledgements out of order", async () => {
    await BleLink.open(PERIPHERAL, handlers(), { tag: TAG });
    let finishWrite: () => void = () => undefined;
    vi.mocked(BluetoothLe.write).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishWrite = resolve;
        }),
    );
    const chunks = new Chunker(TAG).split(text("z".repeat(200)), 23);
    expect(chunks.length).toBeGreaterThanOrEqual(6);

    // The first acknowledgement is in flight while two more come due.
    for (const chunk of chunks.slice(0, 6)) notify(chunk);
    // The write starts once the link's GATT queue reaches it.
    await vi.waitFor(() => expect(BluetoothLe.write).toHaveBeenCalledTimes(1));
    finishWrite();

    await vi.waitFor(() =>
      expect(writtenChunks()).toEqual([encodeAck(TAG, 2), encodeAck(TAG, 6)]),
    );
  });

  it("reports throughput for a message of four or more chunks", async () => {
    const now = vi.spyOn(Date, "now");
    now.mockReturnValue(1000);
    const h = handlers();
    await BleLink.open(PERIPHERAL, h, { tag: TAG });
    const message = text("z".repeat(80));
    const chunks = new Chunker(TAG).split(message, 23);
    expect(chunks.length).toBeGreaterThanOrEqual(4);

    notify(chunks[0]!);
    now.mockReturnValue(1500);
    for (const chunk of chunks.slice(1)) notify(chunk);

    expect(h.onThroughput).toHaveBeenCalledWith(message.length * 2);
    now.mockRestore();
  });

  it("closes on a framing error", async () => {
    const h = handlers();
    await BleLink.open(PERIPHERAL, h, { tag: TAG });

    notify(new Uint8Array([1]));

    expect(h.onClose).toHaveBeenCalledWith(
      expect.stringContaining("framing error"),
    );
    await vi.waitFor(() =>
      expect(__bluetoothListenerCount("notification|")).toBe(0),
    );
  });

  it("closes when the peripheral disconnects", async () => {
    const h = handlers();
    const link = await BleLink.open(PERIPHERAL, h, { tag: TAG });

    __simulateDisconnected(PERIPHERAL);

    expect(h.onClose).toHaveBeenCalledWith("peripheral disconnected");
    expect(link.closed).toBe(true);
    await expect(link.send(text("hi"))).rejects.toThrow("closed");
  });

  it("splits a sent message into tagged chunks in order", async () => {
    const link = await BleLink.open(PERIPHERAL, handlers(), { tag: TAG });

    await link.send(text("q".repeat(600)));

    const chunks = writtenChunks().map((chunk) => parseChunk(chunk).header);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((header) => header.tag === TAG)).toBe(true);
    expect(chunks.map((header) => header.seq)).toEqual(
      chunks.map((_, index) => index),
    );
    expect(chunks[0]!.first).toBe(true);
    expect(chunks.at(-1)!.last).toBe(true);
  });

  it("closes the link when a write fails", async () => {
    const h = handlers();
    const link = await BleLink.open(PERIPHERAL, h, { tag: TAG });
    vi.mocked(BluetoothLe.write).mockRejectedValue(new Error("gatt error"));

    await expect(link.send(text("hi"))).rejects.toThrow("gatt error");
    expect(h.onClose).toHaveBeenCalledWith("write failed");
    expect(link.closed).toBe(true);
  });

  it("closes quietly when asked", async () => {
    const h = handlers();
    const link = await BleLink.open(PERIPHERAL, h, { tag: TAG });

    await link.close();
    __simulateDisconnected(PERIPHERAL);

    expect(h.onClose).not.toHaveBeenCalled();
    expect(__bluetoothListenerCount("disconnected|")).toBe(0);
    expect(BluetoothLe.disconnect).toHaveBeenCalledWith({
      deviceId: PERIPHERAL,
    });
  });
});
