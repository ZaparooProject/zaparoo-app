import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  CoreAPI,
  CoreApiError,
  MalformedCoreResponseError,
} from "../../lib/coreApi";
import { logger } from "../../lib/logger";
import {
  HistoryResponseEntry,
  InboxSeverity,
  LaunchRequest,
} from "../../lib/models";

/**
 * Helper to simulate API response for CoreAPI tests.
 */
function simulateResponse(
  mockSend: ReturnType<typeof vi.fn>,
  result: unknown,
  callIndex: number = 0,
) {
  queueMicrotask(() => {
    if (mockSend.mock.calls[callIndex]) {
      const request = JSON.parse(mockSend.mock.calls[callIndex]![0]);
      const response = {
        jsonrpc: "2.0",
        id: request.id,
        result,
      };
      CoreAPI.processReceived({
        data: JSON.stringify(response),
      } as MessageEvent);
    }
  });
}

function simulateError(
  mockSend: ReturnType<typeof vi.fn>,
  message: string,
  callIndex: number = 0,
  code: number = -32601,
) {
  queueMicrotask(() => {
    if (mockSend.mock.calls[callIndex]) {
      const request = JSON.parse(mockSend.mock.calls[callIndex]![0]);
      const response = {
        jsonrpc: "2.0",
        id: request.id,
        error: { code, message },
      };
      CoreAPI.processReceived({
        data: JSON.stringify(response),
      } as MessageEvent);
    }
  });
}

const mockSend = vi.fn();

