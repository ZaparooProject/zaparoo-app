import type {
  MediaBrowseEntry,
  MediaBrowseSort,
  SearchResultGame,
  System,
} from "@/lib/models";
import type { LocalMediaFolder } from "@/lib/localMedia";
import type { CatalogEntry } from "./catalog";
import type { LocalMatch } from "./resolve";
import type { LocalSystemId } from "./systems";

/**
 * Files on this device, shaped as Core's Library data so they sit under
 * Core's own Audio, Video and Image systems, the way Core lists plain media
 * files: each linked folder is a top-level folder of its system, browsed
 * like Core's folders.
 */

/**
 * Prefix for the paths of local entries. Core paths are absolute file paths
 * or launcher URIs, so this can't collide with one.
 */
export const LOCAL_PATH_PREFIX = "zaparoo-app-local:";

/** Core's metadata for its media systems, for when no Core is there. */
export const LOCAL_SYSTEMS: Record<LocalSystemId, System> = {
  Audio: { id: "Audio", name: "Audio", category: "Media" },
  Video: { id: "Video", name: "Video", category: "Media" },
  Image: { id: "Image", name: "Image Viewer", category: "Media" },
};

export function isLocalPath(path: string | undefined): boolean {
  return path?.startsWith(LOCAL_PATH_PREFIX) ?? false;
}

/** One entry per file: aliases only exist to match tokens. */
function files(catalog: CatalogEntry[], systemId?: string): CatalogEntry[] {
  return catalog.filter(
    (entry) =>
      !entry.alias && (systemId === undefined || entry.system === systemId),
  );
}

function entryPath(entry: CatalogEntry): string {
  return `${LOCAL_PATH_PREFIX}${entry.file.folderId}/${entry.file.path}`;
}

function dirPath(folderId: string, dir: string): string {
  return `${LOCAL_PATH_PREFIX}${folderId}/${dir === "" ? "" : `${dir}/`}`;
}

function parseDirPath(path: string): { folderId: string; dir: string } | null {
  if (!isLocalPath(path)) return null;
  const rest = path.slice(LOCAL_PATH_PREFIX.length);
  const slash = rest.indexOf("/");
  if (slash <= 0) return null;
  return {
    folderId: rest.slice(0, slash),
    dir: rest.slice(slash + 1).replace(/\/$/, ""),
  };
}

function dirOf(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash === -1 ? "" : path.slice(0, slash);
}

/**
 * ZapScript `^` escapes for a title: `^` itself, `|` (`||` separates
 * commands) and `?` (starts launch arguments). Parsers read `^x` as `x`.
 */
function escapeTitle(title: string): string {
  return title.replace(/[\^|?]/g, "^$&");
}

/** The token Core would write for this file; the app plays it locally. */
export function localZapScript(entry: CatalogEntry): string {
  return `@${entry.system}/${escapeTitle(entry.title || entry.name)}`;
}

function mediaEntry(entry: CatalogEntry): MediaBrowseEntry {
  return {
    name: entry.title || entry.name,
    path: entryPath(entry),
    type: "media",
    systemId: entry.system,
    zapScript: localZapScript(entry),
    relativePath: entry.file.path,
    hasCover: false,
    local: true,
  };
}

/** File counts per system, for the systems list. */
export function localSystemCounts(
  catalog: CatalogEntry[],
): Map<LocalSystemId, number> {
  const counts = new Map<LocalSystemId, number>();
  for (const entry of files(catalog)) {
    counts.set(entry.system, (counts.get(entry.system) ?? 0) + 1);
  }
  return counts;
}

/**
 * Core's systems with this device's files added in: counted into Core's own
 * Audio, Video and Image, or added with Core's metadata when Core has none
 * (or there is no Core).
 */
export function mergeLocalSystems(
  coreSystems: System[],
  catalog: CatalogEntry[],
): System[] {
  const counts = localSystemCounts(catalog);
  if (counts.size === 0) return coreSystems;
  const merged = coreSystems.map((system) => {
    const local = counts.get(system.id as LocalSystemId);
    if (!local) return system;
    return {
      ...system,
      mediaCount: (system.mediaCount ?? 0) + local,
      hasLocalMedia: true as const,
    };
  });
  for (const [id, count] of counts) {
    if (coreSystems.some((system) => system.id === id)) continue;
    merged.push({
      ...LOCAL_SYSTEMS[id],
      mediaCount: count,
      hasLocalMedia: true,
    });
  }
  return merged;
}

