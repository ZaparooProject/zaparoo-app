import type { QueryClient } from "@tanstack/react-query";
import { CoreAPI, isRequestCancelledError } from "@/lib/coreApi";
import { isCoreFeatureAvailable } from "@/lib/featureGates";
import { useStatusStore } from "@/lib/store";
import { filenameFromPath } from "@/lib/path";
import { getDefaultMediaWriteValue } from "@/lib/mediaWriteTarget";
import type {
  MediaBrowseEntry,
  MediaBrowseResponse,
  MediaImageResponse,
  MediaMeta,
  MediaMetaParams,
  MediaMetaResponse,
  MediaTagsUpdateParams,
  SearchResultGame,
  TagInfo,
} from "@/lib/models";

export const LIBRARY_QUERY_KEYS = {
  browse: "mediaBrowse",
  browseIndex: "mediaBrowseIndex",
  favorites: "mediaFavorites",
  collections: "mediaPreferenceCollections",
  decks: "decks",
  meta: "mediaMeta",
  image: "mediaImage",
} as const;

/**
 * Refetches the Library lists that show a game's tags, name or preferences
 * after one of them changed on Core.
 */
export async function refreshLibraryMediaQueries(
  queryClient: QueryClient,
  deviceKey: string,
): Promise<void> {
  // Collections are built from the browse index, so it goes first.
  await queryClient.invalidateQueries({
    queryKey: [LIBRARY_QUERY_KEYS.browseIndex, deviceKey],
  });
  await Promise.all([
    queryClient.invalidateQueries({
      queryKey: [LIBRARY_QUERY_KEYS.favorites, deviceKey],
    }),
    queryClient.invalidateQueries({
      queryKey: [LIBRARY_QUERY_KEYS.collections, deviceKey],
    }),
    queryClient.invalidateQueries({
      queryKey: [LIBRARY_QUERY_KEYS.browse, deviceKey],
    }),
    queryClient.invalidateQueries({
      queryKey: [LIBRARY_QUERY_KEYS.meta, deviceKey],
    }),
    queryClient.invalidateQueries({ queryKey: ["infiniteMediaSearch"] }),
    queryClient.invalidateQueries({ queryKey: ["tags"] }),
  ]);
}

export const MEDIA_PREFERENCES = {
  favorite: "user:favorite",
  liked: "user:liked",
  disliked: "user:disliked",
  playlater: "user:playlater",
} as const;
export type MediaPreference = keyof typeof MEDIA_PREFERENCES;
export const FAVORITE_TAG_FILTER = MEDIA_PREFERENCES.favorite;
export const MAX_SINGLETON_FOLDER_RESOLUTIONS_PER_PAGE = 4;

const SUPPORTED_IMAGE_TYPES = [
  "image",
  "thumbnail",
  "boxart",
  "boxart3d",
  "screenshot",
  "wheel",
  "titleshot",
  "map",
  "marquee",
  "fanart",
] as const;

const SUPPORTED_IMAGE_TYPE_SET = new Set<string>(SUPPORTED_IMAGE_TYPES);
const SUPPORTED_IMAGE_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/webp",
  "image/gif",
]);

const COMPACT_EDITION_LABELS: Record<string, string> = {
  "directors-cut": "DC",
  collectors: "CE",
  limited: "LE",
  special: "SE",
  deluxe: "DLX",
  ultimate: "ULT",
  anniversary: "ANNIV",
  remaster: "REMAS",
  remastered: "REMAS",
};

/** A canonical Core tag type shown as its own labelled detail row. */
export type LibraryDetailFactType = string;

export interface LibraryDetailFact {
  type: LibraryDetailFactType;
  tags: TagInfo[];
}

export interface LibraryMetadataView {
  title: string;
  description: string;
  tags: TagInfo[];
}

interface LibraryMediaApi {
  mediaBrowse: typeof CoreAPI.mediaBrowse;
  mediaMeta: typeof CoreAPI.mediaMeta;
}

function nonEmpty(value: string | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed === "" ? null : trimmed;
}

export function isMediaCapableEntry(entry: MediaBrowseEntry): boolean {
  return (
    entry.type === "media" ||
    (entry.type === "directory" &&
      (entry.mediaId !== undefined || nonEmpty(entry.zapScript) !== null))
  );
}

