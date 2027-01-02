import { create } from "zustand";
import { User } from "@capacitor-firebase/authentication";
import {
  ClientsCurrentResponse,
  ClientsPairedNotification,
  IndexResponse,
  InboxMessage,
  MediaRef,
  type MediaSlot,
  PlayingResponse,
  PlaylistState,
  ScrapingStatusNotification,
  TokenResponse,
} from "./models";
import { isIndexResponse } from "./indexResponse";
import { SafeAreaInsets } from "./safeArea";

const defaultSafeAreaInsets: SafeAreaInsets = {
  top: "0px",
  bottom: "0px",
  left: "0px",
  right: "0px",
};

export enum ConnectionState {
  IDLE = "IDLE",
  CONNECTING = "CONNECTING",
  CONNECTED = "CONNECTED",
  RECONNECTING = "RECONNECTING",
  ERROR = "ERROR",
  DISCONNECTED = "DISCONNECTED",
}

export type EncryptionState = "unknown" | "plaintext" | "encrypted";

export interface BackupActivity {
  /** Operation kind, e.g. `local-create` or `remote-upload`. */
  operation?: string;
  /** Waiting for the running game to stop. */
  paused: boolean;
  /** Running slowly while a game runs. */
  throttled: boolean;
}

export interface StagedTokenState {
  token: TokenResponse;
  ready: boolean;
}

export type ProPurchaseSource = "nfc" | "camera" | "shake" | "settings";

export interface RunQueueItem {
  value: string;
  unsafe: boolean;
  // Where the queued launch came from. Deep links are untrusted URLs and
  // require user confirmation before launching; shake is a deliberate
  // physical action on the user's own device.
  source: "deepLink" | "shake";
}

/** A game to open in the editor, from a link another Zaparoo client showed. */
export interface EditQueueItem {
  /** Core's device ID, when the link's sender knew it. */
  deviceId?: string;
  media: MediaRef;
}

interface StatusState {
  connected: boolean;
  setConnected: (status: boolean) => void;

  connectionState: ConnectionState;
  setConnectionState: (state: ConnectionState) => void;

  connectionError: string;
  setConnectionError: (error: string) => void;

  networkAvailable: boolean | null;
  setNetworkAvailable: (available: boolean | null) => void;

  connectionIssueStartedAt: number | null;
  beginConnectionIssue: () => void;
  clearConnectionIssue: () => void;

  lastToken: TokenResponse;
  setLastToken: (token: TokenResponse) => void;

  activeTokens: TokenResponse[];
  setActiveTokens: (tokens: TokenResponse[]) => void;
  clearActiveTokens: () => void;

  stagedToken: StagedTokenState | null;
  setStagedToken: (stagedToken: StagedTokenState | null) => void;
  clearStagedToken: () => void;

  gamesIndex: IndexResponse;
  setGamesIndex: (index: IndexResponse) => void;

  scrapingStatus: ScrapingStatusNotification | null;
  setScrapingStatus: (status: ScrapingStatusNotification | null) => void;
  /**
   * Pace of the running backup operation from `backup.state`, or null when
   * none has been reported. `settings.backup.status` says whether one runs.
   */
  backupActivity: BackupActivity | null;
  setBackupActivity: (activity: BackupActivity | null) => void;

  playing: PlayingResponse;
  setPlaying: (playing: PlayingResponse) => void;

  backgroundPlaying: PlayingResponse;
  setBackgroundPlaying: (playing: PlayingResponse) => void;

  playlists: Record<MediaSlot, PlaylistState | null>;
  setPlaylist: (slot: MediaSlot, playlist: PlaylistState | null) => void;
  /**
   * Bumped whenever the app learns Core's playlists from something newer
   * than a media read, such as playlists.changed. A media read that started
   * before the bump must not apply its playlists. Never reset, so a read from
   * an earlier connection cannot match.
   */
  playlistsRevision: number;
  markPlaylistsChanged: () => void;

  cameraOpen: boolean;
  setCameraOpen: (cameraOpen: boolean) => void;

  loggedInUser: User | null;
  setLoggedInUser: (loggedInUser: User | null) => void;

  proPurchaseModalOpen: boolean;
  // The entry point that opened the Pro screen. It picks the screen's copy
  // and is the `source` of the anonymous usage counts.
  proPurchaseSource: ProPurchaseSource;
  // Whether this opening has been counted, so one opening is one count even
  // when more than one page has the screen mounted.
  proPurchaseViewCounted: boolean;
  setProPurchaseModalOpen: (
    proPurchaseModalOpen: boolean,
    source?: ProPurchaseSource,
  ) => void;

