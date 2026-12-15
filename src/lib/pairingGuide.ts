// Device-side pairing steps, sourced from Zaparoo Core:
// - TUI (MiSTer, Batocera): main menu Settings -> Clients -> Pair, PIN on the
//   "Pair Client" screen (zaparoo-core pkg/ui/tui/main.go, settings.go, clients.go).
// - Windows/macOS: tray / menu bar icon -> "Pair Device..." (pkg/ui/systray/systray.go).
// - Linux desktop: web UI at http://localhost:<port>/app/ (this app), Settings -> Devices.
// - CLI: `-pair` flag prints the PIN (pkg/cli/cli.go).
export type PairingGuidePlatform =
  | "mister"
  | "batocera"
  | "windows"
  | "mac"
  | "linux"
  | "other";

export const PAIRING_GUIDE_PLATFORMS: readonly PairingGuidePlatform[] = [
  "mister",
  "batocera",
  "windows",
  "mac",
  "linux",
  "other",
];

/** Translation keys of each platform's steps, in order. */
export const PAIRING_GUIDE_STEPS: Record<
  PairingGuidePlatform,
  readonly string[]
> = {
  mister: [
    "pairingGuide.steps.misterOpen",
    "pairingGuide.steps.tuiPair",
    "pairingGuide.steps.tuiConfirm",
  ],
  batocera: [
    "pairingGuide.steps.batoceraOpen",
    "pairingGuide.steps.tuiPair",
    "pairingGuide.steps.tuiConfirm",
  ],
  windows: ["pairingGuide.steps.windowsOpen", "pairingGuide.steps.trayPair"],
  mac: ["pairingGuide.steps.macOpen", "pairingGuide.steps.trayPair"],
  linux: ["pairingGuide.steps.linuxOpen", "pairingGuide.steps.linuxPair"],
  other: [
    "pairingGuide.steps.otherOpen",
    "pairingGuide.steps.tuiPair",
    "pairingGuide.steps.tuiConfirm",
  ],
};

// A Map, so an id such as "__proto__" or "constructor" finds nothing.
const PLATFORM_ID_MAP: ReadonlyMap<string, PairingGuidePlatform> = new Map([
  ["mister", "mister"],
  ["batocera", "batocera"],
  ["windows", "windows"],
  ["mac", "mac"],
  ["linux", "linux"],
  ["steamos", "linux"],
  ["bazzite", "linux"],
  ["chimeraos", "linux"],
  ["armada", "linux"],
]);

/**
 * Guess the guide platform. An explicit platform id wins; an unrecognised id
 * (for example mistex) maps to "other" and is final. Otherwise match names,
 * then default.
 */
export function guessPairingGuidePlatform(hints: {
  platform?: string | null;
  names?: readonly (string | null | undefined)[];
}): PairingGuidePlatform {
  const platform = hints.platform?.trim();
  if (platform) {
    return PLATFORM_ID_MAP.get(platform.toLowerCase()) ?? "other";
  }
  for (const name of hints.names ?? []) {
    if (!name) continue;
    if (/mister/i.test(name)) return "mister";
    if (/batocera/i.test(name)) return "batocera";
  }
  return "other";
}
