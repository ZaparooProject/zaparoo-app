import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  createFileRoute,
  useNavigate,
  useParams,
} from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useActiveDeviceKey } from "@/hooks/useActiveDeviceKey";
import { CoreAPI } from "@/lib/coreApi";
import { logger } from "@/lib/logger";
import {
  clearQueuedLibraryImages,
  pauseLibraryThumbnails,
  resumeLibraryThumbnails,
} from "@/lib/libraryImages";
import {
  isPlainFolderEntry,
  LIBRARY_QUERY_KEYS,
  libraryEntryDisplayName,
  soleInitialRootPath,
} from "@/lib/libraryMedia";
import type {
  MediaBrowseEntry,
  MediaBrowseIndexGroup,
  MediaBrowseSort,
} from "@/lib/models";
import { showRateLimitedErrorToast } from "@/lib/toastUtils";
import { useStatusStore } from "@/lib/store";
import {
  browseLocal,
  isLocalPath,
  LOCAL_SYSTEMS,
  localRoots,
} from "@/lib/localPlayback/library";
import { useLocalPlaybackStore } from "@/lib/localPlayback/store";
import type { LocalSystemId } from "@/lib/localPlayback/systems";
import {
  forgetLibraryBrowse,
  libraryBrowseScrollKey,
  librarySearchScrollKey,
  type LibraryBrowseWindowUpdater,
  type LibraryFolderLevel,
  useLibrarySessionStore,
} from "@/lib/librarySessionStore";
import { useTabSessionStore } from "@/lib/tabSessionStore";
import { useCoreFeature } from "@/hooks/useCoreFeature";
import { useLibraryBrowse } from "@/hooks/useLibraryBrowse";
import { useSystemName } from "@/hooks/useSystemName";
import { usePageHeadingFocus } from "@/hooks/usePageHeadingFocus";
import { useBackButtonHandler } from "@/hooks/useBackButtonHandler";
import { PageFrame } from "@/components/PageFrame";
import { BackToTop } from "@/components/BackToTop";
import { EmptyState } from "@/components/wui/EmptyState";
import { Button } from "@/components/wui/Button";
import { HeaderButton } from "@/components/wui/HeaderButton";
import { DelayedLoading } from "@/components/DelayedLoading";
import { InlineLoading } from "@/components/InlineLoading";
import { BackIcon } from "@/lib/images";
import {
  LibraryBrowseList,
  type LibraryBrowseListHandle,
} from "@/components/library/LibraryBrowseList";
import { LibraryHeaderActions } from "@/components/library/LibraryHeader";
import { LibraryLetterJumpModal } from "@/components/library/LibraryLetterJumpModal";
import { LibraryDetailsSurface } from "@/components/library/LibraryDetailsSurface";
import {
  LibraryMediaSelectionContext,
  useLibraryMediaSelection,
} from "@/hooks/useLibraryMediaSelection";
import { LibraryMediaOptionsModal } from "@/components/library/LibraryMediaOptionsModal";
import { LibraryRefinementSummary } from "@/components/library/LibrarySystemRefinementBar";
import { LibrarySearchBody } from "@/components/library/LibraryGameSearch";

export const Route = createFileRoute("/library/$system")({
  component: LibrarySystem,
});

function mediaSortLabelKey(sort: MediaBrowseSort): string {
  switch (sort) {
    case "name-asc":
      return "library.sortTitleAsc";
    case "name-desc":
      return "library.sortTitleDesc";
    case "filename-asc":
      return "library.sortFilenameAsc";
    case "filename-desc":
      return "library.sortFilenameDesc";
  }
}

const EMPTY_FOLDER_LEVELS: LibraryFolderLevel[] = [];

