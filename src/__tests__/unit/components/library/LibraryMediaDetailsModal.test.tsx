import { beforeEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import toast from "react-hot-toast";
import { render as renderWithWrapper } from "@testing-library/react";
import {
  act,
  createProvidersWithQueryClient,
  createTestQueryClient,
  render,
  screen,
  waitFor,
  within,
} from "@/test-utils";
import { CoreAPI } from "@/lib/coreApi";
import { NfcVerificationError } from "@/lib/errors";
import type { MediaBrowseEntry, MediaMetaResponse } from "@/lib/models";
import { usePreferencesStore } from "@/lib/preferencesStore";
import { useAppPreviewStore } from "@/lib/appPreviewStore";
import { ConnectionState, useStatusStore } from "@/lib/store";
import { LibraryMediaDetailsModal } from "@/components/library/LibraryMediaDetailsModal";
import { Capacitor } from "@capacitor/core";
import { LocalMedia } from "@/lib/localMedia";
import { buildCatalog } from "@/lib/localPlayback/catalog";
import { browseLocal, localRoots } from "@/lib/localPlayback/library";
import { useLocalPlaybackStore } from "@/lib/localPlayback/store";

const mockRequestLibraryImage = vi.fn();
vi.mock("@/lib/libraryImages", () => ({
  requestLibraryImage: (...args: unknown[]) => mockRequestLibraryImage(...args),
}));

vi.mock("@/hooks/useHaptics", () => ({
  useHaptics: () => ({ impact: vi.fn() }),
}));

const ENTRY: MediaBrowseEntry = {
  mediaId: 42,
  name: "Super Game",
  path: "/roms/SNES/Super Game.sfc",
  type: "media",
  systemId: "SNES",
  tags: [{ type: "region", tag: "us" }],
  disambiguatingTags: [{ type: "region", tag: "us" }],
};

const META_RESPONSE: MediaMetaResponse = {
  media: {
    path: ENTRY.path,
    parentDir: "/roms/SNES",
    isMissing: false,
    tags: [
      { type: "region", tag: "us" },
      { type: "edition", tag: "special", label: "Special Edition" },
      { type: "scraper.gamelist.xml", tag: "scraped" },
    ],
    properties: {
      "property:manual": {
        text: "/manuals/Super Game.pdf",
        contentType: "application/pdf",
      },
      "property:xml-game-id": {
        text: "12345",
        contentType: "",
      },
    },
    launcherOverride: "RetroArch",
    availableImageTypes: ["boxart", "screenshot"],
    title: {
      slug: "super-game",
      secondarySlug: "super-game-alt",
      name: "Super Game",
      slugLength: 10,
      slugWordCount: 2,
      system: { id: "SNES", name: "Super Nintendo" },
      tags: [
        { type: "developer", tag: "studio", label: "Studio" },
        { type: "publisher", tag: "publisher", label: "Publisher" },
        { type: "year", tag: "1994" },
        { type: "players", tag: "2" },
        { type: "genre", tag: "platformer", label: "Platformer" },
        { type: "rating", tag: "0.8" },
      ],
      properties: {
        "property:description": {
          text: "A platform adventure.",
          contentType: "",
        },
      },
      availableImageTypes: ["screenshot"],
    },
  },
};

function renderModal(
  overrides: Partial<
    React.ComponentProps<typeof LibraryMediaDetailsModal>
  > = {},
) {
  const props: React.ComponentProps<typeof LibraryMediaDetailsModal> = {
    isOpen: true,
    close: vi.fn(),
    entry: ENTRY,
    systemId: "SNES",
    deviceKey: "device-a",
    ...overrides,
  };
  return { ...render(<LibraryMediaDetailsModal {...props} />), props };
}

async function expectContextualWrite(text: string) {
  await waitFor(() =>
    expect(CoreAPI.write).toHaveBeenCalledWith(
      { text },
      expect.any(AbortSignal),
    ),
  );
  expect(useStatusStore.getState().writeQueue).toBe("");
  expect(useStatusStore.getState().writeOpen).toBe(false);
}

describe("LibraryMediaDetailsModal", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockRequestLibraryImage.mockReset();
    mockRequestLibraryImage.mockResolvedValue({
      url: "data:image/webp;base64,AAAA",
      typeTag: "property:image-boxart",
    });
    vi.spyOn(CoreAPI, "mediaMeta").mockResolvedValue(META_RESPONSE);
    vi.spyOn(CoreAPI, "hasWriteCapableReader").mockResolvedValue(false);
    vi.spyOn(CoreAPI, "write").mockResolvedValue();
    vi.spyOn(CoreAPI, "readersWriteCancel").mockResolvedValue();
    useStatusStore.setState({
      connected: true,
      connectionState: ConnectionState.CONNECTED,
      coreVersion: "2.15.0",
      coreVersionPending: false,
      writeOpen: false,
    });
    usePreferencesStore.setState({
      showFilenames: false,
      nfcAvailable: false,
    });
    useStatusStore.getState().setWriteQueue("");
  });

  it("plays a file on this device in the app, without Core", async () => {
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    useStatusStore.setState({
      connected: false,
      connectionState: ConnectionState.DISCONNECTED,
    });
    const run = vi.spyOn(CoreAPI, "run");
    const catalog = buildCatalog(
      [
        {
          folderId: "music",
          path: "Some Song.mp3",
          uri: "file:///music/Some Song.mp3",
          size: 1,
          modified: 1,
        },
      ],
      "android",
    );
    useLocalPlaybackStore.setState({ catalog });
    const [root] = localRoots(catalog, [], "Audio");
    const [song] = browseLocal(catalog, "Audio", root!.path, "name-asc");

    renderModal({ entry: song!, systemId: "Audio" });

    const dialog = await screen.findByRole("dialog", { name: "Some Song" });
    expect(
      within(dialog).queryByRole("button", { name: "library.addFavorite" }),
    ).not.toBeInTheDocument();
    await userEvent
      .setup()
      .click(within(dialog).getByRole("button", { name: "library.launch" }));

    await waitFor(() =>
      expect(LocalMedia.play).toHaveBeenCalledWith({
        uri: "file:///music/Some Song.mp3",
        kind: "audio",
        title: "Some Song",
      }),
    );
    expect(run).not.toHaveBeenCalled();
    expect(CoreAPI.mediaMeta).not.toHaveBeenCalled();
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(false);
    useLocalPlaybackStore.getState().reset();
  });

  it("keeps preference and write actions but omits Launch for Now Playing", async () => {
    useStatusStore.setState({ coreVersion: "2.18.0" });
    const { props } = renderModal({ context: "nowPlaying" });

    const dialog = await screen.findByRole("dialog", { name: "Super Game" });
    expect(await within(dialog).findByText("Platformer")).toBeVisible();
    expect(
      within(dialog).queryByRole("button", { name: "library.launch" }),
    ).not.toBeInTheDocument();
    const actions = within(dialog).getByRole("group", {
      name: "library.mediaActions",
    });
    for (const name of [
      "library.addFavorite",
      "library.addLike",
      "library.addDislike",
      "library.addPlayLater",
      "library.write",
    ]) {
      expect(within(actions).getByRole("button", { name })).toBeInTheDocument();
    }
    expect(
      screen.getByRole("link", { name: "accessibility.skipToActions" }),
    ).toBeInTheDocument();

    await userEvent
      .setup()
      .click(within(dialog).getAllByRole("button", { name: "nav.close" })[0]!);
    expect(props.close).toHaveBeenCalledOnce();
  });

  it.each([false, true])(
    "adds the selected result value from details with filename mode %s",
    async (showFilenames) => {
      usePreferencesStore.setState({ showFilenames });
      useStatusStore.setState({ coreVersion: "2.18.0" });
      vi.spyOn(CoreAPI, "decks").mockResolvedValue({
        decks: [
          {
            deckId: "0k3v9x2rq7bm",
            name: "Weekend",
            description: "",
            owned: true,
            locked: false,
            itemCount: 0,
            createdAt: 1,
            updatedAt: 1,
          },
          {
            deckId: "0k3v9x2rq7bn",
            name: "Locked",
            description: "",
            owned: true,
            locked: true,
            itemCount: 0,
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      });
      const success = vi.spyOn(toast, "success");
      const update = vi.spyOn(CoreAPI, "deckUpdate").mockResolvedValue({
        deckId: "0k3v9x2rq7bm",
        name: "Weekend",
        description: "",
        owned: true,
        locked: false,
        itemCount: 1,
        items: [],
        createdAt: 1,
        updatedAt: 2,
      });
      renderModal({
        entry: {
          ...ENTRY,
          zapScript: "@SNES/Super Game (region:us)",
          relativePath: "SNES/Super Game.sfc",
        },
      });
      const dialog = await screen.findByRole("dialog", { name: "Super Game" });
      expect(
        within(dialog).getByRole("button", { name: "library.launch" }),
      ).toBeInTheDocument();
      expect(
        within(dialog).getByRole("button", { name: "library.write" }),
      ).toBeInTheDocument();
      await userEvent
        .setup()
        .click(within(dialog).getByRole("button", { name: "decks.addAction" }));
      const picker = await screen.findByRole("dialog", {
        name: "decks.addAction",
      });
      expect(
        await within(picker).findByRole("button", { name: /Weekend/ }),
      ).toBeInTheDocument();
      expect(
        within(picker).queryByRole("button", { name: /Locked/ }),
      ).not.toBeInTheDocument();
      await userEvent
        .setup()
        .click(within(picker).getByRole("button", { name: /Weekend/ }));
      await waitFor(() =>
        expect(update).toHaveBeenCalledWith({
          deckId: "0k3v9x2rq7bm",
          addItems: [
            {
              kind: "script",
              name: ENTRY.name,
              zapscript: showFilenames
                ? "SNES/Super Game.sfc"
                : "@SNES/Super Game (region:us)",
            },
          ],
        }),
      );
      await waitFor(() => expect(success).toHaveBeenCalledWith("decks.added"));
    },
  );

  it("does not reopen the deck picker on a later selection when an add fails after close", async () => {
    useStatusStore.setState({ coreVersion: "2.18.0" });
    vi.spyOn(CoreAPI, "decks").mockResolvedValue({
      decks: [
        {
          deckId: "0k3v9x2rq7bm",
          name: "Weekend",
          description: "",
          owned: true,
          locked: false,
          itemCount: 0,
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    });
    let failAdd: (error: Error) => void = () => {};
    vi.spyOn(CoreAPI, "deckUpdate").mockReturnValue(
      new Promise((_, reject) => {
        failAdd = reject;
      }),
    );
    const failure = vi.spyOn(toast, "error");
    const user = userEvent.setup();
    const { rerender, props } = renderModal();

    const dialog = await screen.findByRole("dialog", { name: "Super Game" });
    await user.click(
      within(dialog).getByRole("button", { name: "decks.addAction" }),
    );
    const picker = await screen.findByRole("dialog", {
      name: "decks.addAction",
    });
    await user.click(
      await within(picker).findByRole("button", { name: /Weekend/ }),
    );

    rerender(
      <LibraryMediaDetailsModal {...props} isOpen={false} entry={null} />,
    );
    await act(async () => failAdd(new Error("offline")));
    await waitFor(() => expect(failure).toHaveBeenCalledWith("decks.addError"));

    rerender(
      <LibraryMediaDetailsModal
        {...props}
        entry={{ ...ENTRY, mediaId: 43, name: "Next Game" }}
      />,
    );
    expect(
      await screen.findByRole("button", { name: "decks.addAction" }),
    ).toBeVisible();
    expect(
      screen.queryByRole("dialog", { name: "decks.addAction" }),
    ).not.toBeInTheDocument();
  });

  it("separates deck creation from searchable selection and preserves search on cancel", async () => {
    useStatusStore.setState({ coreVersion: "2.18.0" });
    vi.spyOn(CoreAPI, "decks").mockResolvedValue({ decks: [] });
    const create = vi.spyOn(CoreAPI, "deckNew").mockResolvedValue({
      deckId: "newdeck",
      name: "Weekend",
      description: "",
      owned: true,
      locked: false,
      itemCount: 1,
      items: [],
      createdAt: 1,
      updatedAt: 1,
    });
    const success = vi.spyOn(toast, "success");
    renderModal({ entry: { ...ENTRY, zapScript: "@SNES/Super Game" } });
    const user = userEvent.setup();
    const overlay = screen.getByTestId("modal-overlay");
    await user.click(
      await screen.findByRole("button", { name: "decks.addAction" }),
    );
    let picker = screen.getByRole("dialog", { name: "decks.addAction" });
    expect(screen.getByTestId("modal-overlay")).toBe(overlay);
    expect(overlay.style.opacity).toBe("1");
    expect(
      within(picker).queryByRole("textbox", { name: "decks.name" }),
    ).not.toBeInTheDocument();
    await user.type(
      within(picker).getByRole("searchbox", { name: "decks.search" }),
      "Weekend",
    );
    expect(
      await within(picker).findByText("decks.noMatching"),
    ).toBeInTheDocument();
    await user.click(within(picker).getByRole("button", { name: "decks.new" }));
    let form = screen.getByRole("dialog", { name: "decks.new" });
    expect(screen.getByTestId("modal-overlay")).toBe(overlay);
    expect(
      within(form).getByRole("button", { name: "decks.createAndAdd" }),
    ).toBeDisabled();
    await user.click(within(form).getByRole("button", { name: "nav.cancel" }));
    picker = screen.getByRole("dialog", { name: "decks.addAction" });
    expect(screen.getByTestId("modal-overlay")).toBe(overlay);
    expect(
      within(picker).getByRole("searchbox", { name: "decks.search" }),
    ).toHaveValue("Weekend");
    await user.click(within(picker).getByRole("button", { name: "decks.new" }));
    form = screen.getByRole("dialog", { name: "decks.new" });
    await user.type(
      within(form).getByRole("textbox", { name: "decks.name" }),
      "Weekend",
    );
    await user.click(
      within(form).getByRole("button", { name: "decks.createAndAdd" }),
    );
    await waitFor(() =>
      expect(create).toHaveBeenCalledWith({
        name: "Weekend",
        items: [
          { kind: "script", name: ENTRY.name, zapscript: "@SNES/Super Game" },
        ],
      }),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "decks.new" }),
      ).not.toBeInTheDocument(),
    );
    expect(
      screen.getByRole("dialog", { name: "Super Game" }),
    ).toBeInTheDocument();
    expect(success).toHaveBeenCalledWith("decks.added");
    expect(screen.getByTestId("modal-overlay")).toBe(overlay);
  });

  it("should render persistent actions and curated game metadata", async () => {
    const user = userEvent.setup();
    vi.mocked(CoreAPI.mediaMeta).mockResolvedValue({
      ...META_RESPONSE,
      media: {
        ...META_RESPONSE.media,
        tags: [
          ...(META_RESPONSE.media.tags ?? []),
          { type: "lang", tag: "en" },
        ],
      },
    });
    renderModal();

    expect(
      await screen.findByRole("dialog", { name: "Super Game" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "accessibility.skipToActions" }),
    ).toBeInTheDocument();
    expect(
      await screen.findByText("A platform adventure."),
    ).toBeInTheDocument();
    expect(screen.getByText("SNES")).toBeVisible();
    expect(screen.getByText("1994")).toBeVisible();
    expect(screen.getByText("library.playerCount")).toBeVisible();
    expect(screen.getByText("library.developer")).toBeVisible();
    expect(screen.getByText("Studio")).toBeVisible();
    expect(screen.getByText("tagSelector.type.edition")).toBeVisible();
    expect(screen.getByText("Special Edition")).toBeVisible();
    expect(screen.getByText("library.publisher")).toBeVisible();
    expect(screen.getByText("Publisher")).toBeVisible();
    expect(screen.getByText("library.genre")).toBeVisible();
    expect(screen.getByText("Platformer")).toBeVisible();
    expect(screen.getByText("library.rating")).toBeVisible();
    expect(screen.getByText("0.8")).toBeVisible();
    expect(screen.getByText("tagSelector.type.region")).toBeVisible();
    expect(screen.getAllByText("library.tagValues.region.us")).toHaveLength(1);
    expect(screen.getByText("tagSelector.type.lang")).toBeVisible();
    expect(screen.getByText("library.tagValues.lang.en")).toBeVisible();
    expect(screen.queryByText("super-game-alt")).not.toBeInTheDocument();
    expect(screen.queryByText("/roms/SNES")).not.toBeInTheDocument();
    expect(
      screen.queryByText("library.mediaAvailable"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText("/manuals/Super Game.pdf"),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("12345")).not.toBeInTheDocument();
    expect(
      screen.queryByLabelText("scraper.gamelist.xml scraped"),
    ).not.toBeInTheDocument();

    const actions = screen.getByRole("group", {
      name: "library.mediaActions",
    });
    const favorite = screen.getByRole("button", {
      name: "library.addFavorite",
    });
    const write = screen.getByRole("button", { name: "library.write" });
    const launch = screen.getByRole("button", { name: "library.launch" });
    const cover = screen.getByRole("img", { name: "library.imageAlt" });
    expect(favorite).toHaveTextContent("library.favorite");
    expect(write).toHaveTextContent("library.writeAction");
    expect(within(actions).getByRole("button", { name: "library.write" })).toBe(
      write,
    );
    expect(
      within(actions).queryByRole("button", { name: "library.launch" }),
    ).not.toBeInTheDocument();
    expect(write).toBeDisabled();
    expect(
      write.compareDocumentPosition(launch) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(launch).toBeVisible();
    expect(launch).toBeEnabled();
    expect(cover).toHaveAttribute("src", "data:image/webp;base64,AAAA");

    const path = screen.getByText("/roms/SNES/Super Game.sfc");
    expect(path).not.toBeVisible();
    await user.click(
      screen.getByText("library.technicalDetails", { selector: "span" }),
    );
    expect(path).toBeVisible();
    expect(screen.getByText("RetroArch")).toBeVisible();
  });

  it("should retain full content while the sheet closes", async () => {
    const view = renderModal();
    const dialog = await screen.findByRole("dialog", { name: "Super Game" });
    await screen.findByText("A platform adventure.");

    view.rerender(
      <LibraryMediaDetailsModal
        {...view.props}
        isOpen={false}
        entry={null}
        systemId=""
      />,
    );

    expect(screen.getAllByRole("dialog", { hidden: true })).toContain(dialog);
    expect(dialog).toHaveTextContent("Super Game");
    expect(dialog).toHaveTextContent("A platform adventure.");
    expect(
      screen.getByRole("button", { name: "library.launch", hidden: true }),
    ).toBeInTheDocument();
  });

  it("should represent favorite state as an action, not a metadata tag", async () => {
    vi.spyOn(CoreAPI, "mediaMeta").mockResolvedValue({
      media: {
        ...META_RESPONSE.media,
        tags: [...META_RESPONSE.media.tags, { type: "user", tag: "favorite" }],
      },
    });
    renderModal({
      entry: {
        ...ENTRY,
        tags: [...(ENTRY.tags ?? []), { type: "user", tag: "favorite" }],
      },
    });

    const favoriteButton = await screen.findByRole("button", {
      name: "library.removeFavorite",
    });
    expect(favoriteButton).toHaveAccessibleName("library.removeFavorite");
    expect(favoriteButton).toHaveTextContent("library.favorite");
    expect(screen.queryByLabelText("user favorite")).not.toBeInTheDocument();
  });

  it("should show all 2.18 preference actions without exposing preference tags as metadata", async () => {
    useStatusStore.setState({ coreVersion: "2.18.0" });
    vi.spyOn(CoreAPI, "mediaMeta").mockResolvedValue({
      media: {
        ...META_RESPONSE.media,
        tags: [
          { type: "user", tag: "liked" },
          { type: "user", tag: "playlater" },
          { type: "region", tag: "us" },
        ],
      },
    });
    renderModal();
    const actions = await screen.findByRole("group", {
      name: "library.mediaActions",
    });
    expect(
      await within(actions).findByRole("button", {
        name: "library.removeLike",
      }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(
      within(actions).getByRole("button", { name: "library.addDislike" }),
    ).toBeInTheDocument();
    expect(
      within(actions).getByRole("button", { name: "library.removePlayLater" }),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("user liked")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("user playlater")).not.toBeInTheDocument();
  });

  it("should lazy-load alternate image types", async () => {
    const user = userEvent.setup();
    renderModal();

    const next = await screen.findByRole("button", {
      name: "library.nextImage",
    });
    await user.click(next);

    await waitFor(() => {
      expect(mockRequestLibraryImage).toHaveBeenCalledWith(
        ENTRY,
        "SNES",
        expect.objectContaining({
          imageTypes: ["screenshot"],
          maxSize: 512,
          priority: "detail",
        }),
      );
    });
  });

  it("should not apply another device's missing cover to the same media", async () => {
    mockRequestLibraryImage.mockImplementation(
      (
        _entry: MediaBrowseEntry,
        _systemId: string,
        options: { deviceKey: string },
      ) =>
        Promise.resolve(
          options.deviceKey === "device-b"
            ? {
                url: "data:image/webp;base64,BBBB",
                typeTag: "property:image-boxart",
              }
            : null,
        ),
    );
    const wrapper = createProvidersWithQueryClient(createTestQueryClient());
    const props: React.ComponentProps<typeof LibraryMediaDetailsModal> = {
      isOpen: true,
      close: vi.fn(),
      entry: ENTRY,
      systemId: "SNES",
      deviceKey: "device-a",
    };
    const { rerender } = renderWithWrapper(
      <LibraryMediaDetailsModal {...props} />,
      { wrapper },
    );
    await screen.findByText("A platform adventure.");
    await waitFor(() => {
      expect(
        screen.queryByRole("button", { name: "library.nextImage" }),
      ).not.toBeInTheDocument();
    });

    // Search keeps the sheet open when the active device changes.
    rerender(<LibraryMediaDetailsModal {...props} deviceKey="device-b" />);

    expect(
      await screen.findByRole("img", { name: "library.imageAlt" }),
    ).toHaveAttribute("src", "data:image/webp;base64,BBBB");
  });

  it("should not repeat a cached cover when details reopen from another list", async () => {
    const user = userEvent.setup();
    const wrapper = createProvidersWithQueryClient(createTestQueryClient());
    const props: React.ComponentProps<typeof LibraryMediaDetailsModal> = {
      isOpen: true,
      close: vi.fn(),
      entry: ENTRY,
      systemId: "SNES",
      deviceKey: "device-a",
    };
    const { unmount } = renderWithWrapper(
      <LibraryMediaDetailsModal {...props} />,
      { wrapper },
    );
    await screen.findByRole("img", { name: "library.imageAlt" });
    unmount();

    // Favorites builds its own entry object, and the cover is still cached.
    renderWithWrapper(
      <LibraryMediaDetailsModal {...props} entry={{ ...ENTRY }} />,
      { wrapper },
    );
    await user.click(
      await screen.findByRole("button", { name: "library.nextImage" }),
    );

    await waitFor(() => {
      expect(mockRequestLibraryImage).toHaveBeenCalledWith(
        expect.objectContaining({ mediaId: ENTRY.mediaId }),
        "SNES",
        expect.objectContaining({ imageTypes: ["screenshot"] }),
      );
    });
    expect(
      screen.getByRole("button", { name: "library.nextImage" }),
    ).toBeDisabled();
    expect(mockRequestLibraryImage).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ imageTypes: ["boxart"] }),
    );
  });

  it("should move focus when carousel navigation reaches a bound", async () => {
    const user = userEvent.setup();
    renderModal();

    const next = await screen.findByRole("button", {
      name: "library.nextImage",
    });
    const previous = screen.getByRole("button", {
      name: "library.previousImage",
    });

    await user.click(next);
    await waitFor(() => expect(previous).toHaveFocus());

    await user.click(previous);
    await waitFor(() => expect(next).toHaveFocus());
  });

  it("should add favorites only after explicit details action", async () => {
    const updateSpy = vi.spyOn(CoreAPI, "mediaTagsUpdate").mockResolvedValue({
      tags: [{ type: "user", tag: "favorite" }],
    });
    const user = userEvent.setup();
    renderModal();

    await user.click(
      await screen.findByRole("button", { name: "library.addFavorite" }),
    );

    expect(updateSpy).toHaveBeenCalledWith({
      mediaId: 42,
      add: ["user:favorite"],
    });
    expect(
      await screen.findByRole("button", { name: "library.removeFavorite" }),
    ).toBeInTheDocument();
  });

  it("should launch only after explicit action and keep details open", async () => {
    const user = userEvent.setup();
    const runSpy = vi.spyOn(CoreAPI, "run").mockResolvedValue();
    const { props } = renderModal();

    expect(runSpy).not.toHaveBeenCalled();
    await user.click(
      await screen.findByRole("button", { name: "library.launch" }),
    );

    await waitFor(() => {
      expect(runSpy).toHaveBeenCalledWith({ text: ENTRY.path });
    });
    expect(props.close).not.toHaveBeenCalled();
    expect(
      screen.getByRole("dialog", { name: "Super Game" }),
    ).toBeInTheDocument();
  });

  it("should show transient disabled styling while launch is in flight", async () => {
    const user = userEvent.setup();
    let resolveRun: (() => void) | undefined;
    vi.spyOn(CoreAPI, "run").mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveRun = resolve;
        }),
    );
    renderModal();

    await user.click(
      await screen.findByRole("button", { name: "library.launch" }),
    );

    const launching = await screen.findByRole("button", {
      name: "library.launching",
    });
    expect(launching).toBeDisabled();
    expect(launching).toHaveAttribute("data-disabled-appearance", "busy");

    await act(async () => resolveRun?.());
  });

  it("should not launch while Core is reconnecting", async () => {
    const user = userEvent.setup();
    const runSpy = vi.spyOn(CoreAPI, "run").mockResolvedValue();
    useStatusStore.getState().setConnectionState(ConnectionState.RECONNECTING);
    renderModal();

    const launch = await screen.findByRole("button", {
      name: "library.launch",
    });
    expect(launch).toBeDisabled();
    expect(launch).toHaveAttribute("data-disabled-appearance", "unavailable");
    await user.click(launch);

    expect(runSpy).not.toHaveBeenCalled();
  });

  it("should keep the selected game and original rail button through writing and success", async () => {
    usePreferencesStore.setState({ nfcAvailable: true });
    let finish!: () => void;
    vi.mocked(CoreAPI.write).mockImplementation(
      (_params, signal) =>
        new Promise((resolve) => {
          finish = () => resolve();
          signal?.addEventListener(
            "abort",
            () => resolve({ cancelled: true }),
            { once: true },
          );
        }),
    );
    const user = userEvent.setup();
    const { props } = renderModal();
    const dialog = await screen.findByRole("dialog", { name: "Super Game" });
    await user.click(
      within(dialog).getByText("library.technicalDetails", {
        selector: "span",
      }),
    );
    const write = within(dialog).getByRole("button", { name: "library.write" });
    await user.click(write);
    await expectContextualWrite(ENTRY.path);

    const cancel = await within(dialog).findByRole("button", {
      name: "reader.cancelAction",
    });
    expect(cancel).toBe(write);
    expect(cancel).toHaveFocus();
    expect(within(cancel).getByText("nav.cancel")).toBeVisible();
    expect(within(cancel).getByText("library.writeAction")).toHaveAttribute(
      "aria-hidden",
      "true",
    );
    expect(
      within(dialog).getByRole("group", { name: "library.mediaActions" }),
    ).toContainElement(cancel);
    expect(within(dialog).getByText(ENTRY.path)).toBeVisible();
    expect(
      within(dialog).queryByText("reader.pressAgainToCancel"),
    ).not.toBeInTheDocument();
    expect(
      within(dialog).queryByText("spinner.holdTagReader"),
    ).not.toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: "library.launch" }),
    ).toBeDisabled();
    expect(props.close).not.toHaveBeenCalled();

    await act(async () => finish());
    expect(
      await within(dialog).findByRole("button", { name: "library.write" }),
    ).toBe(write);
    expect(dialog).toBeVisible();
    expect(
      within(dialog).getByRole("button", { name: "library.launch" }),
    ).toBeEnabled();
    expect(props.close).not.toHaveBeenCalled();
  });

  it("should cancel from the same rail without dismissing game details", async () => {
    usePreferencesStore.setState({ nfcAvailable: true });
    let signal: AbortSignal | undefined;
    vi.mocked(CoreAPI.write).mockImplementation(
      (_params, currentSignal) =>
        new Promise((resolve) => {
          signal = currentSignal;
          signal?.addEventListener(
            "abort",
            () => resolve({ cancelled: true }),
            { once: true },
          );
        }),
    );
    const user = userEvent.setup();
    const { props } = renderModal();
    await user.click(
      await screen.findByRole("button", { name: "library.write" }),
    );
    await expectContextualWrite(ENTRY.path);
    await user.click(
      await screen.findByRole("button", { name: "reader.cancelAction" }),
    );
    await waitFor(() => expect(signal?.aborted).toBe(true));
    expect(
      await screen.findByRole("button", { name: "library.write" }),
    ).toBeEnabled();
    expect(screen.getByRole("dialog", { name: "Super Game" })).toBeVisible();
    expect(props.close).not.toHaveBeenCalled();
  });

  it.each(["pointer", "Enter", "Space"])(
    "should cancel and restart preview writing using %s without losing focus or details",
    async (input) => {
      usePreferencesStore.setState({ nfcAvailable: true });
      useAppPreviewStore.setState({ enabled: true, nfcResult: "hold" });
      const user = userEvent.setup();
      const { props } = renderModal();
      const dialog = await screen.findByRole("dialog", { name: "Super Game" });
      const write = within(dialog).getByRole("button", {
        name: "library.write",
      });

      for (let attempt = 0; attempt < 2; attempt++) {
        await user.click(write);
        const cancel = await within(dialog).findByRole("button", {
          name: "reader.cancelAction",
        });
        expect(cancel).toBe(write);
        expect(within(cancel).getByText("nav.cancel")).toBeVisible();
        expect(cancel).toHaveFocus();

        if (input === "pointer") await user.click(cancel);
        else await user.keyboard(input === "Enter" ? "{Enter}" : " ");

        expect(
          await within(dialog).findByRole("button", { name: "library.write" }),
        ).toBe(write);
        expect(write).toHaveFocus();
        expect(within(write).getByText("library.writeAction")).toBeVisible();
        expect(dialog).toBeVisible();
      }
      expect(props.close).not.toHaveBeenCalled();
      expect(CoreAPI.write).not.toHaveBeenCalled();
      expect(useStatusStore.getState().writeQueue).toBe("");
      expect(useStatusStore.getState().writeOpen).toBe(false);
    },
  );

  it("should retry a verification failure in the same game footer", async () => {
    usePreferencesStore.setState({ nfcAvailable: true });
    vi.mocked(CoreAPI.write).mockRejectedValueOnce(
      new NfcVerificationError(undefined, "mismatch"),
    );
    const user = userEvent.setup();
    const { props } = renderModal();
    const dialog = await screen.findByRole("dialog", { name: "Super Game" });
    await user.click(
      within(dialog).getByRole("button", { name: "library.write" }),
    );
    const retry = await within(dialog).findByRole("button", {
      name: "scan.retry",
    });
    expect(
      within(dialog).getByRole("group", { name: "library.mediaActions" }),
    ).toContainElement(retry);
    expect(within(dialog).getByText("spinner.verifyFailedRetry")).toBeVisible();
    expect(
      within(dialog).getByRole("button", { name: "nav.cancel" }),
    ).toBeVisible();
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    await user.click(retry);
    await waitFor(() => expect(CoreAPI.write).toHaveBeenCalledTimes(2));
    expect(
      await within(dialog).findByRole("button", { name: "library.write" }),
    ).toBeEnabled();
    expect(dialog).toBeVisible();
    expect(props.close).not.toHaveBeenCalled();
    expect(useStatusStore.getState().writeOpen).toBe(false);
  });

  it("should cancel its write when details are dismissed", async () => {
    usePreferencesStore.setState({ nfcAvailable: true });
    let signal: AbortSignal | undefined;
    vi.mocked(CoreAPI.write).mockImplementation(
      (_params, currentSignal) =>
        new Promise((resolve) => {
          signal = currentSignal;
          signal?.addEventListener(
            "abort",
            () => resolve({ cancelled: true }),
            { once: true },
          );
        }),
    );
    const user = userEvent.setup();
    const { props } = renderModal();
    await user.click(
      await screen.findByRole("button", { name: "library.write" }),
    );
    await expectContextualWrite(ENTRY.path);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(signal?.aborted).toBe(true));
    expect(props.close).toHaveBeenCalledOnce();
  });

  it("should cancel an old selection without starting another write", async () => {
    usePreferencesStore.setState({ nfcAvailable: true });
    let signal: AbortSignal | undefined;
    vi.mocked(CoreAPI.write).mockImplementation(
      (_params, currentSignal) =>
        new Promise((resolve) => {
          signal = currentSignal;
          signal?.addEventListener(
            "abort",
            () => resolve({ cancelled: true }),
            { once: true },
          );
        }),
    );
    const user = userEvent.setup();
    const view = renderModal();
    await user.click(
      await screen.findByRole("button", { name: "library.write" }),
    );
    await expectContextualWrite(ENTRY.path);
    view.rerender(
      <LibraryMediaDetailsModal
        {...view.props}
        entry={{ ...ENTRY, mediaId: 99, path: "/roms/SNES/Other.sfc" }}
      />,
    );
    await waitFor(() => expect(signal?.aborted).toBe(true));
    expect(
      await screen.findByRole("button", { name: "library.write" }),
    ).toBeEnabled();
    expect(CoreAPI.write).toHaveBeenCalledTimes(1);
    expect(useStatusStore.getState().writeQueue).toBe("");
  });

  it("should not take over a write already owned by the global queue", async () => {
    usePreferencesStore.setState({ nfcAvailable: true });
    useStatusStore.setState({ writeOpen: true });
    renderModal();
    expect(
      await screen.findByRole("button", { name: "library.write" }),
    ).toBeDisabled();
    expect(CoreAPI.write).not.toHaveBeenCalled();
  });

  it("should offer ZapScript and relative path before NFC writing", async () => {
    usePreferencesStore.setState({ nfcAvailable: true });
    const user = userEvent.setup();
    const { props } = renderModal({
      entry: {
        ...ENTRY,
        zapScript: "@SNES/Super Game",
        relativePath: "SNES/Super Game.sfc",
      },
    });

    await user.click(
      await screen.findByRole("button", { name: "library.write" }),
    );

    const writeDialog = await screen.findByRole("dialog", {
      name: "create.search.writeLabel",
    });
    expect(useStatusStore.getState().writeQueue).toBe("");
    expect(
      within(writeDialog).getByRole("radio", {
        name: /create\.search\.zapscriptLabel/i,
      }),
    ).toBeChecked();
    expect(
      within(writeDialog).getByRole("radio", {
        name: /create\.search\.pathLabel: SNES\/Super Game\.sfc/i,
      }),
    ).not.toBeChecked();

    await user.click(
      within(writeDialog).getByRole("button", {
        name: "create.search.writeLabel",
      }),
    );

    await expectContextualWrite("@SNES/Super Game");
    expect(props.close).not.toHaveBeenCalled();
    expect(
      await screen.findByRole("dialog", { name: "Super Game" }),
    ).toBeVisible();
  });

  it("should restore details when write-target selection is dismissed", async () => {
    usePreferencesStore.setState({ nfcAvailable: true });
    const user = userEvent.setup();
    const { props } = renderModal({
      entry: {
        ...ENTRY,
        zapScript: "@SNES/Super Game",
        relativePath: "SNES/Super Game.sfc",
      },
    });

    await user.click(
      await screen.findByRole("button", { name: "library.write" }),
    );
    const writeDialog = await screen.findByRole("dialog", {
      name: "create.search.writeLabel",
    });
    expect(props.close).not.toHaveBeenCalled();

    await user.click(
      within(writeDialog).getAllByRole("button", { name: "nav.close" })[0]!,
    );

    expect(
      screen.queryByRole("dialog", { name: "create.search.writeLabel" }),
    ).not.toBeInTheDocument();
    expect(
      await screen.findByRole("dialog", { name: "Super Game" }),
    ).toBeInTheDocument();
    expect(props.close).not.toHaveBeenCalled();
  });

  it("should close write-target selection when details close", async () => {
    usePreferencesStore.setState({ nfcAvailable: true });
    const user = userEvent.setup();
    const view = renderModal({
      entry: {
        ...ENTRY,
        zapScript: "@SNES/Super Game",
        relativePath: "SNES/Super Game.sfc",
      },
    });

    await user.click(
      await screen.findByRole("button", { name: "library.write" }),
    );
    expect(
      await screen.findByRole("dialog", {
        name: "create.search.writeLabel",
      }),
    ).toBeInTheDocument();

    view.rerender(<LibraryMediaDetailsModal {...view.props} isOpen={false} />);

    expect(
      screen.queryByRole("dialog", { name: "create.search.writeLabel" }),
    ).not.toBeInTheDocument();

    view.rerender(<LibraryMediaDetailsModal {...view.props} isOpen />);

    expect(
      screen.queryByRole("dialog", { name: "create.search.writeLabel" }),
    ).not.toBeInTheDocument();
    expect(
      await screen.findByRole("dialog", { name: "Super Game" }),
    ).toBeInTheDocument();
  });

  it("should abort pending write preparation when details close", async () => {
    usePreferencesStore.setState({ nfcAvailable: true });
    const directoryEntry: MediaBrowseEntry = {
      ...ENTRY,
      type: "directory",
      path: "/roms/SNES/Super Game",
      relativePath: undefined,
      zapScript: "@SNES/Super Game (disc:1)",
    };
    let pendingSignal: AbortSignal | undefined;
    let resolvePending!: (response: MediaMetaResponse) => void;
    vi.mocked(CoreAPI.mediaMeta)
      .mockResolvedValueOnce({
        media: { ...META_RESPONSE.media, path: directoryEntry.path },
      })
      .mockImplementationOnce((_request, signal) => {
        pendingSignal = signal;
        return new Promise((resolve) => {
          resolvePending = resolve;
        });
      });
    const user = userEvent.setup();
    const view = renderModal({ entry: directoryEntry });

    await waitFor(() => expect(CoreAPI.mediaMeta).toHaveBeenCalledTimes(1));
    await user.click(
      await screen.findByRole("button", { name: "library.write" }),
    );
    await waitFor(() => expect(pendingSignal).toBeDefined());

    view.rerender(<LibraryMediaDetailsModal {...view.props} isOpen={false} />);

    expect(pendingSignal?.aborted).toBe(true);
    await act(async () => {
      resolvePending({
        media: {
          ...META_RESPONSE.media,
          path: "/roms/SNES/Super Game/Game.m3u",
        },
      });
      await Promise.resolve();
    });
    view.rerender(<LibraryMediaDetailsModal {...view.props} isOpen />);
    expect(
      screen.queryByRole("dialog", { name: "create.search.writeLabel" }),
    ).not.toBeInTheDocument();
  });

  it("should write the selected relative path from Library details", async () => {
    usePreferencesStore.setState({ nfcAvailable: true });
    const user = userEvent.setup();
    renderModal({
      entry: {
        ...ENTRY,
        zapScript: "@SNES/Super Game",
        relativePath: "SNES/Super Game.sfc",
      },
    });

    await user.click(
      await screen.findByRole("button", { name: "library.write" }),
    );
    const writeDialog = await screen.findByRole("dialog", {
      name: "create.search.writeLabel",
    });
    await user.click(
      within(writeDialog).getByRole("radio", {
        name: /create\.search\.pathLabel/i,
      }),
    );
    await user.click(
      within(writeDialog).getByRole("button", {
        name: "create.search.writeLabel",
      }),
    );

    await expectContextualWrite("SNES/Super Game.sfc");
    expect(screen.getByRole("dialog", { name: "Super Game" })).toBeVisible();
  });

  it("should resolve a path while customizing Library directory ZapScript", async () => {
    usePreferencesStore.setState({ nfcAvailable: true });
    vi.mocked(CoreAPI.mediaMeta).mockResolvedValue({
      media: {
        ...META_RESPONSE.media,
        path: "/roms/PSX/Multi Disc Game/Game.m3u",
        parentDir: "/roms/PSX/Multi Disc Game",
        title: {
          ...META_RESPONSE.media.title,
          system: { id: "PSX", name: "PlayStation" },
        },
      },
    });
    const user = userEvent.setup();
    renderModal({
      entry: {
        ...ENTRY,
        type: "directory",
        path: "/roms/PSX/Multi Disc Game",
        systemId: "PSX",
        zapScript: "@PSX/Multi Disc Game (disc:1)",
        relativePath: undefined,
        tags: [{ type: "disc", tag: "1" }],
      },
      systemId: "PSX",
    });

    await user.click(
      await screen.findByRole("button", { name: "library.write" }),
    );
    const writeDialog = await screen.findByRole("dialog", {
      name: "create.search.writeLabel",
    });
    expect(
      within(writeDialog).getByRole("radio", {
        name: /create\.search\.pathLabel: \/roms\/PSX\/Multi Disc Game\/Game\.m3u/i,
      }),
    ).not.toBeChecked();
    expect(
      within(writeDialog).getByRole("radio", {
        name: /create\.search\.zapscriptLabel/i,
      }),
    ).toBeChecked();

    await user.click(
      within(writeDialog).getByRole("button", { name: "disc 1" }),
    );
    await user.click(
      within(writeDialog).getByRole("button", {
        name: "create.search.writeLabel",
      }),
    );

    await expectContextualWrite("@PSX/Multi Disc Game");
  });

  it("should write directly when Library has only one target", async () => {
    usePreferencesStore.setState({ nfcAvailable: true });
    const user = userEvent.setup();
    renderModal({
      entry: {
        ...ENTRY,
        relativePath: "SNES/Super Game.sfc",
      },
    });

    await user.click(
      await screen.findByRole("button", { name: "library.write" }),
    );

    await expectContextualWrite("SNES/Super Game.sfc");
    expect(
      screen.queryByRole("dialog", { name: "create.search.writeLabel" }),
    ).not.toBeInTheDocument();
  });

  it("should customize Library ZapScript tags before writing", async () => {
    usePreferencesStore.setState({ nfcAvailable: true });
    const user = userEvent.setup();
    renderModal({
      entry: {
        ...ENTRY,
        zapScript: "@SNES/Super Game (region:us)",
        relativePath: "SNES/Super Game.sfc",
      },
    });

    await user.click(
      await screen.findByRole("button", { name: "library.write" }),
    );
    const writeDialog = await screen.findByRole("dialog", {
      name: "create.search.writeLabel",
    });
    await user.click(
      within(writeDialog).getByRole("button", { name: "region us" }),
    );
    await user.click(
      within(writeDialog).getByRole("button", {
        name: "create.search.writeLabel",
      }),
    );

    await expectContextualWrite("@SNES/Super Game");
    expect(screen.getByRole("dialog", { name: "Super Game" })).toBeVisible();
  });

  it("should keep writing disabled when no writer is available", async () => {
    renderModal();

    await screen.findByRole("dialog", { name: "Super Game" });
    await waitFor(() =>
      expect(CoreAPI.hasWriteCapableReader).toHaveBeenCalled(),
    );
    expect(
      screen.getByRole("button", { name: "library.write" }),
    ).toBeDisabled();
  });

  it("should retain browse details and launch action when metadata fails", async () => {
    vi.spyOn(CoreAPI, "mediaMeta").mockRejectedValue(new Error("offline"));
    renderModal();

    expect(
      await screen.findByText("library.metadataError"),
    ).toBeInTheDocument();
    expect(screen.getByText(ENTRY.path)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "library.launch" }),
    ).toBeEnabled();
    expect(
      screen.getByRole("button", { name: "library.tryAgain" }),
    ).toBeInTheDocument();
  });

  it("should skip image requests when Core reports no cover", async () => {
    renderModal({ entry: { ...ENTRY, hasCover: false } });

    await screen.findByRole("dialog", { name: "Super Game" });
    expect(mockRequestLibraryImage).not.toHaveBeenCalled();
  });

  describe("multi-disc folders", () => {
    const FOLDER: MediaBrowseEntry = {
      mediaId: 72,
      name: "Disc Saga",
      path: "/roms/PSX/Disc Saga",
      type: "directory",
      systemId: "PSX",
      multiDisc: true,
      zapScript: "@PSX/Disc Saga (disc:2)",
      tags: [{ type: "disc", tag: "2" }],
      disambiguatingTags: [],
    };
    const disc = (number: string, mediaId: number): MediaBrowseEntry => ({
      mediaId,
      name: "Disc Saga",
      path: `/roms/PSX/Disc Saga/Disc Saga (Disc ${number}).chd`,
      type: "media",
      systemId: "PSX",
      tags: [{ type: "disc", tag: number }],
    });

    beforeEach(() => {
      vi.spyOn(CoreAPI, "mediaBrowse").mockResolvedValue({
        path: FOLDER.path,
        entries: [
          {
            name: "Disc Saga",
            path: "/roms/PSX/Disc Saga/Disc Saga.m3u",
            type: "media",
            systemId: "PSX",
            mediaId: 70,
          },
          disc("3", 73),
          disc("1", 71),
          disc("2", 72),
        ],
        totalFiles: 4,
      });
    });

    it("lists the discs in order and launches the one picked", async () => {
      const user = userEvent.setup();
      const runSpy = vi.spyOn(CoreAPI, "run").mockResolvedValue();
      renderModal({ entry: FOLDER, systemId: "PSX" });

      const discs = await screen.findByRole("heading", {
        name: "library.discs",
      });
      const section = discs.closest("section")!;
      expect(
        within(section)
          .getAllByRole("button")
          .map(
            (button) => button.getAttribute("aria-label") ?? button.textContent,
          ),
      ).toEqual([
        "library.discNumber",
        "library.discDefault",
        "library.discNumber",
      ]);
      expect(CoreAPI.mediaBrowse).toHaveBeenCalledWith(
        { path: FOLDER.path, systems: ["PSX"], maxResults: 1000 },
        expect.any(AbortSignal),
      );

      await user.click(within(section).getAllByRole("button")[2]!);
      const discDialog = await screen.findByRole("dialog");
      await user.click(
        within(discDialog).getByRole("button", { name: "library.launch" }),
      );

      await waitFor(() =>
        expect(runSpy).toHaveBeenCalledWith({ text: disc("3", 73).path }),
      );
      expect(
        within(discDialog).queryByRole("heading", { name: "library.discs" }),
      ).not.toBeInTheDocument();
    });

    it("returns to the game when a disc's details close", async () => {
      const user = userEvent.setup();
      const { props } = renderModal({ entry: FOLDER, systemId: "PSX" });

      await user.click(
        await screen.findByRole("button", { name: "library.discDefault" }),
      );
      const discDialog = await screen.findByRole("dialog");
      expect(
        within(discDialog).queryByRole("heading", { name: "library.discs" }),
      ).not.toBeInTheDocument();
      await user.click(
        within(discDialog).getAllByRole("button", { name: "nav.close" })[0]!,
      );

      expect(
        await screen.findByRole("heading", { name: "library.discs" }),
      ).toBeInTheDocument();
      expect(props.close).not.toHaveBeenCalled();
    });

    it("keeps discs closed while the game is launching", async () => {
      const user = userEvent.setup();
      let resolveRun: (() => void) | undefined;
      vi.spyOn(CoreAPI, "run").mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            resolveRun = resolve;
          }),
      );
      renderModal({ entry: FOLDER, systemId: "PSX" });

      const defaultDisc = await screen.findByRole("button", {
        name: "library.discDefault",
      });
      await user.click(screen.getByRole("button", { name: "library.launch" }));

      await screen.findByRole("button", { name: "library.launching" });
      expect(defaultDisc).toBeDisabled();

      await act(async () => resolveRun?.());
      expect(defaultDisc).toBeEnabled();
    });

    it("offers a retry when the discs cannot be listed", async () => {
      const user = userEvent.setup();
      vi.mocked(CoreAPI.mediaBrowse).mockRejectedValueOnce(
        new Error("browse failed"),
      );
      renderModal({ entry: FOLDER, systemId: "PSX" });

      expect(await screen.findByText("library.discsError")).toBeInTheDocument();
      const retries = screen.getAllByRole("button", {
        name: "library.tryAgain",
      });
      await user.click(retries[retries.length - 1]!);

      expect(
        await screen.findByRole("heading", { name: "library.discs" }),
      ).toBeInTheDocument();
      expect(screen.queryByText("library.discsError")).not.toBeInTheDocument();
    });

    it("hides the section for media that is not a disc set", async () => {
      renderModal();

      await screen.findByRole("dialog", { name: "Super Game" });
      expect(CoreAPI.mediaBrowse).not.toHaveBeenCalled();
      expect(
        screen.queryByRole("heading", { name: "library.discs" }),
      ).not.toBeInTheDocument();
    });
  });

  it("should disable launch while disconnected", async () => {
    useStatusStore.getState().setConnectionState(ConnectionState.DISCONNECTED);
    renderModal();

    expect(
      await screen.findByRole("button", { name: "library.launch" }),
    ).toBeDisabled();
  });
});
