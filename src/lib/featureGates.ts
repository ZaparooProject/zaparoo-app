import { satisfies as versionSatisfies } from "./coreVersion";

type FeatureGate = { since: string; marquee: boolean; labelKey: string };

// Feature gate registry.
//
// Add an entry here when a new Core feature is being introduced and the app
// needs to gracefully degrade on older Core versions during the migration period.
//
// Fields:
//   since    – minimum Core version that supports this feature (semver string)
//   marquee  – when true, show the UI element disabled with a tooltip instead of hiding it
//   labelKey – i18n key used to name this feature in the "Core outdated" settings notice
//
// Example entry (uncomment and populate when gating a real feature):
//   screenshot: { since: "2.0.0", marquee: true, labelKey: "features.screenshot" },
export const FEATURE_GATES: Record<string, FeatureGate> = {
  inbox: { since: "2.8.0", marquee: false, labelKey: "features.inbox" },
  playtimeLimits: {
    since: "2.7.0",
    marquee: false,
    labelKey: "features.playtimeLimits",
  },
  readers: {
    since: "2.6.0",
    marquee: false,
    labelKey: "features.readers",
  },
  mediaScrapers: {
    since: "2.12.0",
    marquee: false,
    labelKey: "features.mediaScrapers",
  },
  mediaGenerate: {
    since: "2.7.0",
    marquee: false,
    labelKey: "features.mediaGenerate",
  },
  mediaCleanOrphans: {
    since: "2.12.0",
    marquee: false,
    labelKey: "features.mediaCleanOrphans",
  },
  mediaTags: {
    since: "2.7.0",
    marquee: false,
    labelKey: "features.mediaTags",
  },
  mediaBrowseAllSearch: {
    since: "2.10.0",
    marquee: false,
    labelKey: "features.mediaBrowseAllSearch",
  },
  mediaDisambiguatingTags: {
    since: "2.15.0",
    marquee: false,
    labelKey: "features.mediaDisambiguatingTags",
  },
  mediaLibrary: {
    since: "2.15.0",
    marquee: false,
    labelKey: "features.mediaLibrary",
  },
  mediaFavorites: {
    since: "2.15.0",
    marquee: false,
    labelKey: "features.mediaFavorites",
  },
  mediaPreferences: {
    since: "2.18.0",
    marquee: false,
    labelKey: "features.mediaPreferences",
  },
  decks: { since: "2.18.0", marquee: false, labelKey: "features.decks" },
  activeMediaZapScript: {
    since: "2.9.0",
    marquee: false,
    labelKey: "features.activeMediaZapScript",
  },
  backgroundMediaSlot: {
    since: "2.15.0",
    marquee: false,
    labelKey: "features.backgroundMediaSlot",
  },
  readOnlyMappings: {
    since: "2.15.0",
    marquee: false,
    labelKey: "features.readOnlyMappings",
  },
  remoteInput: {
    since: "2.10.0",
    marquee: true,
    labelKey: "features.remoteInput",
  },
  // Core holds keys sent as `{press:key}` until `{release:key}`.
  heldInput: {
    since: "2.17.0",
    marquee: false,
    labelKey: "features.heldInput",
  },
  launchers: {
    since: "2.12.0",
    marquee: false,
    labelKey: "features.launchers",
  },
  mediaRecents: {
    since: "2.12.0",
    marquee: false,
    labelKey: "features.mediaRecents",
  },
  // Core collapses repeat sessions (`distinctMedia`) itself from this version.
  mediaHistoryDistinct: {
    since: "2.17.0",
    marquee: false,
    labelKey: "features.mediaHistoryDistinct",
  },
  // media.image and media.meta accept a multi-disc folder's mediaId together
  // with its system and path. media.image serves the folder's art, then the
  // launch disc's; media.meta describes the launch disc.
  mediaFolderArt: {
    since: "2.22.0",
    marquee: false,
    labelKey: "features.mediaFolderArt",
  },
  // media.meta.update edits a game's name, description, tags and images, and
  // uploads.* send an image from this device.
  mediaMetaEdit: {
    since: "2.23.0",
    marquee: false,
    labelKey: "features.mediaMetaEdit",
  },
  // Local and cloud backup create, list, inspect, delete and restore, and the
  // backup.state notification. 2.15.0 had an incompatible user.db-only API.
  backupManagement: {
    since: "2.16.0",
    marquee: false,
    labelKey: "features.backupManagement",
  },
  deviceLinking: {
    since: "2.16.0",
    marquee: false,
    labelKey: "features.deviceLinking",
  },
  onlineRemoteControl: {
    since: "2.17.0",
    marquee: false,
    labelKey: "features.onlineRemoteControl",
  },
  onlineLibrarySync: {
    since: "2.18.0",
    marquee: false,
    labelKey: "features.onlineLibrarySync",
  },
  profiles: {
    since: "2.16.0",
    marquee: false,
    labelKey: "features.profiles",
  },
  kiosk: {
    since: "2.23.0",
    marquee: false,
    labelKey: "features.kiosk",
  },
};

export type FeatureId = keyof typeof FEATURE_GATES;

export function isCoreFeatureAvailable(
  id: FeatureId,
  version: string | null,
): boolean {
  const gate = FEATURE_GATES[id];
  if (!gate) return true;
  return versionSatisfies(version, gate.since);
}
