export enum Method {
  Run = "run",
  Confirm = "confirm",
  Stop = "stop",
  Tokens = "tokens",
  History = "tokens.history",
  Media = "media",
  MediaSearch = "media.search",
  MediaLookup = "media.lookup",
  MediaBrowse = "media.browse",
  MediaBrowseIndex = "media.browse.index",
  MediaMeta = "media.meta",
  MediaImage = "media.image",
  MediaGenerate = "media.generate",
  MediaGenerateCancel = "media.generate.cancel",
  MediaGenerateResume = "media.generate.resume",
  MediaCleanOrphans = "media.clean.orphans",
  MediaActive = "media.active",
  MediaActiveUpdate = "media.active.update",
  MediaControl = "media.control",
  MediaHistory = "media.history",
  MediaHistoryTop = "media.history.top",
  MediaTags = "media.tags",
  MediaTagsUpdate = "media.tags.update",
  MediaMetaUpdate = "media.meta.update",
  UploadsBegin = "uploads.begin",
  UploadsChunk = "uploads.chunk",
  UploadsStatus = "uploads.status",
  UploadsFinish = "uploads.finish",
  UploadsCancel = "uploads.cancel",
  Decks = "decks",
  DecksGet = "decks.get",
  DecksNew = "decks.new",
  DecksUpdate = "decks.update",
  DecksDelete = "decks.delete",
  DecksOpen = "decks.open",
  Systems = "systems",
  Settings = "settings",
  SettingsUpdate = "settings.update",
  SettingsReload = "settings.reload",
  SettingsAuthClaim = "settings.auth.claim",
  SettingsAuthStatus = "settings.auth.status",
  SettingsAuthUnlink = "settings.auth.unlink",
  RemoteActivity = "remote.activity",
  SettingsBackup = "settings.backup",
  SettingsBackupList = "settings.backup.list",
  SettingsBackupInspect = "settings.backup.inspect",
  SettingsBackupDelete = "settings.backup.delete",
  SettingsBackupRestore = "settings.backup.restore",
  SettingsBackupStatus = "settings.backup.status",
  SettingsBackupRemoteRun = "settings.backup.remote.run",
  SettingsBackupRemoteList = "settings.backup.remote.list",
  SettingsBackupRemoteRestore = "settings.backup.remote.restore",
  SettingsLogsDownload = "settings.logs.download",
  Launchers = "launchers",
  LaunchersRefresh = "launchers.refresh",
  Mappings = "mappings",
  MappingsNew = "mappings.new",
  MappingsDelete = "mappings.delete",
  MappingsUpdate = "mappings.update",
  MappingsReload = "mappings.reload",
  Readers = "readers",
  ReadersWrite = "readers.write",
  ReadersWriteCancel = "readers.write.cancel",
  Version = "version",
  Playtime = "playtime",
  Profiles = "profiles",
  ProfilesNew = "profiles.new",
  ProfilesUpdate = "profiles.update",
  ProfilesDelete = "profiles.delete",
  ProfilesActive = "profiles.active",
  ProfilesSwitch = "profiles.switch",
  Kiosk = "kiosk",
  KioskUnlock = "kiosk.unlock",
  KioskLock = "kiosk.lock",
  PlaytimeLimits = "settings.playtime.limits",
  PlaytimeLimitsUpdate = "settings.playtime.limits.update",
  Inbox = "inbox",
  InboxDelete = "inbox.delete",
  InboxClear = "inbox.clear",
  ClientsCurrent = "clients.current",
  ClientsPairStart = "clients.pair.start",
  ClientsPairCancel = "clients.pair.cancel",
  Scrapers = "scrapers",
  MediaScrape = "media.scrape",
  MediaScrapeStatus = "media.scrape.status",
  MediaScrapeCancel = "media.scrape.cancel",
  MediaScrapeResume = "media.scrape.resume",
  InputKeyboard = "input.keyboard",
  InputGamepad = "input.gamepad",
  Screenshot = "screenshot",
}

export enum Notification {
  ReadersConnected = "readers.added",
  ReadersDisconnected = "readers.removed",
  TokensLaunching = "running",
  TokensScanned = "tokens.added",
  TokensRemoved = "tokens.removed",
  TokensStaged = "tokens.staged",
  TokensStagedReady = "tokens.staged.ready",
  MediaStarted = "media.started",
  MediaStopped = "media.stopped",
  MediaPlayback = "media.playback",
  PlaylistsChanged = "playlists.changed",
  MediaIndexing = "media.indexing",
  DecksChanged = "decks.changed",
  PlaytimeLimitWarning = "playtime.limit.warning",
  PlaytimeLimitReached = "playtime.limit.reached",
  InboxAdded = "inbox.added",
  MediaScraping = "media.scraping",
  ClientsPaired = "clients.paired",
  RunFailed = "run.failed",
  BackupState = "backup.state",
  KioskState = "kiosk.state",
}

