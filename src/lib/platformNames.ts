/**
 * Names for Core's platform IDs, as zaparoo.org's platform docs write them.
 * Brand names, so they are the same in every language.
 */
const PLATFORM_NAMES = new Map<string, string>(
  Object.entries({
    amberelec: "AmberELEC",
    android: "Android",
    arkos: "ArkOS",
    armada: "Armada",
    batocera: "Batocera",
    bazzite: "Bazzite",
    chimeraos: "ChimeraOS",
    knulli: "Knulli",
    lakka: "Lakka",
    libreelec: "LibreELEC",
    linux: "Linux",
    mac: "macOS",
    mister: "MiSTer",
    mistex: "MiSTeX",
    muos: "muOS",
    recalbox: "Recalbox",
    replayos: "RePlayOS",
    retropie: "RetroPie",
    rocknix: "ROCKNIX",
    steamos: "SteamOS",
    windows: "Windows",
  }),
);

/** A platform's name for display; an ID this build does not know shows as sent. */
export function platformDisplayName(platform: string): string {
  return PLATFORM_NAMES.get(platform.trim().toLowerCase()) ?? platform;
}
