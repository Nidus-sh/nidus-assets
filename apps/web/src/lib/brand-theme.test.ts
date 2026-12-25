import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { compile } from "tailwindcss";
import {
  NEUTRAL_ACCENT_CHROMA,
  effectiveColors,
  accentSuggestions,
  companyThemeVars,
  darkSidebarCssVars,
  darkSidebarSurfaces,
  darkSurfaces,
  darkTintCssVars,
  logoBackground,
  oklchToRgb,
  rgbToOklch,
  brandCssVars,
  contrastRatio,
  parseHexColor,
  readablePair,
  toHex,
} from "./brand-theme.ts";

const DEFAULT_PRIMARY = "#18181b";
const DEFAULT_ACCENT = "#f59e0b";

test("default theme colors keep their hue and clear WCAG AA", () => {
  const vars = brandCssVars(DEFAULT_PRIMARY, DEFAULT_ACCENT);
  assert.ok(vars);
  assert.equal(vars["--primary"].toLowerCase(), DEFAULT_PRIMARY);
  assert.equal(vars["--sidebar"].toLowerCase(), DEFAULT_PRIMARY);
  const primary = parseHexColor(vars["--primary"]);
  const primaryText = parseHexColor(vars["--primary-foreground"]);
  const accent = parseHexColor(vars["--sidebar-primary"]);
  const accentText = parseHexColor(vars["--sidebar-primary-foreground"]);
  assert.ok(primary && primaryText && accent && accentText);
  assert.ok(contrastRatio(primary, primaryText) >= 4.5);
  assert.ok(contrastRatio(accent, accentText) >= 4.5);
});

test("a light brand color uses dark text instead of the default light foreground", () => {
  const vars = brandCssVars("#f4f7f6", "#d7efe9");
  assert.ok(vars);
  const background = parseHexColor(vars["--primary"]);
  const foreground = parseHexColor(vars["--primary-foreground"]);
  assert.ok(background && foreground);
  assert.ok(foreground.r < 80);
  assert.ok(contrastRatio(background, foreground) >= 4.5);
});

test("a mid-gray brand color is shifted until text contrast holds", () => {
  const original = parseHexColor("#808080");
  assert.ok(original);
  const pair = readablePair(original);
  assert.ok(contrastRatio(pair.background, pair.foreground) >= 4.5);
  assert.notEqual(toHex(pair.background).toLowerCase(), "#808080");
});

test("invalid colors leave the default theme alone", () => {
  assert.equal(brandCssVars("teal", "#1f8a7b"), null);
  assert.equal(brandCssVars("#143531", "green"), null);
});
test("accent suggestions harmonize with and stay distinct from the primary", () => {
  const suggestions = accentSuggestions(DEFAULT_PRIMARY);
  assert.ok(suggestions);
  assert.equal(suggestions.length, 8);
  const primary = parseHexColor(DEFAULT_PRIMARY);
  assert.ok(primary);
  const primaryFill = readablePair(primary).background;
  const seen = new Set<string>();
  for (const suggestion of suggestions) {
    const rgb = parseHexColor(suggestion);
    assert.ok(rgb, suggestion);
    assert.notEqual(suggestion.toLowerCase(), DEFAULT_PRIMARY);
    assert.ok(!seen.has(suggestion), suggestion);
    seen.add(suggestion);
    const fill = readablePair(rgb).background;
    assert.ok(contrastRatio(fill, primaryFill) >= 2.5, suggestion);
  }
});

test("brand vars never repaint semantic or neutral surfaces", () => {
  const vars = brandCssVars("#ff0000", "#00ff00");
  assert.ok(vars);
  const keys = Object.keys(vars).sort();
  assert.deepEqual(keys, [
    "--brand-primary-dark",
    "--brand-primary-foreground-dark",
    "--brand-primary-foreground-light",
    "--brand-primary-light",
    "--brand-text-dark",
    "--brand-text-light",
    "--primary",
    "--primary-foreground",
    "--ring",
    "--sidebar",
    "--sidebar-accent",
    "--sidebar-accent-foreground",
    "--sidebar-border",
    "--sidebar-foreground",
    "--sidebar-primary",
    "--sidebar-primary-foreground",
    "--sidebar-ring",
  ]);
});

