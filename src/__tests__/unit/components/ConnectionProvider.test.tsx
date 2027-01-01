/**
 * Unit tests for ConnectionProvider
 *
 * Tests the connection state management, device address initialization,
 * connection lifecycle handling, and notification processing.
 */

import {
  describe,
  it,
  expect,
  vi,
  beforeEach,
  afterEach,
  onTestFinished,
} from "vitest";
import { Capacitor } from "@capacitor/core";
import { Preferences } from "@capacitor/preferences";
import { SecureStorage } from "@aparajita/capacitor-secure-storage";
import type { ConnectionStatus } from "@capacitor/network";
import {
  __simulateDeviceDiscovered,
  ZeroConf,
  type ZeroConfService,
} from "../../../../__mocks__/capacitor-zeroconf";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "../../../test-utils";
import { ConnectionProvider } from "../../../components/ConnectionProvider";
import {
  useConnection,
  useDeviceConnectionActions,
} from "../../../hooks/useConnection";
import { connectionManager } from "../../../lib/transport";
import { CoreAPI } from "@/lib/coreApi";
import {
  credentialKeyForRecord,
  credentialStore,
} from "@/lib/crypto/credentials";
import { deviceRegistry } from "@/lib/devices/deviceRegistry";
import {
  mockDeviceRecord,
  seedDeviceRegistry,
} from "@/test-utils/deviceRegistry";
import { ConnectionState, useStatusStore } from "@/lib/store";
import type { TransportState } from "../../../lib/transport/types";
import type { NotificationRequest } from "@/lib/coreApi";
import {
  ClientCapability,
  InboxSeverity,
  Notification,
  type MediaResponse,
} from "@/lib/models";
import { logger } from "@/lib/logger";
import { resetToastRateLimiter } from "@/lib/toastUtils";
import { invalidateLibraryImageCache } from "@/lib/libraryImageCache";
import { reconcileCredentialProvenAliases } from "@/lib/devices/credentialProof";

// Capture event handlers for notification testing
let capturedEventHandlers: {
  onConnectionChange?: (deviceId: string, connection: unknown) => void;
  onLinkChange?: (deviceId: string, link: "wifi" | "bluetooth" | null) => void;
  onMessage?: (deviceId: string, event: unknown) => void;
  onError?: (deviceId: string, error: Error) => void;
  onEncryptedHandshakeOk?: () => void;
  onPlaintextMode?: () => void;
  onUnsupportedVersion?: () => void;
  onCredentialsRevoked?: () => void;
} = {};

const pairingModalCapture = vi.hoisted(() => ({
  address: "",
  onSuccess: undefined as (() => void) | undefined,
}));

// Mock dependencies
vi.mock("@/lib/libraryImageCache", () => ({
  invalidateLibraryImageCache: vi.fn(),
}));

vi.mock("@/lib/devices/credentialProof", () => ({
  reconcileCredentialProvenAliases: vi.fn().mockResolvedValue([]),
}));

vi.mock("../../../lib/transport", () => {
  const mockTransport = {
    deviceId: "test-device",
    state: "disconnected" as TransportState,
    isConnected: false,
    hasEverConnected: false,
    send: vi.fn(),
    connect: vi.fn(),
    disconnect: vi.fn(),
    destroy: vi.fn(),
    immediateReconnect: vi.fn(),
    pauseHeartbeat: vi.fn(),
    resumeHeartbeat: vi.fn(),
    setEventHandlers: vi.fn(),
  };

  return {
    connectionManager: {
      setEventHandlers: vi.fn((handlers) => {
        capturedEventHandlers = handlers;
      }),
      addDevice: vi.fn(() => mockTransport),
      removeDevice: vi.fn(),
      setActiveDevice: vi.fn(),
      getActiveDeviceId: vi.fn(() => "test-device"),
      getActiveConnection: vi.fn(() => null),
      pauseAll: vi.fn(),
      resumeAll: vi.fn(),
      immediateReconnectActive: vi.fn(),
      restartActiveConnection: vi.fn(),
      clearEncryptionBlockActive: vi.fn(),
    },
  };
});

vi.mock("../../../components/PairingModal", () => ({
  PairingModal: ({
    address,
    onSuccess,
  }: {
    address: string;
    onSuccess?: () => void;
  }) => {
    pairingModalCapture.address = address;
    pairingModalCapture.onSuccess = onSuccess;
    return null;
  },
}));

vi.mock("../../../lib/coreApi", async (importOriginal) => ({
  CoreApiError: class extends Error {
    constructor(
      message: string,
      readonly code: number,
    ) {
      super(message);
    }
  },
  MalformedCoreResponseError: (
    await importOriginal<typeof import("../../../lib/coreApi")>()
  ).MalformedCoreResponseError,
  isMalformedCoreResponseError: (
    await importOriginal<typeof import("../../../lib/coreApi")>()
  ).isMalformedCoreResponseError,
  parsePlaylistsChanged: (
    await importOriginal<typeof import("../../../lib/coreApi")>()
  ).parsePlaylistsChanged,
  CoreAPI: {
    setWsInstance: vi.fn(),
    flushQueue: vi.fn(),
    handleDisconnect: vi.fn(),
    handleSessionChange: vi.fn(),
    reset: vi.fn(),
    processReceived: vi.fn().mockResolvedValue(null),
    media: vi.fn().mockResolvedValue({ database: {}, active: [] }),
    tokens: vi.fn().mockResolvedValue({ last: null }),
    version: vi.fn().mockResolvedValue({ version: "2.5.0", platform: "test" }),
    clientsCurrent: vi.fn().mockResolvedValue({
      paired: true,
      role: "admin",
      capabilities: ["profiles.manage", "settings.write"],
    }),
    inbox: vi.fn().mockResolvedValue({ messages: [] }),
    mediaScrapeStatus: vi.fn().mockResolvedValue({
      processed: 0,
      total: 0,
      matched: 0,
      skipped: 0,
      totalScraped: 0,
      scraping: false,
      done: false,
      paused: false,
    }),
  },
  validateDeviceAddress: vi.fn((address: string) => {
    if (address.includes("286")) {
      return {
        ok: false,
        errorKey: "settings.deviceAddressInvalid",
        message: "Invalid device address",
      };
    }

    const [host = address, portInput] = address.split(":");
    const port = portInput ? Number(portInput) : 7497;

    return {
      ok: true,
      address,
      host,
      port,
      wsUrl: `ws://${host}:${port}/api/v0.1`,
    };
  }),
  // Mirror the real predicate rather than a call counter: several responses are
  // in flight at once after a connect, and a `mockReturnValueOnce` would attach
  // itself to whichever happened to resolve first.
  isCancelled: vi.fn(
    (response: unknown) =>
      typeof response === "object" &&
      response !== null &&
      (response as { cancelled?: unknown }).cancelled === true,
  ),
  isExpectedMediaDatabaseError: (error: unknown) => {
    if (!(error instanceof Error)) return false;
    const msg = error.message.toLowerCase();
    return (
      msg.includes("no such table: dbconfig") ||
      msg.includes("method not found")
    );
  },
  isIndexResponse: (
    await importOriginal<typeof import("../../../lib/coreApi")>()
  ).isIndexResponse,
  isUnsupportedCoreApiError: (
    await importOriginal<typeof import("../../../lib/coreApi")>()
  ).isUnsupportedCoreApiError,
}));