/**
 * Payload of `backup.state` (Core 2.16+). Sent when a game starts or stops
 * during a backup operation, and once with `finished` when a write operation
 * (create, delete, restore, upload) ends, whatever its outcome.
 */
export interface BackupStateParams {
  /** Operation kind, as in `settings.backup.status` (e.g. `remote-upload`). */
  operation?: string;
  paused: boolean;
  throttled: boolean;
  finished?: boolean;
}

/**
 * Payload of `run.failed` (Core 2.18+), sent to every client for every
 * ZapScript run that ends in failure.
 */
export interface RunFailedParams {
  /** `Reader`, `API`, `Playlist`, `Hook`, `Control`, `Remote` or `GMC`. */
  source: string;
  /** Error category, the same values the `run` method reports. */
  category: string;
  /** Short English description; never a path or token contents. */
  message: string;
  readerId?: string;
  /** The token's ZapScript, credentials redacted. It can hold a media path. */
  script?: string;
  /** Name of the command that failed. */
  command?: string;
  /** Set when the run was a playlist item. */
  playlistId?: string;
  /** Zero-based index of that item in the playlist. */
  playlistIndex?: number;
}

export interface VersionResponse {
  version: string;
  platform: string;
}

export type ClientRole = "admin" | "member";

/**
 * A connection's effective authority, reported by Core 2.17+. `localhost` and
 * `admin` may change device-management settings such as Online settings;
 * `legacy` is an unpaired compatibility client that never can.
 */
export type ClientAccess = "localhost" | "admin" | "member" | "legacy";

export enum ClientCapability {
  ProfilesManage = "profiles.manage",
  SettingsWrite = "settings.write",
}

export interface ClientsCurrentResponse {
  paired: boolean;
  role: ClientRole | null;
  capabilities: string[];
  /** Absent before Core 2.17. */
  access?: ClientAccess;
}

export interface ClientsPairStartResponse {
  pin: string;
  /** Unix seconds. */
  expiresAt: number;
}

export interface ClientsPairedNotification {
  clientId: string;
  clientName: string;
}

export interface LaunchRequest {
  type?: string;
  uid?: string;
  text?: string;
  data?: string;
  unsafe?: boolean;
}

export interface WriteRequest {
  text: string;
}

export interface Profile {
  profileId: string;
  name: string;
  role: ClientRole;
  switchId?: string;
  hasPin: boolean;
  limitsEnabled?: boolean;
  dailyLimit?: string;
  sessionLimit?: string;
  lastUsedAt?: number;
  createdAt: number;
  lastUpdatedAt: number;
}

export interface ProfilesResponse {
  profiles: Profile[];
}

export type ActiveProfile = Pick<
  Profile,
  | "profileId"
  | "name"
  | "role"
  | "hasPin"
  | "limitsEnabled"
  | "dailyLimit"
  | "sessionLimit"
>;

/** Core's kiosk lock (Core 2.23+). Also the payload of `kiosk.state`. */
export interface KioskResponse {
  /** `unlocked` is a temporary unlock that ends by itself. */
  state: "off" | "locked" | "unlocked";
  /** RFC 3339 end of a temporary unlock. Only while `state` is `unlocked`. */
  unlockUntil?: string;
}

export interface NewProfileRequest {
  name: string;
  role?: ClientRole;
  pin?: string;
  limitsEnabled?: boolean;
  dailyLimit?: string;
  sessionLimit?: string;
}

export interface UpdateProfileRequest {
  profileId: string;
  name?: string;
  role?: ClientRole;
  pin?: string;
  clearPin?: boolean;
  limitsEnabled?: boolean;
  dailyLimit?: string;
  sessionLimit?: string;
  clearLimits?: boolean;
  regenerateSwitchId?: boolean;
}

export interface SwitchProfileRequest {
  profileId?: string;
  switchId?: string;
  pin?: string;
}

export interface InputKeyboardRequest {
  keys: string;
}

export interface InputGamepadRequest {
  buttons: string;
}

export interface SettingsAuthClaimRequest {
  claimUrl: string;
  token: string;
}

export interface SettingsAuthClaimResponse {
  domains: string[];
}

export interface SettingsAuthStatusRequest {
  url: string;
}

export interface SettingsAuthStatusResponse {
  linked: boolean;
}

export interface SettingsAuthUnlinkResponse {
  domains: string[];
}

