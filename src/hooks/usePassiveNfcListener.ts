import { useEffect, useRef } from "react";
import { Capacitor, PluginListenerHandle } from "@capacitor/core";
import { App } from "@capacitor/app";
import { Nfc, type NfcTagScannedEvent } from "@/lib/nativeNfc";
import { useStatusStore } from "@/lib/store";
import { connectionManager } from "@/lib/transport";
import { usePreferencesStore } from "@/lib/preferencesStore";
import { sessionManager, readNfcEvent } from "@/lib/nfc";
import { runToken } from "@/lib/tokenOperations";
import { logger } from "@/lib/logger";
import { launchFeedback } from "@/lib/launchFeedback";

/**
 * Passive NFC listener hook for Android.
 *
 * On Android, with manifest intent filters registered, NFC intents can arrive
 * even when the app isn't actively scanning. This hook listens for those events
 * and processes them appropriately:
 *
 * - If an explicit scan session is active (sessionManager.isScanning), this hook
 *   does nothing - the active scan session handler takes priority.
 * - If the app was in the background/closed when the NFC tap occurred (detected
 *   by appStateChange with isActive:false), the event is processed.
 * - If the tap started the app's activity (`launchedApp`), the event is
 *   processed once Core connects, or after a deadline without it.
 * - If the app was in the foreground when the NFC tap occurred (no appStateChange
 *   event, just a quick pause/resume), the event is ignored.
 *
 * The key insight is that `appStateChange` with `isActive:false` only fires when
 * the app actually STOPS (goes to background), not during the quick pause/resume
 * cycle that happens when NFC is tapped while the app is in the foreground.
 *
 * This enables the Zaparoo app to appear in Android's NFC app chooser and
 * handle tags when launched from outside the app, while not interfering
 * with normal usage when the user is already in the app.
 *
 * On iOS, this hook does nothing as iOS doesn't support passive NFC listening.
 */
// How long after returning to the foreground a tag event is still treated as
// the background tap that woke the app. The NFC intent that resumed the app
// can arrive shortly after the foreground transition; beyond this window,
// ordinary foreground taps must not auto-launch.
const BACKGROUND_TAP_GRACE_MS = 3000;
// How long a tap that started the app waits for Core to connect before it
// runs without it (stored, or played on this device).
const LAUNCH_CONNECT_DEADLINE_MS = 10000;

/** Resolves once Core is connected, or when the deadline passes. */
function waitForConnection(deadlineMs: number): {
  done: Promise<void>;
  cancel: () => void;
} {
  let cancel = () => {};
  const done = new Promise<void>((resolve) => {
    if (useStatusStore.getState().connected) {
      resolve();
      return;
    }
    const finish = () => {
      unsubscribe();
      clearTimeout(timer);
      resolve();
    };
    const unsubscribe = useStatusStore.subscribe((state) => {
      if (state.connected) finish();
    });
    const timer = setTimeout(finish, deadlineMs);
    cancel = () => {
      unsubscribe();
      clearTimeout(timer);
    };
  });
  return { done, cancel };
}