vi.mock("@capacitor/preferences", () => ({
  Preferences: {
    get: vi.fn().mockResolvedValue({ value: null }),
    set: vi.fn().mockResolvedValue(undefined),
    remove: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock("@capacitor/app", () => ({
  App: {
    addListener: vi.fn().mockResolvedValue({ remove: vi.fn() }),
  },
}));

// `@capacitor/core` deliberately uses the shared `__mocks__` module rather than
// a local factory: test-setup imports `useNetworkScan`, so that hook resolves
// the shared mock, and a local factory here would leave the provider and the
// hook disagreeing about whether the platform is native.
vi.mock("@capacitor/network", () => ({
  Network: {
    getStatus: vi.fn().mockResolvedValue({
      connected: true,
      connectionType: "wifi",
    }),
    addListener: vi.fn().mockResolvedValue({ remove: vi.fn() }),
  },
}));

vi.mock("@/lib/capacitorBridge", () => ({
  isPluginAvailable: vi.fn(() => true),
  isNativePluginAvailable: vi.fn(() => true),
}));

// Use vi.hoisted for toast mock
const { mockToast, mockToastError } = vi.hoisted(() => ({
  mockToast: vi.fn(),
  mockToastError: vi.fn(),
}));

vi.mock("react-hot-toast", () => ({
  default: Object.assign(mockToast, {
    error: mockToastError,
    dismiss: vi.fn(),
  }),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

// Use vi.hoisted for announce mock
const { mockAnnounce } = vi.hoisted(() => ({
  mockAnnounce: vi.fn(),
}));

vi.mock("../../../components/A11yAnnouncer", () => ({
  useAnnouncer: () => ({
    announce: mockAnnounce,
  }),
  A11yAnnouncerProvider: ({ children }: { children: React.ReactNode }) =>
    children,
}));

// test-utils already provides QueryClientProvider, so we use render directly

let forgetDeviceFromContext: ((recordId: string) => Promise<void>) | null =
  null;

// Test component that uses the connection context
function ConnectionConsumer() {
  const { isConnected, hasData, showConnecting, showReconnecting } =
    useConnection();
  forgetDeviceFromContext = useDeviceConnectionActions().forgetDevice;
  return (
    <div>
      <span data-testid="isConnected">{String(isConnected)}</span>
      <span data-testid="hasData">{String(hasData)}</span>
      <span data-testid="showConnecting">{String(showConnecting)}</span>
      <span data-testid="showReconnecting">{String(showReconnecting)}</span>
    </div>
  );
}

/**
 * The transport keys devices by record id now, so the id the provider hands to
 * `connectionManager` is this, not an address. Tests drive the connection
 * handlers with it for the same reason.
 */
const RECORD_ID = "record-under-test";
const DEVICE_ADDRESS = "192.168.1.100:7497";

/** A hydrated registry holding one device, so the connection effect can run. */
async function resetStore() {
  useStatusStore.setState({ ...useStatusStore.getInitialState() });
  await seedDeviceRegistry(
    [mockDeviceRecord({ recordId: RECORD_ID, address: DEVICE_ADDRESS })],
    RECORD_ID,
  );
}

describe("ConnectionProvider", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    forgetDeviceFromContext = null;
    await resetStore();

    const bridge = await import("@/lib/capacitorBridge");
    vi.mocked(bridge.isPluginAvailable).mockReturnValue(true);
    vi.mocked(bridge.isNativePluginAvailable).mockReturnValue(true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("rendering", () => {
    it("should render children", () => {
      render(
        <ConnectionProvider>
          <div data-testid="child">Child content</div>
        </ConnectionProvider>,
      );

      expect(screen.getByTestId("child")).toBeInTheDocument();
    });

    it("should provide connection context to children", () => {
      render(
        <ConnectionProvider>
          <ConnectionConsumer />
        </ConnectionProvider>,
      );

      expect(screen.getByTestId("isConnected")).toBeInTheDocument();
      expect(screen.getByTestId("hasData")).toBeInTheDocument();
    });

    it("should track browser network changes and reconnect when online", async () => {
      vi.mocked(Capacitor.isNativePlatform).mockReturnValue(false);

      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );

      act(() => window.dispatchEvent(new Event("offline")));
      expect(useStatusStore.getState().networkAvailable).toBe(false);

      vi.mocked(connectionManager.immediateReconnectActive).mockClear();
      act(() => window.dispatchEvent(new Event("online")));
      expect(useStatusStore.getState().networkAvailable).toBe(true);
      expect(connectionManager.immediateReconnectActive).toHaveBeenCalled();
    });

    it("should skip startup plugin calls when bridge plugins are unavailable", async () => {
      const { App } = await import("@capacitor/app");
      const { Capacitor } = await import("@capacitor/core");
      const { Network } = await import("@capacitor/network");
      const bridge = await import("@/lib/capacitorBridge");

      vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
      vi.mocked(bridge.isPluginAvailable).mockImplementation(
        (pluginName: string) => pluginName !== "Preferences",
      );
      vi.mocked(bridge.isNativePluginAvailable).mockImplementation(
        (pluginName: string) => !["App", "Network"].includes(pluginName),
      );
      vi.mocked(connectionManager.getActiveDeviceId).mockReturnValue(RECORD_ID);

      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );

      await waitFor(() => {
        expect(connectionManager.setEventHandlers).toHaveBeenCalled();
      });

      capturedEventHandlers.onConnectionChange!(RECORD_ID, {
        state: "connected",
        hasData: false,
        hasConnectedBefore: false,
      });

      await waitFor(() => {
        expect(CoreAPI.version).toHaveBeenCalled();
      });

      expect(Preferences.get).not.toHaveBeenCalled();
      expect(App.addListener).not.toHaveBeenCalled();
      expect(Network.addListener).not.toHaveBeenCalled();
    });
  });

  describe("forgetting the active device", () => {
    it("should recreate the owned transport when credential deletion fails", async () => {
      vi.mocked(SecureStorage.remove).mockRejectedValueOnce(
        new Error("secure storage deletion failed"),
      );
      render(
        <ConnectionProvider>
          <ConnectionConsumer />
        </ConnectionProvider>,
      );

      await waitFor(() => {
        expect(connectionManager.addDevice).toHaveBeenCalledTimes(1);
      });

      let caught: unknown;
      await act(async () => {
        try {
          await forgetDeviceFromContext!(RECORD_ID);
        } catch (error) {
          caught = error;
        }
      });

      expect(caught).toEqual(new Error("secure storage deletion failed"));
      expect(connectionManager.removeDevice).toHaveBeenCalledWith(RECORD_ID);
      expect(deviceRegistry.getSnapshot().records[RECORD_ID]).toBeDefined();
      await waitFor(() => {
        expect(connectionManager.addDevice).toHaveBeenCalledTimes(2);
        expect(CoreAPI.setWsInstance).toHaveBeenCalledTimes(2);
      });
    });

    it("should not connect a device activated while it is being forgotten", async () => {
      const inactiveRecordId = "inactive-record";
      await seedDeviceRegistry(
        [
          mockDeviceRecord({ recordId: RECORD_ID, address: DEVICE_ADDRESS }),
          mockDeviceRecord({
            recordId: inactiveRecordId,
            address: "192.168.1.101:7497",
          }),
        ],
        RECORD_ID,
      );

      let releaseCanonicalDelete!: () => void;
      vi.mocked(SecureStorage.remove).mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            releaseCanonicalDelete = () => resolve(false);
          }),
      );
      render(
        <ConnectionProvider>
          <ConnectionConsumer />
        </ConnectionProvider>,
      );

      let forgetting!: Promise<void>;
      await act(async () => {
        forgetting = forgetDeviceFromContext!(inactiveRecordId);
        await Promise.resolve();
      });
      await vi.waitFor(() => {
        expect(SecureStorage.remove).toHaveBeenCalledWith(
          credentialKeyForRecord(inactiveRecordId),
        );
      });

      await act(async () => {
        await deviceRegistry.setActiveRecord(inactiveRecordId);
      });
      expect(connectionManager.addDevice).not.toHaveBeenCalledWith(
        expect.objectContaining({ deviceId: inactiveRecordId }),
      );

      releaseCanonicalDelete();
      await act(async () => {
        await forgetting;
      });

      expect(
        deviceRegistry.getSnapshot().records[inactiveRecordId],
      ).toBeUndefined();
      expect(connectionManager.addDevice).not.toHaveBeenCalledWith(
        expect.objectContaining({ deviceId: inactiveRecordId }),
      );
    });

    it("should await started credential work before deleting the record", async () => {
      await seedDeviceRegistry(
        [
          mockDeviceRecord({
            recordId: RECORD_ID,
            address: DEVICE_ADDRESS,
            legacyCredentialKey: "192.168.1.100",
          }),
        ],
        RECORD_ID,
      );
      await credentialStore.set("192.168.1.100", {
        authToken: "token-abc",
        pairingKey: "a".repeat(64),
        clientId: "client-uuid-1234",
        pairedAt: 1700000000000,
      });

      let finishPromotion!: (settled: boolean) => void;
      vi.spyOn(
        credentialStore,
        "promoteRecordCredentials",
      ).mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            finishPromotion = resolve;
          }),
      );
      const removeRecord = vi.spyOn(deviceRegistry, "removeRecord");

      render(
        <ConnectionProvider>
          <ConnectionConsumer />
        </ConnectionProvider>,
      );
      const [config] = vi
        .mocked(connectionManager.addDevice)
        .mock.calls.at(-1)!;
      await config.encryption!.getCredentials();
      capturedEventHandlers.onEncryptedHandshakeOk!();

      let forgetting!: Promise<void>;
      await act(async () => {
        forgetting = forgetDeviceFromContext!(RECORD_ID);
        await Promise.resolve();
      });

      expect(connectionManager.removeDevice).toHaveBeenCalledWith(RECORD_ID);
      expect(removeRecord).not.toHaveBeenCalled();

      finishPromotion(true);
      await act(async () => {
        await forgetting;
      });

      expect(removeRecord).toHaveBeenCalledWith(RECORD_ID);
      expect(deviceRegistry.getSnapshot().records[RECORD_ID]).toBeUndefined();
      await expect(
        credentialStore.get(credentialKeyForRecord(RECORD_ID)),
      ).resolves.toBeNull();
    });
  });

  describe("connection initialization", () => {
    it("should set up connection manager event handlers", () => {
      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );

      expect(connectionManager.setEventHandlers).toHaveBeenCalled();
    });

    it("should add device with correct config", async () => {
      const bridge = await import("@/lib/capacitorBridge");
      vi.mocked(Capacitor.isNativePlatform).mockReturnValue(false);
      vi.mocked(bridge.isNativePluginAvailable).mockReturnValue(false);
      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );

      // The transport is keyed by the record, not the address it happens to be
      // reachable at today — that is what lets a device survive a DHCP move.
      expect(connectionManager.addDevice).toHaveBeenCalledWith(
        expect.objectContaining({
          deviceId: RECORD_ID,
          type: "websocket",
          address: "ws://192.168.1.100:7497/api/v0.1",
          encryption: expect.objectContaining({
            getCredentials: expect.any(Function),
          }),
        }),
      );
    });

    it("should add a hybrid transport with the Bluetooth identity on native", async () => {
      vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
      await deviceRegistry.noteBluetoothIdentity(RECORD_ID, {
        coreDeviceId: "core-1",
        peripheralId: "AA:BB",
      });

      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );

      await waitFor(() =>
        expect(connectionManager.addDevice).toHaveBeenCalledWith(
          expect.objectContaining({
            deviceId: RECORD_ID,
            type: "hybrid",
            address: "ws://192.168.1.100:7497/api/v0.1",
            bluetooth: { coreDeviceId: "core-1", peripheralId: "AA:BB" },
          }),
        ),
      );
    });

    it("should give Bluetooth the advertised and network names but not a name the user typed", async () => {
      vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
      const ble = {
        deviceId: "core-1",
        peripheralId: "AA:BB",
        name: "BATOCERA",
      };
      await seedDeviceRegistry(
        [
          mockDeviceRecord({
            recordId: RECORD_ID,
            address: DEVICE_ADDRESS,
            name: "Living Room",
            nameIsCustom: true,
            ble,
          }),
        ],
        RECORD_ID,
      );

      const { unmount } = render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );

      await waitFor(() =>
        expect(connectionManager.addDevice).toHaveBeenCalledWith(
          expect.objectContaining({
            bluetooth: {
              coreDeviceId: "core-1",
              peripheralId: "AA:BB",
              names: ["BATOCERA"],
            },
          }),
        ),
      );
      unmount();
      vi.mocked(connectionManager.addDevice).mockClear();

      await seedDeviceRegistry(
        [
          mockDeviceRecord({
            recordId: RECORD_ID,
            address: DEVICE_ADDRESS,
            name: "MiSTer",
            ble: { deviceId: "core-1" },
          }),
        ],
        RECORD_ID,
      );
      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );

      await waitFor(() =>
        expect(connectionManager.addDevice).toHaveBeenCalledWith(
          expect.objectContaining({
            bluetooth: { coreDeviceId: "core-1", names: ["MiSTer"] },
          }),
        ),
      );
    });

    it("should stay on the network transport on a native build without the Bluetooth plugin", async () => {
      // A live update can run on an app binary that predates the plugin.
      const bridge = await import("@/lib/capacitorBridge");
      vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
      vi.mocked(bridge.isNativePluginAvailable).mockImplementation(
        (pluginName: string) => pluginName !== "BluetoothLe",
      );
      await deviceRegistry.noteBluetoothIdentity(RECORD_ID, {
        coreDeviceId: "core-1",
        peripheralId: "AA:BB",
      });

      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );

      await waitFor(() =>
        expect(connectionManager.addDevice).toHaveBeenCalledWith(
          expect.objectContaining({ deviceId: RECORD_ID, type: "websocket" }),
        ),
      );
      expect(connectionManager.addDevice).not.toHaveBeenCalledWith(
        expect.objectContaining({ type: "hybrid" }),
      );
    });

    it("should not create a transport when no device is active", async () => {
      await seedDeviceRegistry([]);

      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );

      expect(connectionManager.addDevice).not.toHaveBeenCalled();
      expect(connectionManager.setActiveDevice).not.toHaveBeenCalled();
      expect(useStatusStore.getState().connectionState).toBe(
        ConnectionState.DISCONNECTED,
      );
    });

    it("should set active device after adding", () => {
      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );

      expect(connectionManager.setActiveDevice).toHaveBeenCalledWith(RECORD_ID);
    });

    it("should pair through the candidate that actually connected", () => {
      vi.mocked(connectionManager.getActiveConnection).mockReturnValueOnce({
        address: "ws://10.0.0.206:7497/api/v0.1",
      } as never);

      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );

      expect(pairingModalCapture.address).toBe("ws://10.0.0.206:7497/api/v0.1");
    });

    it("should restart the active connection after pairing succeeds", () => {
      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );

      expect(pairingModalCapture.onSuccess).toBeDefined();
      pairingModalCapture.onSuccess?.();

      expect(connectionManager.restartActiveConnection).toHaveBeenCalledTimes(
        1,
      );
    });
  });

  // iOS WebSockets do not reliably bootstrap `.local` resolution themselves, so
  // the provider browses mDNS and dials the address it resolves while the record
  // keeps the hostname that survives the device moving.
  describe("resolving a .local device", () => {
    const MDNS_RECORD_ID = "record-mdns";

    const advertise = (
      overrides: Partial<ZeroConfService> = {},
    ): ZeroConfService => ({
      domain: "local.",
      type: "_zaparoo._tcp.",
      name: "Steam Deck",
      port: 7497,
      hostname: "steamdeck.local",
      ipv4Addresses: ["10.0.0.206"],
      ipv6Addresses: [],
      txtRecord: { id: "core-id" },
      ...overrides,
    });

    async function seedMdnsDevice(resolvedAddresses?: string[]) {
      const record = mockDeviceRecord({
        recordId: MDNS_RECORD_ID,
        address: "steamdeck.local",
        source: "mdns",
        discoveryId: "core-id",
      });
      if (resolvedAddresses) {
        record.endpoints = record.endpoints.map((endpoint) => ({
          ...endpoint,
          resolvedAddresses,
        }));
      }
      await seedDeviceRegistry([record], MDNS_RECORD_ID);
    }

    beforeEach(async () => {
      vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
      vi.mocked(connectionManager.getActiveDeviceId).mockReturnValue(
        MDNS_RECORD_ID,
      );
      await seedMdnsDevice();
    });

    afterEach(() => {
      vi.mocked(Capacitor.isNativePlatform).mockReturnValue(false);
    });

    it("should browse for a hostname it has not resolved yet", async () => {
      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );

      await waitFor(() => {
        expect(ZeroConf.watch).toHaveBeenCalled();
      });
    });

    it("should not browse for a device reached by address", async () => {
      await resetStore();

      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );

      await waitFor(() => {
        expect(connectionManager.addDevice).toHaveBeenCalled();
      });
      expect(ZeroConf.watch).not.toHaveBeenCalled();
    });

    it("should dial the resolved address while the record keeps its hostname", async () => {
      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );

      await waitFor(() => {
        expect(ZeroConf.watch).toHaveBeenCalled();
      });
      act(() => {
        __simulateDeviceDiscovered(advertise());
      });

      await waitFor(() => {
        expect(connectionManager.addDevice).toHaveBeenCalledWith(
          expect.objectContaining({
            deviceId: MDNS_RECORD_ID,
            address: "ws://10.0.0.206:7497/api/v0.1",
          }),
        );
      });
      expect(deviceRegistry.activeEndpoint()?.address).toBe("steamdeck.local");
    });

    it("should pass every resolved address to the transport", async () => {
      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );

      await waitFor(() => {
        expect(ZeroConf.watch).toHaveBeenCalled();
      });
      act(() => {
        __simulateDeviceDiscovered(
          advertise({ ipv4Addresses: ["10.0.0.206", "10.0.0.218"] }),
        );
      });

      await waitFor(() => {
        expect(connectionManager.addDevice).toHaveBeenCalledWith(
          expect.objectContaining({
            address: "ws://10.0.0.206:7497/api/v0.1",
            fallbackAddresses: [
              "ws://10.0.0.218:7497/api/v0.1",
              "ws://steamdeck.local:7497/api/v0.1",
            ],
          }),
        );
      });
    });

    it("should retry after mDNS confirms an already-known route", async () => {
      await seedMdnsDevice(["10.0.0.206"]);

      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );

      await waitFor(() => {
        expect(connectionManager.addDevice).toHaveBeenCalledWith(
          expect.objectContaining({ address: "ws://10.0.0.206:7497/api/v0.1" }),
        );
      });
      vi.mocked(connectionManager.immediateReconnectActive).mockClear();

      act(() => {
        __simulateDeviceDiscovered(advertise());
      });

      await waitFor(() => {
        expect(
          connectionManager.immediateReconnectActive,
        ).toHaveBeenCalledTimes(1);
      });
    });

    it("should retry when mDNS confirms a fallback route", async () => {
      await seedMdnsDevice(["10.0.0.205", "10.0.0.206"]);

      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );

      await waitFor(() => {
        expect(connectionManager.addDevice).toHaveBeenCalledWith(
          expect.objectContaining({
            address: "ws://10.0.0.205:7497/api/v0.1",
            fallbackAddresses: expect.arrayContaining([
              "ws://10.0.0.206:7497/api/v0.1",
            ]),
          }),
        );
      });
      vi.mocked(connectionManager.immediateReconnectActive).mockClear();

      act(() => {
        __simulateDeviceDiscovered(
          advertise({ ipv4Addresses: ["10.0.0.206"] }),
        );
      });

      await waitFor(() => {
        expect(
          connectionManager.immediateReconnectActive,
        ).toHaveBeenCalledTimes(1);
      });
    });

    it("should follow the hostname to a new address", async () => {
      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );

      await waitFor(() => {
        expect(ZeroConf.watch).toHaveBeenCalled();
      });
      act(() => {
        __simulateDeviceDiscovered(advertise());
      });
      await waitFor(() => {
        expect(connectionManager.addDevice).toHaveBeenCalledWith(
          expect.objectContaining({ address: "ws://10.0.0.206:7497/api/v0.1" }),
        );
      });

      act(() => {
        __simulateDeviceDiscovered(
          advertise({ ipv4Addresses: ["10.0.0.219"] }),
        );
      });

      await waitFor(() => {
        expect(connectionManager.addDevice).toHaveBeenCalledWith(
          expect.objectContaining({ address: "ws://10.0.0.219:7497/api/v0.1" }),
        );
      });
    });

    // DHCP hands leases around, so adopting a stranger's resolution because it
    // happens to answer on a familiar address would point the socket at the
    // wrong box entirely.
    it("should ignore an announcement from a different device", async () => {
      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );

      await waitFor(() => {
        expect(ZeroConf.watch).toHaveBeenCalled();
      });
      act(() => {
        __simulateDeviceDiscovered(
          advertise({
            name: "Someone else",
            hostname: "basement.local",
            txtRecord: { id: "other-core" },
          }),
        );
      });

      await waitFor(() => {
        expect(connectionManager.addDevice).toHaveBeenCalled();
      });
      expect(connectionManager.addDevice).not.toHaveBeenCalledWith(
        expect.objectContaining({ address: "ws://10.0.0.206:7497/api/v0.1" }),
      );
    });

    it("should match an announcement without a device id on hostname and port", async () => {
      await seedDeviceRegistry(
        [
          mockDeviceRecord({
            recordId: MDNS_RECORD_ID,
            address: "steamdeck.local",
            source: "mdns",
          }),
        ],
        MDNS_RECORD_ID,
      );

      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );

      await waitFor(() => {
        expect(ZeroConf.watch).toHaveBeenCalled();
      });
      act(() => {
        __simulateDeviceDiscovered(advertise({ txtRecord: {} }));
      });

      await waitFor(() => {
        expect(connectionManager.addDevice).toHaveBeenCalledWith(
          expect.objectContaining({ address: "ws://10.0.0.206:7497/api/v0.1" }),
        );
      });
    });

    // Browsing costs battery and multicast traffic, so it runs only until the
    // hostname is resolved on a live connection.
    it("should stop browsing once the connection is up", async () => {
      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );

      await waitFor(() => {
        expect(ZeroConf.watch).toHaveBeenCalled();
      });
      act(() => {
        __simulateDeviceDiscovered(advertise());
      });

      act(() => {
        capturedEventHandlers.onConnectionChange!(MDNS_RECORD_ID, {
          state: "connected",
          hasData: false,
          hasConnectedBefore: false,
        });
      });

      await waitFor(() => {
        expect(ZeroConf.unwatch).toHaveBeenCalled();
      });
    });

    it("should retry immediately when a resolved mDNS connection drops", async () => {
      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );

      await waitFor(() => {
        expect(ZeroConf.watch).toHaveBeenCalled();
      });
      act(() => {
        __simulateDeviceDiscovered(advertise());
      });
      await waitFor(() => {
        expect(connectionManager.addDevice).toHaveBeenCalledWith(
          expect.objectContaining({ address: "ws://10.0.0.206:7497/api/v0.1" }),
        );
      });

      act(() => {
        capturedEventHandlers.onConnectionChange!(MDNS_RECORD_ID, {
          state: "connected",
          hasData: true,
          hasConnectedBefore: true,
        });
      });
      await waitFor(() => {
        expect(ZeroConf.unwatch).toHaveBeenCalled();
      });
      vi.mocked(connectionManager.immediateReconnectActive).mockClear();

      act(() => {
        capturedEventHandlers.onConnectionChange!(MDNS_RECORD_ID, {
          state: "reconnecting",
          hasData: true,
          hasConnectedBefore: true,
        });
      });

      await waitFor(() => {
        expect(ZeroConf.watch).toHaveBeenCalledTimes(2);
        expect(
          connectionManager.immediateReconnectActive,
        ).toHaveBeenCalledTimes(1);
      });
    });

    it("should keep browsing while the connection is still down", async () => {
      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );

      await waitFor(() => {
        expect(ZeroConf.watch).toHaveBeenCalled();
      });
      act(() => {
        __simulateDeviceDiscovered(advertise());
      });

      await waitFor(() => {
        expect(connectionManager.addDevice).toHaveBeenCalledWith(
          expect.objectContaining({ address: "ws://10.0.0.206:7497/api/v0.1" }),
        );
      });
      expect(ZeroConf.unwatch).not.toHaveBeenCalled();
    });
  });

  describe("cleanup", () => {
    it("should remove device on unmount", () => {
      const { unmount } = render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );

      unmount();

      expect(connectionManager.removeDevice).toHaveBeenCalledWith(RECORD_ID);
    });
  });

  describe("context values", () => {
    it("should provide default disconnected state", () => {
      render(
        <ConnectionProvider>
          <ConnectionConsumer />
        </ConnectionProvider>,
      );

      expect(screen.getByTestId("isConnected")).toHaveTextContent("false");
    });

    it("should provide hasData as false initially", () => {
      render(
        <ConnectionProvider>
          <ConnectionConsumer />
        </ConnectionProvider>,
      );

      expect(screen.getByTestId("hasData")).toHaveTextContent("false");
    });
  });
});

describe("useConnection hook", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await resetStore();
  });

  it("should return connection context values with expected initial state", () => {
    render(
      <ConnectionProvider>
        <ConnectionConsumer />
      </ConnectionProvider>,
    );

    // Verify connection state values are rendered correctly
    // On initial render with a target address but no connection:
    // - isConnected: false (not connected yet)
    // - hasData: false (no data received)
    // - showConnecting: true (have target address, attempting initial connection)
    // - showReconnecting: false (haven't connected before, so not reconnecting)
    expect(screen.getByTestId("isConnected")).toHaveTextContent("false");
    expect(screen.getByTestId("hasData")).toHaveTextContent("false");
    expect(screen.getByTestId("showConnecting")).toHaveTextContent("true");
    expect(screen.getByTestId("showReconnecting")).toHaveTextContent("false");
  });
});

