import { beforeEach, describe, expect, it, vi } from "vitest";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { CoreAPI, CoreApiError } from "@/lib/coreApi";
import type { UploadInfo } from "@/lib/models";
import { ConnectionState, useStatusStore } from "@/lib/store";
import {
  MEDIA_IMAGE_MAX_BYTES,
  MediaImageUploadError,
  mediaImageNeedsReencode,
  mediaImageReencodeSize,
  uploadMediaImage,
} from "@/lib/mediaImageUpload";

const BYTES = new Uint8Array([1, 2, 3, 4, 5]);

function info(overrides: Partial<UploadInfo> = {}): UploadInfo {
  return {
    uploadId: "upload-1",
    purpose: "media-image",
    size: BYTES.length,
    received: 0,
    chunkSize: 2,
    finished: false,
    ...overrides,
  };
}

function coreError(category: string) {
  return new CoreApiError(category, -32000, { category });
}

/** Core's side of the chunk calls: append the bytes at the offset it expects. */
function acceptChunks(start = 0) {
  let received = start;
  return vi
    .spyOn(CoreAPI, "uploadsChunk")
    .mockImplementation(async ({ offset, data }) => {
      if (offset !== received) throw coreError("conflict");
      received += atob(data).length;
      return info({ received });
    });
}