export function isPlainFolderEntry(entry: MediaBrowseEntry): boolean {
  return (
    entry.type === "root" ||
    (entry.type === "directory" && !isMediaCapableEntry(entry))
  );
}

export function entrySystemId(
  entry: MediaBrowseEntry,
  fallbackSystemId = "",
): string {
  return (
    nonEmpty(entry.systemId) ??
    entry.systemIds?.map(nonEmpty).find((systemId) => systemId !== null) ??
    fallbackSystemId
  );
}

export function mediaRefForEntry(
  entry: MediaBrowseEntry,
  fallbackSystemId = "",
): MediaMetaParams | null {
  if (entry.mediaId !== undefined) {
    return { mediaId: entry.mediaId };
  }

  const system = entrySystemId(entry, fallbackSystemId);
  const path = nonEmpty(entry.path);
  if (!system || !path) return null;
  return { system, path };
}

/**
 * The folder a multi-disc entry stands for. Browse entries carry it as their
 * path; search results carry the launch disc, whose parent is the folder.
 */
export function multiDiscFolderPath(entry: MediaBrowseEntry): string | null {
  if (!entry.multiDisc || entry.local) return null;
  const path = nonEmpty(entry.path);
  if (!path || path.includes("://")) return null;
  if (entry.type === "directory") return path;
  if (entry.type !== "media") return null;
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return cut > 0 ? path.slice(0, cut) : null;
}

export interface LibraryDisc {
  entry: MediaBrowseEntry;
  number: string;
}

function discTagValue(entry: MediaBrowseEntry): string | null {
  const tag = [...(entry.tags ?? []), ...(entry.disambiguatingTags ?? [])].find(
    (candidate) => candidate.type.trim().toLowerCase() === "disc",
  );
  return nonEmpty(tag?.tag);
}

/**
 * The discs listed by browsing a multi-disc folder, in disc order, one per
 * disc number. A disc's track files share its number, so the file the entry
 * launches wins, then the most launchable file (.m3u, .cue, .gdi, .chd).
 * Files without a disc number, such as an .m3u playlist, are left out.
 */
export function multiDiscSetEntries(
  response: MediaBrowseResponse,
  launchMediaId?: number,
): LibraryDisc[] {
  const preferred = (entry: MediaBrowseEntry) =>
    launchMediaId !== undefined && entry.mediaId === launchMediaId ? 0 : 1;
  const discs = response.entries
    .flatMap((entry) => {
      if (entry.type !== "media") return [];
      const number = discTagValue(entry);
      return number ? [{ entry, number }] : [];
    })
    .sort(
      (a, b) =>
        a.number.localeCompare(b.number, undefined, { numeric: true }) ||
        preferred(a.entry) - preferred(b.entry) ||
        launchPathPriority(a.entry.path) - launchPathPriority(b.entry.path) ||
        a.entry.path.localeCompare(b.entry.path, undefined, { numeric: true }),
    );
  return discs.filter(
    (disc, index) => index === 0 || discs[index - 1]?.number !== disc.number,
  );
}

function folderArtSupported(
  coreVersion = useStatusStore.getState().coreVersion,
): boolean {
  return isCoreFeatureAvailable("mediaFolderArt", coreVersion);
}

/**
 * How a multi-disc entry's art and metadata are requested for a Core
 * version, or null for other entries. Cache keys include it, so requests made
 * before Core reports its version are not reused once it does.
 */
export function multiDiscRequestMode(
  entry: MediaBrowseEntry,
  coreVersion: string | null = useStatusStore.getState().coreVersion,
): "withDisc" | "folderOnly" | null {
  if (multiDiscFolderPath(entry) === null) return null;
  return folderArtSupported(coreVersion) ? "withDisc" : "folderOnly";
}

/**
 * Names a multi-disc folder together with the disc it launches. Core serves
 * the folder's own art ahead of the disc's, and metadata for the disc.
 */
function multiDiscMediaRef(
  entry: MediaBrowseEntry,
  fallbackSystemId: string,
): MediaMetaParams | null {
  const folder = multiDiscFolderPath(entry);
  const system = entrySystemId(entry, fallbackSystemId);
  if (!folder || !system || entry.mediaId === undefined) return null;
  if (!folderArtSupported()) return null;
  return { mediaId: entry.mediaId, system, path: folder };
}

