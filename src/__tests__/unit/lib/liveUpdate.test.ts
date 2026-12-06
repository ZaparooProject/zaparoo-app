import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { LiveUpdate } from "@capawesome/capacitor-live-update";
import { Preferences } from "@capacitor/preferences";
import {
  CLOUD_DISABLED_APP_ID,
  LIVE_UPDATE_BASE_URL,
  checkForLiveUpdate,
  parseLiveUpdateManifest,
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

const CHANNEL = "production-34";

function manifest(overrides: Record<string, unknown> = {}) {
  return {
    bundleId: "2.2.0-ota.1-0123456789ab",
    releaseKey: "live:2.2.0-ota.1",
    url: `${LIVE_UPDATE_BASE_URL}/${CHANNEL}/2.2.0-ota.1-0123456789ab.zip`,
    checksum: "a".repeat(64),
    signature: "c2lnbmF0dXJl",
    createdAt: "2026-12-06T00:00:00Z",
    ...overrides,
  };
}

function mockFetch(status: number, body?: unknown) {
  const fetchMock = vi.fn().mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("parseLiveUpdateManifest", () => {
  it("accepts a manifest for the channel", () => {
    expect(parseLiveUpdateManifest(manifest(), CHANNEL)).toEqual({
      bundleId: "2.2.0-ota.1-0123456789ab",
      releaseKey: "live:2.2.0-ota.1",
      url: `${LIVE_UPDATE_BASE_URL}/${CHANNEL}/2.2.0-ota.1-0123456789ab.zip`,
      checksum: "a".repeat(64),
      signature: "c2lnbmF0dXJl",
    });
  });

  it.each([
    ["a non-object", null],
    ["a missing signature", manifest({ signature: undefined })],
    ["an empty signature", manifest({ signature: "" })],
    ["a short checksum", manifest({ checksum: "abc" })],
    ["the reserved bundle ID", manifest({ bundleId: "public" })],
    ["a bundle ID with a slash", manifest({ bundleId: "../evil" })],
    ["another host", manifest({ url: "https://example.com/bundle.zip" })],
    [
      "another channel",
      manifest({ url: `${LIVE_UPDATE_BASE_URL}/production-33/b.zip` }),
    ],
  ])("rejects %s", (_label, value) => {
    expect(parseLiveUpdateManifest(value, CHANNEL)).toBeNull();
  });
});

describe("stopCloudAutoUpdate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("replaces the Cloud app ID on builds with the background strategy", async () => {
    vi.mocked(LiveUpdate.getConfig).mockResolvedValue({
      appId: "e96c260c-3271-4895-bff0-de9f8ca4d05a",
      autoUpdateStrategy: "background",
    });

    await stopCloudAutoUpdate();

    expect(LiveUpdate.setConfig).toHaveBeenCalledWith({
      appId: CLOUD_DISABLED_APP_ID,
    });
  });

  it("does nothing once the Cloud app ID is replaced", async () => {
    vi.mocked(LiveUpdate.getConfig).mockResolvedValue({
      appId: CLOUD_DISABLED_APP_ID,
      autoUpdateStrategy: "background",
    });

    await stopCloudAutoUpdate();

    expect(LiveUpdate.setConfig).not.toHaveBeenCalled();
  });

  it("does nothing on builds without automatic updates", async () => {
    vi.mocked(LiveUpdate.getConfig).mockResolvedValue({
      appId: null,
      autoUpdateStrategy: "none",
    });

    await stopCloudAutoUpdate();

    expect(LiveUpdate.setConfig).not.toHaveBeenCalled();
  });
});

