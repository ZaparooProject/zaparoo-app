import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import {
  BookmarkIcon,
  HeartIcon,
  PlusIcon,
  ThumbsDownIcon,
  ThumbsUpIcon,
  TrophyIcon,
} from "lucide-react";
import { useActiveDeviceKey } from "@/hooks/useActiveDeviceKey";
import { useCoreFeature } from "@/hooks/useCoreFeature";
import { CoreAPI } from "@/lib/coreApi";
import { LIBRARY_QUERY_KEYS } from "@/lib/libraryMedia";
import { useStatusStore } from "@/lib/store";
import { Button } from "@/components/wui/Button";
import { InlineLoading } from "@/components/InlineLoading";
import { DelayedLoading } from "@/components/DelayedLoading";
import { useTabSessionStore } from "@/lib/tabSessionStore";
import { HistoryIcon, NextIcon } from "@/lib/images";
import { LibraryLinkButton } from "@/components/library/LibraryLinkButton";
import { EmptyState } from "@/components/wui/EmptyState";
import { TextInput } from "@/components/wui/TextInput";

// Lists the user builds come first, then the ones play history fills in.
// The sidebar lists them in the same order (`src/lib/appSections.ts`).
const collections = [
  {
    to: "/library/favorites",
    label: "library.favorites",
    Icon: HeartIcon,
    scope: "favorites",
  },
  {
    to: "/library/play-later",
    label: "library.playLater",
    Icon: BookmarkIcon,
    scope: "play-later",
  },
  {
    to: "/library/liked",
    label: "library.liked",
    Icon: ThumbsUpIcon,
    scope: "liked",
  },
  {
    to: "/library/disliked",
    label: "library.disliked",
    Icon: ThumbsDownIcon,
    scope: "disliked",
  },
  {
    to: "/library/recent",
    label: "library.recentlyPlayedShort",
    Icon: HistoryIcon,
    scope: "recent",
  },
  {
    to: "/library/top",
    label: "library.topPlayed",
    Icon: TrophyIcon,
    scope: "top",
  },
] as const;

export function LibraryCollectionList({
  preferencesAvailable,
}: {
  preferencesAvailable: boolean;
}) {
  const { t } = useTranslation();
  const forgetScroll = useTabSessionStore((state) => state.forgetScroll);
  const [query, setQuery] = useState("");
  const deviceKey = useActiveDeviceKey();
  const connected = useStatusStore((state) => state.connected);
  const decksFeature = useCoreFeature("decks", { requireKnownSupport: true });
  const decksQuery = useQuery({
    queryKey: [LIBRARY_QUERY_KEYS.decks, deviceKey],
    queryFn: ({ signal }) => CoreAPI.decks(signal),
    enabled: connected && Boolean(deviceKey) && decksFeature.available,
    refetchOnMount: "always",
  });
  const historyFeature = useCoreFeature("mediaRecents", {
    requireKnownSupport: true,
  });
  const visible = collections.filter(({ scope }) => {
    if (scope === "recent" || scope === "top") return historyFeature.available;
    return scope === "favorites" || preferencesAvailable;
  });
  const visibleDecks = (decksQuery.data?.decks ?? []).filter((deck) =>
    deck.name.toLowerCase().includes(query.trim().toLowerCase()),
  );

  return (
    <div className="library-collections">
      {visible.length > 0 && (
        <nav
          aria-label={t("library.collections")}
          className="library-collection-links"
        >
          {visible.map(({ to, label, Icon, scope }) => (
            <LibraryLinkButton
              key={scope}
              to={to}
              variant="outline"
              label={t(label)}
              icon={<Icon size={20} />}
              className="px-3 text-sm whitespace-normal"
              onClick={() => forgetScroll(`library:${scope}:list`)}
            />
          ))}
        </nav>
      )}
      {decksFeature.available && (
        <section
          aria-label={t("decks.title")}
          className="library-decks flex flex-col gap-2"
        >
          <h2 className="text-lg font-semibold">{t("decks.title")}</h2>
          <div className="library-decks-toolbar">
            <TextInput
              type="search"
              aria-label={t("decks.search")}
              placeholder={t("decks.search")}
              value={query}
              setValue={setQuery}
              clearable
            />
            <LibraryLinkButton
              to="/library/decks/new"
              variant="fill"
              icon={<PlusIcon size={20} />}
              label={t("decks.new")}
              className="w-full max-w-none"
            />
          </div>
          {decksQuery.isError ? (
            <EmptyState
              size="compact"
              title={t("decks.loadError")}
              action={
                <Button
                  label={t("library.tryAgain")}
                  variant="outline"
                  onClick={() => void decksQuery.refetch()}
                />
              }
            />
          ) : decksQuery.isLoading ? (
            <DelayedLoading>
              <InlineLoading label={t("decks.loading")} />
            </DelayedLoading>
          ) : visibleDecks.length > 0 ? (
            <nav aria-label={t("decks.title")}>
              {visibleDecks.map((deck) => (
                <Link
                  key={deck.deckId}
                  to="/library/decks/$deckId"
                  params={{ deckId: deck.deckId }}
                  className="border-border focus-visible:ring-ring flex min-h-14 items-center justify-between gap-3 border-b px-1 py-3 last:border-b-0 focus-visible:ring-2 focus-visible:outline-none"
                >
                  <span className="flex min-w-0 flex-col">
                    <span className="font-medium">{deck.name}</span>
                    <span className="text-muted-foreground text-sm">
                      {[
                        deck.saved &&
                          (deck.ownedBy
                            ? t("decks.savedFrom", { name: deck.ownedBy })
                            : t("decks.saved")),
                        t("library.itemCount", { count: deck.itemCount }),
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </span>
                  <span
                    aria-hidden="true"
                    className="text-muted-foreground shrink-0"
                  >
                    <NextIcon size="20" />
                  </span>
                </Link>
              ))}
            </nav>
          ) : !query.trim() ? (
            <EmptyState size="compact" title={t("decks.empty")} />
          ) : (
            <EmptyState size="compact" title={t("decks.noMatching")} />
          )}
        </section>
      )}
    </div>
  );
}
