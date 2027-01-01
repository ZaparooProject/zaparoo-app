import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import toast from "react-hot-toast";
import { Badge } from "@/components/wui/Badge";
import { Button } from "@/components/wui/Button";
import { Card } from "@/components/wui/Card";
import { useActiveDeviceKey } from "@/hooks/useActiveDeviceKey";
import { useCoreFeature } from "@/hooks/useCoreFeature";
import { CoreAPI } from "@/lib/coreApi";
import { formatAppTime } from "@/lib/formatDate";
import { logger } from "@/lib/logger";
import { useStatusStore } from "@/lib/store";

/**
 * The device's kiosk lock, shown only while kiosk mode is on. Core unlocks for
 * an app paired as admin without a PIN, and for no other app.
 */
export function KioskLock({ connected }: { connected: boolean }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const deviceKey = useActiveDeviceKey();
  const queryKey = ["kiosk", deviceKey];
  const { available } = useCoreFeature("kiosk", { requireKnownSupport: true });
  const isPairedAdmin = useStatusStore(
    (state) =>
      state.currentClient?.paired === true &&
      state.currentClient.role === "admin",
  );

  const { data: kiosk } = useQuery({
    queryKey,
    queryFn: () => CoreAPI.kiosk(),
    enabled: connected && available,
    refetchOnMount: "always",
  });

  const changeLock = useMutation({
    mutationFn: (unlock: boolean) =>
      unlock ? CoreAPI.unlockKiosk() : CoreAPI.lockKiosk(),
    onSuccess: (next) => queryClient.setQueryData(queryKey, next),
    onError: (error, unlock) => {
      logger.error("Failed to change the kiosk lock:", error, {
        category: "api",
        action: unlock ? "unlockKiosk" : "lockKiosk",
        severity: "error",
      });
      toast.error(
        t(
          unlock
            ? "settings.core.kiosk.unlockFailed"
            : "settings.core.kiosk.lockFailed",
        ),
      );
    },
  });

  if (!connected || !available || !kiosk || kiosk.state === "off") return null;

  const locked = kiosk.state === "locked";
  const locksAt = formatAppTime(kiosk.unlockUntil);

  return (
    <section>
      <Card className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-foreground text-lg font-semibold">
            {t("settings.core.kiosk.title")}
          </h2>
          <div role="status">
            <Badge variant={locked ? "default" : "warning"}>
              {t(
                locked
                  ? "settings.core.kiosk.locked"
                  : "settings.core.kiosk.unlocked",
              )}
            </Badge>
          </div>
        </div>
        {!locked && locksAt && (
          <p className="text-muted-foreground text-sm">
            {t("settings.core.kiosk.locksAt", { time: locksAt })}
          </p>
        )}
        {isPairedAdmin ? (
          <Button
            label={t(
              locked
                ? "settings.core.kiosk.unlock"
                : "settings.core.kiosk.lockNow",
            )}
            onClick={() => changeLock.mutate(locked)}
            disabled={changeLock.isPending}
          />
        ) : (
          locked && (
            <p className="text-muted-foreground text-sm">
              {t("settings.core.kiosk.adminRequired")}
            </p>
          )
        )}
      </Card>
    </section>
  );
}
