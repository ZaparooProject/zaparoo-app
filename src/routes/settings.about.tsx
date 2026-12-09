import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { Browser } from "@capacitor/browser";
import { PageFrame } from "@/components/PageFrame";
import { HeaderButton } from "@/components/wui/HeaderButton";
import { Card } from "@/components/wui/Card";
import { Button } from "@/components/wui/Button.tsx";
import { BackIcon, ExternalIcon, NextIcon } from "@/lib/images";
import { usePageHeadingFocus } from "@/hooks/usePageHeadingFocus";
import { appBackNavigationOptions } from "@/lib/tabSessionStore";
import { getReleaseDisplayVersion } from "@/lib/whatsNew";

export const Route = createFileRoute("/settings/about")({
  component: About,
});

export function About() {
  const { t } = useTranslation();
  const displayVersion = getReleaseDisplayVersion(
    import.meta.env.VITE_RELEASE_KEY,
    import.meta.env.VITE_VERSION,
  );
  const headingRef = usePageHeadingFocus<HTMLHeadingElement>(
    t("settings.about.title"),
  );
  const router = useRouter();
  const goBack = () =>
    void router.navigate(appBackNavigationOptions("/settings"));

  return (
    <PageFrame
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
          {t("settings.about.title")}
        </h1>
      }
    >
      <div className="flex flex-col gap-8">
        <div className="text-center">
          <h2 className="text-2xl font-bold">Zaparoo App</h2>
          <p>
            {t("settings.about.version", {
              version: displayVersion,
            })}
          </p>
        </div>

        <div className="flex flex-col gap-2">
          <div className="flex flex-row justify-between">
            <span>Callan Barrett</span>
            <span>{t("settings.about.roleDeveloper")}</span>
          </div>
          <div className="flex flex-row justify-between">
            <span>Tim Wilsie</span>
            <span>{t("settings.about.roleDesigner")}</span>
          </div>
        </div>

        <div className="flex flex-col gap-2">
          <h3 className="text-center text-lg font-bold">
            {t("settings.about.translationsBy")}
          </h3>
          <div className="flex flex-row justify-between">
            <span>Seexelas</span>
            <span>French/Français</span>
          </div>
          <div className="flex flex-row justify-between">
            <span>Phoenix, Anime0t4ku</span>
            <span>Dutch/Nederlands</span>
          </div>
          <div className="flex flex-row justify-between">
            <span>Anime0t4ku</span>
            <span>Japanese/日本語</span>
          </div>
          <div className="flex flex-row justify-between">
            <span>Pink Melon</span>
            <span>Korean/한국어</span>
          </div>
          <div className="flex flex-row justify-between">
            <span>RetroCastle</span>
            <span>Chinese (Simplified)/中文</span>
          </div>
          <div className="flex flex-row justify-between">
            <span>Ze Conehead</span>
            <span>German/Deutsch</span>
          </div>
          <div className="flex flex-row justify-between">
            <span>Carlos R.</span>
            <span>Spanish/Español</span>
          </div>
        </div>

        <div className="flex flex-col gap-3">
          <h3 className="text-center text-lg font-bold">
            {t("settings.about.wizzodev")}
          </h3>

          <div className="text-center">
            <span>Jon</span>, <span>RetroRGB</span>, <span>theypsilon</span>,{" "}
            <span>Dan Doyle</span>, <span>Phil Felice</span>,{" "}
            <span>The8Flux</span>, <span>Alexander Facchini</span>,{" "}
            <span>Lu&apos;s Retro Source</span>, <span>Tony Shadwick</span>,{" "}
            <span>Clinton Cronin</span>, <span>Tuxosaurus</span>,{" "}
            <span>Retrosoft Studios</span>, <span>Casey McGinty</span>,{" "}
            <span className="text-warning">Biddle</span>, <span>Shijuro</span>,{" "}
            <span className="text-warning">TheJesusFish</span>,{" "}
            <span>disctoad</span>, <span>ayoub</span>,{" "}
            <span>Michael Quinn</span>, <span>Lina Blue</span>,{" "}
            <span className="text-warning">Filip Kindt</span>,{" "}
            <span>Not Work</span>, <span>angel rooney</span>,{" "}
            <span>Danny Garfield</span>, <span>Antony Boudreau</span>,{" "}
            <span>Diego</span>, <span>Rick Rambo</span>,{" "}
            <span>Phil Flanagan</span>, <span>Roger Moseley</span>,{" "}
            <span>Bryan Adams</span>, <span>Drakonas</span>,{" "}
            <span>Jedidiah Foster</span>, <span>Paul Levering</span>,{" "}
            <span>David Moore</span>
          </div>

          <Button
            label={t("settings.about.joinPatreon")}
            icon={<ExternalIcon size="20" />}
            className="mx-auto w-full"
            intent="pro"
            onClick={() =>
              Browser.open({
                url: "https://patreon.com/wizzo",
              })
            }
          />
        </div>

        <Card>
          <Link to="/settings/licenses" className="settings-nav-row">
            <span>{t("settings.licenses.title")}</span>
            <span aria-hidden="true" className="shrink-0">
              <NextIcon size="20" />
            </span>
          </Link>
        </Card>
      </div>
    </PageFrame>
  );
}
