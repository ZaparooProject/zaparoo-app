import { v4 as uuidv4 } from "uuid";
import {
  DEFAULT_DEVICE_PORT,
  parseDeviceEndpoint,
} from "@/lib/devices/endpoint.ts";
import { logger, type ErrorMetadata } from "./logger.ts";
import { RequestCancelledError } from "./errors";
import { isIndexResponse } from "./indexResponse";
import {
  AddMappingRequest,
  AllMappingsParams,
  AllMappingsResponse,
  BackupInfo,
  BackupListItem,
  BackupRestoreResponse,
  BackupStatusResponse,
  RemoteBackupListResponse,
  RemoteBackupRestoreResponse,
  RemoteBackupRunResponse,
  ClientsCurrentResponse,
  ClientsPairStartResponse,
  DeleteInboxRequest,
  type Deck,
  type DeckNewParams,
  type DecksResponse,
  type DeckUpdateParams,
  HistoryResponse,
  InboxResponse,
  InputGamepadRequest,
  InputKeyboardRequest,
  KioskResponse,
  LaunchRequest,
  LogDownloadResponse,
  MediaActiveUpdateRequest,
  MediaControlRequest,
  MediaResponse,
  MediaBrowseIndexParams,
  MediaBrowseIndexResponse,
  MediaBrowseParams,
  MediaBrowseResponse,
  MediaHistoryEntry,
  MediaHistoryParams,
  MediaHistoryResponse,
  MediaHistoryTopParams,
  MediaHistoryTopResponse,
  MediaLookupParams,
  MediaLookupResponse,
  MediaCleanOrphansResponse,
  MediaImageParams,
  MediaImageResponse,
  MediaMetaParams,
  MediaMetaResponse,
  MediaMetaUpdateParams,
  UploadInfo,
  UploadsBeginParams,
  UploadsChunkParams,
  MediaScrapeCancelResponse,
  MediaScrapeParams,
  MediaScrapeResumeResponse,
  MediaTagsResponse,
  MediaTagsUpdateParams,
  MediaTagsUpdateResponse,
  MappingType,
  Method,
  Notification,
  type ActiveProfile,
  type NewProfileRequest,
  type Profile,
  type ProfilesResponse,
  type SwitchProfileRequest,
  type UpdateProfileRequest,
  PlaytimeLimitsConfig,
  PlaytimeLimitsUpdateRequest,
  PlaytimeStatus,
  PlayingResponse,
  PlaylistState,
  ReadersResponse,
  ScrapersResponse,
  ScrapingStatusNotification,
  SearchParams,
  SearchResultGame,
  SearchResultsResponse,
  ScreenshotResponse,
  SettingsAuthClaimRequest,
  SettingsAuthClaimResponse,
  SettingsAuthStatusRequest,
  SettingsAuthStatusResponse,
  SettingsAuthUnlinkResponse,
  RemoteActivityResponse,
  SettingsResponse,
  SystemsParams,
  SystemsResponse,
  LaunchersResponse,
  TokensResponse,
  UpdateMappingRequest,
  UpdateSettingsRequest,
  VersionResponse,
  WriteRequest,
} from "./models";
import { systemIsLaunchable } from "./systemFilters";

export { isIndexResponse };

/**
 * Interface for transport compatibility.
 * Both WebSocketTransport and the old WebSocketManager implement this.
 */
interface TransportLike {
  send(data: string): void;
  readonly isConnected: boolean;
  readonly currentState?: string;
}

const RequestTimeout = 30 * 1000;

interface ApiRequest {
  jsonrpc: string;
  id: string;
  timestamp: number;
  method: string;
  params: unknown;
}

export class CoreApiError extends Error {
  /** Stable failure category from `error.data.category` (Core 2.17+). */
  public readonly category?: string;

  constructor(
    message: string,
    public readonly code: number,
    public readonly data?: unknown,
  ) {
    super(message);
    this.name = "CoreApiError";
    if (isRecord(data) && typeof data.category === "string") {
      this.category = data.category;
    }
  }
}

export class MalformedCoreResponseError extends Error {
  constructor(
    public readonly parseMessage: string,
    public readonly requestId: string | null,
    public readonly dataLength: number,
    public readonly dataPreview: string,
  ) {
    super(`Malformed Core JSON response: ${parseMessage}`);
    this.name = "MalformedCoreResponseError";
  }
}

export function isMalformedCoreResponseError(
  error: unknown,
): error is MalformedCoreResponseError {
  return error instanceof MalformedCoreResponseError;
}

function normalizeMessageData(data: unknown): string {
  if (typeof data === "string") return data;
  if (data instanceof ArrayBuffer) {
    return new TextDecoder().decode(data);
  }
  return String(data);
}

function createSanitizedDataPreview(data: string): string {
  let preview = "";

  for (let index = 0; index < data.length && preview.length < 200; ) {
    const codePoint = data.codePointAt(index) ?? 0;
    const charLength = codePoint > 0xffff ? 2 : 1;
    const char = data.slice(index, index + charLength);

    preview += codePoint <= 31 || codePoint === 127 ? " " : char;
    index += charLength;
  }

  return preview;
}

function extractJsonRpcIdFromMalformedData(data: string): string | null {
  const match = data.match(/"id"\s*:\s*"([^"\\\r\n]{1,128})"/);
  return match?.[1] ?? null;
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasOptionalType(
  value: Record<string, unknown>,
  property: string,
  type: "boolean" | "number" | "string",
): boolean {
  return value[property] === undefined || typeof value[property] === type;
}

function isStringArray(value: unknown): value is string[] {
  return (
    Array.isArray(value) && value.every((entry) => typeof entry === "string")
  );
}

function isBackupListItem(entry: unknown): boolean {
  return (
    isRecord(entry) &&
    typeof entry.name === "string" &&
    typeof entry.createdAt === "string" &&
    typeof entry.size === "number"
  );
}

function isRemoteBackup(entry: unknown): boolean {
  return (
    isRecord(entry) &&
    typeof entry.id === "string" &&
    typeof entry.createdAt === "string" &&
    typeof entry.sizeBytes === "number"
  );
}

function requireArrayPropertyResponse<TResponse>(
  result: unknown,
  property: string,
  responseName: string,
  isValidEntry: (entry: unknown) => boolean,
): TResponse {
  if (!isRecord(result) || !Array.isArray(result[property])) {
    throw new Error(
      `Invalid ${responseName} response: ${property} must be an array`,
    );
  }
  const entries = result[property];
  const validEntries = entries.filter(isValidEntry);
  const invalidEntryCount = entries.length - validEntries.length;
  if (invalidEntryCount > 0) {
    logger.error(
      "Invalid Core response entries:",
      new Error(
        `Filtered ${invalidEntryCount} invalid ${property} entries from ${responseName} response`,
      ),
      {
        category: "api",
        action: "validateResponse",
        severity: "error",
        responseName,
        property,
        invalidEntryCount,
      },
    );
  }
  return { ...result, [property]: validEntries } as TResponse;
}

function isSystem(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.name === "string" &&
    hasOptionalType(value, "category", "string") &&
    hasOptionalType(value, "releaseDate", "string") &&
    hasOptionalType(value, "manufacturer", "string") &&
    hasOptionalType(value, "zapScript", "string") &&
    hasOptionalType(value, "mediaCount", "number")
  );
}

function isLauncher(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    value.id !== "" &&
    typeof value.available === "boolean" &&
    hasOptionalType(value, "systemId", "string") &&
    hasOptionalType(value, "systemName", "string")
  );
}

function isScraper(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.name === "string" &&
    (value.supportedSystems === undefined ||
      isStringArray(value.supportedSystems))
  );
}

function isMapping(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.added === "string" &&
    typeof value.label === "string" &&
    typeof value.enabled === "boolean" &&
    (value.type === "uid" ||
      value.type === "text" ||
      value.type === "data" ||
      value.type === "id" ||
      value.type === "value") &&
    typeof value.match === "string" &&
    typeof value.pattern === "string" &&
    typeof value.override === "string" &&
    (value.source === undefined ||
      value.source === "database" ||
      value.source === "file") &&
    (value.readOnly === undefined || typeof value.readOnly === "boolean")
  );
}

function normalizeMappingType(type: string): MappingType {
  if (type === "id") return "uid";
  if (type === "value") return "text";
  if (type === "text" || type === "data") return type;
  return "uid";
}

function isPlayingResponse(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.systemId === "string" &&
    typeof value.systemName === "string" &&
    typeof value.mediaName === "string" &&
    typeof value.mediaPath === "string" &&
    hasOptionalType(value, "zapScript", "string") &&
    hasOptionalType(value, "started", "string") &&
    hasOptionalType(value, "launcherId", "string") &&
    (value.launcherControls === undefined ||
      isStringArray(value.launcherControls)) &&
    hasOptionalType(value, "mediaId", "number") &&
    hasOptionalType(value, "relativePath", "string") &&
    hasOptionalType(value, "positionMs", "number") &&
    hasOptionalType(value, "durationMs", "number") &&
    // Validated as a plain string, never against the union: a rejected entry is
    // dropped from the array, so an unknown future state would make Now Playing
    // vanish rather than degrade.
    hasOptionalType(value, "playbackState", "string") &&
    (value.slot === undefined ||
      value.slot === null ||
      value.slot === "" ||
      value.slot === "primary" ||
      value.slot === "background")
  );
}

function isPlaylistItem(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.name === "string" &&
    typeof value.zapScript === "string"
  );
}

function isPlaylistState(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.name === "string" &&
    (value.slot === undefined ||
      value.slot === null ||
      value.slot === "" ||
      value.slot === "primary" ||
      value.slot === "background") &&
    (value.repeat === "none" ||
      value.repeat === "all" ||
      value.repeat === "one") &&
    Array.isArray(value.items) &&
    value.items.every(isPlaylistItem) &&
    typeof value.index === "number" &&
    typeof value.total === "number" &&
    typeof value.playing === "boolean"
  );
}

type LegacyPlaylistState = Omit<PlaylistState, "slot"> & {
  slot?: PlaylistState["slot"] | null | "";
};

// Core before background playback sends no slot; its one playlist is primary.
function normalizePlaylistSlot(playlist: LegacyPlaylistState): PlaylistState {
  return playlist.slot === undefined ||
    playlist.slot === null ||
    playlist.slot === ""
    ? { ...playlist, slot: "primary" }
    : (playlist as PlaylistState);
}

/**
 * Reads the open playlists from a `playlists.changed` notification (Core
 * 2.22+). Returns null when the payload is not a valid playlist list.
 */
export function parsePlaylistsChanged(params: unknown): PlaylistState[] | null {
  if (
    !isRecord(params) ||
    !Array.isArray(params.playlists) ||
    !params.playlists.every(isPlaylistState)
  ) {
    return null;
  }
  return (params.playlists as LegacyPlaylistState[]).map(normalizePlaylistSlot);
}

/**
 * Drops playback fields Core sent in a shape this build does not understand,
 * so an unfamiliar value degrades the progress display instead of the card.
 */