  writeOpen: boolean;
  setWriteOpen: (writeOpen: boolean) => void;

  safeInsets: SafeAreaInsets;
  setSafeInsets: (insets: SafeAreaInsets) => void;

  runQueue: RunQueueItem | null;
  setRunQueue: (runQueue: RunQueueItem | null) => void;

  writeQueue: string;
  setWriteQueue: (writeQueue: string) => void;

  editQueue: EditQueueItem | null;
  setEditQueue: (editQueue: EditQueueItem | null) => void;

  coreVersion: string | null;
  corePlatform: string | null;
  setCoreVersion: (version: string | null) => void;
  setCorePlatform: (platform: string | null) => void;
  coreVersionPending: boolean;
  setCoreVersionPending: (pending: boolean) => void;
  // True once this connection's own version request has answered. A version
  // cached from an earlier session may belong to a Core that has since
  // changed.
  coreVersionConfirmed: boolean;
  setCoreVersionConfirmed: (confirmed: boolean) => void;

  currentClient: ClientsCurrentResponse | null;
  setCurrentClient: (client: ClientsCurrentResponse | null) => void;

  clientsPairedEvent:
    | (ClientsPairedNotification & { receivedAt: number })
    | null;
  setClientsPairedEvent: (
    event: (ClientsPairedNotification & { receivedAt: number }) | null,
  ) => void;

  encryptionState: EncryptionState;
  setEncryptionState: (state: EncryptionState) => void;

  pairingRequired: boolean;
  setPairingRequired: (required: boolean) => void;

  inboxMessages: InboxMessage[];
  setInboxMessages: (messages: InboxMessage[]) => void;
  addInboxMessage: (message: InboxMessage) => void;
  removeInboxMessage: (id: number) => void;

  inboxModalOpen: boolean;
  setInboxModalOpen: (open: boolean) => void;

  resetConnectionState: () => void;
}

export function emptyPlaying(): PlayingResponse {
  return {
    systemId: "",
    systemName: "",
    mediaName: "",
    mediaPath: "",
  };
}

export const DEFAULT_GAMES_INDEX: IndexResponse = {
  exists: false,
  indexing: false,
  optimizing: false,
  totalSteps: 0,
  currentStep: 0,
  currentStepDisplay: "",
  totalFiles: 0,
  totalMedia: undefined,
};

