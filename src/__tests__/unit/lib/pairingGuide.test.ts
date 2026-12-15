import { describe, expect, it } from "vitest";
import {
  PAIRING_GUIDE_PLATFORMS,
  PAIRING_GUIDE_STEPS,
  guessPairingGuidePlatform,
  type PairingGuidePlatform,
} from "@/lib/pairingGuide";

describe("guessPairingGuidePlatform", () => {
  it.each([
    ["mister", "mister"],
    ["batocera", "batocera"],
    ["windows", "windows"],
    ["mac", "mac"],
    ["linux", "linux"],
    ["steamos", "linux"],
    ["bazzite", "linux"],
    ["chimeraos", "linux"],
    ["armada", "linux"],
    ["mistex", "other"],
    ["__proto__", "other"],
    ["constructor", "other"],
  ] as const)("maps platform id %s to %s", (platform, expected) => {
    expect(guessPairingGuidePlatform({ platform })).toBe(expected);
  });

  it("matches Mister by name", () => {
    expect(guessPairingGuidePlatform({ names: ["MiSTer"] })).toBe("mister");
  });

  it("matches Batocera by name case-insensitively", () => {
    expect(guessPairingGuidePlatform({ names: ["BATOCERA"] })).toBe("batocera");
  });

  it("does not match MiSTeX as MiSTer", () => {
    expect(guessPairingGuidePlatform({ names: ["MiSTeX"] })).toBe("other");
  });

  it("prefers a known platform id that maps to other over a name match", () => {
    expect(
      guessPairingGuidePlatform({ platform: "mistex", names: ["MiSTer"] }),
    ).toBe("other");
  });

  it("defaults to other with no hints", () => {
    expect(guessPairingGuidePlatform({})).toBe("other");
  });

  it("skips empty names when matching", () => {
    expect(guessPairingGuidePlatform({ names: [null, "", "MiSTer"] })).toBe(
      "mister",
    );
  });
});

describe("PAIRING_GUIDE_STEPS", () => {
  it.each(PAIRING_GUIDE_PLATFORMS)("has non-empty steps for %s", (platform) => {
    const steps = PAIRING_GUIDE_STEPS[platform as PairingGuidePlatform];
    expect(steps.length).toBeGreaterThan(0);
  });
});
