import { api } from "@itam/convex/api";
import { useMyAccess } from "~/components/access-gate";
import type { Id } from "@itam/convex/dataModel";
import {
  ASSET_STATUS_LABELS,
  ASSET_STATUSES,
  canExport,
  EXPORT_FORMAT_LABELS,
  EXPORT_KIND_DESCRIPTIONS,
  EXPORT_KIND_LABELS,
  EXPORT_KINDS,
  EXPORT_MAX_ROWS,
  EXPORT_RETENTION_MS,
  exportFormatsFor,
  exportHasArchived,
  exportUsesPeriod,
  exportPeriodOptional,
  EXPORT_FEATURES,
  isExportKind,
  monthPeriodLabel,
  reportMonthPeriods,
  readConvexError,
  type AssetStatus,
  type ExportFormat,
  type ExportKind,
  zipStored,
} from "@itam/shared";
import { Link, createFileRoute } from "@tanstack/react-router";
import { useConvex, useMutation, useQuery } from "convex/react";
import { CalendarClock, Download, FileDown, Sparkles } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { PageSkeleton, TableSkeleton } from "~/components/loading";
import { CheckField } from "~/components/check-field";
import { newScheduleDraft, ScheduledReports, ScheduleDialog, type ScheduleDraft } from "~/components/report-schedules";
import { FilterSelect, Page, PageHeader, Section, TableFrame, TableMessage, formatWhen } from "~/components/page-kit";
import { ToneBadge } from "~/components/status-badges";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "~/components/ui/card";
import { Spinner } from "~/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { useCompanyModules } from "~/lib/features";
import { cn } from "~/lib/utils";
import { useFeature } from "~/lib/features";
import { ModuleOff } from "~/components/projects-kit";

export const Route = createFileRoute("/_app/exports")({
  head: () => ({ meta: [{ title: "Exports · Nidus" }] }),
  validateSearch: (search: Record<string, unknown>): { kind?: ExportKind } =>
    typeof search.kind === "string" && isExportKind(search.kind) ? { kind: search.kind } : {},
  component: ExportsPage,
});

const RETENTION_DAYS = Math.round(EXPORT_RETENTION_MS / 86_400_000);

function ExportsPage() {
  const on = useFeature("exports");
  if (on === undefined) return null;
  if (!on) return <ModuleOff feature="exports" />;
  return <ExportsPageGated />;
}

function ExportsPageGated() {
  const access = useMyAccess();
  const modules = useCompanyModules();
  const search = Route.useSearch();
  if (access === undefined || modules === undefined) {
    return <PageSkeleton variant="settings" label="Loading…" />;
  }
  const permissions = access?.permissions ?? [];
  const kinds = EXPORT_KINDS.filter((kind) => {
    const feature = EXPORT_FEATURES[kind];
    return canExport(kind, permissions) && (!feature || modules.features.includes(feature));
  });
  if (kinds.length === 0) {
    return (
      <Alert>
        <AlertTitle>Nothing to export</AlertTitle>
        <AlertDescription>Exports follow what you can view. Ask an admin for access to assets, stock, or support.</AlertDescription>
      </Alert>
    );
  }
  return <ExportsContent kinds={kinds} highlighted={search.kind} timeZone={access?.company?.timeZone ?? "UTC"} />;
}

function ExportsContent({ kinds, highlighted, timeZone }: { kinds: ExportKind[]; highlighted?: ExportKind; timeZone: string }) {
  const [scheduling, setScheduling] = useState<ScheduleDraft | null>(null);
  return (
    <Page>
      <PageHeader
        title="Exports"
        description={`Download company data as CSV, Excel or PDF, now or on a schedule. Large exports run in the background; files stay here for ${RETENTION_DAYS} days.`}
      />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {kinds.map((kind) => (
          <ExportCard key={kind} kind={kind} highlighted={highlighted === kind} timeZone={timeZone} onSchedule={setScheduling} />
        ))}
      </div>
      <ScheduledReports kinds={kinds} onCreate={setScheduling} />
      <RecentExports />
      <ScheduleDialog draft={scheduling} kinds={kinds} onClose={() => setScheduling(null)} />
    </Page>
  );
}

