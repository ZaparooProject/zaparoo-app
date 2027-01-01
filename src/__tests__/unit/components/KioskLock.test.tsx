import { beforeEach, describe, expect, it, vi } from "vitest";
import toast from "react-hot-toast";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@/test-utils";
import { KioskLock } from "@/components/KioskLock";
import { CoreAPI } from "@/lib/coreApi";
import type { ClientRole } from "@/lib/models";
import { useStatusStore } from "@/lib/store";

vi.mock("@/lib/coreApi", () => ({
  CoreAPI: { kiosk: vi.fn(), unlockKiosk: vi.fn(), lockKiosk: vi.fn() },
}));

vi.mock("react-hot-toast", () => ({ default: { error: vi.fn() } }));

const unlocked = {
  state: "unlocked" as const,
  unlockUntil: "2026-11-17T09:35:00Z",
};

describe("KioskLock", () => {
  const connectAs = (role: ClientRole | null, coreVersion = "2.26.0") =>
    useStatusStore.setState({
      connected: true,
      coreVersion,
      coreVersionPending: false,
      currentClient: { paired: role !== null, role, capabilities: [] },
    });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(CoreAPI.kiosk).mockResolvedValue({ state: "locked" });
    vi.mocked(CoreAPI.unlockKiosk).mockResolvedValue(unlocked);
    vi.mocked(CoreAPI.lockKiosk).mockResolvedValue({ state: "locked" });
    connectAs("admin");
  });

  it("should unlock and lock again for an admin app", async () => {
    const user = userEvent.setup();
    render(<KioskLock connected />);

    await user.click(
      await screen.findByRole("button", {
        name: "settings.core.kiosk.unlock",
      }),
    );
    expect(CoreAPI.unlockKiosk).toHaveBeenCalledOnce();
    const lockNow = await screen.findByRole("button", {
      name: "settings.core.kiosk.lockNow",
    });
    expect(
      screen.getByText("settings.core.kiosk.unlocked"),
    ).toBeInTheDocument();
    expect(screen.getByText("settings.core.kiosk.locksAt")).toBeInTheDocument();

    await user.click(lockNow);
    expect(CoreAPI.lockKiosk).toHaveBeenCalledOnce();
    expect(
      await screen.findByText("settings.core.kiosk.locked"),
    ).toBeInTheDocument();
  });

  it("should tell a member app that an admin app is needed", async () => {
    connectAs("member");
    render(<KioskLock connected />);

    expect(
      await screen.findByText("settings.core.kiosk.adminRequired"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("should disappear when kiosk mode is turned off", async () => {
    const queryClient = new QueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <KioskLock connected />
      </QueryClientProvider>,
    );
    expect(
      await screen.findByText("settings.core.kiosk.title"),
    ).toBeInTheDocument();

    vi.mocked(CoreAPI.kiosk).mockResolvedValue({ state: "off" });
    await act(() => queryClient.invalidateQueries({ queryKey: ["kiosk"] }));

    await waitFor(() =>
      expect(
        screen.queryByText("settings.core.kiosk.title"),
      ).not.toBeInTheDocument(),
    );
  });

  it("should not ask a Core without kiosk mode", () => {
    connectAs("admin", "2.22.0");
    render(<KioskLock connected />);

    expect(CoreAPI.kiosk).not.toHaveBeenCalled();
  });

  it("should stay locked and say so when unlocking fails", async () => {
    vi.mocked(CoreAPI.unlockKiosk).mockRejectedValue(new Error("forbidden"));
    const user = userEvent.setup();
    render(<KioskLock connected />);

    await user.click(
      await screen.findByRole("button", {
        name: "settings.core.kiosk.unlock",
      }),
    );
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "settings.core.kiosk.unlockFailed",
      ),
    );
    expect(screen.getByText("settings.core.kiosk.locked")).toBeInTheDocument();
  });
});
