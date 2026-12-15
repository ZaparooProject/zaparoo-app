import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Select } from "@/components/wui/Select";
import {
  PAIRING_GUIDE_PLATFORMS,
  PAIRING_GUIDE_STEPS,
  type PairingGuidePlatform,
} from "@/lib/pairingGuide";

interface PairingGuideProps {
  /** Starting choice; the user can change it. */
  initialPlatform: PairingGuidePlatform;
  /** Shown in the intro only when the parent wants it. */
  showIntro?: boolean;
}

/**
 * Device-side pairing steps: platform picker plus numbered steps and the
 * keep-the-PIN-on-screen line. Shared by the device-sheet guide step and the
 * pairing PIN modal.
 */
export function PairingGuide({
  initialPlatform,
  showIntro = false,
}: PairingGuideProps) {
  const { t } = useTranslation();
  const [platform, setPlatform] =
    useState<PairingGuidePlatform>(initialPlatform);
  const [previousInitial, setPreviousInitial] = useState(initialPlatform);
  if (initialPlatform !== previousInitial) {
    setPreviousInitial(initialPlatform);
    setPlatform(initialPlatform);
  }

  return (
    <div className="flex flex-col gap-4">
      {showIntro && (
        <p className="text-muted-foreground text-sm">
          {t("pairingGuide.intro")}
        </p>
      )}
      <Select
        label={t("pairingGuide.platformLabel")}
        value={platform}
        onChange={(event) =>
          setPlatform(event.target.value as PairingGuidePlatform)
        }
      >
        {PAIRING_GUIDE_PLATFORMS.map((p) => (
          <option key={p} value={p}>
            {t(`pairingGuide.platforms.${p}`)}
          </option>
        ))}
      </Select>
      <ol className="text-foreground flex list-decimal flex-col gap-2 pl-5 text-sm">
        {PAIRING_GUIDE_STEPS[platform].map((key) => (
          <li key={key}>{t(key)}</li>
        ))}
      </ol>
      <p className="text-muted-foreground text-sm">
        {t("pairingGuide.keepShowing")}
      </p>
    </div>
  );
}
