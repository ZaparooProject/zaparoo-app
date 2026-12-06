import { useEffect, useRef } from "react";
import { Capacitor, type PluginListenerHandle } from "@capacitor/core";
import { App } from "@capacitor/app";
import { LiveUpdate } from "@capawesome/capacitor-live-update";
import { logger } from "@/lib/logger";
import { isNativePluginAvailable } from "@/lib/capacitorBridge";
import {
  checkForLiveUpdate,
  recordRolledBackBundle,
  stopCloudAutoUpdate,
} from "@/lib/liveUpdate";

// Checks again when the app returns to the foreground, at most this often.
export const LIVE_UPDATE_RESUME_INTERVAL_MS = 60 * 60 * 1000;

/**
 * Hook to handle the live update lifecycle.
 *
 * - Calls `ready()` to signal the app loaded successfully (prevents rollback)
 * - Checks the self-hosted manifest for this build's channel on start and on
 *   resume, and stages a newer bundle for the next start, unless the build
 *   sets `VITE_DISABLE_LIVE_UPDATE_SYNC=true`
 *
 * Must be called after the app has successfully rendered to prevent
 * automatic rollback of bad updates.
 */
export function useLiveUpdate(appReady: boolean) {
  const initialized = useRef(false);
  const resumeListener = useRef<PluginListenerHandle | null>(null);
  const unmounted = useRef(false);

  useEffect(() => {
    unmounted.current = false;
    return () => {
      unmounted.current = true;
      void resumeListener.current?.remove();
      resumeListener.current = null;
    };
  }, []);

  useEffect(() => {
    if (
      !appReady ||
      !Capacitor.isNativePlatform() ||
      !isNativePluginAvailable("LiveUpdate") ||
      initialized.current
    ) {
      return;
    }

    initialized.current = true;

    let checking = false;
    let lastCheck = 0;

    const check = async () => {
      if (checking) return;
      checking = true;
      lastCheck = Date.now();
      try {
        const nextBundleId = await checkForLiveUpdate();
        if (nextBundleId) {
          logger.log(
            `LiveUpdate: New bundle available (${nextBundleId}), will apply on next restart`,
          );
        }
      } catch (error) {
        // Non-fatal, but a bad manifest or bundle keeps every phone on its
        // old code, so it goes to Rollbar.
        logger.error("LiveUpdate: Update check failed", error, {
          category: "lifecycle",
          action: "liveUpdateCheck",
          severity: "warning",
        });
      } finally {
        checking = false;
      }
    };

    const initLiveUpdate = async () => {
      try {
        // Signal that the app loaded successfully - prevents automatic rollback
        const result = await LiveUpdate.ready();
        logger.debug("LiveUpdate: App marked as ready");
        if (result.rollback && result.previousBundleId) {
          await recordRolledBackBundle(result.previousBundleId);
        }

        // Local device test builds share the store build number, and with it
        // the versioned production channel. Checking would download that
        // bundle and replace the local web code on the next cold start.
        if (import.meta.env.VITE_DISABLE_LIVE_UPDATE_SYNC === "true") {
          logger.debug("LiveUpdate: Sync disabled for this build");
          return;
        }

        await stopCloudAutoUpdate();
      } catch (error) {
        // Non-fatal - live updates are optional
        logger.warn("LiveUpdate: Failed to initialize", error);
        return;
      }

      await check();

      if (unmounted.current || !isNativePluginAvailable("App")) return;
      const handle = await App.addListener("resume", () => {
        if (Date.now() - lastCheck >= LIVE_UPDATE_RESUME_INTERVAL_MS) {
          void check();
        }
      });
      if (unmounted.current) {
        void handle.remove();
        return;
      }
      resumeListener.current = handle;
    };

    initLiveUpdate().catch((error: unknown) => {
      logger.warn("LiveUpdate: Failed to listen for resume", error);
    });
  }, [appReady]);
}