describe("checkForLiveUpdate", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await Preferences.clear();
    vi.mocked(LiveUpdate.getChannel).mockResolvedValue({ channel: CHANNEL });
    vi.mocked(LiveUpdate.getCurrentBundle).mockResolvedValue({
      bundleId: null,
    });
    vi.mocked(LiveUpdate.getNextBundle).mockResolvedValue({ bundleId: null });
    vi.mocked(LiveUpdate.getBundles).mockResolvedValue({ bundleIds: [] });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("downloads the bundle and stages it for the next start", async () => {
    const fetchMock = mockFetch(200, manifest());

    await expect(checkForLiveUpdate()).resolves.toBe(
      "2.2.0-ota.1-0123456789ab",
    );

    const manifestUrl = String(fetchMock.mock.calls[0]?.[0]);
    const manifestPrefix = `${LIVE_UPDATE_BASE_URL}/${CHANNEL}/manifest.json?t=`;
    expect(manifestUrl.startsWith(manifestPrefix)).toBe(true);
    expect(manifestUrl.slice(manifestPrefix.length)).toMatch(/^\d+$/);
    expect(LiveUpdate.downloadBundle).toHaveBeenCalledWith({
      artifactType: "zip",
      bundleId: "2.2.0-ota.1-0123456789ab",
      url: `${LIVE_UPDATE_BASE_URL}/${CHANNEL}/2.2.0-ota.1-0123456789ab.zip`,
      checksum: "a".repeat(64),
      signature: "c2lnbmF0dXJl",
    });
    expect(LiveUpdate.setNextBundle).toHaveBeenCalledWith({
      bundleId: "2.2.0-ota.1-0123456789ab",
    });
  });

  it("does nothing when the channel has no manifest", async () => {
    mockFetch(404);

    await expect(checkForLiveUpdate()).resolves.toBeNull();
    expect(LiveUpdate.downloadBundle).not.toHaveBeenCalled();
    expect(LiveUpdate.setNextBundle).not.toHaveBeenCalled();
  });

  it("does nothing without a channel", async () => {
    const fetchMock = mockFetch(200, manifest());
    vi.mocked(LiveUpdate.getChannel).mockResolvedValue({ channel: null });

    await expect(checkForLiveUpdate()).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does nothing when the running code is the manifest's release", async () => {
    vi.stubEnv("VITE_RELEASE_KEY", "live:2.2.0-ota.1");
    mockFetch(200, manifest());

    await expect(checkForLiveUpdate()).resolves.toBeNull();
    expect(LiveUpdate.downloadBundle).not.toHaveBeenCalled();
  });

  it("does nothing when the bundle is already current or next", async () => {
    mockFetch(200, manifest());
    vi.mocked(LiveUpdate.getNextBundle).mockResolvedValue({
      bundleId: "2.2.0-ota.1-0123456789ab",
    });

    await expect(checkForLiveUpdate()).resolves.toBeNull();
    expect(LiveUpdate.setNextBundle).not.toHaveBeenCalled();
  });

  it("stages a downloaded bundle without downloading it again", async () => {
    mockFetch(200, manifest());
    vi.mocked(LiveUpdate.getBundles).mockResolvedValue({
      bundleIds: ["2.2.0-ota.1-0123456789ab"],
    });

    await expect(checkForLiveUpdate()).resolves.toBe(
      "2.2.0-ota.1-0123456789ab",
    );
    expect(LiveUpdate.downloadBundle).not.toHaveBeenCalled();
    expect(LiveUpdate.setNextBundle).toHaveBeenCalled();
  });

  it("skips a bundle that was rolled back", async () => {
    mockFetch(200, manifest());
    await recordRolledBackBundle("2.2.0-ota.1-0123456789ab");

    await expect(checkForLiveUpdate()).resolves.toBeNull();
    expect(LiveUpdate.downloadBundle).not.toHaveBeenCalled();
  });

  it("gives up quietly when the update server is unreachable", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new TypeError("Failed to fetch")),
    );

    await expect(checkForLiveUpdate()).resolves.toBeNull();
    expect(LiveUpdate.downloadBundle).not.toHaveBeenCalled();
  });

  it("fails on an invalid manifest", async () => {
    mockFetch(200, manifest({ url: "https://example.com/x.zip" }));

    await expect(checkForLiveUpdate()).rejects.toThrow("Manifest is not valid");
    expect(LiveUpdate.downloadBundle).not.toHaveBeenCalled();
  });

  it("fails on a server error", async () => {
    mockFetch(503);

    await expect(checkForLiveUpdate()).rejects.toThrow("HTTP 503");
  });

  it("does not stage the bundle when the download fails", async () => {
    mockFetch(200, manifest());
    vi.mocked(LiveUpdate.downloadBundle).mockRejectedValue(
      new Error("Signature verification failed."),
    );

    await expect(checkForLiveUpdate()).rejects.toThrow(
      "Signature verification failed.",
    );
    expect(LiveUpdate.setNextBundle).not.toHaveBeenCalled();
  });
});
