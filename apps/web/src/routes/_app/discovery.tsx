import { api } from "@itam/convex/api";
import { ManualNetworkScanButton } from "~/components/manual-network-scan-dialog";
import { SaasDiscovery } from "~/components/saas-discovery";
import { useScoped } from "~/components/scope-notice";
import { useMyAccess } from "~/components/access-gate";
import {
  readConvexError,
  EXTERNAL_SOURCES,
  EXTERNAL_SOURCE_LABELS,
  NETWORK_DEVICE_TYPE_LABELS,
  NETWORK_DISCOVERY_METHOD_LABELS,
  PULL_EXTERNAL_SOURCES,
  type ExternalSource,
  type PullExternalSource,
} from "@itam/shared";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { useRef, useState, type ReactNode } from "react";
import { useDebounced } from "~/lib/use-debounced";
import { toast } from "sonner";
import { ChevronDown, EyeOff, Link2, MoreHorizontal, Plus, RefreshCw, Sparkles } from "lucide-react";
import { PageSkeleton } from "~/components/loading";
import {
  FilterSelect,
  Page,
  PageHeader,
  SearchInput,
  StatGrid,
  StatTile,
  TableFrame,
  TableMessage,
  Toolbar,
} from "~/components/page-kit";
import { ToneBadge } from "~/components/status-badges";
import { Tabs, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { OptionSelect } from "~/components/option-select";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "~/components/ui/popover";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "~/components/ui/sheet";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "~/components/ui/tooltip";
import { useIsMobile } from "~/hooks/use-mobile";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "~/components/ui/dropdown-menu";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";

export const Route = createFileRoute("/_app/discovery")({
  head: () => ({ meta: [{ title: "Discovery · Nidus" }] }),
  validateSearch: (search: Record<string, unknown>): { view?: "saas"; appId?: string } =>
    search.view === "saas"
      ? {
          view: "saas",
          ...(typeof search.appId === "string" && search.appId ? { appId: search.appId } : {}),
        }
      : {},
  component: DiscoveryPage,
});

const BUCKETS = [
  ["new", "New"],
  ["proposed", "Proposed links"],
  ["conflict", "Conflicts"],
  ["ignored", "Ignored"],
  ["approved", "Approvals"],
  ["absent", "Missing"],
] as const;

type Bucket = (typeof BUCKETS)[number][0];
type SourceFilter = "" | ExternalSource;

type Filters = { search: string; source: SourceFilter; manufacturer: string };
const NO_FILTERS: Filters = { search: "", source: "", manufacturer: "" };

function DiscoveryPage() {
  const { view, appId } = Route.useSearch();
  const scoped = useScoped();
  const access = useMyAccess();
  if (view === "saas" && access?.permissions.includes("discovery.read") && !scoped) {
    return <SaasDiscovery initialAppId={appId} />;
  }
  return <DeviceDiscovery />;
}

function DeviceDiscovery() {
  const access = useMyAccess();
  const allowed = access?.permissions.includes("discovery.read") ?? false;
  const [bucket, setBucket] = useState<Bucket>("new");
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const search = useDebounced(filters.search.trim());
  const live = useQuery(
    api.discovery.queue,
    allowed
      ? {
          bucket,
          ...(search ? { search } : {}),
          ...(filters.source ? { source: filters.source } : {}),
          ...(filters.manufacturer ? { manufacturer: filters.manufacturer } : {}),
        }
      : "skip",
  );
  // Keep showing the last result while a new search or tab loads, instead of a full-page skeleton.
  const last = useRef(live);
  if (live !== undefined) last.current = live;
  const queue = live ?? last.current;

  if (access === undefined || (allowed && queue === undefined)) {
    return <PageSkeleton variant="list" label="Loading discovery…" />;
  }
  if (!allowed || !queue) {
    return (
      <Alert>
        <AlertTitle>Discovery is closed</AlertTitle>
        <AlertDescription>This role cannot read the approval queue.</AlertDescription>
      </Alert>
    );
  }

  const canApprove = access.permissions.includes("discovery.approve");
  const canAdmin = access.permissions.includes("admin.access");

  return (
    <DiscoveryQueue
      bucket={bucket}
      onBucket={setBucket}
      queue={queue}
      loading={live === undefined}
      filters={filters}
      onFilters={setFilters}
      canApprove={canApprove}
      canAdmin={canAdmin}
    />
  );
}

function DiscoveryQueue({
  bucket,
  onBucket,
  queue,
  loading,
  filters,
  onFilters,
  canApprove,
  canAdmin,
}: {
  bucket: Bucket;
  onBucket: (bucket: Bucket) => void;
  queue: NonNullable<ReturnType<typeof useQuery<typeof api.discovery.queue>>>;
  loading: boolean;
  filters: Filters;
  onFilters: (filters: Filters) => void;
  canApprove: boolean;
  canAdmin: boolean;
}) {
  const loadSample = useMutation(api.discovery.loadSample);
  const syncNow = useMutation(api.discovery.syncNow);
  const manualScanAccess = useQuery(api.networkScanners.getManualScanAccess, canApprove ? {} : "skip");
  const categories = useQuery(api.categories.list, canApprove ? {} : "skip");
  // Remembered across rows, so the category picked once is the default for the next device.
  const [categoryId, setCategoryId] = useState("");
  const [syncingProvider, setSyncingProvider] = useState<PullExternalSource | null>(null);
  const [loadingSample, setLoadingSample] = useState(false);
  const categoryOptions = (categories?.categories ?? [])
    .filter((category) => category.kind !== "stock" && !category.isArchived)
    .map((category) => ({ value: category.id, label: category.name }));
  const filtering = Boolean(filters.search.trim() || filters.source || filters.manufacturer);
  const manufacturerOptions = [
    ...new Set([...queue.manufacturers, ...(filters.manufacturer ? [filters.manufacturer] : [])]),
  ].map((value) => ({ value, label: value }));
  // Turned-off sources stay quiet, even if their last run failed.
  const failures = EXTERNAL_SOURCES.map((source) => queue.health[source]).filter(
    (provider) => provider.enabled && (provider.lastStatus === "failed" || provider.problem),
  );

  const scoped = useScoped();
  // Only sources that are turned on and fully set up get a status tile; pull sources also get a Sync button.
  const activeSources = EXTERNAL_SOURCES.filter((source) => queue.health[source].enabled && queue.health[source].configured);
  const pullActiveSources = activeSources.filter((source): source is PullExternalSource =>
    (PULL_EXTERNAL_SOURCES as readonly string[]).includes(source),
  );
  const totalDevices = Object.values(queue.counts).reduce((sum, count) => sum + count, 0);
  const triggerLoadSample = () => {
    if (loadingSample) return;
    setLoadingSample(true);
    void loadSample({})
      .then(() => toast.success("Sample devices loaded. No assets were created."))
      .catch((error: unknown) => toast.error(readConvexError(error, "Sample sync failed.")))
      .finally(() => setLoadingSample(false));
  };
  const syncButtons = canAdmin ? (
    <>
      {pullActiveSources.map((source) => (
        <Tip key={source} label={`Fetch devices from ${EXTERNAL_SOURCE_LABELS[source]} now instead of waiting for the hourly sync`}>
          <Button
            type="button"
            variant="outline"
            disabled={syncingProvider === source}
            onClick={() => {
              if (syncingProvider === source) return;
              setSyncingProvider(source);
              void syncNow({ provider: source })
                .then(() => toast.success(`${EXTERNAL_SOURCE_LABELS[source]} sync started`))
                .catch((error: unknown) => toast.error(readConvexError(error, `${EXTERNAL_SOURCE_LABELS[source]} sync was not started.`)))
                .finally(() => setSyncingProvider((current) => (current === source ? null : current)));
            }}
          >
            <RefreshCw />
            {syncingProvider === source ? `Syncing ${EXTERNAL_SOURCE_LABELS[source]}…` : `Sync ${EXTERNAL_SOURCE_LABELS[source]}`}
          </Button>
        </Tip>
      ))}
    </>
  ) : null;

  const statCols = Math.min(4, Math.max(2, 2 + activeSources.length)) as 2 | 3 | 4;

  return (
    <Page>
      <PageHeader
        title="Discovery"
        description="Devices reported by your MDM, RMM, and LAN network scanners. Nothing becomes an asset until someone approves it."
        actions={
          <>
            {!scoped ? (
              <Button asChild variant="outline">
                <Link to="/discovery" search={{ view: "saas" }}>
                  SaaS apps
                </Link>
              </Button>
            ) : null}
            {canApprove && manualScanAccess?.allowed ? <ManualNetworkScanButton /> : null}
            {syncButtons}
            {canApprove && queue.sampleSyncAllowed ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button type="button" variant="outline" size="icon" aria-label="More actions">
                    <MoreHorizontal />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem disabled={loadingSample} onSelect={triggerLoadSample}>
                    <Sparkles />
                    {loadingSample ? "Loading sample devices…" : "Load sample devices"}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
          </>
        }
      />

      <StatGrid cols={statCols}>
        <StatTile
          label="Waiting for review"
          value={queue.counts.new + queue.counts.proposed}
          tone={queue.counts.new + queue.counts.proposed > 0 ? "warn" : undefined}
          onClick={() => onBucket("new")}
          active={bucket === "new"}
        />
        <StatTile
          label="Conflicts"
          value={queue.counts.conflict}
          tone={queue.counts.conflict > 0 ? "bad" : undefined}
          onClick={() => onBucket("conflict")}
          active={bucket === "conflict"}
        />
        {activeSources.map((source) => (
          <HealthTile
            key={source}
            title={EXTERNAL_SOURCE_LABELS[source]}
            health={queue.health[source]}
            pushSource={source === "network"}
          />
        ))}
      </StatGrid>

      {failures.length > 0 ? (
        <Alert variant="destructive">
          <AlertTitle>A source sync needs attention</AlertTitle>
          <AlertDescription>
            {failures
              .map((provider) => provider.lastError || provider.problem)
              .filter(Boolean)
              .join(" ")}{" "}
            {canAdmin ? (
              <Link to="/admin/integrations" className="underline underline-offset-4">
                Review integrations
              </Link>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}

      <Tabs value={bucket} onValueChange={(value) => onBucket(value as Bucket)} className="gap-4">
        <TabsList>
          {BUCKETS.map(([value, label]) => (
            <TabsTrigger key={value} value={value}>
              {label}
              {queue.counts[value] > 0 ? (
                <Badge variant="secondary" className="ml-1 px-1.5 tabular-nums">
                  {queue.counts[value]}
                </Badge>
              ) : null}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>

      <div className="flex flex-col gap-3">
        <Toolbar>
          <SearchInput
            value={filters.search}
            onChange={(search) => onFilters({ ...filters, search })}
            placeholder="Search name, serial, IP, MAC, or model"
          />
          <FilterSelect
            ariaLabel="Source"
            value={filters.source}
            onValueChange={(source) => onFilters({ ...filters, source: source as SourceFilter })}
            options={[{ value: "", label: "Any source" }, ...EXTERNAL_SOURCES.filter((source) => activeSources.includes(source) || filters.source === source).map((source) => ({ value: source, label: EXTERNAL_SOURCE_LABELS[source] }))]}
          />
          <FilterSelect
            ariaLabel="Manufacturer"
            value={filters.manufacturer}
            onValueChange={(manufacturer) => onFilters({ ...filters, manufacturer })}
            options={[{ value: "", label: "Any manufacturer" }, ...manufacturerOptions]}
          />
          {filtering ? (
            <Button type="button" variant="ghost" onClick={() => onFilters(NO_FILTERS)}>
              Clear
            </Button>
          ) : null}
          {filtering ? (
            <span className="text-sm text-muted-foreground" aria-live="polite">
              {loading ? "Searching…" : `${queue.matching} ${queue.matching === 1 ? "match" : "matches"}`}
            </span>
          ) : null}
        </Toolbar>
        <TableFrame>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Device</TableHead>
                <TableHead className="hidden md:table-cell">Serial</TableHead>
                <TableHead className="hidden sm:table-cell">Source</TableHead>
                <TableHead>Review</TableHead>
                <TableHead className="text-right">{canApprove ? "Actions" : ""}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {queue.candidates.length === 0 ? (
                <TableMessage colSpan={5}>
                  {filtering ? (
                    "No devices in this queue match the search and filters."
                  ) : queue.sampleSyncAllowed && canApprove && totalDevices === 0 ? (
                    <div className="flex flex-col items-center gap-3">
                      <span>Nothing here yet. Load sample devices to try the review flow without connecting a source.</span>
                      <Button type="button" variant="outline" size="sm" onClick={triggerLoadSample}>
                        Load sample devices
                      </Button>
                    </div>
                  ) : queue.sampleSyncAllowed ? (
                    "Nothing in this queue."
                  ) : activeSources.length === 0 ? (
                    "No device source is set up yet. An admin can connect one under Administration → Integrations."
                  ) : (
                    "Nothing in this queue. Hourly sync fills it."
                  )}
                </TableMessage>
              ) : (
                queue.candidates.map((candidate) => (
                  <TableRow key={candidate.id}>
                    <TableCell>
                      <div className="flex flex-wrap items-center gap-1.5 font-medium">
                        <span>{candidate.displayName}</span>
                        {candidate.deviceType ? (
                          <ToneBadge tone="neutral">{NETWORK_DEVICE_TYPE_LABELS[candidate.deviceType]}</ToneBadge>
                        ) : null}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {[candidate.manufacturer, candidate.model].filter(Boolean).join(" ") || "No model"}
                      </div>
                      {candidate.ipAddress || candidate.macAddress || candidate.scannerName || candidate.locationHint ? (
                        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                          {candidate.ipAddress ? <span className="font-mono">{candidate.ipAddress}</span> : null}
                          {candidate.macAddress ? <span className="font-mono">{candidate.macAddress}</span> : null}
                          {candidate.discoveryMethods?.length ? (
                            <span>
                              {candidate.discoveryMethods
                                .map((m) => NETWORK_DISCOVERY_METHOD_LABELS[m])
                                .join(" + ")}
                            </span>
                          ) : null}
                          {candidate.scannerName ? <span>{candidate.scannerName}</span> : null}
                          {candidate.locationHint ? <span>{candidate.locationHint}</span> : null}
                        </div>
                      ) : null}
                    </TableCell>
                    <TableCell className="hidden font-mono text-xs md:table-cell">{candidate.serialRaw ?? "—"}</TableCell>
                    <TableCell className="hidden sm:table-cell">
                      <ToneBadge>{EXTERNAL_SOURCE_LABELS[candidate.source]}</ToneBadge>
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap gap-1">
                        {candidate.proposedAssetTag ? <ToneBadge tone="info">Matches {candidate.proposedAssetTag}</ToneBadge> : null}
                        {candidate.absentSince ? <ToneBadge tone="warn">Missing from source</ToneBadge> : null}
                        {candidate.assetDeletedAt ? <ToneBadge tone="bad">Asset deleted · needs review</ToneBadge> : null}
                        {candidate.conflictFlags.map((flag) => (
                          <ToneBadge key={flag} tone="bad">
                            {flag.replace(/_/g, " ")}
                          </ToneBadge>
                        ))}
                        {!candidate.proposedAssetTag &&
                        !candidate.absentSince &&
                        !candidate.assetDeletedAt &&
                        candidate.conflictFlags.length === 0 ? (
                          <span className="text-xs text-muted-foreground">New device</span>
                        ) : null}
                      </div>
                    </TableCell>
                    <TableCell className="text-right">
                      {canApprove ? (
                        <CandidateActions
                          candidate={candidate}
                          bucket={bucket}
                          categoryId={categoryId}
                          onCategory={setCategoryId}
                          categoryOptions={categoryOptions}
                        />
                      ) : (
                        <span className="text-xs text-muted-foreground">Read only</span>
                      )}
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </TableFrame>
        {queue.capped ? (
          <p className="text-sm text-muted-foreground">
            Showing the first 50 of {queue.matching} devices. Search or filter to narrow the list.
          </p>
        ) : null}
      </div>
    </Page>
  );
}

/** Hover this long before a tooltip shows, so passing the pointer over a control does not flash one. */
const TIP_DELAY_MS = 1000;

/**
 * A tooltip around any control. It opens only after the pointer rests on the control,
 * never on focus (Radix would show it instantly when the popover moves focus).
 * Disabled buttons get a wrapper so the reason still shows.
 */
function Tip({ label, children, disabled }: { label: string; children: ReactNode; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const hovering = useRef(false);
  return (
    // Own provider: the sidebar's provider opens the next tooltip instantly after one closes.
    <TooltipProvider delayDuration={TIP_DELAY_MS} skipDelayDuration={0}>
      <Tooltip open={open} onOpenChange={(next) => setOpen(next && (hovering.current || Boolean(disabled)))}>
        <TooltipTrigger
          asChild
          onPointerEnter={(event) => {
            if (event.pointerType === "mouse") hovering.current = true;
          }}
          onPointerLeave={(event) => {
            if (event.pointerType === "mouse") {
              hovering.current = false;
              setOpen(false);
            }
          }}
        >
          {disabled ? (
            <span
              className="inline-flex"
              aria-label={label}
              title={label}
              onClick={() => setOpen((prev) => !prev)}
            >
              {children}
            </span>
          ) : (
            children
          )}
        </TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

function CandidateActions({
  candidate,
  bucket,
  categoryId,
  onCategory,
  categoryOptions,
}: {
  candidate: {
    id: string;
    displayName: string;
    proposedAssetId: string | null;
    proposedAssetTag: string | null;
    status: string;
  };
  bucket: Bucket;
  categoryId: string;
  onCategory: (categoryId: string) => void;
  categoryOptions: { value: string; label: string }[];
}) {
  const decide = useMutation(api.discovery.decide);
  const reopen = useMutation(api.discovery.reopen);
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [tag, setTag] = useState("");
  const [busy, setBusy] = useState(false);
  const isMobile = useIsMobile();

  if (bucket === "approved") {
    return <span className="text-xs text-muted-foreground">Approved</span>;
  }
  if (candidate.status === "ignored") {
    return (
      <Tip label="Put this device back in the review queue">
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => {
            void reopen({ candidateId: candidate.id as never })
              .then(() => toast.success("Candidate reopened"))
              .catch((error: unknown) => toast.error(readConvexError(error, "Could not reopen.")));
          }}
        >
          Reopen
        </Button>
      </Tip>
    );
  }

  const linkTarget = tag.trim() || candidate.proposedAssetTag;
  const linkHint = linkTarget
    ? `Link this device to asset ${linkTarget} and update it from the source`
    : "Type an asset tag to link to";
  const createHint = categoryId
    ? `Create a new asset in ${categoryOptions.find((option) => option.value === categoryId)?.label ?? "this category"}`
    : "Choose a category first";

  const run = (decision: "approve_create" | "approve_link" | "ignore") => {
    setBusy(true);
    void decide({
      candidateId: candidate.id as never,
      decision,
      ...(decision === "approve_create" && categoryId ? { categoryId: categoryId as never } : {}),
      ...(decision === "approve_link" && tag.trim() ? { assetTag: tag.trim() } : {}),
      ...(decision === "approve_link" && !tag.trim() && candidate.proposedAssetId
        ? { assetId: candidate.proposedAssetId as never }
        : {}),
    })
      .then((result) => {
        toast.success(
          decision === "approve_create" && result.assetTag
            ? `Created asset ${result.assetTag}`
            : decision === "approve_link"
              ? "Asset updated by approval"
              : "Queue updated",
        );
        setOpen(false);
        setTag("");
        // A new asset opens straight away so it can be finished (location, assignee, details).
        if (decision === "approve_create" && result.assetId) {
          void navigate({ to: "/assets/$assetId", params: { assetId: result.assetId } });
        }
      })
      .catch((error: unknown) => toast.error(readConvexError(error, "The decision was rejected.")))
      .finally(() => setBusy(false));
  };

  // Phones get larger controls and 16px text, so iOS does not zoom into the tag field.
  const control = isMobile ? "h-11 text-base" : "h-8 text-xs";
  const buttonSize = isMobile ? "lg" : "sm";

  const body = (
    <>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`link-${candidate.id}`} className={isMobile ? "text-sm" : "text-xs"}>
          Link to an existing asset
        </Label>
        <div className={isMobile ? "flex flex-col gap-2" : "flex gap-2"}>
          <Tip label="Asset tag to link. Leave empty to use the suggested match.">
            <Input
              id={`link-${candidate.id}`}
              value={tag}
              onChange={(event) => setTag(event.target.value.toUpperCase())}
              onKeyDown={(event) => {
                if (event.key === "Enter" && linkTarget && !busy) {
                  event.preventDefault();
                  run("approve_link");
                }
              }}
              placeholder={candidate.proposedAssetTag ?? "Asset tag"}
              autoCapitalize="characters"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="go"
              className={`${control} flex-1 font-mono`}
            />
          </Tip>
          <Tip label={linkHint} disabled={!linkTarget || busy}>
            <Button
              type="button"
              size={buttonSize}
              disabled={!linkTarget || busy}
              onClick={() => run("approve_link")}
              className={isMobile ? "w-full" : undefined}
            >
              <Link2 />
              {isMobile && linkTarget ? `Link to ${linkTarget}` : "Link"}
            </Button>
          </Tip>
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`category-${candidate.id}`} className={isMobile ? "text-sm" : "text-xs"}>
          Or create a new asset in
        </Label>
        <div className={isMobile ? "flex flex-col gap-2" : "flex gap-2"}>
          <Tip label="Category for the new asset. Your choice carries over to the next device.">
            <div className="min-w-0 flex-1">
              <OptionSelect
                id={`category-${candidate.id}`}
                ariaLabel="Category for a new asset"
                value={categoryId}
                onValueChange={onCategory}
                placeholder="Choose a category"
                options={categoryOptions}
                className={control}
              />
            </div>
          </Tip>
          <Tip label={createHint} disabled={!categoryId || busy}>
            <Button
              type="button"
              size={buttonSize}
              variant="secondary"
              disabled={!categoryId || busy}
              onClick={() => run("approve_create")}
              className={isMobile ? "w-full" : undefined}
            >
              <Plus />
              Create
            </Button>
          </Tip>
        </div>
      </div>

      <div className={isMobile ? "border-t pt-3" : "flex justify-end border-t pt-3"}>
        <Tip label="Hide this device from review. You can reopen it from the Ignored tab." disabled={busy}>
          <Button
            type="button"
            size={buttonSize}
            variant="ghost"
            disabled={busy}
            onClick={() => run("ignore")}
            className={isMobile ? "w-full" : undefined}
          >
            <EyeOff />
            Ignore
          </Button>
        </Tip>
      </div>
    </>
  );

  const trigger = (
    <Button type="button" size="sm" variant="outline" aria-label={`Actions for ${candidate.displayName}`}>
      Actions
      <ChevronDown />
    </Button>
  );

  if (isMobile) {
    return (
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetTrigger asChild>{trigger}</SheetTrigger>
        <SheetContent
          side="bottom"
          // Do not focus the tag field on open: the keyboard would cover the sheet.
          onOpenAutoFocus={(event) => event.preventDefault()}
          className="max-h-[85dvh] gap-5 overflow-y-auto rounded-t-xl px-4 pt-5 text-left whitespace-normal"
        >
          <SheetHeader className="p-0 pr-10">
            <SheetTitle className="truncate">{candidate.displayName}</SheetTitle>
            <SheetDescription>Nothing changes in inventory until you pick one.</SheetDescription>
          </SheetHeader>
          {body}
        </SheetContent>
      </Sheet>
    );
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tip label="Link, create or ignore this device">
        <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      </Tip>
      <PopoverContent
        align="end"
        collisionPadding={16}
        className="flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-4 text-left whitespace-normal"
      >
        <PopoverHeader>
          <PopoverTitle className="font-medium">{candidate.displayName}</PopoverTitle>
          <PopoverDescription className="text-xs">Nothing changes in inventory until you pick one.</PopoverDescription>
        </PopoverHeader>
        {body}
      </PopoverContent>
    </Popover>
  );
}

function HealthTile({
  title,
  health,
  pushSource = false,
}: {
  title: string;
  health: {
    enabled: boolean;
    configured: boolean;
    source: "database" | "environment" | "unconfigured";
    problem: string | null;
    lastStatus: "running" | "succeeded" | "failed" | null;
    lastFinishedAt: number | null;
    lastError: string | null;
  };
  pushSource?: boolean;
}) {
  const failed = health.lastStatus === "failed" || Boolean(health.problem);
  const value = !health.configured
    ? "Not set up"
    : !health.enabled
      ? "Off"
      : failed
        ? "Failing"
        : health.lastStatus === "running"
          ? "Syncing"
          : health.lastStatus === "succeeded"
            ? "Healthy"
            : pushSource
              ? "Listening"
              : "No sync yet";
  return (
    <StatTile
      label={title}
      value={<span className="text-lg">{value}</span>}
      tone={failed ? "bad" : health.lastStatus === "succeeded" && health.enabled ? "good" : undefined}
      hint={
        health.lastFinishedAt
          ? `${pushSource ? "Last scan" : "Last sync"} ${formatTime(health.lastFinishedAt)}`
          : sourceLabel(health.source)
      }
    />
  );
}

function sourceLabel(source: "database" | "environment" | "unconfigured") {
  if (source === "database") return "Saved in Nidus";
  if (source === "environment") return "Bootstrap from environment";
  return "Not configured";
}

function formatTime(value: number | null) {
  if (!value) return "not yet";
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(value);
}
