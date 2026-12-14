/*
 * Colour schemes shared with the Zaparoo frontend: the same ids, names and
 * three authored colours (background, accent, text), so a scheme looks the
 * same on the TV and the phone. Each scheme is light or dark by its own
 * colours. The app derives its own token set from them; the frontend's
 * derivation targets different roles, so only the source colours match.
 *
 * Values are computed to hex rather than written as `color-mix()` so the
 * legacy browsers served by Core keep the scheme.
 */

export const DEFAULT_COLOR_SCHEME = "zaparoo";

interface SchemeSource {
  background: string;
  accent: string;
  text: string;
}

/** Picker order matches the frontend: identity, retro, editor, light. */
const CATALOG = {
  zaparoo: null,
  "true-black": { background: "#000000", accent: "#168bff", text: "#f7f7f5" },
  "classic-purple": {
    background: "#120e26",
    accent: "#ffbc4d",
    text: "#f2eeff",
  },
  "amber-phosphor": {
    background: "#100b00",
    accent: "#ffb000",
    text: "#ffcc66",
  },
  "game-boy": { background: "#041004", accent: "#b4d420", text: "#9bbc0f" },
  "green-phosphor": {
    background: "#001b00",
    accent: "#00cc33",
    text: "#33ff33",
  },
  "neo-geo": { background: "#101010", accent: "#ffb300", text: "#f0f0f0" },
  nes: { background: "#0d0d0d", accent: "#f83800", text: "#fcfcfc" },
  "virtual-boy": {
    background: "#100000",
    accent: "#ff2020",
    text: "#ff8080",
  },
  dracula: { background: "#282a36", accent: "#bd93f9", text: "#f8f8f2" },
  everforest: { background: "#1b2228", accent: "#a7c080", text: "#d3c6aa" },
  gruvbox: { background: "#282828", accent: "#fe8019", text: "#ebdbb2" },
  nord: { background: "#2e3440", accent: "#88c0d0", text: "#eceff4" },
  oxocarbon: { background: "#161616", accent: "#3ddbd9", text: "#f2f4f8" },
  "rose-pine": { background: "#191724", accent: "#eb6f92", text: "#e0def4" },
  "solarized-dark": {
    background: "#002b36",
    accent: "#2aa198",
    text: "#eee8d5",
  },
  "synthwave-84": {
    background: "#262335",
    accent: "#ff7edb",
    text: "#ffffff",
  },
  "flexoki-paper": {
    background: "#fffcf0",
    accent: "#af3029",
    text: "#100f0f",
  },
  "solarized-light": {
    background: "#fdf6e3",
    accent: "#268bd2",
    text: "#073642",
  },
} as const satisfies Record<string, SchemeSource | null>;

export type ColorScheme = keyof typeof CATALOG;

export const COLOR_SCHEMES = Object.keys(CATALOG) as ColorScheme[];

export function isColorScheme(value: unknown): value is ColorScheme {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(CATALOG, value)
  );
}

/** Every CSS variable a derived scheme sets on the root element. */
export const SCHEME_TOKEN_NAMES = [
  "--surface-base",
  "--surface-raised",
  "--surface-elevated",
  "--surface-inset",
  "--surface-highlight",
  "--text-primary",
  "--text-secondary",
  "--text-muted",
  "--interaction",
  "--interaction-wash",
  "--interaction-glow",
  "--primary-foreground",
  "--status-red",
  "--status-green",
  "--status-yellow",
  "--status-red-wash",
  "--status-green-wash",
  "--status-yellow-wash",
  "--edge-default",
  "--edge-subtle",
  "--material-edge",
  "--material-highlight",
  "--material-shadow",
  "--secondary-cap",
  "--secondary-edge",
  "--tab-lip",
  "--tab-lift",
  "--cap-primary",
  "--cap-primary-edge",
  "--cap-primary-ink",
  "--cap-primary-shadow",
] as const;

export type SchemeTokenName = (typeof SCHEME_TOKEN_NAMES)[number];

export interface DerivedScheme {
  appearance: "light" | "dark";
  tokens: Record<SchemeTokenName, string>;
}

type Rgb = readonly [number, number, number];
type Lab = readonly [number, number, number];

function parseHex(hex: string): Rgb {
  const value = Number.parseInt(hex.slice(1), 16);
  return [
    ((value >> 16) & 0xff) / 255,
    ((value >> 8) & 0xff) / 255,
    (value & 0xff) / 255,
  ];
}

