import { Check, Sparkles } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { SettingsSection } from "~/components/settings-section";
import { ToneBadge } from "~/components/status-badges";
import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import { brandCssVars, parseHexColor, toHex } from "~/lib/brand-theme";
import {
  extractLogoPalette,
  paletteSuggestions,
  suggestLogoBackground,
  type LogoPalette,
  type PaletteSuggestion,
} from "~/lib/logo-colors";
import { readLogoPixels } from "~/lib/logo-pixels";
import { cn } from "~/lib/utils";

type State =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; palette: LogoPalette };

const sameHex = (a: string, b: string) => {
  const x = parseHexColor(a);
  const y = parseHexColor(b);
  return x !== null && y !== null && toHex(x) === toHex(y);
};

/**
 * Primary/accent pairs drawn from the uploaded logo. Applying one only fills
 * the color fields; nothing is saved until "Save branding".
 */
export function LogoColorSuggestions({
  logoUrl,
  logoBackground,
  primary,
  accent,
  onApply,
  onApplyLogoBackground,
}: {
  logoUrl: string | null;
  logoBackground: string | null;
  primary: string;
  accent: string;
  onApply: (suggestion: PaletteSuggestion) => void;
  onApplyLogoBackground: (color: string) => void;
}) {
  const [state, setState] = useState<State>({ status: "loading" });

  useEffect(() => {
    if (!logoUrl) {
      return;
    }
    const controller = new AbortController();
    setState({ status: "loading" });
    readLogoPixels(logoUrl, controller.signal)
      .then((pixels) => {
        if (!controller.signal.aborted) {
          setState({ status: "ready", palette: extractLogoPalette(pixels) });
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setState({ status: "error" });
        }
      });
    return () => controller.abort();
  }, [logoUrl]);

  const suggestions = useMemo(
    () => (state.status === "ready" ? paletteSuggestions(state.palette) : []),
    [state],
  );
  const tileSuggestion =
    state.status === "ready" ? suggestLogoBackground(state.palette.tones, logoBackground) : null;

  return (
    <SettingsSection
      card
      data-testid="logo-color-suggestions"
      title={
        <span className="flex items-center gap-2">
          <Sparkles className="size-4 text-muted-foreground" aria-hidden="true" />
          Suggested from your logo
        </span>
      }
      description="Color pairs picked from the logo and adjusted to pass WCAG AA. Apply fills the fields above; nothing is saved until you click Save branding."
    >
      <div className="flex flex-col gap-3">
        {!logoUrl ? (
          <p className="text-sm text-muted-foreground">Upload a logo to get color suggestions.</p>
        ) : state.status === "loading" ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Spinner /> Reading your logo colors…
          </p>
        ) : state.status === "error" ? (
          <p className="text-sm text-muted-foreground">
            We couldn't read the colors in this logo. You can still pick colors by hand, or try uploading it as a PNG.
          </p>
        ) : suggestions.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            This logo has no visible colors to suggest from. Pick colors by hand above.
          </p>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground" data-testid="logo-colors">
              <span>{state.palette.monochrome ? "Monochrome logo:" : "Logo colors:"}</span>
              {state.palette.colors.map((color) => (
                <span key={color.hex} className="inline-flex items-center gap-1 font-mono uppercase" title={color.hex}>
                  <span className="size-3.5 rounded-sm border" style={{ backgroundColor: color.hex }} aria-hidden="true" />
                  {color.hex}
                </span>
              ))}
            </div>
            <ul className="grid gap-2 sm:grid-cols-2">
              {suggestions.map((suggestion) => (
                <SuggestionRow
                  key={suggestion.id}
                  suggestion={suggestion}
                  applied={sameHex(primary, suggestion.primary) && sameHex(accent, suggestion.accent)}
                  onApply={() => onApply(suggestion)}
                />
              ))}
            </ul>
            {tileSuggestion ? (
              <div className="flex flex-wrap items-center gap-2 rounded-md border border-dashed p-2 text-xs text-muted-foreground">
                <span
                  className="size-5 shrink-0 rounded-sm border"
                  style={{ backgroundColor: tileSuggestion }}
                  aria-hidden="true"
                />
                <span className="min-w-0 flex-1">
                  This logo is hard to see on {logoBackground ? "its current background" : "a light or dark page"}. Try a{" "}
                  <span className="font-mono uppercase">{tileSuggestion}</span> logo background.
                </span>
                <Button type="button" size="sm" variant="outline" onClick={() => onApplyLogoBackground(tileSuggestion)}>
                  Use background
                </Button>
              </div>
            ) : null}
          </>
        )}
      </div>
    </SettingsSection>
  );
}

function SuggestionRow({
  suggestion,
  applied,
  onApply,
}: {
  suggestion: PaletteSuggestion;
  applied: boolean;
  onApply: () => void;
}) {
  const vars = brandCssVars(suggestion.primary, suggestion.accent);
  const worst = Math.min(suggestion.checks.primaryText, suggestion.checks.accentText, suggestion.checks.accentOnPrimary);
  return (
    <li
      className={cn("flex flex-col gap-2 rounded-md border p-2", applied && "border-ring")}
      data-testid="color-suggestion"
    >
      <div
        className="flex h-12 items-center gap-2 rounded-sm px-2"
        style={{ backgroundColor: vars?.["--sidebar"], color: vars?.["--sidebar-foreground"] }}
        aria-hidden="true"
      >
        <span
          className="font-mono text-[10px] tracking-[0.16em] uppercase"
          style={{ color: vars?.["--sidebar-primary"] }}
        >
          Brand
        </span>
        <span
          className="ml-auto rounded-sm px-2 py-0.5 text-[11px] font-medium"
          style={{ backgroundColor: vars?.["--sidebar-primary"], color: vars?.["--sidebar-primary-foreground"] }}
        >
          Accent
        </span>
      </div>
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{suggestion.label}</p>
          <p className="font-mono text-xs text-muted-foreground uppercase">
            {suggestion.primary} · {suggestion.accent}
          </p>
        </div>
        {suggestion.aa ? (
          <span
            title={`Text contrast at least ${worst.toFixed(1)}:1 in light and dark mode`}
            data-testid="aa-badge"
          >
            <ToneBadge tone="good">AA</ToneBadge>
          </span>
        ) : null}
        <Button
          type="button"
          size="sm"
          variant={applied ? "secondary" : "outline"}
          aria-label={`Apply ${suggestion.label}`}
          aria-pressed={applied}
          onClick={onApply}
        >
          {applied ? <Check aria-hidden="true" /> : null}
          {applied ? "Applied" : "Apply"}
        </Button>
      </div>
    </li>
  );
}
