import { api } from "@itam/convex/api";
import { useMyAccess } from "~/components/access-gate";
import { readConvexError } from "@itam/shared";
import { createFileRoute } from "@tanstack/react-router";
import { useMutation } from "convex/react";
import { useState } from "react";
import { toast } from "sonner";
import { accentSuggestions, parseHexColor, toHex } from "~/lib/brand-theme";
import { CompanyLogo } from "~/components/company-logo";
import { FaviconSettings } from "~/components/favicon-settings";
import { ACCENT_PRESETS, BrandPreview, ColorField, PRIMARY_PRESETS } from "~/components/brand-color-fields";
import { PageSkeleton } from "~/components/loading";
import { LogoColorSuggestions } from "~/components/logo-color-suggestions";
import { cn } from "~/lib/utils";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "~/components/ui/alert-dialog";
import { Button } from "~/components/ui/button";
import { Field, FieldError, FieldGroup, FieldLabel } from "~/components/ui/field";
import { FilePicker } from "~/components/file-picker";
import { compressImage } from "~/lib/image-compress";
import { Input } from "~/components/ui/input";
import { Page } from "~/components/page-kit";
import { SettingsActions, SettingsSection } from "~/components/settings-section";

export const Route = createFileRoute("/_app/admin/branding")({
  head: () => ({ meta: [{ title: "Branding · Nidus" }] }),
  component: BrandingPage,
});

function BrandingPage() {
  const access = useMyAccess();
  if (access === undefined) {
    return (
      <Page narrow>
        <PageSkeleton variant="settings" label="Loading branding…" />
      </Page>
    );
  }
  if (!access?.company || !access.permissions.includes("admin.access")) {
    return (
      <Alert>
        <AlertTitle>Administration is closed</AlertTitle>
        <AlertDescription>Branding requires the Admin role.</AlertDescription>
      </Alert>
    );
  }
  return (
    <Page narrow>
      <BrandingForm
        key={`${access.company.name}:${access.company.brandName}:${access.company.primaryColor}:${access.company.accentColor}:${access.company.logoBackgroundColor ?? ""}`}
        name={access.company.name}
        brandName={access.company.brandName}
        primaryColor={access.company.primaryColor}
        accentColor={access.company.accentColor}
        logoUrl={access.company.logoUrl}
        logoBackgroundColor={access.company.logoBackgroundColor ?? null}
        favicon={{
          faviconUrl: access.company.faviconUrl ?? null,
          faviconBackgroundColor: access.company.faviconBackgroundColor ?? null,
          faviconUseLogo: access.company.faviconUseLogo ?? true,
        }}
      />
    </Page>
  );
}

