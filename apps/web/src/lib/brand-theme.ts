export type Rgb = { r: number; g: number; b: number };

const WHITE: Rgb = { r: 255, g: 255, b: 255 };
const INK: Rgb = { r: 24, g: 24, b: 27 };
const MIN_CONTRAST = 4.5;

export function parseHexColor(input: string): Rgb | null {
  const match = /^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(input.trim());
  if (!match) {
    return null;
  }
  const hex =
    match[1].length === 3
      ? match[1]
          .split("")
          .map((channel) => channel + channel)
          .join("")
      : match[1];
  return {
    r: Number.parseInt(hex.slice(0, 2), 16),
    g: Number.parseInt(hex.slice(2, 4), 16),
    b: Number.parseInt(hex.slice(4, 6), 16),
  };
}

export function toHex(rgb: Rgb) {
  const channel = (value: number) =>
    Math.max(0, Math.min(255, Math.round(value)))
      .toString(16)
      .padStart(2, "0");
  return `#${channel(rgb.r)}${channel(rgb.g)}${channel(rgb.b)}`;
}

function srgbToLinear(channel: number) {
  const value = channel / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(rgb: Rgb) {
  return 0.2126 * srgbToLinear(rgb.r) + 0.7152 * srgbToLinear(rgb.g) + 0.0722 * srgbToLinear(rgb.b);
}

export function contrastRatio(background: Rgb, foreground: Rgb) {
  const lighter = relativeLuminance(background);
  const darker = relativeLuminance(foreground);
  const [high, low] = lighter > darker ? [lighter, darker] : [darker, lighter];
  return (high + 0.05) / (low + 0.05);
}

export function contrastingForeground(background: Rgb) {
  return contrastRatio(background, WHITE) >= contrastRatio(background, INK) ? WHITE : INK;
}

function mix(from: Rgb, toward: Rgb, amount: number): Rgb {
  return {
    r: from.r + (toward.r - from.r) * amount,
    g: from.g + (toward.g - from.g) * amount,
    b: from.b + (toward.b - from.b) * amount,
  };
}

/** Shift lightness only as far as needed so text on this fill meets WCAG AA. */
export function readablePair(background: Rgb) {
  let fill = background;
  let foreground = contrastingForeground(fill);
  if (contrastRatio(fill, foreground) >= MIN_CONTRAST) {
    return { background: fill, foreground };
  }
  const toward = foreground === WHITE ? { r: 0, g: 0, b: 0 } : WHITE;
  for (let step = 1; step <= 24; step += 1) {
    fill = mix(background, toward, step / 24);
    foreground = contrastingForeground(fill);
    if (contrastRatio(fill, foreground) >= MIN_CONTRAST) {
      return { background: fill, foreground };
    }
  }
  return { background: fill, foreground };
}

const BLACK: Rgb = { r: 0, g: 0, b: 0 };
const MIN_RING_CONTRAST = 3;

/** Shift a fill away from one background until it clears `min` contrast. */
function ensureOnBackground(fill: Rgb, background: Rgb, min: number): Rgb {
  if (contrastRatio(fill, background) >= min) {
    return fill;
  }
  const toward =
    relativeLuminance(background) > 0.18 ? BLACK : WHITE;
  const target = min + 0.25;
  let shifted = fill;
  for (let step = 1; step <= 48; step += 1) {
    shifted = mix(fill, toward, step / 48);
    if (contrastRatio(shifted, background) >= target) {
      return shifted;
    }
  }
  return shifted;
}

/** A focus ring must stay visible on both the light and the dark page. */
function focusRing(accent: Rgb): Rgb {
  if (contrastRatio(accent, WHITE) >= MIN_RING_CONTRAST && contrastRatio(accent, INK) >= MIN_RING_CONTRAST) {
    return accent;
  }
  let best = accent;
  let bestScore = Math.min(contrastRatio(accent, WHITE), contrastRatio(accent, INK));
  for (const toward of [BLACK, WHITE]) {
    for (let step = 1; step <= 48; step += 1) {
      const candidate = mix(accent, toward, step / 48);
      const score = Math.min(contrastRatio(candidate, WHITE), contrastRatio(candidate, INK));
      if (score >= MIN_RING_CONTRAST + 0.25) {
        return candidate;
      }
      if (score > bestScore) {
        best = candidate;
        bestScore = score;
      }
    }
  }
  return best;
}

export type BrandCssVars = Record<
  | "--primary"
  | "--primary-foreground"
  | "--brand-primary-light"
  | "--brand-primary-foreground-light"
  | "--brand-primary-dark"
  | "--brand-primary-foreground-dark"
  | "--ring"
  | "--sidebar"
  | "--sidebar-foreground"
  | "--sidebar-primary"
  | "--sidebar-primary-foreground"
  | "--sidebar-accent"
  | "--sidebar-accent-foreground"
  | "--sidebar-border"
  | "--sidebar-ring"
  | "--brand-text-light"
  | "--brand-text-dark",
  string
>;

/**
 * The lightest dark-mode surface and the darkest light-mode surface that
 * brand-colored text and controls sit on (cards, the phone tab bar, muted rows).
 */
const LIGHT_TEXT_SURFACE: Rgb = { r: 0xec, g: 0xec, b: 0xef };
const DARK_TEXT_SURFACE: Rgb = { r: 0x26, g: 0x26, b: 0x2c };

/** Shift lightness in OKLCH away from a surface while preserving the brand hue. */
function shiftOklchOnBackground(rgb: Rgb, background: Rgb, min: number): Rgb {
  if (contrastRatio(rgb, background) >= min) {
    return rgb;
  }
  const color = rgbToOklch(rgb);
  const darken = relativeLuminance(background) > 0.18;
  const limit = darken ? 0.14 : 0.96;
  const target = min + 0.25;
  let best = rgb;
  let bestRatio = contrastRatio(rgb, background);
  for (let step = 1; step <= 64; step += 1) {
    const l = color.l + (limit - color.l) * (step / 64);
    const candidate = oklchToRgb({ l, c: color.c, h: color.h });
    const ratio = contrastRatio(candidate, background);
    if (ratio > bestRatio) {
      best = candidate;
      bestRatio = ratio;
    }
    if (ratio >= target) {
      return candidate;
    }
  }
  return best;
}

/**
 * Interactive brand fill (`--brand-primary-*`) paired with AA label text.
 * Keeps the company's raw fill when it already clears `minSurface` against the
 * surface, and shifts lightness in OKLCH when a dark primary would vanish in
 * dark mode or a pale primary would vanish on a white card.
 */
function readableFillOnBackground(rgb: Rgb, background: Rgb, minSurface: number) {
  let pair = readablePair(rgb);
  if (contrastRatio(pair.background, background) >= minSurface) {
    return pair;
  }
  const shifted = shiftOklchOnBackground(rgb, background, minSurface);
  pair = readablePair(shifted);
  if (contrastRatio(pair.background, background) >= minSurface) {
    return pair;
  }
  const further = shiftOklchOnBackground(pair.background, background, minSurface + 0.5);
  return { background: further, foreground: contrastingForeground(further) };
}

/**
 * Mode-specific brand fills for buttons, switches, checkboxes, borders, and
 * selection highlights (`bg-primary`, `border-primary`, etc. in app.css).
 */
export function brandPrimaryColors(primary: Rgb) {
  return {
    light: readableFillOnBackground(primary, WHITE, MIN_RING_CONTRAST),
    dark: readableFillOnBackground(primary, DARK_TEXT_SURFACE, MIN_CONTRAST),
  };
}

/**
 * `--primary` is a company's raw brand fill, so a dark brand color disappears
 * as text on the dark page and a pale one disappears on the light page. These
 * shift lightness in OKLCH just far enough to clear AA in each mode.
 */
export function brandTextColors(primary: Rgb) {
  return {
    light: shiftOklchOnBackground(primary, LIGHT_TEXT_SURFACE, MIN_CONTRAST),
    dark: shiftOklchOnBackground(primary, DARK_TEXT_SURFACE, MIN_CONTRAST),
  };
}

export function brandCssVars(primary: string, accent: string): BrandCssVars | null {
  const primaryRgb = parseHexColor(primary);
  const accentRgb = parseHexColor(accent);
  if (!primaryRgb || !accentRgb) {
    return null;
  }
  const primaryPair = readablePair(primaryRgb);
  const accentPair = readablePair(accentRgb);
  // `--sidebar-primary` is both a fill (avatar) and text on `--sidebar`
  // (the brand name), so its fill must clear AA against the sidebar too.
  let sidebarPrimary = accentPair.background;
  if (contrastRatio(sidebarPrimary, primaryPair.background) < MIN_CONTRAST) {
    const shifted = ensureOnBackground(sidebarPrimary, primaryPair.background, MIN_CONTRAST);
    sidebarPrimary = readablePair(shifted).background;
    if (contrastRatio(sidebarPrimary, primaryPair.background) < MIN_CONTRAST) {
      sidebarPrimary = ensureOnBackground(sidebarPrimary, primaryPair.background, MIN_CONTRAST);
    }
  }
  const sidebarPrimaryPair = readablePair(sidebarPrimary);
  const sidebarAccentPair = readablePair(mix(primaryPair.background, primaryPair.foreground, 0.16));
  const brandPrimary = brandPrimaryColors(primaryRgb);
  const brandText = brandTextColors(primaryRgb);
  return {
    "--primary": toHex(primaryPair.background),
    "--primary-foreground": toHex(primaryPair.foreground),
    "--brand-primary-light": toHex(brandPrimary.light.background),
    "--brand-primary-foreground-light": toHex(brandPrimary.light.foreground),
    "--brand-primary-dark": toHex(brandPrimary.dark.background),
    "--brand-primary-foreground-dark": toHex(brandPrimary.dark.foreground),
    "--ring": toHex(focusRing(accentRgb)),
    "--sidebar": toHex(primaryPair.background),
    "--sidebar-foreground": toHex(primaryPair.foreground),
    "--sidebar-primary": toHex(sidebarPrimaryPair.background),
    "--sidebar-primary-foreground": toHex(sidebarPrimaryPair.foreground),
    "--sidebar-accent": toHex(sidebarAccentPair.background),
    "--sidebar-accent-foreground": toHex(sidebarAccentPair.foreground),
    "--sidebar-border": toHex(mix(primaryPair.background, primaryPair.foreground, 0.28)),
    "--sidebar-ring": toHex(ensureOnBackground(focusRing(accentRgb), primaryPair.background, MIN_RING_CONTRAST)),
    "--brand-text-light": toHex(brandText.light),
    "--brand-text-dark": toHex(brandText.dark),
  };
}
type Hsl = { h: number; s: number; l: number };

function rgbToHsl(rgb: Rgb): Hsl {
  const r = rgb.r / 255;
  const g = rgb.g / 255;
  const b = rgb.b / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) {
    return { h: 0, s: 0, l: l * 100 };
  }
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === r) {
    h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
  } else if (max === g) {
    h = ((b - r) / d + 2) * 60;
  } else {
    h = ((r - g) / d + 4) * 60;
  }
  return { h, s: s * 100, l: l * 100 };
}

