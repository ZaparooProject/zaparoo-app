import { beforeEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { fireEvent, render, screen, waitFor, within } from "@/test-utils";
import { CoreAPI, CoreApiError } from "@/lib/coreApi";
import type {
  MediaBrowseEntry,
  MediaMetaResponse,
  UploadInfo,
} from "@/lib/models";
import { usePreferencesStore } from "@/lib/preferencesStore";
import { ConnectionState, useStatusStore } from "@/lib/store";
import { LibraryMediaDetailsModal } from "@/components/library/LibraryMediaDetailsModal";
import { ConnectionContext } from "@/hooks/useConnection";

const mockRequestLibraryImage = vi.fn();
vi.mock("@/lib/libraryImages", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/libraryImages")>()),
  requestLibraryImage: (...args: unknown[]) => mockRequestLibraryImage(...args),
}));

// jsdom cannot decode images, so the picked file's bytes go up as they are.
vi.mock("@/lib/mediaImageUpload", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/mediaImageUpload")>()),
  prepareMediaImage: async (file: Blob) =>
    new Uint8Array(await file.arrayBuffer()),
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
};

function metaResponse(
  overrides: {
    name?: string;
    year?: string | null;
    userEdited?: string[];
    fileEdited?: string[];
  } = {},
): MediaMetaResponse {
  return {
    media: {
      path: ENTRY.path,
      parentDir: "/roms/SNES",
      isMissing: false,
      tags: [],
      properties: {},
      userEdited: overrides.fileEdited,
      title: {
        slug: "super-game",
        name: overrides.name ?? "Super Game",
        slugLength: 10,
        slugWordCount: 2,
        system: { id: "SNES", name: "Super Nintendo" },
        tags: [
          { type: "developer", tag: "studio", label: "Studio" },
          ...(overrides.year === null
            ? []
            : [{ type: "year", tag: overrides.year ?? "1994" }]),
          { type: "genre", tag: "platformer" },
        ],
        properties: {
          "property:description": {
            text: "A platform adventure.",
            contentType: "",
          },
        },
        userEdited: overrides.userEdited,
      },
    },
  };
}

function uploadInfo(overrides: Partial<UploadInfo> = {}): UploadInfo {
  return {
    uploadId: "upload-1",
    purpose: "media-image",
    size: 4,
    received: 0,
    chunkSize: 131072,
    finished: false,
    ...overrides,
  };
}

function renderDetails(entry: MediaBrowseEntry = ENTRY) {
  return render(
    <LibraryMediaDetailsModal
      isOpen
      close={vi.fn()}
      entry={entry}
      systemId="SNES"
      deviceKey="device-a"
    />,
  );
}

async function openEditor() {
  const user = userEvent.setup();
  const details = await screen.findByRole("dialog", { name: "Super Game" });
  await user.click(
    await within(details).findByRole("button", { name: "library.edit.action" }),
  );
  const editor = await screen.findByRole("dialog", {
    name: "library.edit.title",
  });
  return { user, editor };
}

