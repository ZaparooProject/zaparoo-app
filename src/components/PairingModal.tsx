import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Device } from "@capacitor/device";
import { Capacitor } from "@capacitor/core";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { SlideModal } from "@/components/SlideModal";
import { Button } from "@/components/wui/Button";
import { TextInput } from "@/components/wui/TextInput";
import { PinInput } from "@/components/wui/PinInput";
import { parseDeviceAddress } from "@/lib/coreApi";
import {
  createRpcPairingCarrier,
  isExpectedPairingError,
  PAIRING_CLIENT_NAME_MAX_BYTES,
  PAIRING_REQUEST_INTERVAL_MS,
  performPairing,
  performPairingWithCarrier,
  PairingError,
  type RpcCall,
  type PairingErrorKind,
  truncateClientName,
} from "@/lib/crypto/pairing";
import {
  credentialKeyForRecord,
  credentialStore,
} from "@/lib/crypto/credentials";
import { connectionManager } from "@/lib/transport";
import { logger } from "@/lib/logger";
import { PairingGuide } from "@/components/PairingGuide";
import { guessPairingGuidePlatform } from "@/lib/pairingGuide";
import { useDeviceRegistry } from "@/lib/devices/deviceRegistry";

function safePlatform(): string {
  try {
    return Capacitor.getPlatform();
  } catch {
    return "";
  }
}

interface PairingModalProps {
  isOpen: boolean;
  close: () => void;
  /** Where the pairing handshake is sent over HTTP. */
  address: string;
  /** Pair over the device's Bluetooth link instead of HTTP. */
  overBluetooth?: boolean;
  /** The JSON-RPC call pairing uses over Bluetooth. */
  getPairingCall?: () => RpcCall | null;
  /** The device record the resulting credentials belong to. */
  recordId: string;
  onSuccess?: () => void;
  /**
   * Whether the device's connection is up. When given, the modal stays open
   * after a successful pairing until the connection it restarted is back.
   */
  connected?: boolean;
}

/** How long a connection that never dropped is given to show that it will. */
export const PAIRING_SETTLE_MS = 1500;
/** The longest the modal waits for the connection after pairing. */
export const PAIRING_FINISH_TIMEOUT_MS = 20000;