export type RemoteControlState =
  | "unknown"
  | "disabled"
  | "unlinked"
  | "connecting"
  | "waiting"
  | "unavailable"
  | "credential_rejected"
  | "error";

export interface RemoteActivityResponse {
  status: {
    state: RemoteControlState;
    lastContactAt?: string;
    lastErrorCode?: string;
  };
}

export interface BackupCategoryStatus {
  files: number;
  bytes: number;
  enabled: boolean;
}

export interface BackupWarning {
  category: string;
  path: string;
  reason: string;
}

export interface BackupStatusEntry {
  lastRunAt?: string;
  lastSuccessAt?: string;
  lastSnapshotCreatedAt?: string;
  availabilityCheckedAt?: string;
  deviceName?: string;
  linkedAt?: string;
  categories?: Record<string, BackupCategoryStatus>;
  schedule?: "daily" | "weekly" | "manual";
  lastError?: string;
  availability?: "available" | "unavailable" | "unknown";
  lastStatus: string;
  warnings?: BackupWarning[];
  lastBackupSize: number;
  skippedFiles?: number;
  linked?: boolean;
  enabled: boolean;
  lastRunNoChanges?: boolean;
  /** Remote entry only; omitted by older Cores or when the service has none. */
  protection?: BackupProtection;
  /** Remote entry only; the last scheduled backup that failed or was skipped. */
  lastAttempt?: BackupAttempt;
}

/** State is never, removed, failed, stale or protected; others are unknown. */
export interface BackupProtection {
  state: string;
  lastSuccessAt?: string;
  recoveryPoints: number;
  lastVerifiedAt?: string;
}

/** Status is failed or skipped; reason is a lowercase code like quota_exceeded. */
export interface BackupAttempt {
  at: string;
  status: string;
  reason: string;
}

/** A local backup archive in `settings.backup.list`, newest first. */
export interface BackupListItem {
  name: string;
  createdAt: string;
  path?: string;
  size: number;
}

/** A local backup archive's manifest summary. */
export interface BackupInfo extends BackupListItem {
  /** `success` or `partial` (some files were skipped). */
  status: string;
  /** `valid` after a create, `unchecked` from inspect. */
  integrity: string;
  categories?: Record<string, BackupCategoryStatus>;
  warnings?: BackupWarning[];
  error?: string;
}

export interface BackupRestoreResponse {
  restoredFrom: BackupInfo;
  preRestoreBackup?: BackupInfo;
}

export interface RemoteBackupCategory {
  files: number;
  bytes: number;
}

export interface RemoteBackupSourceDevice {
  id: string;
  name: string;
  linked: boolean;
  /** True when this device made the backup. */
  current: boolean;
  platform?: string;
}

/** A cloud snapshot. The list covers every device on the account. */
export interface RemoteBackup {
  id: string;
  backupType: string;
  schemaVersion: number;
  createdAt: string;
  sizeBytes: number;
  manifestHash: string;
  categories: Record<string, RemoteBackupCategory>;
  coreVersion?: string;
  /** Core only restores a snapshot whose platform matches the device's. */
  platform?: string;
  verifiedAt?: string;
  restoredAt?: string;
  sourceDevice?: RemoteBackupSourceDevice;
  /** Made with a newer schema than this Core can restore. */
  incompatible?: boolean;
}

export interface RemoteBackupListResponse {
  items: RemoteBackup[];
  storageUsedBytes: number;
  storageQuotaBytes: number;
}

export interface RemoteBackupRunResponse {
  backup: RemoteBackup;
  categories: Record<string, RemoteBackupCategory>;
  warnings?: BackupWarning[];
  uploadedFiles: number;
  dedupedFiles: number;
  skippedFiles?: number;
  uploadedPacks: number;
  uploadedBytes: number;
  storageUsedBytes?: number;
  storageQuotaBytes?: number;
  /** The snapshot already matched the last one, so nothing was uploaded. */
  noChanges?: boolean;
}

export interface RemoteBackupRestoreResponse {
  restoredFrom: RemoteBackup;
  preRestoreBackup?: BackupInfo;
}

export interface BackupStatusResponse {
  activeSince?: string;
  activeOperation?: string;
  local: BackupStatusEntry;
  remote: BackupStatusEntry;
}

export interface DeviceClaimResponse {
  claim_url: string;
  token: string;
  expires_at: string;
}

export interface ScreenshotResponse {
  path: string;
  data: string;
  size: number;
}

export interface SearchParams {
  query: string;
  systems: string[];
  maxResults?: number;
  tags?: string[];
  cursor?: string;
}

export interface TagInfo {
  tag: string;
  type: string;
  label?: string;
}