function normalizeActiveMedia(entry: PlayingResponse): PlayingResponse {
  const normalized: PlayingResponse = { ...entry };

  if (
    normalized.playbackState !== undefined &&
    normalized.playbackState !== "playing" &&
    normalized.playbackState !== "paused" &&
    normalized.playbackState !== "stopped"
  ) {
    delete normalized.playbackState;
  }
  for (const key of ["positionMs", "durationMs"] as const) {
    const value = normalized[key];
    if (value !== undefined && (!Number.isFinite(value) || value < 0)) {
      delete normalized[key];
    }
  }

  return normalized;
}

function isMediaHistoryEntry(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.systemId === "string" &&
    typeof value.systemName === "string" &&
    typeof value.mediaName === "string" &&
    typeof value.mediaPath === "string" &&
    hasOptionalType(value, "mediaId", "number") &&
    hasOptionalType(value, "relativePath", "string") &&
    hasOptionalType(value, "hasCover", "boolean") &&
    hasOptionalType(value, "launcherId", "string") &&
    typeof value.startedAt === "string" &&
    hasOptionalType(value, "endedAt", "string") &&
    typeof value.playTime === "number"
  );
}

function isMediaHistoryTopEntry(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.systemId === "string" &&
    typeof value.systemName === "string" &&
    typeof value.mediaName === "string" &&
    typeof value.mediaPath === "string" &&
    hasOptionalType(value, "mediaId", "number") &&
    hasOptionalType(value, "relativePath", "string") &&
    typeof value.lastPlayedAt === "string" &&
    typeof value.totalPlayTime === "number" &&
    typeof value.sessionCount === "number"
  );
}

function normalizeMediaHistoryTopResponse(
  result: unknown,
): MediaHistoryTopResponse {
  if (!isRecord(result)) {
    throw new Error("Invalid media history top response: expected an object");
  }
  const withEntries =
    result.entries === null || result.entries === undefined
      ? { ...result, entries: [] }
      : result;
  return requireArrayPropertyResponse<Record<string, unknown>>(
    withEntries,
    "entries",
    "media history top",
    isMediaHistoryTopEntry,
  ) as unknown as MediaHistoryTopResponse;
}

function normalizeMediaHistoryResponse(result: unknown): MediaHistoryResponse {
  if (!isRecord(result)) {
    throw new Error("Invalid media history response: expected an object");
  }
  // Core omits the array rather than sending an empty one.
  const withEntries =
    result.entries === null || result.entries === undefined
      ? { ...result, entries: [] }
      : result;
  const validated = requireArrayPropertyResponse<Record<string, unknown>>(
    withEntries,
    "entries",
    "media history",
    isMediaHistoryEntry,
  );
  const entries = (validated.entries as MediaHistoryEntry[]).map((entry) => ({
    ...entry,
    // Core treats unknown cover state as "ask for the image anyway", so older
    // Cores that never send the flag still get artwork.
    hasCover: entry.hasCover ?? true,
  }));
  return { ...(validated as unknown as MediaHistoryResponse), entries };
}

/**
 * Core learned stable reader ids in 2.10; before that the transport id is the
 * only identity there is, so it stands in and callers need no version check.
 */
function normalizeReadersResponse(result: unknown): ReadersResponse {
  const response = result as ReadersResponse;
  if (!isRecord(result) || !Array.isArray(response.readers)) {
    return response;
  }
  return {
    ...response,
    readers: response.readers.map((reader) => ({
      ...reader,
      readerId: reader.readerId ?? reader.id,
    })),
  };
}

function requireMediaResponse(result: unknown): MediaResponse {
  if (!isRecord(result) || !isIndexResponse(result.database)) {
    throw new Error(
      "Invalid media response: database must include valid index fields",
    );
  }
  let validatedResult: Record<string, unknown> = result;
  if (validatedResult.active !== undefined) {
    validatedResult = requireArrayPropertyResponse<Record<string, unknown>>(
      validatedResult,
      "active",
      "media",
      isPlayingResponse,
    );
  }
  if (validatedResult.playlists !== undefined) {
    validatedResult = requireArrayPropertyResponse<Record<string, unknown>>(
      validatedResult,
      "playlists",
      "media",
      isPlaylistState,
    );
  }
  type LegacyPlayingResponse = Omit<PlayingResponse, "slot"> & {
    slot?: PlayingResponse["slot"] | null | "";
  };
  const active = (
    (validatedResult.active as LegacyPlayingResponse[] | undefined) ?? []
  ).map(
    (entry): PlayingResponse =>
      normalizeActiveMedia(
        entry.slot === null || entry.slot === ""
          ? { ...entry, slot: "primary" }
          : (entry as PlayingResponse),
      ),
  );
  const playlists = (
    validatedResult.playlists as LegacyPlaylistState[] | undefined
  )?.map(normalizePlaylistSlot);
  return {
    ...(validatedResult as unknown as MediaResponse),
    active,
    ...(playlists === undefined ? {} : { playlists }),
  };
}

// Core 2.6.0 and older omit result tags, and Core encodes empty lists as null.
function normalizeSearchResultsResponse(
  result: unknown,
): SearchResultsResponse {
  if (!isRecord(result)) {
    throw new Error("Invalid media search response: expected an object");
  }
  const results: SearchResultGame[] = Array.isArray(result.results)
    ? (result.results as SearchResultGame[])
    : [];
  return {
    ...(result as unknown as SearchResultsResponse),
    results: results.map((entry) =>
      Array.isArray(entry.tags) ? entry : { ...entry, tags: [] },
    ),
  };
}

export function isUnsupportedCoreApiError(error: unknown): boolean {
  const message = getErrorMessage(error).toLowerCase();
  return (
    (error instanceof CoreApiError && error.code === -32601) ||
    /^(?:json-rpc(?: error)?:\s*)?method not found\b/.test(message)
  );
}

// Older Cores answer newer methods with "Method not found". That is an expected
// compatibility outcome, so keep it out of error reporting.
function logCoreApiFailure(
  label: string,
  error: unknown,
  metadata?: ErrorMetadata,
): void {
  if (isUnsupportedCoreApiError(error)) {
    logger.warn(`${label}:`, error);
    return;
  }
  if (metadata) {
    logger.error(`${label}:`, error, metadata);
    return;
  }
  logger.error(`${label}:`, error);
}

// Core 2.17+ rejects press and release tokens when the connection has no input
// session that can hold keys. Callers fall back to taps, so it is not a failure.
export function isHeldInputUnsupportedError(error: unknown): boolean {
  return getErrorMessage(error)
    .toLowerCase()
    .includes("input requires a supported websocket session");
}

export function isUnsupportedMediaApiError(error: unknown): boolean {
  const message = getErrorMessage(error).toLowerCase();
  return (
    isUnsupportedCoreApiError(error) ||
    message === "query or system is required"
  );
}

export function isMissingMediaImageError(error: unknown): boolean {
  const message = getErrorMessage(error).toLowerCase();
  return (
    message.includes("no image found for media") ||
    message.includes("media.image: image file too large") ||
    message.includes("media.image: image blob too large") ||
    (message.includes("media binary") && message.includes("is too large"))
  );
}

export function isMediaIdLookupError(error: unknown): boolean {
  const message = getErrorMessage(error).toLowerCase();
  return (
    message.includes("media id not found") ||
    message.includes("media not found") ||
    message.includes("no media found")
  );
}

/**
 * Core could not resolve a media reference because the media or its system is
 * not in the media database, for example media that was never indexed.
 */
export function isUnindexedMediaError(error: unknown): boolean {
  return (
    isMediaIdLookupError(error) ||
    getErrorMessage(error).toLowerCase().startsWith("system not found")
  );
}

/**
 * Core rejects browse cursors minted before a media preference edit or a
 * visibility change; the client restarts from a fresh cursor.
 */
export function isBrowseCursorExpiredError(error: unknown): boolean {
  return getErrorMessage(error)
    .toLowerCase()
    .startsWith("library visibility changed");
}

export function isTransientApiConnectionError(error: unknown): boolean {
  const message = getErrorMessage(error).toLowerCase();
  return [
    "request timeout",
    "request requires active connection",
    "connection reset",
    "connection closed",
    "transport send error",
    "websocket",
    "socket is not open",
    "readystate",
  ].some((token) => message.includes(token));
}

export function isMissingMediaDatabaseSetupError(error: unknown): boolean {
  const message = getErrorMessage(error).toLowerCase();
  return (
    message.includes("no such table: dbconfig") ||
    message.includes("failed to get optimization status during indexing check")
  );
}

export function isMediaOperationConflictError(error: unknown): boolean {
  const message = getErrorMessage(error).toLowerCase();
  return (
    message.includes("scraping is in progress") ||
    message.includes("scraping already in progress") ||
    message.includes("media indexing is in progress") ||
    message.includes("indexing already in progress") ||
    message.includes("database optimization in progress") ||
    message.includes(
      "selective indexing cannot be performed while database optimization is running",
    )
  );
}

export function isExpectedMediaDatabaseError(error: unknown): boolean {
  return (
    isUnsupportedMediaApiError(error) ||
    isMissingMediaDatabaseSetupError(error) ||
    isMediaOperationConflictError(error) ||
    getErrorMessage(error).toLowerCase().includes("insufficient disk space")
  );
}

/**
 * Logs a failed API call. A cancelled request (a connection reset, a screen
 * left behind) is expected churn, not a failure, so it stays out of the error
 * console and error reporting.
 */
function logApiFailure(
  message: string,
  error: unknown,
  ...details: unknown[]
): void {
  if (isRequestCancelledError(error)) {
    logger.debug(message, error, ...details);
    return;
  }
  logger.error(message, error, ...details);
}

function logMediaApiFailure(
  label: string,
  action: string,
  error: unknown,
  severity: "error" | "warning" = "error",
): void {
  if (isRequestCancelledError(error)) {
    logger.debug(`${label}:`, error);
    return;
  }

  if (isMalformedCoreResponseError(error)) {
    logger.warn(`${label}:`, error, {
      category: "api",
      action,
      severity: "warning",
      requestId: error.requestId,
      dataLength: error.dataLength,
      dataPreview: error.dataPreview,
    });
    return;
  }

  if (
    isExpectedMediaDatabaseError(error) ||
    isBrowseCursorExpiredError(error)
  ) {
    logger.warn(`${label}:`, error, {
      category: "api",
      action,
      severity: "warning",
    });
    return;
  }

  logger.error(`${label}:`, error, {
    category: "api",
    action,
    severity,
  });
}

interface ApiError {
  code: number;
  message: string;
  data?: unknown;
}

/**
 * Represents a cancelled API response (request was stale, aborted, or connection reset).
 */
export interface CancelledResponse {
  cancelled: true;
}

/**
 * Type guard to check if a response is a cancelled response.
 * Use this to safely handle API responses that may have been cancelled.
 */
export function isCancelled<T>(
  response: T | CancelledResponse,
): response is CancelledResponse {
  return (
    response !== null &&
    typeof response === "object" &&
    "cancelled" in response &&
    response.cancelled === true
  );
}

export function isRequestCancelledError(error: unknown): boolean {
  if (error instanceof RequestCancelledError) {
    return true;
  }
  const message =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "";

  return /request cancelled|request canceled|connection reset|aborted/i.test(
    message,
  );
}

/**
 * Categories Core 2.17+ sends in `error.data.category` when `run` fails.
 */
