import type { ReactNode } from "react";
import classNames from "classnames";
import { useHapticPress } from "@/hooks/useHapticPress";
import { NextIcon } from "@/lib/images";

/**
 * A backup in a Backups list: its date, then size and source on a muted line.
 * A backup that can't be restored here stays listed but disabled, with the
 * reason on its own line.
 */
export function BackupRow(props: {
  title: string;
  details: string;
  badge?: ReactNode;
  /** Why the backup can't be restored on this device; disables the row. */
  unavailableReason?: string;
  disabled?: boolean;
  onOpen: () => void;
}) {
  const handleHapticPress = useHapticPress();
  const unavailable = props.unavailableReason !== undefined;
  const disabled = unavailable || props.disabled;

  return (
    <li className="border-border border-b border-solid last:border-b-0">
      <button
        type="button"
        onPointerUp={disabled ? undefined : handleHapticPress}
        onClick={props.onOpen}
        disabled={disabled}
        className={classNames(
          "focus-visible:ring-ring flex w-full flex-row items-center justify-between gap-3 px-1 py-3 text-left focus-visible:ring-2 focus-visible:outline-none disabled:cursor-not-allowed",
          { "opacity-60": unavailable },
        )}
      >
        <span className="flex min-w-0 flex-col gap-1">
          <span className="flex flex-wrap items-center gap-2">
            <span className="font-medium wrap-anywhere">{props.title}</span>
            {props.badge}
          </span>
          <span className="text-muted-foreground text-sm wrap-anywhere">
            {props.details}
          </span>
          {unavailable && (
            <span className="text-muted-foreground text-sm wrap-anywhere">
              {props.unavailableReason}
            </span>
          )}
        </span>
        {!unavailable && (
          <span aria-hidden="true" className="text-muted-foreground shrink-0">
            <NextIcon size="20" />
          </span>
        )}
      </button>
    </li>
  );
}