describe("LibraryMediaEditModal", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockRequestLibraryImage.mockReset();
    mockRequestLibraryImage.mockResolvedValue({ url: null });
    vi.spyOn(CoreAPI, "mediaMeta").mockResolvedValue(metaResponse());
    vi.spyOn(CoreAPI, "hasWriteCapableReader").mockResolvedValue(false);
    useStatusStore.setState({
      connected: true,
      connectionState: ConnectionState.CONNECTED,
      coreVersion: "2.23.0",
      coreVersionPending: false,
      currentClient: null,
    });
    usePreferencesStore.setState({ showFilenames: false, nfcAvailable: false });
    // jsdom has no object URLs for the picked image's preview.
    URL.createObjectURL = vi.fn(() => "blob:preview");
    URL.revokeObjectURL = vi.fn();
  });

  it("is not offered by a Core older than 2.23.0", async () => {
    useStatusStore.setState({ coreVersion: "2.22.0" });
    renderDetails();
    const details = await screen.findByRole("dialog", { name: "Super Game" });
    await waitFor(() => expect(CoreAPI.mediaMeta).toHaveBeenCalled());
    expect(
      within(details).queryByRole("button", { name: "library.edit.action" }),
    ).not.toBeInTheDocument();
  });

  it("is not offered for a file on this device", async () => {
    renderDetails({ ...ENTRY, local: true });
    const details = await screen.findByRole("dialog", { name: "Super Game" });
    expect(
      within(details).queryByRole("button", { name: "library.edit.action" }),
    ).not.toBeInTheDocument();
  });

  it("saves only the changed fields and shows the new name", async () => {
    const update = vi
      .spyOn(CoreAPI, "mediaMetaUpdate")
      .mockImplementation(async () => {
        // Core now reads back the edited title.
        const edited = metaResponse({ name: "Super Game Deluxe" });
        vi.mocked(CoreAPI.mediaMeta).mockResolvedValue(edited);
        return edited;
      });
    renderDetails();
    const { user, editor } = await openEditor();

    const name = within(editor).getByRole("textbox", {
      name: "library.edit.fields.name",
    });
    await user.clear(name);
    await user.type(name, "Super Game Deluxe");
    const year = within(editor).getByRole("textbox", {
      name: "library.edit.fields.year",
    });
    await user.clear(year);
    await user.type(year, "1995");
    await user.selectOptions(
      within(editor).getByRole("combobox", { name: "library.edit.add.genre" }),
      "action",
    );
    await user.click(within(editor).getByRole("button", { name: "save" }));

    await waitFor(() =>
      expect(update).toHaveBeenCalledWith({
        system: "SNES",
        path: ENTRY.path,
        media: {
          name: "Super Game Deluxe",
          tags: { year: ["1995"], genre: ["platformer", "action"] },
        },
      }),
    );
    expect(
      await screen.findByRole("dialog", { name: "Super Game Deluxe" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("dialog", { name: "library.edit.title" }),
    ).not.toBeInTheDocument();
  });

  it("drops the list row's stale tag once an edit replaces it", async () => {
    vi.spyOn(CoreAPI, "mediaMetaUpdate").mockImplementation(async () => {
      const edited = metaResponse({ year: "1995" });
      vi.mocked(CoreAPI.mediaMeta).mockResolvedValue(edited);
      return edited;
    });
    renderDetails({ ...ENTRY, tags: [{ type: "year", tag: "1994" }] });
    const { user, editor } = await openEditor();

    const year = within(editor).getByRole("textbox", {
      name: "library.edit.fields.year",
    });
    await user.clear(year);
    await user.type(year, "1995");
    await user.click(within(editor).getByRole("button", { name: "save" }));

    const details = await screen.findByRole("dialog", { name: "Super Game" });
    await waitFor(() => expect(details).toHaveTextContent("1995"));
    expect(details).not.toHaveTextContent("1994");
  });

  it("blocks saving a year Core would reject", async () => {
    const update = vi.spyOn(CoreAPI, "mediaMetaUpdate");
    renderDetails();
    const { user, editor } = await openEditor();

    const year = within(editor).getByRole("textbox", {
      name: "library.edit.fields.year",
    });
    await user.clear(year);
    await user.type(year, "1890");
    await user.click(within(editor).getByRole("button", { name: "save" }));

    expect(
      await within(editor).findByText("library.edit.yearInvalid"),
    ).toBeInTheDocument();
    expect(update).not.toHaveBeenCalled();
  });

  it("explains a save Core turned down while indexing", async () => {
    vi.spyOn(CoreAPI, "mediaMetaUpdate").mockRejectedValue(
      new CoreApiError("indexing", -32000, { category: "busy" }),
    );
    renderDetails();
    const { user, editor } = await openEditor();

    await user.type(
      within(editor).getByRole("textbox", { name: "library.edit.fields.name" }),
      " II",
    );
    await user.click(within(editor).getByRole("button", { name: "save" }));

    expect(await within(editor).findByRole("alert")).toHaveTextContent(
      "library.edit.busyError",
    );
  });

  it("resets a field the user set back to Core's value", async () => {
    vi.mocked(CoreAPI.mediaMeta).mockResolvedValue(
      metaResponse({ name: "My Name", userEdited: ["name"] }),
    );
    const update = vi
      .spyOn(CoreAPI, "mediaMetaUpdate")
      .mockImplementation(async () => {
        vi.mocked(CoreAPI.mediaMeta).mockResolvedValue(metaResponse());
        return metaResponse();
      });
    render(
      <LibraryMediaDetailsModal
        isOpen
        close={vi.fn()}
        entry={ENTRY}
        systemId="SNES"
        deviceKey="device-a"
      />,
    );
    const user = userEvent.setup();
    const details = await screen.findByRole("dialog", { name: "My Name" });
    await user.click(
      await within(details).findByRole("button", {
        name: "library.edit.action",
      }),
    );
    const editor = await screen.findByRole("dialog", {
      name: "library.edit.title",
    });

    await user.click(
      within(editor).getByRole("button", { name: "library.edit.resetField" }),
    );

    await waitFor(() =>
      expect(update).toHaveBeenCalledWith({
        system: "SNES",
        path: ENTRY.path,
        media: { name: null },
      }),
    );
    await waitFor(() =>
      expect(
        within(editor).getByRole("textbox", {
          name: "library.edit.fields.name",
        }),
      ).toHaveValue("Super Game"),
    );
  });

  it("shows the value Core fills back in after a reset", async () => {
    vi.mocked(CoreAPI.mediaMeta).mockResolvedValue(
      metaResponse({ year: "1999", userEdited: ["tags.year"] }),
    );
    const update = vi
      .spyOn(CoreAPI, "mediaMetaUpdate")
      .mockImplementation(async () => {
        // Core answers before its rescrape has filled the year back in.
        vi.mocked(CoreAPI.mediaMeta).mockResolvedValue(
          metaResponse({ year: "1992" }),
        );
        return metaResponse({ year: null });
      });
    renderDetails();
    const { user, editor } = await openEditor();
    const name = within(editor).getByRole("textbox", {
      name: "library.edit.fields.name",
    });
    await user.type(name, " Deluxe");

    await user.click(
      within(editor).getByRole("button", { name: "library.edit.resetField" }),
    );

    await waitFor(() =>
      expect(
        within(editor).getByRole("textbox", {
          name: "library.edit.fields.year",
        }),
      ).toHaveValue("1992"),
    );
    // A field the user is still editing keeps what they typed, and the
    // reset did not save it along the way.
    expect(name).toHaveValue("Super Game Deluxe");
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith({
      system: "SNES",
      path: ENTRY.path,
      media: { tags: { year: null } },
    });
  });

  it("saves when Enter is pressed in a field", async () => {
    const update = vi
      .spyOn(CoreAPI, "mediaMetaUpdate")
      .mockResolvedValue(metaResponse({ name: "Super Game II" }));
    renderDetails();
    const { user, editor } = await openEditor();
    const name = within(editor).getByRole("textbox", {
      name: "library.edit.fields.name",
    });
    await user.clear(name);
    await user.type(name, "Super Game II{Enter}");

    await waitFor(() =>
      expect(update).toHaveBeenCalledWith({
        system: "SNES",
        path: ENTRY.path,
        media: { name: "Super Game II" },
      }),
    );
    expect(update).toHaveBeenCalledTimes(1);
  });

  it("uploads a picked cover and saves it with the details", async () => {
    vi.spyOn(CoreAPI, "uploadsBegin").mockResolvedValue(uploadInfo());
    const chunk = vi
      .spyOn(CoreAPI, "uploadsChunk")
      .mockResolvedValue(uploadInfo({ received: 4 }));
    vi.spyOn(CoreAPI, "uploadsFinish").mockResolvedValue(
      uploadInfo({ received: 4, finished: true }),
    );
    const update = vi
      .spyOn(CoreAPI, "mediaMetaUpdate")
      .mockResolvedValue(metaResponse({ fileEdited: ["images.image"] }));
    renderDetails();
    const { user, editor } = await openEditor();

    await user.upload(
      within(editor).getByTestId("media-image-input-image"),
      new File([new Uint8Array([1, 2, 3, 4])], "cover.png", {
        type: "image/png",
      }),
    );
    await waitFor(() =>
      expect(
        within(editor).getByRole("button", { name: "save" }),
      ).toBeEnabled(),
    );
    expect(chunk).toHaveBeenCalledWith(
      { uploadId: "upload-1", offset: 0, data: "AQIDBA==" },
      expect.any(AbortSignal),
    );
    await user.click(within(editor).getByRole("button", { name: "save" }));

    await waitFor(() =>
      expect(update).toHaveBeenCalledWith({
        system: "SNES",
        path: ENTRY.path,
        media: { images: { image: { kind: "upload", uploadId: "upload-1" } } },
      }),
    );
  });

  function acceptUploads() {
    vi.spyOn(CoreAPI, "uploadsBegin").mockResolvedValue(uploadInfo());
    vi.spyOn(CoreAPI, "uploadsChunk").mockResolvedValue(
      uploadInfo({ received: 4 }),
    );
    vi.spyOn(CoreAPI, "uploadsFinish").mockResolvedValue(
      uploadInfo({ received: 4, finished: true }),
    );
    return vi.spyOn(CoreAPI, "uploadsCancel").mockResolvedValue();
  }

  async function pickCover(
    user: ReturnType<typeof userEvent.setup>,
    editor: HTMLElement,
  ) {
    await user.upload(
      within(editor).getByTestId("media-image-input-image"),
      new File([new Uint8Array([1, 2, 3, 4])], "cover.png", {
        type: "image/png",
      }),
    );
    await waitFor(() =>
      expect(
        within(editor).getByRole("button", { name: "save" }),
      ).toBeEnabled(),
    );
  }

  it("cancels a finished upload the editor discards", async () => {
    const cancel = acceptUploads();
    renderDetails();
    const { user, editor } = await openEditor();
    await pickCover(user, editor);
    expect(cancel).not.toHaveBeenCalled();

    await user.click(
      within(editor).getByRole("button", { name: "nav.cancel" }),
    );

    await waitFor(() => expect(cancel).toHaveBeenCalledWith("upload-1"));
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:preview");
  });

  it("does not cancel an upload that Save used", async () => {
    const cancel = acceptUploads();
    vi.spyOn(CoreAPI, "mediaMetaUpdate").mockResolvedValue(
      metaResponse({ fileEdited: ["images.image"] }),
    );
    renderDetails();
    const { user, editor } = await openEditor();
    await pickCover(user, editor);

    await user.click(within(editor).getByRole("button", { name: "save" }));

    await waitFor(() => expect(editor).not.toBeInTheDocument());
    expect(cancel).not.toHaveBeenCalled();
  });

  it("shows a first cover for a game the list said had none", async () => {
    acceptUploads();
    vi.spyOn(CoreAPI, "mediaMetaUpdate").mockResolvedValue(
      metaResponse({ fileEdited: ["images.image"] }),
    );
    renderDetails({ ...ENTRY, hasCover: false });
    const details = await screen.findByRole("dialog", { name: "Super Game" });
    const { user, editor } = await openEditor();
    await pickCover(user, editor);
    mockRequestLibraryImage.mockResolvedValue({
      url: "blob:cover",
      typeTag: "image",
    });

    await user.click(within(editor).getByRole("button", { name: "save" }));

    expect(
      await within(details).findByRole("img", { name: "library.imageAlt" }),
    ).toHaveAttribute("src", "blob:cover");
  });

  it("does not save on Enter that confirms an IME candidate", async () => {
    const update = vi.spyOn(CoreAPI, "mediaMetaUpdate");
    renderDetails();
    const { user, editor } = await openEditor();
    const name = within(editor).getByRole("textbox", {
      name: "library.edit.fields.name",
    });
    await user.clear(name);
    await user.type(name, "スーパー");

    fireEvent.keyDown(name, { key: "Enter", isComposing: true });

    expect(update).not.toHaveBeenCalled();
    expect(editor).toBeInTheDocument();
  });

  it("does not let a save from a cancelled editor close a newer one", async () => {
    let finishSave: (response: MediaMetaResponse) => void = () => undefined;
    vi.spyOn(CoreAPI, "mediaMetaUpdate").mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishSave = resolve;
        }),
    );
    renderDetails();
    const { user, editor } = await openEditor();
    const name = within(editor).getByRole("textbox", {
      name: "library.edit.fields.name",
    });
    await user.clear(name);
    await user.type(name, "Super Game II");
    await user.click(within(editor).getByRole("button", { name: "save" }));
    await user.click(
      within(editor).getByRole("button", { name: "nav.cancel" }),
    );
    await waitFor(() => expect(editor).not.toBeInTheDocument());

    const { editor: reopened } = await openEditor();
    vi.mocked(CoreAPI.mediaMeta).mockResolvedValue(
      metaResponse({ name: "Super Game II" }),
    );
    finishSave(metaResponse({ name: "Super Game II" }));

    // The details sheet behind the editor takes the saved name.
    expect(await screen.findAllByText("Super Game II")).not.toHaveLength(0);
    expect(reopened).toBeInTheDocument();
  });

  function showDetailsWithPairing() {
    const openPairingModal = vi.fn();
    render(
      <ConnectionContext.Provider
        value={{
          activeConnection: null,
          isConnected: true,
          hasData: true,
          showConnecting: false,
          showReconnecting: false,
          openPairingModal,
        }}
      >
        <LibraryMediaDetailsModal
          isOpen
          close={vi.fn()}
          entry={ENTRY}
          systemId="SNES"
          deviceKey="device-a"
        />
      </ConnectionContext.Provider>,
    );
    return openPairingModal;
  }

  it("asks an unpaired connection to pair before it picks an image", async () => {
    useStatusStore.setState({
      currentClient: {
        paired: false,
        role: null,
        capabilities: [],
        access: "legacy",
      },
    });
    const begin = vi.spyOn(CoreAPI, "uploadsBegin");
    const openPairingModal = showDetailsWithPairing();
    const { user, editor } = await openEditor();

    expect(
      within(editor).queryByRole("button", {
        name: /library\.edit\.chooseImageFor/,
      }),
    ).not.toBeInTheDocument();
    expect(within(editor).getByText("library.edit.needsPairing")).toBeVisible();
    await user.click(
      within(editor).getByRole("button", { name: "library.edit.pairAction" }),
    );
    expect(openPairingModal).toHaveBeenCalledTimes(1);
    expect(begin).not.toHaveBeenCalled();
  });

  it("asks to pair when Core refuses an upload", async () => {
    vi.spyOn(CoreAPI, "uploadsBegin").mockRejectedValue(
      new CoreApiError("forbidden", -32000, { category: "forbidden" }),
    );
    const openPairingModal = showDetailsWithPairing();
    const { user, editor } = await openEditor();

    await user.upload(
      within(editor).getByTestId("media-image-input-boxart"),
      new File([new Uint8Array([1])], "box.png", { type: "image/png" }),
    );

    expect(await within(editor).findByRole("alert")).toHaveTextContent(
      "library.edit.needsPairing",
    );
    await user.click(
      within(editor).getByRole("button", { name: "library.edit.pairAction" }),
    );
    expect(openPairingModal).toHaveBeenCalledTimes(1);
  });
});