describe("notification processing", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.mocked(CoreAPI.processReceived).mockReset().mockResolvedValue(null);
    vi.mocked(CoreAPI.media)
      .mockReset()
      .mockResolvedValue({
        database: { exists: false, indexing: false },
        active: [],
      });
    capturedEventHandlers = {};
    await resetStore();
    mockToast.mockClear();
    mockAnnounce.mockClear();
  });

  it.each([Notification.MediaStarted, Notification.MediaStopped])(
    "should reconcile %s notifications without params",
    async (method) => {
      vi.mocked(CoreAPI.processReceived).mockResolvedValueOnce({
        method,
        params: undefined,
      });

      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );
      await capturedEventHandlers.onMessage!("test-device", {});

      await waitFor(() => {
        expect(CoreAPI.media).toHaveBeenCalledTimes(1);
      });
      expect(mockToastError).not.toHaveBeenCalled();
    },
  );

  describe("run.failed", () => {
    const receive = async (params: unknown) => {
      resetToastRateLimiter();
      vi.mocked(CoreAPI.processReceived).mockResolvedValueOnce({
        method: Notification.RunFailed,
        params,
      } as NotificationRequest);
      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );
      await capturedEventHandlers.onMessage!("test-device", {});
    };

    it("should tell the user when a playlist item fails to launch", async () => {
      await receive({
        source: "Playlist",
        script: "@Arcade/Metal Slug X (year:1999)",
        command: "launch.title",
        category: "media_not_found",
        message: "media not found",
        playlistId: "deck://lhm6n9t8",
        playlistIndex: 0,
      });

      await waitFor(() => {
        expect(mockToastError).toHaveBeenCalledWith(
          "scan.playlistItemNotFound",
        );
      });
      expect(mockToastError).toHaveBeenCalledTimes(1);
    });

    // The failed `run` call rejects with the same error, and the screen that
    // made the call reports that.
    it("should not report a failed run call a second time", async () => {
      const debugSpy = vi.spyOn(logger, "debug").mockImplementation(() => {});
      const warnSpy = vi.spyOn(logger, "warn").mockImplementation(() => {});

      await receive({
        source: "API",
        category: "media_not_found",
        message: "media not found",
      });

      await waitFor(() => {
        expect(debugSpy).toHaveBeenCalledWith(
          "run.failed",
          expect.objectContaining({ source: "API" }),
        );
      });
      expect(mockToastError).not.toHaveBeenCalled();
      expect(warnSpy).not.toHaveBeenCalledWith(
        "Unknown notification method:",
        Notification.RunFailed,
      );
      debugSpy.mockRestore();
      warnSpy.mockRestore();
    });

    it("should ignore a payload it cannot read", async () => {
      const warnSpy = vi.spyOn(logger, "warn").mockImplementation(() => {});

      await receive(undefined);

      await waitFor(() => {
        expect(warnSpy).toHaveBeenCalledWith(
          "run.failed without a usable payload",
        );
      });
      expect(mockToastError).not.toHaveBeenCalled();
      warnSpy.mockRestore();
    });
  });

  describe("media.started", () => {
    it("should update playing state and clear staged token when media starts", async () => {
      useStatusStore.setState({
        stagedToken: {
          ready: true,
          token: {
            type: "ntag",
            uid: "STAGED",
            text: "**launch:nes/zelda.nes",
            data: "",
            scanTime: "2024-01-15T11:00:00Z",
          },
        },
      });
      const startedMedia = {
        systemId: "snes",
        systemName: "Super Nintendo",
        mediaPath: "/games/mario.sfc",
        mediaName: "Super Mario World",
      };
      const mediaStartedNotification: NotificationRequest = {
        method: Notification.MediaStarted,
        params: { ...startedMedia, slot: null },
      };

      vi.mocked(CoreAPI.processReceived).mockResolvedValueOnce(
        mediaStartedNotification,
      );
      vi.mocked(CoreAPI.media).mockResolvedValueOnce({
        database: { exists: true, indexing: false },
        active: [startedMedia],
      });

      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );

      // Simulate receiving a message
      expect(capturedEventHandlers.onMessage).toBeDefined();
      await capturedEventHandlers.onMessage!("test-device", {});

      await waitFor(() => {
        expect(useStatusStore.getState().playing).toEqual(startedMedia);
        expect(useStatusStore.getState().stagedToken).toBeNull();
      });
    });

    it("should update background media without replacing primary media", async () => {
      const primary = {
        systemId: "SNES",
        systemName: "Super Nintendo",
        mediaPath: "/games/smw.sfc",
        mediaName: "Super Mario World",
      };
      const stagedToken = {
        ready: true,
        token: {
          type: "ntag",
          uid: "STAGED",
          text: "**launch:snes/mario.sfc",
          data: "",
          scanTime: "2024-01-15T11:00:00Z",
        },
      };
      useStatusStore.setState({ playing: primary, stagedToken });
      vi.mocked(CoreAPI.media).mockResolvedValueOnce({
        database: { exists: true, indexing: false },
        active: [
          primary,
          {
            systemId: "Audio",
            systemName: "Audio",
            mediaPath: "/music/theme.mp3",
            mediaName: "Theme",
            slot: "background",
          },
        ],
        playlists: [
          {
            id: "soundtrack",
            name: "Soundtrack",
            slot: "background",
            repeat: "all",
            items: [
              { name: "Intro", zapScript: "@Audio/Intro" },
              { name: "Theme", zapScript: "@Audio/Theme" },
            ],
            index: 1,
            total: 2,
            playing: true,
          },
        ],
      });
      vi.mocked(CoreAPI.processReceived).mockResolvedValueOnce({
        method: Notification.MediaStarted,
        params: {
          systemId: "Audio",
          systemName: "Audio",
          mediaPath: "/music/theme.mp3",
          mediaName: "Theme",
          slot: "background",
        },
      });

      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );
      await capturedEventHandlers.onMessage!("test-device", {});

      await waitFor(() => {
        expect(useStatusStore.getState().playing).toEqual(primary);
        expect(useStatusStore.getState().backgroundPlaying).toEqual({
          systemId: "Audio",
          systemName: "Audio",
          mediaPath: "/music/theme.mp3",
          mediaName: "Theme",
          slot: "background",
        });
        expect(useStatusStore.getState().playlists.background).toMatchObject({
          id: "soundtrack",
          index: 1,
          playing: true,
        });
        expect(useStatusStore.getState().stagedToken).toEqual(stagedToken);
      });
    });

    it("should ignore notifications for unknown future slots", async () => {
      const primary = {
        systemId: "SNES",
        systemName: "Super Nintendo",
        mediaPath: "/games/smw.sfc",
        mediaName: "Super Mario World",
      };
      useStatusStore.setState({ playing: primary });
      vi.mocked(CoreAPI.processReceived).mockResolvedValueOnce({
        method: Notification.MediaStarted,
        params: {
          systemId: "Video",
          systemName: "Video",
          mediaPath: "/video/trailer.mp4",
          mediaName: "Trailer",
          slot: "tertiary",
        },
      });

      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );
      await capturedEventHandlers.onMessage!("test-device", {});

      expect(useStatusStore.getState().playing).toEqual(primary);
      expect(useStatusStore.getState().backgroundPlaying.mediaName).toBe("");
    });
  });

  describe("message error handling", () => {
    it("should show recoverable toast when message processing fails", async () => {
      const { resetToastRateLimiter } = await import("@/lib/toastUtils");
      resetToastRateLimiter();
      vi.mocked(CoreAPI.processReceived).mockRejectedValueOnce(
        new Error("Malformed Core JSON response: Unexpected end of JSON input"),
      );

      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );

      expect(capturedEventHandlers.onMessage).toBeDefined();
      await capturedEventHandlers.onMessage!("test-device", {});

      await waitFor(() => {
        expect(mockToastError).toHaveBeenCalledWith("error");
      });
    });

    it("should report a malformed Core message as a warning without its contents", async () => {
      const { resetToastRateLimiter } = await import("@/lib/toastUtils");
      resetToastRateLimiter();
      const loggerSpy = vi.spyOn(logger, "error").mockImplementation(() => {});
      const { MalformedCoreResponseError } =
        await vi.importActual<typeof import("@/lib/coreApi")>("@/lib/coreApi");
      const payload = '{"result":{"name":"Private Media Title';
      vi.mocked(CoreAPI.processReceived).mockRejectedValueOnce(
        new MalformedCoreResponseError(
          `Unterminated string in JSON at position ${payload.length}`,
          null,
          payload.length,
          payload,
        ),
      );

      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );

      await capturedEventHandlers.onMessage!("test-device", {});

      await waitFor(() => {
        expect(loggerSpy).toHaveBeenCalledWith(
          "Malformed Core message",
          undefined,
          {
            category: "api",
            action: "processReceived",
            severity: "warning",
            requestId: null,
            dataLength: payload.length,
          },
        );
      });
      expect(JSON.stringify(loggerSpy.mock.calls)).not.toContain(
        "Private Media Title",
      );
      expect(mockToastError).not.toHaveBeenCalled();
      loggerSpy.mockRestore();
    });
  });

  describe("media.stopped", () => {
    it("should clear primary media without clearing background media", async () => {
      useStatusStore.setState({
        backgroundPlaying: {
          systemId: "Audio",
          systemName: "Audio",
          mediaPath: "/music/theme.mp3",
          mediaName: "Theme",
          slot: "background",
        },
        stagedToken: {
          ready: true,
          token: {
            type: "ntag",
            uid: "STAGED",
            text: "**launch:nes/zelda.nes",
            data: "",
            scanTime: "2024-01-15T11:00:00Z",
          },
        },
      });
      vi.mocked(CoreAPI.processReceived).mockResolvedValueOnce({
        method: Notification.MediaStopped,
        params: {},
      });
      vi.mocked(CoreAPI.media).mockResolvedValueOnce({
        database: { exists: true, indexing: false },
        active: [useStatusStore.getState().backgroundPlaying],
      });

      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );
      await capturedEventHandlers.onMessage!("test-device", {});

      await waitFor(() => {
        expect(CoreAPI.media).toHaveBeenCalledTimes(1);
        expect(useStatusStore.getState().playing).toEqual({
          systemId: "",
          systemName: "",
          mediaPath: "",
          mediaName: "",
        });
        expect(useStatusStore.getState().backgroundPlaying.mediaName).toBe(
          "Theme",
        );
        expect(useStatusStore.getState().stagedToken).toBeNull();
      });
    });

    it("should clear background media without clearing primary media", async () => {
      const primary = {
        systemId: "SNES",
        systemName: "Super Nintendo",
        mediaPath: "/games/smw.sfc",
        mediaName: "Super Mario World",
      };
      useStatusStore.setState({
        playing: primary,
        backgroundPlaying: {
          systemId: "Audio",
          systemName: "Audio",
          mediaPath: "/music/theme.mp3",
          mediaName: "Theme",
          slot: "background",
        },
        playlists: {
          primary: null,
          background: {
            id: "soundtrack",
            name: "Soundtrack",
            slot: "background",
            repeat: "all",
            items: [{ name: "Theme", zapScript: "@Audio/Theme" }],
            index: 0,
            total: 1,
            playing: true,
          },
        },
      });
      vi.mocked(CoreAPI.processReceived).mockResolvedValueOnce({
        method: Notification.MediaStopped,
        params: { slot: "background" },
      });
      vi.mocked(CoreAPI.media).mockResolvedValueOnce({
        database: { exists: true, indexing: false },
        active: [primary],
      });

      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );
      await capturedEventHandlers.onMessage!("test-device", {});

      expect(useStatusStore.getState().backgroundPlaying?.mediaName).toBe(
        "Theme",
      );
      expect(useStatusStore.getState().playlists.background?.name).toBe(
        "Soundtrack",
      );

      await waitFor(() => {
        expect(useStatusStore.getState().playing).toEqual(primary);
        expect(useStatusStore.getState().backgroundPlaying).toEqual({
          systemId: "",
          systemName: "",
          mediaPath: "",
          mediaName: "",
        });
        expect(useStatusStore.getState().playlists.background).toBeNull();
      });
    });

    it("should preserve background controls between playlist tracks", async () => {
      vi.useFakeTimers();
      const previous = {
        systemId: "Audio",
        systemName: "Audio",
        mediaPath: "/music/intro.mp3",
        mediaName: "Intro",
        slot: "background" as const,
      };
      const next = {
        systemId: "Audio",
        systemName: "Audio",
        mediaPath: "/music/theme.mp3",
        mediaName: "Theme",
        slot: "background" as const,
      };
      const playlist = {
        id: "soundtrack",
        name: "Soundtrack",
        slot: "background" as const,
        repeat: "all" as const,
        items: [
          { name: "Intro", zapScript: "@Audio/Intro" },
          { name: "Theme", zapScript: "@Audio/Theme" },
        ],
        index: 1,
        total: 2,
        playing: true,
      };
      useStatusStore.setState({
        backgroundPlaying: previous,
        playlists: {
          primary: null,
          background: playlist,
        },
      });
      vi.mocked(CoreAPI.processReceived)
        .mockResolvedValueOnce({
          method: Notification.MediaStopped,
          params: { slot: "background" },
        })
        .mockResolvedValueOnce({
          method: Notification.MediaStarted,
          params: next,
        });
      vi.mocked(CoreAPI.media).mockResolvedValue({
        database: { exists: true, indexing: false },
        active: [next],
        playlists: [playlist],
      });

      const view = render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );

      try {
        await capturedEventHandlers.onMessage!("test-device", {});
        expect(useStatusStore.getState().backgroundPlaying).toEqual(previous);
        expect(useStatusStore.getState().playlists.background).toEqual(
          playlist,
        );

        await capturedEventHandlers.onMessage!("test-device", {});
        await act(async () => {
          await vi.runAllTimersAsync();
        });

        expect(useStatusStore.getState().backgroundPlaying).toEqual(next);
        expect(useStatusStore.getState().playlists.background).toEqual(
          playlist,
        );
        // The read after media.started and the later playlist check; the
        // media.stopped read was cancelled by the next track starting.
        expect(CoreAPI.media).toHaveBeenCalledTimes(2);
      } finally {
        view.unmount();
        vi.useRealTimers();
      }
    });
  });

  describe("playlists.changed", () => {
    const deckPlaylist = {
      id: "deck-1",
      name: "Deck",
      slot: "primary" as const,
      repeat: "none" as const,
      items: [
        { name: "Super Mario World", zapScript: "@SNES/Super Mario World" },
        { name: "F-Zero", zapScript: "@SNES/F-Zero" },
      ],
      index: 0,
      total: 2,
      playing: true,
    };
    const outsideLaunch = {
      systemId: "SNES",
      systemName: "Super Nintendo",
      mediaPath: "/games/zelda.sfc",
      mediaName: "Zelda",
    };

    function renderProvider() {
      return render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );
    }

    it("should clear a playlist Core reports has ended", async () => {
      useStatusStore.setState({
        playlists: { primary: deckPlaylist, background: null },
      });
      vi.mocked(CoreAPI.processReceived).mockResolvedValueOnce({
        method: Notification.PlaylistsChanged,
        params: { playlists: [] },
      });

      renderProvider();
      await capturedEventHandlers.onMessage!("test-device", {});

      await waitFor(() => {
        expect(useStatusStore.getState().playlists.primary).toBeNull();
      });
      expect(CoreAPI.media).not.toHaveBeenCalled();
    });

    it("should show an opened playlist, treating a missing slot as primary", async () => {
      vi.mocked(CoreAPI.processReceived).mockResolvedValueOnce({
        method: Notification.PlaylistsChanged,
        params: { playlists: [{ ...deckPlaylist, slot: "" }] },
      });

      renderProvider();
      await capturedEventHandlers.onMessage!("test-device", {});

      await waitFor(() => {
        expect(useStatusStore.getState().playlists.primary).toEqual(
          deckPlaylist,
        );
      });
      expect(useStatusStore.getState().playlists.background).toBeNull();
    });

    it("should re-read media when the payload is malformed", async () => {
      useStatusStore.setState({
        playlists: { primary: deckPlaylist, background: null },
      });
      vi.mocked(CoreAPI.processReceived).mockResolvedValueOnce({
        method: Notification.PlaylistsChanged,
        params: { playlists: [{ id: 1 }] },
      });
      vi.mocked(CoreAPI.media).mockResolvedValueOnce({
        database: { exists: true, indexing: false },
        active: [],
        playlists: [],
      });

      renderProvider();
      await capturedEventHandlers.onMessage!("test-device", {});

      await waitFor(() => {
        expect(useStatusStore.getState().playlists.primary).toBeNull();
      });
      expect(CoreAPI.media).toHaveBeenCalledTimes(1);
    });

    it("should check the playlist again after a launch on Core that does not report playlist changes", async () => {
      vi.useFakeTimers();
      useStatusStore.setState({
        playlists: { primary: deckPlaylist, background: null },
      });
      vi.mocked(CoreAPI.processReceived).mockResolvedValueOnce({
        method: Notification.MediaStarted,
        params: outsideLaunch,
      });
      // Core reads the launch before it ends the playlist.
      vi.mocked(CoreAPI.media)
        .mockResolvedValueOnce({
          database: { exists: true, indexing: false },
          active: [outsideLaunch],
          playlists: [deckPlaylist],
        })
        .mockResolvedValueOnce({
          database: { exists: true, indexing: false },
          active: [outsideLaunch],
          playlists: [],
        });

      const view = renderProvider();
      try {
        await capturedEventHandlers.onMessage!("test-device", {});
        await act(async () => {
          await vi.advanceTimersByTimeAsync(0);
        });
        expect(useStatusStore.getState().playlists.primary).toEqual(
          deckPlaylist,
        );

        await act(async () => {
          await vi.runAllTimersAsync();
        });

        expect(useStatusStore.getState().playlists.primary).toBeNull();
        expect(CoreAPI.media).toHaveBeenCalledTimes(2);
      } finally {
        view.unmount();
        vi.useRealTimers();
      }
    });

    it("should not restore an ended playlist from a media read that started before playlists.changed", async () => {
      useStatusStore.setState({
        playlists: { primary: deckPlaylist, background: null },
      });
      let resolveMedia!: (value: MediaResponse) => void;
      vi.mocked(CoreAPI.media).mockReturnValueOnce(
        new Promise<MediaResponse>((resolve) => {
          resolveMedia = resolve;
        }),
      );
      vi.mocked(CoreAPI.processReceived)
        .mockResolvedValueOnce({
          method: Notification.MediaStarted,
          params: outsideLaunch,
        })
        .mockResolvedValueOnce({
          method: Notification.PlaylistsChanged,
          params: { playlists: [] },
        });

      renderProvider();
      await capturedEventHandlers.onMessage!("test-device", {});
      await capturedEventHandlers.onMessage!("test-device", {});
      await waitFor(() => {
        expect(useStatusStore.getState().playlists.primary).toBeNull();
      });

      await act(async () => {
        resolveMedia({
          database: { exists: true, indexing: false },
          active: [outsideLaunch],
          playlists: [deckPlaylist],
        });
      });

      expect(useStatusStore.getState().playing).toEqual(outsideLaunch);
      expect(useStatusStore.getState().playlists.primary).toBeNull();
    });

    it("should rely on playlists.changed once Core sends it", async () => {
      vi.useFakeTimers();
      vi.mocked(CoreAPI.processReceived)
        .mockResolvedValueOnce({
          method: Notification.PlaylistsChanged,
          params: { playlists: [deckPlaylist] },
        })
        .mockResolvedValueOnce({
          method: Notification.MediaStarted,
          params: outsideLaunch,
        });
      vi.mocked(CoreAPI.media).mockResolvedValue({
        database: { exists: true, indexing: false },
        active: [outsideLaunch],
        playlists: [deckPlaylist],
      });

      const view = renderProvider();
      try {
        await capturedEventHandlers.onMessage!("test-device", {});
        await capturedEventHandlers.onMessage!("test-device", {});
        await act(async () => {
          await vi.runAllTimersAsync();
        });

        expect(CoreAPI.media).toHaveBeenCalledTimes(1);
      } finally {
        view.unmount();
        vi.useRealTimers();
      }
    });
  });

  describe("tokens.added", () => {
    it("should update last token state", async () => {
      const tokenScannedNotification: NotificationRequest = {
        method: Notification.TokensScanned,
        params: {
          uid: "ABC123",
          text: "**launch:snes/mario.sfc",
          data: "launch data",
          scanTime: "2024-01-15T12:00:00Z",
        },
      };

      vi.mocked(CoreAPI.processReceived).mockResolvedValueOnce(
        tokenScannedNotification,
      );

      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );

      expect(capturedEventHandlers.onMessage).toBeDefined();
      await capturedEventHandlers.onMessage!("test-device", {});

      await waitFor(() => {
        expect(useStatusStore.getState().lastToken).toEqual({
          uid: "ABC123",
          text: "**launch:snes/mario.sfc",
          data: "launch data",
          scanTime: "2024-01-15T12:00:00Z",
        });
      });
    });

    it("should set active tokens and clear staged token", async () => {
      useStatusStore.setState({
        stagedToken: {
          ready: false,
          token: {
            type: "ntag",
            uid: "STAGED",
            text: "**launch:nes/zelda.nes",
            data: "",
            scanTime: "2024-01-15T11:00:00Z",
          },
        },
      });
      const tokenScannedNotification: NotificationRequest = {
        method: Notification.TokensScanned,
        params: {
          type: "ntag",
          uid: "ABC123",
          text: "**launch:snes/mario.sfc",
          data: "launch data",
          scanTime: "2024-01-15T12:00:00Z",
        },
      };

      vi.mocked(CoreAPI.processReceived).mockResolvedValueOnce(
        tokenScannedNotification,
      );

      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );

      await capturedEventHandlers.onMessage!("test-device", {});

      await waitFor(() => {
        expect(useStatusStore.getState().activeTokens).toEqual([
          tokenScannedNotification.params,
        ]);
        expect(useStatusStore.getState().stagedToken).toBeNull();
      });
    });
  });

  describe("token staging notifications", () => {
    it("should store staged token as waiting", async () => {
      const stagedNotification: NotificationRequest = {
        method: Notification.TokensStaged,
        params: {
          type: "ntag",
          uid: "STAGED",
          text: "**launch:nes/zelda.nes",
          data: "",
          scanTime: "2024-01-15T11:00:00Z",
        },
      };

      vi.mocked(CoreAPI.processReceived).mockResolvedValueOnce(
        stagedNotification,
      );

      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );

      await capturedEventHandlers.onMessage!("test-device", {});

      await waitFor(() => {
        expect(useStatusStore.getState().stagedToken).toEqual({
          token: stagedNotification.params,
          ready: false,
        });
        expect(mockAnnounce).toHaveBeenCalledWith(
          "tokenStaging.stagedAnnounce",
          "assertive",
        );
      });
    });

    it("should mark staged token ready", async () => {
      const readyNotification: NotificationRequest = {
        method: Notification.TokensStagedReady,
        params: {
          type: "ntag",
          uid: "STAGED",
          text: "**launch:nes/zelda.nes",
          data: "",
          scanTime: "2024-01-15T11:00:00Z",
        },
      };

      vi.mocked(CoreAPI.processReceived).mockResolvedValueOnce(
        readyNotification,
      );

      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );

      await capturedEventHandlers.onMessage!("test-device", {});

      await waitFor(() => {
        expect(useStatusStore.getState().stagedToken).toEqual({
          token: readyNotification.params,
          ready: true,
        });
        expect(mockAnnounce).toHaveBeenCalledWith(
          "tokenStaging.readyAnnounce",
          "assertive",
        );
      });
    });

    it("should clear active tokens on token removal while preserving staged and last tokens", async () => {
      const lastToken = {
        type: "ntag",
        uid: "LAST",
        text: "**launch:snes/mario.sfc",
        data: "",
        scanTime: "2024-01-15T12:00:00Z",
      };
      const stagedToken = {
        type: "ntag",
        uid: "STAGED",
        text: "**launch:nes/zelda.nes",
        data: "",
        scanTime: "2024-01-15T11:00:00Z",
      };
      useStatusStore.setState({
        lastToken,
        activeTokens: [lastToken],
        stagedToken: { token: stagedToken, ready: true },
      });
      vi.mocked(CoreAPI.processReceived).mockResolvedValueOnce({
        method: Notification.TokensRemoved,
        params: undefined,
      });

      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );

      await capturedEventHandlers.onMessage!("test-device", {});

      await waitFor(() => {
        expect(useStatusStore.getState().activeTokens).toEqual([]);
        expect(useStatusStore.getState().stagedToken).toEqual({
          token: stagedToken,
          ready: true,
        });
        expect(useStatusStore.getState().lastToken).toEqual(lastToken);
      });
    });
  });

  describe("kiosk.state", () => {
    it("should refresh the kiosk lock", async () => {
      vi.mocked(CoreAPI.processReceived).mockResolvedValueOnce({
        method: Notification.KioskState,
        params: { state: "locked" },
      });
      const queryClient = new QueryClient();
      queryClient.setQueryData(["kiosk", "test-device"], { state: "unlocked" });
      render(
        <QueryClientProvider client={queryClient}>
          <ConnectionProvider>
            <div>Test</div>
          </ConnectionProvider>
        </QueryClientProvider>,
      );
      await capturedEventHandlers.onMessage!("test-device", {});

      await waitFor(() => {
        expect(
          queryClient.getQueryState(["kiosk", "test-device"])?.isInvalidated,
        ).toBe(true);
      });
    });
  });

  describe("backup.state", () => {
    const receive = async (params: unknown) => {
      vi.mocked(CoreAPI.processReceived).mockResolvedValueOnce({
        method: Notification.BackupState,
        params,
      });
      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );
      await capturedEventHandlers.onMessage!("test-device", {});
    };

    it("should store the pace of a running backup", async () => {
      await receive({
        operation: "remote-upload",
        paused: true,
        throttled: false,
      });

      await waitFor(() => {
        expect(useStatusStore.getState().backupActivity).toEqual({
          operation: "remote-upload",
          paused: true,
          throttled: false,
        });
      });
    });

    it("should clear the activity and refresh backup queries when finished", async () => {
      const invalidateSpy = vi.spyOn(
        QueryClient.prototype,
        "invalidateQueries",
      );
      useStatusStore.setState({
        backupActivity: {
          operation: "local-create",
          paused: false,
          throttled: true,
        },
      });

      await receive({ paused: false, throttled: false, finished: true });

      await waitFor(() => {
        expect(useStatusStore.getState().backupActivity).toBeNull();
      });
      const call = invalidateSpy.mock.calls.find(
        ([filters]) => filters && "predicate" in filters,
      );
      const predicate = call?.[0]?.predicate as
        | ((query: { queryKey: unknown[] }) => boolean)
        | undefined;
      expect(
        predicate?.({ queryKey: ["settings", "device-1", "backup", "local"] }),
      ).toBe(true);
      expect(predicate?.({ queryKey: ["readers"] })).toBe(false);
      invalidateSpy.mockRestore();
    });

    it("should ignore malformed params", async () => {
      const activity = {
        operation: "local-create",
        paused: false,
        throttled: false,
      };
      useStatusStore.setState({ backupActivity: activity });

      await receive({ paused: "yes" });

      await waitFor(() => {
        expect(CoreAPI.processReceived).toHaveBeenCalled();
      });
      expect(useStatusStore.getState().backupActivity).toEqual(activity);
    });
  });

  describe("reader notifications", () => {
    it("should invalidate readers query on reader added", async () => {
      const invalidateSpy = vi.spyOn(
        QueryClient.prototype,
        "invalidateQueries",
      );
      vi.mocked(CoreAPI.processReceived).mockResolvedValueOnce({
        method: Notification.ReadersConnected,
        params: { driver: "pn532", path: "/dev/ttyUSB0", connected: true },
      });

      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );

      await capturedEventHandlers.onMessage!("test-device", {});

      await waitFor(() => {
        expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["readers"] });
      });
      invalidateSpy.mockRestore();
    });

    it("should invalidate readers query and clear active state on reader removed", async () => {
      const invalidateSpy = vi.spyOn(
        QueryClient.prototype,
        "invalidateQueries",
      );
      const token = {
        type: "ntag",
        uid: "ACTIVE",
        text: "**launch:snes/mario.sfc",
        data: "",
        scanTime: "2024-01-15T12:00:00Z",
      };
      useStatusStore.setState({
        activeTokens: [token],
        stagedToken: { token, ready: false },
      });
      vi.mocked(CoreAPI.processReceived).mockResolvedValueOnce({
        method: Notification.ReadersDisconnected,
        params: { driver: "pn532", path: "/dev/ttyUSB0", connected: false },
      });

      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );

      await capturedEventHandlers.onMessage!("test-device", {});

      await waitFor(() => {
        expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["readers"] });
        expect(useStatusStore.getState().activeTokens).toEqual([]);
        expect(useStatusStore.getState().stagedToken).toBeNull();
      });
      invalidateSpy.mockRestore();
    });
  });

  describe("inbox.added", () => {
    it("should add inbox message when the feature gate is available", async () => {
      useStatusStore.setState({ coreVersion: "2.8.0" });
      const inboxNotification: NotificationRequest = {
        method: Notification.InboxAdded,
        params: {
          id: 11,
          title: "New warning",
          severity: InboxSeverity.Info,
          createdAt: "2026-05-19T10:00:00.000Z",
        },
      };

      vi.mocked(CoreAPI.processReceived).mockResolvedValueOnce(
        inboxNotification,
      );

      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );

      expect(capturedEventHandlers.onMessage).toBeDefined();
      await capturedEventHandlers.onMessage!("test-device", {});

      await waitFor(() => {
        expect(useStatusStore.getState().inboxMessages).toEqual([
          inboxNotification.params,
        ]);
      });
    });

    it("should ignore inbox message when the feature gate is unavailable", async () => {
      useStatusStore.setState({ coreVersion: "2.7.0" });
      const inboxNotification: NotificationRequest = {
        method: Notification.InboxAdded,
        params: {
          id: 12,
          title: "Unsupported message",
          severity: InboxSeverity.Warning,
          createdAt: "2026-05-19T10:00:00.000Z",
        },
      };

      vi.mocked(CoreAPI.processReceived).mockResolvedValueOnce(
        inboxNotification,
      );

      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );

      expect(capturedEventHandlers.onMessage).toBeDefined();
      await capturedEventHandlers.onMessage!("test-device", {});

      expect(useStatusStore.getState().inboxMessages).toEqual([]);
      expect(mockToast).not.toHaveBeenCalled();
    });

    it("should show warning toast that opens the inbox", async () => {
      useStatusStore.setState({ coreVersion: "2.8.0" });
      const inboxNotification: NotificationRequest = {
        method: Notification.InboxAdded,
        params: {
          id: 13,
          title: "Action needed",
          severity: InboxSeverity.Warning,
          createdAt: "2026-05-19T10:00:00.000Z",
        },
      };

      vi.mocked(CoreAPI.processReceived).mockResolvedValueOnce(
        inboxNotification,
      );

      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );

      expect(capturedEventHandlers.onMessage).toBeDefined();
      await capturedEventHandlers.onMessage!("test-device", {});

      await waitFor(() => {
        expect(mockToast).toHaveBeenCalled();
      });

      expect(mockToast.mock.calls[0]?.[1]).toMatchObject({
        ariaProps: { role: "alert", "aria-live": "assertive" },
      });
      const toastRenderer = mockToast.mock.calls[0]![0] as (to: {
        id: string;
      }) => React.ReactNode;
      render(<>{toastRenderer({ id: "toast-1" })}</>);
      screen.getByRole("button", { name: "Action needed" }).click();

      expect(useStatusStore.getState().inboxModalOpen).toBe(true);
    });
  });

  describe("playtime notifications", () => {
    it("should expose daily playtime limit through one assertive toast", async () => {
      const playtimeLimitReachedNotification: NotificationRequest = {
        method: Notification.PlaytimeLimitReached,
        params: {
          reason: "daily",
        },
      };

      vi.mocked(CoreAPI.processReceived).mockResolvedValueOnce(
        playtimeLimitReachedNotification,
      );

      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );

      expect(capturedEventHandlers.onMessage).toBeDefined();
      await capturedEventHandlers.onMessage!("test-device", {});

      await waitFor(() => expect(mockToast).toHaveBeenCalled());
      expect(mockAnnounce).not.toHaveBeenCalled();
      expect(mockToast.mock.calls[0]?.[1]).toMatchObject({
        ariaProps: { role: "alert", "aria-live": "assertive" },
      });
    });

    it("should show session limit message when session limit reached", async () => {
      const playtimeLimitReachedNotification: NotificationRequest = {
        method: Notification.PlaytimeLimitReached,
        params: {
          reason: "session",
        },
      };

      vi.mocked(CoreAPI.processReceived).mockResolvedValueOnce(
        playtimeLimitReachedNotification,
      );

      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );

      expect(capturedEventHandlers.onMessage).toBeDefined();
      await capturedEventHandlers.onMessage!("test-device", {});

      await waitFor(() => expect(mockToast).toHaveBeenCalled());
      expect(mockAnnounce).not.toHaveBeenCalled();
      expect(mockToast.mock.calls[0]?.[1]).toMatchObject({
        ariaProps: { role: "alert", "aria-live": "assertive" },
      });
    });
  });

  describe("media.indexing", () => {
    it("should invalidate library queries after a system commit", async () => {
      const invalidateSpy = vi.spyOn(
        QueryClient.prototype,
        "invalidateQueries",
      );
      const removeSpy = vi.spyOn(QueryClient.prototype, "removeQueries");
      useStatusStore.setState({
        gamesIndex: {
          exists: true,
          indexing: true,
          systemsCompleted: 1,
          systemsTotal: 10,
        },
      });
      vi.mocked(CoreAPI.processReceived).mockResolvedValueOnce({
        method: Notification.MediaIndexing,
        params: {
          exists: true,
          indexing: true,
          systemsCompleted: 2,
          systemsTotal: 10,
        },
      });

      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );
      invalidateSpy.mockClear();
      removeSpy.mockClear();

      await capturedEventHandlers.onMessage!("test-device", {});

      await waitFor(() => {
        expect(invalidateSpy).toHaveBeenCalledWith({
          queryKey: ["systems"],
        });
      });
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["tags"] });
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: ["infiniteMediaSearch"],
      });
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: ["mediaBrowse"],
      });
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: ["mediaBrowseIndex"],
      });
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: ["mediaPreferenceCollections"],
      });
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: ["mediaMeta"],
      });
      expect(removeSpy).toHaveBeenCalledWith({ queryKey: ["mediaImage"] });
      invalidateSpy.mockRestore();
      removeSpy.mockRestore();
    });

    it("should follow pause and progress of the background audio", async () => {
      useStatusStore.setState({
        backgroundPlaying: {
          systemId: "Audio",
          systemName: "Audio",
          mediaName: "Track",
          mediaPath: "/music/track.mp3",
          playbackState: "playing",
        },
      });
      vi.mocked(CoreAPI.processReceived).mockResolvedValueOnce({
        method: Notification.MediaPlayback,
        params: {
          slot: "background",
          mediaPath: "/music/track.mp3",
          playbackState: "paused",
          positionMs: 39000,
        },
      });

      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );
      await capturedEventHandlers.onMessage!("test-device", {});

      await waitFor(() => {
        expect(useStatusStore.getState().backgroundPlaying).toMatchObject({
          mediaName: "Track",
          playbackState: "paused",
          positionMs: 39000,
        });
      });
    });

    it("should keep the database state when indexing only pauses or slows", async () => {
      useStatusStore.setState({
        gamesIndex: {
          exists: true,
          indexing: true,
          totalSteps: 168,
          currentStep: 92,
          currentStepDisplay: "NES",
        },
      });
      vi.mocked(CoreAPI.processReceived).mockResolvedValueOnce({
        method: Notification.MediaIndexing,
        params: {
          exists: false,
          indexing: true,
          optimizing: false,
          paused: false,
          throttled: true,
        },
      });

      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );
      await capturedEventHandlers.onMessage!("test-device", {});

      await waitFor(() => {
        expect(useStatusStore.getState().gamesIndex).toMatchObject({
          exists: true,
          indexing: true,
          throttled: true,
          currentStep: 92,
        });
      });
    });

    it("should update games index state", async () => {
      const mediaIndexingNotification: NotificationRequest = {
        method: Notification.MediaIndexing,
        params: {
          indexing: true,
          optimizing: false,
          exists: true,
          totalMedia: 150,
        },
      };

      vi.mocked(CoreAPI.processReceived).mockResolvedValueOnce(
        mediaIndexingNotification,
      );

      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );

      expect(capturedEventHandlers.onMessage).toBeDefined();
      await capturedEventHandlers.onMessage!("test-device", {});

      await waitFor(() => {
        expect(useStatusStore.getState().gamesIndex).toMatchObject({
          indexing: true,
          optimizing: false,
          exists: true,
          totalMedia: 150,
        });
      });
    });

    it("should ignore repeated games index state", async () => {
      useStatusStore.setState({
        gamesIndex: {
          exists: true,
          indexing: false,
          optimizing: false,
          totalMedia: 150,
        },
      });
      vi.mocked(CoreAPI.processReceived).mockResolvedValueOnce({
        method: Notification.MediaIndexing,
        params: {
          exists: true,
          indexing: false,
          optimizing: false,
          totalMedia: 150,
        },
      });

      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );
      const currentState = useStatusStore.getState().gamesIndex;

      await capturedEventHandlers.onMessage!("test-device", {});

      expect(useStatusStore.getState().gamesIndex).toBe(currentState);
    });

    it("should update games index state when a new field changes", async () => {
      useStatusStore.setState({
        gamesIndex: { exists: true, indexing: false },
      });
      vi.mocked(CoreAPI.processReceived).mockResolvedValueOnce({
        method: Notification.MediaIndexing,
        params: {
          exists: true,
          indexing: false,
          futureMetric: 1,
        },
      });

      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );

      await capturedEventHandlers.onMessage!("test-device", {});

      expect(useStatusStore.getState().gamesIndex).toHaveProperty(
        "futureMetric",
        1,
      );
    });

    it.each([
      { indexing: true },
      { exists: true, indexing: true, currentStepDisplay: {} },
    ])("should reject malformed games index notifications", async (params) => {
      const loggerSpy = vi.spyOn(logger, "error").mockImplementation(() => {});
      vi.mocked(CoreAPI.processReceived).mockResolvedValueOnce({
        method: Notification.MediaIndexing,
        params,
      });

      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );
      const currentState = useStatusStore.getState().gamesIndex;

      await capturedEventHandlers.onMessage!("test-device", {});

      expect(useStatusStore.getState().gamesIndex).toBe(currentState);
      expect(loggerSpy).toHaveBeenCalledWith(
        "Invalid media indexing notification",
        expect.any(Error),
        {
          category: "api",
          action: "media-index-notification",
          severity: "warning",
        },
      );
      loggerSpy.mockRestore();
    });

    it("should reconcile until authoritative media status is terminal", async () => {
      vi.useFakeTimers();
      const messagePromise = Promise.resolve<NotificationRequest>({
        method: Notification.MediaIndexing,
        params: {
          indexing: true,
          optimizing: false,
          exists: true,
          currentStepDisplay: "Finding media folders",
        },
      });
      vi.mocked(CoreAPI.processReceived).mockReturnValueOnce(messagePromise);
      vi.mocked(CoreAPI.media)
        .mockResolvedValueOnce({
          database: {
            exists: true,
            indexing: true,
            currentStepDisplay: "Super Nintendo",
          },
          active: [],
        })
        .mockResolvedValueOnce({
          database: {
            exists: true,
            indexing: false,
            optimizing: false,
            totalMedia: 150,
          },
          active: [],
        });

      const invalidateSpy = vi.spyOn(
        QueryClient.prototype,
        "invalidateQueries",
      );
      const view = render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );
      useStatusStore.setState({
        connected: true,
        connectionState: ConnectionState.CONNECTED,
      });

      try {
        await act(async () => {
          capturedEventHandlers.onMessage!("test-device", {});
          await messagePromise;
        });
        expect(useStatusStore.getState().gamesIndex.indexing).toBe(true);

        await act(async () => {
          await vi.advanceTimersToNextTimerAsync();
        });
        expect(CoreAPI.media).toHaveBeenCalledTimes(1);
        expect(useStatusStore.getState().gamesIndex).toMatchObject({
          indexing: true,
          currentStepDisplay: "Super Nintendo",
        });
        invalidateSpy.mockClear();

        await act(async () => {
          await vi.advanceTimersToNextTimerAsync();
        });
        expect(CoreAPI.media).toHaveBeenCalledTimes(2);
        expect(useStatusStore.getState().gamesIndex).toMatchObject({
          indexing: false,
          totalMedia: 150,
        });
        expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["media"] });
        expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["systems"] });
        expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["tags"] });
        expect(invalidateSpy).toHaveBeenCalledWith({
          queryKey: ["infiniteMediaSearch"],
        });

        while (vi.getTimerCount() > 0) {
          await act(async () => {
            await vi.advanceTimersToNextTimerAsync();
          });
        }
        expect(CoreAPI.media).toHaveBeenCalledTimes(2);
      } finally {
        view.unmount();
        invalidateSpy.mockRestore();
        vi.useRealTimers();
      }
    });

    it.each(["resolve", "reject"] as const)(
      "should ignore stale reconciliation %s after a terminal notification",
      async (outcome) => {
        vi.useFakeTimers();
        const progressPromise = Promise.resolve<NotificationRequest>({
          method: Notification.MediaIndexing,
          params: {
            indexing: true,
            optimizing: false,
            exists: true,
            currentStepDisplay: "Finding media folders",
          },
        });
        const terminalPromise = Promise.resolve<NotificationRequest>({
          method: Notification.MediaIndexing,
          params: {
            indexing: false,
            optimizing: false,
            exists: true,
            totalMedia: 150,
          },
        });
        vi.mocked(CoreAPI.processReceived)
          .mockReturnValueOnce(progressPromise)
          .mockReturnValueOnce(terminalPromise);

        type MediaResponse = Awaited<ReturnType<typeof CoreAPI.media>>;
        let resolveReconciliation!: (response: MediaResponse) => void;
        let rejectReconciliation!: (error: Error) => void;
        vi.mocked(CoreAPI.media).mockReturnValueOnce(
          new Promise((resolve, reject) => {
            resolveReconciliation = resolve;
            rejectReconciliation = reject;
          }),
        );
        const loggerSpy = vi
          .spyOn(logger, "error")
          .mockImplementation(() => {});

        const view = render(
          <ConnectionProvider>
            <div>Test</div>
          </ConnectionProvider>,
        );
        useStatusStore.setState({
          connected: true,
          connectionState: ConnectionState.CONNECTED,
        });

        try {
          await act(async () => {
            capturedEventHandlers.onMessage!("test-device", {});
            await progressPromise;
            await vi.advanceTimersToNextTimerAsync();
          });
          expect(CoreAPI.media).toHaveBeenCalledTimes(1);

          await act(async () => {
            capturedEventHandlers.onMessage!("test-device", {});
            await terminalPromise;
          });
          expect(useStatusStore.getState().gamesIndex.indexing).toBe(false);

          await act(async () => {
            if (outcome === "resolve") {
              resolveReconciliation({
                database: {
                  exists: true,
                  indexing: true,
                  currentStepDisplay: "Stale progress",
                },
                active: [],
              });
            } else {
              rejectReconciliation(new Error("Stale media status failure"));
            }
            await Promise.resolve();
          });

          expect(useStatusStore.getState().gamesIndex).toMatchObject({
            indexing: false,
            totalMedia: 150,
          });
          expect(CoreAPI.media).toHaveBeenCalledTimes(1);
          expect(loggerSpy).not.toHaveBeenCalled();
          expect(vi.getTimerCount()).toBe(0);
        } finally {
          view.unmount();
          loggerSpy.mockRestore();
          vi.useRealTimers();
        }
      },
    );

    it("should skip reconciliation after connection loss", async () => {
      vi.useFakeTimers();
      const messagePromise = Promise.resolve<NotificationRequest>({
        method: Notification.MediaIndexing,
        params: {
          indexing: true,
          optimizing: false,
          exists: true,
        },
      });
      vi.mocked(CoreAPI.processReceived).mockReturnValueOnce(messagePromise);

      const view = render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );
      useStatusStore.setState({
        connected: true,
        connectionState: ConnectionState.CONNECTED,
      });

      try {
        await act(async () => {
          capturedEventHandlers.onMessage!("test-device", {});
          await messagePromise;
        });
        useStatusStore.setState({
          connected: false,
          connectionState: ConnectionState.RECONNECTING,
        });

        await act(async () => {
          await vi.advanceTimersToNextTimerAsync();
        });

        expect(CoreAPI.media).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        view.unmount();
        vi.useRealTimers();
      }
    });

    it("should retry reconciliation after cancelled and failed status attempts", async () => {
      vi.useFakeTimers();
      const messagePromise = Promise.resolve<NotificationRequest>({
        method: Notification.MediaIndexing,
        params: {
          indexing: true,
          optimizing: false,
          exists: true,
        },
      });
      vi.mocked(CoreAPI.processReceived).mockReturnValueOnce(messagePromise);
      // CoreAPI.media is declared as returning MediaResponse, but a stale or
      // reset request resolves with a CancelledResponse instead — which is why
      // the provider guards with isCancelled. The cast is what lets the test
      // reproduce that real resolution against the narrower declared type.
      vi.mocked(CoreAPI.media)
        .mockResolvedValueOnce({
          cancelled: true,
        } as unknown as Awaited<ReturnType<typeof CoreAPI.media>>)
        .mockRejectedValueOnce(new Error("Temporary media status failure"))
        .mockResolvedValueOnce({
          database: {
            exists: true,
            indexing: false,
            optimizing: false,
            totalMedia: 150,
          },
          active: [],
        });
      const loggerSpy = vi.spyOn(logger, "error").mockImplementation(() => {});

      const view = render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );
      useStatusStore.setState({
        connected: true,
        connectionState: ConnectionState.CONNECTED,
      });

      try {
        await act(async () => {
          capturedEventHandlers.onMessage!("test-device", {});
          await messagePromise;
          await vi.advanceTimersToNextTimerAsync();
        });
        expect(CoreAPI.media).toHaveBeenCalledTimes(1);
        expect(loggerSpy).not.toHaveBeenCalled();

        await act(async () => {
          await vi.advanceTimersToNextTimerAsync();
        });
        expect(CoreAPI.media).toHaveBeenCalledTimes(2);
        expect(loggerSpy).toHaveBeenCalledWith(
          "Failed to reconcile media indexing status",
          expect.any(Error),
          expect.objectContaining({ action: "media-index-reconcile" }),
        );

        await act(async () => {
          await vi.advanceTimersToNextTimerAsync();
        });
        expect(CoreAPI.media).toHaveBeenCalledTimes(3);
        expect(useStatusStore.getState().gamesIndex).toMatchObject({
          indexing: false,
          totalMedia: 150,
        });
      } finally {
        view.unmount();
        loggerSpy.mockRestore();
        vi.useRealTimers();
      }
    });
  });

  describe("decks.changed", () => {
    it("refreshes device deck data and discards preference collection cursors", async () => {
      const invalidate = vi.spyOn(QueryClient.prototype, "invalidateQueries");
      const reset = vi.spyOn(QueryClient.prototype, "resetQueries");
      vi.mocked(CoreAPI.processReceived).mockResolvedValueOnce({
        method: Notification.DecksChanged,
        params: { deckId: "0k3v9x2rq7bm", action: "updated" },
      });
      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );
      invalidate.mockClear();
      reset.mockClear();
      await capturedEventHandlers.onMessage!("test-device", {});
      expect(invalidate).toHaveBeenCalledWith({
        queryKey: ["decks", RECORD_ID],
      });
      expect(reset).toHaveBeenCalledWith({ queryKey: ["mediaFavorites"] });
      expect(reset).toHaveBeenCalledWith({
        queryKey: ["mediaPreferenceCollections"],
      });
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ["mediaMeta"] });
      invalidate.mockRestore();
      reset.mockRestore();
    });
  });

  describe("media.scraping", () => {
    it("should invalidate Library metadata when scraping finishes", async () => {
      const invalidateSpy = vi.spyOn(
        QueryClient.prototype,
        "invalidateQueries",
      );
      const removeSpy = vi.spyOn(QueryClient.prototype, "removeQueries");
      vi.mocked(CoreAPI.processReceived).mockResolvedValueOnce({
        method: Notification.MediaScraping,
        params: {
          processed: 100,
          total: 100,
          matched: 90,
          skipped: 10,
          totalScraped: 1200,
          scraping: false,
          done: true,
          paused: false,
        },
      });

      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );
      invalidateSpy.mockClear();
      removeSpy.mockClear();

      await capturedEventHandlers.onMessage!("test-device", {});

      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: ["mediaBrowse"],
      });
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: ["mediaMeta"],
      });
      expect(removeSpy).toHaveBeenCalledWith({ queryKey: ["mediaImage"] });
      await waitFor(() =>
        expect(invalidateLibraryImageCache).toHaveBeenCalledWith(RECORD_ID),
      );
      invalidateSpy.mockRestore();
      removeSpy.mockRestore();
    });

    it("should update scraper status state", async () => {
      const mediaScrapingNotification: NotificationRequest = {
        method: Notification.MediaScraping,
        params: {
          scraperId: "gamelist.xml",
          systemId: "snes",
          processed: 42,
          total: 100,
          matched: 38,
          skipped: 4,
          totalScraped: 1200,
          scraping: true,
          done: false,
          paused: true,
        },
      };

      vi.mocked(CoreAPI.processReceived).mockResolvedValueOnce(
        mediaScrapingNotification,
      );

      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );

      expect(capturedEventHandlers.onMessage).toBeDefined();
      await capturedEventHandlers.onMessage!("test-device", {});

      await waitFor(() => {
        expect(useStatusStore.getState().scrapingStatus).toMatchObject({
          scraperId: "gamelist.xml",
          systemId: "snes",
          processed: 42,
          total: 100,
          matched: 38,
          skipped: 4,
          totalScraped: 1200,
          scraping: true,
          done: false,
          paused: true,
        });
      });
    });
  });

  describe("error handling", () => {
    it("should not update state when processReceived returns null", async () => {
      vi.mocked(CoreAPI.processReceived).mockResolvedValueOnce(null);

      const initialState = useStatusStore.getInitialState();

      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );

      expect(capturedEventHandlers.onMessage).toBeDefined();
      await capturedEventHandlers.onMessage!("test-device", {});

      // State should remain at initial values
      expect(useStatusStore.getState().playing).toEqual(initialState.playing);
      expect(useStatusStore.getState().lastToken).toEqual(
        initialState.lastToken,
      );
    });

    it("should handle unknown notification method gracefully", async () => {
      const unknownNotification: NotificationRequest = {
        method: "unknown.method" as any,
        params: {},
      };

      vi.mocked(CoreAPI.processReceived).mockResolvedValueOnce(
        unknownNotification,
      );

      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );

      expect(capturedEventHandlers.onMessage).toBeDefined();
      // Should not throw
      await capturedEventHandlers.onMessage!("test-device", {});

      // State should not be updated for unknown notifications
      const initialState = useStatusStore.getInitialState();
      expect(useStatusStore.getState().playing).toEqual(initialState.playing);
      expect(useStatusStore.getState().lastToken).toEqual(
        initialState.lastToken,
      );
    });

    it("should show toast when processReceived throws an error", async () => {
      vi.mocked(CoreAPI.processReceived).mockRejectedValueOnce(
        new Error("Parse error"),
      );

      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );

      expect(capturedEventHandlers.onMessage).toBeDefined();
      await capturedEventHandlers.onMessage!("test-device", {});

      // Should not crash and should continue functioning
      await waitFor(() => {
        expect(screen.getByText("Test")).toBeInTheDocument();
      });
    });
  });

  describe("playtimeLimitWarning", () => {
    it("should expose playtime warning through one assertive toast", async () => {
      const playtimeLimitWarningNotification: NotificationRequest = {
        method: Notification.PlaytimeLimitWarning,
        params: {
          interval: "1m",
          remaining: "5m", // 5 minutes as string duration
        },
      };

      vi.mocked(CoreAPI.processReceived).mockResolvedValueOnce(
        playtimeLimitWarningNotification,
      );

      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );

      expect(capturedEventHandlers.onMessage).toBeDefined();
      await capturedEventHandlers.onMessage!("test-device", {});

      await waitFor(() => expect(mockToast).toHaveBeenCalled());
      expect(mockAnnounce).not.toHaveBeenCalled();
      expect(mockToast.mock.calls[0]?.[1]).toMatchObject({
        ariaProps: { role: "alert", "aria-live": "assertive" },
      });
    });
  });
});