export const useStatusStore = create<StatusState>()((set) => ({
  connected: false,
  setConnected: (status) => set({ connected: status }),

  connectionState: ConnectionState.IDLE,
  setConnectionState: (state) =>
    set({
      connectionState: state,
      // Treat RECONNECTING as "connected enough" to show cached data and enable UI
      connected:
        state === ConnectionState.CONNECTED ||
        state === ConnectionState.RECONNECTING,
    }),

  connectionError: "",
  setConnectionError: (error) => set({ connectionError: error }),

  networkAvailable: null,
  setNetworkAvailable: (available) => set({ networkAvailable: available }),

  connectionIssueStartedAt: null,
  beginConnectionIssue: () =>
    set((state) => ({
      connectionIssueStartedAt: state.connectionIssueStartedAt ?? Date.now(),
    })),
  clearConnectionIssue: () => set({ connectionIssueStartedAt: null }),

  lastToken: { type: "", uid: "", text: "", data: "", scanTime: "" },
  setLastToken: (token) => set({ lastToken: token }),

  activeTokens: [],
  setActiveTokens: (tokens) => set({ activeTokens: tokens }),
  clearActiveTokens: () => set({ activeTokens: [] }),

  stagedToken: null,
  setStagedToken: (stagedToken) => set({ stagedToken }),
  clearStagedToken: () => set({ stagedToken: null }),

  gamesIndex: {
    exists: true,
    indexing: false,
    optimizing: false,
    totalSteps: 0,
    currentStep: 0,
    currentStepDisplay: "",
    totalFiles: 0,
  },
  // Ignore cancelled or malformed responses so consumers never read an
  // undefined index.
  setGamesIndex: (index) => {
    if (!isIndexResponse(index)) return;
    set({ gamesIndex: index });
  },

  scrapingStatus: null,
  setScrapingStatus: (status) => set({ scrapingStatus: status }),
  backupActivity: null,
  setBackupActivity: (activity) => set({ backupActivity: activity }),

  playing: emptyPlaying(),
  setPlaying: (playing) => set({ playing }),

  backgroundPlaying: emptyPlaying(),
  setBackgroundPlaying: (backgroundPlaying) => set({ backgroundPlaying }),

  playlists: {
    primary: null,
    background: null,
  },
  setPlaylist: (slot, playlist) =>
    set((state) => ({
      playlists: {
        ...state.playlists,
        [slot]: playlist,
      },
    })),
  playlistsRevision: 0,
  markPlaylistsChanged: () =>
    set((state) => ({ playlistsRevision: state.playlistsRevision + 1 })),

  cameraOpen: false,
  setCameraOpen: (cameraOpen) => set({ cameraOpen: cameraOpen }),

  loggedInUser: null,
  setLoggedInUser: (loggedInUser: User | null) =>
    set({ loggedInUser: loggedInUser }),

  proPurchaseModalOpen: false,
  proPurchaseSource: "settings",
  proPurchaseViewCounted: false,
  setProPurchaseModalOpen: (proPurchaseModalOpen, source = "settings") =>
    set((state) => {
      if (!proPurchaseModalOpen) return { proPurchaseModalOpen: false };
      // A second opener while the screen is up is the same viewing.
      if (state.proPurchaseModalOpen) return {};
      return {
        proPurchaseModalOpen: true,
        proPurchaseSource: source,
        proPurchaseViewCounted: false,
      };
    }),

  writeOpen: false,
  setWriteOpen: (writeOpen) => set({ writeOpen }),

  safeInsets: defaultSafeAreaInsets,
  setSafeInsets: (insets) => set({ safeInsets: insets }),

  runQueue: null,
  setRunQueue: (runQueue) => set({ runQueue }),
  writeQueue: "",
  setWriteQueue: (writeQueue) => set({ writeQueue }),
  editQueue: null,
  setEditQueue: (editQueue) => set({ editQueue }),

  coreVersion: null,
  corePlatform: null,
  setCoreVersion: (version) => set({ coreVersion: version }),
  setCorePlatform: (platform) => set({ corePlatform: platform }),
  coreVersionPending: false,
  setCoreVersionPending: (pending) => set({ coreVersionPending: pending }),
  coreVersionConfirmed: false,
  setCoreVersionConfirmed: (confirmed) =>
    set({ coreVersionConfirmed: confirmed }),

  currentClient: null,
  setCurrentClient: (client) => set({ currentClient: client }),

  clientsPairedEvent: null,
  setClientsPairedEvent: (event) => set({ clientsPairedEvent: event }),

  encryptionState: "unknown",
  setEncryptionState: (state) => set({ encryptionState: state }),

  pairingRequired: false,
  setPairingRequired: (required) => set({ pairingRequired: required }),

  inboxMessages: [],
  setInboxMessages: (messages) => set({ inboxMessages: messages }),
  addInboxMessage: (message) =>
    set((state) => {
      // Dedupe by id — Core's category upsert can re-emit the same id.
      const filtered = state.inboxMessages.filter((m) => m.id !== message.id);
      return { inboxMessages: [message, ...filtered] };
    }),
  removeInboxMessage: (id) =>
    set((state) => ({
      inboxMessages: state.inboxMessages.filter((m) => m.id !== id),
    })),

  inboxModalOpen: false,
  setInboxModalOpen: (open) => set({ inboxModalOpen: open }),

  resetConnectionState: () => {
    // Reset all connection-related state
    set({
      connected: false,
      connectionState: ConnectionState.IDLE,
      connectionError: "",
      connectionIssueStartedAt: null,
      // Note: runQueue/writeQueue/editQueue are deliberately NOT reset here. Queued
      // deep-link intents are device-independent and must survive device
      // switching and connection resets.
      // Reset media-related state that will be refetched on reconnect
      lastToken: { type: "", uid: "", text: "", data: "", scanTime: "" },
      activeTokens: [],
      stagedToken: null,
      gamesIndex: {
        exists: true,
        indexing: false,
        optimizing: false,
        totalSteps: 0,
        currentStep: 0,
        currentStepDisplay: "",
        totalFiles: 0,
      },
      scrapingStatus: null,
      backupActivity: null,
      playing: emptyPlaying(),
      backgroundPlaying: emptyPlaying(),
      playlists: {
        primary: null,
        background: null,
      },
      coreVersion: null,
      corePlatform: null,
      coreVersionPending: false,
      coreVersionConfirmed: false,
      currentClient: null,
      clientsPairedEvent: null,
      encryptionState: "unknown",
      pairingRequired: false,
      inboxMessages: [],
      inboxModalOpen: false,
    });
  },
}));
