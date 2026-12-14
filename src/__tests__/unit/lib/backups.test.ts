import i18next from "i18next";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  backupQueryKey,
  formatBackupSize,
  getBackupActivityKey,
  getBackupErrorKey,
  getBackupErrorKind,
  getBackupOperationKind,
  getRemoteBackupRestorability,
  isBackupQueryKey,
  isPreRestoreBackup,
  parseBackupState,
} from "@/lib/backups";
import { CoreApiError } from "@/lib/coreApi";
import { RequestCancelledError } from "@/lib/errors";
import type { RemoteBackup } from "@/lib/models";

function remoteBackup(overrides: Partial<RemoteBackup> = {}): RemoteBackup {
  return {
    id: "snap-1",
    backupType: "full",
    schemaVersion: 1,
    createdAt: "2030-01-01T00:00:00Z",
    sizeBytes: 1024,
    manifestHash: "abc",
    categories: {},
    platform: "mister",
    ...overrides,
  };
}

describe("backup query keys", () => {
  it("should nest backup queries under the device's settings key", () => {
    const key = backupQueryKey("device-1", "local");
    expect(key).toEqual(["settings", "device-1", "backup", "local"]);
    expect(isBackupQueryKey(key)).toBe(true);
    expect(isBackupQueryKey(["settings", "device-1", "readers"])).toBe(false);
    expect(isBackupQueryKey(["media", "device-1", "backup"])).toBe(false);
  });
});

describe("parseBackupState", () => {
  it("should accept valid params", () => {
    expect(
      parseBackupState({
        operation: "remote-upload",
        paused: true,
        throttled: false,
      }),
    ).toEqual({
      operation: "remote-upload",
      paused: true,
      throttled: false,
      finished: undefined,
    });
    expect(
      parseBackupState({ paused: false, throttled: false, finished: true }),
    ).toEqual({
      operation: undefined,
      paused: false,
      throttled: false,
      finished: true,
    });
  });

  it.each([
    null,
    "state",
    [],
    { paused: true },
    { paused: true, throttled: "no" },
    { paused: true, throttled: false, operation: 3 },
    { paused: true, throttled: false, finished: "yes" },
  ])("should reject %j", (params) => {
    expect(parseBackupState(params)).toBeNull();
  });
});

describe("getBackupOperationKind", () => {
  it.each([
    [undefined, null],
    ["", null],
    ["local-create", "backup"],
    ["remote-upload", "backup"],
    ["local-restore", "restore"],
    ["remote-restore", "restore"],
    ["restore-recovery", "restore"],
    ["local-delete", "delete"],
    ["local-inspect", null],
  ])("should map %s to %s", (operation, kind) => {
    expect(getBackupOperationKind(operation)).toBe(kind);
  });
});

describe("getBackupActivityKey", () => {
  it("should add the pace while a game runs", () => {
    expect(getBackupActivityKey("backup", null)).toBe(
      "settings.backups.activity.backingUp",
    );
    expect(
      getBackupActivityKey("backup", { paused: true, throttled: false }),
    ).toBe("settings.backups.activity.backingUpPaused");
    expect(
      getBackupActivityKey("restore", { paused: false, throttled: true }),
    ).toBe("settings.backups.activity.restoringSlowed");
    expect(
      getBackupActivityKey("delete", { paused: true, throttled: false }),
    ).toBe("settings.backups.activity.deleting");
  });
});

describe("isPreRestoreBackup", () => {
  it("should spot Core's safety copies", () => {
    expect(
      isPreRestoreBackup("zaparoo-backup-20300101-000000-pre-restore.zip"),
    ).toBe(true);
    expect(isPreRestoreBackup("zaparoo-backup-20300101-000000.zip")).toBe(
      false,
    );
  });
});

describe("getRemoteBackupRestorability", () => {
  it("should allow backups from this platform", () => {
    expect(getRemoteBackupRestorability(remoteBackup(), "mister")).toBe(
      "restorable",
    );
  });

  it("should allow backups without a platform or when it is unknown", () => {
    expect(
      getRemoteBackupRestorability(
        remoteBackup({ platform: undefined }),
        "mister",
      ),
    ).toBe("restorable");
    expect(getRemoteBackupRestorability(remoteBackup(), null)).toBe(
      "restorable",
    );
  });

  it("should refuse backups from another platform", () => {
    expect(
      getRemoteBackupRestorability(
        remoteBackup({ platform: "batocera" }),
        "mister",
      ),
    ).toBe("otherPlatform");
  });

  it("should refuse incompatible backups first", () => {
    expect(
      getRemoteBackupRestorability(
        remoteBackup({ incompatible: true, platform: "batocera" }),
        "mister",
      ),
    ).toBe("incompatible");
  });
});

describe("getBackupErrorKind", () => {
  it("should treat a dropped connection as connectionLost", () => {
    expect(getBackupErrorKind(new RequestCancelledError("gone"))).toBe(
      "connectionLost",
    );
  });

  it.each([
    [{ category: "busy", reason: "restore_in_progress" }, "restoreInProgress"],
    [{ category: "busy", reason: "restart_required" }, "restartRequired"],
    [{ category: "forbidden" }, "forbidden"],
    [{ category: "not_found" }, "notFound"],
    [{ category: "busy" }, "busy"],
  ])("should map Core error data %j to %s", (data, kind) => {
    expect(getBackupErrorKind(new CoreApiError("failed", -32000, data))).toBe(
      kind,
    );
  });

  it.each([
    ["a restore is in progress", "restoreInProgress"],
    ["backups are unavailable until Zaparoo restarts", "restartRequired"],
    ["cannot back up while media is active", "mediaActive"],
    ["device is unlinked", "unlinked"],
    ["cloud backups are not available for this account", "needsWarp"],
    ["storage quota exceeded", "quotaExceeded"],
    ["rate limited, try later", "rateLimited"],
    ["backup was made by a newer Zaparoo Core", "needsNewer"],
    ["write failed: no space left on device", "diskSpace"],
    ["backup methods require a local or admin client", "forbidden"],
    ["backup not found", "notFound"],
    ["media is launching or restart is pending", "busy"],
    ["another backup has been running since 10:00", "busy"],
    ["something else", "unknown"],
  ])("should map the message %j to %s", (message, kind) => {
    expect(getBackupErrorKind(new CoreApiError(message, -32000))).toBe(kind);
  });

  it("should prefer the message over a generic internal category", () => {
    expect(
      getBackupErrorKind(
        new CoreApiError("device is unlinked", -32000, {
          category: "internal",
        }),
      ),
    ).toBe("unlinked");
  });

  it("should fall back to unknown for non-errors", () => {
    expect(getBackupErrorKind("nope")).toBe("unknown");
  });

  it("should build the translation key", () => {
    expect(getBackupErrorKey(new CoreApiError("x", -1, {}))).toBe(
      "settings.backups.errors.unknown",
    );
  });
});

describe("formatBackupSize", () => {
  // Sizes follow the app language, so pin it rather than inherit the host's.
  let previousLanguage: string | undefined;
  beforeAll(() => {
    previousLanguage = i18next.resolvedLanguage;
    i18next.resolvedLanguage = "en-US";
  });
  afterAll(() => {
    i18next.resolvedLanguage = previousLanguage;
  });

  it.each([
    [0, "0 B"],
    [512, "512 B"],
    [1536, "1.5 KB"],
    [15 * 1024 * 1024, "15 MB"],
    [3.25 * 1024 ** 3, "3.3 GB"],
    [-5, "0 B"],
  ])("should format %d as %s", (bytes, expected) => {
    expect(formatBackupSize(bytes)).toBe(expected);
  });
});
