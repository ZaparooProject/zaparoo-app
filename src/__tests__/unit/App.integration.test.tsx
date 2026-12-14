import { act, render, screen, waitFor } from "../../test-utils";
import { vi, beforeEach, afterEach, describe, it, expect } from "vitest";
import { Capacitor } from "@capacitor/core";
import { LiveUpdate } from "@capawesome/capacitor-live-update";
import App from "@/App";
import { PAGE_SCROLL_RESTORATION_SELECTOR } from "@/components/PageFrame";
import { isNativePluginAvailable } from "@/lib/capacitorBridge";
import { checkForLiveUpdate } from "@/lib/liveUpdate";
import { logger } from "@/lib/logger";
import { useTheme } from "@/components/theme-provider";

const {
  mockUseDeepLinks,
  mockUseRunQueueProcessor,
  mockUseWriteQueueProcessor,
  mockPreferencesState,
  mockRouterOptions,
} = vi.hoisted(() => ({
  mockUseDeepLinks: vi.fn(),
  mockUseRunQueueProcessor: vi.fn(() => ({
    pendingConfirm: null,
    confirmRun: vi.fn(),
    cancelConfirm: vi.fn(),
  })),
  mockUseWriteQueueProcessor: vi.fn(() => ({
    nfcWriter: {
      write: vi.fn(),
      retry: vi.fn(),
      end: vi.fn(),
      writing: false,
      result: null,
      status: null,
      verifyError: null,
      getVerifyError: vi.fn(() => null),
    },
    reset: vi.fn(),
  })),
  mockRouterOptions: {
    current: null as Record<string, unknown> | null,
  },
  mockPreferencesState: {
    _hasHydrated: true,
    _preferencesHydrationSucceeded: true,
    _preferencesHydrationTimedOut: false,
    _proAccessHydrated: true,
    _nfcAvailabilityHydrated: true,
    _cameraAvailabilityHydrated: true,
    _accelerometerAvailabilityHydrated: true,
    showFilenames: false,
    shakeEnabled: false,
    launcherAccess: false,
    whatsNewInitialized: true,
    lastWhatsNewRuntimeKey: "native:1.0.0+1",
    seenWhatsNewAnnouncementIds: [],
    initializeWhatsNew: vi.fn(),
    setLastWhatsNewRuntimeKey: vi.fn(),
    markWhatsNewSeen: vi.fn(),
  },
}));

// Mock window.location for i18n
Object.defineProperty(window, "location", {
  value: {
    hostname: "localhost",
    search: "",
    hash: "",
    pathname: "/",
  },
  writable: true,
  configurable: true,
});

vi.mock("@/components/theme-provider", () => ({
  useTheme: vi.fn(() => ({
    theme: "system",
    resolvedTheme: "dark",
    setTheme: vi.fn(),
  })),
}));

// Mock all the hooks and dependencies
vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    createRouter: vi.fn((options: Record<string, unknown>) => {
      mockRouterOptions.current = options;
      return {
        subscribe: vi.fn(),
        navigate: vi.fn(),
      };
    }),
    RouterProvider: ({ children }: { children: React.ReactNode }) => (
      <div data-testid="router">{children}</div>
    ),
  };
});

vi.mock("@/lib/liveUpdate", () => ({
  checkForLiveUpdate: vi.fn(),
  recordRolledBackBundle: vi.fn(),
  stopCloudAutoUpdate: vi.fn(),
}));

vi.mock("react-hot-toast", () => ({
  default: {
    dismiss: vi.fn(),
    success: vi.fn(),
  },
  Toaster: () => <div data-testid="toaster" />,
  useToasterStore: () => ({ toasts: [] }),
}));

vi.mock("@capacitor/core", () => ({
  Capacitor: {
    isNativePlatform: vi.fn(() => false),
    getPlatform: vi.fn(() => "web"),
    isPluginAvailable: vi.fn(() => true),
  },
  registerPlugin: vi.fn(),
  SystemBars: {
    setStyle: vi.fn(() => Promise.resolve()),
  },
  SystemBarsStyle: {
    Dark: "DARK",
    Light: "LIGHT",
  },
}));

vi.mock("@uidotdev/usehooks", () => ({
  usePrevious: vi.fn(() => undefined),
  useMediaQuery: vi.fn(() => false),
}));

vi.mock("@/lib/capacitorBridge", () => ({
  isNativePluginAvailable: vi.fn(() => true),
  isPluginAvailable: vi.fn(() => true),
}));