export type RunErrorCategory =
  | "busy"
  | "media_not_found"
  | "disabled"
  | "invalid_script"
  | "blocked"
  | "playtime_limit"
  | "cancelled"
  | "timeout"
  | "unavailable"
  | "execution_failed"
  | "launch_repair";

// Core sends a fixed message per category. Used only when a response carries
// no data.category.
const RUN_ERROR_MESSAGE_CATEGORIES: readonly [string, RunErrorCategory][] = [
  ["a script is already running", "busy"],
  ["another launch is in progress", "busy"],
  ["media not found", "media_not_found"],
  ["zapscript execution is disabled", "disabled"],
  ["zapscript is invalid", "invalid_script"],
  ["zapscript exceeds maximum length", "invalid_script"],
  ["zapscript execution was blocked", "blocked"],
  ["playtime limit reached", "playtime_limit"],
  ["request cancelled; anything already started continues", "cancelled"],
  ["timed out waiting for zapscript to complete", "timeout"],
  ["service is shutting down", "unavailable"],
  ["zapscript execution failed", "execution_failed"],
];

// Outcomes caused by the script, device settings, or device state rather than
// an App or Core defect. timeout and execution_failed stay reportable.
const EXPECTED_RUN_ERROR_CATEGORIES: ReadonlySet<string> = new Set([
  "busy",
  "media_not_found",
  "disabled",
  "invalid_script",
  "blocked",
  "playtime_limit",
  "cancelled",
  "unavailable",
  "launch_repair",
] satisfies RunErrorCategory[]);

export function getRunErrorCategory(error: unknown): string | null {
  if (!(error instanceof CoreApiError)) return null;
  if (error.category) return error.category;
  const message = error.message.trim().toLowerCase();
  const match = RUN_ERROR_MESSAGE_CATEGORIES.find(([prefix]) =>
    message.startsWith(prefix),
  );
  return match?.[1] ?? null;
}

export function isExpectedRunError(error: unknown): boolean {
  const category = getRunErrorCategory(error);
  return category !== null && EXPECTED_RUN_ERROR_CATEGORIES.has(category);
}

/**
 * Log a failed `CoreAPI.run` call. Expected script, settings, and device
 * state outcomes stay out of error reporting; anything else is reported as a
 * warning with the Core category attached.
 */
export function logRunFailure(
  label: string,
  error: unknown,
  metadata: { action: string } & Record<string, unknown>,
): void {
  if (isRequestCancelledError(error)) {
    logger.debug(label, error);
    return;
  }

  const runErrorCategory = getRunErrorCategory(error) ?? undefined;
  const context = {
    ...metadata,
    category: "api" as const,
    severity: "warning" as const,
    runErrorCategory,
  };
  if (isExpectedRunError(error)) {
    logger.warn(label, error, context);
    return;
  }
  logger.error(label, error, context);
}

/**
 * Core answers `readers.write` with these client errors when no writable
 * reader is available or no usable tag was presented. Core logs hardware
 * failures behind the same message itself.
 */
export function isExpectedReaderWriteError(error: unknown): boolean {
  if (!(error instanceof CoreApiError)) return false;
  const message = error.message.trim().toLowerCase();
  return (
    message === "error writing to reader" ||
    message.startsWith("failed to select writer")
  );
}

/**
 * Classify a Core screenshot failure. "unavailable" means the platform cannot
 * capture its display or the client's role does not allow screenshots;
 * "timeout" means the platform did not produce a screenshot in time.
 */
export function getScreenshotFailureKind(
  error: unknown,
): "unavailable" | "timeout" | null {
  if (!(error instanceof CoreApiError)) return null;
  const message = error.message.toLowerCase();
  if (
    message.includes("not supported on this platform") ||
    message.includes("client role does not permit")
  ) {
    return "unavailable";
  }
  if (/screenshot (?:timed out|file incomplete) after/.test(message)) {
    return "timeout";
  }
  return null;
}

interface ApiResponse {
  jsonrpc: string;
  id: string;
  timestamp: number;
  result?: unknown;
  error?: ApiError;
}

export interface NotificationRequest {
  method: Notification;
  params: unknown;
}

interface ResponsePromise {
  resolve: (value: unknown) => void;
  reject: (reason: ApiError | Error) => void;
  timeoutId?: ReturnType<typeof setTimeout>;
}

interface QueuedRequest {
  req: ApiRequest;
  promiseHandlers: {
    resolve: (value: unknown) => void;
    reject: (reason: ApiError | Error) => void;
  };
  signal?: AbortSignal;
  expiryTimeoutId?: ReturnType<typeof setTimeout>;
  timeoutMs: number | null;
}

interface CallOptions {
  /**
   * Response deadline in milliseconds. `null` waits until Core answers or the
   * connection resets, for methods Core runs without a deadline of its own.
   */
  timeoutMs?: number | null;
}

function scheduleResponseTimeout(
  timeoutMs: number | null,
  onTimeout: () => void,
): ReturnType<typeof setTimeout> | undefined {
  return timeoutMs === null ? undefined : setTimeout(onTimeout, timeoutMs);
}

class CoreApi {
  private send: (msg: Parameters<WebSocket["send"]>[0]) => void;
  private readonly responsePool: { [key: string]: ResponsePromise };
  private pendingWriteId: string | null = null;
  private transport: TransportLike | null = null;
  private requestQueue: QueuedRequest[] = [];

  constructor() {
    this.send = () => logger.warn("WebSocket send is not initialized");
    this.responsePool = {};
  }