test("sidebar brand text and focus rings stay visible for extreme colors", () => {
  const white = parseHexColor("#ffffff");
  const ink = parseHexColor("#18181b");
  assert.ok(white && ink);
  const combos: Array<[string, string]> = [
    [DEFAULT_PRIMARY, DEFAULT_ACCENT],
    ["#ffffff", "#ffffff"],
    ["#000000", "#000000"],
    ["#143531", "#1d3557"],
    ["#f4f7f6", "#d7efe9"],
    ["#ffff00", "#ffff00"],
    ["#ff0000", "#00ff00"],
  ];
  for (const [primary, accent] of combos) {
    const vars = brandCssVars(primary, accent);
    assert.ok(vars, `${primary}/${accent}`);
    const sidebar = parseHexColor(vars["--sidebar"]);
    const sidebarPrimary = parseHexColor(vars["--sidebar-primary"]);
    const sidebarPrimaryText = parseHexColor(vars["--sidebar-primary-foreground"]);
    const sidebarAccent = parseHexColor(vars["--sidebar-accent"]);
    const sidebarAccentText = parseHexColor(vars["--sidebar-accent-foreground"]);
    const ring = parseHexColor(vars["--ring"]);
    const sidebarRing = parseHexColor(vars["--sidebar-ring"]);
    assert.ok(sidebar && sidebarPrimary && sidebarPrimaryText && sidebarAccent && sidebarAccentText && ring && sidebarRing);
    assert.ok(contrastRatio(sidebarPrimary, sidebar) >= 4.5, `sidebar-primary on sidebar ${primary}/${accent}`);
    assert.ok(contrastRatio(sidebarPrimary, sidebarPrimaryText) >= 4.5, `sidebar-primary fill ${primary}/${accent}`);
    assert.ok(contrastRatio(sidebarAccent, sidebarAccentText) >= 4.5, `sidebar-accent ${primary}/${accent}`);
    assert.ok(contrastRatio(ring, white) >= 3, `ring on light ${primary}/${accent}`);
    assert.ok(contrastRatio(ring, ink) >= 3, `ring on dark ${primary}/${accent}`);
    assert.ok(contrastRatio(sidebarRing, sidebar) >= 3, `sidebar-ring ${primary}/${accent}`);
  }
});

test("accent suggestions follow the primary hue and reject invalid input", () => {
  const pine = accentSuggestions(DEFAULT_PRIMARY);
  const navy = accentSuggestions("#1d3557");
  assert.ok(pine && navy);
  assert.equal(navy.length, 8);
  assert.notDeepEqual(navy, pine);
  assert.equal(accentSuggestions("not-a-color"), null);
});