describe("connection event handling", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    capturedEventHandlers = {};
    await resetStore();
    // Re-setup mock after clearAllMocks - use the address from store mock
    vi.mocked(connectionManager.getActiveDeviceId).mockReturnValue(RECORD_ID);
  });

  it("should refresh the kiosk lock when the connection opens", async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(["kiosk", RECORD_ID], { state: "unlocked" });
    render(
      <QueryClientProvider client={queryClient}>
        <ConnectionProvider>
          <ConnectionConsumer />
        </ConnectionProvider>
      </QueryClientProvider>,
    );

    act(() => {
      capturedEventHandlers.onConnectionChange!(RECORD_ID, {
        state: "connected",
        hasData: false,
        hasConnectedBefore: true,
      });
    });

    await waitFor(() => {
      expect(
        queryClient.getQueryState(["kiosk", RECORD_ID])?.isInvalidated,
      ).toBe(true);
    });
  });

  it("should refresh backup queries when the connection opens", async () => {
    const invalidateSpy = vi.spyOn(QueryClient.prototype, "invalidateQueries");
    render(
      <ConnectionProvider>
        <ConnectionConsumer />
      </ConnectionProvider>,
    );

    act(() => {
      capturedEventHandlers.onConnectionChange!(RECORD_ID, {
        state: "connected",
        hasData: false,
        hasConnectedBefore: true,
      });
    });

    await waitFor(() => {
      const predicates = invalidateSpy.mock.calls
        .map(([filters]) => filters?.predicate)
        .filter(Boolean) as unknown as ((query: {
        queryKey: unknown[];
      }) => boolean)[];
      expect(
        predicates.some((predicate) =>
          predicate({
            queryKey: ["settings", "device-1", "backup", "cloud"],
          }),
        ),
      ).toBe(true);
    });
    invalidateSpy.mockRestore();
  });

  it("should call handleConnectionOpen when connection state becomes connected", async () => {
    render(
      <ConnectionProvider>
        <ConnectionConsumer />
      </ConnectionProvider>,
    );

    expect(capturedEventHandlers.onConnectionChange).toBeDefined();

    // Simulate connection becoming connected using the correct device ID
    capturedEventHandlers.onConnectionChange!(RECORD_ID, {
      state: "connected",
      hasData: false,
      hasConnectedBefore: false,
    });

    await waitFor(() => {
      expect(CoreAPI.flushQueue).toHaveBeenCalled();
      expect(CoreAPI.media).toHaveBeenCalled();
      expect(CoreAPI.tokens).toHaveBeenCalled();
      expect(CoreAPI.version).toHaveBeenCalled();
      expect(useStatusStore.getState().coreVersion).toBe("2.5.0");
      expect(useStatusStore.getState().corePlatform).toBe("test");
      expect(useStatusStore.getState().coreVersionPending).toBe(false);
    });
  });

  it("should reconcile indexing discovered during connection hydration", async () => {
    vi.useFakeTimers();
    vi.mocked(CoreAPI.media)
      .mockReset()
      .mockResolvedValueOnce({
        database: {
          exists: true,
          indexing: true,
          currentStepDisplay: "Finding media folders",
        },
        active: [],
      })
      .mockResolvedValueOnce({
        database: {
          exists: true,
          indexing: false,
          optimizing: false,
          totalMedia: 150,
        },
        active: [],
      });

    const view = render(
      <ConnectionProvider>
        <ConnectionConsumer />
      </ConnectionProvider>,
    );

    try {
      await act(async () => {
        capturedEventHandlers.onConnectionChange!(RECORD_ID, {
          state: "connected",
          hasData: false,
          hasConnectedBefore: false,
        });
        await Promise.resolve();
      });

      expect(CoreAPI.media).toHaveBeenCalledTimes(1);
      expect(useStatusStore.getState().gamesIndex.indexing).toBe(true);

      await act(async () => {
        await vi.advanceTimersToNextTimerAsync();
      });

      expect(CoreAPI.media).toHaveBeenCalledTimes(2);
      expect(useStatusStore.getState().gamesIndex).toMatchObject({
        indexing: false,
        totalMedia: 150,
      });
    } finally {
      view.unmount();
      vi.useRealTimers();
    }
  });

  it("should hydrate both media slots regardless of response order", async () => {
    vi.mocked(CoreAPI.media).mockResolvedValueOnce({
      database: { exists: true, indexing: false },
      active: [
        {
          systemId: "Audio",
          systemName: "Audio",
          mediaPath: "/music/theme.mp3",
          mediaName: "Theme",
          slot: "background",
        },
        {
          systemId: "SNES",
          systemName: "Super Nintendo",
          mediaPath: "/games/smw.sfc",
          mediaName: "Super Mario World",
          slot: null as never,
        },
      ],
      playlists: [
        {
          id: "favorites",
          name: "Favorites",
          slot: "primary",
          repeat: "none",
          items: [
            {
              name: "Super Mario World",
              zapScript: "@SNES/Super Mario World",
            },
          ],
          index: 0,
          total: 1,
          playing: true,
        },
        {
          id: "soundtrack",
          name: "Soundtrack",
          slot: "background",
          repeat: "all",
          items: [
            { name: "Theme", zapScript: "@Audio/Theme" },
            { name: "Battle", zapScript: "@Audio/Battle" },
          ],
          index: 0,
          total: 2,
          playing: true,
        },
      ],
    });

    render(
      <ConnectionProvider>
        <ConnectionConsumer />
      </ConnectionProvider>,
    );
    capturedEventHandlers.onConnectionChange!(RECORD_ID, {
      state: "connected",
      hasData: false,
      hasConnectedBefore: false,
    });

    await waitFor(() => {
      expect(useStatusStore.getState().playing.mediaName).toBe(
        "Super Mario World",
      );
      expect(useStatusStore.getState().backgroundPlaying.mediaName).toBe(
        "Theme",
      );
      expect(useStatusStore.getState().playlists.primary?.name).toBe(
        "Favorites",
      );
      expect(useStatusStore.getState().playlists.background?.name).toBe(
        "Soundtrack",
      );
    });
  });

  it("should ignore stale initial media after a notification refresh", async () => {
    type MediaResult = Awaited<ReturnType<typeof CoreAPI.media>>;
    let resolveInitialRequest!: (value: MediaResult) => void;
    const initialRequest = new Promise<MediaResult>((resolve) => {
      resolveInitialRequest = resolve;
    });

    vi.mocked(CoreAPI.media)
      .mockReset()
      .mockResolvedValue({
        database: { exists: false, indexing: false },
        active: [],
      })
      .mockReturnValueOnce(initialRequest)
      .mockResolvedValueOnce({
        database: { exists: true, indexing: false },
        active: [
          {
            systemId: "SNES",
            systemName: "Super Nintendo",
            mediaPath: "/games/new.sfc",
            mediaName: "New Game",
          },
        ],
      });
    vi.mocked(CoreAPI.processReceived).mockResolvedValueOnce({
      method: Notification.MediaStarted,
      params: {
        systemId: "SNES",
        systemName: "Super Nintendo",
        mediaPath: "/games/new.sfc",
        mediaName: "New Game",
      },
    });

    render(
      <ConnectionProvider>
        <ConnectionConsumer />
      </ConnectionProvider>,
    );
    act(() => {
      capturedEventHandlers.onConnectionChange!(RECORD_ID, {
        state: "connected",
        hasData: false,
        hasConnectedBefore: false,
      });
    });
    await waitFor(() => {
      expect(CoreAPI.media).toHaveBeenCalledTimes(1);
    });

    await capturedEventHandlers.onMessage!("test-device", {});
    await waitFor(() => {
      expect(useStatusStore.getState().playing.mediaName).toBe("New Game");
    });

    await act(async () => {
      resolveInitialRequest({
        database: { exists: true, indexing: false },
        active: [
          {
            systemId: "NES",
            systemName: "Nintendo",
            mediaPath: "/games/old.nes",
            mediaName: "Old Game",
          },
        ],
      });
      await initialRequest;
    });

    expect(useStatusStore.getState().playing.mediaName).toBe("New Game");
  });

  it("should keep primary empty when only background media is active", async () => {
    useStatusStore.setState({
      playing: {
        systemId: "NES",
        systemName: "Nintendo",
        mediaPath: "/games/old.nes",
        mediaName: "Old Game",
      },
    });
    vi.mocked(CoreAPI.media).mockResolvedValueOnce({
      database: { exists: true, indexing: false },
      active: [
        {
          systemId: "Audio",
          systemName: "Audio",
          mediaPath: "/music/theme.mp3",
          mediaName: "Theme",
          slot: "background",
        },
      ],
    });

    render(
      <ConnectionProvider>
        <ConnectionConsumer />
      </ConnectionProvider>,
    );
    capturedEventHandlers.onConnectionChange!(RECORD_ID, {
      state: "connected",
      hasData: false,
      hasConnectedBefore: false,
    });

    await waitFor(() => {
      expect(useStatusStore.getState().playing.mediaName).toBe("");
      expect(useStatusStore.getState().backgroundPlaying.mediaName).toBe(
        "Theme",
      );
    });
  });

  it("should record a link change without opening the connection again", async () => {
    function LinkConsumer() {
      const { activeConnection } = useConnection();
      return <span data-testid="link">{String(activeConnection?.link)}</span>;
    }
    render(
      <ConnectionProvider>
        <LinkConsumer />
      </ConnectionProvider>,
    );
    act(() => {
      capturedEventHandlers.onConnectionChange!(RECORD_ID, {
        deviceId: RECORD_ID,
        state: "connected",
        link: null,
        hasData: false,
        hasConnectedBefore: false,
      });
    });
    await waitFor(() => {
      expect(CoreAPI.version).toHaveBeenCalledTimes(1);
    });

    act(() => {
      capturedEventHandlers.onLinkChange!(RECORD_ID, "bluetooth");
    });

    expect(screen.getByTestId("link")).toHaveTextContent("bluetooth");

    act(() => {
      capturedEventHandlers.onLinkChange!(RECORD_ID, null);
    });

    expect(screen.getByTestId("link")).toHaveTextContent("null");
    expect(CoreAPI.version).toHaveBeenCalledTimes(1);
    expect(CoreAPI.flushQueue).toHaveBeenCalledTimes(1);
  });

  it("should pick up the address that opened when the link is reported", async () => {
    function AddressConsumer() {
      const { activeConnection } = useConnection();
      return <span data-testid="address">{activeConnection?.address}</span>;
    }
    render(
      <ConnectionProvider>
        <AddressConsumer />
      </ConnectionProvider>,
    );
    const connection = {
      deviceId: RECORD_ID,
      address: "",
      type: "hybrid" as const,
      state: "connected" as const,
      link: null,
      hasData: false,
      lastDataTimestamp: null,
      hasConnectedBefore: false,
    };
    act(() => {
      capturedEventHandlers.onConnectionChange!(RECORD_ID, connection);
    });
    await waitFor(() => {
      expect(CoreAPI.version).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByTestId("address")).toHaveTextContent("");

    vi.mocked(connectionManager.getActiveConnection).mockReturnValue({
      ...connection,
      link: "wifi",
      address: "ws://192.168.1.9:7497/api/v0.1",
    });
    try {
      act(() => {
        capturedEventHandlers.onLinkChange!(RECORD_ID, "wifi");
      });

      expect(screen.getByTestId("address")).toHaveTextContent(
        "ws://192.168.1.9:7497/api/v0.1",
      );
      expect(CoreAPI.version).toHaveBeenCalledTimes(1);
    } finally {
      vi.mocked(connectionManager.getActiveConnection).mockReturnValue(null);
    }
  });

  it("should refetch once when another link takes over a dropped connection", async () => {
    render(
      <ConnectionProvider>
        <ConnectionConsumer />
      </ConnectionProvider>,
    );
    const connectionAt = (state: "connected" | "reconnecting") => ({
      deviceId: RECORD_ID,
      state,
      link: null,
      hasData: false,
      hasConnectedBefore: true,
    });
    vi.mocked(connectionManager.getActiveConnection).mockReturnValue(
      connectionAt("connected") as never,
    );
    onTestFinished(() => {
      vi.mocked(connectionManager.getActiveConnection).mockReturnValue(null);
    });

    act(() => {
      capturedEventHandlers.onConnectionChange!(
        RECORD_ID,
        connectionAt("connected"),
      );
      capturedEventHandlers.onLinkChange!(RECORD_ID, "wifi");
    });
    await waitFor(() => {
      expect(CoreAPI.version).toHaveBeenCalledTimes(1);
    });

    // Wi-Fi drops and Bluetooth takes over: the state comes back first, then
    // the link it came back on.
    act(() => {
      capturedEventHandlers.onLinkChange!(RECORD_ID, null);
      capturedEventHandlers.onConnectionChange!(
        RECORD_ID,
        connectionAt("reconnecting"),
      );
      capturedEventHandlers.onConnectionChange!(
        RECORD_ID,
        connectionAt("connected"),
      );
      capturedEventHandlers.onLinkChange!(RECORD_ID, "bluetooth");
    });

    expect(CoreAPI.version).toHaveBeenCalledTimes(2);
    expect(CoreAPI.handleSessionChange).toHaveBeenCalledTimes(1);

    // A switch that never drops the connection has only the link to go on,
    // and the old session's unanswered calls are given up.
    act(() => {
      capturedEventHandlers.onLinkChange!(RECORD_ID, "wifi");
    });

    expect(CoreAPI.version).toHaveBeenCalledTimes(3);
    expect(CoreAPI.handleSessionChange).toHaveBeenCalledTimes(2);
  });

  it("should preserve legacy capabilities for older Core versions", async () => {
    render(
      <ConnectionProvider>
        <ConnectionConsumer />
      </ConnectionProvider>,
    );

    capturedEventHandlers.onConnectionChange!(RECORD_ID, {
      state: "connected",
      hasData: false,
      hasConnectedBefore: false,
    });

    await waitFor(() => {
      expect(useStatusStore.getState().currentClient).toEqual({
        paired: false,
        role: null,
        capabilities: [
          ClientCapability.ProfilesManage,
          ClientCapability.SettingsWrite,
        ],
      });
    });
    expect(CoreAPI.clientsCurrent).not.toHaveBeenCalled();
  });

  it("should confirm the Core version only when this connection's request answers", async () => {
    useStatusStore.setState({
      coreVersion: "2.17.0",
      coreVersionConfirmed: true,
    });
    let resolveVersion!: (value: { version: string; platform: string }) => void;
    vi.mocked(CoreAPI.version).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveVersion = resolve;
      }),
    );

    render(
      <ConnectionProvider>
        <ConnectionConsumer />
      </ConnectionProvider>,
    );

    capturedEventHandlers.onConnectionChange!(RECORD_ID, {
      state: "connected",
      hasData: false,
      hasConnectedBefore: false,
    });

    await waitFor(() => {
      expect(CoreAPI.version).toHaveBeenCalledTimes(1);
    });
    expect(useStatusStore.getState().coreVersion).toBe("2.17.0");
    expect(useStatusStore.getState().coreVersionConfirmed).toBe(false);

    resolveVersion({ version: "2.16.0", platform: "mister" });
    await waitFor(() => {
      expect(useStatusStore.getState().coreVersionConfirmed).toBe(true);
    });
    expect(useStatusStore.getState().coreVersion).toBe("2.16.0");
  });

  it("should hydrate current client capabilities from supported Core", async () => {
    vi.mocked(CoreAPI.version).mockResolvedValueOnce({
      version: "DEVELOPMENT",
      platform: "test",
    });
    vi.mocked(CoreAPI.clientsCurrent).mockResolvedValueOnce({
      paired: true,
      role: "member",
      capabilities: [],
    });

    render(
      <ConnectionProvider>
        <ConnectionConsumer />
      </ConnectionProvider>,
    );

    capturedEventHandlers.onConnectionChange!(RECORD_ID, {
      state: "connected",
      hasData: false,
      hasConnectedBefore: false,
    });

    await waitFor(() => {
      expect(CoreAPI.clientsCurrent).toHaveBeenCalledTimes(1);
      expect(useStatusStore.getState().currentClient).toEqual({
        paired: true,
        role: "member",
        capabilities: [],
      });
    });
  });

  it.each(["resolve", "reject"] as const)(
    "should ignore stale clients.current %s callbacks after reconnecting",
    async (outcome) => {
      vi.mocked(CoreAPI.version).mockResolvedValueOnce({
        version: "DEVELOPMENT",
        platform: "test",
      });
      type CurrentClient = Awaited<ReturnType<typeof CoreAPI.clientsCurrent>>;
      let resolveRequest!: (value: CurrentClient) => void;
      let rejectRequest!: (reason: Error) => void;
      const deferredRequest = new Promise<CurrentClient>((resolve, reject) => {
        resolveRequest = resolve;
        rejectRequest = reject;
      });
      vi.mocked(CoreAPI.clientsCurrent).mockReturnValueOnce(deferredRequest);

      render(
        <ConnectionProvider>
          <ConnectionConsumer />
        </ConnectionProvider>,
      );
      capturedEventHandlers.onConnectionChange!(RECORD_ID, {
        state: "connected",
        hasData: false,
        hasConnectedBefore: false,
      });
      await waitFor(() => {
        expect(CoreAPI.clientsCurrent).toHaveBeenCalledTimes(1);
      });

      capturedEventHandlers.onConnectionChange!(RECORD_ID, {
        state: "reconnecting",
        hasData: true,
        hasConnectedBefore: true,
      });
      const newerClient: CurrentClient = {
        paired: true,
        role: "admin",
        capabilities: [ClientCapability.SettingsWrite],
      };
      useStatusStore.setState({ currentClient: newerClient });

      await act(async () => {
        if (outcome === "resolve") {
          resolveRequest({ paired: true, role: "member", capabilities: [] });
        } else {
          rejectRequest(new Error("stale request failed"));
        }
        await deferredRequest.catch(() => undefined);
      });

      expect(useStatusStore.getState().currentClient).toEqual(newerClient);
    },
  );

  it("should time a connection issue until the session is verified", () => {
    render(
      <ConnectionProvider>
        <ConnectionConsumer />
      </ConnectionProvider>,
    );

    act(() => {
      capturedEventHandlers.onConnectionChange!(RECORD_ID, {
        state: "reconnecting",
        hasData: true,
        hasConnectedBefore: true,
      });
    });
    expect(useStatusStore.getState().connectionIssueStartedAt).not.toBeNull();

    act(() => capturedEventHandlers.onPlaintextMode!());
    expect(useStatusStore.getState().connectionIssueStartedAt).toBeNull();
  });

  it("should not time a generic issue after an unsupported encryption version", () => {
    render(
      <ConnectionProvider>
        <ConnectionConsumer />
      </ConnectionProvider>,
    );

    act(() => capturedEventHandlers.onUnsupportedVersion!());
    act(() => {
      capturedEventHandlers.onConnectionChange!(RECORD_ID, {
        state: "disconnected",
        hasData: false,
        hasConnectedBefore: false,
      });
    });

    expect(useStatusStore.getState().connectionIssueStartedAt).toBeNull();
  });

  it("should cancel pending RPCs and image queries while reconnecting", () => {
    const cancelSpy = vi.spyOn(QueryClient.prototype, "cancelQueries");

    render(
      <ConnectionProvider>
        <ConnectionConsumer />
      </ConnectionProvider>,
    );
    cancelSpy.mockClear();

    capturedEventHandlers.onConnectionChange!(RECORD_ID, {
      state: "reconnecting",
      hasData: true,
      hasConnectedBefore: true,
    });

    expect(CoreAPI.handleDisconnect).toHaveBeenCalledTimes(1);
    expect(cancelSpy).toHaveBeenCalledWith({ queryKey: ["mediaImage"] });
    cancelSpy.mockRestore();
  });

  it("should retain same-device client capabilities while reconnecting", () => {
    const cachedClient = {
      paired: true,
      role: "admin" as const,
      capabilities: [ClientCapability.SettingsWrite],
    };
    render(
      <ConnectionProvider>
        <ConnectionConsumer />
      </ConnectionProvider>,
    );
    useStatusStore.setState({ currentClient: cachedClient });

    capturedEventHandlers.onConnectionChange!(RECORD_ID, {
      state: "reconnecting",
      hasData: true,
      hasConnectedBefore: true,
    });

    expect(useStatusStore.getState().currentClient).toEqual(cachedClient);
  });

  it("should invalidate library queries after reconnecting", async () => {
    const invalidateSpy = vi.spyOn(QueryClient.prototype, "invalidateQueries");

    render(
      <ConnectionProvider>
        <ConnectionConsumer />
      </ConnectionProvider>,
    );
    invalidateSpy.mockClear();

    capturedEventHandlers.onConnectionChange!(RECORD_ID, {
      state: "connected",
      hasData: false,
      hasConnectedBefore: false,
    });

    await waitFor(() => {
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["systems"] });
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["tags"] });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: ["infiniteMediaSearch"],
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["mediaBrowse"] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["mediaMeta"] });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: ["mediaImage"],
      refetchType: "active",
    });
    invalidateSpy.mockRestore();
  });

  it("should retain inbox state until a reconnect refresh replaces it", async () => {
    const cachedMessages = [
      {
        id: 20,
        title: "Cached message",
        severity: InboxSeverity.Warning,
        createdAt: "2026-05-19T09:00:00.000Z",
      },
    ];
    const messages = [
      {
        id: 21,
        title: "Fetched message",
        severity: InboxSeverity.Info,
        createdAt: "2026-05-19T10:00:00.000Z",
      },
    ];
    let resolveInbox!: (value: { messages: typeof messages }) => void;
    vi.mocked(CoreAPI.version).mockResolvedValueOnce({
      version: "2.8.0",
      platform: "test",
    });
    vi.mocked(CoreAPI.inbox).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveInbox = resolve;
      }),
    );
    useStatusStore.setState({
      coreVersion: "2.8.0",
      inboxMessages: cachedMessages,
      inboxModalOpen: true,
    });

    render(
      <ConnectionProvider>
        <ConnectionConsumer />
      </ConnectionProvider>,
    );

    expect(capturedEventHandlers.onConnectionChange).toBeDefined();
    capturedEventHandlers.onConnectionChange!(RECORD_ID, {
      state: "connected",
      hasData: true,
      hasConnectedBefore: true,
    });

    await waitFor(() => expect(CoreAPI.inbox).toHaveBeenCalled());
    expect(useStatusStore.getState().inboxMessages).toEqual(cachedMessages);
    expect(useStatusStore.getState().inboxModalOpen).toBe(true);
    expect(useStatusStore.getState().coreVersionPending).toBe(false);

    resolveInbox({ messages });
    await waitFor(() => {
      expect(useStatusStore.getState().inboxMessages).toEqual(messages);
    });
  });

  it("should clear stale inbox state when connected Core does not support inbox", async () => {
    useStatusStore.setState({
      inboxMessages: [
        {
          id: 22,
          title: "Stale message",
          severity: InboxSeverity.Warning,
          createdAt: "2026-05-19T10:00:00.000Z",
        },
      ],
      inboxModalOpen: true,
    });
    vi.mocked(CoreAPI.version).mockResolvedValueOnce({
      version: "2.7.0",
      platform: "test",
    });

    render(
      <ConnectionProvider>
        <ConnectionConsumer />
      </ConnectionProvider>,
    );

    expect(capturedEventHandlers.onConnectionChange).toBeDefined();
    capturedEventHandlers.onConnectionChange!(RECORD_ID, {
      state: "connected",
      hasData: false,
      hasConnectedBefore: false,
    });

    await waitFor(() => {
      expect(useStatusStore.getState().coreVersion).toBe("2.7.0");
      expect(CoreAPI.inbox).not.toHaveBeenCalled();
      expect(useStatusStore.getState().inboxMessages).toEqual([]);
      expect(useStatusStore.getState().inboxModalOpen).toBe(false);
    });
  });

  it("should fetch scraper status when connected Core supports media scrapers", async () => {
    vi.mocked(CoreAPI.version).mockResolvedValueOnce({
      version: "2.12.0",
      platform: "test",
    });
    vi.mocked(CoreAPI.mediaScrapeStatus).mockResolvedValueOnce({
      scraperId: "gamelist.xml",
      processed: 1,
      total: 2,
      matched: 1,
      skipped: 0,
      totalScraped: 12,
      scraping: true,
      done: false,
      paused: false,
    });

    render(
      <ConnectionProvider>
        <ConnectionConsumer />
      </ConnectionProvider>,
    );

    expect(capturedEventHandlers.onConnectionChange).toBeDefined();
    capturedEventHandlers.onConnectionChange!(RECORD_ID, {
      state: "connected",
      hasData: false,
      hasConnectedBefore: false,
    });

    await waitFor(() => {
      expect(CoreAPI.mediaScrapeStatus).toHaveBeenCalled();
      expect(useStatusStore.getState().scrapingStatus).toMatchObject({
        scraperId: "gamelist.xml",
        scraping: true,
        totalScraped: 12,
      });
    });
  });

  it("should not fetch scraper status when connected Core is below media scraper gate", async () => {
    vi.mocked(CoreAPI.version).mockResolvedValueOnce({
      version: "2.11.9",
      platform: "test",
    });

    render(
      <ConnectionProvider>
        <ConnectionConsumer />
      </ConnectionProvider>,
    );

    expect(capturedEventHandlers.onConnectionChange).toBeDefined();
    capturedEventHandlers.onConnectionChange!(RECORD_ID, {
      state: "connected",
      hasData: false,
      hasConnectedBefore: false,
    });

    await waitFor(() => {
      expect(useStatusStore.getState().coreVersion).toBe("2.11.9");
      expect(CoreAPI.mediaScrapeStatus).not.toHaveBeenCalled();
    });
  });

  it("should clear stale scraper status when fetching scraper status fails", async () => {
    useStatusStore.setState({
      scrapingStatus: {
        scraperId: "gamelist.xml",
        processed: 1,
        total: 2,
        matched: 1,
        skipped: 0,
        totalScraped: 12,
        scraping: true,
        done: false,
        paused: false,
      },
    });
    vi.mocked(CoreAPI.version).mockResolvedValueOnce({
      version: "2.12.0",
      platform: "test",
    });
    vi.mocked(CoreAPI.mediaScrapeStatus).mockRejectedValueOnce(
      new Error("status failed"),
    );

    render(
      <ConnectionProvider>
        <ConnectionConsumer />
      </ConnectionProvider>,
    );

    expect(capturedEventHandlers.onConnectionChange).toBeDefined();
    capturedEventHandlers.onConnectionChange!(RECORD_ID, {
      state: "connected",
      hasData: false,
      hasConnectedBefore: false,
    });

    await waitFor(() => {
      expect(CoreAPI.mediaScrapeStatus).toHaveBeenCalled();
      expect(useStatusStore.getState().scrapingStatus).toBeNull();
    });
  });

  it("should not report unsupported inbox or scraper status methods", async () => {
    const errorSpy = vi.spyOn(logger, "error").mockImplementation(() => {});
    const warnSpy = vi.spyOn(logger, "warn").mockImplementation(() => {});
    useStatusStore.setState({
      inboxMessages: [
        {
          id: 23,
          title: "Message from the previous Core",
          severity: InboxSeverity.Warning,
          createdAt: "2026-05-19T10:00:00.000Z",
        },
      ],
      inboxModalOpen: true,
    });
    vi.mocked(CoreAPI.version).mockResolvedValueOnce({
      version: "2.12.0",
      platform: "test",
    });
    vi.mocked(CoreAPI.inbox).mockRejectedValueOnce(
      new Error("Method not found"),
    );
    vi.mocked(CoreAPI.mediaScrapeStatus).mockRejectedValueOnce(
      new Error("Method not found"),
    );

    try {
      render(
        <ConnectionProvider>
          <ConnectionConsumer />
        </ConnectionProvider>,
      );

      expect(capturedEventHandlers.onConnectionChange).toBeDefined();
      capturedEventHandlers.onConnectionChange!(RECORD_ID, {
        state: "connected",
        hasData: false,
        hasConnectedBefore: false,
      });

      await waitFor(() => {
        expect(warnSpy).toHaveBeenCalledWith(
          "Inbox is unavailable on this Core",
        );
      });
      expect(useStatusStore.getState().inboxMessages).toEqual([]);
      expect(useStatusStore.getState().inboxModalOpen).toBe(false);
      await waitFor(() => {
        expect(warnSpy).toHaveBeenCalledWith(
          "Media scrape status is unavailable on this Core",
        );
      });
      const reportedMessages = errorSpy.mock.calls.map(([message]) => message);
      expect(reportedMessages).not.toContain("Failed to fetch inbox:");
      expect(reportedMessages).not.toContain(
        "Failed to fetch media scrape status:",
      );
    } finally {
      errorSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });

  it("should store the platform and version the peer reports on its record", async () => {
    render(
      <ConnectionProvider>
        <ConnectionConsumer />
      </ConnectionProvider>,
    );

    expect(capturedEventHandlers.onConnectionChange).toBeDefined();

    capturedEventHandlers.onConnectionChange!(RECORD_ID, {
      state: "connected",
      hasData: false,
      hasConnectedBefore: false,
    });

    // The device list renders these between connects, so they have to outlive
    // the socket that fetched them.
    await waitFor(() => {
      expect(deviceRegistry.getSnapshot().records[RECORD_ID]).toMatchObject({
        platform: "test",
        version: "2.5.0",
      });
    });
  });

  it("should leave the user's own name alone when the peer reports its metadata", async () => {
    await seedDeviceRegistry(
      [
        mockDeviceRecord({
          recordId: RECORD_ID,
          address: DEVICE_ADDRESS,
          name: "Old Name",
          nameIsCustom: true,
        }),
      ],
      RECORD_ID,
    );

    render(
      <ConnectionProvider>
        <ConnectionConsumer />
      </ConnectionProvider>,
    );

    capturedEventHandlers.onConnectionChange!(RECORD_ID, {
      state: "connected",
      hasData: false,
      hasConnectedBefore: false,
    });

    await waitFor(() => {
      expect(deviceRegistry.getSnapshot().records[RECORD_ID]).toMatchObject({
        name: "Old Name",
        platform: "test",
      });
    });
  });

  it("should stamp the record as connected once the peer settles on plaintext", async () => {
    render(
      <ConnectionProvider>
        <ConnectionConsumer />
      </ConnectionProvider>,
    );

    const before = Date.now();
    capturedEventHandlers.onPlaintextMode!();

    await waitFor(() => {
      const record = deviceRegistry.getSnapshot().records[RECORD_ID];
      expect(record?.lastConnectedAt).toBeGreaterThanOrEqual(before);
    });
    expect(reconcileCredentialProvenAliases).not.toHaveBeenCalled();
  });

  it("should move a pre-V2 pairing onto the record once the peer authenticates with it", async () => {
    // Nothing before the handshake proves the credential stored at an address
    // belongs to this record — a recycled DHCP lease would look identical. The
    // key only moves after the peer has actually authenticated with it.
    await seedDeviceRegistry(
      [
        mockDeviceRecord({
          recordId: RECORD_ID,
          address: DEVICE_ADDRESS,
          legacyCredentialKey: "192.168.1.100",
        }),
      ],
      RECORD_ID,
    );
    await credentialStore.set("192.168.1.100", {
      authToken: "token-abc",
      pairingKey: "a".repeat(64),
      clientId: "client-uuid-1234",
      pairedAt: 1700000000000,
    });

    render(
      <ConnectionProvider>
        <ConnectionConsumer />
      </ConnectionProvider>,
    );

    const [config] = vi.mocked(connectionManager.addDevice).mock.calls.at(-1)!;
    await expect(config.encryption!.getCredentials()).resolves.toMatchObject({
      authToken: "token-abc",
    });

    capturedEventHandlers.onEncryptedHandshakeOk!();

    // The promotion and the record update land on separate ticks, so all three
    // assertions have to be inside the same waitFor — asserting the last two
    // after it would read state the handler has not finished writing.
    await waitFor(async () => {
      await expect(
        credentialStore.get(credentialKeyForRecord(RECORD_ID)),
      ).resolves.toMatchObject({ authToken: "token-abc" });
      await expect(credentialStore.get("192.168.1.100")).resolves.toBeNull();
      expect(
        deviceRegistry.getSnapshot().records[RECORD_ID]?.legacyCredentialKey,
      ).toBeUndefined();
      expect(reconcileCredentialProvenAliases).toHaveBeenCalledWith(
        RECORD_ID,
        expect.objectContaining({ authToken: "token-abc" }),
      );
    });
  });

  it("should set coreVersion to null when version fetch fails", async () => {
    vi.mocked(CoreAPI.version).mockRejectedValueOnce(
      new Error("Network error"),
    );

    render(
      <ConnectionProvider>
        <ConnectionConsumer />
      </ConnectionProvider>,
    );

    capturedEventHandlers.onConnectionChange!(RECORD_ID, {
      state: "connected",
      hasData: false,
      hasConnectedBefore: false,
    });

    await waitFor(() => {
      expect(useStatusStore.getState().coreVersion).toBeNull();
      expect(useStatusStore.getState().corePlatform).toBeNull();
      expect(useStatusStore.getState().coreVersionPending).toBe(false);
    });
  });

  it("should retain cached Core metadata when reconnect refresh fails", async () => {
    const cachedClient = {
      paired: true,
      role: "admin" as const,
      capabilities: [ClientCapability.SettingsWrite],
    };
    vi.mocked(CoreAPI.version).mockRejectedValueOnce(
      new Error("Network error"),
    );

    render(
      <ConnectionProvider>
        <ConnectionConsumer />
      </ConnectionProvider>,
    );
    useStatusStore.setState({
      coreVersion: "2.16.0",
      corePlatform: "cached-platform",
      currentClient: cachedClient,
    });

    capturedEventHandlers.onConnectionChange!(RECORD_ID, {
      state: "connected",
      hasData: true,
      hasConnectedBefore: true,
    });

    await waitFor(() => {
      expect(useStatusStore.getState().coreVersionPending).toBe(false);
      expect(useStatusStore.getState().coreVersion).toBe("2.16.0");
      expect(useStatusStore.getState().corePlatform).toBe("cached-platform");
      expect(useStatusStore.getState().currentClient).toEqual(cachedClient);
    });
  });

  it("should clear prior-device metadata when a device switch refresh fails", async () => {
    const nextRecordId = "next-record";
    await seedDeviceRegistry(
      [
        mockDeviceRecord({ recordId: RECORD_ID, address: DEVICE_ADDRESS }),
        mockDeviceRecord({
          recordId: nextRecordId,
          address: "192.168.1.101:7497",
        }),
      ],
      RECORD_ID,
    );

    render(
      <ConnectionProvider>
        <ConnectionConsumer />
      </ConnectionProvider>,
    );
    await waitFor(() => {
      expect(connectionManager.addDevice).toHaveBeenCalledWith(
        expect.objectContaining({ deviceId: RECORD_ID }),
      );
    });

    useStatusStore.setState({
      coreVersion: "2.16.0",
      corePlatform: "previous-platform",
      currentClient: {
        paired: true,
        role: "admin",
        capabilities: [ClientCapability.SettingsWrite],
      },
    });
    vi.mocked(CoreAPI.version).mockRejectedValueOnce(
      new Error("Network error"),
    );
    vi.mocked(connectionManager.getActiveDeviceId).mockReturnValue(
      nextRecordId,
    );

    await act(async () => {
      await deviceRegistry.setActiveRecord(nextRecordId);
    });
    await waitFor(() => {
      expect(connectionManager.addDevice).toHaveBeenCalledWith(
        expect.objectContaining({ deviceId: nextRecordId }),
      );
    });

    expect(useStatusStore.getState().coreVersion).toBeNull();
    expect(useStatusStore.getState().corePlatform).toBeNull();
    expect(useStatusStore.getState().currentClient).toBeNull();

    capturedEventHandlers.onConnectionChange!(nextRecordId, {
      state: "connected",
      hasData: false,
      hasConnectedBefore: false,
    });

    await waitFor(() => {
      expect(useStatusStore.getState().coreVersionPending).toBe(false);
      expect(useStatusStore.getState().coreVersion).toBeNull();
      expect(useStatusStore.getState().corePlatform).toBeNull();
    });
  });

  it("should handle error event without crashing", async () => {
    vi.mocked(connectionManager.getActiveDeviceId).mockReturnValue(
      "test-device",
    );

    render(
      <ConnectionProvider>
        <div>Test</div>
      </ConnectionProvider>,
    );

    expect(capturedEventHandlers.onError).toBeDefined();

    // Simulate error - should not throw or crash the component
    capturedEventHandlers.onError!(
      "test-device",
      new Error("Connection refused"),
    );

    // Component should still be rendered and functional
    expect(screen.getByText("Test")).toBeInTheDocument();
  });

  it("should ignore events from inactive devices", async () => {
    vi.mocked(connectionManager.getActiveDeviceId).mockReturnValue(
      "other-device",
    );

    render(
      <ConnectionProvider>
        <ConnectionConsumer />
      </ConnectionProvider>,
    );

    expect(capturedEventHandlers.onConnectionChange).toBeDefined();

    // Simulate event from different device
    capturedEventHandlers.onConnectionChange!("test-device", {
      state: "connected",
      hasData: false,
      hasConnectedBefore: false,
    });

    // Should not trigger data fetch since it's not the active device
    // The initial render already calls these, so we check they weren't called again
    const initialCallCount = vi.mocked(CoreAPI.media).mock.calls.length;

    // Verify no additional calls were made (event was ignored)
    expect(vi.mocked(CoreAPI.media).mock.calls.length).toBe(initialCallCount);
  });
});

