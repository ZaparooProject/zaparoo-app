import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Capacitor } from "@capacitor/core";
import { LocalMedia, type LocalMediaIndex } from "@/lib/localMedia";
import {
  __setLocalMediaFolders,
  __setLocalMediaIndex,
} from "@/lib/__mocks__/localMedia";
import {
  initLocalMedia,
  playLocal,
  removeLocalFolder,
  scanLocalMedia,
} from "@/lib/localPlayback/player";
import { useLocalPlaybackStore } from "@/lib/localPlayback/store";

const LINKED = {
  id: "linked",
  name: "Linked",
  kind: "linked" as const,
  available: true,
};

function indexOf(folderIds: string[]): LocalMediaIndex {
  return {
    scannedAt: 1,
    files: folderIds.map((folderId) => ({
      folderId,
      path: `${folderId}.mp3`,
      uri: `file:///${folderId}.mp3`,
      size: 1,
      modified: 1,
    })),
  };
}

describe("local media player", () => {
  afterEach(() => {
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(false);
  });

  describe("on native", () => {
    beforeEach(() => {
      vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    });

    it("rescans after a folder removed during a scan", async () => {
      __setLocalMediaFolders([LINKED]);
      let finishScan!: (index: LocalMediaIndex) => void;
      vi.mocked(LocalMedia.scan).mockImplementationOnce(
        () => new Promise((resolve) => (finishScan = resolve)),
      );

      const running = scanLocalMedia();
      await vi.waitFor(() => expect(LocalMedia.scan).toHaveBeenCalled());
      __setLocalMediaIndex(indexOf(["app"]));
      const removing = removeLocalFolder("linked");
      finishScan(indexOf(["app", "linked"]));
      await Promise.all([running, removing]);

      const state = useLocalPlaybackStore.getState();
      expect(state.folders.map((f) => f.id)).not.toContain("linked");
      expect(state.index.files.map((f) => f.folderId)).toEqual(["app"]);
    });

    it("tries again after a failed start", async () => {
      vi.mocked(LocalMedia.getIndex).mockRejectedValueOnce(new Error("busy"));
      await initLocalMedia();
      __setLocalMediaIndex(indexOf(["app"]));

      await initLocalMedia();

      expect(LocalMedia.addListener).toHaveBeenCalledTimes(2);
      expect(
        useLocalPlaybackStore.getState().index.files.map((f) => f.folderId),
      ).toEqual(["app"]);
    });
  });

  it("reports an error when the browser blocks playback", async () => {
    const blocked = new DOMException("blocked", "NotAllowedError");
    vi.spyOn(HTMLMediaElement.prototype, "play").mockRejectedValue(blocked);

    await expect(
      playLocal({
        system: "Audio",
        uri: "https://example.com/song.mp3",
        title: "Song",
      }),
    ).rejects.toBe(blocked);

    expect(useLocalPlaybackStore.getState().playback).toMatchObject({
      status: "error",
      error: "blocked",
    });
    vi.restoreAllMocks();
  });
});
