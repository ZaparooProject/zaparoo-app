/**
 * Integration Test: Settings Backups Page
 *
 * Renders the real BackupsSettings page and BackupsManager with React Query,
 * stubbing only the Core backup calls.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import toast from "react-hot-toast";
import type React from "react";
import { act, render, screen, waitFor, within } from "../../test-utils";
import { seedActiveDevice } from "../../test-utils/deviceRegistry";
import { BackupsSettings } from "@/routes/settings.backups";
import { CoreAPI, CoreApiError } from "@/lib/coreApi";
import { RequestCancelledError } from "@/lib/errors";
import {
  ClientCapability,
  type BackupListItem,
  type BackupStatusEntry,
  type BackupStatusResponse,
  type RemoteBackup,
  type RemoteBackupListResponse,
} from "@/lib/models";
import { ConnectionState, useStatusStore } from "@/lib/store";

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    Link: ({
      children,
      to,
      className,
    }: {
      children: React.ReactNode;
      to: string;
      className?: string;
    }) => (
      <a href={to} className={className}>
        {children}
      </a>
    ),
    useRouter: vi.fn(() => ({ navigate: vi.fn() })),
    createFileRoute: () => (options: unknown) => ({ options }),
  };
});

vi.mock("react-hot-toast", () => ({
  default: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }),
}));

vi.mock("@/hooks/useSmartSwipe", () => ({
  useSmartSwipe: vi.fn(() => ({})),
}));

vi.mock("@/hooks/usePageHeadingFocus", () => ({
  usePageHeadingFocus: vi.fn(),
}));

const statusEntry = (
  overrides: Partial<BackupStatusEntry> = {},
): BackupStatusEntry => ({
  lastStatus: "success",
  lastBackupSize: 0,
  enabled: true,
  ...overrides,
});

const backupStatus = (
  overrides: Partial<BackupStatusResponse> = {},
  remote: Partial<BackupStatusEntry> = {},
): BackupStatusResponse => ({
  local: statusEntry(),
  remote: statusEntry({ linked: false, ...remote }),
  ...overrides,
});

const localBackup: BackupListItem = {
  name: "zaparoo-backup-20300102-000000.zip",
  createdAt: "2030-01-02T00:00:00Z",
  size: 2048,
};

const preRestoreBackup: BackupListItem = {
  name: "zaparoo-backup-20300101-000000-pre-restore.zip",
  createdAt: "2030-01-01T00:00:00Z",
  size: 3 * 1024 * 1024,
};

const remoteBackup = (overrides: Partial<RemoteBackup> = {}): RemoteBackup => ({
  id: "snap-1",
  backupType: "full",
  schemaVersion: 1,
  createdAt: "2030-01-03T00:00:00Z",
  sizeBytes: 1024,
  manifestHash: "abc",
  categories: {},
  platform: "mister",
  ...overrides,
});

const cloudList = (items: RemoteBackup[]): RemoteBackupListResponse => ({
  items,
  storageUsedBytes: 1024,
  storageQuotaBytes: 1024 * 1024,
});

function connect(options: { access?: "admin" | "member" } = {}) {
  useStatusStore.setState({
    connected: true,
    connectionState: ConnectionState.CONNECTED,
    coreVersion: "2.25.0",
    coreVersionPending: false,
    corePlatform: "mister",
    backupActivity: null,
    currentClient: {
      paired: true,
      role: options.access === "member" ? null : "admin",
      access: options.access ?? "admin",
      capabilities: [ClientCapability.SettingsWrite],
    },
  });
}

describe("Settings Backups page", () => {
  beforeEach(async () => {
    vi.mocked(toast.error).mockClear();
    await seedActiveDevice();
    connect();
    vi.spyOn(CoreAPI, "settingsBackupStatus").mockResolvedValue(backupStatus());
    vi.spyOn(CoreAPI, "settingsBackupList").mockResolvedValue([
      localBackup,
      preRestoreBackup,
    ]);
    vi.spyOn(CoreAPI, "settingsBackupRemoteList").mockResolvedValue(
      cloudList([]),
    );
    vi.spyOn(CoreAPI, "settingsBackupInspect").mockResolvedValue({
      ...localBackup,
      status: "partial",
      categories: {
        saves: { files: 12, bytes: 1024 },
        savestates: { files: 0, bytes: 0 },
      },
      warnings: [{ path: "a", reason: "too large" }],
    } as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const localRow = () => screen.findByRole("button", { name: /2 KB/ });

  it("should only show the outdated notice on a Core without backup management", async () => {
    useStatusStore.setState({ coreVersion: "2.15.0" });

    render(<BackupsSettings />);

    expect(
      await screen.findByText("settings.coreOutdated.title"),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("settings.backups.localTitle"),
    ).not.toBeInTheDocument();
    expect(CoreAPI.settingsBackupList).not.toHaveBeenCalled();
  });

  it("should ask for an admin connection when the client is not one", async () => {
    connect({ access: "member" });

    render(<BackupsSettings />);

    expect(
      await screen.findByText("settings.backups.adminRequired"),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "settings.backups.backUpNow" }),
    ).not.toBeInTheDocument();
    expect(CoreAPI.settingsBackupList).not.toHaveBeenCalled();
  });

  it("should list local backups and mark safety copies", async () => {
    render(<BackupsSettings />);

    const list = await screen.findByRole("list", {
      name: "settings.backups.localTitle",
    });
    const rows = within(list).getAllByRole("button");
    expect(rows).toHaveLength(2);
    expect(rows[1]).toHaveTextContent("settings.backups.beforeRestore");
    expect(rows[0]).not.toHaveTextContent("settings.backups.beforeRestore");
  });

  it("should show the empty state when there are no local backups", async () => {
    vi.mocked(CoreAPI.settingsBackupList).mockResolvedValue([]);

    render(<BackupsSettings />);

    expect(
      await screen.findByText("settings.backups.localEmpty"),
    ).toBeInTheDocument();
  });

  it("should create a local backup and list it without a toast", async () => {
    const user = userEvent.setup();
    let resolveCreate!: (value: never) => void;
    vi.spyOn(CoreAPI, "settingsBackupCreate").mockReturnValue(
      new Promise((resolve) => {
        resolveCreate = resolve;
      }),
    );
    vi.mocked(CoreAPI.settingsBackupList).mockResolvedValueOnce([]);

    render(<BackupsSettings />);
    await screen.findByText("settings.backups.localEmpty");

    const [localButton] = screen.getAllByRole("button", {
      name: "settings.backups.backUpNow",
    });
    await user.click(localButton!);

    expect(
      await screen.findByText("settings.backups.activity.backingUp"),
    ).toBeInTheDocument();
    expect(localButton).toBeDisabled();

    await act(async () => resolveCreate({ ...localBackup } as never));

    expect(await localRow()).toBeInTheDocument();
    expect(
      screen.queryByText("settings.backups.activity.backingUp"),
    ).not.toBeInTheDocument();
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("should report a refused backup with one error toast", async () => {
    const user = userEvent.setup();
    vi.spyOn(CoreAPI, "settingsBackupCreate").mockRejectedValue(
      new CoreApiError("cannot back up while media is active", -32000),
    );

    render(<BackupsSettings />);
    await localRow();

    const [localButton] = screen.getAllByRole("button", {
      name: "settings.backups.backUpNow",
    });
    await user.click(localButton!);

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledTimes(1);
    });
    expect(toast.error).toHaveBeenCalledWith(
      "settings.backups.errors.mediaActive",
    );
  });

  it("should show a backup's contents from its manifest", async () => {
    const user = userEvent.setup();

    render(<BackupsSettings />);
    await user.click(await localRow());

    const dialog = await screen.findByRole("dialog", {
      name: "settings.backups.detailsTitle",
    });
    expect(
      await within(dialog).findByText("settings.backups.categories.saves"),
    ).toBeInTheDocument();
    expect(
      within(dialog).queryByText("settings.backups.categories.savestates"),
    ).not.toBeInTheDocument();
    expect(
      within(dialog).getByText("settings.backups.skippedFiles"),
    ).toBeInTheDocument();
    expect(CoreAPI.settingsBackupInspect).toHaveBeenCalledWith(
      localBackup.name,
      expect.anything(),
    );
  });

  it("should delete a backup after confirming and refresh the list", async () => {
    const user = userEvent.setup();
    const deleteSpy = vi
      .spyOn(CoreAPI, "settingsBackupDelete")
      .mockResolvedValue();

    render(<BackupsSettings />);
    await user.click(await localRow());
    const details = await screen.findByRole("dialog", {
      name: "settings.backups.detailsTitle",
    });

    vi.mocked(CoreAPI.settingsBackupList).mockResolvedValue([preRestoreBackup]);
    await user.click(
      within(details).getByRole("button", { name: "settings.backups.delete" }),
    );
    const confirm = await screen.findByRole("dialog", {
      name: "settings.backups.deleteConfirmTitle",
    });
    await user.click(
      within(confirm).getByRole("button", { name: "settings.backups.delete" }),
    );

    expect(deleteSpy).toHaveBeenCalledWith(localBackup.name);
    await waitFor(() => {
      expect(
        screen.queryByRole("button", { name: /2 KB/ }),
      ).not.toBeInTheDocument();
    });
    expect(
      screen.getByRole("heading", { name: "settings.backups.localTitle" }),
    ).toHaveFocus();
  });

  it("should return to the details sheet when a confirm is cancelled", async () => {
    const user = userEvent.setup();
    const deleteSpy = vi.spyOn(CoreAPI, "settingsBackupDelete");

    render(<BackupsSettings />);
    await user.click(await localRow());
    const details = await screen.findByRole("dialog", {
      name: "settings.backups.detailsTitle",
    });
    await user.click(
      within(details).getByRole("button", { name: "settings.backups.delete" }),
    );
    const confirm = await screen.findByRole("dialog", {
      name: "settings.backups.deleteConfirmTitle",
    });
    await user.click(
      within(confirm).getByRole("button", { name: "nav.cancel" }),
    );

    expect(
      await screen.findByRole("dialog", {
        name: "settings.backups.detailsTitle",
      }),
    ).toBeInTheDocument();
    expect(deleteSpy).not.toHaveBeenCalled();
  });

  it("should follow a local restore through Core's restart", async () => {
    const user = userEvent.setup();
    let resolveRestore!: () => void;
    vi.spyOn(CoreAPI, "settingsBackupRestore").mockReturnValue(
      new Promise((resolve) => {
        resolveRestore = () => resolve({} as never);
      }),
    );

    render(<BackupsSettings />);
    await user.click(await localRow());
    const details = await screen.findByRole("dialog", {
      name: "settings.backups.detailsTitle",
    });
    await user.click(
      within(details).getByRole("button", { name: "settings.backups.restore" }),
    );
    const confirm = await screen.findByRole("dialog", {
      name: "settings.backups.restoreConfirmTitle",
    });
    expect(
      within(confirm).getByText("settings.backups.restoreConfirmNote"),
    ).toBeInTheDocument();
    await user.click(
      within(confirm).getByRole("button", { name: "settings.backups.restore" }),
    );

    expect(CoreAPI.settingsBackupRestore).toHaveBeenCalledWith(
      localBackup.name,
    );
    expect(
      await screen.findByText("settings.backups.activity.restoring"),
    ).toBeInTheDocument();

    await act(async () => resolveRestore());
    expect(
      await screen.findByText("settings.backups.restarting"),
    ).toBeInTheDocument();

    const listCalls = vi.mocked(CoreAPI.settingsBackupList).mock.calls.length;
    act(() => {
      useStatusStore.setState({
        connectionState: ConnectionState.RECONNECTING,
      });
    });
    act(() => {
      useStatusStore.setState({ connectionState: ConnectionState.CONNECTED });
    });

    expect(
      await screen.findByText("settings.backups.restored"),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(
        vi.mocked(CoreAPI.settingsBackupList).mock.calls.length,
      ).toBeGreaterThan(listCalls);
    });
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("should point to the Inbox when the restart cuts off the restore's answer", async () => {
    const user = userEvent.setup();
    vi.mocked(CoreAPI.settingsBackupRemoteList).mockResolvedValue(
      cloudList([
        remoteBackup({
          sourceDevice: { id: "Den", name: "Den", linked: true, current: true },
        }),
      ]),
    );
    vi.mocked(CoreAPI.settingsBackupStatus).mockResolvedValue(
      backupStatus({}, { linked: true, availability: "available" }),
    );
    vi.spyOn(CoreAPI, "settingsBackupRemoteRestore").mockRejectedValue(
      new RequestCancelledError("connection closed"),
    );

    render(<BackupsSettings />);
    const cloudRows = within(
      await screen.findByRole("list", { name: "settings.backups.cloudTitle" }),
    ).getAllByRole("button");
    await user.click(cloudRows[0]!);
    const confirm = await screen.findByRole("dialog", {
      name: "settings.backups.restoreConfirmTitle",
    });
    await user.click(
      within(confirm).getByRole("button", { name: "settings.backups.restore" }),
    );

    expect(CoreAPI.settingsBackupRemoteRestore).toHaveBeenCalledWith("snap-1");
    expect(
      await screen.findByText("settings.backups.restarting"),
    ).toBeInTheDocument();
    act(() => {
      useStatusStore.setState({
        connectionState: ConnectionState.RECONNECTING,
      });
    });
    act(() => {
      useStatusStore.setState({ connectionState: ConnectionState.CONNECTED });
    });

    expect(
      await screen.findByText("settings.backups.restartedCheckInbox"),
    ).toBeInTheDocument();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("should list every cloud backup and disable the ones this device can't restore", async () => {
    vi.mocked(CoreAPI.settingsBackupStatus).mockResolvedValue(
      backupStatus({}, { linked: true, availability: "available" }),
    );
    vi.mocked(CoreAPI.settingsBackupRemoteList).mockResolvedValue(
      cloudList([
        remoteBackup({
          id: "here",
          sourceDevice: { id: "Den", name: "Den", linked: true, current: true },
        }),
        remoteBackup({
          id: "other-device",
          sourceDevice: {
            id: "Lounge",
            name: "Lounge",
            linked: true,
            current: false,
          },
        }),
        remoteBackup({
          id: "other-platform",
          platform: "batocera",
          sourceDevice: {
            id: "Arcade",
            name: "Arcade",
            linked: true,
            current: false,
          },
        }),
        remoteBackup({
          id: "newer",
          incompatible: true,
          sourceDevice: {
            id: "Garage",
            name: "Garage",
            linked: true,
            current: false,
          },
        }),
      ]),
    );

    render(<BackupsSettings />);

    const list = await screen.findByRole("list", {
      name: "settings.backups.cloudTitle",
    });
    const rows = within(list).getAllByRole("button");
    expect(rows).toHaveLength(4);
    expect(rows[0]).toBeEnabled();
    expect(rows[1]).toBeEnabled();
    expect(rows[2]).toHaveTextContent("settings.backups.otherPlatform");
    expect(rows[2]).toBeDisabled();
    expect(rows[3]).toHaveTextContent("settings.backups.needsNewerCore");
    expect(rows[3]).toBeDisabled();
    expect(screen.getByText("settings.backups.storage")).toBeInTheDocument();
  });

  it("should link to Online when the device is not linked", async () => {
    render(<BackupsSettings />);

    expect(
      await screen.findByText("settings.backups.cloudLinkRequired"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "settings.backups.openOnline" }),
    ).toHaveAttribute("href", "/settings/online");
    expect(CoreAPI.settingsBackupRemoteList).not.toHaveBeenCalled();
  });

  it("should explain why a cloud backup can't run without Warp", async () => {
    vi.mocked(CoreAPI.settingsBackupStatus).mockResolvedValue(
      backupStatus({}, { linked: true, availability: "unavailable" }),
    );

    render(<BackupsSettings />);

    expect(
      await screen.findByText("online.features.requiresWarp"),
    ).toBeInTheDocument();
    const cloudButton = screen.getAllByRole("button", {
      name: "settings.backups.backUpNow",
    })[1];
    expect(cloudButton).toBeDisabled();
  });

  it("should say when a cloud backup found nothing new", async () => {
    const user = userEvent.setup();
    vi.mocked(CoreAPI.settingsBackupStatus).mockResolvedValue(
      backupStatus({}, { linked: true, availability: "available" }),
    );
    vi.spyOn(CoreAPI, "settingsBackupRemoteRun").mockResolvedValue({
      noChanges: true,
    } as never);

    render(<BackupsSettings />);
    await screen.findByText("settings.backups.cloudEmpty");
    await user.click(
      screen.getAllByRole("button", { name: "settings.backups.backUpNow" })[1]!,
    );

    expect(
      await screen.findByText("settings.backups.noChanges"),
    ).toBeInTheDocument();
  });

  it("should show a cloud list error inline", async () => {
    vi.mocked(CoreAPI.settingsBackupStatus).mockResolvedValue(
      backupStatus({}, { linked: true, availability: "available" }),
    );
    vi.mocked(CoreAPI.settingsBackupRemoteList).mockRejectedValue(
      new CoreApiError(
        "cloud backups are not available for this account",
        -32000,
        { category: "internal" },
      ),
    );

    render(<BackupsSettings />);

    expect(
      await screen.findByText("settings.backups.errors.needsWarp"),
    ).toBeInTheDocument();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it.each([
    [{ paused: true, throttled: false }, "backingUpPaused"],
    [{ paused: false, throttled: true }, "backingUpSlowed"],
  ])("should show the pace of a running backup %#", async (pace, key) => {
    useStatusStore.setState({
      backupActivity: { operation: "remote-upload", ...pace },
    });

    render(<BackupsSettings />);

    expect(
      await screen.findByText(`settings.backups.activity.${key}`),
    ).toBeInTheDocument();
    for (const button of screen.getAllByRole("button", {
      name: "settings.backups.backUpNow",
    })) {
      expect(button).toBeDisabled();
    }
  });

  it("should block a confirm left open when the connection drops", async () => {
    const user = userEvent.setup();
    const deleteSpy = vi.spyOn(CoreAPI, "settingsBackupDelete");

    render(<BackupsSettings />);
    await user.click(await localRow());
    const details = await screen.findByRole("dialog", {
      name: "settings.backups.detailsTitle",
    });
    await user.click(
      within(details).getByRole("button", { name: "settings.backups.delete" }),
    );
    const confirm = await screen.findByRole("dialog", {
      name: "settings.backups.deleteConfirmTitle",
    });

    act(() => {
      useStatusStore.setState({
        connected: false,
        connectionState: ConnectionState.DISCONNECTED,
      });
    });

    const confirmButton = within(confirm).getByRole("button", {
      name: "settings.backups.delete",
    });
    await waitFor(() => {
      expect(confirmButton).toBeDisabled();
    });
    expect(
      within(confirm).getByRole("button", { name: "nav.cancel" }),
    ).toBeEnabled();
    await user.click(confirmButton);
    expect(deleteSpy).not.toHaveBeenCalled();
  });

  it("should keep the page and show not connected while disconnected", async () => {
    render(<BackupsSettings />);
    await localRow();

    act(() => {
      useStatusStore.setState({
        connected: false,
        connectionState: ConnectionState.DISCONNECTED,
      });
    });

    expect(
      await screen.findByText("settings.notConnected"),
    ).toBeInTheDocument();
    expect(
      screen.getAllByRole("button", { name: "settings.backups.backUpNow" })[0],
    ).toBeDisabled();
  });
});
