import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const filesystemMock = vi.hoisted(() => {
  const files = new Map<string, string>();
  return {
    files,
    readFile: vi.fn(async ({ path }: { path: string }) => {
      const data = files.get(path);
      if (data === undefined) throw new Error("File does not exist");
      return { data };
    }),
    writeFile: vi.fn(
      async ({ path, data }: { path: string; data: string | Blob }) => {
        files.set(path, typeof data === "string" ? data : await data.text());
        return { uri: path };
      },
    ),
    deleteFile: vi.fn(async ({ path }: { path: string }) => {
      if (!files.delete(path)) throw new Error("File does not exist");
    }),
    mkdir: vi.fn(async () => undefined),
  };
});

vi.mock("@capacitor/filesystem", () => ({
  Directory: { Cache: "CACHE" },
  Encoding: { UTF8: "utf8" },
  Filesystem: {
    readFile: filesystemMock.readFile,
    writeFile: filesystemMock.writeFile,
    deleteFile: filesystemMock.deleteFile,
    mkdir: filesystemMock.mkdir,
  },
}));

import { CoreAPI } from "@/lib/coreApi";
import { useStatusStore } from "@/lib/store";
import {
  clearQueuedLibraryImages,
  requestLibraryImage,
  resumeLibraryThumbnails,
} from "@/lib/libraryImages";
import {
  __resetLibraryImageCacheForTests,
  flushLibraryImageCacheWrites,
  invalidateLibraryImageCache,
  invalidateLibraryImageCacheForMedia,
  readLibraryImageCache,
  selectLibraryImageCacheEvictions,
  writeLibraryImageCache,
} from "@/lib/libraryImageCache";

const IMAGE = {
  url: "data:image/webp;base64,AAAA",
  typeTag: "property:image-boxart",
};