export function LibrarySystem() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { system: systemId } = useParams({ from: "/library/$system" });
  const scrollRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<LibraryBrowseListHandle>(null);
  const jumpGenerationRef = useRef(0);
  const [letterModalOpen, setLetterModalOpen] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [jumpingLabel, setJumpingLabel] = useState<string | null>(null);
  const [pendingJump, setPendingJump] = useState<{
    generation: number;
    targetIndex: number;
  } | null>(null);
  const deviceKey = useActiveDeviceKey();
  const levels = useLibrarySessionStore((state) =>
    state.deviceAddress === deviceKey
      ? (state.folderLevels[systemId] ?? EMPTY_FOLDER_LEVELS)
      : EMPTY_FOLDER_LEVELS,
  );
  const autoEnteredRoot = useLibrarySessionStore(
    (state) =>
      state.deviceAddress === deviceKey &&
      state.autoEnteredRoots[systemId] === true,
  );
  const searchOpen = useLibrarySessionStore(
    (state) =>
      state.deviceAddress === deviceKey &&
      state.embeddedSearchOpen[systemId] === true,
  );
  const mediaSort = useLibrarySessionStore((state) => state.mediaSort);
  const setMediaSort = useLibrarySessionStore((state) => state.setMediaSort);
  const setFolderLevels = useLibrarySessionStore(
    (state) => state.setFolderLevels,
  );
  const setAutoEnteredRoot = useLibrarySessionStore(
    (state) => state.setAutoEnteredRoot,
  );
  const setEmbeddedSearchOpen = useLibrarySessionStore(
    (state) => state.setEmbeddedSearchOpen,
  );
  const connected = useStatusStore((state) => state.connected);
  const corePlatform = useStatusStore((state) => state.corePlatform);
  const gamesIndex = useStatusStore((state) => state.gamesIndex);
  const libraryFeature = useCoreFeature("mediaLibrary");
  const currentPath = levels.at(-1)?.path ?? "";
  const coreLibraryReady =
    connected && gamesIndex.exists && libraryFeature.available;
  // Files on this device sit in this system as folders of their own, next to
  // Core's; inside one, the page lists the device's files instead of Core's.
  const localCatalog = useLocalPlaybackStore((state) => state.catalog);
  const localFolders = useLocalPlaybackStore((state) => state.folders);
  const inLocalFolder = isLocalPath(currentPath);
  const localRootEntries = useMemo(
    () => localRoots(localCatalog, localFolders, systemId),
    [localCatalog, localFolders, systemId],
  );
  const hasLocalMedia = localRootEntries.length > 0;
  const localEntries = useMemo(
    () =>
      inLocalFolder
        ? browseLocal(localCatalog, systemId, currentPath, mediaSort)
        : [],
    [inLocalFolder, localCatalog, systemId, currentPath, mediaSort],
  );
  const browseScrollKey = libraryBrowseScrollKey(
    systemId,
    mediaSort,
    currentPath,
  );
  const searchScrollKey = librarySearchScrollKey(systemId);
  const sessionScrollKey = searchOpen ? searchScrollKey : browseScrollKey;
  const selection = useLibraryMediaSelection(
    searchOpen ? `search:${systemId}` : browseScrollKey,
    deviceKey,
  );
  const { entry: selectedEntry, selectEntry: setSelectedEntry } = selection;
  const forgetScroll = useTabSessionStore((state) => state.forgetScroll);
  const browseWindow = useLibrarySessionStore((state) =>
    state.deviceAddress === deviceKey
      ? (state.browseWindows[browseScrollKey] ?? null)
      : null,
  );
  const updateBrowseWindows = useLibrarySessionStore(
    (state) => state.updateBrowseWindow,
  );
  const updateBrowseWindow = useCallback(
    (updater: LibraryBrowseWindowUpdater) =>
      updateBrowseWindows(browseScrollKey, updater),
    [browseScrollKey, updateBrowseWindows],
  );
  const systemsQuery = useQuery({
    queryKey: ["systems", deviceKey, { all: false, launchables: true }],
    queryFn: () => CoreAPI.systems(undefined, { includeLaunchables: true }),
    enabled: connected,
    staleTime: 60 * 1000,
  });
  const coreSystemName =
    systemsQuery.data?.systems.find((system) => system.id === systemId)?.name ??
    LOCAL_SYSTEMS[systemId as LocalSystemId]?.name ??
    systemId;
  const systemName = useSystemName(systemId, coreSystemName);
  // A root folder opened on the user's behalf stands for the system, so it
  // carries the system's name rather than the folder's.
  const levelName = (index: number) =>
    index === 0 && autoEnteredRoot ? systemName : levels[index]!.name;
  const heading = levels.length > 0 ? levelName(levels.length - 1) : systemName;
  const pageHeading = searchOpen ? t("library.searchTitle") : heading;
  const headingRef = usePageHeadingFocus<HTMLHeadingElement>(pageHeading);
  const browse = useLibraryBrowse({
    deviceKey,
    systemId,
    path: currentPath,
    sort: mediaSort,
    enabled: coreLibraryReady && !inLocalFolder,
    browseWindow,
    updateBrowseWindow,
  });
  const initialRootPath =
    levels.length === 0 &&
    localRootEntries.length === 0 &&
    browse.data?.pages[0]
      ? soleInitialRootPath(browse.data.pages[0])
      : null;
  const initialRoot = initialRootPath
    ? browse.entries.find((entry) => entry?.path === initialRootPath)
    : undefined;
  const autoEnteringInitialRoot = Boolean(initialRootPath && initialRoot);

  useEffect(() => {
    jumpGenerationRef.current++;
    clearQueuedLibraryImages();
    resumeLibraryThumbnails();
  }, [currentPath, mediaSort]);

  useEffect(
    () => () => {
      jumpGenerationRef.current++;
      resumeLibraryThumbnails();
    },
    [],
  );

  // The sole-root shortcut only stands while Core's root is the only one; once
  // this device has a folder here too, the system's root is a real level again.
  useEffect(() => {
    if (hasLocalMedia && autoEnteredRoot) setAutoEnteredRoot(systemId, false);
  }, [autoEnteredRoot, hasLocalMedia, setAutoEnteredRoot, systemId]);

  useEffect(() => {
    if (!initialRootPath || !initialRoot) return;

    setAutoEnteredRoot(systemId, true);
    forgetLibraryBrowse(systemId, mediaSort, initialRootPath);
    setFolderLevels(systemId, [
      {
        name:
          libraryEntryDisplayName(initialRoot, false, corePlatform) ||
          systemName,
        path: initialRootPath,
      },
    ]);
  }, [
    initialRoot,
    initialRootPath,
    corePlatform,
    mediaSort,
    setAutoEnteredRoot,
    setFolderLevels,
    systemId,
    systemName,
  ]);

  const cancelJump = useCallback(() => {
    jumpGenerationRef.current++;
    setPendingJump(null);
    setJumpingLabel(null);
    resumeLibraryThumbnails();
  }, []);

  useEffect(() => {
    if (!pendingJump || browse.entries.length <= pendingJump.targetIndex) {
      return;
    }

    const frame = requestAnimationFrame(() => {
      if (jumpGenerationRef.current !== pendingJump.generation) return;
      listRef.current?.scrollToIndex(pendingJump.targetIndex);
      setPendingJump(null);
      setJumpingLabel(null);
      resumeLibraryThumbnails();
    });
    return () => cancelAnimationFrame(frame);
  }, [browse.entries.length, pendingJump]);

  const failedGroupCount = browse.failedRanges.length;
  useEffect(() => {
    if (failedGroupCount > 0) {
      showRateLimitedErrorToast(t("library.browseError"));
    }
  }, [failedGroupCount, t]);

  const closeSearch = useCallback(() => {
    setEmbeddedSearchOpen(systemId, false);
  }, [setEmbeddedSearchOpen, systemId]);

  const clearBrowseActions = useCallback(() => {
    cancelJump();
    setSelectedEntry(null);
    setLetterModalOpen(false);
    setOptionsOpen(false);
  }, [cancelJump, setSelectedEntry]);

  const goBack = useCallback(() => {
    clearBrowseActions();
    if (searchOpen) {
      closeSearch();
      return;
    }
    if (levels.length > 1) {
      setFolderLevels(systemId, levels.slice(0, -1));
      return;
    }
    if (levels.length === 1 && !autoEnteredRoot) {
      setFolderLevels(systemId, []);
      return;
    }
    void navigate({ to: "/library", resetScroll: false });
  }, [
    autoEnteredRoot,
    clearBrowseActions,
    closeSearch,
    levels,
    navigate,
    searchOpen,
    setFolderLevels,
    systemId,
  ]);

  useBackButtonHandler("library-browser", () => {
    goBack();
    return true;
  });

  const changeMediaSort = (nextSort: MediaBrowseSort) => {
    forgetLibraryBrowse(systemId, nextSort, currentPath);
    setMediaSort(nextSort);
  };

  const selectEntry = (entry: MediaBrowseEntry) => {
    if (isPlainFolderEntry(entry)) {
      setSelectedEntry(null);
      forgetLibraryBrowse(systemId, mediaSort, entry.path);
      setFolderLevels(systemId, [
        ...levels,
        {
          name:
            libraryEntryDisplayName(entry, false, corePlatform) ||
            t("library.folder"),
          path: entry.path,
        },
      ]);
      return;
    }
    setSelectedEntry(entry);
  };

  const selectLetter = async (group: MediaBrowseIndexGroup) => {
    setLetterModalOpen(false);
    setPendingJump(null);
    setJumpingLabel(group.label);
    const generation = ++jumpGenerationRef.current;
    pauseLibraryThumbnails();
    await queryClient.cancelQueries({
      queryKey: [LIBRARY_QUERY_KEYS.image, deviceKey],
    });
    if (jumpGenerationRef.current !== generation) return;

    try {
      const jump = await browse.jumpToGroup(group);
      if (jumpGenerationRef.current !== generation) return;
      browse.commitJump(jump);
      setPendingJump({ generation, targetIndex: jump.targetIndex });
    } catch (error) {
      if (jumpGenerationRef.current !== generation) return;
      logger.error("Failed to jump within media library", error, {
        category: "api",
        action: "mediaBrowseIndexJump",
        severity: "warning",
      });
      showRateLimitedErrorToast(t("library.jumpError"));
      setPendingJump(null);
      setJumpingLabel(null);
      resumeLibraryThumbnails();
    }
  };

  const listEntries = inLocalFolder
    ? localEntries
    : currentPath === ""
      ? [...browse.entries, ...localRootEntries]
      : browse.entries;
  // A list made only of this device's files shows whatever state Core is in.
  const coreStatesShow = !inLocalFolder && !hasLocalMedia;

  let content: ReactNode;
  if (!connected && coreStatesShow) {
    content = <EmptyState title={t("library.disconnected")} />;
  } else if (connected && coreStatesShow && !libraryFeature.available) {
    content = (
      <EmptyState
        title={t("library.updateCore")}
        description={t("features.requiresCoreVersion", {
          version: libraryFeature.requiredVersion,
        })}
      />
    );
  } else if (connected && coreStatesShow && !gamesIndex.exists) {
    content = <EmptyState title={t("library.databaseRequired")} />;
  } else if (
    !inLocalFolder &&
    coreLibraryReady &&
    (browse.isLoading || autoEnteringInitialRoot) &&
    (currentPath !== "" || !hasLocalMedia)
  ) {
    content = (
      <DelayedLoading>
        <InlineLoading label={t("library.loadingFolder")} />
      </DelayedLoading>
    );
  } else if (
    !inLocalFolder &&
    browse.isError &&
    (currentPath !== "" || !hasLocalMedia)
  ) {
    content = (
      <EmptyState
        title={t("library.browseError")}
        action={
          <Button
            label={t("library.tryAgain")}
            variant="outline"
            onClick={() => void browse.refetch()}
          />
        }
      />
    );
  } else if (listEntries.length === 0) {
    content = <EmptyState title={t("library.emptyFolder")} />;
  } else {
    content = (
      <LibraryBrowseList
        key={browseScrollKey}
        ref={listRef}
        entries={listEntries}
        systemId={systemId}
        deviceKey={deviceKey}
        scrollRef={scrollRef}
        hasNextPage={!inLocalFolder && Boolean(browse.hasNextPage)}
        isFetchingNextPage={browse.isFetchingNextPage}
        imagesPaused={jumpingLabel !== null}
        interactionDisabled={jumpingLabel !== null}
        onFetchMore={() => void browse.fetchMore()}
        onSelect={selectEntry}
        selectedEntry={selectedEntry}
        onLoadIndex={browse.loadIndex}
        isLoadingIndex={browse.isLoadingIndex}
        failedRanges={browse.failedRanges}
      />
    );
  }

  return (
    <LibraryMediaSelectionContext.Provider value={selection}>
      <PageFrame
        headerMode="content-wide"
        breadcrumbs={[
          {
            to: "/library",
            label: t("library.title"),
            onNavigate: clearBrowseActions,
          },
          ...((searchOpen && levels.length === 0) ||
          (!autoEnteredRoot && levels.length > 0)
            ? [
                {
                  label: systemName,
                  onClick: () => {
                    clearBrowseActions();
                    if (searchOpen) closeSearch();
                    setFolderLevels(systemId, []);
                  },
                },
              ]
            : []),
          ...levels
            .slice(0, searchOpen ? undefined : -1)
            .map((_level, index) => ({
              label: levelName(index),
              onClick: () => {
                clearBrowseActions();
                if (searchOpen) closeSearch();
                setFolderLevels(systemId, levels.slice(0, index + 1));
              },
            })),
        ]}
        layout="workspace"
        supportingPane={
          <LibraryDetailsSurface
            selection={selection}
            systemId={systemId}
            deviceKey={deviceKey}
          />
        }
        onSwipeBack={goBack}
        scrollRef={scrollRef}
        sessionScrollKey={sessionScrollKey}
        headerLeft={
          <HeaderButton
            onClick={goBack}
            icon={<BackIcon size="24" />}
            aria-label={t("nav.back")}
          />
        }
        headerCenter={
          <h1
            ref={headingRef}
            className="text-foreground text-xl"
            title={pageHeading}
          >
            {pageHeading}
          </h1>
        }
        headerRight={
          searchOpen ? undefined : (
            <LibraryHeaderActions
              onSearch={() => {
                forgetScroll(searchScrollKey);
                cancelJump();
                setSelectedEntry(null);
                setLetterModalOpen(false);
                setOptionsOpen(false);
                setEmbeddedSearchOpen(systemId, true);
              }}
              onOpenOptions={() => setOptionsOpen(true)}
              searchDisabled={
                (!coreLibraryReady && !hasLocalMedia) || jumpingLabel !== null
              }
              optionsDisabled={
                (!coreLibraryReady && !hasLocalMedia) || jumpingLabel !== null
              }
              optionsActive={optionsOpen || mediaSort !== "name-asc"}
            />
          )
        }
      >
        {searchOpen ? (
          <LibrarySearchBody initialSystemId={systemId} scrollRef={scrollRef} />
        ) : (
          <>
            <LibraryRefinementSummary
              labels={
                mediaSort === "name-asc"
                  ? []
                  : [t(mediaSortLabelKey(mediaSort))]
              }
              onClear={() => changeMediaSort("name-asc")}
            />
            {jumpingLabel && (
              <DelayedLoading>
                <InlineLoading
                  label={t("library.jumpingTo", { label: jumpingLabel })}
                  className="pt-0 pb-3"
                />
              </DelayedLoading>
            )}
            {content}
            <BackToTop scrollContainerRef={scrollRef} threshold={200} />
          </>
        )}
      </PageFrame>

      <LibraryMediaOptionsModal
        isOpen={optionsOpen}
        close={() => setOptionsOpen(false)}
        value={mediaSort}
        onChange={changeMediaSort}
        canGoToLetter={currentPath !== "" && !inLocalFolder}
        onGoToLetter={() => {
          setOptionsOpen(false);
          setLetterModalOpen(true);
        }}
      />
      <LibraryLetterJumpModal
        isOpen={letterModalOpen}
        close={() => setLetterModalOpen(false)}
        systemId={systemId}
        path={currentPath}
        deviceKey={deviceKey}
        sort={mediaSort}
        onSelect={(group) => void selectLetter(group)}
      />
    </LibraryMediaSelectionContext.Provider>
  );
}