function hueDistance(a: number, b: number) {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

test("OKLCH round-trips sRGB hex", () => {
  for (const hex of ["#1d6fb8", "#4d7c0f", "#be3455", "#808080", "#000000", "#ffffff"]) {
    const rgb = parseHexColor(hex);
    assert.ok(rgb);
    assert.equal(toHex(oklchToRgb(rgbToOklch(rgb))), hex);
  }
});

test("dark surfaces keep the accent hue with low chroma and the default lightness", () => {
  const accents = { blue: "#1d6fb8", green: "#4d7c0f", red: "#be3455" };
  for (const accent of Object.values(accents)) {
    const accentHue = rgbToOklch(parseHexColor(accent)!).h;
    const surfaces = darkSurfaces(accent);
    assert.ok(surfaces);
    for (const name of ["--background", "--card", "--muted", "--accent", "--popover", "--secondary"] as const) {
      const color = rgbToOklch(parseHexColor(surfaces[name])!);
      assert.ok(color.c > 0.008, `${accent} ${name} is tinted (c=${color.c})`);
      assert.ok(color.c <= 0.035, `${accent} ${name} chroma stays low (c=${color.c})`);
      assert.ok(hueDistance(color.h, accentHue) < 12, `${accent} ${name} keeps hue (${color.h} vs ${accentHue})`);
    }
    const background = rgbToOklch(parseHexColor(surfaces["--background"])!);
    assert.ok(Math.abs(background.l - 0.17) < 0.01);
  }
  // Different accents give visibly different backgrounds.
  const backgrounds = Object.values(accents).map((accent) => darkSurfaces(accent)!["--background"]);
  assert.equal(new Set(backgrounds).size, 3);
});

test("a gray accent keeps dark mode neutral", () => {
  for (const accent of ["#808080", "#52525b", "#6b6b6b"]) {
    assert.ok(rgbToOklch(parseHexColor(accent)!).c < NEUTRAL_ACCENT_CHROMA);
    const surfaces = darkSurfaces(accent);
    assert.ok(surfaces);
    for (const value of Object.values(surfaces)) {
      const rgb = parseHexColor(value)!;
      assert.ok(rgbToOklch(rgb).c < 0.002, `${accent} -> ${value} is neutral`);
    }
  }
});

test("tinted dark text clears WCAG AA on every surface it sits on", () => {
  for (const accent of ["#1d6fb8", "#4d7c0f", "#be3455", "#808080", "#ff00ff", "#00ffff", "#ffd400"]) {
    const s = darkSurfaces(accent)!;
    const pairs: Array<[string, string]> = [
      ["--background", "--foreground"],
      ["--card", "--card-foreground"],
      ["--popover", "--popover-foreground"],
      ["--secondary", "--secondary-foreground"],
      ["--muted", "--muted-foreground"],
      ["--accent", "--accent-foreground"],
      ["--background", "--muted-foreground"],
      ["--card", "--muted-foreground"],
    ];
    for (const [bg, fg] of pairs) {
      const ratio = contrastRatio(parseHexColor(s[bg as keyof typeof s])!, parseHexColor(s[fg as keyof typeof s])!);
      assert.ok(ratio >= 4.5, `${accent} ${fg} on ${bg} = ${ratio.toFixed(2)}`);
    }
    // The accent-derived button keeps readable text too.
    const theme = companyThemeVars("#143531", accent)!;
    assert.ok(
      contrastRatio(parseHexColor(theme["--primary"])!, parseHexColor(theme["--primary-foreground"])!) >= 4.5,
    );
  }
});

test("dark tint is emitted as --tint-* variables only", () => {
  const vars = darkTintCssVars("#1d6fb8");
  assert.ok(vars);
  assert.ok(Object.keys(vars).every((key) => key.startsWith("--tint-")));
  assert.ok(vars["--tint-background"]);
  assert.equal(darkTintCssVars("teal"), null);
  const theme = companyThemeVars(DEFAULT_PRIMARY, DEFAULT_ACCENT)!;
  assert.equal(theme["--background"], undefined, "light-mode background is never overridden");
});

test("logo background normalizes hex and treats empty as transparent", () => {
  assert.equal(logoBackground(null), null);
  assert.equal(logoBackground(""), null);
  assert.equal(logoBackground("#FFF"), "#ffffff");
  assert.equal(logoBackground("not-a-color"), null);
});

const sampleCompany = { primaryColor: "#143531", accentColor: "#1f8a7b", name: "Contoso" };

test("effectiveColors follows the company with no override", () => {
  assert.deepEqual(effectiveColors(sampleCompany, null), sampleCompany);
  assert.deepEqual(effectiveColors(sampleCompany, { primaryColor: null, accentColor: null }), sampleCompany);
});

test("effectiveColors applies each override on its own", () => {
  assert.deepEqual(effectiveColors(sampleCompany, { primaryColor: "#1D3557", accentColor: null }), { ...sampleCompany, primaryColor: "#1d3557" });
  assert.equal(effectiveColors(sampleCompany, { primaryColor: null, accentColor: "#be3455" }).accentColor, "#be3455");
});

test("effectiveColors ignores an invalid stored value", () => {
  assert.deepEqual(effectiveColors(sampleCompany, { primaryColor: "nope", accentColor: null }), sampleCompany);
});

test("primary fills and text resolve to mode-specific brand variables", async () => {
  const css = readFileSync(new URL("../styles/app.css", import.meta.url), "utf8");
  const theme = css.match(/@theme inline\s*\{[^}]+\}/)?.[0];
  assert.ok(theme);
  const compiler = await compile(theme + "\n@tailwind utilities;");
  const rule = (name: string) => compiler.build([name]);
  assert.match(rule("text-primary"), /\.text-primary\s*\{\s*color: var\(--brand-text\)/);
  assert.match(rule("bg-primary"), /\.bg-primary\s*\{\s*background-color: var\(--brand-primary\)/);
  assert.match(rule("border-primary"), /\.border-primary\s*\{\s*border-color: var\(--brand-primary\)/);
  assert.match(rule("text-primary-foreground"), /\.text-primary-foreground\s*\{\s*color: var\(--brand-primary-foreground\)/);
});

test("mode-specific primary fills and labels stay readable in light and dark mode for extreme brand colors", () => {
  const white = parseHexColor("#ffffff");
  const darkSurface = parseHexColor("#26262c");
  assert.ok(white && darkSurface);
  const primaries = [
    "#18181b",
    "#143531",
    "#1d3557",
    "#334155",
    "#1e4d2b",
    "#5b2333",
    "#4a3220",
    "#0f4c4c",
    "#1e252e",
    "#000000",
    "#ffffff",
    "#f4f7f6",
    "#fde047",
    "#2563eb",
    "#be3455",
  ];
  for (const primary of primaries) {
    const vars = companyThemeVars(primary, "#4188b3");
    assert.ok(vars, primary);
    const lightFill = parseHexColor(vars["--brand-primary-light"]);
    const lightFg = parseHexColor(vars["--brand-primary-foreground-light"]);
    const darkFill = parseHexColor(vars["--brand-primary-dark"]);
    const darkFg = parseHexColor(vars["--brand-primary-foreground-dark"]);
    const darkCard = parseHexColor(vars["--tint-card"]);
    assert.ok(lightFill && lightFg && darkFill && darkFg && darkCard);
    assert.ok(contrastRatio(lightFill, white) >= 3, `${primary} light fill on white`);
    assert.ok(contrastRatio(lightFill, lightFg) >= 4.5, `${primary} light label`);
    assert.ok(contrastRatio(darkFill, darkSurface) >= 4.5, `${primary} dark fill on muted`);
    assert.ok(contrastRatio(darkFill, darkCard) >= 4.5, `${primary} dark fill on tinted card`);
    assert.ok(contrastRatio(darkFill, darkFg) >= 4.5, `${primary} dark label`);
  }
  // Dark/medium primaries keep their exact hex in light mode.
  assert.equal(brandCssVars("#1e252e", "#4188b3")?.["--brand-primary-light"], "#1e252e");
  assert.equal(brandCssVars("#2563eb", "#f59e0b")?.["--brand-primary-light"], "#2563eb");
});

test("brand text stays readable in both modes, even for a dark or a pale brand color", () => {
  const darkSurface = parseHexColor("#26262c");
  const lightSurface = parseHexColor("#ececef");
  const page = parseHexColor("#0f0f11");
  assert.ok(darkSurface && lightSurface && page);
  for (const primary of ["#1e252e", "#334155", "#18181b", "#000000", "#ffffff", "#fde047", "#2563eb"]) {
    const vars = brandCssVars(primary, "#f59e0b");
    assert.ok(vars);
    const light = parseHexColor(vars["--brand-text-light"]);
    const dark = parseHexColor(vars["--brand-text-dark"]);
    assert.ok(light && dark);
    assert.ok(contrastRatio(lightSurface, light) >= 4.5, `${primary} light ${vars["--brand-text-light"]}`);
    assert.ok(contrastRatio(darkSurface, dark) >= 4.5, `${primary} dark ${vars["--brand-text-dark"]}`);
    assert.ok(contrastRatio(page, dark) >= 4.5, `${primary} dark on page`);
  }
  // A color that already reads well is left alone.
  assert.equal(brandCssVars("#1d4ed8", "#f59e0b")?.["--brand-text-light"], "#1d4ed8");
});

test("dark sidebar surfaces stay dark and clear WCAG AA across any brand color", () => {
  const combos: Array<[string, string]> = [
    ["#ffab01", "#18181b"],
    ["#ffab01", "#f59e0b"],
    [DEFAULT_PRIMARY, DEFAULT_ACCENT],
    ["#2563eb", "#f59e0b"],
    ["#1e4d2b", "#1f8a7b"],
    ["#be3455", "#1d6fb8"],
    ["#ffffff", "#ffffff"],
    ["#000000", "#000000"],
    ["#ffff00", "#ffff00"],
    ["#808080", "#808080"],
  ];
  for (const [primary, accent] of combos) {
    const sidebar = darkSidebarSurfaces(primary, accent);
    assert.ok(sidebar, `${primary}/${accent}`);
    const bg = parseHexColor(sidebar["--sidebar"])!;
    const fg = parseHexColor(sidebar["--sidebar-foreground"])!;
    const accentBg = parseHexColor(sidebar["--sidebar-accent"])!;
    const accentFg = parseHexColor(sidebar["--sidebar-accent-foreground"])!;
    const brandFill = parseHexColor(sidebar["--sidebar-primary"])!;
    const brandFg = parseHexColor(sidebar["--sidebar-primary-foreground"])!;
    const ring = parseHexColor(sidebar["--sidebar-ring"])!;

    // Sidebar stays a refined dark surface (no neon glare even for bright amber/yellow/white).
    const bgOklch = rgbToOklch(bg);
    assert.ok(bgOklch.l < 0.22, `${primary}/${accent} sidebar stays dark (l=${bgOklch.l})`);
    assert.ok(bgOklch.c <= 0.025, `${primary}/${accent} sidebar tint stays subtle (c=${bgOklch.c})`);

    assert.ok(contrastRatio(bg, fg) >= 4.5, `${primary}/${accent} sidebar fg`);
    assert.ok(contrastRatio(accentBg, accentFg) >= 4.5, `${primary}/${accent} sidebar accent fg`);
    assert.ok(contrastRatio(brandFill, bg) >= 4.5, `${primary}/${accent} sidebar primary on bg`);
    assert.ok(contrastRatio(brandFill, brandFg) >= 4.5, `${primary}/${accent} sidebar primary fg`);
    assert.ok(contrastRatio(ring, bg) >= 3, `${primary}/${accent} sidebar ring`);
  }
  const cssVars = darkSidebarCssVars("#ffab01", "#18181b");
  assert.ok(cssVars);
  assert.ok(Object.keys(cssVars).every((key) => key.startsWith("--tint-sidebar")));
  const theme = companyThemeVars("#ffab01", "#18181b");
  assert.ok(theme?.["--tint-sidebar"]);
  assert.equal(darkSidebarCssVars("nope", "#18181b"), null);
});
