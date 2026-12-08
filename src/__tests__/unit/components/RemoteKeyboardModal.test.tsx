import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  act,
  fireEvent,
  findA11yViolations,
  render,
  screen,
  waitFor,
  within,
} from "@/test-utils";
import userEvent from "@testing-library/user-event";
import { ConnectionState, useStatusStore } from "@/lib/store";
import { seedActiveDevice } from "@/test-utils/deviceRegistry";
import { RemoteKeyboardModal } from "@/components/RemoteKeyboardModal";
import { CoreAPI, CoreApiError } from "@/lib/coreApi";
import { logger } from "@/lib/logger";
import { Capacitor } from "@capacitor/core";
import { Directory, Filesystem } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";
import { Haptics, ImpactStyle } from "@capacitor/haptics";
import toast from "react-hot-toast";

vi.mock("react-hot-toast", () => ({
  default: {
    error: vi.fn(),
  },
}));

vi.mock("@/lib/coreApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/coreApi")>()),
  CoreAPI: {
    reset: vi.fn(),
    isConnected: vi.fn(() => true),
    inputKeyboard: vi.fn().mockResolvedValue(undefined),
    screenshot: vi.fn().mockResolvedValue({
      path: "/media/fat/screenshots/MiSTer.png",
      data: "iVBORw0KGgo=",
      size: 12,
    }),
  },
}));

// Cores before 2.17.0 cannot hold keys, so every remote button is a tap.
const TAP_CORE_VERSION = "2.16.0";