function hslToRgb({ h, s, l }: Hsl): Rgb {
  const hue = ((h % 360) + 360) % 360;
  const sat = Math.max(0, Math.min(100, s)) / 100;
  const light = Math.max(0, Math.min(100, l)) / 100;
  const c = (1 - Math.abs(2 * light - 1)) * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = light - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (hue < 60) {
    r = c; g = x;
  } else if (hue < 120) {
    r = x; g = c;
  } else if (hue < 180) {
    g = c; b = x;
  } else if (hue < 240) {
    g = x; b = c;
  } else if (hue < 300) {
    r = x; b = c;
  } else {
    r = c; b = x;
  }
  return {
    r: Math.round((r + m) * 255),
    g: Math.round((g + m) * 255),
    b: Math.round((b + m) * 255),
  };
}

const ACCENT_MIN_CONTRAST_ON_PRIMARY = 2.75;

/**
 * Accent colors that work with a primary: complementary, split-complementary,
 * triadic, and analogous hues. Every suggestion stays visibly distinct from
 * the (contrast-adjusted) primary fill it will sit on in the sidebar.
 */
export function accentSuggestions(primary: string): string[] | null {
  const primaryRgb = parseHexColor(primary);
  if (!primaryRgb) {
    return null;
  }
  const primaryFill = readablePair(primaryRgb).background;
  const { h, s } = rgbToHsl(primaryRgb);
  const sat = Math.max(48, Math.min(82, s || 55));
  const plans: Array<{ offset: number; s: number; l: number }> = [
    { offset: 180, s: sat, l: 38 },
    { offset: 150, s: sat, l: 34 },
    { offset: 210, s: sat, l: 42 },
    { offset: 120, s: sat - 6, l: 36 },
    { offset: 240, s: sat - 6, l: 40 },
    { offset: 30, s: sat + 6, l: 44 },
    { offset: -30, s: sat + 6, l: 32 },
    { offset: 180, s: Math.max(40, sat - 18), l: 52 },
  ];
  const out: string[] = [];
  const fallbacks: Array<{ hex: string; contrast: number }> = [];
  for (const plan of plans) {
    let best: { hex: string; contrast: number } | null = null;
    for (const lightness of [plan.l, plan.l - 8, plan.l + 8, plan.l - 16, plan.l + 16, 28, 58, 22, 64]) {
      const candidate = hslToRgb({ h: h + plan.offset, s: plan.s, l: lightness });
      const fill = readablePair(candidate).background;
      const hex = toHex(fill);
      const contrast = contrastRatio(fill, primaryFill);
      if (!best || contrast > best.contrast) {
        best = { hex, contrast };
      }
      if (contrast >= ACCENT_MIN_CONTRAST_ON_PRIMARY && !out.includes(hex)) {
        out.push(hex);
        best = null;
        break;
      }
    }
    if (best && !out.includes(best.hex)) {
      fallbacks.push(best);
    }
  }
  fallbacks.sort((a, b) => b.contrast - a.contrast);
  for (const fallback of fallbacks) {
    if (out.length >= plans.length) {
      break;
    }
    if (!out.includes(fallback.hex)) {
      out.push(fallback.hex);
    }
  }
  return out.length > 0 ? out : null;
}

