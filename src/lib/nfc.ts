import { Capacitor, type PluginListenerHandle } from "@capacitor/core";
import {
  Nfc,
  type NfcTag,
  type NfcTagScannedEvent,
  NfcTagTechType,
} from "./nativeNfc";
import { logger } from "./logger";
import { isAppPreviewEnabled } from "./appPreviewStore";
import { simulateNfcOperation } from "./nfcPreview";
import {
  NfcCancelledError,
  NfcSessionBusyError,
  NfcUnformattedTagError,
  NfcFormatError,
  NfcTransientError,
  NfcVerificationError,
  isExpectedNfcError,
  wrapNfcError,
} from "./errors";
import {
  createNdefTextRecord,
  decodeNdefRecordText,
  extractNdefFromType2Tlv,
  int2hex,
  parseFirstNdefRecord,
  verifyNdefTextMatches,
} from "./ndef";

export { int2char, int2hex } from "./ndef";

export enum Status {
  Success,
  Error,
  Cancelled,
}

export interface TagInfo {
  rawTag: NfcTag | null;
  tag: Tag | null;
}

export interface Result {
  status: Status;
  info: TagInfo;
}

export const sessionManager = {
  shouldRestart: false,
  setShouldRestart: (value: boolean) => {
    sessionManager.shouldRestart = value;
  },
  launchOnScan: true,
  setLaunchOnScan: (value: boolean) => {
    sessionManager.launchOnScan = value;
  },
  isScanning: false,
  setIsScanning: (value: boolean) => {
    sessionManager.isScanning = value;
  },
};

export interface Tag {
  uid: string;
  text: string;
  /** Toy type Core matches mappings on, e.g. "Amiibo". */
  type?: string;
  /** Lowercase hex of the toy memory Core matches mappings on. */
  data?: string;
}

// iOS enforces its own ~60s scan sheet timeout; Android reader-mode sessions
// stay open indefinitely, so we bound them ourselves.
const ANDROID_SESSION_TIMEOUT_MS = 60000;

// Owner token for the currently active scan session. Prevents two callers from
// starting overlapping native sessions and stops one session's cleanup from
// clobbering another's isScanning state.
let activeSessionToken: symbol | null = null;

// Unwinds the active session with a cancellation. Set by withNfcSession so
// cancelSession() can deterministically release the session instead of relying
// on the native scanSessionCanceled event (not guaranteed on Android).
let activeSessionCancel: (() => void) | null = null;

/**
 * Test-only helper: clears the module-level session lock so an unfinished
 * session in one test cannot block sessions in the next.
 */
export function __resetNfcSessionState(): void {
  activeSessionToken = null;
  activeSessionCancel = null;
  sessionManager.setIsScanning(false);
}

/**
 * Wait for the active session (if any) to finish releasing its lock.
 * Polls on short timers rather than microtasks so native Capacitor callbacks
 * (listener removal, session teardown) get macrotask turns to complete.
 */