describe("RemoteKeyboardModal", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(false);
    CoreAPI.reset();
    vi.mocked(CoreAPI.isConnected).mockReturnValue(true);
    useStatusStore.setState({
      connected: true,
      connectionState: ConnectionState.CONNECTED,
      coreVersion: "2.23.0",
      coreVersionPending: false,
      corePlatform: null,
    });
    await seedActiveDevice();
  });

  it("should render virtual keys as semantic buttons", async () => {
    const user = userEvent.setup();
    const { baseElement } = render(
      <RemoteKeyboardModal isOpen close={vi.fn()} />,
    );
    const keyboardTab = screen.getByRole("tab", {
      name: "remoteKeyboard.keyboardMode",
    });
    await user.click(keyboardTab);
    expect(keyboardTab).toHaveAttribute("aria-selected", "true");
    expect(keyboardTab).toHaveAttribute(
      "aria-controls",
      screen.getByRole("tabpanel", { name: "remoteKeyboard.keyboardMode" }).id,
    );

    expect(screen.getByRole("button", { name: "q" })).toBeInTheDocument();
    expect(await findA11yViolations(baseElement)).toEqual([]);
  });

  it("should not render redundant description text", () => {
    render(<RemoteKeyboardModal isOpen close={vi.fn()} />);

    expect(
      screen.queryByText("remoteKeyboard.description"),
    ).not.toBeInTheDocument();
  });

  it("should size modal to content instead of fixed height", () => {
    render(<RemoteKeyboardModal isOpen close={vi.fn()} />);

    expect(screen.getByRole("dialog").style.height).toBe("");
  });

  it("should default to remote mode", () => {
    render(<RemoteKeyboardModal isOpen close={vi.fn()} />);

    expect(
      screen.getByRole("button", { name: "remoteKeyboard.ok" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "q" })).not.toBeInTheDocument();
  });

  it("should send remote directional actions", async () => {
    const user = userEvent.setup();
    useStatusStore.setState({ coreVersion: TAP_CORE_VERSION });

    render(<RemoteKeyboardModal isOpen close={vi.fn()} />);

    await user.click(screen.getByRole("button", { name: "remoteKeyboard.up" }));

    await waitFor(() => {
      expect(CoreAPI.inputKeyboard).toHaveBeenCalledWith({ keys: "{up}" });
    });
  });

  it("should send remote OK action", async () => {
    const user = userEvent.setup();
    useStatusStore.setState({ coreVersion: TAP_CORE_VERSION });

    render(<RemoteKeyboardModal isOpen close={vi.fn()} />);

    await user.click(screen.getByRole("button", { name: "remoteKeyboard.ok" }));

    await waitFor(() => {
      expect(CoreAPI.inputKeyboard).toHaveBeenCalledWith({ keys: "{enter}" });
    });
  });

  it("should trigger light haptics for remote pad actions on native platforms", async () => {
    const user = userEvent.setup();
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);

    render(<RemoteKeyboardModal isOpen close={vi.fn()} />);

    await user.pointer({
      keys: "[TouchA]",
      target: screen.getByRole("button", { name: "remoteKeyboard.up" }),
    });

    expect(Haptics.impact).toHaveBeenCalledWith({ style: ImpactStyle.Light });
    // Let the held press finish so its release does not reach the next test.
    await waitFor(() =>
      expect(CoreAPI.inputKeyboard).toHaveBeenCalledWith({
        keys: "{release:up}",
      }),
    );
  });

  it("should send generic remote actions when platform is unknown", async () => {
    const user = userEvent.setup();
    useStatusStore.setState({ coreVersion: TAP_CORE_VERSION });

    render(<RemoteKeyboardModal isOpen close={vi.fn()} />);

    await user.click(
      screen.getByRole("button", { name: "remoteKeyboard.menu" }),
    );
    await user.click(
      screen.getByRole("button", { name: "remoteKeyboard.select" }),
    );

    await waitFor(() => {
      expect(CoreAPI.inputKeyboard).toHaveBeenCalledTimes(2);
    });
    expect(CoreAPI.inputKeyboard).toHaveBeenCalledWith({ keys: "{f12}" });
    expect(CoreAPI.inputKeyboard).toHaveBeenCalledWith({
      keys: "{backspace}",
    });
  });

  it("should send MiSTer remote actions when platform is MiSTer", async () => {
    const user = userEvent.setup();
    useStatusStore.setState({ coreVersion: TAP_CORE_VERSION });
    useStatusStore.setState({ corePlatform: "mister" });

    render(<RemoteKeyboardModal isOpen close={vi.fn()} />);

    expect(
      screen.getByRole("button", { name: "remoteKeyboard.osd" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "remoteKeyboard.core" }),
    ).not.toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "remoteKeyboard.osd" }),
    );

    await waitFor(() => {
      expect(CoreAPI.inputKeyboard).toHaveBeenCalledWith({ keys: "{f12}" });
    });
  });

  it("should send Batocera remote actions when platform is Batocera", async () => {
    const user = userEvent.setup();
    useStatusStore.setState({ coreVersion: TAP_CORE_VERSION });
    useStatusStore.setState({ corePlatform: "batocera" });

    render(<RemoteKeyboardModal isOpen close={vi.fn()} />);

    expect(
      screen.getByRole("button", { name: "remoteKeyboard.minus" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "remoteKeyboard.equals" }),
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "remoteKeyboard.context" }),
    );

    await waitFor(() => {
      expect(CoreAPI.inputKeyboard).toHaveBeenCalledWith({
        keys: "{backspace}",
      });
    });
  });

  it("should capture and show an inline screenshot result", async () => {
    const user = userEvent.setup();

    render(<RemoteKeyboardModal isOpen close={vi.fn()} />);

    await user.click(
      screen.getByRole("button", {
        name: "remoteKeyboard.screenshotAction",
      }),
    );

    await waitFor(() => {
      expect(CoreAPI.screenshot).toHaveBeenCalled();
    });
    expect(
      screen.queryByRole("radio", { name: "remoteKeyboard.screenshotMode" }),
    ).not.toBeInTheDocument();
    expect(screen.getByAltText("remoteKeyboard.screenshotAlt")).toHaveAttribute(
      "src",
      "data:image/png;base64,iVBORw0KGgo=",
    );
    expect(
      screen.queryByText("/media/fat/screenshots/MiSTer.png"),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("link", {
        name: "remoteKeyboard.screenshotDownload",
      }),
    ).toHaveAttribute("download", "MiSTer.png");

    await user.click(
      screen.getByRole("button", { name: "remoteKeyboard.screenshotClear" }),
    );

    expect(
      screen.queryByAltText("remoteKeyboard.screenshotAlt"),
    ).not.toBeInTheDocument();
  });

  it("should share screenshots on native platforms", async () => {
    const user = userEvent.setup();
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);

    render(<RemoteKeyboardModal isOpen close={vi.fn()} />);

    await user.click(
      screen.getByRole("button", {
        name: "remoteKeyboard.screenshotAction",
      }),
    );

    await waitFor(() => {
      expect(CoreAPI.screenshot).toHaveBeenCalled();
    });
    expect(
      screen.getByRole("button", {
        name: "remoteKeyboard.screenshotShare",
      }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("link", {
        name: "remoteKeyboard.screenshotDownload",
      }),
    ).not.toBeInTheDocument();

    await user.click(
      screen.getByRole("button", {
        name: "remoteKeyboard.screenshotShare",
      }),
    );

    await waitFor(() => {
      expect(Filesystem.writeFile).toHaveBeenCalledWith({
        path: "MiSTer.png",
        data: "iVBORw0KGgo=",
        directory: Directory.Cache,
      });
    });
    expect(Filesystem.getUri).toHaveBeenCalledWith({
      path: "MiSTer.png",
      directory: Directory.Cache,
    });
    expect(Share.share).toHaveBeenCalledWith({
      title: "remoteKeyboard.screenshotShareTitle",
      dialogTitle: "remoteKeyboard.screenshotShareTitle",
      files: ["file:///mock/path/file.txt"],
    });
  });

  it("should not show an error when native screenshot share is cancelled", async () => {
    const user = userEvent.setup();
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    vi.mocked(Share.share).mockRejectedValueOnce(new Error("Share canceled"));

    render(<RemoteKeyboardModal isOpen close={vi.fn()} />);

    await user.click(
      screen.getByRole("button", {
        name: "remoteKeyboard.screenshotAction",
      }),
    );
    await user.click(
      await screen.findByRole("button", {
        name: "remoteKeyboard.screenshotShare",
      }),
    );

    await waitFor(() => {
      expect(Share.share).toHaveBeenCalled();
    });
    expect(toast.error).not.toHaveBeenCalledWith(
      "remoteKeyboard.screenshotShareError",
    );
  });

  it("should show an error when native screenshot share fails", async () => {
    const user = userEvent.setup();
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    vi.mocked(Share.share).mockRejectedValueOnce(new Error("failed"));

    render(<RemoteKeyboardModal isOpen close={vi.fn()} />);

    await user.click(
      screen.getByRole("button", {
        name: "remoteKeyboard.screenshotAction",
      }),
    );
    await user.click(
      await screen.findByRole("button", {
        name: "remoteKeyboard.screenshotShare",
      }),
    );

    expect(toast.error).toHaveBeenCalledWith(
      "remoteKeyboard.screenshotShareError",
    );
  });

  it("should show loading state while capturing screenshot", async () => {
    const user = userEvent.setup();
    let resolveScreenshot: (
      value: Awaited<ReturnType<typeof CoreAPI.screenshot>>,
    ) => void;
    vi.mocked(CoreAPI.screenshot).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveScreenshot = resolve;
      }),
    );

    render(<RemoteKeyboardModal isOpen close={vi.fn()} />);

    const screenshotButton = screen.getByRole("button", {
      name: "remoteKeyboard.screenshotAction",
    });
    await user.click(screenshotButton);

    expect(screenshotButton).toBeDisabled();
    expect(screenshotButton).toHaveAttribute("aria-busy", "true");

    resolveScreenshot!({
      path: "/media/fat/screenshots/loading.png",
      data: "iVBORw0KGgo=",
      size: 12,
    });

    await waitFor(() => {
      expect(screenshotButton).not.toBeDisabled();
    });
  });

  it("should show an error when screenshot capture fails", async () => {
    const user = userEvent.setup();
    vi.mocked(CoreAPI.screenshot).mockRejectedValueOnce(new Error("failed"));

    render(<RemoteKeyboardModal isOpen close={vi.fn()} />);

    await user.click(
      screen.getByRole("button", {
        name: "remoteKeyboard.screenshotAction",
      }),
    );

    expect(
      await screen.findByText("remoteKeyboard.screenshotError"),
    ).toBeInTheDocument();
    expect(toast.error).toHaveBeenCalledWith("remoteKeyboard.screenshotError");
  });

  it.each([
    "screenshot failed: operation not supported on this platform",
    "client role does not permit this method",
  ])(
    "should show an error without reporting unavailable screenshots: %s",
    async (coreMessage) => {
      const user = userEvent.setup();
      const loggerError = vi.spyOn(logger, "error");
      vi.mocked(CoreAPI.screenshot).mockRejectedValueOnce(
        new CoreApiError(coreMessage, 1),
      );

      render(<RemoteKeyboardModal isOpen close={vi.fn()} />);

      await user.click(
        screen.getByRole("button", {
          name: "remoteKeyboard.screenshotAction",
        }),
      );

      expect(
        await screen.findByText("remoteKeyboard.screenshotError"),
      ).toBeInTheDocument();
      expect(toast.error).toHaveBeenCalledWith(
        "remoteKeyboard.screenshotError",
      );
      expect(loggerError).not.toHaveBeenCalled();
      loggerError.mockRestore();
    },
  );

  it.each([
    [
      "screenshot failed: screenshot timed out after 10s",
      new CoreApiError("screenshot failed: screenshot timed out after 10s", 1),
      "warning",
    ],
    ["unexpected capture errors", new Error("failed"), "error"],
  ])(
    "should report %s with context",
    async (_description, captureError, severity) => {
      const user = userEvent.setup();
      const loggerError = vi
        .spyOn(logger, "error")
        .mockImplementation(() => {});
      vi.mocked(CoreAPI.screenshot).mockRejectedValueOnce(captureError);

      render(<RemoteKeyboardModal isOpen close={vi.fn()} />);

      await user.click(
        screen.getByRole("button", {
          name: "remoteKeyboard.screenshotAction",
        }),
      );

      expect(
        await screen.findByText("remoteKeyboard.screenshotError"),
      ).toBeInTheDocument();
      expect(loggerError).toHaveBeenCalledWith(
        "remoteKeyboard.screenshotError",
        captureError,
        {
          category: "api",
          action: "remoteKeyboard.screenshot",
          severity,
        },
      );
      loggerError.mockRestore();
    },
  );

  it("should trigger light haptics for screenshot capture and clear controls", async () => {
    const user = userEvent.setup();
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);

    render(<RemoteKeyboardModal isOpen close={vi.fn()} />);

    await user.pointer({
      keys: "[TouchA]",
      target: screen.getByRole("button", {
        name: "remoteKeyboard.screenshotAction",
      }),
    });
    await user.pointer({
      keys: "[TouchA]",
      target: await screen.findByRole("button", {
        name: "remoteKeyboard.screenshotClear",
      }),
    });

    expect(Haptics.impact).toHaveBeenCalledTimes(2);
    expect(Haptics.impact).toHaveBeenNthCalledWith(1, {
      style: ImpactStyle.Light,
    });
    expect(Haptics.impact).toHaveBeenNthCalledWith(2, {
      style: ImpactStyle.Light,
    });
  });

  it("should send literal key presses from keyboard mode", async () => {
    const user = userEvent.setup();

    render(<RemoteKeyboardModal isOpen close={vi.fn()} />);

    await user.click(
      screen.getByRole("tab", { name: "remoteKeyboard.keyboardMode" }),
    );
    await user.click(screen.getByRole("button", { name: "q" }));

    await waitFor(() => {
      expect(CoreAPI.inputKeyboard).toHaveBeenCalledWith({ keys: "q" });
    });
  });

  it("should trigger light haptics for mode and keyboard key controls", async () => {
    const user = userEvent.setup();
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);

    render(<RemoteKeyboardModal isOpen close={vi.fn()} />);

    await user.click(
      screen.getByRole("tab", { name: "remoteKeyboard.keyboardMode" }),
    );
    await user.click(screen.getByRole("button", { name: "q" }));

    expect(Haptics.impact).toHaveBeenCalledTimes(2);
    expect(Haptics.impact).toHaveBeenNthCalledWith(1, {
      style: ImpactStyle.Light,
    });
    expect(Haptics.impact).toHaveBeenNthCalledWith(2, {
      style: ImpactStyle.Light,
    });
  });

  it("preserves key case across Shift and ABC layouts", async () => {
    const user = userEvent.setup();
    render(<RemoteKeyboardModal isOpen close={vi.fn()} />);
    await user.click(
      screen.getByRole("tab", { name: "remoteKeyboard.keyboardMode" }),
    );
    await user.click(screen.getByRole("button", { name: "Shift" }));
    expect(screen.queryByRole("button", { name: "q" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Q" }));
    await waitFor(() =>
      expect(CoreAPI.inputKeyboard).toHaveBeenCalledWith({ keys: "Q" }),
    );
    await user.click(screen.getByRole("button", { name: "ABC" }));
    await user.click(screen.getByRole("button", { name: "q" }));
    await waitFor(() =>
      expect(CoreAPI.inputKeyboard).toHaveBeenCalledWith({ keys: "q" }),
    );
  });

  it("should send special key macros from keyboard mode", async () => {
    const user = userEvent.setup();

    render(<RemoteKeyboardModal isOpen close={vi.fn()} />);

    await user.click(
      screen.getByRole("tab", { name: "remoteKeyboard.keyboardMode" }),
    );
    await user.click(screen.getByRole("button", { name: "Enter" }));

    await waitFor(() => {
      expect(CoreAPI.inputKeyboard).toHaveBeenCalledWith({ keys: "{enter}" });
    });
  });

  it("should send function key macros from keyboard mode", async () => {
    const user = userEvent.setup();

    render(<RemoteKeyboardModal isOpen close={vi.fn()} />);

    await user.click(
      screen.getByRole("tab", { name: "remoteKeyboard.keyboardMode" }),
    );
    await user.click(screen.getByRole("button", { name: "Fn" }));
    await user.click(screen.getByRole("button", { name: "F12" }));

    await waitFor(() => {
      expect(CoreAPI.inputKeyboard).toHaveBeenCalledWith({ keys: "{f12}" });
    });
  });

  it("should escape literal brace input from keyboard mode", async () => {
    const user = userEvent.setup();

    render(<RemoteKeyboardModal isOpen close={vi.fn()} />);

    await user.click(
      screen.getByRole("tab", { name: "remoteKeyboard.keyboardMode" }),
    );
    await user.click(screen.getByRole("button", { name: "#+=" }));
    await user.click(screen.getByRole("button", { name: "{" }));

    await waitFor(() => {
      expect(CoreAPI.inputKeyboard).toHaveBeenCalledWith({ keys: "\\{" });
    });
  });

  it("disables sending and capture after disconnect, then restores them on reconnect", async () => {
    const user = userEvent.setup();
    render(<RemoteKeyboardModal isOpen close={vi.fn()} />);
    act(() => useStatusStore.setState({ connected: false }));
    for (const key of [
      "up",
      "left",
      "ok",
      "right",
      "down",
      "menu",
      "screenshotAction",
    ]) {
      const button = screen.getByRole("button", {
        name: `remoteKeyboard.${key}`,
      });
      expect(button).toBeDisabled();
      await user.click(button);
    }
    expect(CoreAPI.inputKeyboard).not.toHaveBeenCalled();
    expect(CoreAPI.screenshot).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
    await user.click(
      screen.getByRole("tab", { name: "remoteKeyboard.keyboardMode" }),
    );
    const keyboard = screen.getByRole("tabpanel", {
      name: "remoteKeyboard.keyboardMode",
    });
    for (const button of within(keyboard).getAllByRole("button")) {
      expect(button).toBeDisabled();
    }
    await user.click(screen.getByRole("button", { name: "q" }));
    expect(CoreAPI.inputKeyboard).not.toHaveBeenCalled();
    act(() => useStatusStore.setState({ connected: true }));
    expect(screen.getByRole("button", { name: "q" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "q" }));
    await waitFor(() =>
      expect(CoreAPI.inputKeyboard).toHaveBeenCalledWith({ keys: "q" }),
    );
    await user.click(
      screen.getByRole("tab", { name: "remoteKeyboard.remoteMode" }),
    );
    expect(
      screen.getByRole("button", { name: "remoteKeyboard.up" }),
    ).toBeEnabled();
    expect(
      screen.getByRole("button", { name: "remoteKeyboard.screenshotAction" }),
    ).toBeEnabled();
  });

  it("keeps captured screenshot export and clear available after disconnect", async () => {
    const user = userEvent.setup();
    render(<RemoteKeyboardModal isOpen close={vi.fn()} />);
    await user.click(
      screen.getByRole("button", { name: "remoteKeyboard.screenshotAction" }),
    );
    await screen.findByAltText("remoteKeyboard.screenshotAlt");
    act(() => useStatusStore.setState({ connected: false }));
    expect(
      screen.getByRole("link", { name: "remoteKeyboard.screenshotDownload" }),
    ).toHaveAttribute("download", "MiSTer.png");
    const clear = screen.getByRole("button", {
      name: "remoteKeyboard.screenshotClear",
    });
    expect(clear).toBeEnabled();
    await user.click(clear);
    expect(
      screen.queryByAltText("remoteKeyboard.screenshotAlt"),
    ).not.toBeInTheDocument();
  });

  it("should preserve keyboard case, focus and one surface through pane/modal transitions", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<RemoteKeyboardModal isOpen close={vi.fn()} />);
    await user.click(
      screen.getByRole("tab", { name: "remoteKeyboard.keyboardMode" }),
    );
    await user.click(screen.getByRole("button", { name: "Shift" }));
    const key = screen.getByRole("button", { name: "Q" });
    key.focus();
    rerender(<RemoteKeyboardModal isOpen docked close={vi.fn()} />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(
      screen.getByRole("region", { name: "remoteKeyboard.title" }),
    ).not.toHaveAttribute("aria-modal");
    expect(screen.getByRole("button", { name: "Q" })).toBe(key);
    expect(key).toHaveFocus();
    rerender(<RemoteKeyboardModal isOpen close={vi.fn()} />);
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Q" })).toBe(key);
    expect(key).toHaveFocus();
    await user.click(key);
    await waitFor(() =>
      expect(CoreAPI.inputKeyboard).toHaveBeenCalledWith({ keys: "Q" }),
    );
  });

  it("should preserve an in-flight capture through presentation changes", async () => {
    const user = userEvent.setup();
    let finish!: (
      value: Awaited<ReturnType<typeof CoreAPI.screenshot>>,
    ) => void;
    vi.mocked(CoreAPI.screenshot).mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const { rerender } = render(<RemoteKeyboardModal isOpen close={vi.fn()} />);
    await user.click(
      screen.getByRole("button", { name: "remoteKeyboard.screenshotAction" }),
    );
    rerender(<RemoteKeyboardModal isOpen docked close={vi.fn()} />);
    expect(
      screen.getByRole("button", { name: "remoteKeyboard.screenshotAction" }),
    ).toHaveAttribute("aria-busy", "true");
    await act(async () => {
      finish({ path: "capture.png", data: "iVBORw0KGgo=", size: 12 });
    });
    rerender(<RemoteKeyboardModal isOpen close={vi.fn()} />);
    expect(
      screen.getByRole("link", { name: "remoteKeyboard.screenshotDownload" }),
    ).toHaveAttribute("download", "capture.png");
    expect(CoreAPI.screenshot).toHaveBeenCalledTimes(1);
  });

  it("should disable controls while cached connected data is reconnecting", async () => {
    const user = userEvent.setup();
    render(<RemoteKeyboardModal isOpen close={vi.fn()} />);
    act(() => {
      useStatusStore.setState({
        connectionState: ConnectionState.RECONNECTING,
      });
    });
    expect(
      screen.getByRole("button", { name: "remoteKeyboard.up" }),
    ).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "remoteKeyboard.screenshotAction" }),
    ).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "remoteKeyboard.up" }));
    expect(CoreAPI.inputKeyboard).not.toHaveBeenCalled();
  });

  it.each(["reconnect", "device"])(
    "should discard queued input on %s and allow fresh input without waiting for old Core",
    async (change) => {
      const user = userEvent.setup();
      useStatusStore.setState({ coreVersion: TAP_CORE_VERSION });
      let finish!: () => void;
      vi.mocked(CoreAPI.inputKeyboard).mockReturnValueOnce(
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
      );
      render(<RemoteKeyboardModal isOpen close={vi.fn()} />);
      await user.click(
        screen.getByRole("button", { name: "remoteKeyboard.up" }),
      );
      await user.click(
        screen.getByRole("button", { name: "remoteKeyboard.down" }),
      );
      expect(CoreAPI.inputKeyboard).toHaveBeenCalledTimes(1);
      await act(async () => {
        if (change === "device")
          await seedActiveDevice({ address: "192.168.1.101" });
        else {
          useStatusStore.setState({
            connectionState: ConnectionState.RECONNECTING,
          });
          useStatusStore.setState({
            connectionState: ConnectionState.CONNECTED,
          });
        }
      });
      await user.click(
        screen.getByRole("button", { name: "remoteKeyboard.left" }),
      );
      await waitFor(() =>
        expect(CoreAPI.inputKeyboard).toHaveBeenCalledTimes(2),
      );
      await act(async () => {
        finish();
      });
      expect(CoreAPI.inputKeyboard).toHaveBeenNthCalledWith(2, {
        keys: "{left}",
      });
      expect(CoreAPI.inputKeyboard).not.toHaveBeenCalledWith({
        keys: "{down}",
      });
    },
  );

  it("should ignore late capture results from a previous Core session", async () => {
    const user = userEvent.setup();
    let finish!: (
      value: Awaited<ReturnType<typeof CoreAPI.screenshot>>,
    ) => void;
    vi.mocked(CoreAPI.screenshot).mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    render(<RemoteKeyboardModal isOpen close={vi.fn()} />);
    await user.click(
      screen.getByRole("button", { name: "remoteKeyboard.screenshotAction" }),
    );
    await act(async () => {
      await seedActiveDevice({ address: "192.168.1.101" });
    });
    await act(async () => {
      finish({ path: "stale.png", data: "iVBORw0KGgo=", size: 12 });
    });
    expect(
      screen.queryByAltText("remoteKeyboard.screenshotAlt"),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "remoteKeyboard.screenshotAction" }),
    ).toBeEnabled();
  });

  it("should disable send/capture when transport is unavailable despite connected status", () => {
    vi.mocked(CoreAPI.isConnected).mockReturnValue(false);
    render(<RemoteKeyboardModal isOpen close={vi.fn()} />);
    expect(
      screen.getByRole("button", { name: "remoteKeyboard.up" }),
    ).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "remoteKeyboard.screenshotAction" }),
    ).toBeDisabled();
  });

  it("should preserve remote feature gating for unsupported Core versions", async () => {
    const user = userEvent.setup();
    useStatusStore.setState({
      coreVersion: "2.9.0",
      coreVersionPending: false,
    });
    render(<RemoteKeyboardModal isOpen close={vi.fn()} />);
    const up = screen.getByRole("button", { name: "remoteKeyboard.up" });
    expect(up).toBeDisabled();
    await user.click(up);
    expect(CoreAPI.inputKeyboard).not.toHaveBeenCalled();
    expect(
      screen.getByRole("button", { name: "remoteKeyboard.screenshotAction" }),
    ).toBeDisabled();
  });

  it("should not send remote actions when disconnected", async () => {
    const user = userEvent.setup();
    useStatusStore.setState({ connected: false });

    render(<RemoteKeyboardModal isOpen close={vi.fn()} />);

    await user.click(
      screen.getByRole("button", { name: "remoteKeyboard.menu" }),
    );

    expect(CoreAPI.inputKeyboard).not.toHaveBeenCalled();
    expect(screen.getByText("remoteKeyboard.disconnected")).toBeInTheDocument();
  });

  describe("held remote input", () => {
    const sentKeys = () =>
      vi
        .mocked(CoreAPI.inputKeyboard)
        .mock.calls.map(([params]) => params.keys);
    const touch = (pointerId: number) => ({
      pointerId,
      pointerType: "touch",
    });

    it("should hold a remote button until it is released", async () => {
      const user = userEvent.setup();
      render(<RemoteKeyboardModal isOpen close={vi.fn()} />);
      const up = screen.getByRole("button", { name: "remoteKeyboard.up" });

      await user.pointer({ keys: "[TouchA>]", target: up });
      await waitFor(() => expect(sentKeys()).toEqual(["{press:up}"]));

      await user.pointer({ keys: "[/TouchA]", target: up });
      await waitFor(() =>
        expect(sentKeys()).toEqual(["{press:up}", "{release:up}"]),
      );
    });

    it("should hold platform action buttons by their key name", async () => {
      const user = userEvent.setup();
      useStatusStore.setState({ corePlatform: "mister" });
      render(<RemoteKeyboardModal isOpen close={vi.fn()} />);

      await user.click(
        screen.getByRole("button", { name: "remoteKeyboard.osd" }),
      );

      await waitFor(() =>
        expect(sentKeys()).toEqual(["{press:f12}", "{release:f12}"]),
      );
    });

    // user-event only lifts touches once every finger is up, so these tests
    // dispatch pointer events with explicit ids to lift one finger at a time.
    it("should hold several remote buttons at once", async () => {
      render(<RemoteKeyboardModal isOpen close={vi.fn()} />);
      const up = screen.getByRole("button", { name: "remoteKeyboard.up" });
      const right = screen.getByRole("button", {
        name: "remoteKeyboard.right",
      });

      fireEvent.pointerDown(up, touch(1));
      fireEvent.pointerDown(right, touch(2));
      fireEvent.pointerUp(up, touch(1));
      await waitFor(() =>
        expect(sentKeys()).toEqual([
          "{press:up}",
          "{press:right}",
          "{release:up}",
        ]),
      );

      fireEvent.pointerUp(right, touch(2));
      await waitFor(() =>
        expect(sentKeys()).toEqual([
          "{press:up}",
          "{press:right}",
          "{release:up}",
          "{release:right}",
        ]),
      );
    });

    it("should keep a button held until its last pointer lifts", async () => {
      render(<RemoteKeyboardModal isOpen close={vi.fn()} />);
      const ok = screen.getByRole("button", { name: "remoteKeyboard.ok" });

      fireEvent.pointerDown(ok, touch(1));
      fireEvent.pointerDown(ok, touch(2));
      fireEvent.pointerUp(ok, touch(1));
      await waitFor(() => expect(sentKeys()).toEqual(["{press:enter}"]));

      fireEvent.pointerUp(ok, touch(2));
      await waitFor(() =>
        expect(sentKeys()).toEqual(["{press:enter}", "{release:enter}"]),
      );
    });

    it("should show a held button as pressed", async () => {
      render(<RemoteKeyboardModal isOpen close={vi.fn()} />);
      const down = screen.getByRole("button", { name: "remoteKeyboard.down" });

      fireEvent.pointerDown(down, touch(1));
      expect(down).toHaveAttribute("data-pressed", "true");

      fireEvent.pointerUp(down, touch(1));
      expect(down).toHaveAttribute("data-pressed", "false");
      await waitFor(() =>
        expect(sentKeys()).toEqual(["{press:down}", "{release:down}"]),
      );
    });

    it("should not release a button before Core has pressed it", async () => {
      const user = userEvent.setup();
      let finishPress = () => {};
      vi.mocked(CoreAPI.inputKeyboard).mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finishPress = resolve;
          }),
      );
      render(<RemoteKeyboardModal isOpen close={vi.fn()} />);
      const down = screen.getByRole("button", { name: "remoteKeyboard.down" });

      await user.pointer({ keys: "[TouchA>]", target: down });
      await user.pointer({ keys: "[/TouchA]", target: down });
      expect(sentKeys()).toEqual(["{press:down}"]);

      finishPress();
      await waitFor(() =>
        expect(sentKeys()).toEqual(["{press:down}", "{release:down}"]),
      );
    });

    it("should keep a quick press down for Core's tap duration", async () => {
      vi.useFakeTimers();
      try {
        render(<RemoteKeyboardModal isOpen close={vi.fn()} />);
        const up = screen.getByRole("button", { name: "remoteKeyboard.up" });

        fireEvent.pointerDown(up, touch(1));
        await act(async () => {
          await vi.advanceTimersByTimeAsync(0);
        });
        expect(sentKeys()).toEqual(["{press:up}"]);
        fireEvent.pointerUp(up, touch(1));
        await act(async () => {
          await vi.advanceTimersByTimeAsync(20);
        });
        expect(sentKeys()).toEqual(["{press:up}"]);

        await act(async () => {
          await vi.advanceTimersByTimeAsync(40);
        });
        expect(sentKeys()).toEqual(["{press:up}", "{release:up}"]);
      } finally {
        vi.useRealTimers();
      }
    });

    it("should fall back to taps when the platform cannot hold input", async () => {
      const user = userEvent.setup();
      vi.mocked(CoreAPI.inputKeyboard).mockRejectedValueOnce(
        new CoreApiError(
          "persistent keyboard input requires a supported WebSocket session",
          1,
        ),
      );
      render(<RemoteKeyboardModal isOpen close={vi.fn()} />);
      const up = screen.getByRole("button", { name: "remoteKeyboard.up" });

      await user.pointer({ keys: "[TouchA>]", target: up });
      await waitFor(() => expect(sentKeys()).toEqual(["{press:up}", "{up}"]));
      await user.pointer({ keys: "[/TouchA]", target: up });

      await user.pointer({ keys: "[TouchA>][/TouchA]", target: up });
      await waitFor(() =>
        expect(sentKeys()).toEqual(["{press:up}", "{up}", "{up}"]),
      );
      expect(toast.error).not.toHaveBeenCalled();
      expect(
        screen.queryByText("remoteKeyboard.sendError"),
      ).not.toBeInTheDocument();
    });

    it("should try holding again after reconnecting to a Core", async () => {
      const user = userEvent.setup();
      vi.mocked(CoreAPI.inputKeyboard).mockRejectedValueOnce(
        new CoreApiError(
          "persistent keyboard input requires a supported WebSocket session",
          1,
        ),
      );
      render(<RemoteKeyboardModal isOpen close={vi.fn()} />);
      const up = screen.getByRole("button", { name: "remoteKeyboard.up" });

      await user.pointer({ keys: "[TouchA>][/TouchA]", target: up });
      await waitFor(() => expect(sentKeys()).toEqual(["{press:up}", "{up}"]));

      await act(async () => {
        await seedActiveDevice({ address: "192.168.1.101" });
      });
      await user.pointer({ keys: "[TouchA>][/TouchA]", target: up });

      await waitFor(() =>
        expect(sentKeys()).toEqual([
          "{press:up}",
          "{up}",
          "{press:up}",
          "{release:up}",
        ]),
      );
    });

    it("should forget held buttons when Core rejects a press", async () => {
      const user = userEvent.setup();
      vi.mocked(CoreAPI.inputKeyboard).mockRejectedValueOnce(
        new CoreApiError("keyboard press failed", 1),
      );
      render(<RemoteKeyboardModal isOpen close={vi.fn()} />);
      const up = screen.getByRole("button", { name: "remoteKeyboard.up" });

      await user.pointer({ keys: "[TouchA>]", target: up });
      expect(
        await screen.findByText("remoteKeyboard.sendError"),
      ).toBeInTheDocument();
      expect(toast.error).toHaveBeenCalledWith("remoteKeyboard.sendError");

      await user.pointer({ keys: "[/TouchA]", target: up });
      expect(sentKeys()).toEqual(["{press:up}"]);
    });

    it("should not send presses queued behind one Core rejected", async () => {
      let rejectPress = (_error: unknown) => {};
      vi.mocked(CoreAPI.inputKeyboard).mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, reject) => {
            rejectPress = reject;
          }),
      );
      render(<RemoteKeyboardModal isOpen close={vi.fn()} />);
      const up = screen.getByRole("button", { name: "remoteKeyboard.up" });
      const right = screen.getByRole("button", {
        name: "remoteKeyboard.right",
      });

      fireEvent.pointerDown(up, touch(1));
      fireEvent.pointerDown(right, touch(2));
      await waitFor(() => expect(sentKeys()).toEqual(["{press:up}"]));
      await act(async () => {
        rejectPress(new CoreApiError("keyboard press failed", 1));
      });
      expect(
        await screen.findByText("remoteKeyboard.sendError"),
      ).toBeInTheDocument();

      fireEvent.pointerUp(right, touch(2));
      fireEvent.pointerUp(up, touch(1));
      fireEvent.pointerDown(up, touch(3));
      fireEvent.pointerUp(up, touch(3));
      await waitFor(() =>
        expect(sentKeys()).toEqual([
          "{press:up}",
          "{press:up}",
          "{release:up}",
        ]),
      );
    });

    it("should still release a held button after its press times out", async () => {
      vi.mocked(CoreAPI.inputKeyboard).mockRejectedValueOnce(
        new Error("Request timeout"),
      );
      render(<RemoteKeyboardModal isOpen close={vi.fn()} />);
      const down = screen.getByRole("button", { name: "remoteKeyboard.down" });

      fireEvent.pointerDown(down, touch(1));
      expect(
        await screen.findByText("remoteKeyboard.sendError"),
      ).toBeInTheDocument();
      expect(down).toHaveAttribute("data-pressed", "true");

      fireEvent.pointerUp(down, touch(1));
      await waitFor(() =>
        expect(sentKeys()).toEqual(["{press:down}", "{release:down}"]),
      );
    });

    it("should tap from the keyboard after a touch that moved off its click", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const user = userEvent.setup({
        advanceTimers: vi.advanceTimersByTime,
      });
      try {
        render(<RemoteKeyboardModal isOpen close={vi.fn()} />);
        const left = screen.getByRole("button", {
          name: "remoteKeyboard.left",
        });

        fireEvent.touchStart(left, { touches: [{ clientX: 0, clientY: 0 }] });
        fireEvent.pointerDown(left, touch(1));
        fireEvent.touchMove(left, { touches: [{ clientX: 40, clientY: 0 }] });
        fireEvent.pointerUp(left, touch(1));
        fireEvent.touchEnd(left);
        fireEvent.click(left, { detail: 1 });
        await waitFor(() =>
          expect(sentKeys()).toEqual(["{press:left}", "{release:left}"]),
        );

        // The tactile press drops clicks for a moment after a moved touch.
        await act(async () => {
          await vi.advanceTimersByTimeAsync(100);
        });
        left.focus();
        await user.keyboard("{Enter}");
        await waitFor(() =>
          expect(sentKeys()).toEqual([
            "{press:left}",
            "{release:left}",
            "{left}",
          ]),
        );
      } finally {
        vi.useRealTimers();
      }
    });

    it("should ignore the click a held pointer press produces", async () => {
      const user = userEvent.setup();
      render(<RemoteKeyboardModal isOpen close={vi.fn()} />);

      await user.click(
        screen.getByRole("button", { name: "remoteKeyboard.right" }),
      );

      await waitFor(() =>
        expect(sentKeys()).toEqual(["{press:right}", "{release:right}"]),
      );
    });

    it("should forget held buttons without releasing them when the connection drops", async () => {
      render(<RemoteKeyboardModal isOpen close={vi.fn()} />);
      const up = screen.getByRole("button", { name: "remoteKeyboard.up" });

      fireEvent.pointerDown(up, touch(1));
      await waitFor(() => expect(sentKeys()).toEqual(["{press:up}"]));
      act(() => {
        useStatusStore.setState({
          connectionState: ConnectionState.RECONNECTING,
        });
      });
      act(() => {
        useStatusStore.setState({
          connectionState: ConnectionState.CONNECTED,
        });
      });
      fireEvent.pointerUp(up, touch(1));
      expect(up).toHaveAttribute("data-pressed", "false");

      fireEvent.pointerDown(up, touch(2));
      fireEvent.pointerUp(up, touch(2));
      await waitFor(() =>
        expect(sentKeys()).toEqual([
          "{press:up}",
          "{press:up}",
          "{release:up}",
        ]),
      );
    });

    it("should release held buttons when the modal closes", async () => {
      const user = userEvent.setup();
      const close = vi.fn();
      const { rerender } = render(<RemoteKeyboardModal isOpen close={close} />);
      const up = screen.getByRole("button", { name: "remoteKeyboard.up" });

      await user.pointer({ keys: "[TouchA>]", target: up });
      rerender(<RemoteKeyboardModal isOpen={false} close={close} />);

      await waitFor(() =>
        expect(sentKeys()).toEqual(["{press:up}", "{release:up}"]),
      );
    });

    it("should release held buttons when the docked remote unmounts", async () => {
      const { unmount } = render(
        <RemoteKeyboardModal isOpen={false} docked close={vi.fn()} />,
      );
      const left = screen.getByRole("button", { name: "remoteKeyboard.left" });

      fireEvent.pointerDown(left, touch(1));
      await waitFor(() => expect(sentKeys()).toEqual(["{press:left}"]));
      unmount();

      await waitFor(() =>
        expect(sentKeys()).toEqual(["{press:left}", "{release:left}"]),
      );
    });

    it("should release held buttons when the page is hidden", async () => {
      const visibility = vi
        .spyOn(document, "visibilityState", "get")
        .mockReturnValue("hidden");
      try {
        render(<RemoteKeyboardModal isOpen close={vi.fn()} />);
        const right = screen.getByRole("button", {
          name: "remoteKeyboard.right",
        });

        fireEvent.pointerDown(right, touch(1));
        await waitFor(() => expect(sentKeys()).toEqual(["{press:right}"]));
        act(() => {
          document.dispatchEvent(new Event("visibilitychange"));
        });

        await waitFor(() =>
          expect(sentKeys()).toEqual(["{press:right}", "{release:right}"]),
        );
      } finally {
        visibility.mockRestore();
      }
    });

    it("should release held buttons when switching to the keyboard tab", async () => {
      const user = userEvent.setup();
      render(<RemoteKeyboardModal isOpen close={vi.fn()} />);
      const down = screen.getByRole("button", { name: "remoteKeyboard.down" });

      fireEvent.pointerDown(down, touch(1));
      await waitFor(() => expect(sentKeys()).toEqual(["{press:down}"]));
      await user.click(
        screen.getByRole("tab", { name: "remoteKeyboard.keyboardMode" }),
      );

      await waitFor(() =>
        expect(sentKeys()).toEqual(["{press:down}", "{release:down}"]),
      );
    });

    it("should release a held button when its pointer capture is lost", async () => {
      const user = userEvent.setup();
      render(<RemoteKeyboardModal isOpen close={vi.fn()} />);
      const left = screen.getByRole("button", { name: "remoteKeyboard.left" });

      await user.pointer({ keys: "[MouseLeft>]", target: left });
      await waitFor(() => expect(sentKeys()).toEqual(["{press:left}"]));
      fireEvent.lostPointerCapture(left, { pointerId: 1 });

      await waitFor(() =>
        expect(sentKeys()).toEqual(["{press:left}", "{release:left}"]),
      );
    });

    it("should tap when a remote button is activated without a pointer", async () => {
      const user = userEvent.setup();
      render(<RemoteKeyboardModal isOpen close={vi.fn()} />);

      screen.getByRole("button", { name: "remoteKeyboard.back" }).focus();
      await user.keyboard("{Enter}");

      await waitFor(() => expect(sentKeys()).toEqual(["{esc}"]));
    });

    it("should keep tapping remote buttons on Cores before 2.17.0", async () => {
      const user = userEvent.setup();
      useStatusStore.setState({ coreVersion: TAP_CORE_VERSION });
      render(<RemoteKeyboardModal isOpen close={vi.fn()} />);

      await user.click(
        screen.getByRole("button", { name: "remoteKeyboard.up" }),
      );

      await waitFor(() => expect(sentKeys()).toEqual(["{up}"]));
    });
  });
});
