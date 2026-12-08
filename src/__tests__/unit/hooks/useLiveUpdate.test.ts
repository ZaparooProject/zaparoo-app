import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, waitFor } from "../../../test-utils";
import { Capacitor } from "@capacitor/core";
import { App } from "@capacitor/app";
import { LiveUpdate } from "@capawesome/capacitor-live-update";
import {
  LIVE_UPDATE_RESUME_INTERVAL_MS,
  useLiveUpdate,
} from "@/hooks/useLiveUpdate";
import {
  checkForLiveUpdate,
  recordRolledBackBundle,
  stopCloudAutoUpdate,
} from "@/lib/liveUpdate";

vi.mock("@/lib/logger", () => ({
  logger: {
    error: vi.fn(),
    log: vi.fn(),
    debug: vi.fn(),
    warn: vi.fn(),
  },
}));

vi.mock("@/lib/capacitorBridge", () => ({
  isNativePluginAvailable: vi.fn(() => true),
}));

vi.mock("@/lib/liveUpdate", () => ({
  checkForLiveUpdate: vi.fn(),
  recordRolledBackBundle: vi.fn(),
  stopCloudAutoUpdate: vi.fn(),
}));

const readyResult = {
  previousBundleId: null,
  currentBundleId: null,
  rollback: false,
};

describe("useLiveUpdate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    vi.mocked(LiveUpdate.ready).mockResolvedValue(readyResult);
    vi.mocked(checkForLiveUpdate).mockResolvedValue(null);
    vi.mocked(stopCloudAutoUpdate).mockResolvedValue(undefined);
    vi.mocked(recordRolledBackBundle).mockResolvedValue(undefined);
    vi.mocked(App.addListener).mockReturnValue({
      remove: vi.fn(),
    } as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("should mark the app ready but not check when sync is disabled for the build", async () => {
    vi.stubEnv("VITE_DISABLE_LIVE_UPDATE_SYNC", "true");

    renderHook(() => useLiveUpdate(true));

    await waitFor(() => {
      expect(LiveUpdate.ready).toHaveBeenCalledTimes(1);
    });
    await Promise.resolve();
    expect(stopCloudAutoUpdate).not.toHaveBeenCalled();
    expect(checkForLiveUpdate).not.toHaveBeenCalled();
  });

  it("should wait until the app is ready", async () => {
    const { rerender } = renderHook(({ appReady }) => useLiveUpdate(appReady), {
      initialProps: { appReady: false },
    });

    expect(LiveUpdate.ready).not.toHaveBeenCalled();
    expect(checkForLiveUpdate).not.toHaveBeenCalled();

    rerender({ appReady: true });

    await waitFor(() => {
      expect(LiveUpdate.ready).toHaveBeenCalledTimes(1);
      expect(checkForLiveUpdate).toHaveBeenCalledTimes(1);
    });
  });

  it("should skip execution on non-native platform", async () => {
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(false);

    renderHook(() => useLiveUpdate(true));

    await waitFor(() => {
      expect(LiveUpdate.ready).not.toHaveBeenCalled();
      expect(checkForLiveUpdate).not.toHaveBeenCalled();
    });
  });

  it("should mark ready, stop Cloud updates, then check", async () => {
    const { logger } = await import("@/lib/logger");
    const order: string[] = [];
    vi.mocked(LiveUpdate.ready).mockImplementation(async () => {
      order.push("ready");
      return readyResult;
    });
    vi.mocked(stopCloudAutoUpdate).mockImplementation(async () => {
      order.push("stopCloud");
    });
    vi.mocked(checkForLiveUpdate).mockImplementation(async () => {
      order.push("check");
      return null;
    });

    renderHook(() => useLiveUpdate(true));

    await waitFor(() => {
      expect(order).toEqual(["ready", "stopCloud", "check"]);
    });
    expect(logger.debug).toHaveBeenCalledWith(
      "LiveUpdate: App marked as ready",
    );
  });

  it("should record a rolled back bundle", async () => {
    vi.mocked(LiveUpdate.ready).mockResolvedValue({
      previousBundleId: "bad-bundle",
      currentBundleId: null,
      rollback: true,
    });

    renderHook(() => useLiveUpdate(true));

    await waitFor(() => {
      expect(recordRolledBackBundle).toHaveBeenCalledWith("bad-bundle");
    });
  });

  it("should log when new bundle is available", async () => {
    const { logger } = await import("@/lib/logger");
    vi.mocked(checkForLiveUpdate).mockResolvedValue("bundle-v2.0.0");

    renderHook(() => useLiveUpdate(true));

    await waitFor(() => {
      expect(logger.log).toHaveBeenCalledWith(
        "LiveUpdate: New bundle available (bundle-v2.0.0), will apply on next restart",
      );
    });
  });

  it("should handle ready() failure gracefully", async () => {
    const { logger } = await import("@/lib/logger");
    const readyError = new Error("Ready failed");
    vi.mocked(LiveUpdate.ready).mockRejectedValue(readyError);

    renderHook(() => useLiveUpdate(true));

    await waitFor(() => {
      expect(logger.warn).toHaveBeenCalledWith(
        "LiveUpdate: Failed to initialize",
        readyError,
      );
    });
    expect(checkForLiveUpdate).not.toHaveBeenCalled();
  });

  it("should report a failed check as a warning", async () => {
    const { logger } = await import("@/lib/logger");
    const checkError = new Error("Check failed");
    vi.mocked(checkForLiveUpdate).mockRejectedValue(checkError);

    renderHook(() => useLiveUpdate(true));

    await waitFor(() => {
      expect(logger.error).toHaveBeenCalledWith(
        "LiveUpdate: Update check failed",
        checkError,
        {
          category: "lifecycle",
          action: "liveUpdateCheck",
          severity: "warning",
        },
      );
    });
  });

  it("should check again on resume only after the interval", async () => {
    let now = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);

    renderHook(() => useLiveUpdate(true));

    await waitFor(() => {
      expect(App.addListener).toHaveBeenCalledWith(
        "resume",
        expect.any(Function),
      );
    });
    const onResume = vi.mocked(App.addListener).mock
      .calls[0]?.[1] as () => void;
    expect(checkForLiveUpdate).toHaveBeenCalledTimes(1);

    now += LIVE_UPDATE_RESUME_INTERVAL_MS - 1;
    onResume();
    expect(checkForLiveUpdate).toHaveBeenCalledTimes(1);

    now += 1;
    onResume();
    await waitFor(() => {
      expect(checkForLiveUpdate).toHaveBeenCalledTimes(2);
    });
  });

  it("should remove the resume listener on unmount", async () => {
    const remove = vi.fn();
    vi.mocked(App.addListener).mockReturnValue({ remove } as never);

    const { unmount } = renderHook(() => useLiveUpdate(true));

    await waitFor(() => {
      expect(App.addListener).toHaveBeenCalled();
    });
    await Promise.resolve();
    unmount();
    expect(remove).toHaveBeenCalled();
  });

  it("should only run once even with multiple renders", async () => {
    const { rerender } = renderHook(() => useLiveUpdate(true));

    await waitFor(() => {
      expect(checkForLiveUpdate).toHaveBeenCalledTimes(1);
    });

    rerender();
    rerender();
    rerender();

    expect(LiveUpdate.ready).toHaveBeenCalledTimes(1);
    expect(checkForLiveUpdate).toHaveBeenCalledTimes(1);
  });
});
