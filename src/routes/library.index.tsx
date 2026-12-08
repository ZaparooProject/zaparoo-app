import {
  type ReactNode,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useActiveDeviceKey } from "@/hooks/useActiveDeviceKey";
import { CoreAPI } from "@/lib/coreApi";
import type { System } from "@/lib/models";
import {
  filterSystemCatalog,
  systemHasIndexedMedia,
  systemIsLaunchable,
  systemManufacturers,
  systemSubtitle,
  type SystemReleasePeriod,
  type SystemSort,
} from "@/lib/systemFilters";
import { useStatusStore } from "@/lib/store";
import { mergeLocalSystems } from "@/lib/localPlayback/library";
import { useLocalPlaybackStore } from "@/lib/localPlayback/store";
import {
  forgetLibraryBrowse,
  useLibrarySessionStore,
} from "@/lib/librarySessionStore";
import { useTabSessionStore } from "@/lib/tabSessionStore";
import { useCoreFeature } from "@/hooks/useCoreFeature";
import { useFullSidebar } from "@/hooks/useNavigationMode";
import { usePageHeadingFocus } from "@/hooks/usePageHeadingFocus";
import { useSystemsWithDisplayNames } from "@/hooks/useSystemName";
import { PageFrame } from "@/components/PageFrame";
import { BackToTop } from "@/components/BackToTop";
import { SystemFilterControls } from "@/components/SystemFilterControls";
import { LibraryHeaderActions } from "@/components/library/LibraryHeader";
import { LibrarySystemFiltersModal } from "@/components/library/LibrarySystemFiltersModal";
import { LibrarySystemRefinementBar } from "@/components/library/LibrarySystemRefinementBar";
import { LibraryLaunchableModal } from "@/components/library/LibraryLaunchableModal";
import { getTabBarPanelId, getTabBarTabId } from "@/components/wui/tabBarIds";
import { EmptyState } from "@/components/wui/EmptyState";
import { Button } from "@/components/wui/Button";
import { TabBar } from "@/components/wui/TabBar";
import { LibraryLinkButton } from "@/components/library/LibraryLinkButton";
import { LibraryCollectionList } from "@/components/library/LibraryCollectionList";
import { Skeleton } from "@/components/ui/skeleton";
import { NextIcon } from "@/lib/images";
import { useHapticPress } from "@/hooks/useHapticPress";

export const Route = createFileRoute("/library/")({
  component: Library,
});

