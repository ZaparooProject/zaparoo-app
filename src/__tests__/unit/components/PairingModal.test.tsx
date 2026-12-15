import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@/test-utils";
import userEvent from "@testing-library/user-event";
import {
  PAIRING_FINISH_TIMEOUT_MS,
  PAIRING_SETTLE_MS,
  PairingModal,
} from "@/components/PairingModal";
import {
  performPairing,
  performPairingWithCarrier,
  PairingError,
} from "@/lib/crypto/pairing";
import {
  credentialKeyForRecord,
  credentialStore,
} from "@/lib/crypto/credentials";
import { Capacitor } from "@capacitor/core";
import { Device } from "@capacitor/device";
import { logger } from "@/lib/logger";
import { deviceRegistry } from "@/lib/devices/deviceRegistry";

vi.mock("@/lib/crypto/pairing", async () => {
  const actual = await vi.importActual<typeof import("@/lib/crypto/pairing")>(
    "@/lib/crypto/pairing",
  );
  return {
    ...actual,
    performPairing: vi.fn(),
    performPairingWithCarrier: vi.fn(),
  };
});

vi.mock("@/lib/transport", () => ({
  connectionManager: {
    immediateReconnectActive: vi.fn(),
    clearEncryptionBlockActive: vi.fn(),
  },
}));