export type MediaBrowseEntryType = "root" | "directory" | "media";
export type MediaBrowseSort =
  | "name-asc"
  | "name-desc"
  | "filename-asc"
  | "filename-desc";

export interface MediaBrowseParams {
  path?: string;
  systems?: string[];
  maxResults?: number;
  cursor?: string;
  letter?: string;
  sort?: MediaBrowseSort;
}

export interface DeckCardScript {
  name: string;
  zapscript: string;
}

export interface DeckItem {
  id: number;
  position: number;
  kind: "script" | "card";
  name: string;
  zapscript?: string;
  cardId?: string;
  scripts?: DeckCardScript[];
  metadata?: Record<string, unknown>;
  media?: {
    system: string;
    path: string;
    name: string;
    tags?: string[];
    available: boolean;
  };
}

export interface Deck {
  deckId: string;
  name: string;
  description: string;
  owned: boolean;
  locked: boolean;
  /** A copy of a deck the linked account saved from another account. */
  saved?: boolean;
  /** The saved deck owner's name, when the account gave one. */
  ownedBy?: string;
  /** The link an unowned deck was fetched from. */
  sourceUrl?: string;
  itemCount: number;
  items?: DeckItem[];
  metadata?: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
}

export interface DecksResponse {
  decks: Deck[];
}

export type DeckItemInput =
  | { kind: "media"; mediaId: number; name?: string }
  | { kind: "media"; system: string; path: string; name?: string }
  | { kind: "script"; name: string; zapscript: string }
  | {
      kind: "card";
      cardId: string;
      name?: string;
      scripts?: DeckCardScript[];
      metadata?: Record<string, unknown>;
    }
  | { id: number };

export interface DeckNewParams {
  name: string;
  description?: string;
  items?: Exclude<DeckItemInput, { id: number }>[];
}

export interface DeckUpdateParams {
  deckId: string;
  name?: string;
  description?: string;
  items?: DeckItemInput[];
  addItems?: Exclude<DeckItemInput, { id: number }>[];
  removeItemIds?: number[];
}

export interface MediaBrowseEntry {
  mediaId?: number;
  name: string;
  path: string;
  type: MediaBrowseEntryType;
  fileCount?: number;
  systemId?: string;
  systemIds?: string[];
  systemName?: string;
  zapScript?: string;
  relativePath?: string;
  group?: string;
  description?: string;
  tags?: TagInfo[];
  disambiguatingTags?: TagInfo[];
  hasCover?: boolean;
  /**
   * Stands for several discs of one game. Its launch fields point at one
   * disc. A directory's `path` is the folder; an entry made from a search
   * result has the disc's path. `multiDiscFolderPath` gives the folder.
   */
  multiDisc?: boolean;
  /**
   * Set by the app on entries for files on this device rather than on Core
   * (src/lib/localPlayback/library.ts). Core never sends it.
   */
  local?: true;
}

export interface MediaBrowseResponse {
  path: string;
  entries: MediaBrowseEntry[];
  totalFiles: number;
  totalDirs?: number;
  pagination?: Pagination;
}

export interface MediaBrowseIndexParams {
  path?: string;
  systems?: string[];
  sort?: MediaBrowseSort;
}

export interface MediaBrowseIndexGroup {
  key: string;
  label: string;
  count: number;
  cursor: string;
  offset: number;
}

export interface MediaBrowseIndexResponse {
  scheme: string;
  totalFiles: number;
  groups: MediaBrowseIndexGroup[];
}

export interface MediaRef {
  mediaId?: number;
  system?: string;
  path?: string;
}

export type MediaMetaParams = MediaRef;

export interface MediaMetaProperty {
  text: string;
  contentType: string;
  extension?: string;
  blobSize?: number;
}

export interface MediaMetaSystemRef {
  id: string;
  name: string;
}

export interface MediaMetaTitle {
  slug: string;
  secondarySlug?: string;
  name: string;
  slugLength: number;
  slugWordCount: number;
  system: MediaMetaSystemRef;
  tags: TagInfo[];
  properties: Record<string, MediaMetaProperty>;
  availableImageTypes?: string[];
  /** Title fields set by hand: `name`, `description`, `tags.<type>`. */
  userEdited?: string[];
}

export interface MediaMeta {
  path: string;
  parentDir: string;
  isMissing: boolean;
  tags: TagInfo[];
  properties: Record<string, MediaMetaProperty>;
  launcherOverride?: string;
  availableImageTypes?: string[];
  /** Images of this file set by hand, as `images.<kind>`. */
  userEdited?: string[];
  title: MediaMetaTitle;
}

export interface MediaMetaResponse {
  media: MediaMeta;
}