  setWsInstance(transport: TransportLike) {
    if (!transport || typeof transport.send !== "function") {
      logger.error("Invalid transport instance provided to CoreAPI");
      this.transport = null;
      this.send = () =>
        logger.warn("Transport send is not properly initialized");
      return;
    }

    this.transport = transport;
    this.send = (msg) => {
      try {
        transport.send(String(msg));
      } catch (e) {
        logger.error("Error in transport send:", e);
        throw new Error(
          `Transport send error: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
    };

    // Immediately try to flush the queue when a new instance is set
    this.flushQueue();
  }

  // Backward compatibility method for tests
  setSend(fn: (msg: Parameters<WebSocket["send"]>[0]) => void) {
    if (typeof fn !== "function") {
      logger.error("Invalid send function provided to CoreAPI");
      this.send = () =>
        logger.warn("WebSocket send is not properly initialized");
      return;
    }

    this.send = (msg) => {
      try {
        fn(msg);
      } catch (e) {
        logger.error("Error in WebSocket send:", e);
        throw new Error(
          `WebSocket send error: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
    };
  }

  // Method to flush queue - can be called externally
  flushQueue() {
    if (this.transport?.isConnected && this.requestQueue.length > 0) {
      const now = Date.now();
      const MAX_QUEUE_AGE_MS = 10000; // 10 seconds - drop stale requests

      // Filter out stale requests before processing
      const freshRequests = this.requestQueue.filter((queued) => {
        if (queued.expiryTimeoutId) {
          clearTimeout(queued.expiryTimeoutId);
          queued.expiryTimeoutId = undefined;
        }
        const age = now - queued.req.timestamp;
        if (age > MAX_QUEUE_AGE_MS) {
          logger.warn(
            `Dropping stale request ${queued.req.method} (age: ${age}ms)`,
          );
          // Resolve with cancelled status instead of rejecting to prevent error handlers
          queued.promiseHandlers.resolve({ cancelled: true });
          return false;
        }
        return true;
      });

      this.requestQueue = []; // Clear the queue

      if (freshRequests.length === 0) {
        return;
      }

      logger.log(`Flushing ${freshRequests.length} queued requests.`);

      freshRequests.forEach((queued) => {
        const { req, promiseHandlers, signal, timeoutMs } = queued;
        const { resolve, reject } = promiseHandlers;

        // Check if request was aborted while queued
        if (signal?.aborted) {
          resolve({ cancelled: true });
          return;
        }

        // Re-initialize promise handling for the now-sent request
        const poolEntry = {
          resolve,
          reject,
          timeoutId: undefined as ReturnType<typeof setTimeout> | undefined,
        };
        this.responsePool[req.id] = poolEntry;

        poolEntry.timeoutId = scheduleResponseTimeout(timeoutMs, () => {
          const entry = this.responsePool[req.id];
          if (entry) {
            entry.reject(
              new Error("Request timeout (after queueing and sending)"),
            );
            delete this.responsePool[req.id];
          }
        });

        if (signal) {
          const abortHandler = () => {
            const entry = this.responsePool[req.id];
            if (entry) {
              if (entry.timeoutId) {
                clearTimeout(entry.timeoutId);
              }
              entry.resolve({ cancelled: true });
              delete this.responsePool[req.id];
            }
          };
          signal.addEventListener("abort", abortHandler, { once: true });
        }

        try {
          this.send(JSON.stringify(req));
        } catch (e) {
          logger.error("Failed to send queued request during flush:", e);
          // If send fails even during flush, reject the original promise
          const entry = this.responsePool[req.id];
          if (entry) {
            if (entry.timeoutId) {
              clearTimeout(entry.timeoutId);
            }
            entry.reject(
              new Error(
                `Failed to send queued request: ${e instanceof Error ? e.message : String(e)}`,
              ),
            );
            delete this.responsePool[req.id];
          }
        }
      });
    }
  }

  /**
   * Reject requests sent through a socket that is no longer usable. Requests
   * created after this point remain in requestQueue for the next connection.
   */
  handleDisconnect() {
    const cancelError = new RequestCancelledError(
      "Request cancelled: connection reset",
    );

    Object.keys(this.responsePool).forEach((id) => {
      const responsePromise = this.responsePool[id];
      if (!responsePromise) return;
      if (responsePromise.timeoutId) {
        clearTimeout(responsePromise.timeoutId);
      }
      responsePromise.reject(cancelError);
      delete this.responsePool[id];
    });
    this.pendingWriteId = null;
  }

  /**
   * Reject requests that wait without a deadline when the link moves to a new
   * Core session, which never answers what the old one was asked. Requests
   * with a deadline still settle through it.
   */
  handleSessionChange() {
    const cancelError = new RequestCancelledError(
      "Request cancelled: session changed",
    );

    Object.keys(this.responsePool).forEach((id) => {
      const responsePromise = this.responsePool[id];
      if (!responsePromise || responsePromise.timeoutId !== undefined) return;
      responsePromise.reject(cancelError);
      delete this.responsePool[id];
      if (this.pendingWriteId === id) this.pendingWriteId = null;
    });
  }

  // Method to reset all internal state - useful when reconnecting to a different device
  reset() {
    logger.log("Resetting CoreAPI state");
    this.handleDisconnect();

    const cancelError = new RequestCancelledError(
      "Request cancelled: connection reset",
    );

    // Clear request queue
    this.requestQueue.forEach((queued) => {
      if (queued.expiryTimeoutId) {
        clearTimeout(queued.expiryTimeoutId);
      }
      queued.promiseHandlers.reject(cancelError);
    });
    this.requestQueue = [];

    // Clear pending write ID
    this.pendingWriteId = null;

    // Reset WebSocket manager (will be set by new connection)
    this.transport = null;
    this.send = () => logger.warn("WebSocket send is not initialized");
  }

  private callConnected(
    method: Method,
    params?: unknown,
    signal?: AbortSignal,
    options?: CallOptions,
  ): Promise<unknown> {
    if (signal?.aborted) {
      return Promise.resolve({ cancelled: true });
    }

    if (!this.transport?.isConnected) {
      return Promise.reject(new Error("Request requires active connection"));
    }

    return this.call(method, params, signal, options);
  }

  call(
    method: Method,
    params?: unknown,
    signal?: AbortSignal,
    options?: CallOptions,
  ): Promise<unknown> {
    const timeoutMs =
      options?.timeoutMs === undefined ? RequestTimeout : options.timeoutMs;
    try {
      const id = uuidv4();
      const req: ApiRequest = {
        jsonrpc: "2.0",
        id,
        timestamp: Date.now(),
        method,
        params,
      };

      // Check if already aborted
      if (signal?.aborted) {
        return Promise.resolve({ cancelled: true });
      }

      // Check WebSocket state
      if (this.transport?.isConnected) {
        // Connection is open, send immediately
        const payload = JSON.stringify(req);
        logger.debug("Sending request", { id, method });

        let poolEntry: ResponsePromise | undefined;
        const promise = new Promise<unknown>((resolve, reject) => {
          poolEntry = { resolve, reject };
          this.responsePool[id] = poolEntry;
        });

        // Add timeout handling with rejection
        poolEntry!.timeoutId = scheduleResponseTimeout(timeoutMs, () => {
          const entry = this.responsePool[id];
          if (entry) {
            entry.reject(new Error("Request timeout"));
            delete this.responsePool[id];
          }
        });

        // Add abort signal handling
        if (signal) {
          const abortHandler = () => {
            const entry = this.responsePool[id];
            if (entry) {
              if (entry.timeoutId) {
                clearTimeout(entry.timeoutId);
              }
              entry.resolve({ cancelled: true });
              delete this.responsePool[id];
            }
          };
          signal.addEventListener("abort", abortHandler, { once: true });
        }

        try {
          this.send(payload);
        } catch (e) {
          logger.error("Failed to send request:", e);
          delete this.responsePool[id];
          return Promise.reject(
            new Error(
              `Failed to send request: ${e instanceof Error ? e.message : String(e)}`,
            ),
          );
        }
        return promise;
      } else {
        // Connection not open, queue the request
        logger.debug(
          `Queueing request ${req.method} (ID: ${id}). Current state: ${this.transport?.currentState}`,
        );
        const promise = new Promise<unknown>((resolve, reject) => {
          const queued: QueuedRequest = {
            req,
            promiseHandlers: { resolve, reject },
            signal,
            timeoutMs,
          };
          this.requestQueue.push(queued);

          // Queued requests must not hang forever if the connection never returns
          queued.expiryTimeoutId = setTimeout(() => {
            const index = this.requestQueue.indexOf(queued);
            if (index !== -1) {
              this.requestQueue.splice(index, 1);
              reject(
                new RequestCancelledError(
                  "Request expired while waiting for connection",
                ),
              );
            }
          }, RequestTimeout);

          if (signal) {
            signal.addEventListener(
              "abort",
              () => {
                const index = this.requestQueue.indexOf(queued);
                if (index !== -1) {
                  this.requestQueue.splice(index, 1);
                  if (queued.expiryTimeoutId) {
                    clearTimeout(queued.expiryTimeoutId);
                  }
                  resolve({ cancelled: true });
                }
              },
              { once: true },
            );
          }
        });
        return promise;
      }
    } catch (e) {
      logger.error("Error in API call:", e, {
        category: "api",
        action: "call",
        method,
      });
      return Promise.reject(
        new Error(
          `API call error: ${e instanceof Error ? e.message : String(e)}`,
        ),
      );
    }
  }

  callWithTracking(
    method: Method,
    params?: unknown,
    signal?: AbortSignal,
  ): { id: string; promise: Promise<unknown> } {
    try {
      const id = uuidv4();
      const req: ApiRequest = {
        jsonrpc: "2.0",
        id,
        timestamp: Date.now(),
        method,
        params,
      };

      const payload = JSON.stringify(req);
      logger.debug("Sending tracked request", { id, method });

      // Check if already aborted
      if (signal?.aborted) {
        return { id, promise: Promise.resolve({ cancelled: true }) };
      }

      let poolEntry: ResponsePromise | undefined;
      const promise = new Promise<unknown>((resolve, reject) => {
        poolEntry = { resolve, reject };
        this.responsePool[id] = poolEntry;
      });

      // Add timeout handling with rejection
      const timeoutId = setTimeout(() => {
        const entry = this.responsePool[id];
        if (entry) {
          entry.reject(new Error("Request timeout"));
          delete this.responsePool[id];
        }
      }, RequestTimeout);

      // Store the timeout ID so it can be cleared if needed
      poolEntry!.timeoutId = timeoutId;

      // Add abort signal handling
      if (signal) {
        const abortHandler = () => {
          const entry = this.responsePool[id];
          if (entry) {
            // Clear timeout and resolve with cancelled status
            if (entry.timeoutId) {
              clearTimeout(entry.timeoutId);
            }
            entry.resolve({ cancelled: true });
            delete this.responsePool[id];
          }
        };

        signal.addEventListener("abort", abortHandler, { once: true });
      }

      // Add safe send
      try {
        this.send(payload);
      } catch (e) {
        logger.error("Failed to send tracked request:", e);
        delete this.responsePool[id];
        throw new Error(
          `Failed to send request: ${e instanceof Error ? e.message : String(e)}`,
        );
      }

      return { id, promise };
    } catch (e) {
      logger.error("Error in tracked API call:", e, {
        category: "api",
        action: "callWithTracking",
        method,
      });
      throw new Error(
        `API call error: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  cancelWrite(): void {
    const entry = this.pendingWriteId
      ? this.responsePool[this.pendingWriteId]
      : undefined;
    if (this.pendingWriteId && entry) {
      logger.debug("Cancelling write request:", this.pendingWriteId);

      // Clear the timeout to prevent it from firing
      if (entry.timeoutId) {
        clearTimeout(entry.timeoutId);
      }

      // Resolve with cancelled status instead of rejecting
      entry.resolve({ cancelled: true });
      delete this.responsePool[this.pendingWriteId];
      this.pendingWriteId = null;

      // Also send the cancel command to the API
      this.readersWriteCancel().catch((error) => {
        logger.error("Failed to send write cancel command:", error);
      });
    }
  }

  processReceived(msg: MessageEvent): Promise<NotificationRequest | null> {
    return new Promise<NotificationRequest | null>((resolve, reject) => {
      try {
        if (msg.data === "pong") {
          resolve(null);
          return;
        }

        const rawData = normalizeMessageData(msg.data);
        let res: ApiResponse;
        try {
          res = JSON.parse(rawData);
        } catch (e) {
          const parseMessage = e instanceof Error ? e.message : String(e);
          const requestId = extractJsonRpcIdFromMalformedData(rawData);
          const error = new MalformedCoreResponseError(
            parseMessage,
            requestId,
            rawData.length,
            createSanitizedDataPreview(rawData),
          );
          if (requestId) {
            const pendingResponse = this.responsePool[requestId];
            if (pendingResponse) {
              if (pendingResponse.timeoutId) {
                clearTimeout(pendingResponse.timeoutId);
              }
              pendingResponse.reject(error);
              delete this.responsePool[requestId];
              if (requestId === this.pendingWriteId) {
                this.pendingWriteId = null;
              }
              resolve(null);
              return;
            }
          }

          reject(error);
          return;
        }

        if (!res.jsonrpc || res.jsonrpc != "2.0") {
          reject(new Error("Not a valid JSON-RPC payload."));
          return;
        }

        if (!res.id) {
          try {
            const req = res as ApiRequest;
            logger.log("Received notification", { method: req.method });
            resolve({
              method: req.method as Notification,
              params: req.params,
            });
          } catch (e) {
            logger.error("Error processing notification:", e);
            reject(
              new Error(
                `Error processing notification: ${e instanceof Error ? e.message : String(e)}`,
              ),
            );
          }
          return;
        }

        const promise = this.responsePool[res.id];
        if (!promise) {
          logger.log("Response ID does not exist", {
            id: res.id,
            hasError: res.error !== undefined,
            dataLength: rawData.length,
          });
          resolve(null); // Changed from reject(null) to resolve(null) to prevent unhandled rejection
          return;
        }

        // Clear timeout since we received a response
        if (promise.timeoutId) {
          clearTimeout(promise.timeoutId);
        }

        if (res.error) {
          promise.reject(
            new CoreApiError(res.error.message, res.error.code, res.error.data),
          );
          delete this.responsePool[res.id];

          // Clear pendingWriteId if this error response is for the pending write
          if (res.id === this.pendingWriteId) {
            this.pendingWriteId = null;
          }
          resolve(null);
          return;
        }

        promise.resolve(res.result);
        delete this.responsePool[res.id];

        // Clear pendingWriteId if this response is for the pending write
        if (res.id === this.pendingWriteId) {
          this.pendingWriteId = null;
        }
        resolve(null);
      } catch (e) {
        logger.error("Unexpected error processing message:", e, {
          category: "api",
          action: "processReceived",
        });
        reject(
          new Error(
            `Unexpected error: ${e instanceof Error ? e.message : String(e)}`,
          ),
        );
      }
    });
  }

  version(): Promise<VersionResponse> {
    return new Promise<VersionResponse>((resolve, reject) => {
      this.call(Method.Version)
        .then((result) => {
          try {
            const response = result as VersionResponse;
            logger.debug(response);
            resolve(response);
          } catch (e) {
            logger.error("Error processing version response:", e);
            reject(
              new Error(
                `Failed to process version response: ${e instanceof Error ? e.message : String(e)}`,
              ),
            );
          }
        })
        .catch((error) => {
          logApiFailure("Version API call failed:", error);
          reject(error);
        });
    });
  }

  clientsCurrent(): Promise<ClientsCurrentResponse> {
    return this.call(Method.ClientsCurrent).then(
      (result) => result as ClientsCurrentResponse,
    );
  }

  /**
   * Starts pairing and shows a PIN on the device. Local only on Core
   * (forbidden otherwise). No role is sent, so Core picks admin for the first
   * client and member after that.
   */
  clientsPairStart(): Promise<ClientsPairStartResponse> {
    return this.call(Method.ClientsPairStart).then((result) => {
      // A request queued while offline can be dropped as stale on reconnect.
      if (isCancelled(result)) {
        throw new RequestCancelledError("Pairing start request was cancelled");
      }
      return result as ClientsPairStartResponse;
    });
  }

  clientsPairCancel(): Promise<void> {
    return this.call(Method.ClientsPairCancel).then(() => undefined);
  }

  run(params: LaunchRequest): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.call(Method.Run, params)
        .then((result) => {
          // A cancelled result means the request was dropped (stale queue,
          // abort, reset) and never reached the device - that is not success.
          if (isCancelled(result)) {
            reject(
              new RequestCancelledError("Launch request was not delivered"),
            );
            return;
          }
          resolve();
        })
        .catch((error) => {
          // Every caller reports run failures with its own context, so
          // reporting here would duplicate each failure.
          logger.debug("Run API call failed:", error);
          reject(error);
        });
    });
  }

  confirm(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.call(Method.Confirm)
        .then(() => {
          resolve();
        })
        .catch((error) => {
          logApiFailure("Confirm API call failed:", error);
          reject(error);
        });
    });
  }

  inputKeyboard(params: InputKeyboardRequest): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.callConnected(Method.InputKeyboard, params)
        .then(() => {
          resolve();
        })
        .catch((error) => {
          if (isHeldInputUnsupportedError(error)) {
            logger.debug("Input keyboard held input unsupported:", error);
          } else {
            logApiFailure("Input keyboard API call failed:", error, {
              category: "api",
              action: "inputKeyboard",
              severity: "error",
            });
          }
          reject(error);
        });
    });
  }

  inputGamepad(params: InputGamepadRequest): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.callConnected(Method.InputGamepad, params)
        .then(() => {
          resolve();
        })
        .catch((error) => {
          logApiFailure("Input gamepad API call failed:", error, {
            category: "api",
            action: "inputGamepad",
            severity: "error",
          });
          reject(error);
        });
    });
  }

  screenshot(): Promise<ScreenshotResponse> {
    return new Promise<ScreenshotResponse>((resolve, reject) => {
      this.callConnected(Method.Screenshot)
        .then((response) => {
          if (
            response &&
            typeof response === "object" &&
            "path" in response &&
            "data" in response &&
            "size" in response &&
            typeof response.path === "string" &&
            typeof response.data === "string" &&
            typeof response.size === "number"
          ) {
            resolve(response as ScreenshotResponse);
            return;
          }

          reject(new Error("Invalid screenshot response"));
        })
        .catch((error) => {
          // The remote controls report unexpected failures with context.
          logger.debug("Screenshot API call failed:", error);
          reject(error);
        });
    });
  }

  write(
    params: WriteRequest,
    signal?: AbortSignal,
  ): Promise<void | { cancelled: true }> {
    return new Promise<void | { cancelled: true }>((resolve, reject) => {
      const writeResult = this.callWithTracking(
        Method.ReadersWrite,
        params,
        signal,
      );
      this.pendingWriteId = writeResult.id;

      writeResult.promise
        .then((result) => {
          // Clear pendingWriteId since the operation completed (success or cancellation)
          if (this.pendingWriteId === writeResult.id) {
            this.pendingWriteId = null;
          }

          // Check if the result indicates cancellation
          if (result && typeof result === "object" && "cancelled" in result) {
            resolve(result as { cancelled: true });
          } else {
            resolve();
          }
        })
        .catch((error) => {
          // Clear pendingWriteId since the operation failed
          if (this.pendingWriteId === writeResult.id) {
            this.pendingWriteId = null;
          }
          // The NFC writer reports unexpected write failures with context.
          logger.debug("Write API call failed:", error);
          reject(error);
        });
    });
  }

  history(): Promise<HistoryResponse> {
    return new Promise<HistoryResponse>((resolve, reject) => {
      this.call(Method.History)
        .then((result) => {
          try {
            const response = result as Partial<HistoryResponse> | null;
            logger.debug(response);
            // Core serialises an empty history as null, not an empty list.
            resolve({ entries: response?.entries ?? [] });
          } catch (e) {
            logger.error("Error processing history response:", e);
            reject(
              new Error(
                `Failed to process history response: ${e instanceof Error ? e.message : String(e)}`,
              ),
            );
          }
        })
        .catch((error) => {
          logApiFailure("History API call failed:", error);
          reject(error);
        });
    });
  }

  async decks(signal?: AbortSignal): Promise<DecksResponse> {
    const result = await this.callConnected(Method.Decks, undefined, signal);
    if (isCancelled(result))
      throw new RequestCancelledError("Deck list request was cancelled");
    return result as DecksResponse;
  }

  async deckGet(deckId: string, signal?: AbortSignal): Promise<Deck> {
    const result = await this.callConnected(
      Method.DecksGet,
      { deckId },
      signal,
    );
    if (isCancelled(result))
      throw new RequestCancelledError("Deck request was cancelled");
    return result as Deck;
  }

  async deckNew(params: DeckNewParams): Promise<Deck> {
    const result = await this.callConnected(Method.DecksNew, params);
    if (isCancelled(result))
      throw new RequestCancelledError("New deck request was cancelled");
    return result as Deck;
  }

  async deckUpdate(params: DeckUpdateParams): Promise<Deck> {
    const result = await this.callConnected(Method.DecksUpdate, params);
    if (isCancelled(result))
      throw new RequestCancelledError("Deck update request was cancelled");
    return result as Deck;
  }

  async deckDelete(deckId: string): Promise<void> {
    const result = await this.callConnected(Method.DecksDelete, { deckId });
    if (isCancelled(result))
      throw new RequestCancelledError("Deck deletion was cancelled");
  }

  async deckOpen(deckId: string, slot?: string): Promise<void> {
    const result = await this.callConnected(Method.DecksOpen, {
      deckId,
      ...(slot ? { slot } : {}),
    });
    if (isCancelled(result))
      throw new RequestCancelledError("Deck open was cancelled");
  }

  mediaSearch(
    params: SearchParams,
    signal?: AbortSignal,
  ): Promise<SearchResultsResponse> {
    return new Promise<SearchResultsResponse>((resolve, reject) => {
      this.call(Method.MediaSearch, params, signal)
        .then((result) => {
          if (isCancelled(result)) {
            // Never resolve with the sentinel: it has no `results`, and an
            // infinite query would cache it as a page.
            reject(
              new RequestCancelledError("Media search request was cancelled"),
            );
            return;
          }
          try {
            const response = normalizeSearchResultsResponse(result);
            logger.debug(response);
            resolve(response);
          } catch (e) {
            logger.error("Error processing media search response:", e);
            reject(
              new Error(
                `Failed to process media search response: ${e instanceof Error ? e.message : String(e)}`,
              ),
            );
          }
        })
        .catch((error) => {
          logMediaApiFailure(
            "Media search API call failed",
            "mediaSearch",
            error,
          );
          reject(error);
        });
    });
  }

  async mediaLookup(
    params: MediaLookupParams,
    signal?: AbortSignal,
  ): Promise<MediaLookupResponse> {
    try {
      const result = await this.call(Method.MediaLookup, params, signal);
      if (isCancelled(result)) {
        throw new RequestCancelledError("Media lookup request was cancelled");
      }
      return result as MediaLookupResponse;
    } catch (error) {
      if (isRequestCancelledError(error)) throw error;
      logMediaApiFailure("Media lookup API call failed", "mediaLookup", error);
      throw error;
    }
  }

  async mediaBrowse(
    params: MediaBrowseParams,
    signal?: AbortSignal,
  ): Promise<MediaBrowseResponse> {
    try {
      const result = await this.call(Method.MediaBrowse, params, signal);
      if (isCancelled(result)) {
        throw new RequestCancelledError("Media browse request was cancelled");
      }
      return result as MediaBrowseResponse;
    } catch (error) {
      if (isRequestCancelledError(error)) throw error;
      logMediaApiFailure("Media browse API call failed", "mediaBrowse", error);
      throw error;
    }
  }

  async mediaHistory(
    params: MediaHistoryParams = {},
    signal?: AbortSignal,
  ): Promise<MediaHistoryResponse> {
    try {
      const result = await this.call(Method.MediaHistory, params, signal);
      if (isCancelled(result)) {
        throw new RequestCancelledError("Media history request was cancelled");
      }
      return normalizeMediaHistoryResponse(result);
    } catch (error) {
      if (isRequestCancelledError(error)) throw error;
      logMediaApiFailure(
        "Media history API call failed",
        "mediaHistory",
        error,
      );
      throw error;
    }
  }

  async mediaHistoryTop(
    params: MediaHistoryTopParams = {},
    signal?: AbortSignal,
  ): Promise<MediaHistoryTopResponse> {
    try {
      const result = await this.call(Method.MediaHistoryTop, params, signal);
      if (isCancelled(result)) {
        throw new RequestCancelledError(
          "Media history top request was cancelled",
        );
      }
      return normalizeMediaHistoryTopResponse(result);
    } catch (error) {
      if (isRequestCancelledError(error)) throw error;
      logMediaApiFailure(
        "Media history top API call failed",
        "mediaHistoryTop",
        error,
      );
      throw error;
    }
  }

  async mediaBrowseIndex(
    params: MediaBrowseIndexParams,
    signal?: AbortSignal,
  ): Promise<MediaBrowseIndexResponse> {
    try {
      const result = await this.call(Method.MediaBrowseIndex, params, signal);
      if (isCancelled(result)) {
        throw new RequestCancelledError(
          "Media browse index request was cancelled",
        );
      }
      return result as MediaBrowseIndexResponse;
    } catch (error) {
      if (isRequestCancelledError(error)) throw error;
      logMediaApiFailure(
        "Media browse index API call failed",
        "mediaBrowseIndex",
        error,
      );
      throw error;
    }
  }

  async mediaMeta(
    params: MediaMetaParams,
    signal?: AbortSignal,
  ): Promise<MediaMetaResponse> {
    try {
      const result = await this.call(Method.MediaMeta, params, signal);
      if (isCancelled(result)) {
        throw new RequestCancelledError("Media metadata request was cancelled");
      }
      return result as MediaMetaResponse;
    } catch (error) {
      if (isRequestCancelledError(error)) throw error;
      logMediaApiFailure("Media metadata API call failed", "mediaMeta", error);
      throw error;
    }
  }

  async mediaMetaUpdate(
    params: MediaMetaUpdateParams,
  ): Promise<MediaMetaResponse> {
    try {
      const result = await this.callConnected(Method.MediaMetaUpdate, params);
      if (isCancelled(result)) {
        throw new RequestCancelledError("Media metadata update was cancelled");
      }
      return result as MediaMetaResponse;
    } catch (error) {
      logMediaApiFailure(
        "Media metadata update API call failed",
        "mediaMetaUpdate",
        error,
        "warning",
      );
      throw error;
    }
  }

  // Uploads never queue for a later connection: a chunk sent late would land
  // at the wrong offset. The caller resumes from uploads.status instead.
  private async uploadCall(
    method: Method,
    params: unknown,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const result = await this.callConnected(method, params, signal);
    if (isCancelled(result)) {
      throw new RequestCancelledError(`${method} request was cancelled`);
    }
    return result;
  }

  async uploadsBegin(
    params: UploadsBeginParams,
    signal?: AbortSignal,
  ): Promise<UploadInfo> {
    return (await this.uploadCall(
      Method.UploadsBegin,
      params,
      signal,
    )) as UploadInfo;
  }

  async uploadsChunk(
    params: UploadsChunkParams,
    signal?: AbortSignal,
  ): Promise<UploadInfo> {
    return (await this.uploadCall(
      Method.UploadsChunk,
      params,
      signal,
    )) as UploadInfo;
  }

  async uploadsStatus(
    uploadId: string,
    signal?: AbortSignal,
  ): Promise<UploadInfo> {
    return (await this.uploadCall(
      Method.UploadsStatus,
      { uploadId },
      signal,
    )) as UploadInfo;
  }

  async uploadsFinish(
    uploadId: string,
    signal?: AbortSignal,
  ): Promise<UploadInfo> {
    return (await this.uploadCall(
      Method.UploadsFinish,
      { uploadId },
      signal,
    )) as UploadInfo;
  }

  async uploadsCancel(uploadId: string): Promise<void> {
    await this.uploadCall(Method.UploadsCancel, { uploadId });
  }

  async mediaImage(
    params: MediaImageParams,
    signal?: AbortSignal,
  ): Promise<MediaImageResponse> {
    try {
      const result = await this.call(Method.MediaImage, params, signal);
      if (isCancelled(result)) {
        throw new RequestCancelledError("Media image request was cancelled");
      }
      return result as MediaImageResponse;
    } catch (error) {
      if (isRequestCancelledError(error)) throw error;
      if (isMissingMediaImageError(error) || isUnindexedMediaError(error)) {
        logger.warn("Media image unavailable:", error);
      } else {
        logMediaApiFailure(
          "Media image API call failed",
          "mediaImage",
          error,
          "warning",
        );
      }
      throw error;
    }
  }

  async mediaTagsUpdate(
    params: MediaTagsUpdateParams,
  ): Promise<MediaTagsUpdateResponse> {
    try {
      const result = await this.call(Method.MediaTagsUpdate, params);
      if (isCancelled(result)) {
        throw new RequestCancelledError(
          "Media tags update request was cancelled",
        );
      }
      return result as MediaTagsUpdateResponse;
    } catch (error) {
      if (isRequestCancelledError(error)) throw error;
      if (isUnindexedMediaError(error)) {
        logger.warn("Media tags update target is not indexed:", error);
      } else {
        logMediaApiFailure(
          "Media tags update API call failed",
          "mediaTagsUpdate",
          error,
        );
      }
      throw error;
    }
  }

  mediaTags(systems?: string[]): Promise<MediaTagsResponse> {
    return new Promise<MediaTagsResponse>((resolve, reject) => {
      const params = systems ? { systems } : {};
      this.call(Method.MediaTags, params)
        .then((result) => {
          try {
            const response = result as MediaTagsResponse;
            logger.debug(response);
            resolve(response);
          } catch (e) {
            logger.error("Error processing media tags response:", e);
            reject(
              new Error(
                `Failed to process media tags response: ${e instanceof Error ? e.message : String(e)}`,
              ),
            );
          }
        })
        .catch((error) => {
          logMediaApiFailure("Media tags API call failed", "mediaTags", error);
          reject(error);
        });
    });
  }

  mediaGenerate(params?: { systems?: string[] }): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.call(Method.MediaGenerate, params)
        .then(() => {
          resolve();
        })
        .catch((error) => {
          logMediaApiFailure(
            "Media generate API call failed",
            "mediaGenerate",
            error,
          );
          reject(error);
        });
    });
  }

  mediaGenerateCancel(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.call(Method.MediaGenerateCancel)
        .then(() => {
          resolve();
        })
        .catch((error) => {
          logMediaApiFailure(
            "Media generate cancel API call failed",
            "mediaGenerateCancel",
            error,
            "warning",
          );
          reject(error);
        });
    });
  }

  mediaGenerateResume(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.call(Method.MediaGenerateResume)
        .then(() => {
          resolve();
        })
        .catch((error) => {
          logMediaApiFailure(
            "Media generate resume API call failed",
            "mediaGenerateResume",
            error,
            "warning",
          );
          reject(error);
        });
    });
  }

  mediaCleanOrphans(): Promise<MediaCleanOrphansResponse> {
    return new Promise<MediaCleanOrphansResponse>((resolve, reject) => {
      this.call(Method.MediaCleanOrphans)
        .then((result) => {
          try {
            const response = result as MediaCleanOrphansResponse;
            logger.debug(response);
            resolve(response);
          } catch (e) {
            logger.error("Error processing media clean orphans response:", e, {
              category: "coreApi",
              action: "mediaCleanOrphans",
              severity: "error",
            });
            reject(
              new Error(
                `Failed to process media clean orphans response: ${e instanceof Error ? e.message : String(e)}`,
              ),
            );
          }
        })
        .catch((error) => {
          logMediaApiFailure(
            "Media clean orphans API call failed",
            "mediaCleanOrphans",
            error,
          );
          reject(error);
        });
    });
  }

  scrapers(): Promise<ScrapersResponse> {
    return new Promise<ScrapersResponse>((resolve, reject) => {
      this.call(Method.Scrapers)
        .then((result) => {
          if (isCancelled(result)) {
            reject(new RequestCancelledError("Scrapers request was cancelled"));
            return;
          }
          try {
            const response = requireArrayPropertyResponse<ScrapersResponse>(
              result,
              "scrapers",
              "scrapers",
              isScraper,
            );
            logger.debug(response);
            resolve(response);
          } catch (e) {
            logger.error("Error processing scrapers response:", e, {
              category: "coreApi",
              action: "scrapers",
              severity: "error",
            });
            reject(
              new Error(
                `Failed to process scrapers response: ${e instanceof Error ? e.message : String(e)}`,
              ),
            );
          }
        })
        .catch((error) => {
          logMediaApiFailure("Scrapers API call failed", "scrapers", error);
          reject(error);
        });
    });
  }

  mediaScrape(params: MediaScrapeParams): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.call(Method.MediaScrape, params)
        .then(() => {
          resolve();
        })
        .catch((error) => {
          logMediaApiFailure(
            "Media scrape API call failed",
            "mediaScrape",
            error,
          );
          reject(error);
        });
    });
  }

  mediaScrapeStatus(): Promise<ScrapingStatusNotification> {
    return new Promise<ScrapingStatusNotification>((resolve, reject) => {
      this.call(Method.MediaScrapeStatus)
        .then((result) => {
          try {
            const response = result as ScrapingStatusNotification;
            logger.debug(response);
            resolve(response);
          } catch (e) {
            logger.error("Error processing media scrape status response:", e, {
              category: "coreApi",
              action: "mediaScrapeStatus",
              severity: "error",
            });
            reject(
              new Error(
                `Failed to process media scrape status response: ${e instanceof Error ? e.message : String(e)}`,
              ),
            );
          }
        })
        .catch((error) => {
          logMediaApiFailure(
            "Media scrape status API call failed",
            "mediaScrapeStatus",
            error,
            "warning",
          );
          reject(error);
        });
    });
  }

  mediaScrapeCancel(): Promise<MediaScrapeCancelResponse> {
    return new Promise<MediaScrapeCancelResponse>((resolve, reject) => {
      this.call(Method.MediaScrapeCancel)
        .then((result) => {
          try {
            const response = result as MediaScrapeCancelResponse;
            logger.debug(response);
            resolve(response);
          } catch (e) {
            logger.error("Error processing media scrape cancel response:", e, {
              category: "coreApi",
              action: "mediaScrapeCancel",
              severity: "error",
            });
            reject(
              new Error(
                `Failed to process media scrape cancel response: ${e instanceof Error ? e.message : String(e)}`,
              ),
            );
          }
        })
        .catch((error) => {
          logMediaApiFailure(
            "Media scrape cancel API call failed",
            "mediaScrapeCancel",
            error,
            "warning",
          );
          reject(error);
        });
    });
  }

  mediaScrapeResume(): Promise<MediaScrapeResumeResponse> {
    return new Promise<MediaScrapeResumeResponse>((resolve, reject) => {
      this.call(Method.MediaScrapeResume)
        .then((result) => {
          try {
            const response = result as MediaScrapeResumeResponse;
            logger.debug(response);
            resolve(response);
          } catch (e) {
            logger.error("Error processing media scrape resume response:", e, {
              category: "coreApi",
              action: "mediaScrapeResume",
              severity: "error",
            });
            reject(
              new Error(
                `Failed to process media scrape resume response: ${e instanceof Error ? e.message : String(e)}`,
              ),
            );
          }
        })
        .catch((error) => {
          logMediaApiFailure(
            "Media scrape resume API call failed",
            "mediaScrapeResume",
            error,
            "warning",
          );
          reject(error);
        });
    });
  }

  systems(
    params?: SystemsParams,
    options?: { includeLaunchables?: boolean },
  ): Promise<SystemsResponse> {
    return new Promise<SystemsResponse>((resolve, reject) => {
      this.call(Method.Systems, params)
        .then((result) => {
          if (isCancelled(result)) {
            reject(new RequestCancelledError("Systems request was cancelled"));
            return;
          }
          try {
            const response = requireArrayPropertyResponse<SystemsResponse>(
              result,
              "systems",
              "systems",
              isSystem,
            );
            // Virtual launchables execute ZapScript directly and never own media
            // rows, so only callers that can launch or write them opt in. A
            // virtual system with a blank ZapScript is never listed.
            const systems = response.systems.filter(
              (system) =>
                !system.zapScript ||
                (options?.includeLaunchables === true &&
                  systemIsLaunchable(system)),
            );
            const filteredResponse = { ...response, systems };
            logger.debug(filteredResponse);
            resolve(filteredResponse);
          } catch (e) {
            logger.error("Error processing systems response:", e);
            reject(
              new Error(
                `Failed to process systems response: ${e instanceof Error ? e.message : String(e)}`,
              ),
            );
          }
        })
        .catch((error) => {
          if (isRequestCancelledError(error)) {
            logger.debug("Systems API call cancelled:", error);
          } else {
            logApiFailure("Systems API call failed:", error);
          }
          reject(error);
        });
    });
  }

  settings(): Promise<SettingsResponse> {
    return new Promise<SettingsResponse>((resolve, reject) => {
      this.call(Method.Settings)
        .then((result) => {
          try {
            const response = result as SettingsResponse;
            logger.debug(response);
            resolve(response);
          } catch (e) {
            logger.error("Error processing settings response:", e);
            reject(
              new Error(
                `Failed to process settings response: ${e instanceof Error ? e.message : String(e)}`,
              ),
            );
          }
        })
        .catch((error) => {
          logApiFailure("Settings API call failed:", error);
          reject(error);
        });
    });
  }

  settingsUpdate(params: UpdateSettingsRequest): Promise<void> {
    logger.debug("settings update", params);
    return new Promise<void>((resolve, reject) => {
      this.call(Method.SettingsUpdate, params)
        .then(() => {
          resolve();
        })
        .catch((error) => {
          logApiFailure("Settings update API call failed:", error);
          reject(error);
        });
    });
  }

  async profiles(): Promise<ProfilesResponse> {
    try {
      const result = await this.callConnected(Method.Profiles);
      if (isCancelled(result)) {
        throw new RequestCancelledError("Profiles request was cancelled");
      }
      return result as ProfilesResponse;
    } catch (error) {
      logApiFailure("Profiles API call failed:", error, {
        category: "api",
        action: "profiles",
        severity: "error",
      });
      throw error;
    }
  }

  async newProfile(params: NewProfileRequest): Promise<Profile> {
    try {
      const result = await this.callConnected(Method.ProfilesNew, params);
      if (isCancelled(result)) {
        throw new RequestCancelledError("New profile request was cancelled");
      }
      return result as Profile;
    } catch (error) {
      logApiFailure("New profile API call failed:", error, {
        category: "api",
        action: "newProfile",
        severity: "error",
      });
      throw error;
    }
  }

  async updateProfile(params: UpdateProfileRequest): Promise<Profile> {
    try {
      const result = await this.callConnected(Method.ProfilesUpdate, params);
      if (isCancelled(result)) {
        throw new RequestCancelledError("Update profile request was cancelled");
      }
      return result as Profile;
    } catch (error) {
      logApiFailure("Update profile API call failed:", error, {
        category: "api",
        action: "updateProfile",
        severity: "error",
      });
      throw error;
    }
  }

  async deleteProfile(profileId: string): Promise<void> {
    try {
      const result = await this.callConnected(Method.ProfilesDelete, {
        profileId,
      });
      if (isCancelled(result)) {
        throw new RequestCancelledError("Delete profile request was cancelled");
      }
    } catch (error) {
      logApiFailure("Delete profile API call failed:", error, {
        category: "api",
        action: "deleteProfile",
        severity: "error",
      });
      throw error;
    }
  }

  async activeProfile(): Promise<ActiveProfile | null> {
    try {
      const result = await this.callConnected(Method.ProfilesActive);
      if (isCancelled(result)) {
        throw new RequestCancelledError("Active profile request was cancelled");
      }
      return result as ActiveProfile | null;
    } catch (error) {
      logApiFailure("Active profile API call failed:", error, {
        category: "api",
        action: "activeProfile",
        severity: "error",
      });
      throw error;
    }
  }

  async switchProfile(
    params?: SwitchProfileRequest,
  ): Promise<ActiveProfile | null> {
    try {
      const result = await this.callConnected(Method.ProfilesSwitch, params);
      if (isCancelled(result)) {
        throw new RequestCancelledError("Switch profile request was cancelled");
      }
      return result as ActiveProfile | null;
    } catch (error) {
      logApiFailure("Switch profile API call failed:", error, {
        category: "api",
        action: "switchProfile",
        severity: "error",
      });
      throw error;
    }
  }

  async kiosk(): Promise<KioskResponse> {
    try {
      const result = await this.callConnected(Method.Kiosk);
      if (isCancelled(result)) {
        throw new RequestCancelledError("Kiosk request was cancelled");
      }
      return result as KioskResponse;
    } catch (error) {
      logApiFailure("Kiosk API call failed:", error, {
        category: "api",
        action: "kiosk",
        severity: "error",
      });
      throw error;
    }
  }

  async unlockKiosk(): Promise<KioskResponse> {
    try {
      const result = await this.callConnected(Method.KioskUnlock);
      if (isCancelled(result)) {
        throw new RequestCancelledError("Kiosk unlock request was cancelled");
      }
      return result as KioskResponse;
    } catch (error) {
      logApiFailure("Kiosk unlock API call failed:", error, {
        category: "api",
        action: "unlockKiosk",
        severity: "error",
      });
      throw error;
    }
  }

  async lockKiosk(): Promise<KioskResponse> {
    try {
      const result = await this.callConnected(Method.KioskLock);
      if (isCancelled(result)) {
        throw new RequestCancelledError("Kiosk lock request was cancelled");
      }
      return result as KioskResponse;
    } catch (error) {
      logApiFailure("Kiosk lock API call failed:", error, {
        category: "api",
        action: "lockKiosk",
        severity: "error",
      });
      throw error;
    }
  }

  async settingsAuthClaim(
    params: SettingsAuthClaimRequest,
    signal?: AbortSignal,
  ): Promise<SettingsAuthClaimResponse> {
    const result = await this.callConnected(
      Method.SettingsAuthClaim,
      params,
      signal,
    );
    if (isCancelled(result)) {
      throw new RequestCancelledError("Device link request was cancelled");
    }
    return result as SettingsAuthClaimResponse;
  }

  async settingsAuthStatus(
    params: SettingsAuthStatusRequest,
    signal?: AbortSignal,
  ): Promise<SettingsAuthStatusResponse> {
    const result = await this.callConnected(
      Method.SettingsAuthStatus,
      params,
      signal,
    );
    if (isCancelled(result)) {
      throw new RequestCancelledError(
        "Device link status request was cancelled",
      );
    }
    return result as SettingsAuthStatusResponse;
  }

  async settingsAuthUnlink(): Promise<SettingsAuthUnlinkResponse> {
    const result = await this.callConnected(Method.SettingsAuthUnlink);
    if (isCancelled(result)) {
      throw new RequestCancelledError("Device unlink request was cancelled");
    }
    return result as SettingsAuthUnlinkResponse;
  }

  async remoteActivity(signal?: AbortSignal): Promise<RemoteActivityResponse> {
    const result = await this.callConnected(
      Method.RemoteActivity,
      { limit: 1 },
      signal,
    );
    if (isCancelled(result)) {
      throw new RequestCancelledError(
        "Remote control status request was cancelled",
      );
    }
    return result as RemoteActivityResponse;
  }

  async settingsBackupStatus(
    signal?: AbortSignal,
  ): Promise<BackupStatusResponse> {
    const result = await this.callConnected(
      Method.SettingsBackupStatus,
      undefined,
      signal,
    );
    if (isCancelled(result)) {
      throw new RequestCancelledError(
        "Device backup status request was cancelled",
      );
    }
    return result as BackupStatusResponse;
  }

  /** Writes a local backup. Core has no deadline for it; it ends with the call. */
  async settingsBackupCreate(): Promise<BackupInfo> {
    const result = await this.callConnected(
      Method.SettingsBackup,
      undefined,
      undefined,
      { timeoutMs: null },
    );
    if (isCancelled(result)) {
      throw new RequestCancelledError("Backup request was cancelled");
    }
    return result as BackupInfo;
  }

  async settingsBackupList(signal?: AbortSignal): Promise<BackupListItem[]> {
    const result = await this.callConnected(
      Method.SettingsBackupList,
      undefined,
      signal,
    );
    if (isCancelled(result)) {
      throw new RequestCancelledError("Backup list request was cancelled");
    }
    if (result === null) return [];
    return requireArrayPropertyResponse<{ items: BackupListItem[] }>(
      { items: result },
      "items",
      "settings.backup.list",
      isBackupListItem,
    ).items;
  }

  async settingsBackupInspect(
    name: string,
    signal?: AbortSignal,
  ): Promise<BackupInfo> {
    const result = await this.callConnected(
      Method.SettingsBackupInspect,
      { name },
      signal,
    );
    if (isCancelled(result)) {
      throw new RequestCancelledError("Backup inspect request was cancelled");
    }
    return result as BackupInfo;
  }

  async settingsBackupDelete(name: string): Promise<void> {
    const result = await this.callConnected(Method.SettingsBackupDelete, {
      name,
    });
    if (isCancelled(result)) {
      throw new RequestCancelledError("Backup delete request was cancelled");
    }
  }

  /**
   * Restores a local backup. Core answers, then restarts, so the connection
   * drops straight after. The restore keeps running if this client goes away.
   */
  async settingsBackupRestore(name: string): Promise<BackupRestoreResponse> {
    const result = await this.callConnected(
      Method.SettingsBackupRestore,
      { name },
      undefined,
      { timeoutMs: null },
    );
    if (isCancelled(result)) {
      throw new RequestCancelledError("Backup restore request was cancelled");
    }
    return result as BackupRestoreResponse;
  }

  /** Uploads a cloud backup now. Core has no deadline for it. */
  async settingsBackupRemoteRun(): Promise<RemoteBackupRunResponse> {
    const result = await this.callConnected(
      Method.SettingsBackupRemoteRun,
      undefined,
      undefined,
      { timeoutMs: null },
    );
    if (isCancelled(result)) {
      throw new RequestCancelledError("Cloud backup request was cancelled");
    }
    return result as RemoteBackupRunResponse;
  }

  /** Lists every cloud backup on the account, including other devices'. */
  async settingsBackupRemoteList(
    signal?: AbortSignal,
  ): Promise<RemoteBackupListResponse> {
    const result = await this.callConnected(
      Method.SettingsBackupRemoteList,
      undefined,
      signal,
    );
    if (isCancelled(result)) {
      throw new RequestCancelledError(
        "Cloud backup list request was cancelled",
      );
    }
    // An account with no snapshots can come back as `items: null`.
    const response =
      isRecord(result) && result.items === null
        ? { ...result, items: [] }
        : result;
    return requireArrayPropertyResponse<RemoteBackupListResponse>(
      response,
      "items",
      "settings.backup.remote.list",
      isRemoteBackup,
    );
  }

  /**
   * Restores a cloud backup by ID. Like the local restore, Core answers and
   * then restarts.
   */
  async settingsBackupRemoteRestore(
    id: string,
  ): Promise<RemoteBackupRestoreResponse> {
    const result = await this.callConnected(
      Method.SettingsBackupRemoteRestore,
      { id },
      undefined,
      { timeoutMs: null },
    );
    if (isCancelled(result)) {
      throw new RequestCancelledError(
        "Cloud backup restore request was cancelled",
      );
    }
    return result as RemoteBackupRestoreResponse;
  }

  mappings(params?: AllMappingsParams): Promise<AllMappingsResponse> {
    return new Promise<AllMappingsResponse>((resolve, reject) => {
      this.call(Method.Mappings, params)
        .then((result) => {
          if (isCancelled(result)) {
            reject(new RequestCancelledError("Mappings request was cancelled"));
            return;
          }
          try {
            const response = requireArrayPropertyResponse<AllMappingsResponse>(
              result,
              "mappings",
              "mappings",
              isMapping,
            );
            const normalizedResponse = {
              ...response,
              mappings: response.mappings.map((mapping) => ({
                ...mapping,
                type: normalizeMappingType(mapping.type),
                source: mapping.source ?? "database",
                readOnly: mapping.readOnly ?? false,
              })),
            };
            logger.debug(normalizedResponse);
            resolve(normalizedResponse);
          } catch (e) {
            logger.error("Error processing mappings response:", e);
            reject(
              new Error(
                `Failed to process mappings response: ${e instanceof Error ? e.message : String(e)}`,
              ),
            );
          }
        })
        .catch((error) => {
          logApiFailure("Mappings API call failed:", error);
          reject(error);
        });
    });
  }

  newMapping(params: AddMappingRequest): Promise<void> {
    logger.debug("mappings new", params);
    return new Promise<void>((resolve, reject) => {
      this.call(Method.MappingsNew, params)
        .then(() => {
          resolve();
        })
        .catch((error) => {
          logApiFailure("New mapping API call failed:", error);
          reject(error);
        });
    });
  }

  updateMapping(params: UpdateMappingRequest): Promise<void> {
    logger.debug("mappings update", params);
    return new Promise<void>((resolve, reject) => {
      this.call(Method.MappingsUpdate, params)
        .then(() => {
          resolve();
        })
        .catch((error) => {
          logApiFailure("Update mapping API call failed:", error);
          reject(error);
        });
    });
  }

  deleteMapping(params: { id: number }): Promise<void> {
    logger.debug("mappings delete", params);
    return new Promise<void>((resolve, reject) => {
      this.call(Method.MappingsDelete, params)
        .then(() => {
          resolve();
        })
        .catch((error) => {
          logApiFailure("Delete mapping API call failed:", error);
          reject(error);
        });
    });
  }

  mappingsReload(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.call(Method.MappingsReload)
        .then(() => {
          resolve();
        })
        .catch((error) => {
          logApiFailure("Mappings reload API call failed:", error);
          reject(error);
        });
    });
  }

  media(): Promise<MediaResponse> {
    return new Promise<MediaResponse>((resolve, reject) => {
      this.call(Method.Media)
        .then((result) => {
          if (isCancelled(result)) {
            resolve(result as unknown as MediaResponse);
            return;
          }
          try {
            const response = requireMediaResponse(result);
            logger.debug(response);
            resolve(response);
          } catch (e) {
            logger.error("Error processing media response:", e);
            reject(
              new Error(
                `Failed to process media response: ${e instanceof Error ? e.message : String(e)}`,
              ),
            );
          }
        })
        .catch((error) => {
          logMediaApiFailure("Media API call failed", "media", error);
          reject(error);
        });
    });
  }

  tokens(): Promise<TokensResponse> {
    return new Promise<TokensResponse>((resolve, reject) => {
      this.call(Method.Tokens)
        .then((result) => {
          try {
            const response = result as TokensResponse;
            logger.debug(response);
            resolve(response);
          } catch (e) {
            logger.error("Error processing tokens response:", e);
            reject(
              new Error(
                `Failed to process tokens response: ${e instanceof Error ? e.message : String(e)}`,
              ),
            );
          }
        })
        .catch((error) => {
          logApiFailure("Tokens API call failed:", error);
          reject(error);
        });
    });
  }

  stop(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.call(Method.Stop)
        .then(() => {
          resolve();
        })
        .catch((error) => {
          logApiFailure("Stop API call failed:", error);
          reject(error);
        });
    });
  }

  mediaControl(params: MediaControlRequest): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.call(Method.MediaControl, params)
        .then((result) => {
          if (isCancelled(result)) {
            reject(
              new RequestCancelledError(
                "Media control request was not delivered",
              ),
            );
            return;
          }
          resolve();
        })
        .catch((error) => {
          logMediaApiFailure(
            "Media control API call failed",
            "mediaControl",
            error,
          );
          reject(error);
        });
    });
  }

  mediaActive(): Promise<PlayingResponse | null> {
    return new Promise<PlayingResponse | null>((resolve, reject) => {
      this.call(Method.MediaActive)
        .then((result) => {
          if (isCancelled(result)) {
            resolve(null);
            return;
          }
          resolve(result as PlayingResponse | null);
        })
        .catch((error) => {
          logMediaApiFailure(
            "Media active API call failed",
            "mediaActive",
            error,
          );
          reject(error);
        });
    });
  }

  mediaActiveUpdate(params: MediaActiveUpdateRequest): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.call(Method.MediaActiveUpdate, params)
        .then(() => {
          resolve();
        })
        .catch((error) => {
          logMediaApiFailure(
            "Media active update API call failed",
            "mediaActiveUpdate",
            error,
          );
          reject(error);
        });
    });
  }

  settingsReload(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.call(Method.SettingsReload)
        .then(() => {
          resolve();
        })
        .catch((error) => {
          logApiFailure("Settings reload API call failed:", error);
          reject(error);
        });
    });
  }

  readers(): Promise<ReadersResponse> {
    return new Promise<ReadersResponse>((resolve, reject) => {
      this.call(Method.Readers)
        .then((result) => {
          resolve(normalizeReadersResponse(result));
        })
        .catch((error) => {
          logCoreApiFailure("Readers API call failed", error);
          reject(error);
        });
    });
  }

  /**
   * Synchronously check if the transport is currently connected.
   * Useful for determining write method without making async API calls.
   */
  isConnected(): boolean {
    return this.transport?.isConnected ?? false;
  }

  async hasWriteCapableReader(): Promise<boolean> {
    try {
      const response = await this.readers();
      if (!response?.readers || !Array.isArray(response.readers)) {
        return false;
      }
      return response.readers.some(
        (reader) =>
          reader.connected &&
          Array.isArray(reader.capabilities) &&
          reader.capabilities.some((capability) =>
            capability.toLowerCase().includes("write"),
          ),
      );
    } catch (error) {
      logCoreApiFailure("Failed to check write capable readers", error);
      return false;
    }
  }

  readersWriteCancel(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      // Core 2.9.0+ rejects a missing params object; older Cores ignore it.
      this.call(Method.ReadersWriteCancel, {})
        .then(() => {
          resolve();
        })
        .catch((error) => {
          logApiFailure("Readers write cancel API call failed:", error);
          reject(error);
        });
    });
  }

  launchers(): Promise<LaunchersResponse> {
    return new Promise<LaunchersResponse>((resolve, reject) => {
      this.call(Method.Launchers)
        .then((result) => {
          if (isCancelled(result)) {
            reject(
              new RequestCancelledError("Launchers request was cancelled"),
            );
            return;
          }
          try {
            const response = requireArrayPropertyResponse<LaunchersResponse>(
              result,
              "launchers",
              "launchers",
              isLauncher,
            );
            logger.debug(response);
            resolve(response);
          } catch (e) {
            logger.error("Error processing launchers response:", e);
            reject(
              new Error(
                `Failed to process launchers response: ${e instanceof Error ? e.message : String(e)}`,
              ),
            );
          }
        })
        .catch((error) => {
          logApiFailure("Launchers API call failed:", error);
          reject(error);
        });
    });
  }

  launchersRefresh(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.call(Method.LaunchersRefresh)
        .then(() => {
          resolve();
        })
        .catch((error) => {
          logApiFailure("Launchers refresh API call failed:", error);
          reject(error);
        });
    });
  }

  settingsLogsDownload(): Promise<LogDownloadResponse> {
    return this.call(
      Method.SettingsLogsDownload,
    ) as Promise<LogDownloadResponse>;
  }

  playtime(): Promise<PlaytimeStatus> {
    return new Promise<PlaytimeStatus>((resolve, reject) => {
      this.call(Method.Playtime)
        .then((result) => {
          try {
            const response = result as PlaytimeStatus;
            logger.debug(response);
            resolve(response);
          } catch (e) {
            logger.error("Error processing playtime response:", e);
            reject(
              new Error(
                `Failed to process playtime response: ${e instanceof Error ? e.message : String(e)}`,
              ),
            );
          }
        })
        .catch((error) => {
          logCoreApiFailure("Playtime API call failed", error);
          reject(error);
        });
    });
  }

  playtimeLimits(): Promise<PlaytimeLimitsConfig> {
    return new Promise<PlaytimeLimitsConfig>((resolve, reject) => {
      this.call(Method.PlaytimeLimits)
        .then((result) => {
          try {
            const response = result as PlaytimeLimitsConfig;
            logger.debug(response);
            resolve(response);
          } catch (e) {
            logger.error("Error processing playtime limits response:", e);
            reject(
              new Error(
                `Failed to process playtime limits response: ${e instanceof Error ? e.message : String(e)}`,
              ),
            );
          }
        })
        .catch((error) => {
          logCoreApiFailure("Playtime limits API call failed", error);
          reject(error);
        });
    });
  }

  playtimeLimitsUpdate(params: PlaytimeLimitsUpdateRequest): Promise<void> {
    logger.debug("playtime limits update", params);
    return new Promise<void>((resolve, reject) => {
      this.call(Method.PlaytimeLimitsUpdate, params)
        .then(() => {
          resolve();
        })
        .catch((error) => {
          logApiFailure("Playtime limits update API call failed:", error);
          reject(error);
        });
    });
  }

  inbox(): Promise<InboxResponse> {
    return new Promise<InboxResponse>((resolve, reject) => {
      this.call(Method.Inbox)
        .then((result) => {
          try {
            const response = result as InboxResponse;
            logger.debug(response);
            resolve(response);
          } catch (e) {
            logger.error("Error processing inbox response:", e, {
              category: "api",
              action: "inbox.process",
              severity: "error",
            });
            reject(
              new Error(
                `Failed to process inbox response: ${e instanceof Error ? e.message : String(e)}`,
              ),
            );
          }
        })
        .catch((error) => {
          logCoreApiFailure("Inbox API call failed", error, {
            category: "api",
            action: "inbox.fetch",
            severity: "error",
          });
          reject(error);
        });
    });
  }

  inboxDelete(params: DeleteInboxRequest): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.call(Method.InboxDelete, params)
        .then(() => {
          resolve();
        })
        .catch((error) => {
          // The caller decides whether this is a failure: a message that is
          // already gone on Core is not one.
          logger.debug("Inbox delete API call failed:", error);
          reject(error);
        });
    });
  }

  inboxClear(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.call(Method.InboxClear)
        .then(() => {
          resolve();
        })
        .catch((error) => {
          logApiFailure("Inbox clear API call failed:", error, {
            category: "api",
            action: "inbox.clear",
            severity: "error",
          });
          reject(error);
        });
    });
  }
}

export const CoreAPI = new CoreApi();

const INVALID_DEVICE_ADDRESS_MESSAGE = "Invalid device address";

export class InvalidDeviceAddressError extends Error {
  constructor(message = INVALID_DEVICE_ADDRESS_MESSAGE) {
    super(message);
    this.name = "InvalidDeviceAddressError";
  }
}

export interface ValidDeviceAddress {
  ok: true;
  address: string;
  host: string;
  port: number;
  wsUrl: string;
}

export interface InvalidDeviceAddress {
  ok: false;
  errorKey: "settings.deviceAddressRequired" | "settings.deviceAddressInvalid";
  message: string;
}

export type DeviceAddressValidationResult =
  | ValidDeviceAddress
  | InvalidDeviceAddress;

function invalidDeviceAddress(
  errorKey: InvalidDeviceAddress["errorKey"] = "settings.deviceAddressInvalid",
): InvalidDeviceAddress {
  return {
    ok: false,
    errorKey,
    message:
      errorKey === "settings.deviceAddressRequired"
        ? "Enter a device address"
        : INVALID_DEVICE_ADDRESS_MESSAGE,
  };
}

/**
 * Validate an address the user typed, in the shape the settings form wants.
 *
 * Parsing lives in `@/lib/devices/endpoint` so that a stored endpoint and a
 * typed one can never disagree about what a given host means; this is the
 * translation to a form-facing result with an i18n error key.
 */
export function validateDeviceAddress(
  input: string,
): DeviceAddressValidationResult {
  if (!input.trim()) {
    return invalidDeviceAddress("settings.deviceAddressRequired");
  }

  const parsed = parseDeviceEndpoint(input);
  if (!parsed.ok) return invalidDeviceAddress();

  const { address, host, port, wsUrl } = parsed.endpoint;
  return { ok: true, address, host, port, wsUrl };
}

export function isInvalidDeviceAddressError(error: unknown): boolean {
  return (
    error instanceof InvalidDeviceAddressError ||
    (error instanceof Error && error.message === INVALID_DEVICE_ADDRESS_MESSAGE)
  );
}

/** Parse a device address into host and numeric port. Handles IPv4, hostname, and IPv6. */
export function parseDeviceAddress(address: string): {
  host: string;
  port: number;
} {
  const parsed = parseDeviceEndpoint(address);
  if (parsed.ok) {
    return { host: parsed.endpoint.host, port: parsed.endpoint.port };
  }
  return { host: "", port: DEFAULT_DEVICE_PORT };
}