/**
 * Image request target. Older Cores reject a mediaId mixed with a path, and
 * given the folder path alone serve its art, then the first disc's.
 */
export function mediaImageRefForEntry(
  entry: MediaBrowseEntry,
  fallbackSystemId: string,
): MediaMetaParams | null {
  const combined = multiDiscMediaRef(entry, fallbackSystemId);
  if (combined) return combined;
  const folder = multiDiscFolderPath(entry);
  const system = entrySystemId(entry, fallbackSystemId);
  if (folder && system) return { system, path: folder };
  return mediaRefForEntry(entry, fallbackSystemId);
}

/**
 * Metadata request target. Below the folder-art gate a folder path alone
 * would describe the first disc rather than the one the entry launches.
 */
export function mediaMetaRefForEntry(
  entry: MediaBrowseEntry,
  fallbackSystemId: string,
): MediaMetaParams | null {
  return (
    multiDiscMediaRef(entry, fallbackSystemId) ??
    mediaRefForEntry(entry, fallbackSystemId)
  );
}

export async function fetchLibraryMediaMeta(
  entry: MediaBrowseEntry,
  fallbackSystemId: string,
  signal?: AbortSignal,
  api: Pick<LibraryMediaApi, "mediaMeta"> = CoreAPI,
): Promise<MediaMetaResponse> {
  const primary = mediaMetaRefForEntry(entry, fallbackSystemId);
  if (!primary) throw new Error("Media reference is unavailable");
  try {
    return await api.mediaMeta(primary, signal);
  } catch (error) {
    if (isRequestCancelledError(error) || signal?.aborted) throw error;
    if (primary.mediaId === undefined) throw error;
    const system = entrySystemId(entry, fallbackSystemId);
    if (!system || !entry.path) throw error;
    return api.mediaMeta({ system, path: entry.path }, signal);
  }
}

export function isMediaPreferenceTag(tag: TagInfo): boolean {
  return (
    tag.type.toLowerCase() === "user" &&
    Object.hasOwn(MEDIA_PREFERENCES, tag.tag.toLowerCase())
  );
}

export function isDeckTag(tag: TagInfo): boolean {
  return (
    tag.type.toLowerCase() === "user" &&
    tag.tag.toLowerCase().startsWith("deck:")
  );
}

export function hasMediaPreference(
  tags: readonly TagInfo[] | undefined,
  preference: MediaPreference,
): boolean {
  return (
    tags?.some(
      (tag) =>
        tag.type.toLowerCase() === "user" &&
        tag.tag.toLowerCase() === preference,
    ) ?? false
  );
}

export function isFavoriteTag(tag: TagInfo): boolean {
  return (
    tag.type.toLowerCase() === "user" && tag.tag.toLowerCase() === "favorite"
  );
}

export function isScraperTag(tag: TagInfo): boolean {
  return tag.type.trim().toLowerCase().startsWith("scraper.");
}

export function hasFavoriteTag(tags: readonly TagInfo[] | undefined): boolean {
  return tags?.some(isFavoriteTag) ?? false;
}

export function preferenceUpdateParams(
  entry: MediaBrowseEntry,
  fallbackSystemId: string,
  preference: MediaPreference,
  enabled: boolean,
): MediaTagsUpdateParams | null {
  const ref = mediaRefForEntry(entry, fallbackSystemId);
  if (!ref) return null;
  return enabled
    ? { ...ref, add: [MEDIA_PREFERENCES[preference]] }
    : { ...ref, remove: [MEDIA_PREFERENCES[preference]] };
}

export function favoriteUpdateParams(
  entry: MediaBrowseEntry,
  fallbackSystemId: string,
  favorite: boolean,
): MediaTagsUpdateParams | null {
  return preferenceUpdateParams(entry, fallbackSystemId, "favorite", favorite);
}

export function searchResultToBrowseEntry(
  result: SearchResultGame,
): MediaBrowseEntry {
  return {
    mediaId: result.mediaId,
    name: result.name,
    path: result.path,
    type: "media",
    systemId: result.system.id,
    systemIds: result.system.id ? [result.system.id] : undefined,
    systemName: result.system.name,
    zapScript: result.zapScript,
    relativePath: result.relativePath,
    tags: result.tags,
    disambiguatingTags: result.disambiguatingTags,
    ...(result.multiDisc ? { multiDisc: true } : {}),
    ...(result.local ? { local: true as const, hasCover: false } : {}),
  };
}

