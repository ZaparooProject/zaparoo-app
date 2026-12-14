import { useTranslation } from "react-i18next";
import { SlideModal } from "@/components/SlideModal";
import { Button } from "@/components/wui/Button";
import { ModalActionBar } from "@/components/wui/ModalActionBar";

/** The restore and delete confirmations on the Backups page. */
export function BackupConfirmModal(props: {
  isOpen: boolean;
  title: string;
  message: string;
  /** A second paragraph, such as the restore's safety copy. */
  note?: string;
  confirmLabel: string;
  intent: "primary" | "destructive";
  pending: boolean;
  /** Blocks the confirm action, e.g. while offline or another backup runs. */
  confirmDisabled?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();

  return (
    <SlideModal
      isOpen={props.isOpen}
      close={() => {
        if (!props.pending) props.onCancel();
      }}
      dismissible={!props.pending}
      title={props.title}
      footer={
        <ModalActionBar
          secondaryAction={
            <Button
              variant="secondary"
              label={t("nav.cancel")}
              onClick={props.onCancel}
              disabled={props.pending}
              disabledAppearance="busy"
            />
          }
          primaryAction={
            <Button
              variant={props.intent === "destructive" ? "outline" : "fill"}
              intent={props.intent}
              label={props.confirmLabel}
              onClick={props.onConfirm}
              disabled={props.pending || props.confirmDisabled}
              disabledAppearance={props.pending ? "busy" : "unavailable"}
            />
          }
        />
      }
    >
      <div className="flex flex-col gap-2 py-4 text-center">
        <p>{props.message}</p>
        {props.note && (
          <p className="text-muted-foreground text-sm">{props.note}</p>
        )}
      </div>
    </SlideModal>
  );
}
