import { createFileRoute, useRouter } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useState } from "react";
import { Capacitor } from "@capacitor/core";
import { useShallow } from "zustand/react/shallow";
import { ToggleSwitch } from "@/components/wui/ToggleSwitch";
import { SettingHelp } from "@/components/wui/SettingHelp";
import { useStatusStore, ConnectionState } from "@/lib/store";
import { PageFrame } from "@/components/PageFrame";
import {
  usePreferencesStore,
  selectAppSettings,
  selectShakeSettings,
} from "@/lib/preferencesStore";
import { BackIcon } from "@/lib/images";
import { appBackNavigationOptions } from "@/lib/tabSessionStore";
import { Skeleton } from "@/components/ui/skeleton";
import { HeaderButton } from "@/components/wui/HeaderButton";
import { ReaderStatusRow } from "@/components/ReaderStatusRow";
import { SystemSelector } from "@/components/SystemSelector";
import { useSystemName } from "@/hooks/useSystemName";
import { Button } from "@/components/wui/Button";
import { EmptyState } from "@/components/wui/EmptyState";
import { useProPurchase } from "@/components/ProPurchase";
import { ProBadge } from "@/components/ProBadge";
import { ZapScriptInput } from "@/components/ZapScriptInput";
import { CoreAPI } from "@/lib/coreApi";
import { sortReaders } from "@/lib/readers";
import { ClientCapability } from "@/lib/models.ts";
import {
  useCoreSettingsQueryKey,
  useCoreSettingsUpdate,
} from "@/hooks/useCoreSettingsUpdate";
import { useActiveDeviceKey } from "@/hooks/useActiveDeviceKey";
import { useAppUi } from "@/hooks/useAppUi";
import { usePageHeadingFocus } from "@/hooks/usePageHeadingFocus";
import { RadioGroup } from "@/components/wui/RadioGroup";
import { Card } from "@/components/wui/Card";
import { useClientCapability } from "@/hooks/useClientCapability";
import { useCoreFeature } from "@/hooks/useCoreFeature";
import { GatedFeature } from "@/components/GatedFeature";

export const Route = createFileRoute("/settings/readers")({
  component: ReadersSettings,
});

// Android keeps one reader session reading; iOS has to reopen its scan sheet.
function continuousScanHelpKey(): string {
  switch (Capacitor.getPlatform()) {
    case "android":
      return "settings.readers.continuousScanHelpAndroid";
    case "ios":
      return "settings.readers.continuousScanHelpIos";
    default:
      return "settings.readers.continuousScanHelp";
  }
}

