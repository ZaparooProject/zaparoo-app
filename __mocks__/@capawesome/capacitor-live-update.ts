import { vi } from "vitest";

// Default ReadyResult mock value
const defaultReadyResult = {
  previousBundleId: null,
  currentBundleId: null,
  rollback: false,
};

export const LiveUpdate = {
  ready: vi.fn().mockResolvedValue(defaultReadyResult),
  sync: vi.fn().mockResolvedValue({ nextBundleId: null }),
  getChannel: vi.fn().mockResolvedValue({ channel: "production-34" }),
  getConfig: vi
    .fn()
    .mockResolvedValue({ appId: null, autoUpdateStrategy: "none" }),
  setConfig: vi.fn().mockResolvedValue(undefined),
  getBundles: vi.fn().mockResolvedValue({ bundleIds: [] }),
  downloadBundle: vi.fn().mockResolvedValue(undefined),
  getCurrentBundle: vi.fn().mockResolvedValue({ bundleId: null }),
  getNextBundle: vi.fn().mockResolvedValue({ bundleId: null }),
  getVersionName: vi.fn().mockResolvedValue({ versionName: "1.0.0" }),
  getVersionCode: vi.fn().mockResolvedValue({ versionCode: "1" }),
  setNextBundle: vi.fn().mockResolvedValue(undefined),
  deleteBundle: vi.fn().mockResolvedValue(undefined),
  reset: vi.fn().mockResolvedValue(undefined),
};

/**
 * Reset the mock state between tests.
 */
export function __resetLiveUpdateMock(): void {
  for (const fn of Object.values(LiveUpdate)) {
    vi.mocked(fn).mockClear();
  }
}
