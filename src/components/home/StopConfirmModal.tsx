import { useTranslation } from "react-i18next";
import { SlideModal } from "../SlideModal";
import { Button } from "../wui/Button";
import { ModalActionBar } from "../wui/ModalActionBar";

interface StopConfirmModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title?: string;
  description?: string;
}

export function StopConfirmModal({
  isOpen,
  onClose,
  onConfirm,
  title,
  description,
}: StopConfirmModalProps) {
  const { t } = useTranslation();

  return (
    <SlideModal
      isOpen={isOpen}
      close={onClose}
      title={title ?? t("scan.stopPlayingConfirmTitle")}
      footer={
        <ModalActionBar
          secondaryAction={
            <Button
              label={t("nav.cancel")}
              variant="secondary"
              onClick={onClose}
            />
          }
          primaryAction={
            <Button
              label={t("scan.stopConfirm")}
              intent="primary"
              onClick={onConfirm}
            />
          }
        />
      }
    >
      <p className="py-4 text-center">{description ?? t("stopPlaying")}</p>
    </SlideModal>
  );
}