function compareEntries(sort: MediaBrowseSort) {
  const byFile = sort.startsWith("filename");
  const descending = sort.endsWith("desc");
  return (a: MediaBrowseEntry, b: MediaBrowseEntry) => {
    // Folders first, as Core lists them.
    if ((a.type === "media") !== (b.type === "media")) {
      return a.type === "media" ? 1 : -1;
    }
    const left = byFile ? (a.relativePath ?? a.name) : a.name;
    const right = byFile ? (b.relativePath ?? b.name) : b.name;
    const order = left.localeCompare(right, undefined, {
      numeric: true,
      sensitivity: "base",
    });
    return descending ? -order : order;
  };
}

/**
 * The linked folders that hold files of a system, as top-level folders of
 * that system.
 */
export function localRoots(
  catalog: CatalogEntry[],
  folders: LocalMediaFolder[],
  systemId: string,
): MediaBrowseEntry[] {
  const counts = new Map<string, number>();
  for (const entry of files(catalog, systemId)) {
    counts.set(entry.file.folderId, (counts.get(entry.file.folderId) ?? 0) + 1);
  }
  return [...counts]
    .map(([folderId, fileCount]) => ({
      name: folders.find((folder) => folder.id === folderId)?.name ?? folderId,
      path: dirPath(folderId, ""),
      type: "root" as const,
      fileCount,
      systemId,
      local: true as const,
    }))
    .sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
    );
}

/** The folders and files directly inside a local folder path. */
export function browseLocal(
  catalog: CatalogEntry[],
  systemId: string,
  path: string,
  sort: MediaBrowseSort,
): MediaBrowseEntry[] {
  const where = parseDirPath(path);
  if (!where) return [];
  const { folderId, dir } = where;
  const prefix = dir === "" ? "" : `${dir}/`;
  const subdirs = new Map<string, number>();
  const media: MediaBrowseEntry[] = [];
  for (const entry of files(catalog, systemId)) {
    if (entry.file.folderId !== folderId) continue;
    const filePath = entry.file.path;
    if (!filePath.startsWith(prefix)) continue;
    const rest = filePath.slice(prefix.length);
    const slash = rest.indexOf("/");
    if (slash === -1) {
      media.push(mediaEntry(entry));
    } else {
      const name = rest.slice(0, slash);
      subdirs.set(name, (subdirs.get(name) ?? 0) + 1);
    }
  }
  const directories: MediaBrowseEntry[] = [...subdirs].map(
    ([name, fileCount]) => ({
      name,
      path: dirPath(folderId, `${prefix}${name}`),
      type: "directory",
      fileCount,
      systemId,
      local: true,
    }),
  );
  return [...directories, ...media].sort(compareEntries(sort));
}

/** The parent of a local folder path; "" for a top-level folder. */
export function localParentPath(path: string): string {
  const where = parseDirPath(path);
  if (!where || where.dir === "") return "";
  return dirPath(where.folderId, dirOf(where.dir));
}

/** The catalog entry behind a local media entry's path. */
export function localEntryForPath(
  catalog: CatalogEntry[],
  path: string,
): CatalogEntry | undefined {
  return files(catalog).find((entry) => entryPath(entry) === path);
}

export function localMatchForEntry(entry: CatalogEntry): LocalMatch {
  return {
    system: entry.system,
    title: entry.title || entry.name,
    uri: entry.file.uri,
    entry,
  };
}

/**
 * Local files whose title or file name has every word of the query, as
 * search results, optionally only in some systems.
 */
export function searchLocal(
  catalog: CatalogEntry[],
  query: string,
  systemIds: string[],
): SearchResultGame[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  return files(catalog)
    .filter(
      (entry) => systemIds.length === 0 || systemIds.includes(entry.system),
    )
    .filter((entry) => {
      const haystack =
        `${entry.title} ${entry.name} ${entry.file.path}`.toLowerCase();
      return words.every((word) => haystack.includes(word));
    })
    .sort((a, b) =>
      (a.title || a.name).localeCompare(b.title || b.name, undefined, {
        numeric: true,
        sensitivity: "base",
      }),
    )
    .map((entry) => ({
      system: LOCAL_SYSTEMS[entry.system],
      name: entry.title || entry.name,
      path: entryPath(entry),
      relativePath: entry.file.path,
      zapScript: localZapScript(entry),
      tags: [],
      local: true,
    }));
}
