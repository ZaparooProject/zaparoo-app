import { createFileRoute, useRouter } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { BackupsManager } from "@/components/backups/BackupsManager";
import { CoreOutdatedNotice } from "@/components/CoreOutdatedNotice";
import { PageFrame } from "@/components/PageFrame";
import { Card } from "@/components/wui/Card";
import { EmptyState } from "@/components/wui/EmptyState";
import { HeaderButton } from "@/components/wui/HeaderButton";
import { useCoreAdminAccess } from "@/hooks/useCoreAdminAccess";
import { useKnownCoreFeature } from "@/hooks/useKnownCoreFeature";
import { usePageHeadingFocus } from "@/hooks/usePageHeadingFocus";
import { BackIcon } from "@/lib/images";
import { useStatusStore } from "@/lib/store";
import { appBackNavigationOptions } from "@/lib/tabSessionStore";

export const Route = createFileRoute("/settings/backups")({
  component: BackupsSettings,
});

export function BackupsSettings() {
  const { t } = useTranslation();
  const headingRef = usePageHeadingFocus<HTMLHeadingElement>(
    t("settings.backups.title"),
  );
  const router = useRouter();
  const goBack = () =>
    void router.navigate(appBackNavigationOptions("/settings"));
  const connected = useStatusStore((state) => state.connected);
  const { available } = useKnownCoreFeature("backupManagement");
  const hasAdminAccess = useCoreAdminAccess();

  // Core only answers backup calls from a local or admin client. The manager
  // stays mounted through a disconnect so a restore can follow Core's restart.
  const adminRequired = connected && available && !hasAdminAccess;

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
          {t("settings.backups.title")}
        </h1>
      }
    >
      <div className="settings-panel-stack">
        <CoreOutdatedNotice />
        {!connected && (
          <Card>
            <EmptyState size="compact" title={t("settings.notConnected")} />
          </Card>
        )}
        {adminRequired ? (
          <Card>
            <EmptyState
              size="compact"
              title={t("settings.backups.adminRequired")}
            />
          </Card>
        ) : (
          available && <BackupsManager connected={connected} />
        )}
      </div>
    </PageFrame>
  );
}