export function mediaRefKey(
  entry: MediaBrowseEntry,
  fallbackSystemId = "",
): readonly [number | null, string, string] {
  return [
    entry.mediaId ?? null,
    entrySystemId(entry, fallbackSystemId),
    entry.path,
  ];
}

function normalizedFilesystemPath(path: string): string | null {
  if (path.includes("://")) return null;
  const normalized = path
    .replaceAll("\\", "/")
    .replace(/\/{2,}/g, "/")
    .replace(/\/$/, "");
  return normalized || "/";
}

function isStrictFilesystemDescendant(
  childPath: string,
  parentPath: string,
): boolean {
  const child = normalizedFilesystemPath(childPath);
  const parent = normalizedFilesystemPath(parentPath);
  if (!child || !parent || child === parent) return false;
  const parentPrefix = parent === "/" ? parent : `${parent}/`;
  return child.startsWith(parentPrefix);
}

export function collapseRedundantSystemRoots(
  entries: readonly MediaBrowseEntry[],
): MediaBrowseEntry[] {
  if (entries.length < 2) return [...entries];

  return entries.filter((parent, parentIndex) => {
    if (parent.type !== "root" || parent.fileCount === undefined) return true;

    let descendantCount = 0;
    let foundDescendant = false;
    for (let childIndex = 0; childIndex < entries.length; childIndex++) {
      if (childIndex === parentIndex) continue;
      const child = entries[childIndex];
      if (
        !child ||
        child.type !== "root" ||
        !isStrictFilesystemDescendant(child.path, parent.path)
      ) {
        continue;
      }
      if (child.fileCount === undefined) return true;
      foundDescendant = true;
      descendantCount += child.fileCount;
    }

    return !foundDescendant || descendantCount !== parent.fileCount;
  });
}

export function soleInitialRootPath(
  response: MediaBrowseResponse,
  currentPath = "",
): string | null {
  const entries = collapseRedundantSystemRoots(response.entries);
  if (entries.length !== 1 || response.pagination?.hasNextPage === true) {
    return null;
  }

  const entry = entries[0];
  if (!entry || (entry.type !== "root" && entry.type !== "directory")) {
    return null;
  }
  const path = nonEmpty(entry.path);
  if (!path || path === currentPath) return null;
  return path;
}

export function flattenBrowsePages(
  pages: readonly MediaBrowseResponse[] | undefined,
): MediaBrowseEntry[] {
  return pages?.flatMap((page) => page.entries) ?? [];
}

function misterFolderDisplayName(name: string, path: string): string {
  let displayName = name.replace(/\.zip$/i, "");
  const normalizedPath = normalizedFilesystemPath(path)?.toLowerCase();
  const inMediaFat =
    normalizedPath === "/media/fat" ||
    normalizedPath?.startsWith("/media/fat/");
  const inGames =
    normalizedPath === "/media/fat/games" ||
    normalizedPath?.startsWith("/media/fat/games/");

  if (inMediaFat && !inGames) {
    displayName = displayName.replace(/^_+/, "");
  }
  return displayName || name;
}

export async function resolveSingletonFolderEntry(
  entry: MediaBrowseEntry,
  fallbackSystemId: string,
  signal?: AbortSignal,
  api: Pick<LibraryMediaApi, "mediaBrowse"> = CoreAPI,
): Promise<MediaBrowseEntry | null> {
  if (!isPlainFolderEntry(entry) || entry.fileCount !== 1) return null;

  let folderPath = entry.path;
  const visited = new Set<string>();
  for (let depth = 0; depth < 32; depth++) {
    if (visited.has(folderPath)) return null;
    visited.add(folderPath);

    const response = await api.mediaBrowse(
      {
        path: folderPath,
        systems: [fallbackSystemId],
        maxResults: 2,
        sort: "name-asc",
      },
      signal,
    );
    if (
      response.entries.length !== 1 ||
      response.pagination?.hasNextPage === true
    ) {
      return null;
    }

    const child = response.entries[0];
    if (!child) return null;
    if (!isPlainFolderEntry(child)) {
      const systemId = entrySystemId(child, fallbackSystemId);
      return {
        ...child,
        systemId: systemId || undefined,
        systemIds: systemId ? [systemId] : child.systemIds,
      };
    }
    if (!isStrictFilesystemDescendant(child.path, folderPath)) return null;
    folderPath = child.path;
  }

  return null;
}

