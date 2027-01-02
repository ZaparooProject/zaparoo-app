import type { MediaMetaResponse } from "@/lib/models";
import { invalidateLibraryImageCacheForMedia } from "@/lib/libraryImageCache";

/**
 * Drop the saved artwork of a game whose images were just edited. `listed` is
 * the identity the library shows it under, when that differs from the file's.
 */
export function evictEditedArtwork(
  deviceKey: string,
  response: MediaMetaResponse,
  listed: string | null,
): Promise<void> {
  const editedSystem = response.media.title.system.id;
  const editedPath = response.media.path;
  // A multi-disc folder without art of its own shows its launch disc's, so
  // editing a disc can change the folder row's artwork too.
  const folderCut = Math.max(
    editedPath.lastIndexOf("/"),
    editedPath.lastIndexOf("\\"),
  );
  const identities = [
    listed,
    `path:${editedSystem}\u0000${editedPath}`,
    folderCut > 0
      ? `path:${editedSystem}\u0000${editedPath.slice(0, folderCut)}`
      : null,
  ].filter((identity): identity is string => identity !== null);
  return invalidateLibraryImageCacheForMedia(deviceKey, identities);
}