export function PairingModal({
  isOpen,
  close,
  address,
  overBluetooth = false,
  getPairingCall,
  recordId,
  onSuccess,
  connected,
}: PairingModalProps) {
  const { t } = useTranslation();

  const record = useDeviceRegistry((s) =>
    recordId ? s.records[recordId] : undefined,
  );
  const initialPlatform = guessPairingGuidePlatform({
    platform: record?.platform,
    names: [record?.name, record?.ble?.name],
  });

  const [pin, setPin] = useState("");
  const [clientName, setClientName] = useState("");
  const [isPairing, setIsPairing] = useState(false);
  const [errorKind, setErrorKind] = useState<PairingErrorKind | null>(null);
  const [retryAt, setRetryAt] = useState<number | null>(null);
  const [retrySeconds, setRetrySeconds] = useState(0);
  // Tracks an in-flight pair attempt so onComplete doesn't fire twice if the
  // user is still mid-submit when the 6th digit lands.
  const pairingInFlight = useRef(false);
  const [finishing, setFinishing] = useState(false);
  const sawReconnect = useRef(false);
  const closeRef = useRef(close);
  useEffect(() => {
    closeRef.current = close;
  }, [close]);

  // Pairing restarts the connection. The modal closes once it is back, so
  // the wait is spent here saying so instead of on a screen that looks idle.
  useEffect(() => {
    if (!finishing) return;
    if (!connected) {
      sawReconnect.current = true;
      return;
    }
    if (sawReconnect.current) {
      closeRef.current();
      return;
    }
    const timer = setTimeout(() => closeRef.current(), PAIRING_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [connected, finishing]);

  useEffect(() => {
    if (!finishing) return;
    const timer = setTimeout(
      () => closeRef.current(),
      PAIRING_FINISH_TIMEOUT_MS,
    );
    return () => clearTimeout(timer);
  }, [finishing]);
  const fallbackName = truncateClientName(
    t("pairing.defaultClientName", { platform: safePlatform() }),
  );
  const unknownName = t("pairing.unknownDeviceName");

  useEffect(() => {
    if (!isOpen) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- Clear transient form state when the modal closes.
      setPin("");
      setClientName("");
      setErrorKind(null);
      setRetryAt(null);
      setRetrySeconds(0);
      setIsPairing(false);
      setFinishing(false);
      sawReconnect.current = false;
      pairingInFlight.current = false;
      return;
    }
    // Prefill a sensible identifier when the modal opens so the user can see
    // what's about to be sent and edit it before pairing.
    let cancelled = false;
    if (Capacitor.isNativePlatform()) {
      Device.getInfo()
        .then((info) => {
          if (cancelled) return;
          const name = info.name || info.model || unknownName;
          const suggested = truncateClientName(name);
          setClientName((current) => (current ? current : suggested));
        })
        .catch(() => {
          if (cancelled) return;
          setClientName((current) => (current ? current : fallbackName));
        });
    } else {
      setClientName((current) => (current ? current : fallbackName));
    }
    return () => {
      cancelled = true;
    };
  }, [isOpen, fallbackName, unknownName]);

  useEffect(() => {
    if (retryAt === null) return;

    const updateCountdown = () => {
      const seconds = Math.max(0, Math.ceil((retryAt - Date.now()) / 1000));
      setRetrySeconds(seconds);
      if (seconds === 0) {
        setRetryAt(null);
        setErrorKind((current) =>
          current === "rate_limited" ? null : current,
        );
      }
    };

    const timer = window.setInterval(updateCountdown, 250);
    return () => window.clearInterval(timer);
  }, [retryAt]);

  const resolveClientName = useCallback(() => {
    return truncateClientName(clientName.trim() || fallbackName);
  }, [clientName, fallbackName]);

  const hasTarget = overBluetooth || address !== "";

  const handlePair = async (pinOverride?: string) => {
    const submittedPin = pinOverride ?? pin;
    if (!/^\d{6}$/.test(submittedPin) || !hasTarget || !recordId) return;
    if (pairingInFlight.current || retryAt !== null) return;
    pairingInFlight.current = true;
    setErrorKind(null);
    setIsPairing(true);
    try {
      const name = resolveClientName();
      const call = overBluetooth ? (getPairingCall?.() ?? null) : null;
      let result;
      if (call) {
        result = await performPairingWithCarrier(
          createRpcPairingCarrier(call),
          submittedPin,
          name,
        );
      } else {
        const { host, port } = parseDeviceAddress(address);
        result = await performPairing(host, port, submittedPin, name);
      }
      const hexKey = Array.from(result.pairingKey)
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
      // Pairing always belongs to the record we are connected through, so the
      // credential goes straight to the canonical key — there is no address to
      // migrate from.
      await credentialStore.set(credentialKeyForRecord(recordId), {
        authToken: result.authToken,
        pairingKey: hexKey,
        clientId: result.clientId,
        pairedAt: Date.now(),
      });
      connectionManager.clearEncryptionBlockActive();
      onSuccess?.();
      if (connected === undefined) close();
      else setFinishing(true);
    } catch (e) {
      if (e instanceof PairingError) {
        if (isExpectedPairingError(e)) {
          logger.warn("Pairing failed", e, { kind: e.kind });
        } else {
          logger.error("Pairing failed", e, {
            category: "connection",
            action: "pair",
            severity: "error",
            kind: e.kind,
          });
        }
        const retryAfterMs = e.retryAfterMs ?? PAIRING_REQUEST_INTERVAL_MS;
        setRetrySeconds(Math.max(1, Math.ceil(retryAfterMs / 1000)));
        setRetryAt(Date.now() + retryAfterMs);
        setErrorKind(e.kind);
      } else {
        logger.error("Pairing failed with unknown error", e, {
          category: "connection",
          action: "pair",
          severity: "error",
          kind: "unknown",
        });
        setRetrySeconds(Math.ceil(PAIRING_REQUEST_INTERVAL_MS / 1000));
        setRetryAt(Date.now() + PAIRING_REQUEST_INTERVAL_MS);
        setErrorKind("unknown");
      }
    } finally {
      setIsPairing(false);
      pairingInFlight.current = false;
    }
  };

  return (
    <SlideModal
      isOpen={isOpen}
      close={close}
      title={t("pairing.title")}
      footer={
        finishing ? undefined : (
          <Button
            label={isPairing ? t("pairing.pairing") : t("pairing.startPairing")}
            disabled={
              isPairing ||
              retryAt !== null ||
              pin.length !== 6 ||
              !hasTarget ||
              !recordId
            }
            disabledAppearance={
              isPairing || retryAt !== null ? "busy" : "unavailable"
            }
            onClick={() => void handlePair()}
            intent="primary"
            className="w-full"
          />
        )
      }
    >
      {finishing ? (
        <div className="flex flex-col items-center gap-4 py-8 text-center">
          <LoadingSpinner size={32} decorative />
          <p className="text-foreground" role="status">
            {t("pairing.finishing")}
          </p>
        </div>
      ) : (
        <div className="flex flex-col gap-4 py-4">
          <p className="text-muted-foreground text-sm">
            {t("pairing.description")}
          </p>

          {/* The modal stays mounted while closed, so a new device starts
              from its own guess rather than the last device's choice. */}
          <PairingGuide key={recordId} initialPlatform={initialPlatform} />

          {overBluetooth ? (
            <p className="text-foreground text-sm font-medium">
              {t("pairing.overBluetooth")}
            </p>
          ) : address ? (
            <p className="text-foreground text-sm font-medium break-all">
              {address}
            </p>
          ) : (
            <p className="text-muted-foreground text-sm">
              {t("pairing.noAddress")}
            </p>
          )}

          <TextInput
            label={t("pairing.clientNameLabel")}
            value={clientName}
            setValue={(v) => setClientName(truncateClientName(v))}
            maxLength={PAIRING_CLIENT_NAME_MAX_BYTES}
            disabled={isPairing}
          />

          <PinInput
            label={t("pairing.pinLabel")}
            value={pin}
            setValue={setPin}
            length={6}
            disabled={isPairing}
            onComplete={(value) => {
              void handlePair(value);
            }}
          />

          {errorKind && (
            <p
              className="text-error text-sm"
              role={errorKind === "rate_limited" ? "status" : "alert"}
            >
              {t(
                `pairing.error.${errorKind}`,
                errorKind === "rate_limited"
                  ? { count: Math.max(1, retrySeconds) }
                  : undefined,
              )}
            </p>
          )}
        </div>
      )}
    </SlideModal>
  );
}
