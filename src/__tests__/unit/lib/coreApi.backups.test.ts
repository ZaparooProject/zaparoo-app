import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import { CoreAPI } from "@/lib/coreApi";
import { RequestCancelledError } from "@/lib/errors";

vi.mock("@capacitor/core");

let mockSend: Mock<(msg: Parameters<WebSocket["send"]>[0]) => void>;

function lastRequest() {
  const calls = mockSend.mock.calls;
  return JSON.parse(calls[calls.length - 1]![0] as string) as {
    id: string;
    method: string;
    params?: unknown;
  };
}

async function respond(result: unknown) {
  await CoreAPI.processReceived({
    data: JSON.stringify({ jsonrpc: "2.0", id: lastRequest().id, result }),
  } as MessageEvent);
}

const backupInfo = {
  name: "zaparoo-backup-20300101-000000.zip",
  createdAt: "2030-01-01T00:00:00Z",
  size: 2048,
  status: "success",
  integrity: "valid",
};

const remoteBackup = {
  id: "snap-1",
  backupType: "full",
  schemaVersion: 1,
  createdAt: "2030-01-01T00:00:00Z",
  sizeBytes: 4096,
  manifestHash: "abc",
  categories: { saves: { files: 3, bytes: 4096 } },
  platform: "mister",
};

describe("CoreAPI backup methods", () => {
  beforeEach(() => {
    mockSend = vi.fn<(msg: Parameters<WebSocket["send"]>[0]) => void>();
    CoreAPI.setSend(mockSend);
    CoreAPI.setWsInstance({
      isConnected: true,
      send: mockSend,
    } as unknown as Parameters<typeof CoreAPI.setWsInstance>[0]);
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it.each([
    ["settingsBackupCreate", [], "settings.backup", undefined],
    [
      "settingsBackupInspect",
      [backupInfo.name],
      "settings.backup.inspect",
      { name: backupInfo.name },
    ],
    [
      "settingsBackupDelete",
      [backupInfo.name],
      "settings.backup.delete",
      { name: backupInfo.name },
    ],
    [
      "settingsBackupRestore",
      [backupInfo.name],
      "settings.backup.restore",
      { name: backupInfo.name },
    ],
    ["settingsBackupRemoteRun", [], "settings.backup.remote.run", undefined],
    [
      "settingsBackupRemoteRestore",
      ["snap-1"],
      "settings.backup.remote.restore",
      { id: "snap-1" },
    ],
  ] as const)(
    "should send %s as %s",
    async (methodName, args, method, params) => {
      const call = (
        CoreAPI[methodName] as (...values: unknown[]) => Promise<unknown>
      ).apply(CoreAPI, [...args]);

      const sent = lastRequest();
      expect(sent.method).toBe(method);
      expect(sent.params).toEqual(params);

      await respond({ ok: true });
      await expect(call).resolves.toEqual(
        methodName === "settingsBackupDelete" ? undefined : { ok: true },
      );
    },
  );

  it("should list local backups and treat a null list as empty", async () => {
    const listed = CoreAPI.settingsBackupList();
    expect(lastRequest().method).toBe("settings.backup.list");
    await respond([
      { name: backupInfo.name, createdAt: backupInfo.createdAt, size: 2048 },
      { name: 42 },
    ]);
    await expect(listed).resolves.toEqual([
      { name: backupInfo.name, createdAt: backupInfo.createdAt, size: 2048 },
    ]);

    const empty = CoreAPI.settingsBackupList();
    await respond(null);
    await expect(empty).resolves.toEqual([]);
  });

  it("should list cloud backups and treat null items as empty", async () => {
    const listed = CoreAPI.settingsBackupRemoteList();
    expect(lastRequest().method).toBe("settings.backup.remote.list");
    await respond({
      items: [remoteBackup],
      storageUsedBytes: 4096,
      storageQuotaBytes: 1024 * 1024,
    });
    await expect(listed).resolves.toEqual({
      items: [remoteBackup],
      storageUsedBytes: 4096,
      storageQuotaBytes: 1024 * 1024,
    });

    const empty = CoreAPI.settingsBackupRemoteList();
    await respond({ items: null, storageUsedBytes: 0, storageQuotaBytes: 0 });
    await expect(empty).resolves.toEqual({
      items: [],
      storageUsedBytes: 0,
      storageQuotaBytes: 0,
    });
  });

  it("should reject a cloud list without items", async () => {
    const listed = CoreAPI.settingsBackupRemoteList();
    await respond({ storageUsedBytes: 0 });
    await expect(listed).rejects.toThrow("items must be an array");
  });

  it("should not time out a backup that runs past the usual request timeout", async () => {
    const created = CoreAPI.settingsBackupCreate();
    let settled = false;
    created.then(
      () => (settled = true),
      () => (settled = true),
    );

    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(settled).toBe(false);

    await respond(backupInfo);
    await expect(created).resolves.toEqual(backupInfo);
  });

  it("should still time out ordinary backup reads", async () => {
    const failure = CoreAPI.settingsBackupList().catch(
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await failure).toEqual(
      expect.objectContaining({ message: "Request timeout" }),
    );
  });

  it("should cancel a running restore when the connection drops", async () => {
    const failure = CoreAPI.settingsBackupRestore(backupInfo.name).catch(
      (error: unknown) => error,
    );
    CoreAPI.handleDisconnect();
    expect(await failure).toBeInstanceOf(RequestCancelledError);
  });

  it("should cancel a running backup when the link moves to a new session", async () => {
    const failure = CoreAPI.settingsBackupCreate().catch(
      (error: unknown) => error,
    );
    const list = CoreAPI.settingsBackupList();
    const listRequestId = lastRequest().id;

    CoreAPI.handleSessionChange();
    expect(await failure).toBeInstanceOf(RequestCancelledError);

    // Requests with a deadline are left to it.
    await CoreAPI.processReceived({
      data: JSON.stringify({ jsonrpc: "2.0", id: listRequestId, result: [] }),
    } as MessageEvent);
    await expect(list).resolves.toEqual([]);
  });
});