export function toHex(color: Rgb): string {
  return `#${color
    .map((channel) =>
      Math.round(Math.min(1, Math.max(0, channel)) * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

function toLinear(channel: number): number {
  return channel <= 0.04045
    ? channel / 12.92
    : ((channel + 0.055) / 1.055) ** 2.4;
}

function fromLinear(channel: number): number {
  return channel <= 0.0031308
    ? channel * 12.92
    : 1.055 * channel ** (1 / 2.4) - 0.055;
}

function toOklab(color: Rgb): Lab {
  const [r, g, b] = color.map(toLinear) as unknown as Rgb;
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

/** Linear sRGB, possibly out of gamut. */
function oklabToLinear([L, a, b]: Lab): Rgb {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

function inGamut(lab: Lab): boolean {
  return oklabToLinear(lab).every((c) => c >= -1e-4 && c <= 1 + 1e-4);
}

/** Converts to sRGB, shedding chroma (not lightness or hue) to stay in gamut. */
function fromOklab(lab: Lab): Rgb {
  let [L, a, b] = lab;
  L = Math.min(1, Math.max(0, L));
  if (!inGamut([L, a, b])) {
    let low = 0;
    let high = 1;
    for (let i = 0; i < 20; i++) {
      const mid = (low + high) / 2;
      if (inGamut([L, a * mid, b * mid])) low = mid;
      else high = mid;
    }
    a *= low;
    b *= low;
  }
  return oklabToLinear([L, a, b]).map(fromLinear) as unknown as Rgb;
}

function mix(from: Rgb, to: Rgb, amount: number): Rgb {
  const a = toOklab(from);
  const b = toOklab(to);
  return fromOklab([
    a[0] + (b[0] - a[0]) * amount,
    a[1] + (b[1] - a[1]) * amount,
    a[2] + (b[2] - a[2]) * amount,
  ]);
}

function luminance(color: Rgb): number {
  const [r, g, b] = color.map(toLinear) as unknown as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(first: string | Rgb, second: string | Rgb) {
  const a = luminance(typeof first === "string" ? parseHex(first) : first);
  const b = luminance(typeof second === "string" ? parseHex(second) : second);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** Rounds to the 8-bit colour the page will actually paint. */
function quantize(color: Rgb): Rgb {
  return parseHex(toHex(color));
}

function meets(color: Rgb, against: readonly Rgb[], minimum: number) {
  return against.every(
    (other) => contrastRatio(quantize(color), quantize(other)) >= minimum,
  );
}

/**
 * Moves a colour's OKLab lightness away from the backgrounds, keeping its
 * hue, until it reaches the contrast floor against all of them.
 */
function ensureContrast(
  color: Rgb,
  against: readonly Rgb[],
  minimum: number,
  lighten: boolean,
): Rgb {
  if (meets(color, against, minimum)) return quantize(color);
  const lab = toOklab(color);
  for (let step = 1; step <= 100; step++) {
    const L = lab[0] + (lighten ? step : -step) * 0.01;
    const candidate = fromOklab([L, lab[1], lab[2]]);
    if (meets(candidate, against, minimum) || L <= 0 || L >= 1) {
      return quantize(candidate);
    }
  }
  return color;
}

function shiftLightness(color: Rgb, delta: number): Rgb {
  const [L, a, b] = toOklab(color);
  return fromOklab([L + delta, a, b]);
}

function rgba(color: Rgb, alpha: number): string {
  const [r, g, b] = color.map((c) =>
    Math.round(Math.min(1, Math.max(0, c)) * 255),
  );
  return `rgb(${r} ${g} ${b} / ${alpha}%)`;
}

const WHITE: Rgb = [1, 1, 1];

// OKLCH hue of the Pro cap's gold face (`--cap-pro`, #f5b418).
const PRO_GOLD_HUE = 81.6;

/** True when a colour is saturated and close enough in hue to pass for Pro gold. */
export function looksLikeProGold(color: string | Rgb): boolean {
  const [, a, b] = toOklab(typeof color === "string" ? parseHex(color) : color);
  if (Math.hypot(a, b) < 0.06) return false;
  const hue = ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360;
  const delta = Math.abs(hue - PRO_GOLD_HUE);
  return Math.min(delta, 360 - delta) < 20;
}

// The app's own status hues, as starting points the scheme nudges for contrast.
const STATUS_START = {
  dark: { red: "#f16262", green: "#34d399", yellow: "#facc15" },
  light: { red: "#a92332", green: "#126641", yellow: "#755100" },
} as const;

function derive(source: SchemeSource): DerivedScheme {
  const base = parseHex(source.background);
  const text = parseHex(source.text);
  const accent = parseHex(source.accent);
  const light = luminance(base) > luminance(text);
  const away = !light; // dark schemes lift foregrounds, light ones darken them

  const raised = light ? mix(base, WHITE, 0.7) : mix(base, text, 0.08);
  const elevated = light ? mix(base, WHITE, 0.4) : mix(base, text, 0.1);
  const inset = light ? mix(base, text, 0.06) : mix(base, text, 0.04);
  const highlight = light ? mix(base, text, 0.1) : mix(base, text, 0.13);
  const surfaces = [base, raised, elevated, inset, highlight];

  const secondary = ensureContrast(mix(text, base, 0.28), surfaces, 4.5, away);
  const muted = ensureContrast(mix(text, base, 0.38), surfaces, 4.5, away);
  const interaction = ensureContrast(accent, surfaces, 4.5, away);

  // Ink on an interaction fill: the scheme's own background where it reads,
  // otherwise whichever of its text, black or white reads best.
  const inkCandidates: Rgb[] = [base, text, [0, 0, 0], WHITE];
  const primaryForeground =
    inkCandidates.find((ink) => contrastRatio(ink, interaction) >= 4.5) ??
    inkCandidates.reduce((best, ink) =>
      contrastRatio(ink, interaction) > contrastRatio(best, interaction)
        ? ink
        : best,
    );

  const washAmount = light ? 0.14 : 0.18;
  const start = STATUS_START[light ? "light" : "dark"];
  const status = (hex: string) => {
    const color = ensureContrast(parseHex(hex), surfaces, 4.5, away);
    const wash = mix(base, color, washAmount);
    return {
      color: ensureContrast(color, [wash], 4.5, away),
      wash,
    };
  };
  const red = status(start.red);
  const green = status(start.green);
  const yellow = status(start.yellow);

  const edgeDefault = ensureContrast(
    mix(base, text, light ? 0.4 : 0.25),
    [base, raised],
    3,
    away,
  );
  const edgeSubtle = mix(base, text, light ? 0.16 : 0.13);
  const materialEdge = mix(base, text, light ? 0.24 : 0.18);

  // The Zap cap keeps its arcade shading, recoloured to the scheme's accent.
  // A gold cap would read as the Pro cap, so a gold accent hands the cap to
  // the scheme's text colour; when that is gold too, the cap is a plain
  // surface face with an accent rim and label.
  const capFace = [accent, text].find((color) => !looksLikeProGold(color));
  const neutralCap = !capFace;
  const capMid = capFace ?? raised;
  const capTop = capFace ? shiftLightness(capFace, 0.08) : highlight;
  const capBottom = capFace ? shiftLightness(capFace, -0.08) : inset;
  const capEdge = capFace
    ? shiftLightness(capFace, -0.22)
    : shiftLightness(interaction, -0.2);
  // The label can sit anywhere on the shaded face, so it must clear every stop.
  const capStops = [capTop, capMid, capBottom];
  const whiteInk = !neutralCap && meets(WHITE, capStops, 3);
  const capInk = neutralCap
    ? ensureContrast(interaction, capStops, 3, away)
    : whiteInk
      ? WHITE
      : ensureContrast(shiftLightness(capMid, -0.55), capStops, 3, false);

  return {
    appearance: light ? "light" : "dark",
    tokens: {
      "--surface-base": toHex(base),
      "--surface-raised": toHex(raised),
      "--surface-elevated": toHex(elevated),
      "--surface-inset": toHex(inset),
      "--surface-highlight": toHex(highlight),
      "--text-primary": toHex(text),
      "--text-secondary": toHex(secondary),
      "--text-muted": toHex(muted),
      "--interaction": toHex(interaction),
      "--interaction-wash": toHex(mix(base, interaction, washAmount)),
      "--interaction-glow": rgba(interaction, light ? 28 : 55),
      "--primary-foreground": toHex(primaryForeground),
      "--status-red": toHex(red.color),
      "--status-green": toHex(green.color),
      "--status-yellow": toHex(yellow.color),
      "--status-red-wash": toHex(red.wash),
      "--status-green-wash": toHex(green.wash),
      "--status-yellow-wash": toHex(yellow.wash),
      "--edge-default": toHex(edgeDefault),
      "--edge-subtle": toHex(edgeSubtle),
      "--material-edge": toHex(materialEdge),
      "--material-highlight": light
        ? "rgb(255 255 255 / 85%)"
        : "rgb(255 255 255 / 8%)",
      "--material-shadow": light
        ? rgba(mix(base, [0, 0, 0], 0.85), 15)
        : "rgb(0 0 0 / 35%)",
      "--secondary-cap": toHex(light ? elevated : highlight),
      "--secondary-edge": toHex(light ? materialEdge : raised),
      "--tab-lip": toHex(light ? materialEdge : base),
      "--tab-lift": light
        ? `0 3px 4px -1px ${rgba(mix(base, [0, 0, 0], 0.85), 15)}`
        : "0 0 0 transparent",
      "--cap-primary": `linear-gradient(180deg, ${toHex(capTop)} 0%, ${toHex(capMid)} 50%, ${toHex(capBottom)} 100%)`,
      "--cap-primary-edge": toHex(capEdge),
      "--cap-primary-ink": toHex(capInk),
      "--cap-primary-shadow": whiteInk
        ? `0 -1px 0 ${toHex(capEdge)}, 0 1px 0 ${toHex(capEdge)}, -1px 0 0 ${toHex(capEdge)}, 1px 0 0 ${toHex(capEdge)}`
        : neutralCap
          ? "0 1px 0 rgb(0 0 0 / 35%)"
          : "0 1px 0 rgb(255 255 255 / 35%)",
    },
  };
}

const derived = new Map<ColorScheme, DerivedScheme>();

/** The derived tokens for a scheme, or null for the built-in Zaparoo look. */
export function deriveColorScheme(id: ColorScheme): DerivedScheme | null {
  const source = CATALOG[id];
  if (!source) return null;
  let scheme = derived.get(id);
  if (!scheme) {
    scheme = derive(source);
    derived.set(id, scheme);
  }
  return scheme;
}
