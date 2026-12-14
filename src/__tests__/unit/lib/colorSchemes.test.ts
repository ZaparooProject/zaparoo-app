import { describe, expect, it } from "vitest";
import {
  COLOR_SCHEMES,
  DEFAULT_COLOR_SCHEME,
  SCHEME_TOKEN_NAMES,
  contrastRatio,
  deriveColorScheme,
  isColorScheme,
  looksLikeProGold,
} from "@/lib/colorSchemes";

const derivedSchemes = COLOR_SCHEMES.filter(
  (id) => id !== DEFAULT_COLOR_SCHEME,
).map((id) => [id, deriveColorScheme(id)!] as const);

describe("colour schemes", () => {
  it("keeps the built-in Zaparoo look underived", () => {
    expect(deriveColorScheme(DEFAULT_COLOR_SCHEME)).toBeNull();
  });

  it("recognises only catalog ids", () => {
    expect(isColorScheme("nord")).toBe(true);
    expect(isColorScheme("zaparoo-dark")).toBe(false);
    expect(isColorScheme("toString")).toBe(false);
    expect(isColorScheme(undefined)).toBe(false);
  });

  it("derives light schemes from light backgrounds", () => {
    expect(deriveColorScheme("solarized-light")?.appearance).toBe("light");
    expect(deriveColorScheme("flexoki-paper")?.appearance).toBe("light");
    expect(deriveColorScheme("nord")?.appearance).toBe("dark");
  });

  it("gives gold-accent schemes a Zap cap that is not Pro gold", () => {
    // Neo Geo and Classic Purple fall back to their text colour; Amber
    // Phosphor's text is gold too, so its cap is a plain surface face.
    expect(deriveColorScheme("neo-geo")!.tokens["--cap-primary"]).toContain(
      "#f0f0f0",
    );
    expect(
      deriveColorScheme("classic-purple")!.tokens["--cap-primary"],
    ).toContain("#f2eeff");
    const amber = deriveColorScheme("amber-phosphor")!.tokens;
    expect(amber["--cap-primary"]).toContain(amber["--surface-raised"]);
    expect(amber["--cap-primary-ink"]).toBe(amber["--interaction"]);
    // Orange and yellow-green accents keep their own cap.
    expect(deriveColorScheme("gruvbox")!.tokens["--cap-primary"]).toContain(
      "#fe8019",
    );
    expect(deriveColorScheme("game-boy")!.tokens["--cap-primary"]).toContain(
      "#b4d420",
    );
  });

  describe.each(derivedSchemes)("%s", (_id, scheme) => {
    const token = (name: (typeof SCHEME_TOKEN_NAMES)[number]) =>
      scheme.tokens[name];
    const surfaces = [
      token("--surface-base"),
      token("--surface-raised"),
      token("--surface-elevated"),
      token("--surface-inset"),
      token("--surface-highlight"),
    ];

    it("sets every token", () => {
      for (const name of SCHEME_TOKEN_NAMES) {
        expect(scheme.tokens[name]).toBeTruthy();
      }
    });

    it("keeps text readable on every surface", () => {
      for (const surface of surfaces) {
        expect(
          contrastRatio(token("--text-primary"), surface),
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          contrastRatio(token("--text-secondary"), surface),
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          contrastRatio(token("--text-muted"), surface),
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          contrastRatio(token("--interaction"), surface),
        ).toBeGreaterThanOrEqual(4.5);
      }
    });

    it("keeps status colours readable on surfaces and their washes", () => {
      for (const status of ["red", "green", "yellow"] as const) {
        const color = token(`--status-${status}`);
        for (const surface of surfaces) {
          expect(contrastRatio(color, surface)).toBeGreaterThanOrEqual(4.5);
        }
        expect(
          contrastRatio(color, token(`--status-${status}-wash`)),
        ).toBeGreaterThanOrEqual(4.5);
      }
    });

    it("keeps ink readable on the interaction fill", () => {
      expect(
        contrastRatio(token("--primary-foreground"), token("--interaction")),
      ).toBeGreaterThanOrEqual(4.5);
    });

    it("never paints the Zap cap Pro gold", () => {
      const faces = token("--cap-primary").match(/#[0-9a-f]{6}/g)!;
      for (const face of faces) expect(looksLikeProGold(face)).toBe(false);
    });

    it("keeps the Zap cap label readable", () => {
      const faces = token("--cap-primary").match(/#[0-9a-f]{6}/g)!;
      expect(faces).toHaveLength(3);
      for (const face of faces) {
        expect(
          contrastRatio(token("--cap-primary-ink"), face),
        ).toBeGreaterThanOrEqual(3);
      }
    });

    it("keeps field edges visible", () => {
      expect(
        contrastRatio(token("--edge-default"), token("--surface-base")),
      ).toBeGreaterThanOrEqual(3);
    });
  });
});