function BrandingForm({
  name,
  brandName,
  primaryColor,
  accentColor,
  logoUrl,
  logoBackgroundColor,
  favicon,
}: {
  name: string;
  brandName: string;
  primaryColor: string;
  accentColor: string;
  logoUrl: string | null;
  logoBackgroundColor: string | null;
  favicon: { faviconUrl: string | null; faviconBackgroundColor: string | null; faviconUseLogo: boolean };
}) {
  const update = useMutation(api.tenants.updateBranding);
  const uploadUrl = useMutation(api.tenants.generateLogoUploadUrl);
  const setLogo = useMutation(api.tenants.setLogo);
  const removeLogo = useMutation(api.tenants.removeLogo);
  const saveLogoBackground = useMutation(api.tenants.setLogoBackground);
  const [logoBg, setLogoBg] = useState(logoBackgroundColor ?? "");
  const [draftName, setName] = useState(name);
  const [draftBrand, setBrand] = useState(brandName);
  const [primary, setPrimary] = useState(primaryColor);
  const [accent, setAccent] = useState(accentColor);
  const [savingBranding, setSavingBranding] = useState(false);

  const primaryRgb = parseHexColor(primary);
  const accentRgb = parseHexColor(accent);
  const primaryValid = primaryRgb !== null || primary.trim() === "";
  const accentValid = accentRgb !== null || accent.trim() === "";
  const accentPresets = accentSuggestions(primary) ?? ACCENT_PRESETS;
  const colorsValid = primaryValid && accentValid;
  const logoBgRgb = parseHexColor(logoBg);
  const logoBgTransparent = logoBg.trim() === "";
  const logoBgValid = logoBgTransparent || logoBgRgb !== null;
  const logoBgNormalized = logoBgRgb ? toHex(logoBgRgb) : null;
  const logoBgDirty = (logoBgNormalized ?? null) !== (logoBackgroundColor ?? null);
  const logoBgPresets = Array.from(
    new Set(["#ffffff", "#f4f4f5", "#18181b", "#000000", primaryRgb ? toHex(primaryRgb) : null, accentRgb ? toHex(accentRgb) : null].filter(
      (value): value is string => value !== null,
    )),
  );

  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
      <form
        className="flex flex-col gap-6"
        onSubmit={(event) => {
          event.preventDefault();
          if (savingBranding) return;
          setSavingBranding(true);
          void update({
            name: draftName,
            brandName: draftBrand,
            primaryColor: primaryRgb ? toHex(primaryRgb) : PRIMARY_PRESETS[0],
            accentColor: accentRgb ? toHex(accentRgb) : ACCENT_PRESETS[0],
          })
            .then(() => toast.success("Branding saved"))
            .catch((error: unknown) => toast.error(readConvexError(error, "Could not save branding.")))
            .finally(() => setSavingBranding(false));
        }}
      >
        <SettingsSection card title="Names" description="The brand name is what users see in the sidebar and on sign-in.">
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="company-name">Company name</FieldLabel>
              <Input id="company-name" value={draftName} onChange={(event) => setName(event.target.value)} />
            </Field>
            <Field>
              <FieldLabel htmlFor="brand-name">Brand name</FieldLabel>
              <Input id="brand-name" value={draftBrand} onChange={(event) => setBrand(event.target.value)} />
            </Field>
          </FieldGroup>
        </SettingsSection>

        <SettingsSection card title="Colors" description="Pick a swatch, use the color picker, or type a hex value. The preview updates as you type.">
          <FieldGroup>
            <ColorField
              id="primary"
              label="Primary color"
              help="Sidebar, primary buttons, and badges in this company. Leave empty to reset. Error and status colors stay fixed."
              value={primary}
              valid={primaryValid}
              presets={PRIMARY_PRESETS}
              onChange={setPrimary}
            />
            <ColorField
              id="accent"
              label="Accent color"
              help="Focus rings and the brand mark in the sidebar. Leave empty to reset. Suggestions update to work with your primary color."
              value={accent}
              valid={accentValid}
              presets={accentPresets}
              onChange={setAccent}
            />
          </FieldGroup>
        </SettingsSection>

        <LogoColorSuggestions
          logoUrl={logoUrl}
          logoBackground={logoBgNormalized}
          primary={primary}
          accent={accent}
          onApply={(suggestion) => {
            setPrimary(suggestion.primary);
            setAccent(suggestion.accent);
          }}
          onApplyLogoBackground={setLogoBg}
        />

        <SettingsActions>
          <Button type="submit" disabled={!colorsValid || savingBranding}>
            {savingBranding ? "Saving…" : "Save branding"}
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              setPrimary(PRIMARY_PRESETS[0]);
              setAccent(ACCENT_PRESETS[0]);
            }}
          >
            Reset colors
          </Button>
          {!colorsValid ? (
            <FieldError>Fix the invalid color to save.</FieldError>
          ) : null}
        </SettingsActions>
      </form>

      <div className="flex flex-col gap-6 lg:sticky lg:top-6">
        <BrandPreview
          primary={primary.trim() === "" ? PRIMARY_PRESETS[0] : primary}
          accent={accent.trim() === "" ? ACCENT_PRESETS[0] : accent}
          name={draftName}
          brandName={draftBrand}
          logoUrl={logoUrl}
          logoBackground={logoBgNormalized}
        />
        <SettingsSection card title="Logo" description="Replaces the default mark in the sidebar and on sign-in.">
            {logoUrl ? (
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2" data-testid="logo-preview">
                  <div className="rounded-lg border bg-white p-2" title="On a light page">
                    <CompanyLogo className="size-14" logoUrl={logoUrl} backgroundColor={logoBgNormalized} fallback="" />
                  </div>
                  <div className="rounded-lg border bg-zinc-900 p-2" title="On a dark page">
                    <CompanyLogo className="size-14" logoUrl={logoUrl} backgroundColor={logoBgNormalized} fallback="" />
                  </div>
                </div>
                <AlertDialog>
                  <AlertDialogTrigger asChild>
                    <Button type="button" variant="outline" size="sm">
                      Remove logo
                    </Button>
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>Remove this logo?</AlertDialogTitle>
                      <AlertDialogDescription>
                        The uploaded file is deleted and the default Nidus mark is used in the sidebar and on
                        sign-in. You can upload a new logo at any time.
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>Cancel</AlertDialogCancel>
                      <AlertDialogAction
                        variant="destructive"
                        onClick={() => {
                          void removeLogo({})
                            .then(() => toast.success("Logo removed"))
                            .catch((error: unknown) =>
                              toast.error(readConvexError(error, "Could not remove the logo.")),
                            );
                        }}
                      >
                        Remove logo
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">No logo yet. The default Nidus mark is used.</p>
            )}
            <Field>
              <FieldLabel htmlFor="logo-background">Logo background</FieldLabel>
              <div className="flex items-center gap-2">
                <label
                  className="relative size-10 shrink-0 cursor-pointer overflow-hidden rounded-md border shadow-xs pointer-coarse:size-11"
                  style={
                    logoBgNormalized
                      ? { backgroundColor: logoBgNormalized }
                      : {
                          backgroundImage:
                            "linear-gradient(45deg, #d4d4d8 25%, transparent 25%, transparent 75%, #d4d4d8 75%), linear-gradient(45deg, #d4d4d8 25%, transparent 25%, transparent 75%, #d4d4d8 75%)",
                          backgroundSize: "10px 10px",
                          backgroundPosition: "0 0, 5px 5px",
                        }
                  }
                  title="Pick logo background"
                >
                  <span className="sr-only">Pick logo background</span>
                  <input
                    type="color"
                    aria-label="Pick logo background"
                    className="absolute inset-0 cursor-pointer opacity-0"
                    value={logoBgNormalized ?? "#ffffff"}
                    onChange={(event) => setLogoBg(event.target.value)}
                  />
                </label>
                <Input
                  id="logo-background"
                  value={logoBg}
                  placeholder="Transparent"
                  onChange={(event) => setLogoBg(event.target.value)}
                  className="font-mono uppercase placeholder:normal-case"
                  aria-invalid={!logoBgValid}
                  spellCheck={false}
                />
              </div>
              <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Logo background presets">
                <Button
                  type="button"
                  variant={logoBgTransparent ? "secondary" : "outline"}
                  size="sm"
                  aria-pressed={logoBgTransparent}
                  onClick={() => setLogoBg("")}
                >
                  Transparent
                </Button>
                {logoBgPresets.map((preset) => {
                  const selected = logoBgNormalized === preset;
                  return (
                    <button
                      key={preset}
                      type="button"
                      title={preset}
                      aria-label={`Logo background ${preset}`}
                      aria-pressed={selected}
                      onClick={() => setLogoBg(preset)}
                      className={cn(
                        "size-6 rounded-md border transition-transform hover:scale-110 pointer-coarse:size-11",
                        selected && "ring-2 ring-ring ring-offset-2 ring-offset-background",
                      )}
                      style={{ backgroundColor: preset }}
                    />
                  );
                })}
              </div>
              {logoBgValid ? (
                <p className="text-xs text-muted-foreground">
                  Fills the rounded tile behind the logo in the sidebar and on sign-in. Transparent keeps the logo as
                  uploaded.
                </p>
              ) : (
                <FieldError>Use a hex color like #ffffff, or Transparent.</FieldError>
              )}
              <SettingsActions>
                <Button
                  type="button"
                  size="sm"
                  disabled={!logoBgValid || !logoBgDirty}
                  onClick={() => {
                    void saveLogoBackground({ color: logoBgNormalized })
                      .then(() => toast.success(logoBgNormalized ? "Logo background saved" : "Logo background cleared"))
                      .catch((error: unknown) =>
                        toast.error(readConvexError(error, "Could not save the logo background.")),
                      );
                  }}
                >
                  Save logo background
                </Button>
              </SettingsActions>
            </Field>
            <Field>
              <FieldLabel htmlFor="logo">Upload logo</FieldLabel>
              <FilePicker
                id="logo"
                accept="image/*"
                buttonLabel="Choose logo image"
                hint="Any image file. Uploads as soon as you choose it."
                onFile={(file) => {
                  void uploadUrl({})
                    .then(async (url) => {
                      const logo = await compressImage(file, "logo");
                      const response = await fetch(url, {
                        method: "POST",
                        headers: { "Content-Type": logo.type || "application/octet-stream" },
                        body: logo,
                      });
                      const body = (await response.json()) as { storageId: string };
                      await setLogo({ storageId: body.storageId as never });
                      toast.success("Logo updated");
                    })
                    .catch((error: unknown) => toast.error(readConvexError(error, "Logo upload failed.")));
                }}
              />
            </Field>
        </SettingsSection>
        <FaviconSettings
          key={`${favicon.faviconUrl ?? ""}:${favicon.faviconBackgroundColor ?? ""}:${favicon.faviconUseLogo}`}
          brandName={brandName}
          logoUrl={logoUrl}
          {...favicon}
        />
      </div>
    </div>
  );
}

