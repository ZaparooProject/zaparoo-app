import type { MediaResponse, MediaSlot, PlaylistState } from "@/lib/models";

/**
 * The slot a Core payload refers to. Core before background playback sends
 * no slot, which means primary. Unknown slots return null.
 */
export function getMediaSlot(slot: unknown): MediaSlot | null {
  if (
    slot === undefined ||
    slot === null ||
    slot === "" ||
    slot === "primary"
  ) {
    return "primary";
  }
  if (slot === "background") {
    return "background";
  }
  return null;
}

export function findPlaylistForSlot(
  playlists: readonly PlaylistState[] | undefined,
  slot: MediaSlot,
): PlaylistState | null {
  return (
    playlists?.find((playlist) => getMediaSlot(playlist.slot) === slot) ?? null
  );
}

export function getPlayingForSlot(response: MediaResponse, slot: MediaSlot) {
  return (
    response.active?.find(
      (activeMedia) => getMediaSlot(activeMedia.slot) === slot,
    ) ?? null
  );
}