/** Title tag types media.meta.update can edit. */
export const EDITABLE_MEDIA_TAG_TYPES = [
  "developer",
  "publisher",
  "year",
  "genre",
  "players",
] as const;
export type EditableMediaTagType = (typeof EDITABLE_MEDIA_TAG_TYPES)[number];

/** Image kinds the App lets a user set, the cover first. */
export const EDITABLE_MEDIA_IMAGE_KINDS = [
  "image",
  "boxart",
  "screenshot",
  "titleshot",
  "wheel",
] as const;
export type EditableMediaImageKind =
  (typeof EDITABLE_MEDIA_IMAGE_KINDS)[number];

/** A finished upload of purpose `media-image`. */
export interface MediaImageInput {
  kind: "upload";
  uploadId: string;
}

/** A field left out is untouched; `null` resets it. */
export interface MediaMetaPatch {
  name?: string | null;
  description?: string | null;
  tags?: Partial<Record<EditableMediaTagType, string[] | null>>;
  images?: Partial<Record<EditableMediaImageKind, MediaImageInput | null>>;
}

export type MediaMetaUpdateParams = MediaRef & { media: MediaMetaPatch };

export const UPLOAD_PURPOSE_MEDIA_IMAGE = "media-image";

export interface UploadsBeginParams {
  purpose: string;
  size: number;
  sha256: string;
}

export interface UploadsChunkParams {
  uploadId: string;
  offset: number;
  /** The chunk's bytes, base64 encoded. */
  data: string;
}

export interface UploadInfo {
  uploadId: string;
  purpose: string;
  size: number;
  received: number;
  chunkSize: number;
  finished: boolean;
}

export type MediaImageParams = MediaRef & {
  imageTypes?: string[];
  maxSize?: number;
};

export interface MediaImageResponse {
  contentType: string;
  extension?: string;
  data: string;
  typeTag: string;
}

export interface SearchResultGame {
  mediaId?: number;
  system: System;
  name: string;
  path: string;
  relativePath?: string;
  zapScript?: string;
  tags: TagInfo[];
  disambiguatingTags?: TagInfo[];
  /** Stands for a multi-disc folder; `path` is the disc it launches. */
  multiDisc?: boolean;
  /** A file on this device; set by the app, never by Core. */
  local?: true;
}

export interface MediaLookupParams {
  system: string;
  name: string;
  fuzzySystem?: boolean;
}

export interface MediaLookupResponse {
  match: (SearchResultGame & { confidence: number }) | null;
}

export interface Pagination {
  nextCursor: string | null;
  hasNextPage: boolean;
  pageSize: number;
}

export interface SearchResultsResponse {
  results: SearchResultGame[];
  total: number;
  pagination?: Pagination;
}

export interface System {
  id: string;
  name: string;
  category?: string;
  releaseDate?: string;
  manufacturer?: string;
  zapScript?: string;
  mediaCount?: number;
  /** Has files on this device in it; set by the app, never by Core. */
  hasLocalMedia?: true;
}

/** A launcher Core can start media with; `id` is what `?launcher=` takes. */
export interface Launcher {
  id: string;
  systemId?: string;
  systemName?: string;
  available: boolean;
}

export interface LaunchersResponse {
  launchers: Launcher[];
}

export interface SystemsParams {
  all?: boolean;
}

export interface SystemsResponse {
  systems: System[];
}

export interface MediaTagsResponse {
  tags: TagInfo[];
}

export type MediaTagsUpdateParams = MediaRef & {
  add?: string[];
  remove?: string[];
};

export type MediaTagsUpdateResponse = MediaTagsResponse;

export type MappingType = "uid" | "text" | "data";
export type MappingSource = "database" | "file";

export interface MappingResponse {
  id: string;
  added: string;
  label: string;
  enabled: boolean;
  type: MappingType;
  match: string;
  pattern: string;
  override: string;
  source: MappingSource;
  readOnly: boolean;
}

export interface AllMappingsParams {
  includeReadOnly?: boolean;
}

export interface AllMappingsResponse {
  mappings: MappingResponse[];
}

export interface AddMappingRequest {
  label: string;
  enabled: boolean;
  type: MappingType;
  match: string;
  pattern: string;
  override: string;
}

export interface UpdateMappingRequest {
  id: number;
  label?: string;
  enabled?: boolean;
  type?: MappingType;
  match?: string;
  pattern?: string;
  override?: string;
}

export interface HistoryResponseEntry {
  time: string;
  type: string;
  uid: string;
  text: string;
  data: string;
  success: boolean;
}

export interface HistoryResponse {
  entries: HistoryResponseEntry[];
}

