import { useEffect, useRef, useState } from "react";
import { createRouter, RouterProvider } from "@tanstack/react-router";
import toast, { Toaster } from "react-hot-toast";
import { SystemBars, SystemBarsStyle } from "@capacitor/core";
import { StatusBar, Style } from "@capacitor/status-bar";
import { usePrevious } from "@uidotdev/usehooks";
import { useTranslation } from "react-i18next";
import { FirebaseAuthentication } from "@capacitor-firebase/authentication";
import { holdTagLabelKey } from "@/lib/writeMethod";
import { getTrialAccessContext } from "@/lib/warpSubscription";
import { useTrialAccessExpiry } from "@/hooks/useTrialAccessExpiry";
import { useTheme } from "@/components/theme-provider";
import { ErrorComponent } from "@/components/ErrorComponent.tsx";
import { AppBadgeManager } from "@/components/AppBadgeManager";
import { LocalMediaViewer } from "@/components/localPlayback/LocalMediaViewer";
import { InboxModal } from "@/components/InboxModal";
import { PAGE_SCROLL_RESTORATION_SELECTOR } from "@/components/PageFrame";
import { StagedTokenModal } from "@/components/home/StagedTokenModal";
import { useAppReviewPrompt } from "@/hooks/useAppReviewPrompt";
import { useRequirementsStore } from "@/hooks/useRequirementsModal";
import {
  isNativePluginAvailable,
  isPluginAvailable,
} from "@/lib/capacitorBridge";
import { useDeepLinks } from "@/lib/deepLinks";
import {
  getOnlineApiErrorContext,
  RequirementsNotMetError,
} from "@/lib/errors";
import { DatabaseIcon, NfcIcon, PlayIcon } from "@/lib/images";
import {
  ensurePurchasesUser,
  getPurchaseAccess,
  resetPurchasesUser,
} from "@/lib/purchasesSetup";
import { preloadZapLogo } from "@/lib/zapLogo";
import { routeTree } from "./routeTree.gen";
import { useStatusStore } from "./lib/store";
import { ConnectionProvider } from "./components/ConnectionProvider";
import { MediaFinishedToast } from "./components/MediaFinishedToast.tsx";
import { SlideModalProvider } from "./components/SlideModalProvider";
import { RequirementsModal } from "./components/RequirementsModal";
import { usePreferencesStore } from "./lib/preferencesStore";
import { filenameFromPath } from "./lib/path";
import { useProAccessCheck } from "./hooks/useProAccessCheck";
import { useNfcAvailabilityCheck } from "./hooks/useNfcAvailabilityCheck";
import { useCameraAvailabilityCheck } from "./hooks/useCameraAvailabilityCheck";
import { useAccelerometerAvailabilityCheck } from "./hooks/useAccelerometerAvailabilityCheck";
import { usePreferenceHydrationRecovery } from "./hooks/usePreferenceHydrationRecovery";
import { useRunQueueProcessor } from "./hooks/useRunQueueProcessor";
import { useWriteQueueProcessor } from "./hooks/useWriteQueueProcessor";
import { ReaderActivityControl } from "./components/ReaderActivityControl";
import { DeepLinkConfirmModal } from "./components/DeepLinkConfirmModal";
import { usePassiveNfcListener } from "./hooks/usePassiveNfcListener";
import { useLiveUpdate } from "./hooks/useLiveUpdate";
import { WhatsNewInitializer } from "./components/WhatsNewInitializer";
import { initDeviceInfo, logger } from "./lib/logger";
import { getSubscriptionStatus } from "./lib/onlineApi";
import { A11yAnnouncerProvider } from "./components/A11yAnnouncer";

void preloadZapLogo();

const SUBSCRIPTION_STATUS_RETRY_DELAY_MS = 500;
const STARTUP_CAPABILITY_TIMEOUT_MS = 6_000;
const LIVE_UPDATE_SHELL_WAIT_MS = 3_000;