export type Oklch = { l: number; c: number; h: number };

function linearToSrgb(value: number) {
  const v = value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055;
  return v * 255;
}

export function rgbToOklch(rgb: Rgb): Oklch {
  const r = srgbToLinear(rgb.r);
  const g = srgbToLinear(rgb.g);
  const b = srgbToLinear(rgb.b);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  const c = Math.sqrt(A * A + B * B);
  let h = (Math.atan2(B, A) * 180) / Math.PI;
  if (h < 0) {
    h += 360;
  }
  return { l: L, c, h };
}

function oklchToLinear({ l: L, c, h }: Oklch) {
  const rad = (h * Math.PI) / 180;
  const A = c * Math.cos(rad);
  const B = c * Math.sin(rad);
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

/** OKLCH to sRGB, lowering chroma until the color fits the sRGB gamut. */
export function oklchToRgb(color: Oklch): Rgb {
  let c = color.c;
  for (let step = 0; step < 40; step += 1) {
    const [r, g, b] = oklchToLinear({ ...color, c });
    if ([r, g, b].every((channel) => channel >= -0.0005 && channel <= 1.0005)) {
      return { r: linearToSrgb(Math.max(0, r)), g: linearToSrgb(Math.max(0, g)), b: linearToSrgb(Math.max(0, b)) };
    }
    c *= 0.9;
  }
  const [r, g, b] = oklchToLinear({ ...color, c: 0 });
  return { r: linearToSrgb(r), g: linearToSrgb(g), b: linearToSrgb(b) };
}

/** Below this OKLCH chroma an accent reads as gray, so dark mode stays neutral. */
export const NEUTRAL_ACCENT_CHROMA = 0.03;
/** Accent chroma at which the tint reaches its full (still subtle) strength. */
const FULL_TINT_ACCENT_CHROMA = 0.1;

/**
 * Dark surfaces keyed to the default `.dark` palette in app.css: the same
 * OKLCH lightness, with chroma at most these (low) values. Only the hue comes
 * from the company accent.
 */
const DARK_SURFACES = {
  "--background": { l: 0.17, c: 0.02 },
  "--foreground": { l: 0.96, c: 0.01 },
  "--card": { l: 0.21, c: 0.022 },
  "--card-foreground": { l: 0.96, c: 0.01 },
  "--popover": { l: 0.21, c: 0.022 },
  "--popover-foreground": { l: 0.96, c: 0.01 },
  "--secondary": { l: 0.27, c: 0.02 },
  "--secondary-foreground": { l: 0.96, c: 0.01 },
  "--muted": { l: 0.27, c: 0.02 },
  "--muted-foreground": { l: 0.74, c: 0.02 },
  "--accent": { l: 0.31, c: 0.03 },
  "--accent-foreground": { l: 0.96, c: 0.01 },
} as const;

export type DarkSurfaceVar = keyof typeof DARK_SURFACES;
/** Emitted as `--tint-*`; app.css maps them onto the real variables under `.dark`. */
export type DarkTintVars = Record<`--tint-${string}`, string>;

/** How strongly an accent tints dark surfaces: 0 for gray, up to 1 for vivid. */
export function darkTintStrength(accent: Rgb) {
  const { c } = rgbToOklch(accent);
  if (c < NEUTRAL_ACCENT_CHROMA) {
    return 0;
  }
  return Math.min(1, c / FULL_TINT_ACCENT_CHROMA);
}

/** The dark-mode surfaces for one accent, as hex values (no `--tint-` prefix). */
export function darkSurfaces(accent: string): Record<DarkSurfaceVar, string> | null {
  const accentRgb = parseHexColor(accent);
  if (!accentRgb) {
    return null;
  }
  const { h } = rgbToOklch(accentRgb);
  const strength = darkTintStrength(accentRgb);
  const out = {} as Record<DarkSurfaceVar, string>;
  for (const [name, surface] of Object.entries(DARK_SURFACES) as Array<[DarkSurfaceVar, { l: number; c: number }]>) {
    out[name] = toHex(oklchToRgb({ l: surface.l, c: surface.c * strength, h }));
  }
  return out;
}

/** `--tint-*` variables for a company accent; null when the accent is invalid. */
export function darkTintCssVars(accent: string): DarkTintVars | null {
  const surfaces = darkSurfaces(accent);
  if (!surfaces) {
    return null;
  }
  const out: DarkTintVars = {};
  for (const [name, value] of Object.entries(surfaces)) {
    out[`--tint-${name.slice(2)}`] = value;
  }
  return out;
}

export type DarkSidebarVar =
  | "--sidebar"
  | "--sidebar-foreground"
  | "--sidebar-primary"
  | "--sidebar-primary-foreground"
  | "--sidebar-accent"
  | "--sidebar-accent-foreground"
  | "--sidebar-border"
  | "--sidebar-ring";

/**
 * Refined dark-mode sidebar surfaces. Instead of flooding the sidebar with a
 * bright raw primary fill in dark mode, the sidebar sits on a deep dark surface
 * subtly tinted toward the brand hue and reserves the vivid brand color for
 * marks, active accents, and focus rings — with WCAG AA contrast verified.
 */
export function darkSidebarSurfaces(primary: string, accent: string): Record<DarkSidebarVar, string> | null {
  const primaryRgb = parseHexColor(primary);
  const accentRgb = parseHexColor(accent);
  if (!primaryRgb || !accentRgb) {
    return null;
  }
  const primaryStrength = darkTintStrength(primaryRgb);
  const accentStrength = darkTintStrength(accentRgb);
  const tintSource = accentStrength > 0 ? accentRgb : primaryStrength > 0 ? primaryRgb : accentRgb;
  const strength = accentStrength > 0 ? accentStrength : primaryStrength;
  const { h } = rgbToOklch(tintSource);

  const sidebarBg = oklchToRgb({ l: 0.155, c: 0.018 * strength, h });
  const sidebarFg = oklchToRgb({ l: 0.94, c: 0.008 * strength, h });
  const sidebarAccentBg = oklchToRgb({ l: 0.25, c: 0.028 * strength, h });
  const sidebarAccentFg = oklchToRgb({ l: 0.97, c: 0.006 * strength, h });
  const sidebarBorder = oklchToRgb({ l: 0.27, c: 0.018 * strength, h });

  const highlightSource = primaryStrength > 0 ? primaryRgb : accentRgb;
  const sidebarPrimaryPair = readableFillOnBackground(highlightSource, sidebarBg, MIN_CONTRAST);
  const sidebarRing = ensureOnBackground(focusRing(highlightSource), sidebarBg, MIN_RING_CONTRAST);

  return {
    "--sidebar": toHex(sidebarBg),
    "--sidebar-foreground": toHex(sidebarFg),
    "--sidebar-primary": toHex(sidebarPrimaryPair.background),
    "--sidebar-primary-foreground": toHex(sidebarPrimaryPair.foreground),
    "--sidebar-accent": toHex(sidebarAccentBg),
    "--sidebar-accent-foreground": toHex(sidebarAccentFg),
    "--sidebar-border": toHex(sidebarBorder),
    "--sidebar-ring": toHex(sidebarRing),
  };
}

/** `--tint-sidebar*` variables for dark mode; null when colors are invalid. */
export function darkSidebarCssVars(primary: string, accent: string): DarkTintVars | null {
  const surfaces = darkSidebarSurfaces(primary, accent);
  if (!surfaces) {
    return null;
  }
  const out: DarkTintVars = {};
  for (const [name, value] of Object.entries(surfaces)) {
    out[`--tint-${name.slice(2)}`] = value;
  }
  return out;
}

/** Every company theme variable: brand fills plus the dark-mode tint and dark sidebar. */
export function companyThemeVars(primary: string, accent: string): Record<string, string> | null {
  const brand = brandCssVars(primary, accent);
  if (!brand) {
    return null;
  }
  return { ...brand, ...darkTintCssVars(accent), ...darkSidebarCssVars(primary, accent) };
}

/** Background for a logo container, or null for the default transparent one. */
export function logoBackground(color: string | null | undefined): string | null {
  if (!color) {
    return null;
  }
  const rgb = parseHexColor(color);
  return rgb ? toHex(rgb) : null;
}

/**
 * The colors the dashboard uses for one signed-in user: their own override
 * per color when set, otherwise the company branding. No override (new
 * accounts, or after "Reset to company default") means the company colors,
 * so later admin branding changes still reach them.
 */
export function effectiveColors<T extends { primaryColor: string; accentColor: string }>(
  company: T,
  appearance: { primaryColor: string | null; accentColor: string | null } | null | undefined,
): T {
  const pick = (own: string | null | undefined, fallback: string) => {
    const rgb = own ? parseHexColor(own) : null;
    return rgb ? toHex(rgb) : fallback;
  };
  return {
    ...company,
    primaryColor: pick(appearance?.primaryColor, company.primaryColor),
    accentColor: pick(appearance?.accentColor, company.accentColor),
  };
}
