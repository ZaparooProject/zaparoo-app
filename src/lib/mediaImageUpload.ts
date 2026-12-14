import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import {
  CoreAPI,
  CoreApiError,
  isRequestCancelledError,
  isTransientApiConnectionError,
} from "@/lib/coreApi";
import { base64Encode } from "@/lib/crypto/base64";
import { UPLOAD_PURPOSE_MEDIA_IMAGE, type UploadInfo } from "@/lib/models";
import { ConnectionState, useStatusStore } from "@/lib/store";

/** Core's limits for a `media-image` upload. */
export const MEDIA_IMAGE_MAX_BYTES = 10 * 1024 * 1024;
export const MEDIA_IMAGE_MAX_PIXELS = 4096 * 4096;
/** Longest edge of an image the App redraws before sending. */
export const MEDIA_IMAGE_REENCODE_MAX_EDGE = 2048;

const PASS_THROUGH_TYPES = new Set(["image/png", "image/gif", "image/webp"]);
const RECONNECT_TIMEOUT_MS = 30_000;
const MAX_RECOVERIES = 5;

export type MediaImageErrorReason =
  | "unsupported-image"
  | "needs-pairing"
  | "upload-failed";

export class MediaImageUploadError extends Error {
  constructor(
    public readonly reason: MediaImageErrorReason,
    options?: { cause?: unknown },
  ) {
    super(`Media image upload failed: ${reason}`, options);
    this.name = "MediaImageUploadError";
  }
}

export function isMediaImageUploadError(
  error: unknown,
): error is MediaImageUploadError {
  return error instanceof MediaImageUploadError;
}

/**
 * Whether a picked image must be redrawn before Core takes it. PNG, GIF and
 * WebP within Core's limits go up as they are, keeping transparency and
 * animation. A JPEG is always redrawn: Core ignores its EXIF orientation, and
 * a phone photo's EXIF can carry where it was taken.
 */
export function mediaImageNeedsReencode(image: {
  type: string;
  size: number;
  width: number;
  height: number;
}): boolean {
  return !(
    PASS_THROUGH_TYPES.has(image.type) &&
    image.size <= MEDIA_IMAGE_MAX_BYTES &&
    image.width * image.height <= MEDIA_IMAGE_MAX_PIXELS
  );
}

/** Size to redraw an image at: the long edge at most the redraw limit. */
export function mediaImageReencodeSize(
  width: number,
  height: number,
): { width: number; height: number } {
  const scale = Math.min(
    1,
    MEDIA_IMAGE_REENCODE_MAX_EDGE / Math.max(width, height),
  );
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

function readBlobBytes(blob: Blob): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error ?? new Error("read failed"));
    reader.readAsArrayBuffer(blob);
  });
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("image could not be decoded"));
    image.src = url;
  });
}

function canvasBlob(
  canvas: HTMLCanvasElement,
  type: string,
  quality?: number,
): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

/**
 * Turns a picked file into bytes Core accepts, redrawing it when needed.
 * Throws `unsupported-image` when the browser cannot decode it (HEIC on some
 * Android WebViews) or the result is still too large.
 */