export function Library() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const handleHapticPress = useHapticPress();
  const headingRef = usePageHeadingFocus<HTMLHeadingElement>(
    t("library.title"),
  );
  const scrollRef = useRef<HTMLDivElement>(null);
  const view = useLibrarySessionStore((state) => state.view);
  const setView = useLibrarySessionStore((state) => state.setView);
  const selectedCategory = useLibrarySessionStore((state) => state.category);
  const setSelectedCategory = useLibrarySessionStore(
    (state) => state.setCategory,
  );
  const manufacturerFilter = useLibrarySessionStore(
    (state) => state.manufacturer,
  );
  const setManufacturerFilter = useLibrarySessionStore(
    (state) => state.setManufacturer,
  );
  const releasePeriod = useLibrarySessionStore((state) => state.releasePeriod);
  const setReleasePeriod = useLibrarySessionStore(
    (state) => state.setReleasePeriod,
  );
  const sort = useLibrarySessionStore((state) => state.sort);
  const setSort = useLibrarySessionStore((state) => state.setSort);
  const mediaSort = useLibrarySessionStore((state) => state.mediaSort);
  const folderLevels = useLibrarySessionStore((state) => state.folderLevels);
  const forgetScroll = useTabSessionStore((state) => state.forgetScroll);
  const activateLibraryDevice = useLibrarySessionStore(
    (state) => state.activateDevice,
  );
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [draftManufacturer, setDraftManufacturer] = useState("");
  const [draftReleasePeriod, setDraftReleasePeriod] =
    useState<SystemReleasePeriod>("any");
  const [draftSort, setDraftSort] = useState<SystemSort>("name-asc");
  const [launchableSystem, setLaunchableSystem] = useState<System | null>(null);
  const [launchableOpen, setLaunchableOpen] = useState(false);
  const connected = useStatusStore((state) => state.connected);
  const gamesIndex = useStatusStore((state) => state.gamesIndex);
  const deviceKey = useActiveDeviceKey();
  useLayoutEffect(() => {
    activateLibraryDevice(deviceKey);
  }, [activateLibraryDevice, deviceKey]);
  const libraryFeature = useCoreFeature("mediaLibrary");
  const favoritesFeature = useCoreFeature("mediaFavorites");
  const preferencesFeature = useCoreFeature("mediaPreferences", {
    requireKnownSupport: true,
  });
  const coreLibraryReady =
    connected && gamesIndex.exists && libraryFeature.available;
  const systemsQuery = useQuery({
    queryKey: ["systems", deviceKey, { all: false, launchables: true }],
    queryFn: () => CoreAPI.systems(undefined, { includeLaunchables: true }),
    enabled: coreLibraryReady,
    staleTime: 60 * 1000,
  });
  const localCatalog = useLocalPlaybackStore((state) => state.catalog);
  // Files on this device join Core's own Audio, Video and Image systems, and
  // are the whole list when there is no Core library to show.
  const catalogSystems = useMemo(
    () =>
      mergeLocalSystems(
        coreLibraryReady ? (systemsQuery.data?.systems ?? []) : [],
        localCatalog,
      ),
    [coreLibraryReady, systemsQuery.data?.systems, localCatalog],
  );
  const hasLocalMedia = catalogSystems.some((system) => system.hasLocalMedia);
  const allSystems = useSystemsWithDisplayNames(catalogSystems);
  const { systems, categories } = useMemo(
    () =>
      filterSystemCatalog(allSystems, {
        category: selectedCategory,
        includeLaunchables: true,
        manufacturer: manufacturerFilter,
        query: "",
        releasePeriod,
        sort,
      }),
    [allSystems, selectedCategory, manufacturerFilter, releasePeriod, sort],
  );
  const manufacturerOptions = useMemo(
    () => systemManufacturers(allSystems),
    [allSystems],
  );
  const draftResultCount = useMemo(
    () =>
      filterSystemCatalog(allSystems, {
        category: selectedCategory,
        includeLaunchables: true,
        manufacturer: draftManufacturer,
        query: "",
        releasePeriod: draftReleasePeriod,
      }).systems.length,
    [allSystems, selectedCategory, draftManufacturer, draftReleasePeriod],
  );
  const availableSystemCount = allSystems.filter(
    (system) => systemHasIndexedMedia(system) || systemIsLaunchable(system),
  ).length;
  const systemTabIdPrefix = "library-system-category-tab";
  const selectedCategoryTabId = getTabBarTabId(
    selectedCategory,
    systemTabIdPrefix,
  );
  const selectedCategoryPanelId = getTabBarPanelId(selectedCategoryTabId);
  const systemsViewTabId = getTabBarTabId("systems", "library-view-tab");
  const collectionsViewTabId = getTabBarTabId(
    "collections",
    "library-view-tab",
  );
  const selectedView = favoritesFeature.available ? view : "systems";
  // The persistent sidebar lists Systems and Collections as destinations, so
  // the page shows the chosen view under its own heading instead of tabs.
  const sidebarViews = useFullSidebar();
  const viewTabs = favoritesFeature.available && !sidebarViews;

  const openOptions = () => {
    setDraftManufacturer(manufacturerFilter);
    setDraftReleasePeriod(releasePeriod);
    setDraftSort(sort);
    setOptionsOpen(true);
  };
  const clearOptions = () => {
    setManufacturerFilter("");
    setReleasePeriod("any");
    setSort("name-asc");
  };
  const optionsActive =
    manufacturerFilter !== "" || releasePeriod !== "any" || sort !== "name-asc";
  const beginSystemNavigation = (systemId: string) => {
    const path = folderLevels[systemId]?.at(-1)?.path ?? "";
    forgetLibraryBrowse(systemId, mediaSort, path);
  };

  const withLibrarySections = (systemsContent: ReactNode) => (
    <div className="flex flex-col gap-4">
      {viewTabs && (
        <TabBar
          label={t("library.browseBy")}
          role="tab"
          options={[
            {
              value: "systems",
              label: t("library.systems"),
              id: systemsViewTabId,
            },
            {
              value: "collections",
              label: t("library.collections"),
              id: collectionsViewTabId,
            },
          ]}
          value={selectedView}
          onChange={(next) => {
            setView(next);
            scrollRef.current?.scrollTo?.({ top: 0 });
          }}
        />
      )}
      <section
        id={viewTabs ? getTabBarPanelId(systemsViewTabId) : undefined}
        role={viewTabs ? "tabpanel" : undefined}
        aria-labelledby={
          viewTabs ? systemsViewTabId : "library-systems-heading"
        }
        hidden={selectedView !== "systems"}
      >
        <h2
          id="library-systems-heading"
          className={viewTabs ? "sr-only" : "text-lg font-semibold"}
        >
          {t("library.systems")}
        </h2>
        {systemsContent}
      </section>
      {favoritesFeature.available && (
        <section
          id={viewTabs ? getTabBarPanelId(collectionsViewTabId) : undefined}
          role={viewTabs ? "tabpanel" : undefined}
          aria-labelledby={
            viewTabs ? collectionsViewTabId : "library-collections-heading"
          }
          hidden={selectedView !== "collections"}
          className={viewTabs ? undefined : "flex flex-col gap-2"}
        >
          {!viewTabs && (
            <h2
              id="library-collections-heading"
              className="text-lg font-semibold"
            >
              {t("library.collections")}
            </h2>
          )}
          <LibraryCollectionList
            preferencesAvailable={preferencesFeature.available}
          />
        </section>
      )}
    </div>
  );

  // With files on this device the systems list always shows: Core's states
  // only take over the page when there is nothing else to list.
  let content: ReactNode;
  if (!connected && !hasLocalMedia) {
    content = <EmptyState title={t("library.disconnected")} />;
  } else if (connected && !hasLocalMedia && !libraryFeature.available) {
    content = (
      <EmptyState
        title={t("library.updateCore")}
        description={t("features.requiresCoreVersion", {
          version: libraryFeature.requiredVersion,
        })}
      />
    );
  } else if (connected && !hasLocalMedia && !gamesIndex.exists) {
    content = withLibrarySections(
      <EmptyState
        title={t("library.databaseRequired")}
        action={
          <LibraryLinkButton
            to="/settings"
            search={{ focus: "database" }}
            label={t("library.openMediaSettings")}
          />
        }
      />,
    );
  } else if (coreLibraryReady && systemsQuery.isLoading && !hasLocalMedia) {
    content = withLibrarySections(
      <div role="status" aria-label={t("library.loadingSystems")}>
        <span className="sr-only">{t("library.loadingSystems")}</span>
        <div aria-hidden="true">
          {["w-40", "w-52", "w-36", "w-48", "w-44"].map((titleWidth) => (
            <div
              key={titleWidth}
              data-testid="library-system-skeleton"
              className="border-border flex min-h-[56px] items-center justify-between gap-3 border-b px-1 py-3 last:border-b-0"
            >
              <div className="flex flex-1 flex-col gap-2">
                <Skeleton className={`h-5 ${titleWidth}`} />
                <Skeleton className="h-4 w-28" />
              </div>
              <Skeleton className="h-5 w-5" />
            </div>
          ))}
        </div>
      </div>,
    );
  } else if (coreLibraryReady && systemsQuery.isError && !hasLocalMedia) {
    content = withLibrarySections(
      <EmptyState
        title={t("library.systemsError")}
        action={
          <Button
            label={t("library.tryAgain")}
            variant="outline"
            onClick={() => void systemsQuery.refetch()}
          />
        }
      />,
    );
  } else if (availableSystemCount === 0) {
    content = withLibrarySections(
      <EmptyState title={t("library.noSystems")} />,
    );
  } else {
    content = withLibrarySections(
      <>
        <SystemFilterControls
          categories={categories}
          category={selectedCategory}
          onCategoryChange={setSelectedCategory}
          showSearch={false}
          tabIdPrefix={systemTabIdPrefix}
          variant="page"
        />
        <LibrarySystemRefinementBar
          activeManufacturer={manufacturerFilter}
          releasePeriod={releasePeriod}
          sort={sort}
          onClearAll={clearOptions}
        />
        <div
          id={selectedCategoryPanelId}
          role="tabpanel"
          aria-labelledby={selectedCategoryTabId}
          tabIndex={-1}
        >
          {systems.length === 0 ? (
            <EmptyState
              className="h-32"
              title={t("systemSelector.noResults")}
              description={t("systemSelector.noResultsHint")}
            />
          ) : (
            <nav aria-label={t("library.systemsLabel")}>
              {systems.map((system, index) => {
                const subtitle = systemSubtitle(system);
                const rowClassName = `flex min-h-[56px] items-center justify-between gap-3 px-1 py-3 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none${
                  index === systems.length - 1 ? "" : " border-border border-b"
                }`;
                const rowContent = (
                  <>
                    <span className="flex min-w-0 flex-col">
                      <span className="font-medium">{system.name}</span>
                      {subtitle && (
                        <span className="text-muted-foreground text-sm">
                          {subtitle}
                        </span>
                      )}
                    </span>
                    <span
                      aria-hidden="true"
                      className="text-muted-foreground shrink-0"
                    >
                      <NextIcon size="20" />
                    </span>
                  </>
                );
                // Virtual systems own no browsable media; Core rejects their
                // IDs in media.browse, so they open launch/write actions instead.
                if (systemIsLaunchable(system)) {
                  return (
                    <button
                      key={system.id}
                      type="button"
                      onClick={() => {
                        setLaunchableSystem(system);
                        setLaunchableOpen(true);
                      }}
                      onPointerUp={handleHapticPress}
                      className={`${rowClassName} w-full text-left`}
                    >
                      {rowContent}
                    </button>
                  );
                }
                return (
                  <Link
                    key={system.id}
                    to="/library/$system"
                    params={{ system: system.id }}
                    onClick={() => beginSystemNavigation(system.id)}
                    onPointerUp={handleHapticPress}
                    className={rowClassName}
                  >
                    {rowContent}
                  </Link>
                );
              })}
            </nav>
          )}
        </div>
      </>,
    );
  }

  return (
    <>
      <PageFrame
        headerMode="content-wide"
        layout="workspace"
        scrollRef={scrollRef}
        headerCenter={
          <h1 ref={headingRef} className="text-foreground text-xl">
            {t("library.title")}
          </h1>
        }
        headerRight={
          <LibraryHeaderActions
            onSearch={() => {
              forgetScroll("/library/search");
              void navigate({ to: "/library/search" });
            }}
            onOpenOptions={openOptions}
            showOptions={selectedView === "systems"}
            searchDisabled={!coreLibraryReady && !hasLocalMedia}
            optionsDisabled={
              (!coreLibraryReady && !hasLocalMedia) ||
              (coreLibraryReady && systemsQuery.isLoading)
            }
            optionsActive={optionsOpen || optionsActive}
          />
        }
      >
        {content}
        <BackToTop scrollContainerRef={scrollRef} threshold={200} />
      </PageFrame>
      <LibraryLaunchableModal
        isOpen={launchableOpen}
        close={() => setLaunchableOpen(false)}
        system={launchableSystem}
        deviceKey={deviceKey}
      />
      <LibrarySystemFiltersModal
        isOpen={optionsOpen}
        close={() => setOptionsOpen(false)}
        manufacturers={manufacturerOptions}
        selectedManufacturer={draftManufacturer}
        onSelectedManufacturerChange={setDraftManufacturer}
        releasePeriod={draftReleasePeriod}
        onReleasePeriodChange={setDraftReleasePeriod}
        sort={draftSort}
        onSortChange={setDraftSort}
        resultCount={draftResultCount}
        onReset={() => {
          setDraftManufacturer("");
          setDraftReleasePeriod("any");
          setDraftSort("name-asc");
        }}
        onApply={() => {
          setManufacturerFilter(draftManufacturer);
          setReleasePeriod(draftReleasePeriod);
          setSort(draftSort);
          setOptionsOpen(false);
        }}
      />
    </>
  );
}