vi.mock("react-hot-toast", () => ({
  default: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

const mockedPerformPairing = vi.mocked(performPairing);
const mockedPerformPairingWithCarrier = vi.mocked(performPairingWithCarrier);
const mockedDeviceGetInfo = vi.mocked(Device.getInfo);

const RECORD_ID = "record-under-test";

describe("PairingModal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // input-otp schedules untracked selection timeouts after input. Fake timers
    // let the shared teardown clear them before the test environment goes away.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    // Default to native platform so Device.getInfo is exercised. Individual
    // tests can override this for the web-fallback path.
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    mockedDeviceGetInfo.mockResolvedValue({
      name: "Pixel 8",
      model: "Pixel 8",
      platform: "android",
      operatingSystem: "android",
      osVersion: "14",
      manufacturer: "Google",
      isVirtual: false,
      webViewVersion: "120",
    });
  });

  describe("rendering", () => {
    it("should render modal with pairing title when open", () => {
      render(
        <PairingModal
          isOpen={true}
          close={vi.fn()}
          address="192.168.1.10:7497"
          recordId={RECORD_ID}
        />,
      );

      const titles = screen.getAllByText("pairing.title");
      expect(titles.length).toBeGreaterThan(0);
    });

    it("should display the device address when provided", () => {
      render(
        <PairingModal
          isOpen={true}
          close={vi.fn()}
          address="192.168.1.10:7497"
          recordId={RECORD_ID}
        />,
      );

      expect(screen.getByText("192.168.1.10:7497")).toBeInTheDocument();
    });

    it("should show noAddress message when address is empty", () => {
      render(
        <PairingModal
          isOpen={true}
          close={vi.fn()}
          address=""
          recordId={RECORD_ID}
        />,
      );

      expect(screen.getByText("pairing.noAddress")).toBeInTheDocument();
    });

    it("should refuse to pair before the device has a record", async () => {
      // Credentials are stored against the record, so pairing without one would
      // produce a key nothing can ever look up again.
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      render(
        <PairingModal
          isOpen={true}
          close={vi.fn()}
          address="192.168.1.10:7497"
          recordId=""
        />,
      );

      await user.type(screen.getByLabelText("pairing.pinLabel"), "123456");

      expect(
        screen.getByRole("button", { name: "pairing.startPairing" }),
      ).toBeDisabled();
      expect(mockedPerformPairing).not.toHaveBeenCalled();
    });

    it("should disable Pair button until 6 digits are entered", async () => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      render(
        <PairingModal
          isOpen={true}
          close={vi.fn()}
          address="192.168.1.10:7497"
          recordId={RECORD_ID}
        />,
      );

      const pairButton = screen.getByRole("button", {
        name: "pairing.startPairing",
      });
      expect(pairButton).toBeDisabled();

      await user.type(screen.getByLabelText("pairing.pinLabel"), "12345");

      expect(pairButton).toBeDisabled();
      expect(mockedPerformPairing).not.toHaveBeenCalled();
    });

    it("should prefill clientName with device name from Device.getInfo", async () => {
      render(
        <PairingModal
          isOpen={true}
          close={vi.fn()}
          address="192.168.1.10:7497"
          recordId={RECORD_ID}
        />,
      );

      const clientNameInput = screen.getByLabelText(
        "pairing.clientNameLabel",
      ) as HTMLInputElement;

      await waitFor(() => {
        expect(clientNameInput.value).toBe("Pixel 8");
      });
    });

    it("should fall back to model when Device info has no name", async () => {
      mockedDeviceGetInfo.mockResolvedValue({
        name: undefined,
        model: "iPhone15,3",
        platform: "ios",
        operatingSystem: "ios",
        osVersion: "17",
        manufacturer: "Apple",
        isVirtual: false,
        webViewVersion: "17",
      });

      render(
        <PairingModal
          isOpen={true}
          close={vi.fn()}
          address="192.168.1.10:7497"
          recordId={RECORD_ID}
        />,
      );

      const clientNameInput = screen.getByLabelText(
        "pairing.clientNameLabel",
      ) as HTMLInputElement;

      await waitFor(() => {
        expect(clientNameInput.value).toBe("iPhone15,3");
      });
    });

    it("should fall back to the translated default name when Device.getInfo rejects", async () => {
      mockedDeviceGetInfo.mockRejectedValue(new Error("native unavailable"));

      render(
        <PairingModal
          isOpen={true}
          close={vi.fn()}
          address="192.168.1.10:7497"
          recordId={RECORD_ID}
        />,
      );

      const clientNameInput = screen.getByLabelText(
        "pairing.clientNameLabel",
      ) as HTMLInputElement;

      await waitFor(() => {
        expect(clientNameInput.value).toBe("pairing.defaultClientName");
      });
    });
  });

  describe("pairing guide", () => {
    it("shows the guide with the record's platform preselected", () => {
      deviceRegistry.installForTests({
        schemaVersion: 2,
        activeRecordId: RECORD_ID,
        records: {
          [RECORD_ID]: {
            recordId: RECORD_ID,
            discoveryId: `${RECORD_ID}-id`,
            endpoints: [],
            preferredEndpointId: "",
            name: "Some Core",
            platform: "batocera",
          },
        },
      });
      render(
        <PairingModal
          isOpen={true}
          close={vi.fn()}
          address="192.168.1.10:7497"
          recordId={RECORD_ID}
        />,
      );

      expect(
        screen.getByRole("combobox", { name: "pairingGuide.platformLabel" }),
      ).toHaveValue("batocera");
      expect(
        screen.getByText("pairingGuide.steps.batoceraOpen"),
      ).toBeInTheDocument();
    });

    it("guesses from the record's Bluetooth name when there is no platform", () => {
      deviceRegistry.installForTests({
        schemaVersion: 2,
        activeRecordId: RECORD_ID,
        records: {
          [RECORD_ID]: {
            recordId: RECORD_ID,
            discoveryId: `${RECORD_ID}-id`,
            endpoints: [],
            preferredEndpointId: "",
            name: "Some Core",
            ble: { deviceId: "ble-id", peripheralId: "BLE", name: "MiSTer" },
          },
        },
      });
      render(
        <PairingModal
          isOpen={true}
          close={vi.fn()}
          address="192.168.1.10:7497"
          recordId={RECORD_ID}
        />,
      );

      expect(
        screen.getByRole("combobox", { name: "pairingGuide.platformLabel" }),
      ).toHaveValue("mister");
    });
  });

  describe("input handling", () => {
    it("should clamp PIN input to 6 digits", async () => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      render(
        <PairingModal
          isOpen={true}
          close={vi.fn()}
          address="192.168.1.10:7497"
          recordId={RECORD_ID}
        />,
      );

      const pinInput = screen.getByLabelText(
        "pairing.pinLabel",
      ) as HTMLInputElement;
      await user.type(pinInput, "1234567890");

      expect(pinInput.value).toBe("123456");
    });

    it("should send a multi-byte device name within Core's byte limit", async () => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      mockedPerformPairing.mockRejectedValue(
        new PairingError("wrong_pin", "wrong pin"),
      );
      render(
        <PairingModal
          isOpen={true}
          close={vi.fn()}
          address="192.168.1.10:7497"
          recordId={RECORD_ID}
        />,
      );

      const clientNameInput = screen.getByLabelText(
        "pairing.clientNameLabel",
      ) as HTMLInputElement;
      await waitFor(() => {
        expect(clientNameInput.value).toBe("Pixel 8");
      });
      await user.clear(clientNameInput);
      await user.click(clientNameInput);
      await user.paste("é".repeat(100));
      await user.type(screen.getByLabelText("pairing.pinLabel"), "123456");

      await waitFor(() => {
        expect(mockedPerformPairing).toHaveBeenCalledTimes(1);
      });
      expect(clientNameInput.value).toBe("é".repeat(64));
      expect(mockedPerformPairing).toHaveBeenCalledWith(
        "192.168.1.10",
        7497,
        "123456",
        "é".repeat(64),
      );
    });
  });

  describe("successful pairing", () => {
    it("should call performPairing, store credentials, and fire onSuccess + close", async () => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const close = vi.fn();
      const onSuccess = vi.fn();
      mockedPerformPairing.mockResolvedValue({
        authToken: "test-token",
        clientId: "client-abc",
        pairingKey: new Uint8Array([0xde, 0xad, 0xbe, 0xef]),
      });

      render(
        <PairingModal
          isOpen={true}
          close={close}
          address="192.168.1.10:7497"
          recordId={RECORD_ID}
          onSuccess={onSuccess}
        />,
      );

      const pinInput = screen.getByLabelText("pairing.pinLabel");
      await user.type(pinInput, "654321");

      await waitFor(() => {
        expect(mockedPerformPairing).toHaveBeenCalledTimes(1);
      });

      expect(mockedPerformPairing).toHaveBeenCalledWith(
        "192.168.1.10",
        7497,
        "654321",
        expect.stringContaining("Pixel 8"),
      );

      // The pairing belongs to the record, not to the address it was performed
      // over — that is what lets it survive the device moving.
      await waitFor(async () => {
        await expect(
          credentialStore.get(credentialKeyForRecord(RECORD_ID)),
        ).resolves.toMatchObject({
          authToken: "test-token",
          clientId: "client-abc",
          pairingKey: "deadbeef",
        });
      });

      await waitFor(() => {
        expect(onSuccess).toHaveBeenCalledTimes(1);
        expect(close).toHaveBeenCalledTimes(1);
      });
    });
  });

  describe("waiting for the connection after pairing", () => {
    const paired = {
      authToken: "test-token",
      clientId: "client-abc",
      pairingKey: new Uint8Array([0xde, 0xad, 0xbe, 0xef]),
    };
    const modal = (close: () => void, connected: boolean) => (
      <PairingModal
        isOpen={true}
        close={close}
        address="192.168.1.10:7497"
        recordId={RECORD_ID}
        connected={connected}
      />
    );

    it("should stay open until the restarted connection is back", async () => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const close = vi.fn();
      mockedPerformPairing.mockResolvedValue(paired);
      const { rerender } = render(modal(close, true));

      await user.type(screen.getByLabelText("pairing.pinLabel"), "654321");

      expect(await screen.findByText("pairing.finishing")).toHaveAttribute(
        "role",
        "status",
      );
      expect(
        screen.queryByLabelText("pairing.pinLabel"),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: "pairing.startPairing" }),
      ).not.toBeInTheDocument();

      rerender(modal(close, false));
      expect(close).not.toHaveBeenCalled();

      rerender(modal(close, true));
      expect(close).toHaveBeenCalledTimes(1);
    });

    it("should close shortly after pairing when the connection never drops", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const user = userEvent.setup({
          advanceTimers: vi.advanceTimersByTime,
        });
        const close = vi.fn();
        mockedPerformPairing.mockResolvedValue(paired);
        render(modal(close, true));

        await user.type(screen.getByLabelText("pairing.pinLabel"), "654321");
        await screen.findByText("pairing.finishing");

        // Finding the text above let a little time pass already.
        act(() => {
          vi.advanceTimersByTime(PAIRING_SETTLE_MS / 2);
        });
        expect(close).not.toHaveBeenCalled();
        act(() => {
          vi.advanceTimersByTime(PAIRING_SETTLE_MS / 2);
        });
        expect(close).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it("should stop waiting for a connection that does not come back", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const user = userEvent.setup({
          advanceTimers: vi.advanceTimersByTime,
        });
        const close = vi.fn();
        mockedPerformPairing.mockResolvedValue(paired);
        render(modal(close, false));

        await user.type(screen.getByLabelText("pairing.pinLabel"), "654321");
        await screen.findByText("pairing.finishing");

        // Finding the text above let a little time pass already.
        act(() => {
          vi.advanceTimersByTime(PAIRING_FINISH_TIMEOUT_MS / 2);
        });
        expect(close).not.toHaveBeenCalled();
        act(() => {
          vi.advanceTimersByTime(PAIRING_FINISH_TIMEOUT_MS / 2);
        });
        expect(close).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe("pairing over Bluetooth", () => {
    it("should name the Bluetooth link instead of an address", () => {
      render(
        <PairingModal
          isOpen={true}
          close={vi.fn()}
          address=""
          recordId={RECORD_ID}
          overBluetooth
          getPairingCall={() => vi.fn()}
        />,
      );

      expect(screen.getByText("pairing.overBluetooth")).toBeInTheDocument();
      expect(screen.queryByText("pairing.noAddress")).not.toBeInTheDocument();
    });

    it("should pair through the connected link without an address", async () => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const close = vi.fn();
      const call = vi.fn();
      mockedPerformPairingWithCarrier.mockResolvedValue({
        authToken: "ble-token",
        clientId: "client-ble",
        pairingKey: new Uint8Array([0x01, 0x02]),
      });

      render(
        <PairingModal
          isOpen={true}
          close={close}
          address=""
          recordId={RECORD_ID}
          overBluetooth
          getPairingCall={() => call}
        />,
      );

      await user.type(screen.getByLabelText("pairing.pinLabel"), "654321");

      await waitFor(() => {
        expect(mockedPerformPairingWithCarrier).toHaveBeenCalledTimes(1);
      });
      expect(mockedPerformPairingWithCarrier).toHaveBeenCalledWith(
        expect.anything(),
        "654321",
        expect.stringContaining("Pixel 8"),
      );
      expect(mockedPerformPairing).not.toHaveBeenCalled();
      await waitFor(async () => {
        await expect(
          credentialStore.get(credentialKeyForRecord(RECORD_ID)),
        ).resolves.toMatchObject({
          authToken: "ble-token",
          clientId: "client-ble",
          pairingKey: "0102",
        });
      });
      await waitFor(() => {
        expect(close).toHaveBeenCalledTimes(1);
      });
    });
  });

  describe("error handling", () => {
    it("should display localized error key for known PairingError kinds", async () => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      mockedPerformPairing.mockRejectedValue(
        new PairingError("wrong_pin", "wrong pin"),
      );

      render(
        <PairingModal
          isOpen={true}
          close={vi.fn()}
          address="192.168.1.10:7497"
          recordId={RECORD_ID}
        />,
      );

      // Single submission path via PinInput.onComplete (the 6th digit fires it).
      await user.type(screen.getByLabelText("pairing.pinLabel"), "000000");

      expect(
        await screen.findByText("pairing.error.wrong_pin"),
      ).toBeInTheDocument();
      expect(mockedPerformPairing).toHaveBeenCalledTimes(1);
    });

    it("should block repeat attempts until the rate-limit cooldown expires", async () => {
      vi.useFakeTimers();
      try {
        mockedPerformPairing.mockImplementation(() => {
          throw new PairingError("rate_limited", "too many requests", 429, 100);
        });

        render(
          <PairingModal
            isOpen={true}
            close={vi.fn()}
            address="192.168.1.10:7497"
            recordId={RECORD_ID}
          />,
        );

        fireEvent.input(screen.getByLabelText("pairing.pinLabel"), {
          target: { value: "123456" },
        });

        expect(screen.getByText("pairing.error.rate_limited")).toHaveAttribute(
          "role",
          "status",
        );
        const pairButton = screen.getByRole("button", {
          name: "pairing.startPairing",
        });
        expect(pairButton).toBeDisabled();

        expect(mockedPerformPairing).toHaveBeenCalledTimes(1);

        act(() => {
          vi.advanceTimersByTime(99);
        });
        expect(pairButton).toBeDisabled();

        act(() => {
          vi.advanceTimersByTime(151);
        });
        expect(pairButton).toBeEnabled();
        expect(
          screen.queryByText("pairing.error.rate_limited"),
        ).not.toBeInTheDocument();
      } finally {
        vi.useRealTimers();
      }
    });

    it("should display unknown error key for non-PairingError exceptions", async () => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      mockedPerformPairing.mockRejectedValue(new Error("kaboom"));

      render(
        <PairingModal
          isOpen={true}
          close={vi.fn()}
          address="192.168.1.10:7497"
          recordId={RECORD_ID}
        />,
      );

      // Single submission path via PinInput.onComplete (the 6th digit fires it).
      await user.type(screen.getByLabelText("pairing.pinLabel"), "999999");

      expect(
        await screen.findByText("pairing.error.unknown"),
      ).toBeInTheDocument();
      expect(mockedPerformPairing).toHaveBeenCalledTimes(1);
    });

    it("should not call close or onSuccess when pairing fails", async () => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const close = vi.fn();
      const onSuccess = vi.fn();
      mockedPerformPairing.mockRejectedValue(
        new PairingError("network", "no net"),
      );

      render(
        <PairingModal
          isOpen={true}
          close={close}
          address="192.168.1.10:7497"
          recordId={RECORD_ID}
          onSuccess={onSuccess}
        />,
      );

      // Single submission path via PinInput.onComplete (the 6th digit fires it).
      await user.type(screen.getByLabelText("pairing.pinLabel"), "555555");

      await screen.findByText("pairing.error.network");

      expect(mockedPerformPairing).toHaveBeenCalledTimes(1);
      expect(close).not.toHaveBeenCalled();
      expect(onSuccess).not.toHaveBeenCalled();
    });
  });

  describe("error reporting", () => {
    async function failPairingWith(error: Error, messageKey: string) {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      mockedPerformPairing.mockRejectedValue(error);
      render(
        <PairingModal
          isOpen={true}
          close={vi.fn()}
          address="192.168.1.10:7497"
          recordId={RECORD_ID}
        />,
      );
      await user.type(screen.getByLabelText("pairing.pinLabel"), "123456");
      expect(await screen.findByText(messageKey)).toBeInTheDocument();
    }

    function pairReports(loggerError: { mock: { calls: unknown[][] } }) {
      return loggerError.mock.calls.filter(
        (call) =>
          (call.at(-1) as { action?: string } | undefined)?.action === "pair",
      );
    }

    it.each([
      "wrong_pin",
      "pin_expired",
      "limit_reached",
      "session_unknown",
      "rate_limited",
      "no_pairing",
      "too_many_clients",
      "network",
    ] as const)("should not report an expected %s failure", async (kind) => {
      const loggerError = vi.spyOn(logger, "error");

      await failPairingWith(
        new PairingError(kind, "expected failure"),
        `pairing.error.${kind}`,
      );

      expect(pairReports(loggerError)).toHaveLength(0);
      loggerError.mockRestore();
    });

    it.each(["server_hmac_bad", "malformed", "unknown"] as const)(
      "should report an unexpected %s failure",
      async (kind) => {
        const loggerError = vi.spyOn(logger, "error");
        const error = new PairingError(kind, "unexpected failure");

        await failPairingWith(error, `pairing.error.${kind}`);

        expect(pairReports(loggerError)).toEqual([
          [
            "Pairing failed",
            error,
            expect.objectContaining({ severity: "error", kind }),
          ],
        ]);
        loggerError.mockRestore();
      },
    );

    it("should report a failure that is not a pairing error", async () => {
      const loggerError = vi.spyOn(logger, "error");

      await failPairingWith(
        new Error("storage unavailable"),
        "pairing.error.unknown",
      );

      expect(pairReports(loggerError)).toHaveLength(1);
      loggerError.mockRestore();
    });
  });
});