describe("CoreAPI API Contract", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    CoreAPI.setSend(mockSend);
    // Mock WebSocket connection as connected so requests are sent immediately
    CoreAPI.setWsInstance({ isConnected: true, send: mockSend } as any);
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllTimers();
    vi.restoreAllMocks();
  });

  describe("API Method Parameters and Return Types", () => {
    it("run method should send correct JSON-RPC format", () => {
      // Test parameter validation without async complexity
      CoreAPI.run({ text: "**launch.system:snes" }).catch(() => {});

      expect(mockSend).toHaveBeenCalledWith(
        expect.stringContaining('"method":"run"'),
      );

      const sentData = JSON.parse(mockSend.mock.calls[0]![0]);
      expect(sentData.params).toEqual({ text: "**launch.system:snes" });
    });

    it("run should reject with the Core error category and leave reporting to callers", async () => {
      const errorSpy = vi.spyOn(logger, "error");
      const promise = CoreAPI.run({ text: "**launch.system:snes" });
      const request = JSON.parse(mockSend.mock.calls[0]![0]);

      await CoreAPI.processReceived({
        data: JSON.stringify({
          jsonrpc: "2.0",
          id: request.id,
          error: {
            code: 1,
            message: "media not found",
            data: { category: "media_not_found" },
          },
        }),
      } as MessageEvent);

      const error = await promise.catch((e: unknown) => e);
      expect(error).toBeInstanceOf(CoreApiError);
      expect(error).toMatchObject({
        message: "media not found",
        code: 1,
        category: "media_not_found",
      });
      expect(errorSpy).not.toHaveBeenCalled();
    });

    it("write should reject Core write failures without reporting them", async () => {
      const errorSpy = vi.spyOn(logger, "error");
      const promise = CoreAPI.write({ text: "**launch.system:snes" });
      simulateError(mockSend, "error writing to reader", 0, 1);

      await expect(promise).rejects.toBeInstanceOf(CoreApiError);
      expect(errorSpy).not.toHaveBeenCalled();
    });

    it("screenshot should reject Core failures without reporting them", async () => {
      const errorSpy = vi.spyOn(logger, "error");
      const promise = CoreAPI.screenshot();
      simulateError(
        mockSend,
        "screenshot failed: operation not supported on this platform",
        0,
        1,
      );

      await expect(promise).rejects.toBeInstanceOf(CoreApiError);
      expect(errorSpy).not.toHaveBeenCalled();
    });

    it("mediaBrowse should send scoped cursor parameters", async () => {
      const promise = CoreAPI.mediaBrowse({
        path: "/roms/SNES",
        systems: ["SNES"],
        maxResults: 100,
        cursor: "next-page",
      });
      simulateResponse(mockSend, {
        path: "/roms/SNES",
        entries: [],
        totalFiles: 0,
      });

      await expect(promise).resolves.toEqual({
        path: "/roms/SNES",
        entries: [],
        totalFiles: 0,
      });
      expect(JSON.parse(mockSend.mock.calls[0]![0])).toEqual(
        expect.objectContaining({
          method: "media.browse",
          params: {
            path: "/roms/SNES",
            systems: ["SNES"],
            maxResults: 100,
            cursor: "next-page",
          },
        }),
      );
    });

    it("mediaBrowseIndex should preserve opaque browse scope", async () => {
      const promise = CoreAPI.mediaBrowseIndex({
        path: "/roms/SNES",
        systems: ["SNES"],
        sort: "name-asc",
      });
      simulateResponse(mockSend, {
        scheme: "latin",
        totalFiles: 1,
        groups: [
          { key: "A", label: "A", count: 1, cursor: "opaque", offset: 0 },
        ],
      });

      await expect(promise).resolves.toEqual(
        expect.objectContaining({ scheme: "latin" }),
      );
      expect(JSON.parse(mockSend.mock.calls[0]![0]).method).toBe(
        "media.browse.index",
      );
    });

    it("mediaMetaUpdate and uploads should send their Core methods and params", async () => {
      const info = {
        uploadId: "upload-1",
        purpose: "media-image",
        size: 4,
        received: 0,
        chunkSize: 131072,
        finished: false,
      };
      const calls: [() => Promise<unknown>, string, unknown][] = [
        [
          () =>
            CoreAPI.mediaMetaUpdate({
              system: "SNES",
              path: "/roms/game.sfc",
              media: { name: "Game", tags: { year: null } },
            }),
          "media.meta.update",
          {
            system: "SNES",
            path: "/roms/game.sfc",
            media: { name: "Game", tags: { year: null } },
          },
        ],
        [
          () =>
            CoreAPI.uploadsBegin({
              purpose: "media-image",
              size: 4,
              sha256: "ab",
            }),
          "uploads.begin",
          { purpose: "media-image", size: 4, sha256: "ab" },
        ],
        [
          () =>
            CoreAPI.uploadsChunk({
              uploadId: "upload-1",
              offset: 0,
              data: "AQIDBA==",
            }),
          "uploads.chunk",
          { uploadId: "upload-1", offset: 0, data: "AQIDBA==" },
        ],
        [
          () => CoreAPI.uploadsStatus("upload-1"),
          "uploads.status",
          { uploadId: "upload-1" },
        ],
        [
          () => CoreAPI.uploadsFinish("upload-1"),
          "uploads.finish",
          { uploadId: "upload-1" },
        ],
        [
          () => CoreAPI.uploadsCancel("upload-1"),
          "uploads.cancel",
          { uploadId: "upload-1" },
        ],
      ];

      for (const [index, [call, method, params]] of calls.entries()) {
        const promise = call();
        simulateResponse(
          mockSend,
          method === "media.meta.update"
            ? { media: { path: "/roms/game.sfc" } }
            : info,
          index,
        );
        await promise;
        expect(JSON.parse(mockSend.mock.calls[index]![0])).toEqual(
          expect.objectContaining({ method, params }),
        );
      }
    });

    it("mediaMeta and mediaImage should use media IDs and image sizing", async () => {
      const metaPromise = CoreAPI.mediaMeta({ mediaId: 42 });
      simulateResponse(mockSend, { media: { path: "/roms/game.sfc" } });
      await expect(metaPromise).resolves.toEqual({
        media: { path: "/roms/game.sfc" },
      });

      const imagePromise = CoreAPI.mediaImage({
        mediaId: 42,
        imageTypes: ["boxart", "image"],
        maxSize: 512,
      });
      simulateResponse(
        mockSend,
        {
          contentType: "image/webp",
          extension: "webp",
          data: "AAAA",
          typeTag: "property:image-boxart",
        },
        1,
      );
      await expect(imagePromise).resolves.toEqual(
        expect.objectContaining({ typeTag: "property:image-boxart" }),
      );

      expect(JSON.parse(mockSend.mock.calls[0]![0])).toEqual(
        expect.objectContaining({
          method: "media.meta",
          params: { mediaId: 42 },
        }),
      );
      expect(JSON.parse(mockSend.mock.calls[1]![0])).toEqual(
        expect.objectContaining({
          method: "media.image",
          params: {
            mediaId: 42,
            imageTypes: ["boxart", "image"],
            maxSize: 512,
          },
        }),
      );
    });

    it("mediaImage should not report missing artwork", async () => {
      const errorSpy = vi.spyOn(logger, "error");
      const warnSpy = vi.spyOn(logger, "warn");
      const promise = CoreAPI.mediaImage({
        system: "Jaguar",
        path: "/media/fat/games/Jaguar/SFDX.rom",
      });
      simulateError(
        mockSend,
        'no image found for media: system="Jaguar" path="/media/fat/games/Jaguar/SFDX.rom"',
        0,
        -32000,
      );

      await expect(promise).rejects.toThrow("no image found for media");
      expect(errorSpy).not.toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalledWith(
        "Media image unavailable:",
        expect.any(Error),
      );
    });

    it.each(["media not found: SNES/Games/Mario.sfc", "system not found: PC"])(
      "mediaImage should not report unindexed media: %s",
      async (message) => {
        const errorSpy = vi.spyOn(logger, "error");
        const warnSpy = vi.spyOn(logger, "warn");
        const promise = CoreAPI.mediaImage({
          system: "SNES",
          path: "Games/Mario.sfc",
        });
        simulateError(mockSend, message, 0, 1);

        await expect(promise).rejects.toThrow(message);
        expect(errorSpy).not.toHaveBeenCalled();
        expect(warnSpy).toHaveBeenCalledWith(
          "Media image unavailable:",
          expect.any(Error),
        );
      },
    );

    it("mediaTagsUpdate should mutate favorite by media ID", async () => {
      const promise = CoreAPI.mediaTagsUpdate({
        mediaId: 42,
        add: ["user:favorite"],
      });
      simulateResponse(mockSend, {
        tags: [{ type: "user", tag: "favorite" }],
      });

      await expect(promise).resolves.toEqual({
        tags: [{ type: "user", tag: "favorite" }],
      });
      expect(JSON.parse(mockSend.mock.calls[0]![0])).toEqual(
        expect.objectContaining({
          method: "media.tags.update",
          params: { mediaId: 42, add: ["user:favorite"] },
        }),
      );
    });

    it("mediaTagsUpdate should reject a non-delivered update", async () => {
      const promise = CoreAPI.mediaTagsUpdate({
        mediaId: 42,
        add: ["user:favorite"],
      });

      CoreAPI.reset();

      await expect(promise).rejects.toThrow("cancelled");
    });

    it("mediaBrowse should reject an aborted response as cancellation", async () => {
      const controller = new AbortController();
      const promise = CoreAPI.mediaBrowse(
        { systems: ["SNES"] },
        controller.signal,
      );

      controller.abort();

      await expect(promise).rejects.toThrow("cancelled");
    });

    it("mediaGenerate should send correct JSON-RPC format", () => {
      CoreAPI.mediaGenerate({ systems: ["snes"] }).catch(() => {});

      expect(mockSend).toHaveBeenCalledWith(
        expect.stringContaining('"method":"media.generate"'),
      );

      const sentData = JSON.parse(mockSend.mock.calls[0]![0]);
      expect(sentData.params).toEqual({ systems: ["snes"] });
    });

    it("settings should send correct JSON-RPC format", () => {
      CoreAPI.settings().catch(() => {});

      expect(mockSend).toHaveBeenCalledWith(
        expect.stringContaining('"method":"settings"'),
      );

      const sentData = JSON.parse(mockSend.mock.calls[0]![0]);
      expect(sentData.method).toBe("settings");
    });

    it("mappings should request read-only entries when enabled", async () => {
      const promise = CoreAPI.mappings({ includeReadOnly: true });
      simulateResponse(mockSend, { mappings: [] });
      await promise;

      const sentData = JSON.parse(mockSend.mock.calls[0]![0]);
      expect(sentData.method).toBe("mappings");
      expect(sentData.params).toEqual({ includeReadOnly: true });
    });

    it("mediaGenerateResume should send correct JSON-RPC format", async () => {
      const promise = CoreAPI.mediaGenerateResume();
      simulateResponse(mockSend, null);
      await promise;

      const sentData = JSON.parse(mockSend.mock.calls[0]![0]);
      expect(sentData.method).toBe("media.generate.resume");
      expect(sentData.params).toBeUndefined();
    });

    it("mediaCleanOrphans should return deleted count", async () => {
      const promise = CoreAPI.mediaCleanOrphans();
      simulateResponse(mockSend, { deleted: 12 });

      await expect(promise).resolves.toEqual({ deleted: 12 });
      const sentData = JSON.parse(mockSend.mock.calls[0]![0]);
      expect(sentData.method).toBe("media.clean.orphans");
      expect(sentData.params).toBeUndefined();
    });

    it("mediaTags should not report a cancelled request as an error", async () => {
      const errorSpy = vi.spyOn(logger, "error");
      const promise = CoreAPI.mediaTags();
      simulateError(mockSend, "Request cancelled: connection reset");

      await expect(promise).rejects.toThrow("connection reset");
      expect(errorSpy).not.toHaveBeenCalled();
    });

    it("mediaTags should not report unsupported API errors", async () => {
      const errorSpy = vi.spyOn(logger, "error");
      const warnSpy = vi.spyOn(logger, "warn");
      const promise = CoreAPI.mediaTags();
      simulateError(mockSend, "Method not found");

      await expect(promise).rejects.toThrow("Method not found");
      expect(errorSpy).not.toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalledWith(
        "Media tags API call failed:",
        expect.any(Error),
        {
          category: "api",
          action: "mediaTags",
          severity: "warning",
        },
      );
    });

    it("mediaTags should report malformed Core responses as recoverable warnings", async () => {
      const warnSpy = vi.spyOn(logger, "warn");
      const promise = CoreAPI.mediaTags();
      const request = JSON.parse(mockSend.mock.calls[0]![0]);

      await CoreAPI.processReceived({
        data: `{"jsonrpc":"2.0","id":"${request.id}","result":{"tags":[`,
      } as MessageEvent);

      await expect(promise).rejects.toBeInstanceOf(MalformedCoreResponseError);
      expect(warnSpy).toHaveBeenCalledWith(
        "Media tags API call failed:",
        expect.any(MalformedCoreResponseError),
        expect.objectContaining({
          category: "api",
          action: "mediaTags",
          severity: "warning",
          requestId: request.id,
        }),
      );
    });

    it("mediaGenerate should not report missing database setup errors", async () => {
      const errorSpy = vi.spyOn(logger, "error");
      const warnSpy = vi.spyOn(logger, "warn");
      const promise = CoreAPI.mediaGenerate();
      simulateError(
        mockSend,
        "failed to get optimization status during indexing check: failed to get optimization status: no such table: DBConfig",
      );

      await expect(promise).rejects.toThrow("no such table: DBConfig");
      expect(errorSpy).not.toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalledWith(
        "Media generate API call failed:",
        expect.any(Error),
        {
          category: "api",
          action: "mediaGenerate",
          severity: "warning",
        },
      );
    });

    it("mediaGenerate should not report insufficient disk space", async () => {
      const errorSpy = vi.spyOn(logger, "error");
      const promise = CoreAPI.mediaGenerate();
      simulateError(
        mockSend,
        "insufficient disk space for indexing: 42 MB free, need at least 500 MB",
        0,
        1,
      );

      await expect(promise).rejects.toThrow("insufficient disk space");
      expect(errorSpy).not.toHaveBeenCalled();
    });

    it("mediaGenerate should report unexpected API errors with context", async () => {
      const errorSpy = vi.spyOn(logger, "error");
      const promise = CoreAPI.mediaGenerate();
      simulateError(mockSend, "indexer crashed", 0, -32000);

      await expect(promise).rejects.toThrow("indexer crashed");
      expect(errorSpy).toHaveBeenCalledWith(
        "Media generate API call failed:",
        expect.any(Error),
        {
          category: "api",
          action: "mediaGenerate",
          severity: "error",
        },
      );
    });

    it("scrapers should return available scraper metadata", async () => {
      const promise = CoreAPI.scrapers();
      simulateResponse(mockSend, {
        scrapers: [
          {
            id: "gamelist.xml",
            name: "ES gamelist.xml",
            supportedSystems: ["snes"],
          },
        ],
      });

      await expect(promise).resolves.toEqual({
        scrapers: [
          {
            id: "gamelist.xml",
            name: "ES gamelist.xml",
            supportedSystems: ["snes"],
          },
        ],
      });
      expect(JSON.parse(mockSend.mock.calls[0]![0]).method).toBe("scrapers");
    });

    it("mediaScrape should send selected scraper parameters", async () => {
      const promise = CoreAPI.mediaScrape({
        scraperId: "gamelist.xml",
        systems: ["snes"],
        force: true,
      });
      simulateResponse(mockSend, null);
      await promise;

      const sentData = JSON.parse(mockSend.mock.calls[0]![0]);
      expect(sentData.method).toBe("media.scrape");
      expect(sentData.params).toEqual({
        scraperId: "gamelist.xml",
        systems: ["snes"],
        force: true,
      });
    });

    it("mediaScrapeStatus should return scraper progress", async () => {
      const status = {
        scraperId: "gamelist.xml",
        systemId: "snes",
        processed: 1,
        total: 2,
        matched: 1,
        skipped: 0,
        totalScraped: 12,
        scraping: true,
        done: false,
        paused: false,
      };
      const promise = CoreAPI.mediaScrapeStatus();
      simulateResponse(mockSend, status);

      await expect(promise).resolves.toEqual(status);
      expect(JSON.parse(mockSend.mock.calls[0]![0]).method).toBe(
        "media.scrape.status",
      );
    });

    it("mediaScrapeCancel and resume should return Core messages", async () => {
      const cancelPromise = CoreAPI.mediaScrapeCancel();
      simulateResponse(mockSend, { message: "scraping cancelled" });
      await expect(cancelPromise).resolves.toEqual({
        message: "scraping cancelled",
      });

      const resumePromise = CoreAPI.mediaScrapeResume();
      simulateResponse(mockSend, { message: "Media scraping resumed" }, 1);
      await expect(resumePromise).resolves.toEqual({
        message: "Media scraping resumed",
      });

      expect(JSON.parse(mockSend.mock.calls[0]![0]).method).toBe(
        "media.scrape.cancel",
      );
      expect(JSON.parse(mockSend.mock.calls[1]![0]).method).toBe(
        "media.scrape.resume",
      );
    });
  });

  describe("Error Handling", () => {
    it("should handle timeout errors", async () => {
      vi.useFakeTimers();

      const promise = CoreAPI.version();

      // Fast-forward time to trigger timeout
      vi.advanceTimersByTime(30000);

      await expect(promise).rejects.toThrow("Request timeout");

      // Clean up any remaining timers
      vi.clearAllTimers();
      vi.useRealTimers();
    });
  });

  describe("Notification Processing", () => {
    it("should process notifications correctly", async () => {
      const notificationData = {
        jsonrpc: "2.0",
        method: "tokens.added",
        params: {
          type: "nfc",
          uid: "12345",
          text: "test",
          data: "abcdef",
          scanTime: "2024-09-24T17:49:42.938167429+08:00",
        },
      };

      const messageEvent = new MessageEvent("message", {
        data: JSON.stringify(notificationData),
      });

      const result = await CoreAPI.processReceived(messageEvent);

      expect(result).toEqual({
        method: "tokens.added",
        params: notificationData.params,
      });
    });
  });

  describe("Run Parameter Flexibility", () => {
    it("should allow launching with only text parameter", () => {
      const textOnlyRequest: LaunchRequest = {
        text: "**launch.system:snes",
      };

      CoreAPI.run(textOnlyRequest).catch(() => {});

      expect(mockSend).toHaveBeenCalledOnce();
      const sentData = JSON.parse(mockSend.mock.calls[0]![0]);
      expect(sentData.params).toEqual({
        text: "**launch.system:snes",
      });
    });

    it("should allow launching with type parameter from zaparoo-core API", () => {
      const requestWithType: LaunchRequest = {
        type: "nfc",
        text: "**launch.system:snes",
      };

      CoreAPI.run(requestWithType).catch(() => {});

      expect(mockSend).toHaveBeenCalledOnce();
      const sentData = JSON.parse(mockSend.mock.calls[0]![0]);
      expect(sentData.params).toEqual({
        type: "nfc",
        text: "**launch.system:snes",
      });
    });
  });

  describe("History API Response", () => {
    it("should handle history response with complete data fields", async () => {
      const historyResponse = {
        entries: [
          {
            time: "2024-09-24T17:49:42.938167429+08:00",
            type: "nfc",
            uid: "abc123",
            text: "**launch.system:snes",
            data: "04a1b2c3",
            success: true,
          },
        ],
      };

      const resultPromise = CoreAPI.history();
      simulateResponse(mockSend, historyResponse);

      const result = await resultPromise;
      const entry: HistoryResponseEntry = result.entries[0]!;

      expect(entry.type).toBe("nfc");
      expect(entry.data).toBe("04a1b2c3");
      expect(entry.time).toBe("2024-09-24T17:49:42.938167429+08:00");
      expect(entry.uid).toBe("abc123");
      expect(entry.text).toBe("**launch.system:snes");
      expect(entry.success).toBe(true);
    });

    it("should return an empty list when Core reports no history as null", async () => {
      const resultPromise = CoreAPI.history();
      simulateResponse(mockSend, { entries: null });

      await expect(resultPromise).resolves.toEqual({ entries: [] });
    });
  });

  describe("Additional Method JSON-RPC Format", () => {
    it("confirm should send correct JSON-RPC format and resolve", async () => {
      const resultPromise = CoreAPI.confirm();
      simulateResponse(mockSend, null);

      await expect(resultPromise).resolves.toBeUndefined();
      const sentData = JSON.parse(mockSend.mock.calls[0]![0]);
      expect(sentData.method).toBe("confirm");
      expect(sentData.params).toBeUndefined();
    });

    it("mappingsReload should send correct JSON-RPC format", () => {
      CoreAPI.mappingsReload().catch(() => {});

      expect(mockSend).toHaveBeenCalledOnce();
      const sentData = JSON.parse(mockSend.mock.calls[0]![0]);
      expect(sentData.jsonrpc).toBe("2.0");
      expect(sentData.method).toBe("mappings.reload");
      expect(sentData.id).toBeDefined();
    });

    it("mediaActiveUpdate should send correct JSON-RPC format", () => {
      const params = {
        systemId: "test-system",
        mediaPath: "/path/to/media",
        mediaName: "Test Media",
      };

      CoreAPI.mediaActiveUpdate(params).catch(() => {});

      expect(mockSend).toHaveBeenCalledOnce();
      expect(mockSend).toHaveBeenCalledWith(
        expect.stringContaining('"method":"media.active.update"'),
      );
    });

    it("inbox should send correct JSON-RPC format and resolve messages", async () => {
      const inboxResponse = {
        messages: [
          {
            id: 1,
            title: "Update available",
            severity: InboxSeverity.Info,
            createdAt: "2026-05-19T10:00:00.000Z",
          },
        ],
      };

      const resultPromise = CoreAPI.inbox();
      simulateResponse(mockSend, inboxResponse);

      await expect(resultPromise).resolves.toEqual(inboxResponse);
      const sentData = JSON.parse(mockSend.mock.calls[0]![0]);
      expect(sentData.method).toBe("inbox");
      expect(sentData.params).toBeUndefined();
    });

    it("inboxDelete should send id param and resolve", async () => {
      const resultPromise = CoreAPI.inboxDelete({ id: 42 });
      simulateResponse(mockSend, null);

      await expect(resultPromise).resolves.toBeUndefined();
      const sentData = JSON.parse(mockSend.mock.calls[0]![0]);
      expect(sentData.method).toBe("inbox.delete");
      expect(sentData.params).toEqual({ id: 42 });
    });

    it("inboxClear should send correct JSON-RPC format and resolve", async () => {
      const resultPromise = CoreAPI.inboxClear();
      simulateResponse(mockSend, null);

      await expect(resultPromise).resolves.toBeUndefined();
      const sentData = JSON.parse(mockSend.mock.calls[0]![0]);
      expect(sentData.method).toBe("inbox.clear");
      expect(sentData.params).toBeUndefined();
    });
  });
});