vi.mock("react-i18next", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-i18next")>();
  return {
    ...actual,
    useTranslation: () => ({
      t: (key: string) => key,
      i18n: { changeLanguage: vi.fn() },
    }),
  };
});

vi.mock("@capacitor-firebase/authentication", () => ({
  FirebaseAuthentication: {
    addListener: vi.fn(() => Promise.resolve({ remove: vi.fn() })),
    getIdToken: vi.fn(() => Promise.resolve({ token: "mock-token" })),
  },
}));

vi.mock("@/lib/store", () => {
  const mockState = {
    connectionState: "CONNECTED",
    gamesIndex: { exists: true, indexing: false },
    mediaActiveUpdate: null,
    runQueue: null,
    setRunQueue: vi.fn(),
    writeQueue: null,
    setWriteQueue: vi.fn(),
    setLastToken: vi.fn(),
    setProPurchaseModalOpen: vi.fn(),
    connected: true,
    playing: { mediaName: "", systemId: "", mediaPath: "" },
    safeInsets: { top: "0px", bottom: "0px", left: "0px", right: "0px" },
    inboxMessages: [],
    inboxModalOpen: false,
    setInboxModalOpen: vi.fn(),
    removeInboxMessage: vi.fn(),
    setInboxMessages: vi.fn(),
    coreVersion: null,
    coreVersionPending: false,
  };

  const useStatusStore: any = vi.fn((selector) => {
    if (typeof selector === "function") {
      return selector(mockState);
    }
    return mockState;
  });

  // Add getState method for direct access
  useStatusStore.getState = () => mockState;

  return {
    useStatusStore,
  };
});

vi.mock("@/lib/coreApi", () => ({
  coreApi: {
    addListener: vi.fn(() => ({ remove: vi.fn() })),
  },
}));

vi.mock("@/components/ConnectionProvider", () => ({
  ConnectionProvider: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="connection-provider">{children}</div>
  ),
  useConnection: () => ({
    activeConnection: null,
    isConnected: true,
    hasData: false,
    showReconnecting: false,
    openPairingModal: () => {},
  }),
}));

vi.mock("@/lib/deepLinks", () => ({
  useDeepLinks: mockUseDeepLinks,
  default: () => <div data-testid="deep-links" />,
}));

vi.mock("@/components/MediaFinishedToast", () => ({
  MediaFinishedToast: () => <div data-testid="media-finished-toast" />,
}));

vi.mock("@/components/InboxModal", () => ({
  InboxModal: () => <div data-testid="inbox-modal" />,
}));

vi.mock("@/components/RequirementsModal", () => ({
  RequirementsModal: () => null,
}));

vi.mock("@/components/AppBadgeManager", () => ({
  AppBadgeManager: () => <div data-testid="app-badge-manager" />,
}));

vi.mock("@/components/localPlayback/LocalMediaViewer", () => ({
  LocalMediaViewer: () => null,
}));

vi.mock("@/components/home/StagedTokenModal", () => ({
  StagedTokenModal: () => <div data-testid="staged-token-modal" />,
}));

vi.mock("@/components/SlideModalProvider", () => ({
  SlideModalProvider: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="slide-modal-provider">{children}</div>
  ),
}));

vi.mock("@capacitor/status-bar", () => ({
  StatusBar: {
    show: vi.fn(() => Promise.resolve()),
    setStyle: vi.fn(() => Promise.resolve()),
  },
  Style: {
    Dark: "DARK",
    Light: "LIGHT",
  },
}));

vi.mock("@/lib/preferencesStore", () => {
  const usePreferencesStore: any = vi.fn((selector) => {
    if (typeof selector === "function") {
      return selector(mockPreferencesState);
    }
    return mockPreferencesState;
  });

  return { usePreferencesStore };
});

vi.mock("@/components/A11yAnnouncer", () => ({
  A11yAnnouncerProvider: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="a11y-provider">{children}</div>
  ),
  useAnnouncer: () => ({ announce: vi.fn() }),
}));

