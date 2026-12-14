import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import toast from "react-hot-toast";
import { BackupConfirmModal } from "@/components/backups/BackupConfirmModal";
import { BackupDetailsModal } from "@/components/backups/BackupDetailsModal";
import { BackupRow } from "@/components/backups/BackupRow";
import { DelayedLoading } from "@/components/DelayedLoading";
import { InlineLoading } from "@/components/InlineLoading";
import { StatRow } from "@/components/StatRow";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { Badge } from "@/components/wui/Badge";
import { Button } from "@/components/wui/Button";
import { Card } from "@/components/wui/Card";
import { EmptyState } from "@/components/wui/EmptyState";
import { useActiveDeviceKey } from "@/hooks/useActiveDeviceKey";
import {
  backupQueryKey,
  formatBackupSize,
  getBackupActivityKey,
  getBackupErrorKey,
  getBackupErrorKind,
  getBackupOperationKind,
  getRemoteBackupRestorability,
  isBackupQueryKey,
  isPreRestoreBackup,
} from "@/lib/backups";
import { CoreAPI, isRequestCancelledError } from "@/lib/coreApi";
import { formatAppDateTime } from "@/lib/formatDate";
import { NextIcon } from "@/lib/images";
import { logger } from "@/lib/logger";
import type { BackupListItem, RemoteBackup } from "@/lib/models";
import { ConnectionState, useStatusStore } from "@/lib/store";

type RestoreTarget =
  | { source: "local"; name: string; createdAt: string }
  | { source: "cloud"; id: string; createdAt: string };

/**
 * A restore runs, Core answers, then Core restarts and every connection
 * drops. The page waits for the reconnect before reading backups again; the
 * restore's own response can be lost to that restart, in which case Core
 * leaves the result in the Inbox.
 */
type RestoreState =
  | { phase: "idle" }
  | { phase: "restoring"; createdAt: string }
  | { phase: "restarting"; createdAt: string; confirmed: boolean }
  | { phase: "finished"; createdAt: string; confirmed: boolean };

type ConfirmState =
  | { action: "delete"; backup: BackupListItem }
  | { action: "restore"; target: RestoreTarget; fromDetails?: BackupListItem };

// Some Cores restart without the socket ever reporting a drop; stop waiting
// for one after this long and read the backups again.
const RESTART_FALLBACK_MS = 90_000;
const ACTIVE_OPERATION_POLL_MS = 5_000;

function formatBackupDate(value: string): string {
  return formatAppDateTime(value) ?? value;
}

function reportBackupError(
  error: unknown,
  action: string,
  t: (key: string) => string,
) {
  const kind = getBackupErrorKind(error);
  if (kind === "unknown") {
    logger.error("Backup action failed", error, {
      category: "api",
      action,
      severity: "error",
    });
  } else {
    logger.warn(`Backup action ${action} refused: ${kind}`, error);
  }
  toast.error(t(getBackupErrorKey(error)));
}