export interface SettingsResponse {
  runZapScript: boolean;
  debugLogging: boolean;
  errorReporting: boolean;
  audioScanFeedback: boolean;
  readersAutoDetect: boolean;
  readersScanMode: "tap" | "hold" | "insert";
  readersScanExitDelay: number;
  readersScanIgnoreSystems: string[];
  backupRemoteEnabled?: boolean;
  playtimeSyncEnabled?: boolean;
  librarySyncEnabled?: boolean;
  remoteControlEnabled?: boolean;
  backupRemoteSchedule?: "daily" | "weekly" | "manual";
  backupRemoteBaseUrl?: string;
  launchGuardEnabled?: boolean;
  launchGuardTimeout?: number;
  launchGuardDelay?: number;
  launchGuardRequireConfirm?: boolean;
  profilesRequireForLaunch?: boolean;
  profilesSwapData?: boolean;
}

export interface UpdateSettingsRequest {
  debugLogging?: boolean;
  errorReporting?: boolean;
  audioScanFeedback?: boolean;
  readersAutoDetect?: boolean;
  readersScanMode?: "tap" | "hold" | "insert";
  readersScanExitDelay?: number;
  readersScanIgnoreSystems?: string[];
  runZapScript?: boolean;
  backupRemoteEnabled?: boolean;
  playtimeSyncEnabled?: boolean;
  librarySyncEnabled?: boolean;
  remoteControlEnabled?: boolean;
  backupRemoteSchedule?: "daily" | "weekly" | "manual";
  launchGuardEnabled?: boolean;
  launchGuardTimeout?: number;
  launchGuardDelay?: number;
  launchGuardRequireConfirm?: boolean;
  profilesRequireForLaunch?: boolean;
  profilesSwapData?: boolean;
}

export interface TokenResponse {
  type: string;
  uid: string;
  text: string;
  data: string;
  scanTime: string;
  readerId?: string;
}

export interface IndexResponse {
  exists: boolean;
  indexing: boolean;
  optimizing?: boolean;
  paused?: boolean;
  throttled?: boolean;
  totalSteps?: number;
  currentStep?: number;
  currentStepDisplay?: string;
  totalFiles?: number;
  totalMedia?: number;
  missingMedia?: number;
  systemsCompleted?: number;
  systemsTotal?: number;
}

export type MediaSlot = "primary" | "background";

/** Core reports position only for launchers that can observe it. */
export type MediaPlaybackState = "playing" | "paused" | "stopped";

export interface PlayingResponse {
  systemId: string;
  systemName: string;
  mediaName: string;
  mediaPath: string;
  zapScript?: string;
  started?: string;
  launcherId?: string;
  launcherControls?: string[];
  slot?: MediaSlot;
  /** Library row for this media, when Core could resolve one (Core 2.12.0). */
  mediaId?: number;
  relativePath?: string;
  positionMs?: number;
  durationMs?: number;
  playbackState?: MediaPlaybackState;
}

export enum ScanResult {
  Default,
  Success,
  Error,
}

export interface PlaylistItemInfo {
  name: string;
  zapScript: string;
}

export interface PlaylistState {
  id: string;
  name: string;
  slot: MediaSlot;
  repeat: "none" | "all" | "one";
  items: PlaylistItemInfo[];
  index: number;
  total: number;
  playing: boolean;
}

export interface MediaResponse {
  database: IndexResponse;
  active: PlayingResponse[];
  playlists?: PlaylistState[];
}

export interface TokensResponse {
  active: TokenResponse[];
  last?: TokenResponse;
}

export interface LogDownloadResponse {
  filename: string;
  content: string;
  size: number;
}

export interface ReaderInfo {
  id: string;
  info: string;
  capabilities: string[];
  connected: boolean;
  /** Stable identity across reconnects (Core 2.10.0); falls back to `id`. */
  readerId?: string;
  driver?: string;
  /** Untyped in Core, so kept as a string and narrowed at the call site. */
  scanMode?: string;
}

export interface ReadersResponse {
  readers: ReaderInfo[];
  /** Which reader is holding the running media (Core 2.17.0). */
  holdOwnerReaderId?: string;
  holdScanMode?: string;
}

/** Play history, distinct from `tokens.history`, which is scan events. */
export interface MediaHistoryParams {
  limit?: number;
  cursor?: string;
  systems?: string[];
  fuzzySystem?: boolean;
  /** One row per media rather than per session (Core 2.17.0). */
  distinctMedia?: boolean;
}

export interface MediaHistoryEntry {
  mediaId?: number;
  systemId: string;
  systemName: string;
  mediaName: string;
  mediaPath: string;
  relativePath?: string;
  /** Absent before Core 2.17.0, where unknown means "try the image anyway". */
  hasCover?: boolean;
  launcherId?: string;
  /** The launch form `media.search` reports; absent when the path no longer resolves. */
  zapScript?: string;
  startedAt: string;
  endedAt?: string;
  playTime: number;
  tags?: TagInfo[];
}