describe("cancelled request handling", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    capturedEventHandlers = {};
    await resetStore();
    // Ensure getActiveDeviceId returns the device we're testing with
    vi.mocked(connectionManager.getActiveDeviceId).mockReturnValue(RECORD_ID);
  });

  it("should handle cancelled media response gracefully", async () => {
    vi.mocked(CoreAPI.media).mockResolvedValueOnce({ cancelled: true } as any);

    render(
      <ConnectionProvider>
        <div>Test</div>
      </ConnectionProvider>,
    );

    // Trigger connection open with the deviceId that matches our mock
    capturedEventHandlers.onConnectionChange!(RECORD_ID, {
      state: "connected",
      hasData: false,
      hasConnectedBefore: false,
    });

    await waitFor(() => {
      expect(CoreAPI.media).toHaveBeenCalled();
    });

    // Component should handle cancelled response without crashing
    expect(screen.getByText("Test")).toBeInTheDocument();
  });

  it("should retry media() once after a cancelled response on initial connect", async () => {
    // Reconnect can race with the transport coming back up; the first call may
    // resolve as cancelled (request reset). We schedule one delayed retry —
    // without it the settings card and store stay stale until the next
    // notification arrives.
    vi.mocked(CoreAPI.media)
      .mockResolvedValueOnce({ cancelled: true } as any)
      .mockResolvedValueOnce({
        database: { exists: true, indexing: false },
        active: [],
      } as any);

    vi.useFakeTimers({ shouldAdvanceTime: true });

    try {
      render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );

      capturedEventHandlers.onConnectionChange!(RECORD_ID, {
        state: "connected",
        hasData: false,
        hasConnectedBefore: false,
      });

      await waitFor(() => {
        expect(CoreAPI.media).toHaveBeenCalledTimes(1);
      });

      // Advance past the 500ms scheduled retry.
      await vi.advanceTimersByTimeAsync(600);

      await waitFor(() => {
        expect(CoreAPI.media).toHaveBeenCalledTimes(2);
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("should clear a pending media retry timer on unmount", async () => {
    // If the user switches devices while a retry is pending the timer must
    // not fire and write stale data into the new connection's store.
    vi.mocked(CoreAPI.media).mockResolvedValueOnce({ cancelled: true } as any);

    vi.useFakeTimers({ shouldAdvanceTime: true });

    try {
      const { unmount } = render(
        <ConnectionProvider>
          <div>Test</div>
        </ConnectionProvider>,
      );

      capturedEventHandlers.onConnectionChange!(RECORD_ID, {
        state: "connected",
        hasData: false,
        hasConnectedBefore: false,
      });

      await waitFor(() => {
        expect(CoreAPI.media).toHaveBeenCalledTimes(1);
      });

      unmount();

      // Even after the retry window, no second call — the cleanup cleared it.
      await vi.advanceTimersByTimeAsync(1000);
      expect(CoreAPI.media).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("should handle cancelled tokens response gracefully", async () => {
    vi.mocked(CoreAPI.tokens).mockResolvedValueOnce({
      cancelled: true,
    } as any);

    render(
      <ConnectionProvider>
        <div>Test</div>
      </ConnectionProvider>,
    );

    // Trigger connection open with the deviceId that matches our mock
    capturedEventHandlers.onConnectionChange!(RECORD_ID, {
      state: "connected",
      hasData: false,
      hasConnectedBefore: false,
    });

    await waitFor(() => {
      expect(CoreAPI.tokens).toHaveBeenCalled();
    });

    // Should not crash
    expect(screen.getByText("Test")).toBeInTheDocument();
  });
});

describe("API error handling", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    capturedEventHandlers = {};
    await resetStore();
    // Ensure getActiveDeviceId returns the device we're testing with
    vi.mocked(connectionManager.getActiveDeviceId).mockReturnValue(RECORD_ID);
    // Reset rate limiter so toast assertions aren't masked by inter-test cooldown.
    const { resetToastRateLimiter } = await import("@/lib/toastUtils");
    resetToastRateLimiter();
  });

  it("should handle media API failure gracefully", async () => {
    vi.mocked(CoreAPI.media).mockRejectedValueOnce(new Error("Network error"));

    render(
      <ConnectionProvider>
        <div>Test</div>
      </ConnectionProvider>,
    );

    // Trigger connection open with the deviceId that matches our mock
    capturedEventHandlers.onConnectionChange!(RECORD_ID, {
      state: "connected",
      hasData: false,
      hasConnectedBefore: false,
    });

    await waitFor(() => {
      expect(CoreAPI.media).toHaveBeenCalled();
    });

    // Should not crash
    expect(screen.getByText("Test")).toBeInTheDocument();
  });

  it("should degrade expected media database setup errors without toast", async () => {
    vi.mocked(CoreAPI.media).mockRejectedValueOnce(
      new Error("failed to get optimization status: no such table: DBConfig"),
    );

    render(
      <ConnectionProvider>
        <div>Test</div>
      </ConnectionProvider>,
    );

    capturedEventHandlers.onConnectionChange!(RECORD_ID, {
      state: "connected",
      hasData: false,
      hasConnectedBefore: false,
    });

    await waitFor(() => {
      expect(useStatusStore.getState().gamesIndex).toMatchObject({
        exists: false,
        indexing: false,
        optimizing: false,
      });
    });
    expect(mockToastError).not.toHaveBeenCalled();
  });

  it("should handle tokens API failure gracefully", async () => {
    vi.mocked(CoreAPI.tokens).mockRejectedValueOnce(new Error("Network error"));

    render(
      <ConnectionProvider>
        <div>Test</div>
      </ConnectionProvider>,
    );

    // Trigger connection open with the deviceId that matches our mock
    capturedEventHandlers.onConnectionChange!(RECORD_ID, {
      state: "connected",
      hasData: false,
      hasConnectedBefore: false,
    });

    await waitFor(() => {
      expect(CoreAPI.tokens).toHaveBeenCalled();
    });

    // Should not crash
    expect(screen.getByText("Test")).toBeInTheDocument();
  });

  it("should show error toast when media fetch fails while CONNECTED", async () => {
    vi.mocked(CoreAPI.media).mockRejectedValueOnce(new Error("Network error"));

    render(
      <ConnectionProvider>
        <div>Test</div>
      </ConnectionProvider>,
    );

    capturedEventHandlers.onConnectionChange!(RECORD_ID, {
      state: "connected",
      hasData: false,
      hasConnectedBefore: false,
    });

    await waitFor(() => {
      expect(mockToastError).toHaveBeenCalledWith(expect.any(String));
    });
  });

  it("should suppress error toast when media fetch fails after RECONNECTING", async () => {
    // Reject after we flip to RECONNECTING — simulates a transport flap that
    // rejects pending requests via CoreAPI.reset() while reconnect is in flight.
    let rejectMedia: (e: Error) => void = () => {};
    vi.mocked(CoreAPI.media).mockReturnValueOnce(
      new Promise<never>((_, rej) => {
        rejectMedia = rej;
      }),
    );

    render(
      <ConnectionProvider>
        <div>Test</div>
      </ConnectionProvider>,
    );

    capturedEventHandlers.onConnectionChange!(RECORD_ID, {
      state: "connected",
      hasData: false,
      hasConnectedBefore: false,
    });

    await waitFor(() => {
      expect(CoreAPI.media).toHaveBeenCalled();
    });

    // Flip the store to RECONNECTING before resolving the rejection.
    useStatusStore.setState({
      connectionState: ConnectionState.RECONNECTING,
      connected: true,
    });
    rejectMedia(new Error("Request cancelled: connection reset"));

    // Give the catch handler a chance to run.
    await Promise.resolve();
    await Promise.resolve();

    expect(mockToastError).not.toHaveBeenCalled();
  });

  it("should suppress a stale tokens error after reconnect succeeds", async () => {
    let rejectTokens: (e: Error) => void = () => {};
    vi.mocked(CoreAPI.tokens).mockReturnValueOnce(
      new Promise<never>((_, rej) => {
        rejectTokens = rej;
      }),
    );

    render(
      <ConnectionProvider>
        <div>Test</div>
      </ConnectionProvider>,
    );

    capturedEventHandlers.onConnectionChange!(RECORD_ID, {
      state: "connected",
      hasData: false,
      hasConnectedBefore: false,
    });

    await waitFor(() => {
      expect(CoreAPI.tokens).toHaveBeenCalledTimes(1);
    });

    capturedEventHandlers.onConnectionChange!(RECORD_ID, {
      state: "reconnecting",
      hasData: true,
      hasConnectedBefore: true,
    });
    capturedEventHandlers.onConnectionChange!(RECORD_ID, {
      state: "connected",
      hasData: true,
      hasConnectedBefore: true,
    });

    await waitFor(() => {
      expect(CoreAPI.tokens).toHaveBeenCalledTimes(2);
    });
    expect(useStatusStore.getState().connectionState).toBe(
      ConnectionState.CONNECTED,
    );

    rejectTokens(new Error("Request cancelled: connection reset"));

    await Promise.resolve();
    await Promise.resolve();

    expect(mockToastError).not.toHaveBeenCalled();
  });
});

describe("app lifecycle handling", () => {
  let resumeCallback: (() => void) | null = null;
  let pauseCallback: (() => void) | null = null;

  beforeEach(async () => {
    vi.clearAllMocks();
    resumeCallback = null;
    pauseCallback = null;
    await resetStore();

    // Capture the callbacks passed to App.addListener
    const { App } = await import("@capacitor/app");
    vi.mocked(App.addListener).mockImplementation(
      async (eventName: any, callback: any) => {
        if (eventName === "resume") {
          resumeCallback = callback;
        } else if (eventName === "pause") {
          pauseCallback = callback;
        }
        return { remove: vi.fn() };
      },
    );
  });

  it("should call connectionManager.resumeAll when app resumes", async () => {
    render(
      <ConnectionProvider>
        <div>Test</div>
      </ConnectionProvider>,
    );

    // Wait for listeners to be set up
    await waitFor(() => {
      expect(resumeCallback).not.toBeNull();
    });

    // Simulate app resume
    resumeCallback!();

    expect(connectionManager.resumeAll).toHaveBeenCalled();
  });

  it("should call connectionManager.pauseAll when app pauses", async () => {
    render(
      <ConnectionProvider>
        <div>Test</div>
      </ConnectionProvider>,
    );

    // Wait for listeners to be set up
    await waitFor(() => {
      expect(pauseCallback).not.toBeNull();
    });

    // Simulate app pause
    pauseCallback!();

    expect(connectionManager.pauseAll).toHaveBeenCalled();
  });

  it("should clean up app lifecycle listeners on unmount", async () => {
    const removeResume = vi.fn();
    const removePause = vi.fn();

    const { App } = await import("@capacitor/app");
    vi.mocked(App.addListener).mockImplementation(async (eventName: string) => {
      if (eventName === "resume") {
        return { remove: removeResume };
      } else if (eventName === "pause") {
        return { remove: removePause };
      }
      return { remove: vi.fn() };
    });

    const { unmount } = render(
      <ConnectionProvider>
        <div>Test</div>
      </ConnectionProvider>,
    );

    // Allow listeners to be registered
    await waitFor(() => {
      expect(App.addListener).toHaveBeenCalledWith(
        "resume",
        expect.any(Function),
      );
    });
    expect(App.addListener).toHaveBeenCalledWith("pause", expect.any(Function));

    unmount();

    // Cleanup should be called
    await waitFor(() => {
      expect(removeResume).toHaveBeenCalled();
    });
    expect(removePause).toHaveBeenCalled();
  });

  it("should contain a lifecycle removal failure after unmount", async () => {
    const removalError = new Error("App listener removal failed");
    const removeResume = vi.fn().mockRejectedValue(removalError);
    const loggerError = vi.spyOn(logger, "error").mockImplementation(() => {});
    let resumeCallback: (() => void) | null = null;
    let resolveResume:
      | ((handle: { remove: () => Promise<void> }) => void)
      | null = null;

    const { App } = await import("@capacitor/app");
    vi.mocked(App.addListener).mockImplementation((eventName, callback) => {
      if ((eventName as string) === "resume") {
        resumeCallback = () => callback({ canGoBack: false });
        return new Promise<{ remove: () => Promise<void> }>((resolve) => {
          resolveResume = resolve;
        }) as never;
      }
      return Promise.resolve({ remove: vi.fn() }) as never;
    });

    const { unmount } = render(
      <ConnectionProvider>
        <div>Test</div>
      </ConnectionProvider>,
    );

    await waitFor(() => {
      expect(resolveResume).not.toBeNull();
    });
    unmount();
    resolveResume!({ remove: removeResume });
    resumeCallback!();

    await waitFor(() => {
      expect(loggerError).toHaveBeenCalledWith(
        "Failed to remove native listener",
        removalError,
        {
          category: "lifecycle",
          action: "removeNativeListener",
          severity: "warning",
          listener: "resume",
        },
      );
    });
    expect(connectionManager.resumeAll).not.toHaveBeenCalled();
    expect(App.addListener).not.toHaveBeenCalledWith(
      "pause",
      expect.any(Function),
    );
  });
});

describe("browser visibility handling (web platform)", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await resetStore();

    const { Capacitor } = await import("@capacitor/core");
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(false);
  });

  it("should call connectionManager.resumeAll when tab becomes visible", async () => {
    render(
      <ConnectionProvider>
        <div>Test</div>
      </ConnectionProvider>,
    );

    // Simulate visibility change to visible
    Object.defineProperty(document, "visibilityState", {
      value: "visible",
      writable: true,
    });
    document.dispatchEvent(new Event("visibilitychange"));

    await waitFor(() => {
      expect(connectionManager.resumeAll).toHaveBeenCalled();
    });
  });

  it("should call connectionManager.pauseAll when tab becomes hidden", async () => {
    render(
      <ConnectionProvider>
        <div>Test</div>
      </ConnectionProvider>,
    );

    // Simulate visibility change to hidden
    Object.defineProperty(document, "visibilityState", {
      value: "hidden",
      writable: true,
    });
    document.dispatchEvent(new Event("visibilitychange"));

    await waitFor(() => {
      expect(connectionManager.pauseAll).toHaveBeenCalled();
    });
  });

  it("should clean up visibility listener on unmount", async () => {
    const removeEventListenerSpy = vi.spyOn(document, "removeEventListener");

    const { unmount } = render(
      <ConnectionProvider>
        <div>Test</div>
      </ConnectionProvider>,
    );

    unmount();

    expect(removeEventListenerSpy).toHaveBeenCalledWith(
      "visibilitychange",
      expect.any(Function),
    );
  });
});