export function ReadersSettings() {
  const { t } = useTranslation();
  const headingRef = usePageHeadingFocus<HTMLHeadingElement>(
    t("settings.readers.title"),
  );
  const connected = useStatusStore((state) => state.connected);
  const deviceKey = useActiveDeviceKey();
  const settingsQueryKey = useCoreSettingsQueryKey();
  const connectionState = useStatusStore((state) => state.connectionState);
  const canWriteCoreSettings = useClientCapability(
    ClientCapability.SettingsWrite,
  );
  const [systemPickerOpen, setSystemPickerOpen] = useState(false);
  const { available: readersAvailable } = useCoreFeature("readers", {
    requireKnownSupport: true,
  });

  // Determine if we're in a loading state (connecting or reconnecting)
  const isConnecting =
    connectionState === ConnectionState.CONNECTING ||
    connectionState === ConnectionState.RECONNECTING;
  const appUi = useAppUi();

  // Core settings query
  const { data: coreSettings, isPending } = useQuery({
    queryKey: settingsQueryKey,
    queryFn: () => CoreAPI.settings(),
  });

  // Connected readers query - polls every 5 seconds while page is open
  const { data: readersData, isPending: isReadersPending } = useQuery({
    queryKey: ["readers", deviceKey],
    queryFn: () => CoreAPI.readers(),
    enabled: connected && readersAvailable,
    refetchInterval: 5000,
  });

  const updateCoreSetting = useCoreSettingsUpdate();

  // Get app settings from store
  const {
    restartScan,
    launchOnScan,
    launcherAccess,
    preferRemoteWriter,
    keepScreenAwake,
    setRestartScan,
    setLaunchOnScan,
    setPreferRemoteWriter,
    setKeepScreenAwake,
  } = usePreferencesStore(useShallow(selectAppSettings));
  const continuousCamera = usePreferencesStore(
    (state) => state.continuousCamera,
  );
  const setContinuousCamera = usePreferencesStore(
    (state) => state.setContinuousCamera,
  );

  // Get shake settings from store
  const {
    shakeEnabled,
    shakeMode,
    shakeZapscript,
    setShakeEnabled,
    setShakeMode,
    setShakeZapscript,
  } = usePreferencesStore(useShallow(selectShakeSettings));

  // Extract system name from zapscript for display
  const getSystemFromZapscript = () => {
    if (
      shakeMode === "random" &&
      shakeZapscript.startsWith("**launch.random:")
    ) {
      return shakeZapscript.replace("**launch.random:", "");
    }
    return "";
  };

  const shakeSystem = getSystemFromZapscript();
  const shakeSystemName = useSystemName(shakeSystem, shakeSystem);

  const { purchaseModal, setProPurchaseModalOpen } = useProPurchase();

  const router = useRouter();
  const goBack = () =>
    void router.navigate(appBackNavigationOptions("/settings"));

  // Show loading skeletons when connecting or when connected but data is loading
  const isLoading = isConnecting || (connected && isPending);
  const isReadersLoading = isConnecting || (connected && isReadersPending);

  return (
    <PageFrame
      layout="workspace"
      className="settings-panel-page wrap-anywhere"
      headerMode="content-wide"
      breadcrumbs={[{ to: "/settings", label: t("settings.title") }]}
      onSwipeBack={goBack}
      headerLeft={
        <HeaderButton
          onClick={goBack}
          icon={<BackIcon size="24" />}
          aria-label={t("nav.back")}
        />
      }
      headerCenter={
        <h1 ref={headingRef} className="text-foreground text-xl">
          {t("settings.readers.title")}
        </h1>
      }
    >
      <div className="settings-panel-layout settings-reader-panels">
        {/* Readers List */}
        <GatedFeature featureId="readers">
          <Card className="settings-reader-status flex flex-col gap-4">
            <h2 className="text-foreground text-lg font-semibold">
              {t("settings.readers.connectedReaders")}
            </h2>
            <div className="flex flex-col gap-2">
              {isReadersLoading ? (
                <div
                  className="flex flex-col gap-2"
                  role="status"
                  aria-label={t("loading")}
                >
                  <Skeleton className="h-6 w-full" />
                  <Skeleton className="h-6 w-2/3" />
                </div>
              ) : !connected ? (
                <EmptyState size="compact" title={t("settings.notConnected")} />
              ) : readersData?.readers && readersData.readers.length > 0 ? (
                sortReaders(readersData.readers).map((reader) => (
                  <ReaderStatusRow
                    reflow
                    key={reader.readerId ?? reader.id}
                    name={reader.info || reader.id}
                    connected={reader.connected}
                  />
                ))
              ) : (
                <EmptyState
                  size="compact"
                  title={t("settings.readers.noReadersDetected")}
                />
              )}
            </div>
          </Card>
        </GatedFeature>

        <Card className="settings-reader-controls flex flex-col gap-4">
          {/* Scan Mode - from Core */}
          {/* Stays mounted while loading, unselected and unavailable, so the
              label and help keep their place. */}
          <RadioGroup
            label={t("settings.readers.scanMode")}
            help={
              <SettingHelp
                title={t("settings.readers.scanMode")}
                description={t("settings.readers.scanModeHelp")}
              />
            }
            layout="inline"
            value={
              connected && !isLoading
                ? (coreSettings?.readersScanMode ?? "")
                : ""
            }
            options={[
              { value: "tap", label: t("settings.tapMode") },
              { value: "hold", label: t("settings.insertMode") },
            ]}
            disabled={isLoading || !canWriteCoreSettings}
            onChange={(value) => {
              if (value === "tap" || value === "hold")
                updateCoreSetting.mutate({ readersScanMode: value });
            }}
          />

          {/* Continuous Scan - from App (always shown) */}
          <ToggleSwitch
            reflow
            label={t("settings.readers.continuousScan")}
            help={
              <SettingHelp
                title={t("settings.readers.continuousScan")}
                description={t(continuousScanHelpKey())}
              />
            }
            value={restartScan}
            setValue={setRestartScan}
          />

          {/* Continuous Camera - from App (only where a camera can scan) */}
          {appUi.camera && (
            <ToggleSwitch
              reflow
              label={t("settings.readers.continuousCamera")}
              help={
                <SettingHelp
                  title={t("settings.readers.continuousCamera")}
                  description={t("settings.readers.continuousCameraHelp")}
                />
              }
              value={continuousCamera}
              setValue={setContinuousCamera}
            />
          )}

          {/* Keep Screen On - from App (native only) */}
          {appUi.enabled && (
            <ToggleSwitch
              reflow
              label={t("settings.readers.keepScreenAwake")}
              help={
                <SettingHelp
                  title={t("settings.readers.keepScreenAwake")}
                  description={t("settings.readers.keepScreenAwakeHelp")}
                />
              }
              value={keepScreenAwake}
              setValue={setKeepScreenAwake}
            />
          )}

          {/* Launch On Scan - from App (native only, Pro feature) */}
          {appUi.enabled && connected && (
            <ToggleSwitch
              reflow
              label={t("settings.readers.launchOnScan")}
              help={
                <SettingHelp
                  title={t("settings.readers.launchOnScan")}
                  description={t("settings.readers.launchOnScanHelp")}
                />
              }
              suffix={
                <ProBadge
                  onPress={() => setProPurchaseModalOpen(true)}
                  show={!launcherAccess}
                />
              }
              value={launchOnScan}
              setValue={setLaunchOnScan}
            />
          )}

          {/* Prefer External Reader - from App (native + NFC) */}
          {appUi.nfc && (
            <ToggleSwitch
              reflow
              label={t("settings.readers.preferExternalReader")}
              help={
                <SettingHelp
                  title={t("settings.readers.preferExternalReader")}
                  description={t("settings.readers.preferExternalReaderHelp")}
                />
              }
              value={preferRemoteWriter}
              setValue={setPreferRemoteWriter}
            />
          )}

          {/* Shake to Launch - from App (native + accelerometer, Pro feature) */}
          {appUi.accelerometer && (
            <ToggleSwitch
              reflow
              label={t("settings.readers.shakeToLaunch")}
              help={
                <SettingHelp
                  title={t("settings.readers.shakeToLaunch")}
                  description={t("settings.readers.shakeToLaunchHelp")}
                />
              }
              suffix={
                <ProBadge
                  onPress={() => setProPurchaseModalOpen(true)}
                  show={!launcherAccess}
                />
              }
              value={shakeEnabled}
              setValue={setShakeEnabled}
              disabled={!connected}
              loading={isLoading}
            />
          )}

          {appUi.accelerometer && shakeEnabled && (
            <>
              <RadioGroup
                label={t("settings.app.shakeModeLabel")}
                labelHidden
                value={connected ? shakeMode : ""}
                options={[
                  {
                    value: "random",
                    label: t("settings.app.shakeRandomMedia"),
                  },
                  { value: "custom", label: t("settings.app.shakeCustom") },
                ]}
                disabled={!connected}
                onChange={(value) => {
                  if (value === "random" || value === "custom")
                    setShakeMode(value);
                }}
              />

              {shakeMode === "random" && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-foreground">
                    {!shakeSystem || shakeSystem === "all"
                      ? t("systemSelector.allSystems")
                      : shakeSystemName}
                  </span>
                  <Button
                    label={t("settings.app.shakeSelectSystem")}
                    onClick={() => setSystemPickerOpen(true)}
                    variant="outline"
                    size="sm"
                    disabled={!connected}
                  />
                </div>
              )}

              {shakeMode === "custom" && (
                <ZapScriptInput
                  value={shakeZapscript}
                  setValue={setShakeZapscript}
                  rows={2}
                />
              )}
            </>
          )}

          {/* Audio Feedback - from Core */}
          <ToggleSwitch
            reflow
            label={t("settings.readers.audioFeedback")}
            help={
              <SettingHelp
                title={t("settings.readers.audioFeedback")}
                description={t("settings.readers.audioFeedbackHelp")}
              />
            }
            value={coreSettings?.audioScanFeedback ?? false}
            setValue={(v) => updateCoreSetting.mutate({ audioScanFeedback: v })}
            disabled={!canWriteCoreSettings}
            loading={isLoading}
          />

          {/* Auto Detect Readers - from Core */}
          <ToggleSwitch
            reflow
            label={t("settings.readers.autoDetectReaders")}
            help={
              <SettingHelp
                title={t("settings.readers.autoDetectReaders")}
                description={t("settings.readers.autoDetectReadersHelp")}
              />
            }
            value={coreSettings?.readersAutoDetect ?? false}
            setValue={(v) => updateCoreSetting.mutate({ readersAutoDetect: v })}
            disabled={!canWriteCoreSettings}
            loading={isLoading}
          />
        </Card>
      </div>

      <SystemSelector
        isOpen={systemPickerOpen}
        onClose={() => setSystemPickerOpen(false)}
        onSelect={(systems) => {
          const selectedSystem = systems.length === 0 ? "all" : systems[0];
          setShakeZapscript(`**launch.random:${selectedSystem}`);
        }}
        selectedSystems={
          shakeSystem && shakeSystem !== "all" ? [shakeSystem] : []
        }
        defaultSelection="all"
        mode="single"
        title={t("settings.app.shakeSelectSystem")}
        includeAllOption={true}
      />

      {purchaseModal}
    </PageFrame>
  );
}