export function usePassiveNfcListener() {
  const nfcListenerRef = useRef<PluginListenerHandle | null>(null);
  const appStateListenerRef = useRef<PluginListenerHandle | null>(null);

  // Track if app was in background - used to detect background NFC taps
  // appStateChange with isActive:false fires when app actually stops (background)
  // It does NOT fire during the quick pause/resume from foreground NFC taps
  const wasInBackgroundRef = useRef<boolean>(false);
  // Stops a tap that started the app from waiting for Core after unmount
  const cancelLaunchWaitRef = useRef<(() => void) | null>(null);

  // Get store values and actions
  const setLastToken = useStatusStore((state) => state.setLastToken);
  const setProPurchaseModalOpen = useStatusStore(
    (state) => state.setProPurchaseModalOpen,
  );
  const nfcAvailable = usePreferencesStore((state) => state.nfcAvailable);

  useEffect(() => {
    // Only run on Android - iOS doesn't support passive NFC listening
    if (Capacitor.getPlatform() !== "android") {
      return;
    }

    // Don't set up listener if NFC isn't available
    if (!nfcAvailable) {
      return;
    }

    // Guards against the effect re-running (deps change) before async listener
    // registration resolves, which would otherwise leak the earlier handles
    let disposed = false;
    let graceTimer: ReturnType<typeof setTimeout> | null = null;

    const handleNfcTagScanned = (event: NfcTagScannedEvent) => {
      logger.log("Passive NFC listener: event received", {
        category: "nfc",
        action: "passiveListener",
        isScanning: sessionManager.isScanning,
        wasInBackground: wasInBackgroundRef.current,
      });

      // A tap that started the app and is still waiting for Core is older
      // than a scan accepted now, so that scan replaces it.
      const dropLaunchWait = () => {
        cancelLaunchWaitRef.current?.();
        cancelLaunchWaitRef.current = null;
      };

      // If an explicit scan session is active, let that handler deal with it
      if (sessionManager.isScanning) {
        dropLaunchWait();
        logger.debug("Passive NFC listener: scan session active, ignoring", {
          category: "nfc",
          action: "passiveListener",
        });
        return;
      }

      // Only process if app was in background (appStateChange fired with
      // isActive:false) or the tap started the app. Otherwise this is a
      // foreground tap - ignore it.
      if (!wasInBackgroundRef.current && !event.launchedApp) {
        logger.debug("Passive NFC listener: app was in foreground, ignoring", {
          category: "nfc",
          action: "passiveListener",
        });
        return;
      }

      // Reset the flag now that we're processing
      wasInBackgroundRef.current = false;
      dropLaunchWait();

      logger.log("Passive NFC listener: processing tag from background", {
        category: "nfc",
        action: "passiveListener",
      });

      // Parse the tag data
      const tag = readNfcEvent(event);
      if (!tag) {
        logger.debug("Passive NFC listener: no valid tag data", {
          category: "nfc",
          action: "passiveListener",
        });
        return;
      }

      // Android's tag dispatch already buzzed for this read.
      launchFeedback.read("passive", true);

      // Process the tag - this will:
      // - Update lastToken in store
      // - If connected and launchOnScan is enabled, attempt to launch
      // - Handle Pro access checks as needed
      const run = () => {
        runToken(
          tag.uid,
          tag.text,
          // Read now: a launch that waited for Core may see newer access.
          usePreferencesStore.getState().launcherAccess,
          useStatusStore.getState().connected,
          setLastToken,
          (open) => setProPurchaseModalOpen(open, "nfc"),
          false, // unsafe
          false, // override
          // Queue for Core only after this session connected to it (a short
          // drop); with no Core yet the app can play a local match instead.
          connectionManager.getActiveConnection()?.hasData ?? false,
          false, // requiresLaunch - respect launchOnScan setting
          { source: "passive" },
        ).catch((error) => {
          logger.error("Passive NFC listener: runToken error", error, {
            category: "nfc",
            action: "passiveListener",
          });
        });
      };

      if (!event.launchedApp) {
        run();
        return;
      }

      // The tap started the app, so Core is usually still connecting.
      const wait = waitForConnection(LAUNCH_CONNECT_DEADLINE_MS);
      cancelLaunchWaitRef.current = wait.cancel;
      void wait.done.then(() => {
        cancelLaunchWaitRef.current = null;
        run();
      });
    };

    // Register the listeners
    const setupListeners = async () => {
      try {
        // Register NFC listener FIRST - this is critical because the nfcTagScanned
        // event may fire immediately on app launch before other listeners are ready
        const nfcHandle = await Nfc.addListener(
          "nfcTagScanned",
          handleNfcTagScanned,
        );
        if (disposed) {
          void nfcHandle.remove();
          return;
        }
        nfcListenerRef.current = nfcHandle;

        // Listen for app state changes - this fires when app actually stops/starts
        // Unlike pause/resume, appStateChange with isActive:false only fires when
        // the app actually goes to background, NOT during the quick pause/resume
        // cycle that happens when NFC is tapped while app is in foreground
        const appStateHandle = await App.addListener(
          "appStateChange",
          ({ isActive }) => {
            if (!isActive) {
              // App is going to background
              if (graceTimer) {
                clearTimeout(graceTimer);
                graceTimer = null;
              }
              wasInBackgroundRef.current = true;
              logger.debug("Passive NFC listener: app went to background", {
                category: "nfc",
                action: "passiveListener",
              });
            } else {
              // App is coming to foreground. Keep the background flag alive
              // briefly so the tag intent that woke the app is still handled,
              // then clear it - otherwise every later foreground tap would be
              // misread as a background tap and auto-launch.
              if (graceTimer) {
                clearTimeout(graceTimer);
              }
              graceTimer = setTimeout(() => {
                graceTimer = null;
                wasInBackgroundRef.current = false;
              }, BACKGROUND_TAP_GRACE_MS);
              logger.debug("Passive NFC listener: app came to foreground", {
                category: "nfc",
                action: "passiveListener",
                wasInBackground: wasInBackgroundRef.current,
              });
            }
          },
        );
        if (disposed) {
          void appStateHandle.remove();
          return;
        }
        appStateListenerRef.current = appStateHandle;

        logger.debug("Passive NFC listener: registered", {
          category: "nfc",
          action: "passiveListener",
        });
      } catch (error) {
        logger.error("Passive NFC listener: failed to register", error, {
          category: "nfc",
          action: "passiveListener",
        });
      }
    };

    setupListeners();

    // Cleanup on unmount
    return () => {
      disposed = true;
      if (graceTimer) {
        clearTimeout(graceTimer);
        graceTimer = null;
      }
      if (appStateListenerRef.current) {
        appStateListenerRef.current.remove();
        appStateListenerRef.current = null;
      }
      if (nfcListenerRef.current) {
        nfcListenerRef.current.remove();
        nfcListenerRef.current = null;
        logger.debug("Passive NFC listener: removed", {
          category: "nfc",
          action: "passiveListener",
        });
      }
    };
  }, [nfcAvailable, setLastToken, setProPurchaseModalOpen]);

  useEffect(
    () => () => {
      cancelLaunchWaitRef.current?.();
      cancelLaunchWaitRef.current = null;
    },
    [],
  );
}
