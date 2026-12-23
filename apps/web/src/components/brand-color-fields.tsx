import type { CSSProperties } from "react";
import { brandCssVars, darkTintCssVars, parseHexColor, toHex } from "~/lib/brand-theme";
import { CompanyLogo } from "~/components/company-logo";
import { cn } from "~/lib/utils";
import { Button } from "~/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "~/components/ui/card";
import { Field, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";

/** Color picker, presets, and the light + dark preview shared by admin Branding and the personal Appearance dialog. */
export const PRIMARY_PRESETS = [
  "#18181b",
  "#143531",
  "#1d3557",
  "#334155",
  "#1e4d2b",
  "#5b2333",
  "#4a3220",
  "#0f4c4c",
] as const;

export const ACCENT_PRESETS = [
  "#f59e0b",
  "#1f8a7b",
  "#2a9d8f",
  "#0e7490",
  "#1d6fb8",
  "#4d7c0f",
  "#c2410c",
  "#be3455",
] as const;


export function ColorField({
  id,
  label,
  help,
  value,
  valid,
  presets,
  onChange,
}: {
  id: string;
  label: string;
  help: string;
  value: string;
  valid: boolean;
  presets: readonly string[];
  onChange: (value: string) => void;
}) {
  const rgb = parseHexColor(value);
  const normalized = rgb ? toHex(rgb) : null;
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <div className="flex items-center gap-2">
        <label
          className="relative size-10 shrink-0 cursor-pointer overflow-hidden rounded-md border shadow-xs pointer-coarse:size-11"
          style={{ backgroundColor: normalized ?? "transparent" }}
          title={`Pick ${label.toLowerCase()}`}
        >
          <span className="sr-only">Pick {label.toLowerCase()}</span>
          <input
            type="color"
            aria-label={`Pick ${label.toLowerCase()}`}
            className="absolute inset-0 cursor-pointer opacity-0"
            value={normalized ?? "#18181b"}
            onChange={(event) => onChange(event.target.value)}
          />
        </label>
        <Input
          id={id}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          className="font-mono uppercase"
          aria-invalid={!valid}
          spellCheck={false}
        />
      </div>
      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={`${label} presets`}>
        {presets.map((preset) => {
          const selected = normalized === preset;
          return (
            <button
              key={preset}
              type="button"
              title={preset}
              aria-label={`${label} ${preset}`}
              aria-pressed={selected}
              onClick={() => onChange(preset)}
              className={cn(
                "size-6 rounded-md border transition-transform hover:scale-110 pointer-coarse:size-11",
                selected && "ring-2 ring-ring ring-offset-2 ring-offset-background",
              )}
              style={{ backgroundColor: preset }}
            />
          );
        })}
      </div>
      {valid ? (
        <p className="text-xs text-muted-foreground">{help}</p>
      ) : (
        <p className="text-xs text-destructive">Use a hex color like #18181b.</p>
      )}
    </Field>
  );
}

export function BrandPreview({
  primary,
  accent,
  name,
  brandName,
  logoUrl,
  logoBackground,
}: {
  primary: string;
  accent: string;
  name: string;
  brandName: string;
  logoUrl: string | null;
  logoBackground: string | null;
}) {
  const brand = brandCssVars(primary, accent);
  const tint = darkTintCssVars(accent);
  if (!brand) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Preview</CardTitle>
          <CardDescription>Enter hex colors like #18181b to preview contrast.</CardDescription>
        </CardHeader>
      </Card>
    );
  }
  return (
    <Card className="brand-tint" style={brand as CSSProperties}>
      <CardHeader>
        <CardTitle>Preview</CardTitle>
        <CardDescription>
          {brandName || "Brand"} on {name || "this company"}. Text on the brand color is adjusted when the saved hex
          would miss WCAG AA.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <div className="flex items-center gap-3 rounded-md bg-sidebar px-3 py-3 text-sidebar-foreground">
          {logoUrl ? (
            <CompanyLogo className="size-8" logoUrl={logoUrl} backgroundColor={logoBackground} fallback="" />
          ) : null}
          <span className="font-mono text-xs tracking-[0.16em] text-sidebar-primary uppercase">
            {brandName || "Nidus"}
          </span>
          <span className="text-sm">{name || "Company"}</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" className="w-fit">
            Primary action
          </Button>
          <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
            <span className="size-3.5 rounded-sm border bg-[var(--primary)]" aria-hidden="true" />
            {primary.toUpperCase()}
          </span>
          <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
            <span className="size-3.5 rounded-sm border bg-[var(--sidebar-primary)]" aria-hidden="true" />
            {accent.toUpperCase()}
          </span>
        </div>
        <div className="dark" data-testid="dark-preview">
          <div
            className="brand-tint flex flex-col gap-2 rounded-md border bg-background p-3 text-foreground"
            style={{ ...tint, ...brand } as CSSProperties}
          >
            <p className="text-xs font-medium text-muted-foreground">Dark mode, tinted toward the accent</p>
            <div className="rounded-md border bg-card p-3 text-card-foreground">
              <p className="text-sm font-medium">Card</p>
              <p className="text-xs text-muted-foreground">Muted text on a card</p>
            </div>
            <div className="flex items-center gap-2">
              <span className="rounded-md bg-muted px-2 py-1 text-xs text-muted-foreground">Muted</span>
              <span className="rounded-md bg-accent px-2 py-1 text-xs text-accent-foreground">Hover</span>
              <Button type="button" size="sm" className="ml-auto">
                Action
              </Button>
            </div>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
