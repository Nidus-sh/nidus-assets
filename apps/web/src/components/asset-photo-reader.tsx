import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  ASSET_STATUS_LABELS,
  countAssetPhotoReviewFlags,
  mergePhotoReadIntoAssetDraft,
  normalizeSerial,
  readConvexError,
  type AssetPhotoDraft,
  type AssetPhotoDraftField,
  type AssetPhotoExtraction,
  type AssetPhotoField,
  type AssetSerialDraft,
  type AssetStatus,
} from "@itam/shared";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import {
  AlertTriangle,
  Camera,
  Check,
  CheckCircle2,
  ExternalLink,
  RotateCw,
  Sparkles,
  Upload,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { CheckField } from "~/components/check-field";
import { OptionSelect } from "~/components/option-select";
import { SettingsSection } from "~/components/settings-section";
import { ToneBadge } from "~/components/status-badges";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import {
  applyPhotoSerialSelection,
  assetPhotoFileError,
  assetPhotoReaderLabel,
  postAssetPhoto,
  prepareAssetPhotoForRead,
  type SerialDuplicateGroup,
} from "~/lib/asset-photo";
import { cameraErrorMessage } from "~/lib/barcode-scanner";
import { preferredCamera, saveCamera, savedCamera, type CameraOption } from "~/lib/camera-choice";
import { ImageDecodeError, PHOTO_ACCEPT } from "~/lib/image-compress";
import { cn } from "~/lib/utils";

type CategoryOption = { id: string; name: string };

export type AssetPhotoReaderProps = {
  locationId: string;
  categories: readonly CategoryOption[];
  draft: AssetPhotoDraft;
  touched: ReadonlySet<AssetPhotoDraftField>;
  extractionId: Id<"assetPhotoExtractions"> | null;
  attachPhoto: boolean;
  onAttachPhotoChange: (next: boolean) => void;
  onExtractionChange: (id: Id<"assetPhotoExtractions"> | null) => void;
  onAutoApply: (next: AssetPhotoDraft, appliedFields: AssetPhotoDraftField[]) => void;
  onApplyMake: (value: string, uncertain: boolean) => void;
  onApplyModel: (value: string, uncertain: boolean) => void;
  onApplyCategory: (categoryId: string, uncertain: boolean) => void;
  onApplySerials: (serials: AssetSerialDraft[], uncertain: boolean) => void;
};

function fieldBadge(status: AssetPhotoField<string>["status"]) {
  if (status === "clear") return <ToneBadge tone="good">Clear</ToneBadge>;
  if (status === "uncertain") return <ToneBadge tone="warn">Uncertain — verify</ToneBadge>;
  return <ToneBadge tone="muted">Not found</ToneBadge>;
}

/**
 * Equipment & label photo capture (live webcam/phone camera or file upload)
 * and AI suggestion review panel embedded inside the New Asset form (#216).
 */
export function AssetPhotoReader({
  locationId,
  categories,
  draft,
  touched,
  extractionId,
  attachPhoto,
  onAttachPhotoChange,
  onExtractionChange,
  onAutoApply,
  onApplyMake,
  onApplyModel,
  onApplyCategory,
  onApplySerials,
}: AssetPhotoReaderProps) {
  const status = useQuery(api.assetPhotoImport.status, locationId ? { locationId: locationId as Id<"locations"> } : {});
  const extractionData = useQuery(api.assetPhotoImport.get, extractionId ? { extractionId } : "skip");
  const generateUploadUrl = useMutation(api.assetPhotoImport.generateUploadUrl);
  const startRead = useMutation(api.assetPhotoImport.start);
  const retryRead = useMutation(api.assetPhotoImport.retry);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const appliedStampRef = useRef<string | null>(null);
  const draftRef = useRef(draft);
  const touchedRef = useRef(touched);
  draftRef.current = draft;
  touchedRef.current = touched;

  const [uploading, setUploading] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [autoAppliedNote, setAutoAppliedNote] = useState<string | null>(null);
  const [selectedSerials, setSelectedSerials] = useState<string[]>([]);
  const [primarySerial, setPrimarySerial] = useState<string | null>(null);

  const extraction = extractionData?.extraction ?? null;
  const result = extraction?.result ?? null;
  const matchedCategoryId = extractionData?.matchedCategoryId ?? null;
  const duplicateMatches: SerialDuplicateGroup[] = useMemo(
    () =>
      (extractionData?.duplicateMatches ?? []).map((group) => ({
        serialRaw: group.serialRaw,
        serialNormalized: group.serialNormalized,
        assets: group.assets.map((asset) => ({
          ...asset,
          assetId: String(asset.assetId),
        })),
      })),
    [extractionData?.duplicateMatches],
  );

  const duplicateByNormalized = useMemo(() => {
    const map = new Map<string, SerialDuplicateGroup>();
    for (const group of duplicateMatches) map.set(group.serialNormalized, group);
    return map;
  }, [duplicateMatches]);

  // Initialize multi-serial selection + non-destructively apply clear suggestions once per completed read.
  useEffect(() => {
    if (!extraction || extraction.status !== "ready" || !result) return;
    const stamp = `${extraction.id}:${extraction.updatedAt}`;
    if (appliedStampRef.current === stamp) return;
    appliedStampRef.current = stamp;

    const duplicateSet = new Set(duplicateMatches.map((group) => group.serialNormalized));
    const nonDuplicateSerials = result.serials.filter((item) => !duplicateSet.has(item.normalized));
    const initialSelection =
      result.serials.length === 1
        ? [result.serials[0]!.value]
        : (nonDuplicateSerials.length > 0 ? nonDuplicateSerials : result.serials).map((item) => item.value);
    setSelectedSerials(initialSelection);
    setPrimarySerial(initialSelection[0] ?? null);

    const merged = mergePhotoReadIntoAssetDraft({
      current: draftRef.current,
      touched: touchedRef.current,
      result,
      matchedCategoryId: matchedCategoryId ? String(matchedCategoryId) : null,
      duplicateNormalizedSerials: duplicateSet,
    });
    if (merged.appliedFields.length > 0) {
      onAutoApply(merged.next, merged.appliedFields);
      const labels: Record<AssetPhotoDraftField, string> = {
        name: "name",
        make: "make",
        model: "model",
        categoryId: "category",
        serials: "serial",
      };
      setAutoAppliedNote(
        `Pre-filled clear suggestions for ${merged.appliedFields.map((field) => labels[field]).join(", ")}. Review uncertain or duplicate fields below before saving.`,
      );
    } else {
      setAutoAppliedNote(null);
    }
  }, [extraction, result, matchedCategoryId, duplicateMatches, onAutoApply]);

  const needsLocationFirst = Boolean(status?.scopedLocationRequired && !locationId);
  const canCapture = Boolean(status?.enabled && !needsLocationFirst && !uploading);

  async function processPhotoFile(file: File) {
    const problem = assetPhotoFileError(file);
    if (problem) {
      setUploadError(problem);
      toast.error(problem);
      return;
    }
    if (needsLocationFirst) {
      const msg = "Choose a location below before taking or uploading an equipment photo for AI reading.";
      setUploadError(msg);
      toast.error(msg);
      return;
    }
    setUploadError(null);
    setAutoAppliedNote(null);
    setUploading(true);
    try {
      const ready = await prepareAssetPhotoForRead(file);
      const { uploadUrl } = await generateUploadUrl(
        locationId ? { locationId: locationId as Id<"locations"> } : {},
      );
      const storageId = await postAssetPhoto(ready, uploadUrl);
      const started = await startRead({
        storageId,
        fileName: ready.name,
        contentType: ready.type,
        ...(locationId ? { locationId: locationId as Id<"locations"> } : {}),
      });
      appliedStampRef.current = null;
      onExtractionChange(started.extractionId);
    } catch (error) {
      const msg =
        error instanceof ImageDecodeError
          ? error.message
          : readConvexError(error, "Could not upload and read the equipment photo.");
      setUploadError(msg);
      toast.error(msg);
    } finally {
      setUploading(false);
    }
  }

  async function handleRetry() {
    if (!extraction) return;
    setRetrying(true);
    setUploadError(null);
    try {
      appliedStampRef.current = null;
      await retryRead({ extractionId: extraction.id });
    } catch (error) {
      const msg = readConvexError(error, "Could not restart photo reading.");
      setUploadError(msg);
      toast.error(msg);
    } finally {
      setRetrying(false);
    }
  }

  const matchedCategoryName = matchedCategoryId
    ? categories.find((cat) => cat.id === String(matchedCategoryId))?.name ?? null
    : null;
  const reviewFlagCount = result ? countAssetPhotoReviewFlags(result) : 0;

  return (
    <SettingsSection
      title="Read from equipment or label photo (AI)"
      description={
        status?.readBy
          ? `Photograph a device or upload a label image to suggest make, model, category, and serials with ${assetPhotoReaderLabel(status.readBy)}.`
          : "Photograph a device or upload a label image to suggest make, model, category, and serial numbers before saving."
      }
    >
      <div className="flex min-w-0 flex-col gap-4 rounded-xl border bg-card p-5">
        {status && !status.enabled ? (
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
            <span>{status.disabledReason ?? "Equipment photo reading is off."}</span>
            {!status.aiConfigured ? (
              <Link to="/admin/ai" className="text-foreground underline underline-offset-4">
                AI settings
              </Link>
            ) : null}
          </div>
        ) : (
          <>
            {needsLocationFirst ? (
              <Alert>
                <AlertTitle>Choose a location first</AlertTitle>
                <AlertDescription>
                  Your access is limited to specific locations. Pick an in-scope location under Identity below before
                  taking or uploading a photo for AI reading.
                </AlertDescription>
              </Alert>
            ) : null}

            <div className="flex flex-wrap items-center gap-2">
              <input
                ref={fileInputRef}
                type="file"
                accept={PHOTO_ACCEPT}
                className="hidden"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (file) void processPhotoFile(file);
                }}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!canCapture}
                onClick={() => setCameraOpen((open) => !open)}
              >
                <Camera />
                {cameraOpen ? "Close camera" : "Take photo"}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!canCapture}
                onClick={() => fileInputRef.current?.click()}
              >
                {uploading ? <Spinner /> : <Upload />}
                {uploading ? "Uploading…" : extraction ? "Upload another photo" : "Upload label photo"}
              </Button>
              {extraction ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={uploading || retrying}
                  onClick={() => {
                    appliedStampRef.current = null;
                    setAutoAppliedNote(null);
                    setUploadError(null);
                    onExtractionChange(null);
                  }}
                >
                  <X />
                  Clear photo
                </Button>
              ) : null}
            </div>

            {cameraOpen ? (
              <PhotoCameraCapture
                disabled={uploading}
                onClose={() => setCameraOpen(false)}
                onCapture={(file) => {
                  setCameraOpen(false);
                  void processPhotoFile(file);
                }}
              />
            ) : null}

            {uploadError ? (
              <Alert variant="destructive">
                <AlertTitle>Photo upload error</AlertTitle>
                <AlertDescription>{uploadError} Your manual edits below are kept.</AlertDescription>
              </Alert>
            ) : null}

            {extraction ? (
              <div className="flex flex-col gap-4 border-t pt-4">
                <div className="flex flex-wrap items-start gap-4">
                  {extraction.fileUrl ? (
                    <img
                      src={extraction.fileUrl}
                      alt="Uploaded equipment or label photo"
                      className="size-24 shrink-0 rounded-md border bg-muted object-cover"
                    />
                  ) : null}
                  <div className="flex min-w-0 flex-1 flex-col gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-sm font-medium">{extraction.fileName}</span>
                      {extraction.readBy ? (
                        <span className="font-mono text-xs text-muted-foreground">
                          {assetPhotoReaderLabel(extraction.readBy)}
                        </span>
                      ) : null}
                    </div>
                    {extraction.hasStoredPhoto ? (
                      <CheckField
                        id="new-asset-attach-photo"
                        label="Attach this photo to the asset when saved"
                        checked={attachPhoto}
                        onCheckedChange={onAttachPhotoChange}
                      />
                    ) : null}
                  </div>
                </div>

                {extraction.status === "reading" ? (
                  <div className="flex items-center gap-2 rounded-lg border bg-muted/40 px-4 py-3 text-sm text-muted-foreground">
                    <Spinner />
                    Reading equipment details and serial numbers… You can keep filling in the fields below.
                  </div>
                ) : null}

                {extraction.status === "failed" ? (
                  <Alert variant="destructive">
                    <AlertTitle>Could not read photo with AI</AlertTitle>
                    <AlertDescription className="flex flex-col gap-3">
                      <span>
                        {extraction.error ?? "The AI provider could not read this photo."} Your manual edits below stay
                        intact, and the uploaded photo can still attach when you save.
                      </span>
                      <div>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={retrying || !status?.enabled}
                          onClick={() => void handleRetry()}
                        >
                          {retrying ? <Spinner /> : <RotateCw />}
                          Try again
                        </Button>
                      </div>
                    </AlertDescription>
                  </Alert>
                ) : null}

                {extraction.status === "ready" && result ? (
                  <PhotoSuggestionsReview
                    result={result}
                    draft={draft}
                    matchedCategoryId={matchedCategoryId ? String(matchedCategoryId) : null}
                    matchedCategoryName={matchedCategoryName}
                    duplicateByNormalized={duplicateByNormalized}
                    selectedSerials={selectedSerials}
                    primarySerial={primarySerial}
                    reviewFlagCount={reviewFlagCount}
                    autoAppliedNote={autoAppliedNote}
                    retrying={retrying}
                    onRetry={() => void handleRetry()}
                    onToggleSerial={(serialValue, checked) => {
                      setSelectedSerials((current) => {
                        const next = checked
                          ? [...current, serialValue]
                          : current.filter((item) => item !== serialValue);
                        if (primarySerial && !next.includes(primarySerial)) {
                          setPrimarySerial(next[0] ?? null);
                        } else if (!primarySerial && next.length > 0) {
                          setPrimarySerial(next[0] ?? null);
                        }
                        return next;
                      });
                    }}
                    onChoosePrimary={(serialValue) => {
                      setPrimarySerial(serialValue);
                      setSelectedSerials((current) =>
                        current.includes(serialValue) ? current : [...current, serialValue],
                      );
                    }}
                    onApplyMake={onApplyMake}
                    onApplyModel={onApplyModel}
                    onApplyCategory={onApplyCategory}
                    onApplySerials={() => {
                      const nextSerials = applyPhotoSerialSelection(selectedSerials, primarySerial);
                      const hasUncertainSelected = result.serials.some(
                        (item) => selectedSerials.includes(item.value) && item.status === "uncertain",
                      );
                      onApplySerials(nextSerials, hasUncertainSelected);
                      toast.success(
                        nextSerials.length === 1
                          ? "Serial copied to the asset form."
                          : `${nextSerials.length} serials copied to the asset form.`,
                      );
                    }}
                  />
                ) : null}
              </div>
            ) : null}
          </>
        )}
      </div>
    </SettingsSection>
  );
}