describe("Library image disk cache", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    filesystemMock.files.clear();
    filesystemMock.readFile.mockClear();
    filesystemMock.writeFile.mockClear();
    filesystemMock.deleteFile.mockClear();
    filesystemMock.mkdir.mockClear();
    clearQueuedLibraryImages();
    resumeLibraryThumbnails();
    __resetLibraryImageCacheForTests();
  });

  afterEach(async () => {
    clearQueuedLibraryImages();
    resumeLibraryThumbnails();
    await flushLibraryImageCacheWrites();
  });

  it("should persist and return an image without storing its media path", async () => {
    const cacheKey = "path:SNES\u0000/roms/SNES/Secret Game.sfc\u0000size:128";

    writeLibraryImageCache("device-a", cacheKey, IMAGE);
    await flushLibraryImageCacheWrites();

    await expect(readLibraryImageCache("device-a", cacheKey)).resolves.toEqual({
      hit: true,
      value: IMAGE,
    });
    expect([...filesystemMock.files.values()].join("\n")).not.toContain(
      "/roms/SNES/Secret Game.sfc",
    );
  });

  it("should persist missing artwork as a negative cache entry", async () => {
    writeLibraryImageCache("device-a", "missing-game", null);
    await flushLibraryImageCacheWrites();

    await expect(
      readLibraryImageCache("device-a", "missing-game"),
    ).resolves.toEqual({ hit: true, value: null });
  });

  it("should isolate entries by target device", async () => {
    writeLibraryImageCache("device-a", "same-game", IMAGE);
    await flushLibraryImageCacheWrites();

    await expect(
      readLibraryImageCache("device-b", "same-game"),
    ).resolves.toEqual({ hit: false, value: null });
  });

  it("should invalidate only the selected device", async () => {
    writeLibraryImageCache("device-a", "game-a", IMAGE);
    writeLibraryImageCache("device-b", "game-b", IMAGE);
    await flushLibraryImageCacheWrites();

    invalidateLibraryImageCache("device-a");
    await flushLibraryImageCacheWrites();

    await expect(readLibraryImageCache("device-a", "game-a")).resolves.toEqual({
      hit: false,
      value: null,
    });
    await expect(readLibraryImageCache("device-b", "game-b")).resolves.toEqual({
      hit: true,
      value: IMAGE,
    });
  });

  it("should drop only the edited game's artwork and untagged entries", async () => {
    const edited = "path:SNES\u0000/roms/SNES/Edited.sfc";
    const other = "path:SNES\u0000/roms/SNES/Other.sfc";
    writeLibraryImageCache(
      "device-a",
      `${edited}\u0000size:128`,
      IMAGE,
      edited,
    );
    writeLibraryImageCache("device-a", `${other}\u0000size:128`, IMAGE, other);
    writeLibraryImageCache("device-a", "untagged", IMAGE);
    writeLibraryImageCache(
      "device-b",
      `${edited}\u0000size:128`,
      IMAGE,
      edited,
    );
    await flushLibraryImageCacheWrites();

    invalidateLibraryImageCacheForMedia("device-a", [edited]);
    await flushLibraryImageCacheWrites();

    const miss = { hit: false, value: null };
    const hit = { hit: true, value: IMAGE };
    await expect(
      readLibraryImageCache("device-a", `${edited}\u0000size:128`),
    ).resolves.toEqual(miss);
    await expect(
      readLibraryImageCache("device-a", "untagged"),
    ).resolves.toEqual(miss);
    await expect(
      readLibraryImageCache("device-a", `${other}\u0000size:128`),
    ).resolves.toEqual(hit);
    await expect(
      readLibraryImageCache("device-b", `${edited}\u0000size:128`),
    ).resolves.toEqual(hit);
  });

  it("should not let a read after the eviction find the old artwork", async () => {
    const edited = "path:SNES\u0000/roms/SNES/Edited.sfc";
    const sizes = ["size:128", "size:512"];
    for (const size of sizes) {
      writeLibraryImageCache(
        "device-a",
        `${edited}\u0000${size}`,
        IMAGE,
        edited,
      );
    }
    await flushLibraryImageCacheWrites();
    // Real storage deletes take a turn of the event loop each, so later
    // entries are still listed while the first one is being removed.
    const instantDelete = filesystemMock.deleteFile.getMockImplementation();
    filesystemMock.deleteFile.mockImplementation(
      async ({ path }: { path: string }) => {
        await new Promise((resolve) => setTimeout(resolve, 0));
        filesystemMock.files.delete(path);
      },
    );

    try {
      await invalidateLibraryImageCacheForMedia("device-a", [edited]);

      for (const size of sizes) {
        await expect(
          readLibraryImageCache("device-a", `${edited}\u0000${size}`),
        ).resolves.toEqual({ hit: false, value: null });
      }
    } finally {
      filesystemMock.deleteFile.mockImplementation(instantDelete!);
    }
  });

  it("should refresh images after the disk-cache lifetime", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
    writeLibraryImageCache("device-a", "aging-game", IMAGE);
    await flushLibraryImageCacheWrites();
    now.mockReturnValue(31 * 24 * 60 * 60 * 1000);

    await expect(
      readLibraryImageCache("device-a", "aging-game"),
    ).resolves.toEqual({ hit: false, value: null });
  });

  it("should recover from a missing or corrupted cache file", async () => {
    writeLibraryImageCache("device-a", "corrupt-game", IMAGE);
    await flushLibraryImageCacheWrites();
    const imageFile = [...filesystemMock.files.keys()].find(
      (path) => path !== "library-artwork-v1/manifest.json",
    );
    expect(imageFile).toBeDefined();
    if (!imageFile) return;
    filesystemMock.files.set(imageFile, "not json");

    await expect(
      readLibraryImageCache("device-a", "corrupt-game"),
    ).resolves.toEqual({ hit: false, value: null });
    await flushLibraryImageCacheWrites();
    expect(filesystemMock.files.has(imageFile)).toBe(false);
  });

  it("should avoid a second Core request after an image reaches disk", async () => {
    const imageSpy = vi.spyOn(CoreAPI, "mediaImage").mockResolvedValue({
      contentType: "image/webp",
      extension: "webp",
      data: "AAAA",
      typeTag: "property:image-boxart",
    });
    const media = {
      mediaId: 1,
      name: "Game",
      path: "/roms/SNES/Game.sfc",
      type: "media" as const,
      systemId: "SNES",
    };
    const options = {
      deviceKey: "device-a",
      maxSize: 128,
      priority: "thumbnail" as const,
    };

    await requestLibraryImage(media, "SNES", options);
    await flushLibraryImageCacheWrites();
    __resetLibraryImageCacheForTests();
    await requestLibraryImage(media, "SNES", options);

    expect(imageSpy).toHaveBeenCalledTimes(1);
  });

  it("should not reuse a multi-disc folder's art after its launch disc changes", async () => {
    useStatusStore.setState({ coreVersion: "2.22.0" });
    const imageSpy = vi.spyOn(CoreAPI, "mediaImage").mockResolvedValue({
      contentType: "image/webp",
      extension: "webp",
      data: "AAAA",
      typeTag: "property:image-boxart",
    });
    const folder = (mediaId: number) => ({
      mediaId,
      name: "Disc Saga",
      path: "/roms/PSX/Disc Saga",
      type: "directory" as const,
      systemId: "PSX",
      multiDisc: true,
    });
    const options = {
      deviceKey: "device-a",
      maxSize: 128,
      priority: "thumbnail" as const,
    };

    await requestLibraryImage(folder(71), "PSX", options);
    await flushLibraryImageCacheWrites();
    await requestLibraryImage(folder(71), "PSX", options);
    expect(imageSpy).toHaveBeenCalledTimes(1);

    await requestLibraryImage(folder(72), "PSX", options);
    expect(imageSpy).toHaveBeenCalledTimes(2);
    useStatusStore.setState({ coreVersion: null });
  });

  it("should not reuse multi-disc art fetched before Core reported its version", async () => {
    const imageSpy = vi.spyOn(CoreAPI, "mediaImage").mockResolvedValue({
      contentType: "image/webp",
      extension: "webp",
      data: "AAAA",
      typeTag: "property:image-boxart",
    });
    const folder = {
      mediaId: 72,
      name: "Disc Saga",
      path: "/roms/PSX/Disc Saga",
      type: "directory" as const,
      systemId: "PSX",
      multiDisc: true,
    };
    const options = {
      deviceKey: "device-a",
      maxSize: 128,
      priority: "thumbnail" as const,
    };

    useStatusStore.setState({ coreVersion: null });
    await requestLibraryImage(folder, "PSX", options);
    await flushLibraryImageCacheWrites();
    useStatusStore.setState({ coreVersion: "2.22.0" });
    await requestLibraryImage(folder, "PSX", options);

    expect(imageSpy).toHaveBeenCalledTimes(2);
    expect(imageSpy).toHaveBeenNthCalledWith(
      1,
      expect.not.objectContaining({ mediaId: 72 }),
      undefined,
    );
    expect(imageSpy).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ mediaId: 72, path: "/roms/PSX/Disc Saga" }),
      undefined,
    );
    useStatusStore.setState({ coreVersion: null });
  });

  it("should evict least-recently-used entries to satisfy both limits", () => {
    const evictions = selectLibraryImageCacheEvictions(
      [
        { id: "old", bytes: 40, lastAccess: 1 },
        { id: "middle", bytes: 40, lastAccess: 2 },
        { id: "new", bytes: 40, lastAccess: 3 },
      ],
      { maxBytes: 80, maxEntries: 2 },
    );

    expect(evictions).toEqual(["old"]);
  });
});
