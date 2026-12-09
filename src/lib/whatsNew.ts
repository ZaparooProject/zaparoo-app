import { App } from "@capacitor/app";
import { Capacitor } from "@capacitor/core";
import { LiveUpdate } from "@capawesome/capacitor-live-update";
import { isNativePluginAvailable } from "@/lib/capacitorBridge";
import { logger } from "@/lib/logger";

export type RuntimeReleaseIdentity = {
  nativeVersion: string;
  nativeBuild: string;
  liveBundleId: string | null;
  releaseKey: string;
};

export type WhatsNewAnnouncement = {
  id: string;
  version: string;
  releaseKeys: string[];
  title: string;
  items: string[];
};

export const WHATS_NEW_ANNOUNCEMENTS: WhatsNewAnnouncement[] = [
  {
    // Store release 2.2.0 build 34, the first native build with the Bluetooth
    // and local media plugins. Lists those plus what merged after the 2.1.0
    // live update; 2.1.0's own changes already reached builds 30 to 33.
    id: "release-2.2.0",
    version: "2.2.0",
    releaseKeys: ["native:2.2.0+34", "live:2.2.0-ota.1"],
    title: "What's new in v2.2.0",
    items: [
      "Connect to a Zaparoo device over Bluetooth, no Wi-Fi network needed. Needs Zaparoo Core 2.23 or newer.",
      "Play audio, video and image tokens in the App itself. Add folders and choose where media plays in Settings > Local media. Add #app or #device to a token to choose for that token.",
      "Media in those folders shows in the Library under Audio, Video and Image, and plays in the App when no Zaparoo device is connected.",
      "Buttons on the Controls remote can be held down, several at once. Needs Zaparoo Core 2.17 or newer.",
      "Games on more than one disc have a Discs section in their details to pick which disc to play. Needs Zaparoo Core 2.20 or newer.",
      "Decks saved from another account are marked as saved, with who made them and a View original button when they are available. Needs Zaparoo Core 2.22 or newer.",
      "When your Zaparoo device reports it, Zaparoo Online settings show whether your cloud backups are protected and the last backup that failed or was skipped.",
      "Shake to launch with Random media and no system picked now launches from all systems.",
      "Fixed the Now Playing card collapsing while Core updates its media database, playlist controls staying after a playlist ends, and Back to top in long lists.",
    ],
  },
  {
    // Live update on every native build that runs 2.0: 1.14.1 build 30,
    // 2.0.0 build 31, 2.0.1 build 32 and 2.0.2 build 33. None of them has the
    // Bluetooth plugin, so Bluetooth stays off there. The second set of keys
    // is the same release moved to self-hosted live updates, with no
    // user-facing changes, so it keeps this announcement.
    id: "release-2.1.0",
    version: "2.1.0",
    releaseKeys: [
      "live:1.14.1-ota.6",
      "live:2.0.0-ota.4",
      "live:2.0.1-ota.4",
      "live:2.0.2-ota.4",
      "live:1.14.1-ota.7",
      "live:2.0.0-ota.5",
      "live:2.0.1-ota.5",
      "live:2.0.2-ota.5",
    ],
    title: "What's new in v2.1.0",
    items: [
      "A failed scan now shows the reason on the scan button, with Retry. No more pop-ups to miss.",
      "A tag or code that isn't set up yet says so. Press Map it to set it up on the spot.",
      "Scan a code opens a new full-screen camera that shows what it found. Turn on Continuous camera (Settings > Readers) to launch one code after another.",
      "Shake to launch works from any screen and shows what it's launching.",
      "The phone buzzes when a tag is read and again when the game starts. On iPhone the scan sheet stays open until the game launches.",
      "New Pro owners get a short guide, including where to hold a tag on their phone.",
      "Tap a tag is always the top button on the Zap page. Customize is at the bottom of the Zap page.",
      'A "Last scanned" widget can be added to the Zap page to show a tag\'s ID.',
      "Fixed a crash in the Library after reconnecting, an error when deleting inbox messages, and deck items that failed without saying so.",
      "The App now sends anonymous counts of how often the Pro screen is shown and bought. They contain no account or device details. Turn it off in Settings > Advanced.",
    ],
  },
  {
    // Live update on every native build that runs 2.0: 1.14.1 build 30,
    // 2.0.0 build 31, 2.0.1 build 32 and 2.0.2 build 33. The second set of
    // keys is a follow-up live update with no user-facing changes; it keeps
    // the 2.0.3 version and announcement so nothing new is shown.
    id: "release-2.0.3",
    version: "2.0.3",
    releaseKeys: [
      "live:1.14.1-ota.4",
      "live:2.0.0-ota.2",
      "live:2.0.1-ota.2",
      "live:2.0.2-ota.2",
      "live:1.14.1-ota.5",
      "live:2.0.0-ota.3",
      "live:2.0.1-ota.3",
      "live:2.0.2-ota.3",
    ],
    title: "What's new in v2.0.3",
    items: [
      "Fixed cards not launching when a launcher was typed after the game's path in a ZapScript step.",
      "Fixed random launches from more than one system.",
      "Extra time steps now ask for the authorizing profile and warn when they are not the only step.",
      "Fixed tags on game titles with a question mark in the name, and on non-English developer and publisher names.",
    ],
  },
  {
    // Live update on the 1.14.1 build 30 binary, then the 2.0.0 build 31,
    // 2.0.1 build 32, and 2.0.2 build 33 native releases (2.0.1 adds iPad
    // support and 2.0.2 fixes the iPad launch screen that blocked its upload).
    id: "release-2.0.0",
    version: "2.0.0",
    releaseKeys: [
      "native:2.0.0+31",
      "live:2.0.0-ota.1",
      "native:2.0.1+32",
      "live:2.0.1-ota.1",
      "native:2.0.2+33",
      "live:2.0.2-ota.1",
      "live:1.14.1-ota.3",
    ],
    title: "What's new in v2.0.0",
    items: [
      "The whole App has been redesigned with the Zaparoo Online look, plus a light theme that follows your phone (Settings > Accessibility > Appearance).",
      "Phones, tablets, and desktop-sized windows each get their own layout. Wide screens get a side menu and open game details next to the list.",
      "Tap a game's system, year, developer, genre, or region to find more like it. Recently played and Top played are now in the Library.",
      "Rearrange the Zap page, hide what you don't use, and add your own buttons that run any ZapScript. You can also add rows of games from a collection or a deck. Every device remembers its own layout.",
      "Full screen on tablets hides the navigation so the Zap page can sit next to your setup as a display.",
      "ZapScript is now built one step at a time, and Test replaces Run. Writing a tag waits on the button you pressed instead of a dialog.",
      "Choosing, adding, and managing devices is one sheet now, and History has a Played tab next to Scans.",
      "Recently played and Top played need Core 2.12 or newer. Liked, Disliked, Play later, and deck rows need Core 2.18 or newer.",
    ],
  },
  {
    // Live update on the 1.14.1 build 30 binary, displayed as 1.15.0.
    id: "release-1.15.0",
    version: "1.15.0",
    releaseKeys: ["live:1.14.1-ota.2"],
    title: "What's new in v1.15.0",
    items: [
      "Mark media as Liked, Disliked, or Play Later, and find them in new Library collections.",
      "Favorite, like, dislike, or save what's playing for later, right from Now Playing.",
      "Build decks of games and cards, then reorder them, play them as a playlist, write them to a tag, or share a link.",
      "Manage a linked device's Zaparoo Online settings without signing in, including library sync, remote control, and unlinking.",
      "Get clearer messages when pairing is rate limited.",
      "Decks, likes, Play Later, and library sync need Zaparoo Core 2.18 or newer.",
    ],
  },
  {
    // iOS and French Android users skipped 1.13.0, so its items are repeated.
    id: "release-1.14.1",
    version: "1.14.1",
    releaseKeys: ["native:1.14.1+30", "live:1.14.1-ota.1"],
    title: "What's new in v1.14.1",
    items: [
      "Launch custom launchers and MiSTer built-in systems from the Library tab, and jump to letters faster in large folders.",
      "Link a Pro purchase to a free Zaparoo Online account to back it up and use it on both Android and iOS.",
      "Use less battery on the Zap page and while idle, with a new Keep screen on setting.",
      "Reconnect more reliably after Core restarts, with clearer messages when pairing fails or needs to be redone.",
      "Fixed purchase and restore, setup, and Online sign-in issues, plus Android status bar and navigation bar display.",
      "Browse, search, favorite, launch, and write media from the new Library tab.",
      "Subscribe, restore, and manage Zaparoo Warp from the App.",
      "Create and manage device profiles, roles, PINs, playtime limits, and profile cards.",
      "Keep saved Core connections working through address changes and App restarts, with clearer connection status.",
      "Get more reliable NFC scanning and writing, plus smoother modals, swipe-back feedback, haptics, and app icon badges.",
    ],
  },
];