export interface MediaHistoryResponse {
  entries: MediaHistoryEntry[];
  pagination?: Pagination;
}

export interface MediaHistoryTopParams {
  limit?: number;
  systems?: string[];
  fuzzySystem?: boolean;
  /** RFC 3339 lower bound for when the media was played. */
  since?: string;
}

/** One row per media, ranked by total play time. */
export interface MediaHistoryTopEntry {
  mediaId?: number;
  systemId: string;
  systemName: string;
  mediaName: string;
  mediaPath: string;
  relativePath?: string;
  lastPlayedAt: string;
  totalPlayTime: number;
  sessionCount: number;
  tags?: TagInfo[];
}

export interface MediaHistoryTopResponse {
  entries: MediaHistoryTopEntry[];
}

export interface MediaActiveUpdateRequest {
  systemId: string;
  mediaPath: string;
  mediaName: string;
}

/**
 * The control actions Core defines (pkg/platforms/platforms.go). Which ones a
 * given media accepts comes from its `launcherControls`, not from this list.
 */
export const MEDIA_CONTROL_ACTIONS = [
  "save_state",
  "load_state",
  "save_ram",
  "toggle_menu",
  "save",
  "load",
  "reset",
  "toggle_pause",
  "pause",
  "resume",
  "stop",
  "fast_forward",
  "rewind",
  "next",
  "previous",
  "toggle_tray",
] as const;

export type MediaControlAction = (typeof MEDIA_CONTROL_ACTIONS)[number];

export function asMediaControlAction(value: string): MediaControlAction | null {
  return (MEDIA_CONTROL_ACTIONS as readonly string[]).includes(value)
    ? (value as MediaControlAction)
    : null;
}

export interface MediaControlRequest {
  action: MediaControlAction;
  slot?: MediaSlot;
  args?: Record<string, string>;
}

export interface PlaytimeLimitsConfig {
  enabled: boolean;
  daily: string;
  session: string;
  sessionReset: string;
  warnings: string[];
  retention: number;
}

export interface PlaytimeStatus {
  state: "reset" | "active" | "cooldown";
  sessionActive: boolean;
  sessionStarted?: string;
  sessionDuration?: string;
  sessionCumulativeTime?: string;
  sessionRemaining?: string;
  cooldownRemaining?: string;
  dailyUsageToday?: string;
  dailyRemaining?: string;
  limitsEnabled: boolean;
}

export interface PlaytimeLimitsUpdateRequest {
  enabled?: boolean;
  daily?: string;
  session?: string;
  sessionReset?: string;
  warnings?: string[];
  retention?: number;
}

export interface PlaytimeLimitWarningParams {
  interval: string;
  remaining: string;
}

export interface PlaytimeLimitReachedParams {
  reason: "daily" | "session";
}

// Online API Requirements
export type RequirementType =
  | "terms_acceptance"
  | "age_verified"
  | "email_verified";

export interface PendingRequirement {
  type: RequirementType;
  description: string;
  endpoint: string;
}

export interface RequirementsStatus {
  email_verified: boolean;
  tos_accepted: boolean;
  privacy_accepted: boolean;
  age_verified: boolean;
}

export interface RequiredVersions {
  tos: string;
  privacy: string;
}

export interface AcceptedVersions {
  tos: string | null;
  privacy: string | null;
}

export interface RequirementsResponse {
  requirements: RequirementsStatus;
  required_versions: RequiredVersions;
  accepted_versions: AcceptedVersions;
}

export interface PatreonSubscriptionInfo {
  linked: boolean;
  status: string;
  linked_at: string;
}

export interface RevenueCatSubscriptionInfo {
  active: boolean;
  product_id?: string;
  billing_period?: "monthly" | "annual";
  store?: string;
  expires_at?: string;
  will_renew: boolean;
}

export interface SubscriptionResponse {
  is_premium: boolean;
  sources: string[];
  patreon?: PatreonSubscriptionInfo | null;
  revenuecat?: RevenueCatSubscriptionInfo | null;
  grant?: { active: boolean; expires_at?: string } | null;
  can_subscribe?: boolean;
  paid_subscription?: RevenueCatSubscriptionInfo | null;
  trial?: { status: string; starts_at?: string; expires_at?: string } | null;
}

/**
 * Where a sign-up came from. The API records it once, within an hour of the
 * account being created, and bounds every value to a short tag; the App
 * sends its own name and platform, nothing about the person or device.
 */
