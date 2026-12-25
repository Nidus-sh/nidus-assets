import { api } from "@itam/convex/api";
import { checkFaviconFile, FAVICON_RECOMMENDED_MIN_PX, readConvexError } from "@itam/shared";
import { useMutation } from "convex/react";
import { useState } from "react";
import { toast } from "sonner";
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
import { Field, FieldError, FieldLabel } from "~/components/ui/field";
import { FilePicker } from "~/components/file-picker";
import { Input } from "~/components/ui/input";
import { Switch } from "~/components/ui/switch";
import { parseHexColor, toHex } from "~/lib/brand-theme";
import { DEFAULT_FAVICON_PATH, FAVICON_TILE, faviconSource } from "~/lib/favicon";
import { cn } from "~/lib/utils";
import { SettingsActions, SettingsSection } from "~/components/settings-section";

/** Reads a raster file's pixel size in the browser; null for SVG or unreadable files. */
async function imageSize(file: File): Promise<{ width: number; height: number } | null> {
  if (file.type === "image/svg+xml" || file.name.toLowerCase().endsWith(".svg")) {
    return null;
  }
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return { width: image.naturalWidth, height: image.naturalHeight };
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * A tab icon as browsers will show it: the image on its own, or inset in a
 * rounded tile when a background color is set (matches the server's SVG tile).
 */
export function FaviconImage({
  src,
  background,
  size,
  className,
}: {
  src: string;
  background: string | null;
  size: number;
  className?: string;
}) {
  return (
    <span
      className={cn("inline-flex shrink-0 items-center justify-center overflow-hidden", className)}
      style={{
        width: size,
        height: size,
        ...(background
          ? { backgroundColor: background, borderRadius: size * FAVICON_TILE.radius, padding: size * FAVICON_TILE.padding }
          : {}),
      }}
      data-favicon-preview={size}
    >
      <img src={src} alt="" className="size-full object-contain" draggable={false} />
    </span>
  );
}

function TabPreview({
  src,
  background,
  title,
  dark,
}: {
  src: string;
  background: string | null;
  title: string;
  dark: boolean;
}) {
  return (
    <div
      className={cn("overflow-hidden rounded-lg border", dark ? "border-zinc-700 bg-zinc-900" : "bg-zinc-200")}
      title={dark ? "Dark browser" : "Light browser"}
    >
      <div className="flex items-end gap-1 px-2 pt-2">
        <div
          className={cn(
            "flex h-8 min-w-0 max-w-[13rem] flex-1 items-center gap-2 rounded-t-lg px-3 text-xs",
            dark ? "bg-zinc-800 text-zinc-100" : "bg-white text-zinc-900",
          )}
        >
          <FaviconImage src={src} background={background} size={16} />
          <span className="truncate">{title}</span>
          <span className={cn("ml-auto text-[10px]", dark ? "text-zinc-400" : "text-zinc-500")} aria-hidden="true">
            ✕
          </span>
        </div>
        <div className={cn("flex h-7 items-center gap-2 px-2 text-xs", dark ? "text-zinc-400" : "text-zinc-600")}>
          <img src={DEFAULT_FAVICON_PATH} alt="" className="size-4 opacity-70" />
          <span className="hidden sm:inline">Other tab</span>
        </div>
      </div>
      <div className={cn("h-3", dark ? "bg-zinc-800" : "bg-white")} />
    </div>
  );
}

export function FaviconSettings({
  brandName,
  logoUrl,
  faviconUrl,
  faviconBackgroundColor,
  faviconUseLogo,
}: {
  brandName: string;
  logoUrl: string | null;
  faviconUrl: string | null;
  faviconBackgroundColor: string | null;
  faviconUseLogo: boolean;
}) {
  const uploadUrl = useMutation(api.tenants.generateLogoUploadUrl);
  const setFavicon = useMutation(api.tenants.setFavicon);
  const removeFavicon = useMutation(api.tenants.removeFavicon);
  const saveOptions = useMutation(api.tenants.setFaviconOptions);
  const [background, setBackground] = useState(faviconBackgroundColor ?? "");
  const [useLogo, setUseLogo] = useState(faviconUseLogo);
  const [uploading, setUploading] = useState(false);
  const [sizeNote, setSizeNote] = useState<string | null>(null);

  const rgb = parseHexColor(background);
  const transparent = background.trim() === "";
  const valid = transparent || rgb !== null;
  const normalized = rgb ? toHex(rgb) : null;
  const dirty = normalized !== (faviconBackgroundColor ?? null) || useLogo !== faviconUseLogo;
  const custom = faviconSource({ faviconUrl, logoUrl, faviconUseLogo: useLogo });
  const src = custom ?? DEFAULT_FAVICON_PATH;
  const tile = custom ? normalized : null;
  const sourceLabel = faviconUrl
    ? "Your uploaded favicon"
    : custom
      ? "Your logo (no favicon uploaded)"
      : "The default Nidus icon";
  const presets = ["#ffffff", "#f4f4f5", "#18181b", "#000000"];

  async function upload(file: File) {
    const check = checkFaviconFile({ contentType: file.type, size: file.size, name: file.name });
    if (!check.ok) {
      toast.error(check.message);
      return;
    }
    const dimensions = await imageSize(file);
    setSizeNote(
      dimensions && (dimensions.width < FAVICON_RECOMMENDED_MIN_PX || dimensions.width !== dimensions.height)
        ? `This image is ${dimensions.width}×${dimensions.height}. A square image of at least ${FAVICON_RECOMMENDED_MIN_PX}×${FAVICON_RECOMMENDED_MIN_PX} looks sharpest.`
        : null,
    );
    setUploading(true);
    try {
      const url = await uploadUrl({});
      const response = await fetch(url, { method: "POST", headers: { "Content-Type": check.contentType }, body: file });
      if (!response.ok) {
        throw new Error("Favicon upload failed.");
      }
      const body = (await response.json()) as { storageId: string };
      const result = await setFavicon({ storageId: body.storageId as never });
      if (result.ok) {
        toast.success("Favicon updated");
      } else {
        toast.error(result.message);
      }
    } catch (error: unknown) {
      toast.error(readConvexError(error, "Favicon upload failed."));
    } finally {
      setUploading(false);
    }
  }

  return (
    <SettingsSection
      card
      data-testid="favicon-settings"
      title="Favicon"
      description="The small icon in browser tabs and bookmarks on your company address."
    >
      <div className="flex flex-col gap-2" data-testid="favicon-preview">
          <TabPreview src={src} background={tile} title={brandName || "Nidus"} dark={false} />
          <TabPreview src={src} background={tile} title={brandName || "Nidus"} dark />
          <div className="flex items-center gap-3 text-xs text-muted-foreground">
            <span className="flex items-center gap-2 rounded-md border bg-white p-1.5" title="16 and 32 px on light">
              <FaviconImage src={src} background={tile} size={16} />
              <FaviconImage src={src} background={tile} size={32} />
            </span>
            <span className="flex items-center gap-2 rounded-md border bg-zinc-900 p-1.5" title="16 and 32 px on dark">
              <FaviconImage src={src} background={tile} size={16} />
              <FaviconImage src={src} background={tile} size={32} />
            </span>
            <span>
              Showing: <span className="font-medium text-foreground">{sourceLabel}</span>
            </span>
          </div>
        </div>

        <Field>
          <FieldLabel htmlFor="favicon">Upload favicon</FieldLabel>
          <div className="flex items-center gap-2">
            <FilePicker
              id="favicon"
              className="flex-1"
              accept=".png,.svg,.ico,image/png,image/svg+xml,image/x-icon,image/vnd.microsoft.icon"
              buttonLabel="Choose favicon image"
              hint={uploading ? "Uploading…" : "Uploads as soon as you choose it."}
              disabled={uploading}
              onFile={(file) => void upload(file)}
            />
            {faviconUrl ? (
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button type="button" variant="outline" size="sm">
                    Remove
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Remove this favicon?</AlertDialogTitle>
                    <AlertDialogDescription>
                      The uploaded file is deleted. Tabs then show your logo, if that option is on, or the default
                      Nidus icon.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Cancel</AlertDialogCancel>
                    <AlertDialogAction
                      variant="destructive"
                      onClick={() => {
                        void removeFavicon({})
                          .then(() => toast.success("Favicon removed"))
                          .catch((error: unknown) => toast.error(readConvexError(error, "Could not remove the favicon.")));
                      }}
                    >
                      Remove favicon
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            ) : null}
          </div>
          <p className="text-xs text-muted-foreground">
            PNG, SVG, or ICO up to 256 KB. Use a square image, at least {FAVICON_RECOMMENDED_MIN_PX}×
            {FAVICON_RECOMMENDED_MIN_PX}, with a simple shape that still reads at 16 px.
          </p>
          {sizeNote ? <p className="text-xs text-amber-700 dark:text-amber-400">{sizeNote}</p> : null}
        </Field>

        <div className="flex items-start justify-between gap-3">
          <div className="flex flex-col gap-0.5">
            <FieldLabel htmlFor="favicon-use-logo">Use the logo when there is no favicon</FieldLabel>
            <p className="text-xs text-muted-foreground">Turn off to show the default Nidus icon instead.</p>
          </div>
          <Switch id="favicon-use-logo" checked={useLogo} onCheckedChange={setUseLogo} />
        </div>

        <Field>
          <FieldLabel htmlFor="favicon-background">Favicon background</FieldLabel>
          <div className="flex items-center gap-2">
            <label
              className="relative size-10 shrink-0 cursor-pointer overflow-hidden rounded-md border shadow-xs pointer-coarse:size-11"
              style={
                normalized
                  ? { backgroundColor: normalized }
                  : {
                      backgroundImage:
                        "linear-gradient(45deg,#d4d4d8 25%,transparent 25%),linear-gradient(-45deg,#d4d4d8 25%,transparent 25%),linear-gradient(45deg,transparent 75%,#d4d4d8 75%),linear-gradient(-45deg,transparent 75%,#d4d4d8 75%)",
                      backgroundSize: "10px 10px",
                      backgroundPosition: "0 0, 0 5px, 5px -5px, -5px 0px",
                    }
              }
              title="Pick favicon background"
            >
              <span className="sr-only">Pick favicon background</span>
              <input
                type="color"
                aria-label="Pick favicon background"
                className="absolute inset-0 cursor-pointer opacity-0"
                value={normalized ?? "#ffffff"}
                onChange={(event) => setBackground(event.target.value)}
              />
            </label>
            <Input
              id="favicon-background"
              value={background}
              placeholder="Transparent"
              onChange={(event) => setBackground(event.target.value)}
              className="font-mono uppercase placeholder:normal-case"
              aria-invalid={!valid}
              spellCheck={false}
            />
          </div>
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Favicon background presets">
            <Button
              type="button"
              variant={transparent ? "secondary" : "outline"}
              size="sm"
              aria-pressed={transparent}
              onClick={() => setBackground("")}
            >
              Transparent
            </Button>
            {presets.map((preset) => (
              <button
                key={preset}
                type="button"
                title={preset}
                aria-label={`Favicon background ${preset}`}
                aria-pressed={normalized === preset}
                onClick={() => setBackground(preset)}
                className={cn(
                  "size-6 rounded-md border transition-transform hover:scale-110 pointer-coarse:size-11",
                  normalized === preset && "ring-2 ring-ring ring-offset-2 ring-offset-background",
                )}
                style={{ backgroundColor: preset }}
              />
            ))}
          </div>
          {valid ? (
            <p className="text-xs text-muted-foreground">
              Puts the icon on a rounded tile with a little padding, so a transparent icon stays visible on dark and
              light tabs.
            </p>
          ) : (
            <FieldError>Use a hex color like #ffffff, or Transparent.</FieldError>
          )}
        </Field>
        <SettingsActions>
          <Button
            type="button"
            size="sm"
            disabled={!valid || !dirty}
            onClick={() => {
              void saveOptions({ backgroundColor: normalized, useLogo })
                .then(() => toast.success("Favicon settings saved"))
                .catch((error: unknown) => toast.error(readConvexError(error, "Could not save the favicon settings.")));
            }}
          >
            Save favicon settings
          </Button>
        </SettingsActions>
    </SettingsSection>
  );
}
