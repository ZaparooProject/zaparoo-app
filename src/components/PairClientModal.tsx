import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { SlideModal } from "@/components/SlideModal";
import { Button } from "@/components/wui/Button";
import { CoreAPI, CoreApiError } from "@/lib/coreApi";
import { logger } from "@/lib/logger";
import { useStatusStore } from "@/lib/store";

type Phase =
  | { kind: "starting" }
  | { kind: "showing"; pin: string; expiresAtMs: number; startedAt: number }
  | { kind: "error"; key: "pairClient.startFailed" | "pairClient.notLocal" };

type StartResult = { pin: string; expiresAt: number };

const CENTERED_STATUS = "flex flex-col items-center gap-4 py-8 text-center";

function formatRemaining(expiresAtMs: number, now: number): string {
  const remaining = Math.max(0, expiresAtMs - now);
  const minutes = Math.floor(remaining / 60000);
  const seconds = Math.floor((remaining % 60000) / 1000);
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

/**
 * Shows a pairing PIN so a phone can pair with this Core. Only reachable when
 * Core treats this connection as localhost, which is the only place
 * `clients.pair.start` is allowed.
 */
export function PairClientModal({
  isOpen,
  close,
}: {
  isOpen: boolean;
  close: () => void;
}) {
  const { t } = useTranslation();
  const [phase, setPhase] = useState<Phase>({ kind: "starting" });
  const [now, setNow] = useState(() => Date.now());
  const pairedEvent = useStatusStore((s) => s.clientsPairedEvent);

  // Refs are only read or written from callbacks and effects, never during
  // render.
  const openRef = useRef(isOpen);
  const inflightRef = useRef<Promise<StartResult> | null>(null);
  const hasActivePinRef = useRef(false);

  const isPaired =
    phase.kind === "showing" &&
    !!pairedEvent &&
    pairedEvent.receivedAt >= phase.startedAt;
  const isExpired = phase.kind === "showing" && now >= phase.expiresAtMs;

  // Start a pairing request, reusing the in-flight one so a StrictMode
  // double-mount does not send a second `clients.pair.start` (Core answers
  // "busy" while a PIN is already pending). The resolution handler reads
  // openRef so a PIN that resolves after close is given back exactly once.
  const runStart = useCallback(() => {
    if (inflightRef.current) return;
    const promise = CoreAPI.clientsPairStart();
    inflightRef.current = promise;
    promise
      .then((result) => {
        inflightRef.current = null;
        if (!openRef.current) {
          // The modal closed while the PIN was pending: give it back.
          void CoreAPI.clientsPairCancel().catch(() => undefined);
          return;
        }
        setNow(Date.now());
        setPhase({
          kind: "showing",
          pin: result.pin,
          // Core sends unix seconds.
          expiresAtMs: result.expiresAt * 1000,
          startedAt: Date.now(),
        });
      })
      .catch((error) => {
        inflightRef.current = null;
        if (!openRef.current) return;
        if (error instanceof CoreApiError && error.category === "forbidden") {
          setPhase({ kind: "error", key: "pairClient.notLocal" });
        } else {
          logger.warn("Could not start pairing", error, {
            category: "pairing",
          });
          setPhase({ kind: "error", key: "pairClient.startFailed" });
        }
      });
  }, []);

  // Reset to the spinner when the modal reopens over a stale phase. This is
  // the documented adjust-state-on-prop-change pattern, done during render.
  const [prevIsOpen, setPrevIsOpen] = useState(isOpen);
  if (isOpen !== prevIsOpen) {
    setPrevIsOpen(isOpen);
    if (isOpen) setPhase({ kind: "starting" });
  }

  // Unmounting counts as closing, so a PIN that resolves after the owner
  // leaves is given back. StrictMode's replay sets it again before the
  // reused request resolves.
  useEffect(() => {
    openRef.current = isOpen;
    return () => {
      openRef.current = false;
    };
  }, [isOpen]);

  // Start on open; on close, give back a PIN that is still live. Closing
  // after pairing or expiry keeps what Core already decided.
  useEffect(() => {
    if (!isOpen) return;
    runStart();
    return () => {
      if (hasActivePinRef.current) {
        void CoreAPI.clientsPairCancel().catch(() => undefined);
      }
    };
  }, [isOpen, runStart]);

  // Track whether a cancellable PIN is live for the close cleanup above.
  useEffect(() => {
    hasActivePinRef.current =
      phase.kind === "showing" && !isPaired && !isExpired;
  }, [phase, isPaired, isExpired]);

  // Countdown while a PIN is showing. Expiry needs no cancel: Core already
  // expired the PIN itself.
  useEffect(() => {
    if (!isOpen || phase.kind !== "showing" || isPaired || isExpired) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [isOpen, phase.kind, isPaired, isExpired]);

  const footer = isPaired ? (
    <Button
      intent="primary"
      label={t("pairClient.done")}
      onClick={close}
      className="w-full"
    />
  ) : isExpired ? (
    <Button
      intent="primary"
      label={t("pairClient.newPin")}
      onClick={() => {
        setPhase({ kind: "starting" });
        runStart();
      }}
      className="w-full"
    />
  ) : phase.kind === "error" && phase.key === "pairClient.startFailed" ? (
    <Button
      variant="secondary"
      label={t("scan.retry")}
      onClick={() => {
        setPhase({ kind: "starting" });
        runStart();
      }}
      className="w-full"
    />
  ) : undefined;

  return (
    <SlideModal
      isOpen={isOpen}
      close={close}
      title={t("pairClient.title")}
      footer={footer}
    >
      <div className="flex flex-col gap-4 py-4">
        {phase.kind === "showing" ? (
          isPaired ? (
            <div className={CENTERED_STATUS}>
              <p
                role="status"
                className="text-foreground text-lg font-semibold"
              >
                {pairedEvent?.clientName
                  ? t("pairClient.paired", { name: pairedEvent.clientName })
                  : t("pairClient.pairedUnnamed")}
              </p>
            </div>
          ) : isExpired ? (
            <div className={CENTERED_STATUS}>
              <p role="status">{t("pairClient.expired")}</p>
            </div>
          ) : (
            <>
              <p className="text-muted-foreground text-sm">
                {t("pairClient.instructions")}
              </p>
              <p className="text-foreground text-center text-3xl font-bold tracking-widest tabular-nums">
                <span className="sr-only">{t("pairClient.pinLabel")} </span>
                <span>
                  {phase.pin.slice(0, 3)} {phase.pin.slice(3)}
                </span>
              </p>
              <p className="text-muted-foreground text-center text-sm">
                {t("pairClient.expiresIn", {
                  time: formatRemaining(phase.expiresAtMs, now),
                })}
              </p>
            </>
          )
        ) : phase.kind === "starting" ? (
          <div className={CENTERED_STATUS}>
            <LoadingSpinner size={32} decorative />
            <p role="status">{t("pairClient.starting")}</p>
          </div>
        ) : (
          <p className="text-error text-sm" role="alert">
            {t(phase.key)}
          </p>
        )}
      </div>
    </SlideModal>
  );
}
