import { useCallback, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import toast from "react-hot-toast";
import { DeviceLinkButton } from "@/components/DeviceLinkButton";
import { SlideModal } from "@/components/SlideModal";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/wui/Button";
import { Card } from "@/components/wui/Card";
import { ModalActionBar } from "@/components/wui/ModalActionBar";
import { SettingHelp } from "@/components/wui/SettingHelp";
import { ToggleSwitch } from "@/components/wui/ToggleSwitch";
import { useClientCapability } from "@/hooks/useClientCapability";
import { useCoreFeature } from "@/hooks/useCoreFeature";
import type { DeviceLinkState } from "@/hooks/useDeviceLinking";
import { CoreAPI, CoreApiError } from "@/lib/coreApi";
import {
  parsedEndpointForRecord,
  useDeviceRegistry,
  type DeviceRegistrySnapshot,
} from "@/lib/devices/deviceRegistry";
import { logger } from "@/lib/logger";
import { useStatusStore } from "@/lib/store";
import {
  ClientCapability,
  type BackupAttempt,
  type BackupProtection,
  type BackupStatusEntry,
  type ClientsCurrentResponse,
  type RemoteControlState,
  type UpdateSettingsRequest,
} from "@/lib/models";
import { Select } from "@/components/wui/Select";
import { Checkbox } from "@/components/ui/checkbox";
import { useHaptics } from "@/hooks/useHaptics";
import { useCoreSettingsQueryKey } from "@/hooks/useCoreSettingsUpdate";
import { formatAppDate } from "@/lib/formatDate";
import { StatRow } from "@/components/StatRow";

interface OnlineDeviceSetupProps {
  connected: boolean;
  warpActive: boolean | null;
  /** Opens sign-in when an unlinked device needs an account to link. */
  onSignIn?: () => void;
}

const FAST_AVAILABILITY_POLL_COUNT = 3;

// Core's rejections for a client that is neither localhost nor an admin.
const ONLINE_SETTINGS_PERMISSION_MESSAGES = [
  "online settings require a local or admin client",
  "unlink requires a local or admin client",
  "client role does not permit this method",
] as const;

const REMOTE_STATES_WITH_DETAILS: ReadonlySet<RemoteControlState> = new Set([
  "credential_rejected",
]);

/**
 * Whether the active device is dialled over loopback, which Core treats as a
 * local client.
 */
function selectConnectsOverLoopback(snapshot: DeviceRegistrySnapshot): boolean {
  const record = snapshot.activeRecordId
    ? snapshot.records[snapshot.activeRecordId]
    : null;
  const host = parsedEndpointForRecord(record)?.host ?? "";
  return (
    host === "localhost" || host === "::1" || /^127(\.\d{1,3}){3}$/.test(host)
  );
}

/**
 * Core only accepts Online settings writes from localhost or an admin client,
 * which is narrower than `settings.write`: an unpaired remote client holds that
 * capability on Core 2.16, as does a legacy client on some Core 2.17 platforms.
 * Core 2.17+ reports the authority as `access`. Core 2.16 does not, and there
 * only a paired admin or a loopback connection passes.
 */
function canWriteOnlineSettings(
  client: ClientsCurrentResponse | null,
  connectsOverLoopback: boolean,
): boolean {
  if (!client) return false;
  if (client.access !== undefined) {
    return client.access === "localhost" || client.access === "admin";
  }
  return client.role === "admin" || connectsOverLoopback;
}

function isOnlineSettingsPermissionError(error: unknown): boolean {
  return (
    error instanceof CoreApiError &&
    ONLINE_SETTINGS_PERMISSION_MESSAGES.some((message) =>
      error.message.includes(message),
    )
  );
}

export function OnlineDeviceSetup({
  connected,
  warpActive,
  onSignIn,
}: OnlineDeviceSetupProps) {
  const { t } = useTranslation();
  const { impact } = useHaptics();
  const router = useRouter();
  const queryClient = useQueryClient();
  const remoteControlFeature = useCoreFeature("onlineRemoteControl", {
    requireKnownSupport: true,
  });
  const librarySyncFeature = useCoreFeature("onlineLibrarySync", {
    requireKnownSupport: true,
  });
  const [unlinkOpen, setUnlinkOpen] = useState(false);
  const hasSettingsWriteCapability = useClientCapability(
    ClientCapability.SettingsWrite,
  );
  const currentClient = useStatusStore((state) => state.currentClient);
  const connectsOverLoopback = useDeviceRegistry(selectConnectsOverLoopback);
  const canWriteCoreSettings =
    hasSettingsWriteCapability &&
    canWriteOnlineSettings(currentClient, connectsOverLoopback);
  const [linkState, setLinkState] = useState<DeviceLinkState>(
    connected ? "checking" : "unavailable",
  );
  const featuresHeadingRef = useRef<HTMLHeadingElement>(null);
  const previousLinkStateRef = useRef(linkState);
  const linked = connected && linkState === "linked";
  const featuresPending =
    connected && (linkState === "checking" || linkState === "linking");

  const [linkedPromptOpen, setLinkedPromptOpen] = useState(false);
  const focusFeaturesHeading = useCallback(() => {
    requestAnimationFrame(() => {
      featuresHeadingRef.current?.focus({ preventScroll: true });
    });
  }, []);
  // The link button the dialog would restore focus to is gone by now, so
  // closing lands on the feature switches instead.
  const closeLinkedPrompt = () => {
    setLinkedPromptOpen(false);
    focusFeaturesHeading();
  };

  const handleLinkStateChange = useCallback(
    (next: DeviceLinkState) => {
      // Only a link the user just made reacts; the initial status check
      // resolving to linked must leave focus on the page heading.
      const becameLinked =
        next === "linked" && previousLinkStateRef.current === "linking";
      previousLinkStateRef.current = next;
      setLinkState(next);
      if (!becameLinked) return;
      // Core turns every Online feature off on a new link, so this is where
      // people choose what to turn back on.
      if (canWriteCoreSettings) {
        setLinkedPromptOpen(true);
      } else {
        focusFeaturesHeading();
      }
    },
    [canWriteCoreSettings, focusFeaturesHeading],
  );

  const settingsQueryKey = useCoreSettingsQueryKey();
  const settingsQuery = useQuery({
    queryKey: settingsQueryKey,
    queryFn: () => CoreAPI.settings(),
    enabled: connected && linked && canWriteCoreSettings,
  });
  const backupStatusQuery = useQuery({
    queryKey: [...settingsQueryKey, "backup", "status"],
    queryFn: () => CoreAPI.settingsBackupStatus(),
    enabled: connected && linked,
    refetchInterval: (query) => {
      if (warpActive === true) return false;
      const availability = query.state.data?.remote.availability;
      if (availability === undefined || availability === "unknown") {
        return query.state.dataUpdateCount < FAST_AVAILABILITY_POLL_COUNT
          ? 3000
          : 15_000;
      }
      return availability === "unavailable" ? 15_000 : false;
    },
  });

  const remoteActivityQuery = useQuery({
    queryKey: ["remote", "activity"],
    queryFn: ({ signal }) => CoreAPI.remoteActivity(signal),
    enabled:
      connected &&
      linked &&
      canWriteCoreSettings &&
      remoteControlFeature.available,
    refetchInterval: 15_000,
  });

  const updateSettings = useMutation({
    mutationFn: (params: UpdateSettingsRequest) =>
      CoreAPI.settingsUpdate(params),
    onSuccess: () => {
      void settingsQuery.refetch();
      void backupStatusQuery.refetch();
      if (remoteControlFeature.available) void remoteActivityQuery.refetch();
    },
    onError: (error) => {
      if (isOnlineSettingsPermissionError(error)) {
        logger.warn("Core rejected Online settings for this client", error);
        toast.error(t("online.features.adminRequired"));
        return;
      }
      logger.error("Failed to update Online device settings", error, {
        category: "api",
        action: "onlineSettings.update",
        severity: "error",
      });
      toast.error(t("online.features.updateFailed"));
    },
  });

  const remoteStatus = backupStatusQuery.data?.remote;
  const backupStatusLabel = getBackupStatusLabel(
    remoteStatus,
    backupStatusQuery.data?.activeOperation,
    t,
  );
  // The link check and the settings read share one loading treatment: the
  // same rows, with their switches pending.
  const settingsLoading =
    featuresPending ||
    (canWriteCoreSettings && linked && settingsQuery.isPending);
  const actionsDisabled = updateSettings.isPending;
  const cloudAvailable =
    warpActive === true || remoteStatus?.availability === "available";
  const cloudAvailabilityPending =
    !cloudAvailable &&
    warpActive === null &&
    (remoteStatus?.availability === undefined ||
      remoteStatus.availability === "unknown");

  const unlink = useMutation({
    mutationFn: () => CoreAPI.settingsAuthUnlink(),
    onSuccess: async () => {
      setUnlinkOpen(false);
      toast.success(t("online.deviceLink.unlinked"));
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["deviceLinkStatus"] }),
        queryClient.invalidateQueries({ queryKey: ["settings"] }),
        queryClient.invalidateQueries({ queryKey: ["remote", "activity"] }),
      ]);
    },
    onError: (error) => {
      if (isOnlineSettingsPermissionError(error)) {
        logger.warn("Core rejected unlinking for this client", error);
        toast.error(t("online.features.adminRequired"));
        return;
      }
      logger.error("Failed to unlink device from Zaparoo Online", error, {
        category: "api",
        action: "deviceLink.unlink",
        severity: "error",
      });
      toast.error(t("online.deviceLink.unlinkFailed"));
    },
  });

  const settings = settingsQuery.data;
  const featureValues = [
    ...(remoteControlFeature.available
      ? [settings?.remoteControlEnabled ?? false]
      : []),
    settings?.playtimeSyncEnabled ?? false,
    ...(librarySyncFeature.available
      ? [settings?.librarySyncEnabled ?? false]
      : []),
    ...(cloudAvailable ? [settings?.backupRemoteEnabled ?? false] : []),
  ];
  const allFeaturesOn = featureValues.every(Boolean);
  const someFeaturesOn = !allFeaturesOn && featureValues.some(Boolean);
  // Matches the TUI: turning everything on only includes cloud backup once
  // Warp is confirmed, since scheduled backups fail without it.
  const setAllFeatures = (on: boolean) =>
    updateSettings.mutate({
      playtimeSyncEnabled: on,
      ...(remoteControlFeature.available ? { remoteControlEnabled: on } : {}),
      ...(librarySyncFeature.available ? { librarySyncEnabled: on } : {}),
      ...(!on || cloudAvailable ? { backupRemoteEnabled: on } : {}),
    });

  const linkedSince = formatAppDate(remoteStatus?.linkedAt);
  const warpLabel = cloudAvailable
    ? t("online.deviceLink.warpActive")
    : remoteStatus?.availability === "unavailable"
      ? t("online.deviceLink.warpInactive")
      : t("online.deviceLink.warpChecking");
  const remoteState = remoteActivityQuery.data?.status.state ?? "unknown";

  const backupStatusRow = (
    <div className="text-muted-foreground text-sm" role="status">
      <span>
        {backupStatusQuery.isPending
          ? t("online.features.checkingStatus")
          : backupStatusQuery.isError
            ? t("online.features.statusUnavailable")
            : backupStatusLabel}
      </span>
    </div>
  );
  const backupStatusDetails =
    remoteStatus?.protection || remoteStatus?.lastAttempt ? (
      <BackupProtectionDetails
        protection={remoteStatus.protection}
        lastAttempt={remoteStatus.lastAttempt}
      />
    ) : null;

  const remoteStatusRow = remoteControlFeature.available ? (
    <div className="-mt-1 flex flex-col gap-1 pb-2">
      <div className="text-muted-foreground text-sm" role="status">
        <span>
          {remoteActivityQuery.isPending
            ? t("online.features.checkingStatus")
            : remoteActivityQuery.isError
              ? t("online.features.statusUnavailable")
              : t(`online.features.remoteStates.${remoteState}`, {
                  defaultValue: t("online.features.remoteStates.unknown"),
                })}
        </span>
      </div>
      {!remoteActivityQuery.isPending &&
        REMOTE_STATES_WITH_DETAILS.has(remoteState) && (
          <p className="text-muted-foreground text-sm">
            {t(`online.features.remoteStateDetails.${remoteState}`)}
          </p>
        )}
    </div>
  ) : null;

  return (
    <>
      <Card>
        <section
          className="flex w-full flex-col gap-4"
          aria-labelledby="online-device-title"
        >
          <div className="flex items-center">
            <h2
              id="online-device-title"
              className="text-foreground text-lg font-semibold"
            >
              {t("online.deviceLink.title")}
            </h2>
            <SettingHelp
              title={t("online.deviceLink.title")}
              description={t("online.deviceLink.help")}
            />
          </div>
          {linked && remoteStatus?.deviceName && (
            <p className="text-foreground font-medium break-all">
              {remoteStatus.deviceName}
            </p>
          )}
          <DeviceLinkButton
            enabled={connected}
            onStateChange={handleLinkStateChange}
            onSignIn={onSignIn}
          />
          {linked && (
            <div className="flex flex-col">
              {linkedSince && (
                <div className="flex min-h-[48px] items-center justify-between gap-4">
                  <span className="text-sm font-medium">
                    {t("online.deviceLink.linkedSince")}
                  </span>
                  <span className="text-muted-foreground text-right text-sm">
                    {linkedSince}
                  </span>
                </div>
              )}
              <div className="flex min-h-[48px] items-center justify-between gap-4">
                <span className="text-sm font-medium">
                  {t("online.deviceLink.warp")}
                </span>
                <span className="text-muted-foreground text-right text-sm">
                  {backupStatusQuery.isPending
                    ? t("online.deviceLink.warpChecking")
                    : warpLabel}
                </span>
              </div>
            </div>
          )}
          {linked && canWriteCoreSettings && (
            <Button
              label={t("online.deviceLink.unlink")}
              variant="outline"
              intent="destructive"
              onClick={() => setUnlinkOpen(true)}
              disabled={unlink.isPending}
              disabledAppearance="busy"
              className="w-full"
            />
          )}
          {!connected && (
            <div className="flex flex-col gap-3">
              <p className="text-muted-foreground text-sm">
                {t("online.deviceLink.disconnected")}
              </p>
              <Button
                label={t("online.deviceLink.backToSettings")}
                variant="outline"
                onClick={() => void router.navigate({ to: "/settings" })}
                className="w-full"
              />
            </div>
          )}
        </section>
      </Card>

      {(featuresPending || linked) && (
        <Card>
          <section
            className="flex w-full flex-col gap-4"
            aria-labelledby="online-features-title"
          >
            <h2
              ref={featuresHeadingRef}
              id="online-features-title"
              tabIndex={-1}
              className="text-foreground focus-visible:ring-ring rounded-sm text-lg font-semibold outline-none focus-visible:ring-2"
            >
              {t("online.features.title")}
            </h2>

            {featuresPending || canWriteCoreSettings ? (
              <div
                className="flex flex-col"
                role={featuresPending ? "status" : undefined}
                aria-label={
                  featuresPending ? t("online.features.loading") : undefined
                }
              >
                {settingsQuery.isError ? (
                  <div className="flex flex-col gap-3">
                    <p className="text-muted-foreground text-sm" role="status">
                      {t("online.features.settingsUnavailable")}
                    </p>
                    <Button
                      label={t("online.features.retry")}
                      variant="outline"
                      onClick={() => settingsQuery.refetch()}
                      className="w-full"
                    />
                  </div>
                ) : (
                  <>
                    <div className="flex min-h-12 items-center justify-between gap-4">
                      <div className="flex min-w-0 items-center">
                        <label
                          htmlFor="online-all-features"
                          className="cursor-pointer text-sm leading-6 font-medium"
                        >
                          {t("online.features.allFeatures")}
                        </label>
                        <SettingHelp
                          title={t("online.features.allFeatures")}
                          description={t("online.features.allFeaturesHelp")}
                        />
                      </div>
                      {settingsLoading ? (
                        <Skeleton className="size-6 shrink-0 rounded" />
                      ) : (
                        <label
                          className="flex size-12 shrink-0 cursor-pointer items-center justify-center"
                          htmlFor="online-all-features"
                        >
                          <Checkbox
                            id="online-all-features"
                            checked={
                              someFeaturesOn ? "indeterminate" : allFeaturesOn
                            }
                            onCheckedChange={(checked) => {
                              impact("medium");
                              setAllFeatures(checked === true);
                            }}
                            disabled={actionsDisabled}
                          />
                        </label>
                      )}
                    </div>

                    {remoteControlFeature.available && (
                      <div className="flex flex-col">
                        <ToggleSwitch
                          reflow
                          label={t("online.features.remoteControl")}
                          help={
                            <SettingHelp
                              title={t("online.features.remoteControl")}
                              description={t(
                                "online.features.remoteControlHelp",
                              )}
                            />
                          }
                          value={settings?.remoteControlEnabled ?? false}
                          setValue={(value) =>
                            updateSettings.mutate({
                              remoteControlEnabled: value,
                            })
                          }
                          disabled={actionsDisabled}
                          loading={settingsLoading}
                        />
                        {remoteStatusRow}
                      </div>
                    )}

                    <ToggleSwitch
                      reflow
                      label={t("online.features.playHistory")}
                      help={
                        <SettingHelp
                          title={t("online.features.playHistory")}
                          description={t("online.features.playHistoryHelp")}
                        />
                      }
                      value={settings?.playtimeSyncEnabled ?? false}
                      setValue={(value) =>
                        updateSettings.mutate({ playtimeSyncEnabled: value })
                      }
                      disabled={actionsDisabled}
                      loading={settingsLoading}
                    />

                    {librarySyncFeature.available && (
                      <ToggleSwitch
                        reflow
                        label={t("online.features.librarySync")}
                        help={
                          <SettingHelp
                            title={t("online.features.librarySync")}
                            description={t("online.features.librarySyncHelp")}
                          />
                        }
                        value={settings?.librarySyncEnabled ?? false}
                        setValue={(value) =>
                          updateSettings.mutate({ librarySyncEnabled: value })
                        }
                        disabled={actionsDisabled}
                        loading={settingsLoading}
                      />
                    )}

                    <div className="flex flex-col gap-3">
                      <ToggleSwitch
                        reflow
                        label={t("online.features.automaticBackup")}
                        help={
                          <SettingHelp
                            title={t("online.features.automaticBackup")}
                            description={t(
                              "online.features.automaticBackupHelp",
                            )}
                          />
                        }
                        value={settings?.backupRemoteEnabled ?? false}
                        setValue={(value) =>
                          updateSettings.mutate({ backupRemoteEnabled: value })
                        }
                        disabled={actionsDisabled || !cloudAvailable}
                        loading={settingsLoading}
                        suffix={
                          !cloudAvailable ? (
                            <span className="text-muted-foreground ml-2 text-xs">
                              {cloudAvailabilityPending
                                ? t("online.features.checkingWarp")
                                : t("online.features.requiresWarp")}
                            </span>
                          ) : undefined
                        }
                      />

                      {settingsLoading ? (
                        <div className="flex flex-col gap-2">
                          <Skeleton className="h-5 w-32" />
                          <Skeleton className="h-12 w-full rounded-md" />
                        </div>
                      ) : (
                        <div>
                          <Select
                            id="online-backup-schedule"
                            label={t("online.features.schedule")}
                            value={settings?.backupRemoteSchedule ?? "daily"}
                            onChange={(event) =>
                              updateSettings.mutate({
                                backupRemoteSchedule: event.target.value as
                                  | "daily"
                                  | "weekly"
                                  | "manual",
                              })
                            }
                            disabled={
                              actionsDisabled ||
                              !cloudAvailable ||
                              !settings?.backupRemoteEnabled
                            }
                          >
                            <option value="daily">
                              {t("online.features.scheduleDaily")}
                            </option>
                            <option value="weekly">
                              {t("online.features.scheduleWeekly")}
                            </option>
                            <option value="manual">
                              {t("online.features.scheduleManual")}
                            </option>
                          </Select>
                        </div>
                      )}
                      {backupStatusRow}
                      {backupStatusDetails}
                    </div>
                  </>
                )}
              </div>
            ) : (
              <div className="flex flex-col gap-4">
                {remoteControlFeature.available && (
                  <div className="flex flex-col gap-1">
                    <p className="text-foreground font-medium">
                      {t("online.features.remoteControl")}
                    </p>
                    <p className="text-muted-foreground text-sm">
                      {t("online.features.remoteControlSummary")}
                    </p>
                  </div>
                )}
                <div className="flex flex-col gap-1">
                  <p className="text-foreground font-medium">
                    {t("online.features.playHistory")}
                  </p>
                  <p className="text-muted-foreground text-sm">
                    {t("online.features.playHistorySummary")}
                  </p>
                </div>
                {librarySyncFeature.available && (
                  <div className="flex flex-col gap-1">
                    <p className="text-foreground font-medium">
                      {t("online.features.librarySync")}
                    </p>
                    <p className="text-muted-foreground text-sm">
                      {t("online.features.librarySyncSummary")}
                    </p>
                  </div>
                )}
                <div className="flex flex-col gap-1">
                  <p className="text-foreground font-medium">
                    {t("online.features.automaticBackup")}
                  </p>
                  <p className="text-muted-foreground text-sm">
                    {t("online.features.automaticBackupSummary")}
                  </p>
                  {backupStatusRow}
                  {backupStatusDetails}
                </div>
                <p className="text-muted-foreground text-sm">
                  {t("online.features.adminRequired")}
                </p>
              </div>
            )}
          </section>
        </Card>
      )}

      <SlideModal
        isOpen={unlinkOpen}
        close={() => {
          if (!unlink.isPending) setUnlinkOpen(false);
        }}
        dismissible={!unlink.isPending}
        title={t("online.deviceLink.unlinkConfirmTitle")}
        footer={
          <ModalActionBar
            secondaryAction={
              <Button
                variant="secondary"
                label={t("nav.cancel")}
                onClick={() => setUnlinkOpen(false)}
                disabled={unlink.isPending}
                disabledAppearance="busy"
              />
            }
            primaryAction={
              <Button
                variant="outline"
                intent="destructive"
                label={t("online.deviceLink.unlink")}
                onClick={() => unlink.mutate()}
                disabled={unlink.isPending}
                disabledAppearance="busy"
              />
            }
          />
        }
      >
        <div className="py-4">
          <p className="text-center">
            {t("online.deviceLink.unlinkConfirmMessage")}
          </p>
        </div>
      </SlideModal>

      <SlideModal
        isOpen={linkedPromptOpen}
        close={closeLinkedPrompt}
        title={t("online.deviceLink.linkedPromptTitle")}
        footer={
          <ModalActionBar
            secondaryAction={
              <Button
                variant="secondary"
                label={t("online.deviceLink.letMeChoose")}
                onClick={closeLinkedPrompt}
              />
            }
            primaryAction={
              <Button
                intent="primary"
                label={t("online.deviceLink.turnOnEverything")}
                onClick={() => {
                  closeLinkedPrompt();
                  setAllFeatures(true);
                }}
              />
            }
          />
        }
      >
        <div className="py-4">
          <p className="text-center">
            {t("online.deviceLink.linkedPromptMessage")}
          </p>
        </div>
      </SlideModal>
    </>
  );
}