export async function prepareMediaImage(file: Blob): Promise<Uint8Array> {
  const url = URL.createObjectURL(file);
  try {
    let image: HTMLImageElement;
    try {
      image = await loadImage(url);
    } catch (error) {
      throw new MediaImageUploadError("unsupported-image", { cause: error });
    }
    const width = image.naturalWidth;
    const height = image.naturalHeight;
    if (
      !mediaImageNeedsReencode({
        type: file.type,
        size: file.size,
        width,
        height,
      })
    ) {
      return await readBlobBytes(file);
    }

    const size = mediaImageReencodeSize(width, height);
    const canvas = document.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    const context = canvas.getContext("2d");
    if (!context) throw new MediaImageUploadError("unsupported-image");
    // Drawing an <img> applies its EXIF orientation, so the pixels come out
    // upright and the EXIF is left behind.
    context.drawImage(image, 0, 0, size.width, size.height);

    let blob: Blob | null = null;
    if (file.type === "image/png") {
      // Keep a large PNG's transparency when it still fits.
      blob = await canvasBlob(canvas, "image/png");
      if (blob && blob.size > MEDIA_IMAGE_MAX_BYTES) blob = null;
    }
    if (!blob) {
      if (file.type === "image/png") {
        context.globalCompositeOperation = "destination-over";
        context.fillStyle = "#ffffff";
        context.fillRect(0, 0, size.width, size.height);
      }
      blob = await canvasBlob(canvas, "image/jpeg", 0.9);
    }
    if (!blob || blob.size === 0 || blob.size > MEDIA_IMAGE_MAX_BYTES) {
      throw new MediaImageUploadError("unsupported-image");
    }
    return await readBlobBytes(blob);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function errorCategory(error: unknown): string | undefined {
  return error instanceof CoreApiError ? error.category : undefined;
}

/** Maps a failed upload call to what the user can do about it. */
export function mediaImageUploadError(error: unknown): MediaImageUploadError {
  if (isMediaImageUploadError(error)) return error;
  switch (errorCategory(error)) {
    case "forbidden":
      return new MediaImageUploadError("needs-pairing", { cause: error });
    case "too_large":
    case "invalid_params":
      return new MediaImageUploadError("unsupported-image", { cause: error });
    default:
      return new MediaImageUploadError("upload-failed", { cause: error });
  }
}

function isConnectionLoss(error: unknown): boolean {
  return isRequestCancelledError(error) || isTransientApiConnectionError(error);
}

function waitForConnection(signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const connected = () =>
      useStatusStore.getState().connectionState === ConnectionState.CONNECTED;
    if (connected()) {
      resolve();
      return;
    }
    const done = (error?: unknown) => {
      clearTimeout(timer);
      unsubscribe();
      signal?.removeEventListener("abort", onAbort);
      if (error) reject(error);
      else resolve();
    };
    const onAbort = () => done(signal?.reason);
    const timer = setTimeout(
      () => done(new Error("Request requires active connection")),
      RECONNECT_TIMEOUT_MS,
    );
    const unsubscribe = useStatusStore.subscribe(() => {
      if (connected()) done();
    });
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Sends an image to Core in chunks and returns the finished upload's ID for
 * media.meta.update. A dropped connection resumes from where Core says the
 * upload got to; an upload Core lost (restart, idle timeout) starts over once.
 */
export async function uploadMediaImage(
  bytes: Uint8Array,
  options: {
    signal?: AbortSignal;
    onProgress?: (fraction: number) => void;
  } = {},
): Promise<string> {
  const { signal, onProgress } = options;
  const hash = bytesToHex(sha256(bytes));
  const begin = () =>
    CoreAPI.uploadsBegin(
      {
        purpose: UPLOAD_PURPOSE_MEDIA_IMAGE,
        size: bytes.length,
        sha256: hash,
      },
      signal,
    );

  let info: UploadInfo | null = null;
  let finished = false;
  let restarted = false;
  let recoveries = 0;

  const recover = async (error: unknown): Promise<UploadInfo> => {
    signal?.throwIfAborted();
    if (recoveries >= MAX_RECOVERIES) throw error;
    const category = errorCategory(error);
    if (!info) {
      // Lost before Core answered begin: there is no upload to resume, so
      // ask for a new one. A refusal stays final.
      if (!isConnectionLoss(error)) throw error;
      recoveries++;
      await waitForConnection(signal);
      try {
        return await begin();
      } catch (beginError) {
        return recover(beginError);
      }
    }
    recoveries++;
    if (isConnectionLoss(error)) {
      await waitForConnection(signal);
    } else if (category !== "conflict" && category !== "not_found") {
      throw error;
    }
    try {
      return category === "not_found"
        ? await restart(error)
        : await CoreAPI.uploadsStatus(info.uploadId, signal);
    } catch (statusError) {
      if (errorCategory(statusError) === "not_found") {
        return restart(statusError);
      }
      // A drop during the status check gets the rest of the retry budget.
      return recover(statusError);
    }
  };

  const restart = async (error: unknown): Promise<UploadInfo> => {
    if (restarted) throw error;
    restarted = true;
    return begin();
  };

  try {
    try {
      info = await begin();
    } catch (error) {
      info = await recover(error);
    }
    onProgress?.(0);
    while (!finished) {
      signal?.throwIfAborted();
      const current: UploadInfo = info;
      try {
        if (current.received < current.size) {
          const end = Math.min(
            current.received + current.chunkSize,
            current.size,
          );
          info = await CoreAPI.uploadsChunk(
            {
              uploadId: current.uploadId,
              offset: current.received,
              data: base64Encode(bytes.subarray(current.received, end)),
            },
            signal,
          );
          onProgress?.(info.received / info.size);
        } else if (!current.finished) {
          info = await CoreAPI.uploadsFinish(current.uploadId, signal);
          finished = info.finished;
        } else {
          finished = true;
        }
      } catch (error) {
        info = await recover(error);
      }
    }
    return info.uploadId;
  } catch (error) {
    if (signal?.aborted) throw signal.reason ?? error;
    throw mediaImageUploadError(error);
  } finally {
    if (info && !finished) {
      // Best effort: Core drops an idle session after ten minutes anyway.
      void CoreAPI.uploadsCancel(info.uploadId).catch(() => undefined);
    }
  }
}