function getInjectedReleaseKey(): string | undefined {
  const releaseKey = import.meta.env.VITE_RELEASE_KEY?.trim();
  return releaseKey || undefined;
}

export async function resolveRuntimeReleaseIdentity(): Promise<RuntimeReleaseIdentity> {
  let nativeVersion = import.meta.env.VITE_VERSION || "unknown";
  let nativeBuild = "web";

  try {
    const info = await App.getInfo();
    nativeVersion = info.version || nativeVersion;
    nativeBuild = info.build || nativeBuild;
  } catch (error) {
    logger.warn("What's New: Failed to read app info", error);
  }

  let liveBundleId: string | null = null;

  if (Capacitor.isNativePlatform() && isNativePluginAvailable("LiveUpdate")) {
    try {
      const currentBundle = await LiveUpdate.getCurrentBundle();
      liveBundleId = currentBundle.bundleId;
    } catch (error) {
      logger.warn("What's New: Failed to read live update bundle", error);
    }
  }

  const injectedReleaseKey = getInjectedReleaseKey();
  const releaseKey =
    injectedReleaseKey ??
    (liveBundleId
      ? `native:${nativeVersion}+${nativeBuild}:bundle:${liveBundleId}`
      : `native:${nativeVersion}+${nativeBuild}`);

  return {
    nativeVersion,
    nativeBuild,
    liveBundleId,
    releaseKey,
  };
}

export function getWhatsNewAnnouncement(
  releaseKey: string,
): WhatsNewAnnouncement | undefined {
  const bundleSuffixIndex = releaseKey.indexOf(":bundle:");
  const announcementReleaseKey =
    releaseKey.startsWith("native:") && bundleSuffixIndex !== -1
      ? releaseKey.slice(0, bundleSuffixIndex)
      : releaseKey;

  return WHATS_NEW_ANNOUNCEMENTS.find((announcement) =>
    announcement.releaseKeys.includes(announcementReleaseKey),
  );
}

export function getReleaseDisplayVersion(
  releaseKey: string | undefined,
  nativeVersion: string,
): string {
  if (!releaseKey) return nativeVersion;
  return getWhatsNewAnnouncement(releaseKey)?.version ?? nativeVersion;
}