function PhotoSuggestionsReview({
  result,
  draft,
  matchedCategoryId,
  matchedCategoryName,
  duplicateByNormalized,
  selectedSerials,
  primarySerial,
  reviewFlagCount,
  autoAppliedNote,
  retrying,
  onRetry,
  onToggleSerial,
  onChoosePrimary,
  onApplyMake,
  onApplyModel,
  onApplyCategory,
  onApplySerials,
}: {
  result: AssetPhotoExtraction;
  draft: AssetPhotoDraft;
  matchedCategoryId: string | null;
  matchedCategoryName: string | null;
  duplicateByNormalized: ReadonlyMap<string, SerialDuplicateGroup>;
  selectedSerials: readonly string[];
  primarySerial: string | null;
  reviewFlagCount: number;
  autoAppliedNote: string | null;
  retrying: boolean;
  onRetry: () => void;
  onToggleSerial: (serialValue: string, checked: boolean) => void;
  onChoosePrimary: (serialValue: string) => void;
  onApplyMake: (value: string, uncertain: boolean) => void;
  onApplyModel: (value: string, uncertain: boolean) => void;
  onApplyCategory: (categoryId: string, uncertain: boolean) => void;
  onApplySerials: () => void;
}) {
  const isUnreadable = result.readability === "unreadable";

  return (
    <div className="flex flex-col gap-3">
      {isUnreadable ? (
        <Alert className="border-amber-500/50 bg-amber-500/5">
          <AlertTriangle className="size-4 text-amber-600 dark:text-amber-400" />
          <AlertTitle>Label or equipment photo could not be read</AlertTitle>
          <AlertDescription className="flex flex-col gap-2">
            {result.photoNotes.map((note, idx) => (
              <p key={idx}>{note}</p>
            ))}
            <p className="text-xs text-muted-foreground">
              Take a closer, well-lit photo without glare, retry, or enter the fields manually below.
            </p>
          </AlertDescription>
        </Alert>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/30 px-3 py-2 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            {reviewFlagCount > 0 ? (
              <ToneBadge tone="warn">
                <AlertTriangle className="mr-1 size-3" />
                {reviewFlagCount} {reviewFlagCount === 1 ? "item needs" : "items need"} review
              </ToneBadge>
            ) : (
              <ToneBadge tone="good">
                <CheckCircle2 className="mr-1 size-3" />
                Clear read
              </ToneBadge>
            )}
            {autoAppliedNote ? <span className="text-xs text-muted-foreground">{autoAppliedNote}</span> : null}
          </div>
          <Button type="button" variant="ghost" size="sm" disabled={retrying} onClick={onRetry}>
            {retrying ? <Spinner /> : <RotateCw />}
            Read again
          </Button>
        </div>
      )}

      {!isUnreadable && result.photoNotes.length > 0 ? (
        <ul className="list-disc space-y-1 pl-5 text-xs text-muted-foreground">
          {result.photoNotes.map((note, index) => (
            <li key={index}>{note}</li>
          ))}
        </ul>
      ) : null}

      <div className="grid gap-3 md:grid-cols-3">
        <SuggestedFieldCard
          title="Manufacturer"
          field={result.manufacturer}
          applied={Boolean(result.manufacturer.value && draft.make.trim() === result.manufacturer.value)}
          onApply={
            result.manufacturer.value
              ? () => onApplyMake(result.manufacturer.value!, result.manufacturer.status === "uncertain")
              : undefined
          }
        />
        <SuggestedFieldCard
          title="Model"
          field={result.model}
          missingFallback="No model name found on this photo. Enter it manually if known."
          applied={Boolean(result.model.value && draft.model.trim() === result.model.value)}
          onApply={
            result.model.value
              ? () => onApplyModel(result.model.value!, result.model.status === "uncertain")
              : undefined
          }
        />
        <SuggestedFieldCard
          title="Category"
          field={{
            ...result.categoryName,
            value: matchedCategoryName ?? result.categoryName.value,
          }}
          missingFallback="No matching active asset category found. Choose one below."
          applied={Boolean(matchedCategoryId && draft.categoryId === matchedCategoryId)}
          onApply={
            matchedCategoryId
              ? () => onApplyCategory(matchedCategoryId, result.categoryName.status === "uncertain")
              : undefined
          }
        />
      </div>

      <div className="flex flex-col gap-2 rounded-lg border p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium">Serial numbers found</span>
            {result.serials.length === 0 ? (
              <ToneBadge tone="muted">None found</ToneBadge>
            ) : result.serials.length > 1 ? (
              <ToneBadge tone="warn">{result.serials.length} found — choose primary</ToneBadge>
            ) : (
              <ToneBadge tone={result.serials[0]!.status === "uncertain" ? "warn" : "good"}>
                {result.serials[0]!.status === "uncertain" ? "1 found — verify" : "1 found"}
              </ToneBadge>
            )}
          </div>
          {result.serials.length > 0 ? (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={selectedSerials.length === 0}
              onClick={onApplySerials}
            >
              <Sparkles />
              {selectedSerials.length <= 1 ? "Use selected serial" : `Use ${selectedSerials.length} selected serials`}
            </Button>
          ) : null}
        </div>

        {result.multipleSerialsNote ? (
          <p className="rounded-md border border-amber-500/40 bg-amber-500/5 px-3 py-2 text-xs text-amber-900 dark:text-amber-200">
            {result.multipleSerialsNote}
          </p>
        ) : null}

        {result.serials.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            No readable serial number appeared in this photo. Scan or enter the serial number under Identity below.
          </p>
        ) : (
          <div className="flex flex-col gap-2">
            {result.serials.map((candidate) => {
              const checked = selectedSerials.includes(candidate.value);
              const isPrimary = primarySerial === candidate.value;
              const duplicate = duplicateByNormalized.get(candidate.normalized);
              const formHasIt = draft.serials.some(
                (row) => normalizeSerial(row.serialRaw) === candidate.normalized,
              );
              return (
                <div
                  key={candidate.normalized}
                  className={cn(
                    "flex flex-col gap-2 rounded-md border p-2.5 text-sm",
                    duplicate
                      ? "border-amber-500/60 bg-amber-500/5"
                      : candidate.status === "uncertain"
                        ? "border-amber-500/50 bg-amber-500/5"
                        : "bg-background",
                  )}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <CheckField
                        id={`photo-serial-${candidate.normalized}`}
                        label={candidate.value}
                        checked={checked}
                        onCheckedChange={(next) => onToggleSerial(candidate.value, next)}
                      />
                      {candidate.label ? <ToneBadge tone="neutral">{candidate.label}</ToneBadge> : null}
                      {candidate.status === "uncertain" ? (
                        <ToneBadge tone="warn">Uncertain — verify</ToneBadge>
                      ) : (
                        <ToneBadge tone="good">Clear</ToneBadge>
                      )}
                      {formHasIt ? <ToneBadge tone="info">In form</ToneBadge> : null}
                    </div>
                    {result.serials.length > 1 ? (
                      <Button
                        type="button"
                        size="sm"
                        variant={isPrimary ? "secondary" : "ghost"}
                        onClick={() => onChoosePrimary(candidate.value)}
                      >
                        {isPrimary ? (
                          <>
                            <Check className="size-3.5" />
                            Primary
                          </>
                        ) : (
                          "Make primary"
                        )}
                      </Button>
                    ) : null}
                  </div>
                  {candidate.note ? <p className="text-xs text-muted-foreground">{candidate.note}</p> : null}
                  {duplicate ? (
                    <div className="flex flex-col gap-1 rounded border border-amber-500/40 bg-background/80 px-2.5 py-2 text-xs">
                      <span className="font-medium text-amber-800 dark:text-amber-300">
                        Already on existing equipment in Nidus:
                      </span>
                      {duplicate.assets.map((asset) => (
                        <div key={asset.assetId} className="flex flex-wrap items-center justify-between gap-2">
                          <span>
                            <span className="font-mono font-medium">{asset.assetTag}</span> · {asset.name}
                            {asset.locationName ? ` · ${asset.locationName}` : ""} ·{" "}
                            {asset.isArchived
                              ? "Archived"
                              : (ASSET_STATUS_LABELS[asset.status as AssetStatus] ?? asset.status)}
                          </span>
                          <Link
                            to="/assets/$assetId"
                            params={{ assetId: asset.assetId }}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 font-medium text-foreground underline underline-offset-4"
                          >
                            Open asset
                            <ExternalLink className="size-3" />
                          </Link>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

function SuggestedFieldCard({
  title,
  field,
  missingFallback,
  applied,
  onApply,
}: {
  title: string;
  field: AssetPhotoField<string>;
  missingFallback?: string;
  applied: boolean;
  onApply?: () => void;
}) {
  return (
    <div
      className={cn(
        "flex flex-col justify-between gap-2 rounded-lg border p-3 text-sm",
        field.status === "uncertain" ? "border-amber-500/60 bg-amber-500/5" : "bg-background",
      )}
    >
      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">{title}</span>
          {fieldBadge(field.status)}
        </div>
        <p className={cn("font-medium", !field.value && "text-muted-foreground")}>
          {field.value ?? "Not visible"}
        </p>
        {field.sourceText ? (
          <p className="text-xs text-muted-foreground">Label text: “{field.sourceText}”</p>
        ) : null}
        {field.note ? (
          <p className="text-xs text-muted-foreground">{field.note}</p>
        ) : !field.value && missingFallback ? (
          <p className="text-xs text-muted-foreground">{missingFallback}</p>
        ) : null}
      </div>
      {onApply ? (
        <div className="pt-1">
          {applied ? (
            <span className="inline-flex items-center gap-1 text-xs text-emerald-700 dark:text-emerald-300">
              <Check className="size-3.5" />
              In form
            </span>
          ) : (
            <Button type="button" size="sm" variant="outline" onClick={onApply}>
              {field.status === "uncertain" ? "Use & verify" : "Use"}
            </Button>
          )}
        </div>
      ) : null}
    </div>
  );
}

/** Live camera capture using browser MediaDevices API (prefers Continuity Camera / rear camera). */
function PhotoCameraCapture({
  disabled,
  onCapture,
  onClose,
}: {
  disabled: boolean;
  onCapture: (file: File) => void;
  onClose: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [cameras, setCameras] = useState<CameraOption[]>([]);
  const [cameraId, setCameraId] = useState<string>("");
  const [starting, setStarting] = useState(true);
  const [capturing, setCapturing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function stopStream() {
    const stream = streamRef.current;
    streamRef.current = null;
    if (stream) {
      for (const track of stream.getTracks()) track.stop();
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }

  async function startCamera(requestedId?: string) {
    stopStream();
    setStarting(true);
    setError(null);
    if (typeof window === "undefined" || !window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      setStarting(false);
      setError("This browser cannot open the camera here. Use Upload label photo instead.");
      return;
    }
    try {
      const videoConstraint: MediaTrackConstraints = requestedId
        ? { deviceId: { exact: requestedId }, width: { ideal: 1920 }, height: { ideal: 1080 } }
        : { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } };
      const stream = await navigator.mediaDevices.getUserMedia({ video: videoConstraint, audio: false });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => undefined);
      }
      const devices = await navigator.mediaDevices.enumerateDevices().catch(() => []);
      const options = devices
        .filter((device) => device.kind === "videoinput" && device.deviceId)
        .map((device, index) => ({
          deviceId: device.deviceId,
          label: device.label || `Camera ${index + 1}`,
        }));
      setCameras(options);
      const activeId = stream.getVideoTracks()[0]?.getSettings().deviceId ?? requestedId ?? "";
      if (activeId) {
        setCameraId(activeId);
      } else if (options.length > 0) {
        const pick = preferredCamera(options, savedCamera());
        if (pick) setCameraId(pick);
      }
      setStarting(false);
    } catch (cause) {
      stopStream();
      setStarting(false);
      setError(cameraErrorMessage(cause));
    }
  }

  useEffect(() => {
    const remembered = savedCamera();
    void startCamera(remembered ?? undefined);
    return () => stopStream();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function snap() {
    const video = videoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight) {
      toast.error("Camera preview is not ready yet.");
      return;
    }
    setCapturing(true);
    try {
      const canvas = document.createElement("canvas");
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Could not capture camera frame.");
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
      if (!blob) throw new Error("Could not encode photo.");
      stopStream();
      onCapture(new File([blob], `equipment-${Date.now()}.jpg`, { type: "image/jpeg" }));
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "Could not capture photo.");
    } finally {
      setCapturing(false);
    }
  }

  return (
    <div className="flex flex-col gap-3 rounded-lg border bg-muted/30 p-3">
      {error ? (
        <Alert variant="destructive">
          <AlertTitle>Camera unavailable</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : (
        <div className="relative overflow-hidden rounded-md border bg-black">
          <video
            ref={videoRef}
            playsInline
            muted
            autoPlay
            className="aspect-[16/10] w-full max-h-80 object-contain"
          />
          {starting ? (
            <div className="absolute inset-0 flex items-center justify-center bg-black/50 text-sm text-white">
              <Spinner className="mr-2" />
              Starting camera…
            </div>
          ) : null}
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            disabled={disabled || starting || capturing || Boolean(error)}
            onClick={() => void snap()}
          >
            {capturing ? <Spinner /> : <Camera />}
            Capture &amp; read
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              stopStream();
              onClose();
            }}
          >
            Cancel
          </Button>
        </div>
        {cameras.length > 1 ? (
          <div className="w-56">
            <OptionSelect
              id="asset-photo-camera"
              value={cameraId}
              onValueChange={(nextId) => {
                setCameraId(nextId);
                saveCamera(nextId);
                void startCamera(nextId);
              }}
              options={cameras.map((cam) => ({ value: cam.deviceId, label: cam.label }))}
            />
          </div>
        ) : null}
      </div>
    </div>
  );
}