export function BackupsManager(props: { connected: boolean }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const deviceKey = useActiveDeviceKey();
  const corePlatform = useStatusStore((state) => state.corePlatform);
  const connectionState = useStatusStore((state) => state.connectionState);
  const backupActivity = useStatusStore((state) => state.backupActivity);
  const localHeadingRef = useRef<HTMLHeadingElement>(null);

  const [details, setDetails] = useState<BackupListItem | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [restore, setRestore] = useState<RestoreState>({ phase: "idle" });
  const [cloudNoChanges, setCloudNoChanges] = useState(false);
  const sawConnectionDropRef = useRef(false);
  const focusLocalHeadingRef = useRef(false);

  // Core answers nothing but `busy` while a restore runs and restarts after
  // it, so backups are not read again until it is back.
  const restoreLocked =
    restore.phase === "restoring" || restore.phase === "restarting";
  const queriesEnabled = props.connected && !restoreLocked;

  const statusQuery = useQuery({
    queryKey: backupQueryKey(deviceKey, "status"),
    queryFn: ({ signal }) => CoreAPI.settingsBackupStatus(signal),
    enabled: queriesEnabled,
    refetchInterval: (query) =>
      query.state.data?.activeOperation ? ACTIVE_OPERATION_POLL_MS : false,
  });
  const linked = statusQuery.data?.remote.linked === true;
  const cloudAvailability = statusQuery.data?.remote.availability;

  const localQuery = useQuery({
    queryKey: backupQueryKey(deviceKey, "local"),
    queryFn: ({ signal }) => CoreAPI.settingsBackupList(signal),
    enabled: queriesEnabled,
  });
  const cloudQuery = useQuery({
    queryKey: backupQueryKey(deviceKey, "cloud"),
    queryFn: ({ signal }) => CoreAPI.settingsBackupRemoteList(signal),
    enabled: queriesEnabled && linked,
    retry: false,
  });

  const refreshBackups = () =>
    queryClient.invalidateQueries({
      predicate: (query) => isBackupQueryKey(query.queryKey),
    });

  const createLocal = useMutation({
    mutationFn: () => CoreAPI.settingsBackupCreate(),
    onSettled: () => void refreshBackups(),
    onError: (error) => reportBackupError(error, "backup.create", t),
  });
  const runCloud = useMutation({
    mutationFn: () => CoreAPI.settingsBackupRemoteRun(),
    onMutate: () => setCloudNoChanges(false),
    onSuccess: (result) => setCloudNoChanges(result.noChanges === true),
    onSettled: () => void refreshBackups(),
    onError: (error) => reportBackupError(error, "backup.remoteRun", t),
  });
  const deleteLocal = useMutation({
    mutationFn: (backup: BackupListItem) =>
      CoreAPI.settingsBackupDelete(backup.name),
    onSuccess: () => {
      setConfirm(null);
      setDetails(null);
      focusLocalHeadingRef.current = true;
      void refreshBackups();
    },
    onError: (error) => reportBackupError(error, "backup.delete", t),
  });
  const runRestore = useMutation({
    mutationFn: async (target: RestoreTarget) => {
      if (target.source === "local") {
        await CoreAPI.settingsBackupRestore(target.name);
      } else {
        await CoreAPI.settingsBackupRemoteRestore(target.id);
      }
    },
    onMutate: (target) => {
      sawConnectionDropRef.current = false;
      setConfirm(null);
      setDetails(null);
      setCloudNoChanges(false);
      setRestore({ phase: "restoring", createdAt: target.createdAt });
    },
    onSuccess: (_result, target) => {
      setRestore({
        phase: "restarting",
        createdAt: target.createdAt,
        confirmed: true,
      });
    },
    onError: (error, target) => {
      // The restart can close the connection before the answer arrives; the
      // restore carries on in Core.
      if (isRequestCancelledError(error)) {
        setRestore({
          phase: "restarting",
          createdAt: target.createdAt,
          confirmed: false,
        });
        return;
      }
      setRestore({ phase: "idle" });
      reportBackupError(error, "backup.restore", t);
    },
  });

  // The deleted backup's row is gone, so focus moves to the list heading once
  // the confirm sheet has closed and handed focus back.
  useEffect(() => {
    if (!focusLocalHeadingRef.current || confirm !== null) return;
    focusLocalHeadingRef.current = false;
    localHeadingRef.current?.focus();
  }, [confirm]);

  useEffect(() => {
    if (!restoreLocked) return;
    if (connectionState !== ConnectionState.CONNECTED) {
      sawConnectionDropRef.current = true;
      return;
    }
    if (restore.phase === "restarting" && sawConnectionDropRef.current) {
      setRestore({ ...restore, phase: "finished" });
      void refreshBackups();
    }
    // refreshBackups only closes over the stable query client.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connectionState, restore, restoreLocked]);

  useEffect(() => {
    if (restore.phase !== "restarting") return;
    const timeout = window.setTimeout(() => {
      setRestore({ ...restore, phase: "finished" });
      void refreshBackups();
    }, RESTART_FALLBACK_MS);
    return () => window.clearTimeout(timeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [restore]);

  const remoteRunning = runCloud.isPending;
  const localCreating = createLocal.isPending;
  const runningKind =
    restore.phase === "restoring"
      ? "restore"
      : localCreating || remoteRunning
        ? "backup"
        : deleteLocal.isPending
          ? "delete"
          : getBackupOperationKind(
              backupActivity?.operation ?? statusQuery.data?.activeOperation,
            );
  const busy = restoreLocked || runningKind !== null;
  const actionsDisabled = busy || !props.connected;

  let statusText: string | null = null;
  if (restore.phase === "restarting") {
    statusText = t("settings.backups.restarting");
  } else if (runningKind) {
    statusText = t(getBackupActivityKey(runningKind, backupActivity));
  } else if (restore.phase === "finished") {
    statusText = restore.confirmed
      ? t("settings.backups.restored", {
          date: formatBackupDate(restore.createdAt),
        })
      : t("settings.backups.restartedCheckInbox");
  }

  const openRestoreConfirm = (
    target: RestoreTarget,
    fromDetails?: BackupListItem,
  ) => {
    setDetailsOpen(false);
    setConfirm({ action: "restore", target, fromDetails });
  };

  const cancelConfirm = () => {
    const returnTo =
      confirm?.action === "delete"
        ? confirm.backup
        : confirm?.action === "restore"
          ? confirm.fromDetails
          : undefined;
    setConfirm(null);
    if (returnTo) {
      setDetails(returnTo);
      setDetailsOpen(true);
    }
  };

  const localBackups = localQuery.data ?? [];
  const cloud = cloudQuery.data;

  return (
    <>
      <div role="status" className="empty:hidden">
        {statusText && (
          <p className="text-muted-foreground flex items-center gap-2 text-sm">
            {busy && <LoadingSpinner size={16} decorative />}
            <span>{statusText}</span>
          </p>
        )}
      </div>
      <div className="settings-panel-layout">
        <Card>
          <section
            className="flex flex-col gap-4"
            aria-labelledby="local-backups-heading"
          >
            <h2
              id="local-backups-heading"
              ref={localHeadingRef}
              tabIndex={-1}
              className="text-foreground text-lg font-semibold focus:outline-none"
            >
              {t("settings.backups.localTitle")}
            </h2>
            <Button
              variant="secondary"
              className="w-full"
              label={t("settings.backups.backUpNow")}
              onClick={() => createLocal.mutate()}
              disabled={actionsDisabled}
              disabledAppearance={busy ? "busy" : "unavailable"}
            />
            {localQuery.isPending ? (
              <DelayedLoading>
                <InlineLoading className="py-4" />
              </DelayedLoading>
            ) : localQuery.isError ? (
              <p className="text-muted-foreground text-sm" role="alert">
                {t(getBackupErrorKey(localQuery.error))}
              </p>
            ) : localBackups.length === 0 ? (
              <EmptyState
                size="compact"
                title={t("settings.backups.localEmpty")}
              />
            ) : (
              <ul aria-labelledby="local-backups-heading">
                {localBackups.map((backup) => (
                  <BackupRow
                    key={backup.name}
                    title={formatBackupDate(backup.createdAt)}
                    details={formatBackupSize(backup.size)}
                    badge={
                      isPreRestoreBackup(backup.name) ? (
                        <Badge>{t("settings.backups.beforeRestore")}</Badge>
                      ) : undefined
                    }
                    disabled={restoreLocked}
                    onOpen={() => {
                      setDetails(backup);
                      setDetailsOpen(true);
                    }}
                  />
                ))}
              </ul>
            )}
          </section>
        </Card>

        <Card>
          <section
            className="flex flex-col gap-4"
            aria-labelledby="cloud-backups-heading"
          >
            <h2
              id="cloud-backups-heading"
              className="text-foreground text-lg font-semibold"
            >
              {t("settings.backups.cloudTitle")}
            </h2>
            {statusQuery.isPending ? (
              <DelayedLoading>
                <InlineLoading className="py-4" />
              </DelayedLoading>
            ) : statusQuery.isError && !statusQuery.data ? (
              <p className="text-muted-foreground text-sm" role="alert">
                {t(getBackupErrorKey(statusQuery.error))}
              </p>
            ) : !linked ? (
              <>
                <p className="text-muted-foreground text-sm">
                  {t("settings.backups.cloudLinkRequired")}
                </p>
                <Link to="/settings/online" className="settings-nav-row">
                  <span>{t("settings.backups.openOnline")}</span>
                  <span aria-hidden="true" className="shrink-0">
                    <NextIcon size="20" />
                  </span>
                </Link>
              </>
            ) : (
              <>
                <div className="flex flex-col gap-2">
                  <Button
                    variant="secondary"
                    className="w-full"
                    label={t("settings.backups.backUpNow")}
                    onClick={() => runCloud.mutate()}
                    disabled={
                      actionsDisabled || cloudAvailability === "unavailable"
                    }
                    disabledAppearance={busy ? "busy" : "unavailable"}
                  />
                  {cloudAvailability === "unavailable" && (
                    <p className="text-muted-foreground text-sm">
                      {t("online.features.requiresWarp")}
                    </p>
                  )}
                  {cloudNoChanges && (
                    <p className="text-muted-foreground text-sm">
                      {t("settings.backups.noChanges")}
                    </p>
                  )}
                </div>
                {cloud && cloud.storageQuotaBytes > 0 && (
                  <StatRow label={t("settings.backups.storage")}>
                    {t("settings.backups.storageValue", {
                      used: formatBackupSize(cloud.storageUsedBytes),
                      total: formatBackupSize(cloud.storageQuotaBytes),
                    })}
                  </StatRow>
                )}
                {cloudQuery.isPending ? (
                  <DelayedLoading>
                    <InlineLoading className="py-4" />
                  </DelayedLoading>
                ) : cloudQuery.isError ? (
                  <p className="text-muted-foreground text-sm" role="alert">
                    {t(getBackupErrorKey(cloudQuery.error))}
                  </p>
                ) : !cloud || cloud.items.length === 0 ? (
                  <EmptyState
                    size="compact"
                    title={t("settings.backups.cloudEmpty")}
                  />
                ) : (
                  <ul aria-labelledby="cloud-backups-heading">
                    {cloud.items.map((backup) => (
                      <CloudBackupRow
                        key={backup.id}
                        backup={backup}
                        corePlatform={corePlatform}
                        disabled={restoreLocked}
                        onOpen={() =>
                          openRestoreConfirm({
                            source: "cloud",
                            id: backup.id,
                            createdAt: backup.createdAt,
                          })
                        }
                      />
                    ))}
                  </ul>
                )}
              </>
            )}
          </section>
        </Card>
      </div>

      <BackupDetailsModal
        backup={details}
        isOpen={detailsOpen}
        actionsDisabled={actionsDisabled}
        onClose={() => setDetailsOpen(false)}
        onDelete={(backup) => {
          setDetailsOpen(false);
          setConfirm({ action: "delete", backup });
        }}
        onRestore={(backup) =>
          openRestoreConfirm(
            {
              source: "local",
              name: backup.name,
              createdAt: backup.createdAt,
            },
            backup,
          )
        }
      />

      <BackupConfirmModal
        isOpen={confirm?.action === "delete"}
        title={t("settings.backups.deleteConfirmTitle")}
        message={t("settings.backups.deleteConfirmMessage", {
          date:
            confirm?.action === "delete"
              ? formatBackupDate(confirm.backup.createdAt)
              : "",
        })}
        confirmLabel={t("settings.backups.delete")}
        intent="destructive"
        pending={deleteLocal.isPending}
        confirmDisabled={actionsDisabled}
        onConfirm={() => {
          if (confirm?.action === "delete") deleteLocal.mutate(confirm.backup);
        }}
        onCancel={cancelConfirm}
      />

      <BackupConfirmModal
        isOpen={confirm?.action === "restore"}
        title={t("settings.backups.restoreConfirmTitle")}
        message={t("settings.backups.restoreConfirmMessage", {
          date:
            confirm?.action === "restore"
              ? formatBackupDate(confirm.target.createdAt)
              : "",
        })}
        note={t("settings.backups.restoreConfirmNote")}
        confirmLabel={t("settings.backups.restore")}
        intent="primary"
        pending={runRestore.isPending}
        confirmDisabled={actionsDisabled}
        onConfirm={() => {
          if (confirm?.action === "restore") runRestore.mutate(confirm.target);
        }}
        onCancel={cancelConfirm}
      />
    </>
  );
}

function CloudBackupRow(props: {
  backup: RemoteBackup;
  corePlatform: string | null;
  disabled: boolean;
  onOpen: () => void;
}) {
  const { t } = useTranslation();
  const { backup } = props;
  const restorability = getRemoteBackupRestorability(
    backup,
    props.corePlatform,
  );
  const source = backup.sourceDevice?.current
    ? t("settings.backups.thisDevice")
    : backup.sourceDevice?.name;
  const size = formatBackupSize(backup.sizeBytes);

  return (
    <BackupRow
      title={formatBackupDate(backup.createdAt)}
      details={
        source ? t("settings.backups.sizeAndSource", { size, source }) : size
      }
      unavailableReason={
        restorability === "incompatible"
          ? t("settings.backups.needsNewerCore")
          : restorability === "otherPlatform"
            ? t("settings.backups.otherPlatform")
            : undefined
      }
      disabled={props.disabled}
      onOpen={props.onOpen}
    />
  );
}