function getBackupStatusLabel(
  remote: BackupStatusEntry | undefined,
  activeOperation: string | undefined,
  t: ReturnType<typeof useTranslation>["t"],
): string {
  if (activeOperation?.startsWith("remote")) {
    return t("online.features.backupInProgress");
  }
  if (!remote) return t("online.features.notConfigured");
  if (remote.lastStatus === "failed") {
    return t("online.features.lastBackupFailed");
  }
  // Core can lose its own record (e.g. after a reinstall) while the service
  // still holds the device's backups.
  const lastSuccess =
    formatAppDate(remote.lastSuccessAt) ??
    formatAppDate(remote.protection?.lastSuccessAt);
  if (lastSuccess) {
    return t("online.features.lastBackup", { date: lastSuccess });
  }
  return t("online.features.neverBackedUp");
}

const PROTECTION_STATES = new Set([
  "never",
  "removed",
  "failed",
  "stale",
  "protected",
]);
const ATTEMPT_STATUSES = new Set(["failed", "skipped"]);

/** The Online service's view of this device's cloud backups. */
function BackupProtectionDetails({
  protection,
  lastAttempt,
}: {
  protection?: BackupProtection;
  lastAttempt?: BackupAttempt;
}) {
  const { t } = useTranslation();
  const lastVerified = formatAppDate(protection?.lastVerifiedAt);

  return (
    <div className="flex flex-col gap-1">
      {protection && (
        <>
          <StatRow label={t("online.features.protection")}>
            {t(
              `online.features.protectionStates.${
                PROTECTION_STATES.has(protection.state)
                  ? protection.state
                  : "unknown"
              }`,
            )}
          </StatRow>
          <StatRow label={t("online.features.recoveryPoints")}>
            {protection.recoveryPoints.toLocaleString()}
          </StatRow>
          {lastVerified && (
            <StatRow label={t("online.features.lastVerified")}>
              {lastVerified}
            </StatRow>
          )}
        </>
      )}
      {lastAttempt && (
        <StatRow label={t("online.features.lastProblem")}>
          {getBackupAttemptLabel(lastAttempt, t)}
        </StatRow>
      )}
    </div>
  );
}

function getBackupAttemptLabel(
  attempt: BackupAttempt,
  t: ReturnType<typeof useTranslation>["t"],
): string {
  const status = t(
    `online.features.attemptStatuses.${
      ATTEMPT_STATUSES.has(attempt.status) ? attempt.status : "unknown"
    }`,
  );
  const label = attempt.reason
    ? t("online.features.attemptWithReason", {
        status,
        reason: attempt.reason.replace(/_/g, " "),
      })
    : status;
  const date = formatAppDate(attempt.at);
  return date
    ? t("online.features.attemptWithDate", { attempt: label, date })
    : label;
}