vi.mock("@/hooks/useProAccessCheck", () => ({ useProAccessCheck: vi.fn() }));
vi.mock("@/hooks/useNfcAvailabilityCheck", () => ({
  useNfcAvailabilityCheck: vi.fn(),
}));
vi.mock("@/hooks/useCameraAvailabilityCheck", () => ({
  useCameraAvailabilityCheck: vi.fn(),
}));
vi.mock("@/hooks/useAccelerometerAvailabilityCheck", () => ({
  useAccelerometerAvailabilityCheck: vi.fn(),
}));
vi.mock("@/hooks/useRunQueueProcessor", () => ({
  useRunQueueProcessor: mockUseRunQueueProcessor,
}));
vi.mock("@/hooks/useWriteQueueProcessor", () => ({
  useWriteQueueProcessor: mockUseWriteQueueProcessor,
}));
vi.mock("@/hooks/useShakeDetection", () => ({ useShakeDetection: vi.fn() }));
vi.mock("@/lib/logger", () => ({
  initDeviceInfo: vi.fn(),
  logger: { warn: vi.fn(), debug: vi.fn(), log: vi.fn(), error: vi.fn() },
}));
vi.mock("@/lib/purchasesSetup", () => ({ purchasesReady: Promise.resolve() }));

describe("App Integration", () => {
  beforeEach(() => {
    vi.mocked(useTheme).mockReturnValue({
      theme: "system",
      resolvedTheme: "dark",
      setTheme: vi.fn(),
      colorScheme: "zaparoo",
      setColorScheme: vi.fn(),
    });
    vi.useRealTimers();
    vi.clearAllMocks();
    Object.assign(mockPreferencesState, {
      _hasHydrated: true,
      _preferencesHydrationSucceeded: true,
      _preferencesHydrationTimedOut: false,
      _proAccessHydrated: true,
      _nfcAvailabilityHydrated: true,
      _cameraAvailabilityHydrated: true,
      _accelerometerAvailabilityHydrated: true,
      showFilenames: false,
      shakeEnabled: false,
      launcherAccess: false,
    });
    vi.mocked(isNativePluginAvailable).mockReturnValue(true);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("should reset page scroll containers on forward navigation", () => {
    expect(mockRouterOptions.current).toMatchObject({
      scrollRestoration: true,
      scrollToTopSelectors: [PAGE_SCROLL_RESTORATION_SELECTOR],
    });
  });

  it("should render App component with all providers", () => {
    render(<App />);

    // Verify the SlideModalProvider is rendered (may have multiple from test-utils wrapper)
    const slideModalProviders = screen.getAllByTestId("slide-modal-provider");
    expect(slideModalProviders.length).toBeGreaterThan(0);

    // Verify RouterProvider is rendered
    expect(screen.getByTestId("router")).toBeInTheDocument();

    // Verify Toaster is rendered
    expect(screen.getByTestId("toaster")).toBeInTheDocument();

    // Verify ConnectionProvider is rendered
    expect(screen.getByTestId("connection-provider")).toBeInTheDocument();
    expect(mockUseDeepLinks).toHaveBeenCalled();
    expect(screen.getByTestId("staged-token-modal")).toBeInTheDocument();
  });

  it("should have ConnectionProvider wrapping app content", () => {
    render(<App />);

    // Verify ConnectionProvider is rendered
    expect(screen.getByTestId("connection-provider")).toBeInTheDocument();
  });

  it("should initialize deep links before hydration completes", () => {
    mockPreferencesState._hasHydrated = false;

    const { container } = render(<App />);

    expect(mockUseDeepLinks).toHaveBeenCalled();
    expect(mockUseRunQueueProcessor).not.toHaveBeenCalled();
    expect(mockUseWriteQueueProcessor).not.toHaveBeenCalled();
    expect(container.textContent).toBe("");
  });

  it("should mark a native live update ready only after startup hydration", async () => {
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    vi.mocked(LiveUpdate.ready).mockResolvedValue({
      previousBundleId: null,
      currentBundleId: null,
      rollback: false,
    });
    mockPreferencesState._hasHydrated = false;

    const { rerender } = render(<App />);

    expect(LiveUpdate.ready).not.toHaveBeenCalled();
    expect(checkForLiveUpdate).not.toHaveBeenCalled();

    mockPreferencesState._hasHydrated = true;
    rerender(<App />);

    await waitFor(() => {
      expect(LiveUpdate.ready).toHaveBeenCalledTimes(1);
      expect(checkForLiveUpdate).toHaveBeenCalledTimes(1);
    });
  });

  it("should render degraded preferences without accepting the live update", () => {
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    mockPreferencesState._preferencesHydrationSucceeded = false;

    render(<App />);

    expect(screen.getByTestId("router")).toBeInTheDocument();
    expect(LiveUpdate.ready).not.toHaveBeenCalled();
    expect(checkForLiveUpdate).not.toHaveBeenCalled();
  });

  it("should accept the live update when preference reads only timed out", async () => {
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    vi.mocked(LiveUpdate.ready).mockResolvedValue({
      previousBundleId: null,
      currentBundleId: null,
      rollback: false,
    });
    mockPreferencesState._preferencesHydrationSucceeded = false;
    mockPreferencesState._preferencesHydrationTimedOut = true;

    render(<App />);

    expect(screen.getByTestId("router")).toBeInTheDocument();
    await waitFor(() => {
      expect(LiveUpdate.ready).toHaveBeenCalledTimes(1);
    });
  });

  it("should continue startup when a capability probe never settles", async () => {
    vi.useFakeTimers();
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    vi.mocked(LiveUpdate.ready).mockResolvedValue({
      previousBundleId: null,
      currentBundleId: null,
      rollback: false,
    });
    mockPreferencesState._nfcAvailabilityHydrated = false;

    render(<App />);

    expect(screen.queryByTestId("router")).not.toBeInTheDocument();
    expect(LiveUpdate.ready).not.toHaveBeenCalled();

    // A slow probe must not push ready() toward the plugin's readyTimeout.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_999);
    });
    expect(LiveUpdate.ready).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(LiveUpdate.ready).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("router")).not.toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000);
    });

    expect(screen.getByTestId("router")).toBeInTheDocument();
    expect(LiveUpdate.ready).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith(
      "Startup capability hydration timed out",
      {
        category: "lifecycle",
        action: "hydrateStartupCapabilities",
        severity: "info",
        elapsedMs: 6_000,
        unresolvedGates: ["nfc"],
      },
    );
  });

  it("should skip StatusBar setup when native plugin is unavailable", async () => {
    const { Capacitor } = await import("@capacitor/core");
    const { StatusBar } = await import("@capacitor/status-bar");

    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    vi.mocked(isNativePluginAvailable).mockImplementation(
      (pluginName: string) => pluginName !== "StatusBar",
    );

    render(<App />);

    expect(StatusBar.show).not.toHaveBeenCalled();
    expect(StatusBar.setStyle).not.toHaveBeenCalled();
  });

  it("should keep system bar icons light when SystemBars is available", async () => {
    const { Capacitor, SystemBars } = await import("@capacitor/core");

    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);

    render(<App />);

    expect(SystemBars.setStyle).toHaveBeenCalledWith({ style: "DARK" });
  });

  it("should update both native bar APIs when appearance changes", async () => {
    const { SystemBars } = await import("@capacitor/core");
    const { StatusBar } = await import("@capacitor/status-bar");
    const { rerender } = render(<App />);
    vi.mocked(useTheme).mockReturnValue({
      theme: "light",
      resolvedTheme: "light",
      setTheme: vi.fn(),
      colorScheme: "zaparoo",
      setColorScheme: vi.fn(),
    });
    rerender(<App />);
    await waitFor(() => {
      expect(SystemBars.setStyle).toHaveBeenLastCalledWith({ style: "LIGHT" });
      expect(StatusBar.setStyle).toHaveBeenLastCalledWith({ style: "LIGHT" });
    });
  });

  it("should skip SystemBars setup when native plugin is unavailable", async () => {
    const { Capacitor, SystemBars } = await import("@capacitor/core");

    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    vi.mocked(isNativePluginAvailable).mockImplementation(
      (pluginName: string) => pluginName !== "SystemBars",
    );

    render(<App />);

    expect(SystemBars.setStyle).not.toHaveBeenCalled();
  });

  it("should log non-critical StatusBar setup failures", async () => {
    const { Capacitor } = await import("@capacitor/core");
    const { StatusBar } = await import("@capacitor/status-bar");
    const error = new Error("StatusBar unavailable");

    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    vi.mocked(StatusBar.show).mockRejectedValueOnce(error);

    render(<App />);

    await waitFor(() => {
      expect(logger.warn).toHaveBeenCalledWith(
        "StatusBar setup failed:",
        error,
      );
    });
  });

  it("should log non-critical SystemBars setup failures", async () => {
    const { Capacitor, SystemBars } = await import("@capacitor/core");
    const error = new Error("SystemBars unavailable");

    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    vi.mocked(SystemBars.setStyle).mockRejectedValueOnce(error);

    render(<App />);

    await waitFor(() => {
      expect(logger.warn).toHaveBeenCalledWith(
        "SystemBars setup failed:",
        error,
      );
    });
  });
});
