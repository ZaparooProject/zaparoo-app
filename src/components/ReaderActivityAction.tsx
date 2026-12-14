import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/wui/Button";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { useAnnouncer } from "@/components/A11yAnnouncer";
import { CreateIcon, NfcIcon } from "@/lib/images";
import type { ReaderActivityState } from "@/components/ReaderActivityControl";
import { holdTagLabelKey } from "@/lib/writeMethod";
import type { WriteMethod } from "@/lib/writeNfcHook";

function messageKey(state: ReaderActivityState, method: WriteMethod | null) {
  return state === "error"
    ? "spinner.verifyFailedRetry"
    : state === "attention"
      ? "spinner.retapTag"
      : holdTagLabelKey(method);
}

/** Reader interaction sized and captioned like the other action-rail buttons. */
export function ReaderActivityAction({
  state,
  label,
  idleAriaLabel,
  preparing = false,
  preparingLabel,
  disabled = false,
  busy = false,
  onStart,
  onCancel,
  onRetry,
  writeMethod = null,
}: {
  state: ReaderActivityState;
  label: string;
  idleAriaLabel?: string;
  preparing?: boolean;
  preparingLabel?: string;
  disabled?: boolean;
  busy?: boolean;
  onStart: () => void;
  onCancel: () => void;
  onRetry: () => void;
  /** Where the waiting write goes; decides whether to ask for the phone. */
  writeMethod?: WriteMethod | null;
}) {
  const { t } = useTranslation();
  const { announce } = useAnnouncer();
  const message = state === "idle" ? null : messageKey(state, writeMethod);
  const previousMessage = useRef<string | null>(null);
  useEffect(() => {
    if (previousMessage.current === message) return;
    previousMessage.current = message;
    if (message) announce(t(message), "assertive");
  }, [message, t, announce]);
  const waiting = state === "waiting" || state === "attention";

  return (
    <Button
      label={
        waiting ? t("nav.cancel") : state === "error" ? t("scan.retry") : label
      }
      labelAlternatives={[label, t("nav.cancel"), t("scan.retry")]}
      aria-label={
        waiting
          ? t("reader.cancelAction")
          : state === "error"
            ? t("scan.retry")
            : preparing
              ? (preparingLabel ?? t("loading"))
              : (idleAriaLabel ?? label)
      }
      aria-pressed={waiting || undefined}
      aria-busy={waiting || preparing || undefined}
      icon={
        preparing ? (
          <LoadingSpinner size={20} decorative />
        ) : state === "idle" ? (
          <CreateIcon size="20" />
        ) : (
          <NfcIcon size={20} />
        )
      }
      variant="text"
      layout="responsive"
      className="wui-reader-action whitespace-nowrap"
      readerState={state === "idle" ? undefined : state}
      disabled={state === "idle" && (disabled || preparing || busy)}
      disabledAppearance={preparing || busy ? "busy" : "unavailable"}
      onClick={waiting ? onCancel : state === "error" ? onRetry : onStart}
    />
  );
}

/** Only re-tap and verification recovery need instructions beyond the caption. */
export function ReaderActivityStatus({
  state,
  onCancel,
}: {
  state: ReaderActivityState;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  if (state !== "attention" && state !== "error") return null;
  return (
    <div className="flex items-center gap-2 text-sm">
      <p
        className={
          state === "error"
            ? "text-error min-w-0 flex-1"
            : "text-warning min-w-0 flex-1 font-medium"
        }
      >
        {t(messageKey(state, null))}
      </p>
      {state === "error" && (
        <Button label={t("nav.cancel")} variant="text" onClick={onCancel} />
      )}
    </div>
  );
}