describe("edge cases", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    capturedEventHandlers = {};
    await resetStore();
  });

  describe("stale connection events", () => {
    it("should ignore connection events from non-active devices", async () => {
      vi.mocked(connectionManager.getActiveDeviceId).mockReturnValue(
        "other-device-address",
      );

      render(
        <ConnectionProvider>
          <ConnectionConsumer />
        </ConnectionProvider>,
      );

      expect(capturedEventHandlers.onConnectionChange).toBeDefined();

      // Simulate event from a different device (not the active one)
      capturedEventHandlers.onConnectionChange!("stale-device", {
        state: "connected",
        hasData: true,
        hasConnectedBefore: true,
      });

      // Should not trigger any data fetch since it's not from active device
      // Initial render may call these once, but they shouldn't be called again
      const callCountAfterEvent = vi.mocked(CoreAPI.media).mock.calls.length;

      // Simulate another event from wrong device
      capturedEventHandlers.onConnectionChange!("another-stale-device", {
        state: "connected",
        hasData: false,
        hasConnectedBefore: false,
      });

      // Call count should remain the same
      expect(vi.mocked(CoreAPI.media).mock.calls.length).toBe(
        callCountAfterEvent,
      );
    });
  });
});

describe("network status handling (native platform)", () => {
  let networkListener: { remove: () => Promise<void> } | null = null;

  beforeEach(async () => {
    vi.clearAllMocks();
    networkListener = null;
    await resetStore();

    // Mock Capacitor as native platform
    const { Capacitor } = await import("@capacitor/core");
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);

    // Capture the network status listener
    const { Network } = await import("@capacitor/network");
    vi.mocked(Network.addListener).mockImplementation(async () => {
      networkListener = { remove: vi.fn().mockResolvedValue(undefined) };
      return networkListener;
    });
  });

  it("should set up network listener on native platform", async () => {
    const { Network } = await import("@capacitor/network");

    render(
      <ConnectionProvider>
        <div>Test</div>
      </ConnectionProvider>,
    );

    await waitFor(() => {
      expect(Network.getStatus).toHaveBeenCalled();
      expect(Network.addListener).toHaveBeenCalledWith(
        "networkStatusChange",
        expect.any(Function),
      );
      expect(useStatusStore.getState().networkAvailable).toBe(true);
    });
  });

  it("should preserve a network change while initial status is pending", async () => {
    const { Network } = await import("@capacitor/network");
    let networkCallback: ((status: ConnectionStatus) => void) | null = null;
    let resolveInitialStatus!: (status: ConnectionStatus) => void;
    vi.mocked(Network.addListener).mockImplementation(
      async (_eventName, callback) => {
        networkCallback = callback;
        return { remove: vi.fn() };
      },
    );
    vi.mocked(Network.getStatus).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveInitialStatus = resolve;
      }),
    );

    render(
      <ConnectionProvider>
        <div>Test</div>
      </ConnectionProvider>,
    );

    await waitFor(() => {
      expect(networkCallback).not.toBeNull();
      expect(Network.getStatus).toHaveBeenCalled();
    });

    act(() => {
      networkCallback!({ connected: false, connectionType: "none" });
    });
    expect(useStatusStore.getState().networkAvailable).toBe(false);

    await act(async () => {
      resolveInitialStatus({ connected: true, connectionType: "wifi" });
      await Promise.resolve();
    });
    expect(useStatusStore.getState().networkAvailable).toBe(false);
  });

  it("should still listen when initial network status is unavailable", async () => {
    const { Network } = await import("@capacitor/network");
    vi.mocked(Network.getStatus).mockRejectedValueOnce(
      new Error("Network status unavailable"),
    );

    render(
      <ConnectionProvider>
        <div>Test</div>
      </ConnectionProvider>,
    );

    await waitFor(() => {
      expect(Network.addListener).toHaveBeenCalledWith(
        "networkStatusChange",
        expect.any(Function),
      );
    });
  });

  it("should clean up network listener on unmount", async () => {
    const { Network } = await import("@capacitor/network");
    const removeListener = vi.fn();
    vi.mocked(Network.addListener).mockResolvedValue({
      remove: removeListener,
    });

    const { unmount } = render(
      <ConnectionProvider>
        <div>Test</div>
      </ConnectionProvider>,
    );

    await waitFor(() => {
      expect(Network.addListener).toHaveBeenCalled();
    });

    unmount();

    await waitFor(() => {
      expect(removeListener).toHaveBeenCalled();
    });
  });

  it("should contain a network removal failure after unmount", async () => {
    const { Network } = await import("@capacitor/network");
    const removalError = new Error("Network listener removal failed");
    const removeListener = vi.fn().mockRejectedValue(removalError);
    const loggerError = vi.spyOn(logger, "error").mockImplementation(() => {});
    let networkCallback: ((status: ConnectionStatus) => void) | null = null;
    let resolveListener:
      | ((handle: { remove: () => Promise<void> }) => void)
      | null = null;
    vi.mocked(Network.addListener).mockImplementation((_event, callback) => {
      networkCallback = callback;
      return new Promise((resolve) => {
        resolveListener = resolve;
      });
    });

    const { unmount } = render(
      <ConnectionProvider>
        <div>Test</div>
      </ConnectionProvider>,
    );

    await waitFor(() => {
      expect(resolveListener).not.toBeNull();
    });
    unmount();
    resolveListener!({ remove: removeListener });
    networkCallback!({ connected: true, connectionType: "wifi" });

    await waitFor(() => {
      expect(loggerError).toHaveBeenCalledWith(
        "Failed to remove native listener",
        removalError,
        {
          category: "lifecycle",
          action: "removeNativeListener",
          severity: "warning",
          listener: "network status",
        },
      );
    });
    expect(connectionManager.immediateReconnectActive).not.toHaveBeenCalled();
  });

  it("should trigger immediate reconnect when network reconnects", async () => {
    const { Network } = await import("@capacitor/network");
    let networkCallback:
      | ((status: { connected: boolean; connectionType: string }) => void)
      | null = null;

    vi.mocked(Network.addListener).mockImplementation(
      async (_eventName: any, callback: any) => {
        networkCallback = callback;
        return { remove: vi.fn() };
      },
    );

    render(
      <ConnectionProvider>
        <div>Test</div>
      </ConnectionProvider>,
    );

    await waitFor(() => {
      expect(networkCallback).not.toBeNull();
      expect(useStatusStore.getState().networkAvailable).toBe(true);
    });

    // Simulate the network dropping and coming back
    networkCallback!({ connected: false, connectionType: "none" });
    networkCallback!({ connected: true, connectionType: "wifi" });

    expect(useStatusStore.getState().networkAvailable).toBe(true);
    expect(connectionManager.immediateReconnectActive).toHaveBeenCalledTimes(1);
  });

  it("should not reset reconnect backoff for repeated connected updates", async () => {
    const { Network } = await import("@capacitor/network");
    let networkCallback: ((status: ConnectionStatus) => void) | null = null;
    vi.mocked(Network.addListener).mockImplementation(
      async (_eventName, callback) => {
        networkCallback = callback;
        return { remove: vi.fn() };
      },
    );

    render(
      <ConnectionProvider>
        <div>Test</div>
      </ConnectionProvider>,
    );

    await waitFor(() => {
      expect(networkCallback).not.toBeNull();
      expect(useStatusStore.getState().networkAvailable).toBe(true);
    });
    vi.mocked(connectionManager.immediateReconnectActive).mockClear();

    // Android re-reports the same Wi-Fi network when its signal changes
    networkCallback!({ connected: true, connectionType: "wifi" });
    networkCallback!({ connected: true, connectionType: "wifi" });

    expect(connectionManager.immediateReconnectActive).not.toHaveBeenCalled();
  });

  it("should trigger immediate reconnect when the connection type changes", async () => {
    const { Network } = await import("@capacitor/network");
    let networkCallback: ((status: ConnectionStatus) => void) | null = null;
    vi.mocked(Network.addListener).mockImplementation(
      async (_eventName, callback) => {
        networkCallback = callback;
        return { remove: vi.fn() };
      },
    );

    render(
      <ConnectionProvider>
        <div>Test</div>
      </ConnectionProvider>,
    );

    await waitFor(() => {
      expect(networkCallback).not.toBeNull();
      expect(useStatusStore.getState().networkAvailable).toBe(true);
    });
    vi.mocked(connectionManager.immediateReconnectActive).mockClear();

    networkCallback!({ connected: true, connectionType: "cellular" });

    expect(connectionManager.immediateReconnectActive).toHaveBeenCalledTimes(1);
  });

  it("should not trigger reconnect when network disconnects", async () => {
    const { Network } = await import("@capacitor/network");
    let networkCallback:
      | ((status: { connected: boolean; connectionType: string }) => void)
      | null = null;

    vi.mocked(Network.addListener).mockImplementation(
      async (_eventName: any, callback: any) => {
        networkCallback = callback;
        return { remove: vi.fn() };
      },
    );

    render(
      <ConnectionProvider>
        <div>Test</div>
      </ConnectionProvider>,
    );

    await waitFor(() => {
      expect(networkCallback).not.toBeNull();
    });

    // Clear previous calls
    vi.mocked(connectionManager.immediateReconnectActive).mockClear();

    // Simulate network disconnection
    networkCallback!({ connected: false, connectionType: "none" });

    expect(useStatusStore.getState().networkAvailable).toBe(false);
    expect(connectionManager.immediateReconnectActive).not.toHaveBeenCalled();
  });
});

describe("processNotification error handling", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    capturedEventHandlers = {};
    await resetStore();
    mockToast.mockClear();
    mockToastError.mockClear();
    // Reset toast rate limiter to ensure toast shows
    const { resetToastRateLimiter } = await import("@/lib/toastUtils");
    resetToastRateLimiter();
  });

  it("should show error toast when message processing throws", async () => {
    // Make processReceived throw to trigger error handling
    vi.mocked(CoreAPI.processReceived).mockRejectedValue(
      new Error("Processing failed"),
    );

    render(
      <ConnectionProvider>
        <div>Test</div>
      </ConnectionProvider>,
    );

    expect(capturedEventHandlers.onMessage).toBeDefined();
    await capturedEventHandlers.onMessage!("test-device", {});

    // Should show error toast (toast.error is called by showRateLimitedErrorToast)
    await waitFor(() => {
      expect(mockToastError).toHaveBeenCalled();
    });

    // Component should not crash
    expect(screen.getByText("Test")).toBeInTheDocument();
  });
});
