import { describe, expect, it } from "vitest";
import type { LocalMediaFile, LocalMediaFolder } from "@/lib/localMedia";
import { buildCatalog } from "@/lib/localPlayback/catalog";
import {
  browseLocal,
  isLocalPath,
  localEntryForPath,
  localMatchForEntry,
  localParentPath,
  localRoots,
  mergeLocalSystems,
  searchLocal,
} from "@/lib/localPlayback/library";
import { decideRoute } from "@/lib/localPlayback/route";

function file(folderId: string, path: string): LocalMediaFile {
  return {
    folderId,
    path,
    uri: `file:///${folderId}/${path}`,
    size: 1,
    modified: 1,
  };
}

const folders: LocalMediaFolder[] = [
  { id: "music", name: "My Music", kind: "linked", available: true },
  { id: "app", name: "Zaparoo", kind: "app", available: true },
];

const catalog = buildCatalog(
  [
    file("music", "Artist/01 - The Long Road.mp3"),
    file("music", "Artist/02 - Morning Song.mp3"),
    file("music", "Loose Track.mp3"),
    file("music", "Clips/Holiday.mp4"),
    file("app", "Beach Day.jpg"),
  ],
  "android",
);

describe("mergeLocalSystems", () => {
  it("counts files into Core's own media systems", () => {
    const merged = mergeLocalSystems(
      [
        { id: "SNES", name: "SNES", mediaCount: 10 },
        { id: "Audio", name: "Audio", category: "Media", mediaCount: 5 },
      ],
      catalog,
    );

    expect(merged.find((system) => system.id === "SNES")).toEqual({
      id: "SNES",
      name: "SNES",
      mediaCount: 10,
    });
    // Numbered tracks get an alias entry each; files are counted once.
    expect(merged.find((system) => system.id === "Audio")).toMatchObject({
      mediaCount: 8,
      hasLocalMedia: true,
    });
  });

  it("adds the media systems Core doesn't have, with Core's metadata", () => {
    const merged = mergeLocalSystems([], catalog);

    expect(merged).toEqual(
      expect.arrayContaining([
        {
          id: "Audio",
          name: "Audio",
          category: "Media",
          mediaCount: 3,
          hasLocalMedia: true,
        },
        {
          id: "Video",
          name: "Video",
          category: "Media",
          mediaCount: 1,
          hasLocalMedia: true,
        },
        {
          id: "Image",
          name: "Image Viewer",
          category: "Media",
          mediaCount: 1,
          hasLocalMedia: true,
        },
      ]),
    );
  });

  it("leaves Core's list alone without local files", () => {
    const core = [{ id: "SNES", name: "SNES" }];
    expect(mergeLocalSystems(core, [])).toBe(core);
  });
});

describe("localRoots and browseLocal", () => {
  it("lists each linked folder with files of the system as a top-level folder", () => {
    expect(localRoots(catalog, folders, "Audio")).toEqual([
      expect.objectContaining({
        name: "My Music",
        type: "root",
        fileCount: 3,
        local: true,
      }),
    ]);
    expect(localRoots(catalog, folders, "SNES")).toEqual([]);
  });

  it("browses folders first, then files, under the titles Core would show", () => {
    const [root] = localRoots(catalog, folders, "Audio");
    const top = browseLocal(catalog, "Audio", root!.path, "name-asc");

    expect(top.map((entry) => [entry.type, entry.name])).toEqual([
      ["directory", "Artist"],
      ["media", "Loose Track"],
    ]);

    const artist = browseLocal(catalog, "Audio", top[0]!.path, "name-asc");
    expect(artist).toEqual([
      expect.objectContaining({
        name: "01 - The Long Road",
        type: "media",
        systemId: "Audio",
        zapScript: "@Audio/01 - The Long Road",
        relativePath: "Artist/01 - The Long Road.mp3",
        hasCover: false,
        local: true,
      }),
      expect.objectContaining({ name: "02 - Morning Song" }),
    ]);
    expect(
      browseLocal(catalog, "Audio", top[0]!.path, "filename-desc").map(
        (entry) => entry.name,
      ),
    ).toEqual(["02 - Morning Song", "01 - The Long Road"]);
    expect(localParentPath(top[0]!.path)).toBe(root!.path);
    expect(localParentPath(root!.path)).toBe("");
  });

  it("only takes its own paths", () => {
    expect(isLocalPath("/media/fat/games/SNES/game.sfc")).toBe(false);
    expect(browseLocal(catalog, "Audio", "/media/fat", "name-asc")).toEqual([]);
  });

  it("finds the catalog entry behind a listed file to play it", () => {
    const [root] = localRoots(catalog, folders, "Image");
    const [photo] = browseLocal(catalog, "Image", root!.path, "name-asc");
    const entry = localEntryForPath(catalog, photo!.path);

    expect(entry && localMatchForEntry(entry)).toEqual({
      system: "Image",
      title: "Beach Day",
      uri: "file:///app/Beach Day.jpg",
      entry,
    });
  });
});

describe("searchLocal", () => {
  it("finds files with every word of the query, once each", () => {
    const results = searchLocal(catalog, "long road", []);

    expect(results).toEqual([
      expect.objectContaining({
        name: "01 - The Long Road",
        system: expect.objectContaining({ id: "Audio" }),
        zapScript: "@Audio/01 - The Long Road",
        local: true,
      }),
    ]);
  });

  it("keeps to the chosen systems", () => {
    expect(searchLocal(catalog, "o", ["Video"])).toEqual([
      expect.objectContaining({ name: "Holiday" }),
    ]);
    expect(searchLocal(catalog, "   ", [])).toEqual([]);
  });
});

describe("localZapScript", () => {
  it("escapes ZapScript's own characters so the title still resolves", () => {
    const odd = buildCatalog(
      [file("music", "Rock||Roll? ^Live^.mp3")],
      "android",
    );
    const [root] = localRoots(odd, folders, "Audio");
    const [song] = browseLocal(odd, "Audio", root!.path, "name-asc");

    expect(song!.zapScript).toBe("@Audio/Rock^|^|Roll^? ^^Live^^");
    expect(
      decideRoute(song!.zapScript!, {
        playOn: "app",
        catalog: odd,
        platform: "android",
        coreReachable: false,
      }),
    ).toMatchObject({
      kind: "local",
      match: { uri: "file:///music/Rock||Roll? ^Live^.mp3" },
    });
  });
});