function waitForSubscriptionRetry(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(signal.reason);

  return new Promise((resolve, reject) => {
    const timeout = window.setTimeout(
      resolve,
      SUBSCRIPTION_STATUS_RETRY_DELAY_MS,
    );
    signal.addEventListener(
      "abort",
      () => {
        window.clearTimeout(timeout);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}

async function getSubscriptionStatusWithRetry(
  signal: AbortSignal,
): Promise<Awaited<ReturnType<typeof getSubscriptionStatus>>> {
  try {
    return await getSubscriptionStatus(signal);
  } catch (error) {
    if (signal.aborted || !isRetryableSubscriptionError(error)) throw error;
    await waitForSubscriptionRetry(signal);
    return getSubscriptionStatus(signal);
  }
}

// Client errors such as unmet account requirements fail the same way again;
// only server and network failures are worth a second attempt.
function isRetryableSubscriptionError(error: unknown): boolean {
  if (error instanceof RequirementsNotMetError) return false;
  const { httpStatus } = getOnlineApiErrorContext(error);
  return httpStatus === undefined || httpStatus >= 500;
}

// Component to initialize queue processors and passive listeners after preferences hydrate
// This ensures sessionManager.launchOnScan is set correctly before processing.
// It also renders UI for queue-driven flows: compact reader activity (bound to
// the writer instance that performs queued writes) and deep-link confirmation.
function QueueProcessors() {
  const { t } = useTranslation();
  const { pendingConfirm, confirmRun, cancelConfirm } = useRunQueueProcessor();
  const { nfcWriter } = useWriteQueueProcessor();
  // Listen for NFC intents on Android even when not in explicit scan mode
  usePassiveNfcListener();

  const writeOpen = useStatusStore((state) => state.writeOpen);
  const setWriteOpen = useStatusStore((state) => state.setWriteOpen);

  // The queue processor leaves the modal open on verification failure so the
  // retry UI shows; once a retry succeeds (or is cancelled) close it here.
  useEffect(() => {
    if (
      writeOpen &&
      nfcWriter.status !== null &&
      nfcWriter.verifyError === null
    ) {
      setWriteOpen(false);
    }
  }, [writeOpen, nfcWriter.status, nfcWriter.verifyError, setWriteOpen]);

  const cancelReaderActivity = async () => {
    try {
      await nfcWriter.end();
    } catch (err) {
      logger.error("Failed to end NFC writer session", err, {
        category: "nfc",
        action: "cancelReaderActivity",
        severity: "error",
      });
    } finally {
      setWriteOpen(false);
    }
  };

  return (
    <>
      {writeOpen && (
        <div className="app-global-reader-strip bg-surface-raised border-border fixed right-0 bottom-[var(--app-footer-overlay-clearance,64px)] z-30 border-t py-3 shadow-[0_-4px_12px_var(--material-shadow)]">
          <div className="mx-auto max-w-md">
            <ReaderActivityControl
              state={
                nfcWriter.verifyError
                  ? "error"
                  : nfcWriter.retapRequired
                    ? "attention"
                    : "waiting"
              }
              idleLabel={t("create.search.writeLabel")}
              activeLabel={
                nfcWriter.retapRequired
                  ? t("spinner.retapTag")
                  : t(holdTagLabelKey(nfcWriter.method))
              }
              errorMessage={
                nfcWriter.verifyError
                  ? t("spinner.verifyFailedRetry")
                  : undefined
              }
              icon={<NfcIcon size={20} />}
              buttonClassName="w-full"
              onStart={() => undefined}
              onCancel={() => void cancelReaderActivity()}
              onRetry={() => void nfcWriter.retry()}
            />
          </div>
        </div>
      )}
      <DeepLinkConfirmModal
        item={pendingConfirm}
        onConfirm={confirmRun}
        onCancel={cancelConfirm}
      />
    </>
  );
}

// Component to show "now playing" toast.
// react-hot-toast owns the single live-region announcement path.
function NowPlayingToast() {
  const { t } = useTranslation();
  const playing = useStatusStore((state) => state.playing);
  const prevPlaying = usePrevious(playing);
  const showFilenames = usePreferencesStore((state) => state.showFilenames);

  useEffect(() => {
    // Only show toast when a new game actually starts (mediaName changes)
    if (
      playing.mediaName !== "" &&
      playing.mediaName !== prevPlaying?.mediaName
    ) {
      const displayName =
        showFilenames && playing.mediaPath
          ? filenameFromPath(playing.mediaPath) || playing.mediaName
          : playing.mediaName;

      toast.success(
        (to) => (
          <button
            type="button"
            className="focus-visible:ring-ring flex grow flex-col text-left focus-visible:ring-2 focus-visible:outline-none"
            onClick={() => toast.dismiss(to.id)}
          >
            <span className="font-bold">{t("toast.nowPlayingHeading")}</span>
            <span>{displayName}</span>
          </button>
        ),
        {
          id: "playingGame-" + Date.now(),
          icon: (
            <span className="text-success pr-1">
              <PlayIcon size="24" />
            </span>
          ),
        },
      );
    }
  }, [playing, prevPlaying, t, showFilenames]);

  return null;
}

// Component to show the media-finished toast.
function MediaFinishedToastHandler() {
  const gamesIndex = useStatusStore((state) => state.gamesIndex);
  const prevGamesIndex = usePrevious(gamesIndex);

  useEffect(() => {
    // Only show completion toast when indexing finishes with results
    if (
      !gamesIndex.indexing &&
      prevGamesIndex?.indexing &&
      (gamesIndex.totalFiles ?? 0) > 0
    ) {
      toast.success((to) => <MediaFinishedToast id={to.id} />, {
        id: "indexed",
        icon: (
          <span className="text-success pr-1 pl-1">
            <DatabaseIcon size="24" />
          </span>
        ),
      });
    }
  }, [gamesIndex, prevGamesIndex]);

  return null;
}

const router = createRouter({
  scrollRestoration: true,
  scrollToTopSelectors: [PAGE_SCROLL_RESTORATION_SELECTOR],
  routeTree,
  defaultErrorComponent: ErrorComponent,
  basepath: __APP_BASE_PATH__,
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

export default function App() {
  useTrialAccessExpiry();
  useDeepLinks();

  // Wait for preferences to hydrate before rendering to prevent layout shifts
  const hasHydrated = usePreferencesStore((state) => state._hasHydrated);
  const preferencesHydrationSucceeded = usePreferencesStore(
    (state) => state._preferencesHydrationSucceeded,
  );
  const preferencesHydrationTimedOut = usePreferencesStore(
    (state) => state._preferencesHydrationTimedOut,
  );
  const proAccessHydrated = usePreferencesStore(
    (state) => state._proAccessHydrated,
  );
  const nfcAvailabilityHydrated = usePreferencesStore(
    (state) => state._nfcAvailabilityHydrated,
  );
  const cameraAvailabilityHydrated = usePreferencesStore(
    (state) => state._cameraAvailabilityHydrated,
  );
  const accelerometerAvailabilityHydrated = usePreferencesStore(
    (state) => state._accelerometerAvailabilityHydrated,
  );
  const safeInsets = useStatusStore((state) => state.safeInsets);

  const { resolvedTheme } = useTheme();
  useEffect(() => {
    initDeviceInfo();
  }, []);

  useEffect(() => {
    // Capacitor's Dark style means light icons on a dark app surface.
    // Keep both APIs in sync; SystemBars reapplies its setting on rotation.
    // Show status bar and configure style
    if (isNativePluginAvailable("StatusBar")) {
      Promise.all([
        StatusBar.show(),
        StatusBar.setStyle({
          style: resolvedTheme === "dark" ? Style.Dark : Style.Light,
        }),
      ]).catch((e) => {
        logger.warn("StatusBar setup failed:", e);
      });
    }

    // SystemBars re-applies its own style on every configuration change
    // (rotation, fold, theme), which overrides StatusBar unless it is set too.
    if (isNativePluginAvailable("SystemBars")) {
      SystemBars.setStyle({
        style:
          resolvedTheme === "dark"
            ? SystemBarsStyle.Dark
            : SystemBarsStyle.Light,
      }).catch((e) => {
        logger.warn("SystemBars setup failed:", e);
      });
    }
  }, [resolvedTheme]);

  // Check Pro access status once at app startup
  useProAccessCheck();
  // Check hardware availability once at app startup
  useNfcAvailabilityCheck();
  useCameraAvailabilityCheck();
  useAccelerometerAvailabilityCheck();
  useAppReviewPrompt();
  usePreferenceHydrationRecovery();

  const capabilityHydrationReady =
    proAccessHydrated &&
    nfcAvailabilityHydrated &&
    cameraAvailabilityHydrated &&
    accelerometerAvailabilityHydrated;
  const [capabilityHydrationTimedOut, setCapabilityHydrationTimedOut] =
    useState(false);
  const unresolvedCapabilityGatesRef = useRef<string[]>([]);

  useEffect(() => {
    unresolvedCapabilityGatesRef.current = [
      !proAccessHydrated && "proAccess",
      !nfcAvailabilityHydrated && "nfc",
      !cameraAvailabilityHydrated && "camera",
      !accelerometerAvailabilityHydrated && "accelerometer",
    ].filter((gate): gate is string => Boolean(gate));
  }, [
    proAccessHydrated,
    nfcAvailabilityHydrated,
    cameraAvailabilityHydrated,
    accelerometerAvailabilityHydrated,
  ]);

  useEffect(() => {
    if (capabilityHydrationReady) return;

    const startedAt = Date.now();
    const timeout = window.setTimeout(() => {
      // Startup continues with cached values and late results still apply.
      logger.error("Startup capability hydration timed out", {
        category: "lifecycle",
        action: "hydrateStartupCapabilities",
        severity: "info",
        elapsedMs: Date.now() - startedAt,
        unresolvedGates: unresolvedCapabilityGatesRef.current,
      });
      setCapabilityHydrationTimedOut(true);
    }, STARTUP_CAPABILITY_TIMEOUT_MS);

    return () => window.clearTimeout(timeout);
  }, [capabilityHydrationReady]);

  // Capability probes hold the splash for layout stability, not bundle health.
  // Live update rollback protection waits for the rendered shell, but only
  // briefly on slow probes so ready() lands well inside the plugin's
  // readyTimeout.
  const [liveUpdateShellWaitElapsed, setLiveUpdateShellWaitElapsed] =
    useState(false);

  useEffect(() => {
    if (capabilityHydrationReady) return;

    const timeout = window.setTimeout(() => {
      setLiveUpdateShellWaitElapsed(true);
    }, LIVE_UPDATE_SHELL_WAIT_MS);

    return () => window.clearTimeout(timeout);
  }, [capabilityHydrationReady]);

  const startupReady =
    hasHydrated && (capabilityHydrationReady || capabilityHydrationTimedOut);
  // A storage timeout is a stalled native bridge, not a broken bundle. Other
  // preference failures (e.g. the plugin missing from this binary) still
  // withhold ready() so an incompatible OTA bundle is rolled back.
  const preferencesSettled =
    hasHydrated &&
    (preferencesHydrationSucceeded || preferencesHydrationTimedOut);
  useLiveUpdate(
    preferencesSettled && (startupReady || liveUpdateShellWaitElapsed),
  );

  const setLoggedInUser = useStatusStore((state) => state.setLoggedInUser);
  const setLifetimeProAccess = usePreferencesStore(
    (state) => state.setLifetimeProAccess,
  );
  const beginOnlinePremiumAccessCheck = usePreferencesStore(
    (state) => state.beginOnlinePremiumAccessCheck,
  );
  const setOnlinePremiumAccess = usePreferencesStore(
    (state) => state.setOnlinePremiumAccess,
  );
  const clearOnlinePremiumAccess = usePreferencesStore(
    (state) => state.clearOnlinePremiumAccess,
  );

  useEffect(() => {
    let cleanup: (() => void) | undefined;
    let active = true;
    let authChangeGeneration = 0;
    let subscriptionController: AbortController | null = null;

    if (!isPluginAvailable("FirebaseAuthentication")) {
      return undefined;
    }

    const checkOnlinePremiumAccess = async (
      appUserID: string,
      generation: number,
    ) => {
      subscriptionController?.abort();
      const controller = new AbortController();
      subscriptionController = controller;
      const isCurrentCheck = () =>
        active &&
        !controller.signal.aborted &&
        generation === authChangeGeneration &&
        useStatusStore.getState().loggedInUser?.uid === appUserID;

      try {
        const subscription = await getSubscriptionStatusWithRetry(
          controller.signal,
        );
        if (!isCurrentCheck()) return;
        const trial = getTrialAccessContext(subscription, appUserID);
        if (trial) setOnlinePremiumAccess(subscription.is_premium, trial);
        else setOnlinePremiumAccess(subscription.is_premium);
      } catch (e) {
        if (!isCurrentCheck()) return;
        setOnlinePremiumAccess(false);
        // The requirements modal is already asking the user to finish setup,
        // and completing it checks again.
        if (e instanceof RequirementsNotMetError) return;
        logger.error("Failed to check subscription status:", e, {
          category: "api",
          action: "getSubscription",
          severity: "warning",
          ...getOnlineApiErrorContext(e),
        });
      } finally {
        if (subscriptionController === controller) {
          subscriptionController = null;
        }
      }
    };

    // The Online API withholds subscription status until account requirements
    // are met, so recheck once the user completes them instead of leaving a
    // subscriber without Pro until the next sign-in or launch.
    const unsubscribeRequirements = useRequirementsStore.subscribe(
      (state, previousState) => {
        if (state.completionRevision === previousState.completionRevision) {
          return;
        }
        const appUserID = useStatusStore.getState().loggedInUser?.uid;
        if (!active || !appUserID) return;
        void checkOnlinePremiumAccess(appUserID, authChangeGeneration);
      },
    );

    FirebaseAuthentication.addListener("authStateChange", async (change) => {
      if (!active) return;
      const generation = ++authChangeGeneration;
      subscriptionController?.abort();
      subscriptionController = null;

      const previousUser = useStatusStore.getState().loggedInUser;
      const identityChanged = previousUser?.uid !== change.user?.uid;

      if (identityChanged) setLifetimeProAccess(false);
      if (!change.user) {
        clearOnlinePremiumAccess();
      } else if (identityChanged) {
        beginOnlinePremiumAccessCheck();
      }

      // Refresh user data and token to get latest claims (e.g., email_verified)
      // This must happen before any API calls that depend on token claims
      if (change.user) {
        try {
          await FirebaseAuthentication.reload();
          await FirebaseAuthentication.getIdToken({ forceRefresh: true });
        } catch (e) {
          // Token refresh failed - continue with possibly stale token
          logger.debug("Token refresh on auth state change failed:", e);
        }
      }

      if (!active || generation !== authChangeGeneration) return;
      setLoggedInUser(change.user);

      // Sync RevenueCat identity with Firebase user (skip on web or missing bridge).
      if (isNativePluginAvailable("Purchases")) {
        try {
          if (change.user) {
            const appUserID = change.user.uid;
            const customerInfo = await ensurePurchasesUser(appUserID);
            if (
              !active ||
              generation !== authChangeGeneration ||
              useStatusStore.getState().loggedInUser?.uid !== appUserID
            ) {
              return;
            }
            setLifetimeProAccess(getPurchaseAccess(customerInfo).lifetimePro);
          } else {
            const customerInfo = await resetPurchasesUser();
            if (!active || generation !== authChangeGeneration) return;
            setLifetimeProAccess(getPurchaseAccess(customerInfo).lifetimePro);
          }
        } catch (e) {
          logger.error("RevenueCat login sync failed:", e, {
            category: "purchase",
            action: change.user ? "logIn" : "logOut",
            severity: "warning",
          });
        }
      }

      if (change.user) {
        await checkOnlinePremiumAccess(change.user.uid, generation);
      }
    })
      .then((handle) => {
        if (!active) {
          void handle.remove();
          return;
        }
        cleanup = () => {
          void handle.remove();
        };
      })
      .catch((e) => {
        logger.warn("Firebase auth listener setup failed:", e);
      });

    return () => {
      active = false;
      authChangeGeneration += 1;
      subscriptionController?.abort();
      unsubscribeRequirements();
      cleanup?.();
    };
  }, [
    beginOnlinePremiumAccessCheck,
    clearOnlinePremiumAccess,
    setLifetimeProAccess,
    setLoggedInUser,
    setOnlinePremiumAccess,
  ]);

  // Block rendering until preferences, Pro access, and hardware availability are hydrated to prevent layout shifts
  if (!startupReady) {
    return null; // Keep splash screen visible
  }

  return (
    <>
      <Toaster
        position="top-center"
        toastOptions={{
          style: {
            background: "var(--surface-raised)",
            mixBlendMode: "normal",
            border: "1px solid var(--edge-subtle)",
            boxShadow: "0 4px 9px var(--material-shadow)",
            borderRadius: "8px",
            width: "calc(100% - 2rem)",
            color: "var(--color-foreground)",
          },
        }}
        containerStyle={{
          top: `calc(${safeInsets.top} + 1rem)`,
          left: safeInsets.left,
          right: safeInsets.right,
        }}
      />
      <A11yAnnouncerProvider>
        <SlideModalProvider>
          <ConnectionProvider>
            <NowPlayingToast />
            <MediaFinishedToastHandler />
            <div
              className="app-frame h-screen w-screen"
              style={{
                background: "var(--color-background)",
                color: "var(--color-foreground)",
              }}
            >
              <RouterProvider router={router} />
            </div>
            <RequirementsModal />
            <InboxModal />
            <StagedTokenModal />
            <AppBadgeManager />
            <LocalMediaViewer />
            {/* Must live inside A11yAnnouncerProvider and SlideModalProvider:
                reader activity uses announcements and confirmation uses a SlideModal. */}
            <QueueProcessors />
            <WhatsNewInitializer />
          </ConnectionProvider>
        </SlideModalProvider>
      </A11yAnnouncerProvider>
    </>
  );
}