function ExportCard({
  kind,
  highlighted,
  timeZone,
  onSchedule,
}: {
  kind: ExportKind;
  highlighted: boolean;
  timeZone: string;
  onSchedule: (draft: ScheduleDraft) => void;
}) {
  const start = useMutation(api.dataExports.start);
  const [includeArchived, setIncludeArchived] = useState(false);
  const [status, setStatus] = useState<AssetStatus | "">("");
  const formats = exportFormatsFor(kind);
  const [format, setFormat] = useState<ExportFormat>(formats[0]!);
  const usesPeriod = exportUsesPeriod(kind);
  const optionalPeriod = exportPeriodOptional(kind);
  // The current month and finished months in the company time zone, newest first; the current month is partial until it ends.
  const [months] = useState(() => reportMonthPeriods(Date.now(), 24, timeZone));
  const [period, setPeriod] = useState(optionalPeriod ? "" : months[1]!);
  const [busy, setBusy] = useState(false);

  async function run() {
    setBusy(true);
    try {
      await start({
        kind,
        format,
        ...(exportHasArchived(kind) ? { includeArchived } : {}),
        ...(kind === "assets" && status ? { assetStatus: status } : {}),
        ...(usesPeriod || (optionalPeriod && period) ? { period } : {}),
      });
      toast.success(`${EXPORT_KIND_LABELS[kind]} export started. It appears below when it is ready.`);
    } catch (error) {
      toast.error(readConvexError(error, "Could not start the export."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className={cn("gap-4", highlighted && "ring-2 ring-primary/40")}>
      <CardHeader>
        <CardTitle>{EXPORT_KIND_LABELS[kind]}</CardTitle>
        <CardDescription>
          {EXPORT_KIND_DESCRIPTIONS[kind]}
          {usesPeriod ? ` Months follow ${timeZone}.` : null}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col gap-3">
        <FilterSelect
          id={`export-${kind}-format`}
          ariaLabel="File format"
          value={format}
          onValueChange={(value) => setFormat(value as ExportFormat)}
          className="sm:w-full"
          options={formats.map((item) => ({ value: item, label: EXPORT_FORMAT_LABELS[item] }))}
        />
        {usesPeriod || optionalPeriod ? (
          <FilterSelect
            id={`export-${kind}-period`}
            ariaLabel="Month"
            value={period}
            onValueChange={setPeriod}
            className="sm:w-full"
            options={[
              ...(optionalPeriod ? [{ value: "", label: "All months" }] : []),
              ...months.map((item) => ({ value: item, label: monthPeriodLabel(item) })),
            ]}
          />
        ) : null}
        {kind === "assets" ? (
          <FilterSelect
            id="export-asset-status"
            ariaLabel="Asset status"
            value={status}
            onValueChange={(value) => setStatus(value as AssetStatus | "")}
            placeholder="Any status"
            className="sm:w-full"
            options={[
              { value: "", label: "Any status" },
              ...ASSET_STATUSES.map((item) => ({ value: item, label: ASSET_STATUS_LABELS[item] })),
            ]}
          />
        ) : null}
        {exportHasArchived(kind) ? (
          <CheckField
            id={`export-${kind}-archived`}
            label="Include archived"
            checked={includeArchived}
            onCheckedChange={setIncludeArchived}
          />
        ) : null}
      </CardContent>
      <CardFooter className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" onClick={() => void run()} disabled={busy}>
          {busy ? <Spinner /> : <FileDown />}
          Export {format === "xlsx" ? "Excel" : format === "pdf" ? "PDF" : "CSV"}
        </Button>
        <Button
          type="button"
          variant="ghost"
          onClick={() =>
            onSchedule(
              newScheduleDraft(kind, {
                format,
                ...(usesPeriod ? { name: EXPORT_KIND_LABELS[kind], hourUtc: 6 } : {}),
                includeArchived: exportHasArchived(kind) && includeArchived,
                assetStatus: kind === "assets" ? status : "",
              }),
            )
          }
        >
          <CalendarClock />
          Schedule
        </Button>
        {kind === "month_end" ? (
          <Button variant="ghost" asChild>
            <Link to="/reports/monthly" search={period ? { period } : {}}>
              <Sparkles />
              Executive summary
            </Link>
          </Button>
        ) : null}
      </CardFooter>
    </Card>
  );
}

type Job = NonNullable<ReturnType<typeof useRecent>>["jobs"][number];

function useRecent() {
  return useQuery(api.dataExports.listMine, {});
}

function RecentExports() {
  const recent = useRecent();
  return (
    <Section title="Your recent exports" description="Only you can see these. Each export is also in the audit log.">
      <TableFrame className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Module</TableHead>
              <TableHead>Filters</TableHead>
              <TableHead>Requested</TableHead>
              <TableHead className="text-right">Rows</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="text-right">File</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {recent === undefined ? (
              <TableSkeleton colSpan={6} label="Loading…" />
            ) : recent.jobs.length === 0 ? (
              <TableMessage colSpan={6}>No exports yet. Pick a module above.</TableMessage>
            ) : (
              recent.jobs.map((job) => <JobRow key={job.id} job={job} />)
            )}
          </TableBody>
        </Table>
      </TableFrame>
    </Section>
  );
}

function JobRow({ job }: { job: Job }) {
  const filters = [
    job.periodLabel,
    EXPORT_FORMAT_LABELS[job.format],
    job.assetStatus ? ASSET_STATUS_LABELS[job.assetStatus] : null,
    job.includeArchived ? "With archived" : null,
    job.scheduled ? "Scheduled" : null,
  ].filter(Boolean);
  return (
    <TableRow>
      <TableCell className="font-medium">{EXPORT_KIND_LABELS[job.kind]}</TableCell>
      <TableCell className="text-sm text-muted-foreground">{filters.join(", ") || "—"}</TableCell>
      <TableCell className="text-sm">{formatWhen(job.createdAt)}</TableCell>
      <TableCell className="text-right tabular-nums">{job.rowCount ?? "—"}</TableCell>
      <TableCell className="max-w-72 text-sm whitespace-normal">
        <JobStatus job={job} />
      </TableCell>
      <TableCell className="text-right">
        {job.downloadUrl ? (
          job.invoiceCount > 0 ? (
            <MonthEndDownload id={job.id} url={job.downloadUrl} fileName={job.fileName} invoiceCount={job.invoiceCount} />
          ) : (
            <DownloadButton id={job.id} url={job.downloadUrl} fileName={job.fileName} />
          )
        ) : job.status === "ready" && !job.allowed ? (
          <span className="text-xs text-muted-foreground">No longer allowed</span>
        ) : null}
      </TableCell>
    </TableRow>
  );
}

function JobStatus({ job }: { job: Job }) {
  if (job.status === "queued" || job.status === "running") {
    return (
      <span className="inline-flex items-center gap-2 text-muted-foreground">
        <Spinner className="size-3.5" />
        {job.status === "queued" ? "Queued" : "Building"}
      </span>
    );
  }
  if (job.status === "failed") {
    return (
      <div className="flex flex-col gap-1">
        <ToneBadge tone="bad">Failed</ToneBadge>
        {job.error ? <span className="text-xs text-muted-foreground">{job.error}</span> : null}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1">
      <ToneBadge tone="good">Ready{job.byteSize !== null ? ` · ${formatBytes(job.byteSize)}` : ""}</ToneBadge>
      {job.truncated ? (
        <span className="text-xs text-muted-foreground">
          Stopped at {EXPORT_MAX_ROWS.toLocaleString()} rows. Use a filter to export the rest.
        </span>
      ) : null}
    </div>
  );
}

function saveBlob(blob: Blob, fileName: string) {
  const href = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = href;
  anchor.download = fileName;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}

/**
 * A month-end report with its invoices (#72): one .zip holding the report and
 * an `invoices/` folder with every invoice from the month, named as the
 * report's `file` column says. Invoice files stay in R2; they are fetched here
 * by signed link and packed in the browser. "Report only" saves just the report.
 */
function MonthEndDownload({
  id,
  url,
  fileName,
  invoiceCount,
}: {
  id: Id<"exportJobs">;
  url: string;
  fileName: string;
  invoiceCount: number;
}) {
  const convex = useConvex();
  const [progress, setProgress] = useState<string | null>(null);
  const zipName = fileName.replace(/\.[a-z]+$/, ".zip");

  async function download() {
    setProgress("Preparing…");
    try {
      const [report, links] = await Promise.all([
        fetch(url).then(async (response) => {
          if (!response.ok) throw new Error(`Download failed (${response.status}).`);
          return new Uint8Array(await response.arrayBuffer());
        }),
        convex.query(api.dataExports.invoiceFiles, { jobId: id }),
      ]);
      const entries: Array<{ path: string; data: Uint8Array }> = [{ path: fileName, data: report }];
      const missing = [...links.missing];
      let done = 0;
      const queue = [...links.files];
      const worker = async () => {
        for (let file = queue.shift(); file; file = queue.shift()) {
          try {
            const response = await fetch(file.url);
            if (!response.ok) throw new Error(String(response.status));
            entries.push({ path: file.path, data: new Uint8Array(await response.arrayBuffer()) });
          } catch {
            missing.push(file.path);
          }
          done += 1;
          setProgress(`Invoices ${done}/${links.files.length}`);
        }
      };
      await Promise.all(Array.from({ length: Math.min(4, queue.length) }, worker));
      if (missing.length > 0) {
        const note = `These invoices could not be included. Open them from the Invoices page in Nidus:\r\n\r\n${missing.join("\r\n")}\r\n`;
        entries.push({ path: "invoices/MISSING.txt", data: new TextEncoder().encode(note) });
      }
      entries.sort((left, right) => (left.path === fileName ? -1 : right.path === fileName ? 1 : left.path.localeCompare(right.path)));
      const zip = zipStored(entries);
      saveBlob(new Blob([zip as Uint8Array<ArrayBuffer>], { type: "application/zip" }), zipName);
      if (missing.length > 0) {
        toast.warning(`${missing.length} invoice${missing.length === 1 ? "" : "s"} could not be included. See invoices/MISSING.txt.`);
      }
    } catch (error) {
      toast.error(readConvexError(error, "Could not download the report with its invoices."));
    } finally {
      setProgress(null);
    }
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={() => void download()}
        disabled={progress !== null}
        title={zipName}
        data-export-id={id}
      >
        {progress ? <Spinner /> : <Download />}
        {progress ?? `Download with ${invoiceCount} invoice${invoiceCount === 1 ? "" : "s"}`}
      </Button>
      <DownloadButton id={id} url={url} fileName={fileName} label="Report only" variant="ghost" />
    </div>
  );
}

/**
 * Fetch the file and save it under its export name (a cross-origin link
 * would save it under the storage id). If the fetch fails, open the link.
 */
function DownloadButton({
  id,
  url,
  fileName,
  label = "Download",
  variant = "outline",
}: {
  id: Id<"exportJobs">;
  url: string;
  fileName: string;
  label?: string;
  variant?: "outline" | "ghost";
}) {
  const [busy, setBusy] = useState(false);
  async function download() {
    setBusy(true);
    try {
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error(`Download failed (${response.status}).`);
      }
      saveBlob(await response.blob(), fileName);
    } catch {
      window.open(url, "_blank", "noopener");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Button
      type="button"
      size="sm"
      variant={variant}
      onClick={() => void download()}
      disabled={busy}
      title={fileName}
      data-export-id={id}
    >
      {busy ? <Spinner /> : <Download />}
      {label}
    </Button>
  );
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