export async function resolveSingletonFolderEntries(
  entries: readonly MediaBrowseEntry[],
  fallbackSystemId: string,
  signal?: AbortSignal,
  api: Pick<LibraryMediaApi, "mediaBrowse"> = CoreAPI,
  preservePath?: string | null,
): Promise<MediaBrowseEntry[]> {
  const resolved = [...entries];
  const candidates = entries
    .map((entry, index) => ({ entry, index }))
    .filter(
      ({ entry }) =>
        entry.path !== preservePath &&
        isPlainFolderEntry(entry) &&
        entry.fileCount === 1,
    )
    .slice(0, MAX_SINGLETON_FOLDER_RESOLUTIONS_PER_PAGE);
  let nextCandidate = 0;

  const resolveNext = async () => {
    while (nextCandidate < candidates.length) {
      const candidate = candidates[nextCandidate++];
      if (!candidate) return;

      try {
        const replacement = await resolveSingletonFolderEntry(
          candidate.entry,
          fallbackSystemId,
          signal,
          api,
        );
        if (replacement) resolved[candidate.index] = replacement;
      } catch (error) {
        if (signal?.aborted) throw error;
      }
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(2, candidates.length) }, resolveNext),
  );
  return resolved;
}

export function libraryEntryDisplayName(
  entry: MediaBrowseEntry,
  showFilenames: boolean,
  platform?: string | null,
): string {
  const isFolder = isPlainFolderEntry(entry);
  const displayName =
    !showFilenames || isFolder
      ? (nonEmpty(entry.name) ?? filenameFromPath(entry.path))
      : filenameFromPath(entry.path) || entry.name;

  if (isFolder && platform?.trim().toLowerCase() === "mister") {
    return misterFolderDisplayName(displayName, entry.path);
  }
  return displayName;
}

function descriptionFromMeta(meta: MediaMeta): string {
  return (
    nonEmpty(meta.title.properties["property:description"]?.text) ??
    nonEmpty(meta.properties["property:description"]?.text) ??
    ""
  );
}

