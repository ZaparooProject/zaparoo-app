import type { QueryKey } from "@tanstack/react-query";
import i18next from "i18next";
import { CoreApiError, isRequestCancelledError } from "./coreApi";
import type { BackupActivity } from "./store";
import type { BackupStateParams, RemoteBackup } from "./models";

/**
 * Backup queries live under the device's settings key, next to the
 * `settings.backup.status` query on the Online page:
 * `["settings", deviceKey, "backup", ...]`.
 */
export function backupQueryKey(
  deviceKey: string,
  ...parts: (string | number)[]
): QueryKey {
  return ["settings", deviceKey, "backup", ...parts];
}

export function isBackupQueryKey(queryKey: QueryKey): boolean {
  return queryKey[0] === "settings" && queryKey[2] === "backup";
}

export function parseBackupState(params: unknown): BackupStateParams | null {
  if (params === null || typeof params !== "object" || Array.isArray(params)) {
    return null;
  }
  const value = params as Record<string, unknown>;
  if (
    typeof value.paused !== "boolean" ||
    typeof value.throttled !== "boolean" ||
    (value.operation !== undefined && typeof value.operation !== "string") ||
    (value.finished !== undefined && typeof value.finished !== "boolean")
  ) {
    return null;
  }
  return {
    operation: value.operation as string | undefined,
    paused: value.paused,
    throttled: value.throttled,
    finished: value.finished as boolean | undefined,
  };
}

export type BackupOperationKind = "backup" | "restore" | "delete";

/** Groups Core's operation kinds (`local-create`, `remote-upload`, ...). */
export function getBackupOperationKind(
  operation: string | undefined,
): BackupOperationKind | null {
  if (!operation) return null;
  if (operation.endsWith("restore") || operation === "restore-recovery") {
    return "restore";
  }
  if (operation === "local-delete") return "delete";
  if (operation === "local-create" || operation === "remote-upload") {
    return "backup";
  }
  // local-inspect is a read and isn't shown as running work.
  return null;
}

/**
 * Translation key for a running operation, with the pace from `backup.state`
 * when a game is running.
 */
export function getBackupActivityKey(
  kind: BackupOperationKind,
  activity: BackupActivity | null,
): string {
  if (kind === "delete") return "settings.backups.activity.deleting";
  const pace = activity?.paused
    ? "Paused"
    : activity?.throttled
      ? "Slowed"
      : "";
  return kind === "restore"
    ? `settings.backups.activity.restoring${pace}`
    : `settings.backups.activity.backingUp${pace}`;
}

export function isPreRestoreBackup(name: string): boolean {
  return name.endsWith("-pre-restore.zip");
}

export type RemoteBackupRestorability =
  | "restorable"
  | "incompatible"
  | "otherPlatform";

/** Core refuses newer-schema snapshots and snapshots from another platform. */
export function getRemoteBackupRestorability(
  backup: RemoteBackup,
  corePlatform: string | null,
): RemoteBackupRestorability {
  if (backup.incompatible) return "incompatible";
  if (backup.platform && corePlatform && backup.platform !== corePlatform) {
    return "otherPlatform";
  }
  return "restorable";
}

export type BackupErrorKind =
  | "busy"
  | "restoreInProgress"
  | "restartRequired"
  | "mediaActive"
  | "unlinked"
  | "needsWarp"
  | "rateLimited"
  | "quotaExceeded"
  | "needsNewer"
  | "diskSpace"
  | "forbidden"
  | "notFound"
  | "connectionLost"
  | "unknown";

// Core reports most cloud failures as `internal` and Cores before 2.25 send no
// category at all, so the message text is the only way to tell them apart.
// Checked in order; the more specific causes come first.
const MESSAGE_PATTERNS: [RegExp, BackupErrorKind][] = [
  [/restore is in progress/i, "restoreInProgress"],
  [/until zaparoo restarts|restart required/i, "restartRequired"],
  [/media is active/i, "mediaActive"],
  [/unlinked|not linked/i, "unlinked"],
  [/not available for this account/i, "needsWarp"],
  [/quota exceeded/i, "quotaExceeded"],
  [/rate limit|too many requests/i, "rateLimited"],
  [/newer|incompatible|schema version/i, "needsNewer"],
  [/no space|disk space|not enough space|insufficient space/i, "diskSpace"],
  [/require a local or admin client/i, "forbidden"],
  [/not found|no such file/i, "notFound"],
  [/busy|has been running since|media is launching/i, "busy"],
];

export function getBackupErrorKind(error: unknown): BackupErrorKind {
  if (isRequestCancelledError(error)) return "connectionLost";
  if (error instanceof CoreApiError) {
    const data =
      error.data !== null && typeof error.data === "object"
        ? (error.data as Record<string, unknown>)
        : {};
    if (data.reason === "restore_in_progress") return "restoreInProgress";
    if (data.reason === "restart_required") return "restartRequired";
    if (error.category === "forbidden") return "forbidden";
    if (error.category === "not_found") return "notFound";
  }
  const message = error instanceof Error ? error.message : "";
  for (const [pattern, kind] of MESSAGE_PATTERNS) {
    if (pattern.test(message)) return kind;
  }
  if (error instanceof CoreApiError && error.category === "busy") {
    return "busy";
  }
  return "unknown";
}

export function getBackupErrorKey(error: unknown): string {
  return `settings.backups.errors.${getBackupErrorKind(error)}`;
}

const BYTE_UNITS = ["B", "KB", "MB", "GB", "TB"] as const;

/** A byte count in the app language, in 1024-based units (e.g. "4.2 MB"). */
export function formatBackupSize(bytes: number): string {
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= 1024 && unit < BYTE_UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const language = i18next.resolvedLanguage ?? i18next.language ?? undefined;
  const options = { maximumFractionDigits: unit === 0 || value >= 10 ? 0 : 1 };
  let number: string;
  try {
    number = new Intl.NumberFormat(language, options).format(value);
  } catch {
    number = new Intl.NumberFormat(undefined, options).format(value);
  }
  return `${number} ${BYTE_UNITS[unit]}`;
}
