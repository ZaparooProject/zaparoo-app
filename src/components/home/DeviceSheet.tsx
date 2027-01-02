import { SlideModal } from "@/components/SlideModal";
import { useDeviceConnectionFlow } from "@/components/home/useDeviceConnectionFlow";

/** The connection flow as the sheet shared by Zap and Settings. */
export function DeviceSheet({
  isOpen,
  close,
  onPicked,
}: {
  isOpen: boolean;
  close: () => void;
  onPicked?: () => void;
}) {
  const flow = useDeviceConnectionFlow({ isOpen, close, onPicked });
  return (
    <SlideModal
      isOpen={isOpen}
      close={close}
      title={flow.title}
      footer={flow.footer}
    >
      {flow.content}
    </SlideModal>
  );
}