export interface SignupAttribution {
  source?: string;
  medium?: string;
  campaign?: string;
  content?: string;
}

export interface UpdateRequirementsRequest {
  accept_tos?: boolean;
  accept_privacy?: boolean;
  age_verified?: boolean;
  signup_attribution?: SignupAttribution;
}

export interface DeleteAccountResponse {
  message: string;
  scheduled_deletion_at: string;
  can_cancel_until: string;
}

export enum InboxSeverity {
  Info = 0,
  Warning = 1,
  Error = 2,
}

export interface InboxMessage {
  id: number;
  title: string;
  body?: string;
  severity: InboxSeverity;
  category?: string;
  profileId?: number;
  createdAt: string;
}

export interface InboxResponse {
  messages: InboxMessage[];
}

export interface DeleteInboxRequest {
  id: number;
}

// ---------------------------------------------------------------------------
// scrapers
// ---------------------------------------------------------------------------

/** One entry returned by the "scrapers" RPC method. */
export interface ScraperInfo {
  /** Stable machine-readable identifier (e.g. "gamelist.xml"). */
  id: string;
  /** Human-readable display name (e.g. "ES gamelist.xml"). */
  name: string;
  /** Supported system IDs. Empty means the scraper can run against all systems. */
  supportedSystems: string[];
}

/** Response shape for the "scrapers" JSON-RPC method. */
export interface ScrapersResponse {
  scrapers: ScraperInfo[];
}

// ---------------------------------------------------------------------------
// media.scrape
// ---------------------------------------------------------------------------

/**
 * Parameters for the "media.scrape" RPC method.
 *
 * The call returns immediately with a null result; progress is delivered via
 * "media.scraping" notifications until Done is true.
 */
export interface MediaScrapeParams {
  /** ID of the scraper to run, e.g. "gamelist.xml". Must match a value from the "scrapers" method. */
  scraperId: string;
  /**
   * Limit scraping to these system IDs.
   * Omit or pass an empty array to scrape all systems.
   */
  systems?: string[];
  /** When true, re-processes records that already carry a sentinel tag from a prior run. */
  force?: boolean;
}

// ---------------------------------------------------------------------------
// media.scrape.status / media.scrape.cancel / media.scrape.resume
// ---------------------------------------------------------------------------

/** Response for media.scrape.cancel. */
export interface MediaScrapeCancelResponse {
  message: string;
}

/** Response for media.scrape.resume. */
export interface MediaScrapeResumeResponse {
  message: string;
}

export interface MediaCleanOrphansResponse {
  deleted: number;
}

// ---------------------------------------------------------------------------
// media.scraping  (notification)
// ---------------------------------------------------------------------------

/**
 * Payload broadcast on the "media.scraping" notification channel.
 *
 * Emitted for every ScrapeUpdate received from the running scraper and once
 * more when the run finishes or is cancelled (scraping: false, done: true).
 *
 * Mirrors Go struct: ScrapingStatusResponse (pkg/api/models/responses.go).
 */
export interface ScrapeSystemProgress {
  systemId: string;
  systemName?: string;
  processed: number;
  total: number;
  matched: number;
  skipped: number;
}

export type ScrapeState =
  | "idle"
  | "running"
  | "paused"
  | "completed"
  | "cancelled"
  | "failed";

export interface ScrapingStatusNotification {
  /** ID of the scraper that is running, e.g. "gamelist.xml". */
  scraperId?: string;
  /** Explicit lifecycle state supplied by current Core versions. */
  state?: ScrapeState;
  /** Fatal error supplied with a failed terminal state. */
  error?: string;
  /** Whether this run re-scrapes records already marked by the scraper. */
  force?: boolean;
  /** 1-based current system step in the overall scrape run. */
  currentStep?: number;
  /** Display name for the current overall step. */
  currentStepDisplay?: string;
  /** Total system steps in the overall scrape run. */
  totalSteps?: number;
  /** Current system progress, when Core provides the structured payload. */
  currentSystem?: ScrapeSystemProgress;
  /** System currently being scraped. Omitted between system transitions. */
  systemId?: string;
  /** Number of source records processed so far. */
  processed: number;
  /** Total source records for the current system, or 0 before known. */
  total: number;
  /** Number of records successfully matched and enriched. */
  matched: number;
  /** Number of records skipped, unmatched, or failed per-record processing. */
  skipped: number;
  /** Number of media records already marked scraped. */
  totalScraped: number;
  /** True while scraping is in progress, false on the terminal event. */
  scraping: boolean;
  /** True on the final notification for this run. */
  done: boolean;
  /** True when the active scrape is paused. */
  paused: boolean;
  /** True when Core is running the scrape at reduced speed. */
  throttled?: boolean;
}
