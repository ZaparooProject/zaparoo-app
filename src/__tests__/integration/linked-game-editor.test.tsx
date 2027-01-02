/**
 * Integration tests: opening the editor from an edit link.
 *
 * The code on a device names one game on that device. The phone may be on
 * another one, may not know it, or may not be connected yet; the editor must
 * never open on the wrong device's game.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { act, render, screen, waitFor, within } from "@/test-utils";
import { LinkedGameEditor } from "@/components/library/LinkedGameEditor";
import { DeviceSheetContext } from "@/hooks/useDeviceSheetController";
import { CoreAPI } from "@/lib/coreApi";
import { deviceRegistry } from "@/lib/devices/deviceRegistry";
import type { MediaMetaResponse } from "@/lib/models";
import { ConnectionState, useStatusStore } from "@/lib/store";
import {
  mockDeviceRecord,
  seedDeviceRegistry,
} from "@/test-utils/deviceRegistry";

const GAME: MediaMetaResponse = {
  media: {
    path: "/roms/SNES/Super Game.sfc",
    parentDir: "/roms/SNES",
    isMissing: false,
    tags: [],
    properties: {},
    title: {
      slug: "super-game",
      name: "Super Game",
      slugLength: 10,
      slugWordCount: 2,
      system: { id: "SNES", name: "Super Nintendo" },
      tags: [],
      properties: {},
    },
  },
};

const LIVING = mockDeviceRecord({
  recordId: "living",
  name: "Living room",
  discoveryId: "core-living",
});
const DESK = mockDeviceRecord({
  recordId: "desk",
  name: "Desk",
  discoveryId: "core-desk",
});

function connect(coreVersion = "2.26.0") {
  useStatusStore.setState({
    connected: true,
    connectionState: ConnectionState.CONNECTED,
    coreVersion,
    coreVersionPending: false,
    currentClient: null,
  });
}

/** The device sheet belongs to the shell; only its open state matters here. */
function renderEditor() {
  const setOpen = vi.fn();
  const tree = (isOpen: boolean) => (
    <DeviceSheetContext.Provider value={{ isOpen, setOpen }}>
      <LinkedGameEditor />
    </DeviceSheetContext.Provider>
  );
  const view = render(tree(false));
  return { setOpen, sheet: (isOpen: boolean) => view.rerender(tree(isOpen)) };
}

const nameField = () => screen.findByDisplayValue("Super Game");

describe("LinkedGameEditor", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(CoreAPI, "mediaMeta").mockResolvedValue(GAME);
    connect();
    useStatusStore.setState({ editQueue: null });
  });

  it("opens the editor on the device it is already on", async () => {
    await seedDeviceRegistry([LIVING, DESK], "living");
    useStatusStore.setState({
      editQueue: { deviceId: "CORE-living", media: { mediaId: 42 } },
    });
    renderEditor();
    expect(await nameField()).toBeVisible();
    expect(CoreAPI.mediaMeta).toHaveBeenCalledWith(
      { mediaId: 42 },
      expect.anything(),
    );
  });

  it("switches to the link's device before asking for the game", async () => {
    await seedDeviceRegistry([LIVING, DESK], "living");
    useStatusStore.setState({
      editQueue: { deviceId: "core-desk", media: { mediaId: 42 } },
    });
    renderEditor();
    await waitFor(() =>
      expect(deviceRegistry.getSnapshot().activeRecordId).toBe("desk"),
    );
    await waitFor(() =>
      expect(useStatusStore.getState().connected).toBe(false),
    );
    expect(CoreAPI.mediaMeta).not.toHaveBeenCalled();

    act(() => connect());
    expect(await nameField()).toBeVisible();
  });

  it("asks for a device it does not know, and takes the one picked", async () => {
    const unnamed = mockDeviceRecord({ recordId: "new", name: "New" });
    delete unnamed.discoveryId;
    await seedDeviceRegistry([LIVING, unnamed], "living");
    useStatusStore.setState({
      editQueue: { deviceId: "core-other", media: { mediaId: 42 } },
    });
    const { setOpen, sheet } = renderEditor();
    expect(
      await screen.findByText("deepLinks.editOtherDevice"),
    ).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: "deepLinks.editChooseDevice" }),
    );
    expect(setOpen).toHaveBeenCalledWith(true);
    expect(CoreAPI.mediaMeta).not.toHaveBeenCalled();

    sheet(true);
    await act(() => deviceRegistry.setActiveRecord("new"));
    sheet(false);
    expect(await nameField()).toBeVisible();
  });

  it("does not take a picked device whose ID is another", async () => {
    await seedDeviceRegistry([LIVING, DESK], "living");
    useStatusStore.setState({
      editQueue: { deviceId: "core-other", media: { mediaId: 42 } },
    });
    const { sheet } = renderEditor();
    sheet(true);
    await act(() => deviceRegistry.setActiveRecord("desk"));
    sheet(false);
    expect(
      await screen.findByText("deepLinks.editOtherDevice"),
    ).toBeInTheDocument();
    expect(CoreAPI.mediaMeta).not.toHaveBeenCalled();
  });

  it("says when the device has no such game, and cancels", async () => {
    vi.mocked(CoreAPI.mediaMeta).mockRejectedValue(new Error("not found"));
    await seedDeviceRegistry([LIVING], "living");
    useStatusStore.setState({
      editQueue: { media: { system: "SNES", path: "/gone.sfc" } },
    });
    renderEditor();
    const dialog = await screen.findByRole("dialog");
    expect(
      await within(dialog).findByText("deepLinks.editGameMissing"),
    ).toBeInTheDocument();
    await userEvent.click(
      within(dialog).getByRole("button", { name: "nav.cancel" }),
    );
    expect(useStatusStore.getState().editQueue).toBeNull();
  });

  it("names the Core version an older device needs", async () => {
    connect("2.22.0");
    await seedDeviceRegistry([LIVING], "living");
    useStatusStore.setState({ editQueue: { media: { mediaId: 42 } } });
    renderEditor();
    expect(
      await screen.findByText(/features.requiresCoreVersion/),
    ).toBeInTheDocument();
    expect(CoreAPI.mediaMeta).not.toHaveBeenCalled();
  });
});