describe("uploadMediaImage", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useStatusStore.setState({ connectionState: ConnectionState.CONNECTED });
    vi.spyOn(CoreAPI, "uploadsCancel").mockResolvedValue();
    vi.spyOn(CoreAPI, "uploadsFinish").mockResolvedValue(
      info({ received: BYTES.length, finished: true }),
    );
  });

  it("sends the image in Core-sized chunks and finishes it", async () => {
    const begin = vi.spyOn(CoreAPI, "uploadsBegin").mockResolvedValue(info());
    const chunk = acceptChunks();
    const progress: number[] = [];

    await expect(
      uploadMediaImage(BYTES, { onProgress: (value) => progress.push(value) }),
    ).resolves.toBe("upload-1");

    expect(begin).toHaveBeenCalledWith(
      {
        purpose: "media-image",
        size: BYTES.length,
        sha256: bytesToHex(sha256(BYTES)),
      },
      undefined,
    );
    expect(chunk.mock.calls.map(([params]) => params.offset)).toEqual([
      0, 2, 4,
    ]);
    expect(progress).toEqual([0, 0.4, 0.8, 1]);
    expect(CoreAPI.uploadsFinish).toHaveBeenCalledWith("upload-1", undefined);
    expect(CoreAPI.uploadsCancel).not.toHaveBeenCalled();
  });

  it("resumes from Core's offset after the connection drops", async () => {
    vi.spyOn(CoreAPI, "uploadsBegin").mockResolvedValue(info());
    const accept = acceptChunks();
    let dropped = false;
    accept.mockImplementationOnce(async () => info({ received: 2 }));
    accept.mockImplementationOnce(async () => {
      dropped = true;
      useStatusStore.setState({
        connectionState: ConnectionState.RECONNECTING,
      });
      throw new Error("Request requires active connection");
    });
    const status = vi
      .spyOn(CoreAPI, "uploadsStatus")
      .mockResolvedValue(info({ received: 2 }));
    accept.mockImplementation(async ({ offset, data }) =>
      info({ received: offset + atob(data).length }),
    );

    const upload = uploadMediaImage(BYTES);
    await vi.waitFor(() => expect(dropped).toBe(true));
    expect(status).not.toHaveBeenCalled();
    useStatusStore.setState({ connectionState: ConnectionState.CONNECTED });

    await expect(upload).resolves.toBe("upload-1");
    expect(status).toHaveBeenCalledWith("upload-1", undefined);
    expect(accept.mock.calls.map(([params]) => params.offset)).toEqual([
      0, 2, 2, 4,
    ]);
  });

  it("asks for a new upload when the connection drops before begin answers", async () => {
    const begin = vi
      .spyOn(CoreAPI, "uploadsBegin")
      .mockImplementationOnce(async () => {
        useStatusStore.setState({
          connectionState: ConnectionState.RECONNECTING,
        });
        throw new Error("Request requires active connection");
      })
      .mockResolvedValue(info());
    acceptChunks();

    const upload = uploadMediaImage(BYTES);
    await vi.waitFor(() => expect(begin).toHaveBeenCalledTimes(1));
    useStatusStore.setState({ connectionState: ConnectionState.CONNECTED });

    await expect(upload).resolves.toBe("upload-1");
    expect(begin).toHaveBeenCalledTimes(2);
  });

  it("keeps a refused begin final", async () => {
    const begin = vi
      .spyOn(CoreAPI, "uploadsBegin")
      .mockRejectedValue(coreError("busy"));

    await expect(uploadMediaImage(BYTES)).rejects.toMatchObject({
      reason: "upload-failed",
    });
    expect(begin).toHaveBeenCalledTimes(1);
  });

  it("retries the status check when the connection drops again", async () => {
    vi.spyOn(CoreAPI, "uploadsBegin").mockResolvedValue(info());
    const accept = acceptChunks();
    accept.mockImplementationOnce(async () => {
      throw new Error("Request requires active connection");
    });
    const status = vi
      .spyOn(CoreAPI, "uploadsStatus")
      .mockRejectedValueOnce(new Error("Request requires active connection"))
      .mockResolvedValue(info());

    await expect(uploadMediaImage(BYTES)).resolves.toBe("upload-1");
    expect(status).toHaveBeenCalledTimes(2);
  });

  it("starts over once when Core lost the upload", async () => {
    const begin = vi
      .spyOn(CoreAPI, "uploadsBegin")
      .mockResolvedValueOnce(info())
      .mockResolvedValueOnce(info({ uploadId: "upload-2" }));
    const chunk = vi
      .spyOn(CoreAPI, "uploadsChunk")
      .mockRejectedValueOnce(coreError("not_found"))
      .mockImplementation(async ({ offset, data }) =>
        info({ uploadId: "upload-2", received: offset + atob(data).length }),
      );
    vi.mocked(CoreAPI.uploadsFinish).mockResolvedValue(
      info({ uploadId: "upload-2", received: BYTES.length, finished: true }),
    );

    await expect(uploadMediaImage(BYTES)).resolves.toBe("upload-2");
    expect(begin).toHaveBeenCalledTimes(2);
    expect(chunk.mock.calls.at(1)?.[0]).toEqual(
      expect.objectContaining({ uploadId: "upload-2", offset: 0 }),
    );
  });

  it("gives up when Core loses the upload a second time", async () => {
    vi.spyOn(CoreAPI, "uploadsBegin").mockResolvedValue(info());
    vi.spyOn(CoreAPI, "uploadsChunk").mockRejectedValue(coreError("not_found"));

    await expect(uploadMediaImage(BYTES)).rejects.toMatchObject({
      reason: "upload-failed",
    });
  });

  it("cancels the session on Core when aborted", async () => {
    vi.spyOn(CoreAPI, "uploadsBegin").mockResolvedValue(info());
    const controller = new AbortController();
    vi.spyOn(CoreAPI, "uploadsChunk").mockImplementation(async () => {
      controller.abort(new DOMException("closed", "AbortError"));
      return info({ received: 2 });
    });

    await expect(
      uploadMediaImage(BYTES, { signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(CoreAPI.uploadsCancel).toHaveBeenCalledWith("upload-1");
  });

  it.each([
    ["forbidden", "needs-pairing"],
    ["too_large", "unsupported-image"],
    ["invalid_params", "unsupported-image"],
    ["busy", "upload-failed"],
  ])("explains a %s refusal as %s", async (category, reason) => {
    vi.spyOn(CoreAPI, "uploadsBegin").mockRejectedValue(coreError(category));

    const error = await uploadMediaImage(BYTES).catch((caught) => caught);
    expect(error).toBeInstanceOf(MediaImageUploadError);
    expect(error.reason).toBe(reason);
  });
});

describe("media image preparation", () => {
  it.each([
    ["image/png", 1000, 800, 600, false],
    ["image/gif", 1000, 800, 600, false],
    ["image/webp", 1000, 800, 600, false],
    ["image/jpeg", 1000, 800, 600, true],
    ["image/heic", 1000, 800, 600, true],
    ["image/png", MEDIA_IMAGE_MAX_BYTES + 1, 800, 600, true],
    ["image/png", 1000, 5000, 4000, true],
  ])(
    "redraws a %s of %i bytes at %ix%i: %s",
    (type, size, width, height, expected) => {
      expect(mediaImageNeedsReencode({ type, size, width, height })).toBe(
        expected,
      );
    },
  );

  it("shrinks the long edge to 2048 and keeps the aspect ratio", () => {
    expect(mediaImageReencodeSize(4032, 3024)).toEqual({
      width: 2048,
      height: 1536,
    });
    expect(mediaImageReencodeSize(600, 800)).toEqual({
      width: 600,
      height: 800,
    });
  });
});