export function mergeLibraryTags(
  ...groups: ReadonlyArray<readonly TagInfo[]>
): TagInfo[] {
  const seen = new Set<string>();
  return groups.flatMap((group) =>
    group.filter((tag) => {
      const key = `${tag.type}\0${tag.tag}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }),
  );
}

// Every canonical tag type with a display name becomes a labelled row, the
// most-read facts first. Internal types (user, property, search, unknown) and
// types Core adds later stay in the plain tag list.
const LIBRARY_DETAIL_FACT_TYPES: readonly LibraryDetailFactType[] = [
  "year",
  "players",
  "developer",
  "publisher",
  "genre",
  "gamegenre",
  "rating",
  "gamefamily",
  "series",
  "arcadeboard",
  "region",
  "lang",
  "edition",
  "rev",
  "disc",
  "disctotal",
  "release",
  "rerelease",
  "builddate",
  "input",
  "perspective",
  "art",
  "category",
  "based",
  "platform",
  "port",
  "media",
  "video",
  "save",
  "addon",
  "embedded",
  "cabinet",
  "protection",
  "mameparent",
  "compatibility",
  "accessibility",
  "distribution",
  "copyright",
  "credit",
  "dump",
  "alt",
  "patch",
  "unfinished",
  "unlicensed",
  "reboxed",
  "multigame",
  "set",
  "supplement",
  "season",
  "episode",
  "volume",
  "issue",
  "track",
  "extension",
];

// Reference facts about the dump or hardware; shown under Technical details.
const LIBRARY_TECHNICAL_FACT_TYPES: ReadonlySet<LibraryDetailFactType> =
  new Set([
    "builddate",
    "media",
    "video",
    "embedded",
    "cabinet",
    "protection",
    "mameparent",
    "compatibility",
    "distribution",
    "copyright",
    "dump",
    "alt",
    "reboxed",
    "set",
    "extension",
  ]);

export function organizeLibraryDetailTags(tags: readonly TagInfo[]): {
  facts: LibraryDetailFact[];
  technicalFacts: LibraryDetailFact[];
  tags: TagInfo[];
} {
  const visibleTags = mergeLibraryTags(tags).filter(
    (tag) =>
      !isMediaPreferenceTag(tag) && !isDeckTag(tag) && !isScraperTag(tag),
  );
  const factTypeSet = new Set<string>(LIBRARY_DETAIL_FACT_TYPES);
  const allFacts = LIBRARY_DETAIL_FACT_TYPES.flatMap((type) => {
    const factTags = visibleTags.filter(
      (tag) =>
        tag.type.trim().toLowerCase() === type &&
        (tag.label || tag.tag).trim() !== "",
    );
    return factTags.length > 0 ? [{ type, tags: factTags }] : [];
  });

  return {
    facts: allFacts.filter(
      (fact) => !LIBRARY_TECHNICAL_FACT_TYPES.has(fact.type),
    ),
    technicalFacts: allFacts.filter((fact) =>
      LIBRARY_TECHNICAL_FACT_TYPES.has(fact.type),
    ),
    tags: visibleTags.filter(
      (tag) => !factTypeSet.has(tag.type.trim().toLowerCase()),
    ),
  };
}

export function libraryEntryTags(entry: MediaBrowseEntry): TagInfo[] {
  return mergeLibraryTags(entry.disambiguatingTags ?? []);
}

function compactRegion(value: string): string {
  switch (value) {
    case "world":
      return "W";
    case "scandinavia":
      return "SCAN";
    default:
      return value.toUpperCase();
  }
}

function compactRevision(value: string): string {
  const stripped = value.replace(
    /^(?:revision-|version-|revision|version|rev-|ver-)/,
    "",
  );
  return `R${stripped || value}`.toUpperCase();
}

function compactEdition(value: string): string {
  return COMPACT_EDITION_LABELS[value] ?? truncateCompactTag(value);
}

function truncateCompactTag(value: string): string {
  return Array.from(value.trim()).slice(0, 14).join("");
}

export function compactLibraryTag(tag: TagInfo): string {
  const value = tag.tag.trim().toLowerCase();
  if (!value) return "";

  switch (tag.type.trim().toLowerCase()) {
    case "region":
    case "lang":
      return value
        .split(",")
        .map((part) => compactRegion(part.trim()))
        .filter(Boolean)
        .join("/");
    case "disc":
      return `D${value}`.toUpperCase();
    case "rev":
      return compactRevision(value);
    case "players":
      return `${value}P`.toUpperCase();
    case "builddate": {
      const year = value.split(/[/-]/, 1)[0] ?? value;
      return /^\d{4}$/.test(year) ? `'${year.slice(2)}` : year;
    }
    case "edition":
      return compactEdition(value);
    default:
      return truncateCompactTag((tag.label || tag.tag).toLowerCase());
  }
}

export function collectLibraryMetadata(meta: MediaMeta): LibraryMetadataView {
  return {
    title: nonEmpty(meta.title.name) ?? filenameFromPath(meta.path),
    description: descriptionFromMeta(meta),
    tags: mergeLibraryTags(meta.title.tags ?? [], meta.tags ?? []),
  };
}

function imageTypeFromPropertyKey(key: string): string | null {
  const suffix = key.replace(/^property:image-?/i, "");
  if (suffix === key) return null;
  return suffix || "image";
}

export function imageTypeFromTypeTag(typeTag: string): string | null {
  return imageTypeFromPropertyKey(typeTag);
}

export function deriveLibraryImageTypes(meta: MediaMeta): string[] {
  const ordered: string[] = [];
  const seen = new Set<string>();
  const add = (value: string) => {
    const normalized = value.trim().toLowerCase();
    if (!SUPPORTED_IMAGE_TYPE_SET.has(normalized) || seen.has(normalized)) {
      return;
    }
    seen.add(normalized);
    ordered.push(normalized);
  };

  meta.availableImageTypes?.forEach(add);
  meta.title.availableImageTypes?.forEach(add);

  if (ordered.length === 0) {
    const derived = Object.keys(meta.title.properties ?? {})
      .concat(Object.keys(meta.properties ?? {}))
      .map(imageTypeFromPropertyKey)
      .filter((value): value is string => value !== null);
    if (derived.includes("image")) add("image");
    derived.forEach(add);
  }

  return ordered;
}

export function mediaImageDataUrl(
  response: Pick<MediaImageResponse, "contentType" | "data">,
): string | null {
  const contentType = response.contentType
    .split(";", 1)[0]
    ?.trim()
    .toLowerCase();
  const data = response.data.trim();
  if (
    !contentType ||
    !SUPPORTED_IMAGE_MIME_TYPES.has(contentType) ||
    data === "" ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(data)
  ) {
    return null;
  }
  return `data:${contentType};base64,${data}`;
}

function launchPathPriority(path: string): number {
  const extension = path.split(".").pop()?.toLowerCase();
  switch (extension) {
    case "m3u":
      return 0;
    case "cue":
      return 1;
    case "gdi":
      return 2;
    case "chd":
      return 3;
    default:
      return 100;
  }
}

function bestChildLaunchText(
  entries: readonly MediaBrowseEntry[],
): string | null {
  const path = entries
    .map((entry, index) => ({
      index,
      path: nonEmpty(entry.path),
    }))
    .filter((candidate): candidate is { index: number; path: string } =>
      Boolean(candidate.path),
    )
    .sort((a, b) => {
      const priority = launchPathPriority(a.path) - launchPathPriority(b.path);
      return priority === 0 ? a.index - b.index : priority;
    })[0]?.path;

  return (
    path ??
    entries.map((entry) => nonEmpty(entry.zapScript)).find(Boolean) ??
    null
  );
}

function childLaunchText(
  parent: MediaBrowseEntry,
  response: MediaBrowseResponse,
): string | null {
  const children = response.entries.filter((entry) => entry.type === "media");
  if (parent.mediaId !== undefined) {
    const matching = children.filter(
      (entry) => entry.mediaId === parent.mediaId,
    );
    const matchingText = bestChildLaunchText(matching);
    if (matchingText) return matchingText;
  }
  return bestChildLaunchText(children);
}

export async function resolveLibraryLaunchText(
  entry: MediaBrowseEntry,
  fallbackSystemId: string,
  signal?: AbortSignal,
  api: LibraryMediaApi = CoreAPI,
): Promise<string | null> {
  if (entry.type === "media") {
    return nonEmpty(entry.path) ?? nonEmpty(entry.zapScript);
  }
  if (!isMediaCapableEntry(entry)) return null;

  const ref = mediaMetaRefForEntry(entry, fallbackSystemId);
  if (ref) {
    try {
      const result: MediaMetaResponse = await api.mediaMeta(ref, signal);
      const resolvedPath = nonEmpty(result.media.path);
      if (resolvedPath && resolvedPath !== entry.path) return resolvedPath;
    } catch (error) {
      if (signal?.aborted || isRequestCancelledError(error)) throw error;
      // Container metadata can be absent on older indexes. Child browse is the
      // documented fallback and CoreAPI owns structured logging.
    }
  }

  const systemId = entrySystemId(entry, fallbackSystemId);
  const path = nonEmpty(entry.path);
  if (path) {
    try {
      const response = await api.mediaBrowse(
        {
          path,
          systems: systemId ? [systemId] : undefined,
          maxResults: 1000,
        },
        signal,
      );
      const childText = childLaunchText(entry, response);
      if (childText && childText !== entry.path) return childText;
    } catch (error) {
      if (signal?.aborted || isRequestCancelledError(error)) throw error;
      // Fall through to the container's explicit ZapScript when browse fails.
    }
  }

  return nonEmpty(entry.zapScript);
}

export async function resolveLibraryWriteText(
  entry: MediaBrowseEntry,
  fallbackSystemId: string,
  signal?: AbortSignal,
  api: LibraryMediaApi = CoreAPI,
): Promise<string | null> {
  const zapScript = nonEmpty(entry.zapScript);
  if (zapScript) return zapScript;

  if (entry.type === "media") {
    return getDefaultMediaWriteValue({
      path: entry.path,
      relativePath: entry.relativePath,
      tags: entry.tags ?? [],
    });
  }

  return resolveLibraryLaunchText(entry, fallbackSystemId, signal, api);
}
