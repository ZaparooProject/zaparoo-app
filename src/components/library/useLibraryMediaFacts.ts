import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { CoreAPI } from "@/lib/coreApi";
import {
  entrySystemId,
  fetchLibraryMediaMeta,
  LIBRARY_QUERY_KEYS,
  mediaRefKey,
  multiDiscFolderPath,
  multiDiscRequestMode,
  multiDiscSetEntries,
  type LibraryDetailFactType,
} from "@/lib/libraryMedia";
import { libraryTagDisplayLabel } from "@/lib/libraryTagLabels";
import type { MediaBrowseEntry, TagInfo } from "@/lib/models";
import { useStatusStore } from "@/lib/store";

/**
 * Query-key part for a multi-disc entry's art and metadata, which Core is
 * asked for differently once it reports a version with folder art support.
 */
export function useMultiDiscRequestKey(
  entry: MediaBrowseEntry | null,
): readonly string[] {
  const coreVersion = useStatusStore((state) => state.coreVersion);
  const mode = entry ? multiDiscRequestMode(entry, coreVersion) : null;
  return mode ? [mode] : [];
}

/** One cached metadata request per media, shared by every details surface. */
/** Query key of an entry's media.meta, shared with edits that replace it. */
export function useLibraryMediaMetaKey(
  entry: MediaBrowseEntry | null,
  systemId: string,
  deviceKey: string,
) {
  const multiDiscKey = useMultiDiscRequestKey(entry);
  return [
    LIBRARY_QUERY_KEYS.meta,
    deviceKey,
    ...(entry ? mediaRefKey(entry, systemId) : [null, "", ""]),
    ...multiDiscKey,
  ];
}

export function useLibraryMediaMeta(
  entry: MediaBrowseEntry | null,
  systemId: string,
  deviceKey: string,
  enabled: boolean,
) {
  const queryKey = useLibraryMediaMetaKey(entry, systemId, deviceKey);
  return useQuery({
    queryKey,
    queryFn: ({ signal }) => {
      if (!entry) throw new Error("Media selection is unavailable");
      return fetchLibraryMediaMeta(entry, systemId, signal);
    },
    enabled: enabled && entry !== null,
    staleTime: 5 * 60 * 1000,
    gcTime: 10 * 60 * 1000,
    retry: false,
  });
}

/** The discs of a multi-disc entry, read by browsing its folder. */
export function useLibraryMultiDiscSet(
  entry: MediaBrowseEntry | null,
  systemId: string,
  deviceKey: string,
  enabled: boolean,
) {
  const folder = entry ? multiDiscFolderPath(entry) : null;
  const system = entry ? entrySystemId(entry, systemId) : "";
  return useQuery({
    queryKey: [
      LIBRARY_QUERY_KEYS.browse,
      deviceKey,
      "discSet",
      system,
      folder,
      entry?.mediaId ?? null,
    ],
    queryFn: async ({ signal }) => {
      if (!folder) throw new Error("Multi-disc folder is unavailable");
      const response = await CoreAPI.mediaBrowse(
        {
          path: folder,
          systems: system ? [system] : undefined,
          maxResults: 1000,
        },
        signal,
      );
      return multiDiscSetEntries(response, entry?.mediaId);
    },
    enabled: enabled && folder !== null,
    staleTime: 5 * 60 * 1000,
    gcTime: 10 * 60 * 1000,
    retry: false,
  });
}

/** Display value for one fact tag, with player counts spelled out. */
export function useLibraryFactValueLabel() {
  const { t } = useTranslation();
  return (type: LibraryDetailFactType, tag: TagInfo) => {
    const value = libraryTagDisplayLabel(tag, t);
    if (type !== "players") return value;
    const count = Number(value);
    return Number.isInteger(count) && count >= 0
      ? t("library.playerCount", { count })
      : t("library.playersValue", { value });
  };
}