export async function waitForSessionRelease(
  timeoutMs = 2000,
): Promise<boolean> {
  const start = Date.now();
  while (activeSessionToken !== null) {
    if (Date.now() - start >= timeoutMs) {
      return false;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return true;
}

async function stopScanSessionSafely(): Promise<void> {
  try {
    await Nfc.stopScanSession();
  } catch (error) {
    logger.debug("Failed to stop NFC scan session:", error);
  }
}

/**
 * Session context handed to withNfcSession handlers so multi-read operations
 * (e.g. post-write verification) can consume further tag events from the same
 * native session.
 */
interface NfcSessionContext {
  /**
   * Resolve with the next nfcTagScanned event arriving AFTER this call, or
   * null on timeout or session teardown. Events are not buffered.
   */
  waitForNextTag(timeoutMs: number): Promise<NfcTagScannedEvent | null>;
  /**
   * Start capturing nfcTagScanned events now and return a waiter resolving
   * with the first one received since this call, even if it arrived before
   * the waiter was invoked, or null on timeout or session teardown. Use when
   * the next tag event can race a native call that is still in flight.
   */
  captureNextTag(): (timeoutMs: number) => Promise<NfcTagScannedEvent | null>;
}

interface WithNfcSessionOptions<T> {
  /**
   * When the handler rejects, a returned message stops the iOS scan sheet
   * with that error text instead of dismissing it silently.
   */
  iosErrorMessageFor?: (error: unknown) => string | undefined;
  /**
   * When the handler resolves, a returned message still stops the iOS scan
   * sheet with that error text, for an operation that read the tag but then
   * failed on its own terms.
   */
  iosErrorMessageForResult?: (result: T) => string | undefined;
  /** Text the iOS scan sheet shows while it waits for a tag. */
  alertMessage?: string;
}

async function stopScanSessionWithError(errorMessage: string): Promise<void> {
  try {
    await Nfc.stopScanSession({ errorMessage });
  } catch (error) {
    logger.debug("Failed to stop NFC scan session:", error);
  }
}

/**
 * Helper function to manage NFC scan session lifecycle with proper listener cleanup.
 * This ensures all listeners are removed after the operation completes, preventing memory leaks.
 * Rejects with NfcSessionBusyError if another session is already active.
 */
async function withNfcSession<T>(
  handler: (
    event: NfcTagScannedEvent,
    session: NfcSessionContext,
  ) => Promise<T>,
  options?: WithNfcSessionOptions<T>,
): Promise<T> {
  if (activeSessionToken !== null) {
    throw new NfcSessionBusyError();
  }
  const sessionToken = Symbol("nfcSession");
  activeSessionToken = sessionToken;

  return new Promise((resolve, reject) => {
    let listeners: PluginListenerHandle[] = [];
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    let settled = false;
    let handlerStarted = false;
    let pendingWaiter: {
      resolve: (event: NfcTagScannedEvent | null) => void;
      timer: ReturnType<typeof setTimeout>;
    } | null = null;
    let tagCapture: { event: NfcTagScannedEvent | null } | null = null;

    const resolvePendingWaiter = (event: NfcTagScannedEvent | null) => {
      if (!pendingWaiter) return;
      const waiter = pendingWaiter;
      pendingWaiter = null;
      clearTimeout(waiter.timer);
      waiter.resolve(event);
    };

    const ownsActiveSession = () =>
      !settled && activeSessionToken === sessionToken;

    const cleanup = async () => {
      if (timeoutId !== undefined) {
        clearTimeout(timeoutId);
        timeoutId = undefined;
      }
      // Unblock a handler waiting on another tag event; it will observe the
      // settled session and its late return value gets discarded.
      resolvePendingWaiter(null);
      // Remove listeners BEFORE releasing the session lock - a successor
      // session may start the moment the lock frees, and this session's
      // listeners must not still be attached when it does. Native listener
      // removal is best-effort: one rejected handle must not strand the lock or
      // leave the operation promise unsettled.
      const sessionListeners = listeners;
      listeners = [];
      try {
        const removalResults = await Promise.allSettled(
          sessionListeners.map(async (listener) => listener.remove()),
        );
        for (const result of removalResults) {
          if (result.status === "rejected") {
            logger.error(
              "Failed to remove NFC session listener",
              result.reason,
              {
                category: "nfc",
                action: "removeSessionListener",
                severity: "warning",
              },
            );
          }
        }
      } finally {
        if (activeSessionToken === sessionToken) {
          activeSessionToken = null;
          activeSessionCancel = null;
          sessionManager.setIsScanning(false);
        }
      }
    };

    const handleError = async (error: unknown) => {
      if (settled) return;
      settled = true;
      await cleanup();
      reject(error);
    };

    // Settle path for handler results: mark settled BEFORE stopping the native
    // session so the scanSessionCanceled/scanSessionError events our own stop
    // call triggers cannot win the race and mask the handler's outcome.
    const settleFromHandler = async (
      stop: () => Promise<void>,
      finish: () => void,
    ) => {
      if (settled) return;
      settled = true;
      await stop();
      await cleanup();
      finish();
    };

    activeSessionCancel = () => {
      void handleError(new NfcCancelledError());
    };

    const sessionContext: NfcSessionContext = {
      waitForNextTag: (timeoutMs) =>
        new Promise<NfcTagScannedEvent | null>((resolveWait) => {
          if (settled) {
            resolveWait(null);
            return;
          }
          const timer = setTimeout(() => {
            if (pendingWaiter && pendingWaiter.resolve === resolveWait) {
              pendingWaiter = null;
            }
            resolveWait(null);
          }, timeoutMs);
          pendingWaiter = { resolve: resolveWait, timer };
        }),
      captureNextTag: () => {
        const capture: { event: NfcTagScannedEvent | null } = { event: null };
        tagCapture = capture;
        return async (timeoutMs) => {
          try {
            if (settled) return null;
            if (capture.event) return capture.event;
            return await sessionContext.waitForNextTag(timeoutMs);
          } finally {
            if (tagCapture === capture) {
              tagCapture = null;
            }
          }
        };
      },
    };

    const setupAndStartScan = async () => {
      try {
        // Register all listeners and store their handles before starting the scan session.
        // This prevents a race condition where native events could fire before listener handles
        // are stored, which would cause cleanup() to fail and reintroduce the memory leak.
        const nfcTagScannedHandle = await Nfc.addListener(
          "nfcTagScanned",
          async (event) => {
            if (!ownsActiveSession()) return;

            // iOS polls again after a write and reports the held tag again;
            // re-running the handler would repeat its side effects (e.g.
            // double-write), so later events only feed waiters.
            if (handlerStarted) {
              if (tagCapture && !tagCapture.event) {
                tagCapture.event = event;
              }
              resolvePendingWaiter(event);
              return;
            }
            handlerStarted = true;
            try {
              const result = await handler(event, sessionContext);
              const resultErrorMessage =
                options?.iosErrorMessageForResult?.(result);
              await settleFromHandler(
                resultErrorMessage !== undefined
                  ? () => stopScanSessionWithError(resultErrorMessage)
                  : stopScanSessionSafely,
                () => resolve(result),
              );
            } catch (error) {
              const wrappedError = wrapNfcError(error);
              if (isExpectedNfcError(wrappedError)) {
                logger.debug("Expected NFC operation failure:", wrappedError);
              } else {
                logger.error("NFC operation error:", wrappedError, {
                  category: "nfc",
                  action: "nfcTagScanned",
                  stack:
                    wrappedError instanceof Error
                      ? wrappedError.stack
                      : undefined,
                });
              }
              const iosErrorMessage =
                options?.iosErrorMessageFor?.(wrappedError);
              const stop =
                iosErrorMessage !== undefined
                  ? () => stopScanSessionWithError(iosErrorMessage)
                  : stopScanSessionSafely;
              await settleFromHandler(stop, () => reject(wrappedError));
            }
          },
        );

        const scanCanceledHandle = await Nfc.addListener(
          "scanSessionCanceled",
          async () => {
            if (!ownsActiveSession()) return;
            await stopScanSessionSafely();
            await handleError(new NfcCancelledError());
          },
        );

        const scanErrorHandle = await Nfc.addListener(
          "scanSessionError",
          async (err) => {
            if (!ownsActiveSession()) return;
            const wrappedError = wrapNfcError(err);
            if (isExpectedNfcError(wrappedError)) {
              logger.debug("Expected NFC scan session failure:", wrappedError);
            } else {
              logger.error("NFC scan session error:", wrappedError, {
                category: "nfc",
                action: "scanSessionError",
                message: wrappedError.message,
                stack:
                  wrappedError instanceof Error
                    ? wrappedError.stack
                    : undefined,
              });
            }
            await stopScanSessionSafely();
            await handleError(wrappedError);
          },
        );

        // Store all listener handles for cleanup
        listeners.push(
          nfcTagScannedHandle,
          scanCanceledHandle,
          scanErrorHandle,
        );

        sessionManager.setIsScanning(true);
        // Now it's safe to start the scan session
        if (options?.alertMessage) {
          await Nfc.startScanSession({ alertMessage: options.alertMessage });
        } else {
          await Nfc.startScanSession();
        }

        if (Capacitor.getPlatform() === "android") {
          timeoutId = setTimeout(() => {
            if (!ownsActiveSession()) return;
            void stopScanSessionSafely();
            void handleError(
              new NfcCancelledError("NFC scan session timed out"),
            );
          }, ANDROID_SESSION_TIMEOUT_MS);
        }
      } catch (setupError) {
        const wrappedError = wrapNfcError(setupError);
        // If setup fails (e.g., NFC not enabled), clean up and reject
        settled = true;
        await cleanup();
        reject(wrappedError);
      }
    };

    setupAndStartScan();
  });
}

export function readNfcEvent(event: NfcTagScannedEvent): Tag | null {
  if (!event.nfcTag || !event.nfcTag.id) {
    return null;
  }

  let text = "";
  if (event.nfcTag.message && event.nfcTag.message.records.length > 0) {
    const ndef = event.nfcTag.message.records[0];
    if (ndef) {
      text = decodeNdefRecordText(ndef);
    }
  }

  return { uid: int2hex(event.nfcTag.id), text: text };
}

/**
 * Dev app preview: stands in for a local read session so the scan UI can be
 * exercised in a browser. Holds the session lock and registers a canceller so
 * cancelSession() stops a simulated scan exactly like a real one.
 */
async function previewReadSession(): Promise<Result> {
  if (activeSessionToken !== null) {
    throw new NfcSessionBusyError();
  }
  const sessionToken = Symbol("nfcPreviewSession");
  activeSessionToken = sessionToken;
  const controller = new AbortController();
  activeSessionCancel = () => controller.abort();
  sessionManager.setIsScanning(true);
  // Bounded like a real reader-mode session, so a simulated scan nobody
  // cancels cannot hold the session lock for the rest of the page's life.
  const timeoutId = setTimeout(
    () => controller.abort(),
    ANDROID_SESSION_TIMEOUT_MS,
  );

  try {
    return await simulateNfcOperation({
      read: true,
      signal: controller.signal,
    });
  } catch (error) {
    if (error instanceof NfcCancelledError) {
      return {
        status: Status.Cancelled,
        info: {
          rawTag: null,
          tag: null,
        },
      };
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
    if (activeSessionToken === sessionToken) {
      activeSessionToken = null;
      activeSessionCancel = null;
      sessionManager.setIsScanning(false);
    }
  }
}

// Toy tags, matched the way Core's nfctag package does. Bytes 9-15 of an
// Amiibo are an internal byte, the static lock bytes and its capability
// container.
const AMIIBO_HEADER = [0x48, 0x0f, 0xe0, 0xf1, 0x10, 0xff, 0xee];
const AMIIBO_HEADER_OFFSET = 9;
const AMIIBO_ID_PAGE = 21;
const AMIIBO_ID_BYTES = 8;
// The start of user memory on a Lego Dimensions tag. Its NDEF TLV length is
// part of the match, so the data Core expects (page 4 through the end of the
// NDEF TLV, in 16-byte blocks) is always two blocks.
const LEGO_DIMENSIONS_HEADER = [
  0x01, 0x03, 0xa0, 0x0c, 0x34, 0x03, 0x13, 0xd1, 0x01, 0x0f, 0x54, 0x02, 0x65,
  0x6e,
];
const LEGO_DIMENSIONS_DATA_BYTES = 32;

function startsWith(bytes: number[], prefix: number[], offset = 0): boolean {
  return prefix.every((value, i) => bytes[offset + i] === value);
}

function toHex(bytes: number[]): string {
  return bytes.map((b) => b.toString(16).padStart(2, "0")).join("");
}

interface ToyTag {
  type: string;
  data: string;
}

async function readToyFromPages(
  readPage: (page: number) => Promise<number[]>,
): Promise<ToyTag | null> {
  const header = await readPage(0);
  if (header.length < T2_READ_RESPONSE_BYTES) return null;

  if (startsWith(header, AMIIBO_HEADER, AMIIBO_HEADER_OFFSET)) {
    const id = await readPage(AMIIBO_ID_PAGE);
    if (id.length < AMIIBO_ID_BYTES) return null;
    return { type: "Amiibo", data: toHex(id.slice(0, AMIIBO_ID_BYTES)) };
  }

  const memory = [...(await readPage(T2_FIRST_DATA_PAGE))];
  if (!startsWith(memory, LEGO_DIMENSIONS_HEADER)) return null;
  while (memory.length < LEGO_DIMENSIONS_DATA_BYTES) {
    const page =
      T2_FIRST_DATA_PAGE + Math.floor(memory.length / T2_BYTES_PER_PAGE);
    const block = await readPage(page);
    if (block.length < T2_READ_RESPONSE_BYTES) return null;
    memory.push(...block);
  }
  return {
    type: "LegoDimensions",
    data: toHex(memory.slice(0, LEGO_DIMENSIONS_DATA_BYTES)),
  };
}

/**
 * Read an Amiibo or Lego Dimensions toy over raw Type 2 READ commands. Core
 * matches toys by type and memory, not by NDEF text. Any failure, including a
 * tag that rejects the READ command, means the tag is not a toy. On iOS this
 * must run inside the nfcTagScanned handler, while the tag is connected.
 */
async function readToyTag(nfcTag: NfcTag): Promise<ToyTag | null> {
  const techTypes = nfcTag.techTypes ?? [];
  const platform = Capacitor.getPlatform();
  try {
    if (platform === "ios") {
      if (!techTypes.includes(NfcTagTechType.MifareUltralight)) return null;
      return await readToyFromPages(async (page) => {
        const { response } = await Nfc.transceive({
          techType: NfcTagTechType.MifareUltralight,
          data: [T2_READ_COMMAND, page],
        });
        return response;
      });
    }
    if (platform === "android") {
      if (!techTypes.includes(NfcTagTechType.NfcA)) return null;
      await Nfc.connect({ techType: NfcTagTechType.NfcA });
      try {
        return await readToyFromPages(async (page) => {
          const { response } = await Nfc.transceive({
            data: [T2_READ_COMMAND, page],
          });
          return response;
        });
      } finally {
        try {
          await Nfc.close();
        } catch {
          // The tag may already have left the field.
        }
      }
    }
  } catch (error) {
    logger.debug("Toy tag read skipped:", error);
  }
  return null;
}

/** The tag from a scan event, with toy type and data when it is a toy. */
async function readScannedTag(event: NfcTagScannedEvent): Promise<Tag | null> {
  const tag = readNfcEvent(event);
  if (!tag) return null;
  const toy = await readToyTag(event.nfcTag);
  // A toy's NDEF text (Lego Dimensions has some) is not ZapScript.
  return toy ? { uid: tag.uid, text: "", ...toy } : tag;
}

export async function readTag(): Promise<Result> {
  if (isAppPreviewEnabled()) {
    return previewReadSession();
  }

  try {
    return await withNfcSession<Result>(async (event) => {
      return {
        status: Status.Success,
        info: {
          rawTag: event.nfcTag,
          tag: await readScannedTag(event),
        },
      };
    });
  } catch (error) {
    // Handle cancellation as a successful result with Cancelled status
    if (error instanceof NfcCancelledError) {
      return {
        status: Status.Cancelled,
        info: {
          rawTag: null,
          tag: null,
        },
      };
    }
    throw error;
  }
}

export type TagLaunchOutcome =
  | { ok: true }
  | {
      ok: false;
      /** Shown on the iOS scan sheet as it closes. */ errorMessage: string;
    };

export interface ReadTagAndLaunchOptions {
  /** Shown on the iOS scan sheet while it waits for a tag. */
  alertMessage?: string;
  /** Shown on the iOS scan sheet while the launch runs. */
  launchingMessage: string;
}

// After the app ends an iOS session, the sheet shows its result and only then
// reports the session invalidated. Never wait longer than this for that.
export const IOS_SHEET_SETTLE_TIMEOUT_MS = 4000;

/**
 * Wait for iOS to report the scan sheet gone after the app ended the session.
 * The listeners are attached before the session is stopped so the report
 * cannot be missed.
 */
function watchSheetSettled(): {
  settled: () => Promise<void>;
} {
  let done: () => void = () => {};
  const closed = new Promise<void>((resolve) => {
    done = resolve;
  });
  // Settled one by one, so a listener that did register is still removed
  // when the other one failed to.
  const handles = Promise.allSettled([
    Nfc.addListener("scanSessionCanceled", () => done()),
    Nfc.addListener("scanSessionError", () => done()),
  ]).then((results) => {
    const registered: PluginListenerHandle[] = [];
    for (const result of results) {
      if (result.status === "fulfilled") {
        registered.push(result.value);
      } else {
        logger.debug("Failed to watch NFC sheet dismissal:", result.reason);
        done();
      }
    }
    return registered;
  });
  return {
    settled: async () => {
      const timer = setTimeout(done, IOS_SHEET_SETTLE_TIMEOUT_MS);
      try {
        await closed;
      } finally {
        clearTimeout(timer);
        const registered = await handles;
        await Promise.allSettled(registered.map((h) => h.remove()));
      }
    },
  };
}

/**
 * Read a tag and run `launch` while the session is still open, so the iOS
 * scan sheet says it is launching and closes with the launch's outcome
 * instead of closing the moment the tag is read. Resolves once the session
 * has ended and, on iOS, the sheet has settled. Cancelled sessions resolve
 * with `Status.Cancelled` and never launch.
 */
export async function readTagAndLaunch(
  launch: (tag: Tag) => Promise<TagLaunchOutcome>,
  options: ReadTagAndLaunchOptions,
): Promise<Result> {
  if (isAppPreviewEnabled()) {
    const result = await previewReadSession();
    if (result.status === Status.Success && result.info.tag) {
      await launch(result.info.tag);
    }
    return result;
  }

  let outcome: TagLaunchOutcome | null = null;
  let sheet: ReturnType<typeof watchSheetSettled> | null = null;
  // Set once the session is over. The handler can still be between awaits
  // then (a cancelled sheet), and must not launch or watch a sheet that has
  // already gone.
  let ended = false;
  try {
    const result = await withNfcSession<Result>(
      async (event) => {
        const tag = await readScannedTag(event);
        if (tag && !ended) {
          try {
            await Nfc.setAlertMessage({ message: options.launchingMessage });
          } catch (error) {
            logger.debug("Failed to set NFC alert message:", error);
          }
          if (!ended) {
            try {
              outcome = await launch(tag);
            } catch (error) {
              logger.debug("Tag launch callback failed:", error);
              outcome = { ok: false, errorMessage: "" };
            }
          }
        }
        if (Capacitor.getPlatform() === "ios" && !ended) {
          sheet = watchSheetSettled();
        }
        return {
          status: Status.Success,
          info: { rawTag: event.nfcTag, tag },
        };
      },
      {
        alertMessage: options.alertMessage,
        iosErrorMessageForResult: () =>
          outcome && !outcome.ok && outcome.errorMessage !== ""
            ? outcome.errorMessage
            : undefined,
      },
    );
    await (sheet as ReturnType<typeof watchSheetSettled> | null)?.settled();
    return result;
  } catch (error) {
    ended = true;
    // Handle cancellation as a successful result with Cancelled status
    if (error instanceof NfcCancelledError) {
      return {
        status: Status.Cancelled,
        info: {
          rawTag: null,
          tag: null,
        },
      };
    }
    throw error;
  }
}

/**
 * Checks if an error is related to NFC tag formatting failures.
 * Used to show user-friendly error messages in the UI.
 */
export function isFormatRelatedError(error: unknown): boolean {
  // Check typed error first
  if (
    error instanceof NfcFormatError ||
    error instanceof NfcUnformattedTagError
  ) {
    return true;
  }
  // Fallback for native plugin errors we haven't wrapped yet
  if (!(error instanceof Error)) return false;
  const msg = error.message.toLowerCase();
  return (
    msg.includes("unknown error") ||
    msg.includes("an unknown error has occurred") ||
    msg.includes("only one tagtechnology") ||
    msg.includes("format")
  );
}

// How long iOS waits for the still-held tag to be re-scanned (the native
// plugin polls again 0.5s after a write) before giving up on verification.
// A missing read-back is NOT treated as a write failure.
export const WRITE_VERIFY_TIMEOUT_MS = 5000;

export interface WriteTagOptions {
  verifyTimeoutMs?: number;
  /**
   * Android: called once a blank tag has been NDEF formatted and must be
   * presented again before the write can run.
   */
  onRetapRequired?: () => void;
  ios?: {
    /** Shown in the iOS scan sheet while the post-write read-back runs. */
    verifyingMessage?: string;
    /** Shown in the iOS scan sheet when verification fails. */
    verifyFailedMessage?: string;
  };
}

type VerifyOutcome =
  | { kind: "verified"; event?: NfcTagScannedEvent }
  | { kind: "skipped"; reason: string }
  | { kind: "failed"; error: NfcVerificationError };

// NFC Forum Type 2 tag READ command: returns 16 bytes (4 pages); user data
// starts at page 4.
const T2_READ_COMMAND = 0x30;
const T2_FIRST_DATA_PAGE = 4;
const T2_LAST_PAGE = 0xff;
const T2_BYTES_PER_PAGE = 4;
const T2_READ_RESPONSE_BYTES = 16;
const VERIFY_MAX_BYTES = 1024;

/**
 * Read back the tag over raw NfcA transceive and compare the stored NDEF text
 * record against the written text. Tags that cannot be read this way (non
 * Type 2, unsupported READ command) skip verification rather than fail it.
 */
async function verifyWrittenTagAndroid(
  expectedText: string,
): Promise<VerifyOutcome> {
  try {
    await Nfc.connect({ techType: NfcTagTechType.NfcA });
  } catch (error) {
    logger.debug("Write verification connect failed:", error);
    return { kind: "skipped", reason: "connect-failed" };
  }

  try {
    const bytes: number[] = [];
    let firstRead = true;
    while (bytes.length < VERIFY_MAX_BYTES) {
      const page =
        T2_FIRST_DATA_PAGE + Math.floor(bytes.length / T2_BYTES_PER_PAGE);
      if (page > T2_LAST_PAGE) {
        return { kind: "skipped", reason: "capacity-cap" };
      }
      let response: number[];
      try {
        ({ response } = await Nfc.transceive({
          data: [T2_READ_COMMAND, page],
        }));
      } catch (error) {
        logger.debug("Write verification read failed:", error);
        // A first-read failure means the tag rejects the Type 2 READ command
        // (e.g. Mifare Classic); a later one means the tag was lost mid-read.
        // Neither is evidence the write failed.
        return {
          kind: "skipped",
          reason: firstRead ? "read-unsupported" : "read-interrupted",
        };
      }
      firstRead = false;
      bytes.push(...response);

      const extracted = extractNdefFromType2Tlv(bytes);
      if (extracted.kind === "no-ndef" || extracted.kind === "empty") {
        return {
          kind: "failed",
          error: new NfcVerificationError(
            `NFC write verification failed: tag contains ${
              extracted.kind === "empty"
                ? "an empty NDEF message"
                : "no NDEF message"
            }`,
            extracted.kind === "empty" ? "empty" : "no-ndef",
          ),
        };
      }
      if (extracted.kind === "found") {
        if (!parseFirstNdefRecord(extracted.ndef)) {
          return {
            kind: "failed",
            error: new NfcVerificationError(
              "NFC write verification failed: tag NDEF message is unparseable",
              "unparseable",
            ),
          };
        }
        if (verifyNdefTextMatches(extracted.ndef, expectedText)) {
          return { kind: "verified" };
        }
        return {
          kind: "failed",
          error: new NfcVerificationError(
            "NFC write verification failed: tag data does not match written data",
            "mismatch",
          ),
        };
      }
      // need-more: a short READ response with an incomplete TLV means we
      // cannot get further data - treat as inconclusive.
      if (response.length < T2_READ_RESPONSE_BYTES) {
        return { kind: "skipped", reason: "read-interrupted" };
      }
    }
    return { kind: "skipped", reason: "capacity-cap" };
  } finally {
    try {
      await Nfc.close();
    } catch {
      // Ignore close errors - connection may already be closed
    }
  }
}

/**
 * Wait for the still-held tag to be re-scanned by iOS's restarted polling and
 * compare the freshly read NDEF text against the written text. Timing out or
 * losing the session is inconclusive, not a failure.
 */
async function verifyWrittenTagIos(
  session: NfcSessionContext,
  writtenUid: string,
  expectedText: string,
  timeoutMs: number,
  verifyingMessage?: string,
): Promise<VerifyOutcome> {
  // iOS reports the written tag again shortly after the write; capture it
  // even if it arrives while the alert message is still being set.
  let waitForTag = session.captureNextTag();
  if (verifyingMessage) {
    try {
      await Nfc.setAlertMessage({ message: verifyingMessage });
    } catch (error) {
      logger.debug("Failed to set NFC alert message:", error);
    }
  }

  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      return { kind: "skipped", reason: "verify-timeout" };
    }
    const event = await waitForTag(remaining);
    waitForTag = session.waitForNextTag;
    if (!event) {
      return { kind: "skipped", reason: "verify-timeout" };
    }
    const tag = readNfcEvent(event);
    if (!tag || tag.uid !== writtenUid) {
      // A different (or unreadable) tag was presented; keep waiting for the
      // written one until the deadline.
      continue;
    }
    if (tag.text === expectedText) {
      return { kind: "verified", event };
    }
    return {
      kind: "failed",
      error: new NfcVerificationError(
        tag.text === ""
          ? "NFC write verification failed: tag contains an empty NDEF message"
          : "NFC write verification failed: tag data does not match written data",
        tag.text === "" ? "empty" : "mismatch",
      ),
    };
  }
}

/**
 * Convert a failed pre-write format into the typed error the write UI shows,
 * reporting it once unless the tag simply left the field.
 */
function formatBeforeWriteError(
  formatError: unknown,
  event: NfcTagScannedEvent,
): NfcFormatError {
  const wrappedError = wrapNfcError(formatError);
  if (wrappedError instanceof NfcTransientError) {
    logger.debug("Tag lost while formatting before write:", wrappedError);
  } else {
    logger.error("NFC format before write failed", wrappedError, {
      category: "nfc",
      action: "formatBeforeWrite",
      severity: "warning",
      techTypes: event.nfcTag?.techTypes,
    });
  }
  return wrappedError instanceof NfcFormatError
    ? wrappedError
    : new NfcFormatError(wrappedError.message, wrappedError);
}

/**
 * Android: NDEF format a blank tag, then wait for it to be presented again.
 *
 * The write cannot follow on the same tap. The plugin resolves Ndef against the
 * tech list captured at discovery, so writing to the same tag handle still
 * reports it as unformatted, and a failed format leaves NdefFormatable
 * connected, so every further call on that handle fails with "Only one
 * TagTechnology can be connected at a time". Format once and let the caller
 * write to the fresh handle from the next scan.
 */
async function formatAndWaitForRetap(
  event: NfcTagScannedEvent,
  session: NfcSessionContext,
  onRetapRequired?: () => void,
): Promise<NfcTagScannedEvent> {
  logger.log("Tag not NDEF formatted, formatting before write...");
  // Capture before formatting: the next scan can be dispatched as soon as the
  // native format releases the tag, before the format call resolves in JS.
  const waitForRetap = session.captureNextTag();
  try {
    await Nfc.format();
  } catch (formatError) {
    throw formatBeforeWriteError(formatError, event);
  }
  logger.log("Tag formatted, waiting for it to be presented again");
  onRetapRequired?.();
  // The Android session timeout bounds this wait; cancelling or timing out
  // the session resolves it with null.
  const retapEvent = await waitForRetap(ANDROID_SESSION_TIMEOUT_MS);
  if (!retapEvent) {
    throw new NfcCancelledError();
  }
  return retapEvent;
}

export async function writeTag(
  text: string,
  options?: WriteTagOptions,
): Promise<Result> {
  const record = createNdefTextRecord(text);
  const verifyTimeoutMs = options?.verifyTimeoutMs ?? WRITE_VERIFY_TIMEOUT_MS;

  // Runs after a successful native write: read the tag back, compare against
  // the requested text, and only then build the success result. Throws
  // NfcVerificationError when the read-back shows the write did not stick.
  const finishWrite = async (
    event: NfcTagScannedEvent,
    session: NfcSessionContext,
  ): Promise<Result> => {
    const platform = Capacitor.getPlatform();
    let outcome: VerifyOutcome;
    if (platform === "android") {
      outcome = await verifyWrittenTagAndroid(text);
    } else if (platform === "ios") {
      outcome = await verifyWrittenTagIos(
        session,
        int2hex(event.nfcTag?.id ?? []),
        text,
        verifyTimeoutMs,
        options?.ios?.verifyingMessage,
      );
    } else {
      outcome = { kind: "skipped", reason: "platform-unsupported" };
    }

    if (outcome.kind === "failed") {
      throw outcome.error;
    }
    if (outcome.kind === "skipped") {
      logger.log(`write verification skipped: ${outcome.reason}`);
    } else {
      logger.log("write verification passed");
    }

    const resultEvent =
      outcome.kind === "verified" && outcome.event ? outcome.event : event;
    return {
      status: Status.Success,
      info: {
        rawTag: resultEvent.nfcTag,
        tag: readNfcEvent(resultEvent),
      },
    };
  };

  try {
    return await withNfcSession<Result>(
      async (event, session) => {
        try {
          await Nfc.write({ message: { records: [record] } });
          logger.log("write success");
        } catch (writeError) {
          const wrappedError = wrapNfcError(writeError);
          if (
            !(wrappedError instanceof NfcUnformattedTagError) ||
            Capacitor.getPlatform() !== "android"
          ) {
            throw wrappedError;
          }

          const retapEvent = await formatAndWaitForRetap(
            event,
            session,
            options?.onRetapRequired,
          );
          try {
            await Nfc.write({ message: { records: [record] } });
            logger.log("Write after format successful");
          } catch (retapWriteError) {
            const wrappedRetapError = wrapNfcError(retapWriteError);
            if (!(wrappedRetapError instanceof NfcUnformattedTagError)) {
              throw wrappedRetapError;
            }
            const formattedUid = int2hex(event.nfcTag?.id ?? []);
            if (int2hex(retapEvent.nfcTag?.id ?? []) !== formattedUid) {
              // A different blank tag was presented; it was never formatted.
              throw wrappedRetapError;
            }
            // Same tag, rediscovered with a fresh tech list, but the format
            // did not take.
            logger.error(
              "NFC tag still unformatted after format",
              wrappedRetapError,
              {
                category: "nfc",
                action: "formatBeforeWrite",
                severity: "warning",
                techTypes: retapEvent.nfcTag?.techTypes,
              },
            );
            throw new NfcFormatError(
              wrappedRetapError.message,
              wrappedRetapError,
            );
          }
          return finishWrite(retapEvent, session);
        }
        return finishWrite(event, session);
      },
      {
        iosErrorMessageFor: (error) =>
          error instanceof NfcVerificationError
            ? options?.ios?.verifyFailedMessage
            : undefined,
      },
    );
  } catch (error) {
    if (error instanceof NfcCancelledError) {
      return {
        status: Status.Cancelled,
        info: {
          rawTag: null,
          tag: null,
        },
      };
    }
    throw error;
  }
}

export async function formatTag(): Promise<Result> {
  try {
    return await withNfcSession<Result>(async (event) => {
      await Nfc.format();
      logger.log("format success");
      return {
        status: Status.Success,
        info: {
          rawTag: event.nfcTag,
          tag: readNfcEvent(event),
        },
      };
    });
  } catch (error) {
    if (error instanceof NfcCancelledError) {
      return {
        status: Status.Cancelled,
        info: {
          rawTag: null,
          tag: null,
        },
      };
    }
    throw error;
  }
}

export async function eraseTag(): Promise<Result> {
  try {
    return await withNfcSession<Result>(async (event) => {
      await Nfc.erase();
      logger.log("erase success");
      return {
        status: Status.Success,
        info: {
          rawTag: event.nfcTag,
          tag: readNfcEvent(event),
        },
      };
    });
  } catch (error) {
    if (error instanceof NfcCancelledError) {
      return {
        status: Status.Cancelled,
        info: {
          rawTag: null,
          tag: null,
        },
      };
    }
    throw error;
  }
}

export async function readRaw(): Promise<Result> {
  if (isAppPreviewEnabled()) {
    return previewReadSession();
  }

  try {
    return await withNfcSession<Result>(async (event) => {
      logger.log("read raw success");
      return {
        status: Status.Success,
        info: {
          rawTag: event.nfcTag,
          tag: readNfcEvent(event),
        },
      };
    });
  } catch (error) {
    if (error instanceof NfcCancelledError) {
      return {
        status: Status.Cancelled,
        info: {
          rawTag: null,
          tag: null,
        },
      };
    }
    throw error;
  }
}

export async function makeReadOnly(): Promise<Result> {
  try {
    return await withNfcSession<Result>(async (event) => {
      await Nfc.makeReadOnly();
      logger.log("make read only success");
      return {
        status: Status.Success,
        info: {
          rawTag: event.nfcTag,
          tag: readNfcEvent(event),
        },
      };
    });
  } catch (error) {
    if (error instanceof NfcCancelledError) {
      return {
        status: Status.Cancelled,
        info: {
          rawTag: null,
          tag: null,
        },
      };
    }
    throw error;
  }
}

export async function cancelSession() {
  let supported = false;
  try {
    supported = (await Nfc.isSupported()).nfc;
  } catch (error) {
    // isSupported rejects on web / when the bridge is unavailable
    logger.debug("NFC support check failed during cancel:", error);
  }
  if (supported) {
    // Stop the native session first. On iOS this also fires the
    // scanSessionCanceled event; the explicit unwind below covers Android,
    // where stopping does not emit an event. Do NOT call removeAllListeners()
    // as it would globally remove ALL NFC listeners, breaking encapsulation
    // and potentially affecting other code.
    await stopScanSessionSafely();
  }
  // Deterministically unwind the active JS session even when native stopping
  // is unsupported or fails (no-op if none, and the settled guard makes a
  // duplicate native cancel event harmless).
  activeSessionCancel?.();
}
