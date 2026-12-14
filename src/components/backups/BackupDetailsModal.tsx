import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { InlineLoading } from "@/components/InlineLoading";
import { SlideModal } from "@/components/SlideModal";
import { StatRow } from "@/components/StatRow";
import { Button } from "@/components/wui/Button";
import { ModalActionBar } from "@/components/wui/ModalActionBar";
import { useActiveDeviceKey } from "@/hooks/useActiveDeviceKey";
import {
  backupQueryKey,
  formatBackupSize,
  getBackupErrorKey,
} from "@/lib/backups";
import { CoreAPI } from "@/lib/coreApi";
import { formatAppDateTime } from "@/lib/formatDate";
import type { BackupListItem } from "@/lib/models";

/** A local backup's contents, read from its manifest, with Delete and Restore. */
export function BackupDetailsModal(props: {
  backup: BackupListItem | null;
  isOpen: boolean;
  /** Locks Delete and Restore while another backup operation runs. */
  actionsDisabled: boolean;
  onClose: () => void;
  onDelete: (backup: BackupListItem) => void;
  onRestore: (backup: BackupListItem) => void;
}) {
  const { t } = useTranslation();
  const deviceKey = useActiveDeviceKey();
  const { backup } = props;
  const name = backup?.name ?? "";

  const inspectQuery = useQuery({
    queryKey: backupQueryKey(deviceKey, "inspect", name),
    queryFn: ({ signal }) => CoreAPI.settingsBackupInspect(name, signal),
    enabled: props.isOpen && backup !== null,
    retry: false,
  });
  const info = inspectQuery.data;
  const categories = Object.entries(info?.categories ?? {}).filter(
    ([, category]) => category.files > 0,
  );
  const skippedFiles = info?.warnings?.length ?? 0;

  return (
    <SlideModal
      isOpen={props.isOpen}
      close={props.onClose}
      title={t("settings.backups.detailsTitle")}
      footer={
        backup && (
          <ModalActionBar
            secondaryAction={
              <Button
                variant="outline"
                intent="destructive"
                label={t("settings.backups.delete")}
                onClick={() => props.onDelete(backup)}
                disabled={props.actionsDisabled}
                disabledAppearance="busy"
              />
            }
            primaryAction={
              <Button
                intent="primary"
                label={t("settings.backups.restore")}
                onClick={() => props.onRestore(backup)}
                disabled={props.actionsDisabled}
                disabledAppearance="busy"
              />
            }
          />
        )
      }
    >
      {backup && (
        <div className="flex flex-col gap-2 py-4">
          <StatRow label={t("settings.backups.created")}>
            {formatAppDateTime(backup.createdAt) ?? backup.createdAt}
          </StatRow>
          <StatRow label={t("settings.backups.size")}>
            {formatBackupSize(backup.size)}
          </StatRow>
          {inspectQuery.isPending ? (
            <InlineLoading className="py-4" />
          ) : inspectQuery.isError ? (
            <p className="text-muted-foreground text-sm" role="alert">
              {t(getBackupErrorKey(inspectQuery.error))}
            </p>
          ) : (
            <>
              {categories.map(([key, category]) => (
                <StatRow
                  key={key}
                  label={t(`settings.backups.categories.${key}`, {
                    defaultValue: key,
                  })}
                >
                  {t("settings.backups.categoryValue", {
                    count: category.files,
                    size: formatBackupSize(category.bytes),
                  })}
                </StatRow>
              ))}
              {skippedFiles > 0 && (
                <StatRow label={t("settings.backups.skippedFiles")}>
                  {skippedFiles}
                </StatRow>
              )}
              {info?.error && (
                <StatRow label={t("settings.backups.error")}>
                  {info.error}
                </StatRow>
              )}
            </>
          )}
        </div>
      )}
    </SlideModal>
  );
}
