import { LiveUpdate } from "@capawesome/capacitor-live-update";
import { Preferences } from "@capacitor/preferences";
import { logger } from "@/lib/logger";

/**
 * Live update bundles are self-hosted on the Zaparoo update CDN. Each native
 * build reads the manifest for its versioned channel, `production-<build>`:
 *
 *   <base>/<channel>/manifest.json
 *
 * `scripts/live-update.sh` writes the manifest and the signed zip it points
 * to. The plugin checks the zip's signature against the `publicKey` in
 * `capacitor.config.ts` before it can be applied.
 */
export const LIVE_UPDATE_BASE_URL =
  "https://updates.zaparoo.org/ZaparooProject/zaparoo-app/live";

// Store builds up to 33 carry a Capawesome Cloud app ID and the native
// "background" strategy, which syncs from Cloud on start and resume. Cloud
// would replace self-hosted bundles with its own latest one, so those builds
// get an app ID that matches no Cloud app. The plugin persists it until the
// native app is updated.
export const CLOUD_DISABLED_APP_ID = "00000000-0000-0000-0000-000000000000";

const ROLLED_BACK_BUNDLES_KEY = "liveUpdateRolledBackBundles";
const MAX_ROLLED_BACK_BUNDLES = 20;
const MANIFEST_TIMEOUT_MS = 15_000;

export interface LiveUpdateManifest {
  bundleId: string;
  releaseKey: string;
  url: string;
  checksum: string;
  signature: string;
}

const BUNDLE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const CHECKSUM_PATTERN = /^[0-9a-f]{64}$/;

export function parseLiveUpdateManifest(
  value: unknown,
  channel: string,
): LiveUpdateManifest | null {
  if (typeof value !== "object" || value === null) return null;
  const { bundleId, releaseKey, url, checksum, signature } = value as Record<
    string,
    unknown
  >;
  if (
    typeof bundleId !== "string" ||
    typeof releaseKey !== "string" ||
    typeof url !== "string" ||
    typeof checksum !== "string" ||
    typeof signature !== "string"
  ) {
    return null;
  }
  if (
    !BUNDLE_ID_PATTERN.test(bundleId) ||
    bundleId === "public" ||
    releaseKey.length === 0 ||
    !url.startsWith(`${LIVE_UPDATE_BASE_URL}/${channel}/`) ||
    !CHECKSUM_PATTERN.test(checksum) ||
    signature.length === 0
  ) {
    return null;
  }
  return { bundleId, releaseKey, url, checksum, signature };
}

export async function stopCloudAutoUpdate(): Promise<void> {
  const config = await LiveUpdate.getConfig();
  if (
    config.autoUpdateStrategy === "background" &&
    config.appId !== CLOUD_DISABLED_APP_ID
  ) {
    await LiveUpdate.setConfig({ appId: CLOUD_DISABLED_APP_ID });
    logger.debug("LiveUpdate: Capawesome Cloud auto-update turned off");
  }
}

async function getRolledBackBundles(): Promise<string[]> {
  const { value } = await Preferences.get({ key: ROLLED_BACK_BUNDLES_KEY });
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed)
      ? parsed.filter((id): id is string => typeof id === "string")
      : [];
  } catch {
    return [];
  }
}

/**
 * The plugin rolls back to the built-in bundle when `ready()` is not called
 * in time. Remember the bundle so the update check doesn't install it again.
 */
export async function recordRolledBackBundle(bundleId: string): Promise<void> {
  const bundles = await getRolledBackBundles();
  if (bundles.includes(bundleId)) return;
  const next = [...bundles, bundleId].slice(-MAX_ROLLED_BACK_BUNDLES);
  await Preferences.set({
    key: ROLLED_BACK_BUNDLES_KEY,
    value: JSON.stringify(next),
  });
}

async function fetchManifest(
  channel: string,
): Promise<LiveUpdateManifest | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), MANIFEST_TIMEOUT_MS);
  try {
    let response: Response;
    try {
      response = await fetch(
        `${LIVE_UPDATE_BASE_URL}/${channel}/manifest.json?t=${Date.now()}`,
        { cache: "no-store", signal: controller.signal },
      );
    } catch (error) {
      // Offline or timed out: try again on the next start or resume. Only
      // failures after the server answers are worth reporting.
      logger.warn("LiveUpdate: Update server unreachable", error);
      return null;
    }
    // No manifest yet means no live update for this build.
    if (response.status === 404) return null;
    if (!response.ok) {
      throw new Error(`Manifest request failed: HTTP ${response.status}`);
    }
    const manifest = parseLiveUpdateManifest(await response.json(), channel);
    if (!manifest) {
      throw new Error("Manifest is not valid");
    }
    return manifest;
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Check the channel's manifest and stage its bundle for the next start.
 * Returns the staged bundle ID, or null when there is nothing to install.
 */
export async function checkForLiveUpdate(): Promise<string | null> {
  const { channel } = await LiveUpdate.getChannel();
  if (!channel) {
    logger.debug("LiveUpdate: No channel for this build");
    return null;
  }

  const manifest = await fetchManifest(channel);
  if (!manifest) return null;

  // The running web code is this release, whichever bundle ID it came in.
  const runningReleaseKey = import.meta.env.VITE_RELEASE_KEY?.trim();
  if (manifest.releaseKey === runningReleaseKey) return null;

  const [{ bundleId: currentBundleId }, { bundleId: nextBundleId }] =
    await Promise.all([
      LiveUpdate.getCurrentBundle(),
      LiveUpdate.getNextBundle(),
    ]);
  if (
    manifest.bundleId === currentBundleId ||
    manifest.bundleId === nextBundleId
  ) {
    return null;
  }

  if ((await getRolledBackBundles()).includes(manifest.bundleId)) {
    logger.warn(
      `LiveUpdate: Skipping bundle ${manifest.bundleId}, it was rolled back`,
    );
    return null;
  }

  const { bundleIds } = await LiveUpdate.getBundles();
  if (!bundleIds.includes(manifest.bundleId)) {
    await LiveUpdate.downloadBundle({
      artifactType: "zip",
      bundleId: manifest.bundleId,
      url: manifest.url,
      checksum: manifest.checksum,
      signature: manifest.signature,
    });
  }
  await LiveUpdate.setNextBundle({ bundleId: manifest.bundleId });
  return manifest.bundleId;
}
