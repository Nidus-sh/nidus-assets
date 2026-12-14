/**
 * Scheduled reports (#71) on the Exports page: the person's own schedules,
 * and the dialog that creates or edits one. Days and hours are in the
 * company time zone (UTC until an admin sets one on the Finance page); each
 * hour also shows the viewer's local time when that differs.
 */
import { api } from "@itam/convex/api";
import { useMyAccess } from "~/components/access-gate";
import type { Id } from "@itam/convex/dataModel";
import {
  ASSET_STATUS_LABELS,
  ASSET_STATUSES,
  EXPORT_FORMAT_LABELS,
  EXPORT_KIND_LABELS,
  exportFormatsFor,
  exportUsesPeriod,
  REPORT_MAX_DAY_OF_MONTH,
  REPORT_NAME_MAX,
  WEEKDAY_NAMES,
  DEFAULT_TIME_ZONE,
  exportHasArchived,
  zonedParts,
  zonedToUtc,
  readConvexError,
  type AssetStatus,
  type ExportFormat,
  type ExportKind,
  type ReportFrequency,
} from "@itam/shared";
import { useMutation, useQuery } from "convex/react";
import { CalendarClock, Pencil, Play, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { CheckField } from "~/components/check-field";
import { TableSkeleton } from "~/components/loading";
import { OptionSelect } from "~/components/option-select";
import { Section, TableFrame, TableMessage, formatWhen } from "~/components/page-kit";
import { ToneBadge } from "~/components/status-badges";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Button } from "~/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "~/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Spinner } from "~/components/ui/spinner";
import { Switch } from "~/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";

export type ScheduleDraft = {
  id?: Id<"reportSchedules">;
  name: string;
  kind: ExportKind;
  format: ExportFormat;
  includeArchived: boolean;
  assetStatus: AssetStatus | "";
  frequency: ReportFrequency;
  dayOfWeek: number;
  dayOfMonth: number;
  hourUtc: number;
  emailOwner: boolean;
  enabled: boolean;
};

export function newScheduleDraft(kind: ExportKind, overrides: Partial<ScheduleDraft> = {}): ScheduleDraft {
  // Default: 08:00 company time, Monday (weekly) or the 1st (monthly).
  // A month-end report (#72) runs on the 1st and covers the month before.
  return {
    name: "",
    kind,
    format: "xlsx",
    includeArchived: false,
    assetStatus: "",
    frequency: exportUsesPeriod(kind) ? "monthly" : "weekly",
    dayOfWeek: 1,
    dayOfMonth: 1,
    hourUtc: 8,
    emailOwner: true,
    enabled: true,
    ...overrides,
  };
}

/** "06:00 America/Chicago · 7:00 AM your time" (your time omitted when it is the same clock). */
function hourLabel(hour: number, timeZone: string) {
  const today = zonedParts(Date.now(), timeZone);
  const at = new Date(zonedToUtc(timeZone, today.year, today.month - 1, today.day, hour));
  const company = `${String(hour).padStart(2, "0")}:00 ${timeZone}`;
  if (at.getHours() === hour && at.getMinutes() === 0) return company;
  return `${company} · ${at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })} your time`;
}

function formatNext(ms: number) {
  return new Date(ms).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export function ScheduledReports({ kinds, onCreate }: { kinds: ExportKind[]; onCreate: (draft: ScheduleDraft) => void }) {
  const listed = useQuery(api.reportSchedules.listMine, {});
  const update = useMutation(api.reportSchedules.update);
  const runNow = useMutation(api.reportSchedules.runNow);
  const remove = useMutation(api.reportSchedules.remove);
  const [busy, setBusy] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<{ id: Id<"reportSchedules">; name: string } | null>(null);
  const schedules = listed?.schedules ?? [];
  const atLimit = listed !== undefined && schedules.length >= listed.limit;

  async function act(id: string, run: () => Promise<unknown>, done: string, fallback: string) {
    setBusy(id);
    try {
      await run();
      toast.success(done);
    } catch (error) {
      toast.error(readConvexError(error, fallback));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Section
      title="Scheduled reports"
      description="Reports that build themselves weekly or monthly. Each run lands in your recent exports and your inbox; turn on email to get a link too."
      actions={
        <Button type="button" variant="outline" size="sm" disabled={atLimit} onClick={() => onCreate(newScheduleDraft(kinds[0]!))}>
          <Plus />
          Schedule a report
        </Button>
      }
    >
      <TableFrame className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Report</TableHead>
              <TableHead>Schedule</TableHead>
              <TableHead>Next run</TableHead>
              <TableHead>Last run</TableHead>
              <TableHead className="w-16">On</TableHead>
              <TableHead className="text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {listed === undefined ? (
              <TableSkeleton colSpan={6} label="Loading…" />
            ) : schedules.length === 0 ? (
              <TableMessage colSpan={6}>No scheduled reports yet. Schedule one from a module above.</TableMessage>
            ) : (
              schedules.map((row) => {
                const draft: ScheduleDraft = {
                  id: row.id,
                  name: row.name,
                  kind: row.kind,
                  format: row.format,
                  includeArchived: row.includeArchived,
                  assetStatus: row.assetStatus ?? "",
                  frequency: row.frequency,
                  dayOfWeek: row.dayOfWeek ?? 1,
                  dayOfMonth: row.dayOfMonth ?? 1,
                  hourUtc: row.hourUtc,
                  emailOwner: row.emailOwner,
                  enabled: row.enabled,
                };
                const { id: _id, enabled: _enabled, ...fields } = draft;
                const payload = { ...fields, assetStatus: fields.assetStatus || undefined };
                return (
                  <TableRow key={row.id}>
                    <TableCell>
                      <div className="font-medium">{row.name}</div>
                      <div className="text-xs text-muted-foreground">
                        {[
                          EXPORT_KIND_LABELS[row.kind],
                          EXPORT_FORMAT_LABELS[row.format],
                          row.assetStatus ? ASSET_STATUS_LABELS[row.assetStatus] : null,
                          row.includeArchived ? "With archived" : null,
                          row.emailOwner ? "Emailed" : null,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </div>
                    </TableCell>
                    <TableCell className="text-sm">{row.cadence}</TableCell>
                    <TableCell className="text-sm">{row.nextRunAt ? formatNext(row.nextRunAt) : "Paused"}</TableCell>
                    <TableCell className="max-w-64 text-sm whitespace-normal">
                      {row.lastRunAt === null ? (
                        <span className="text-muted-foreground">Not yet</span>
                      ) : (
                        <div className="flex flex-col gap-1">
                          <span className="flex items-center gap-2">
                            {formatWhen(row.lastRunAt)}
                            {row.lastStatus === "ready" ? (
                              <ToneBadge tone="good">Ready</ToneBadge>
                            ) : row.lastStatus === "failed" ? (
                              <ToneBadge tone="bad">Failed</ToneBadge>
                            ) : row.lastStatus === "skipped" ? (
                              <ToneBadge tone="warn">Skipped</ToneBadge>
                            ) : null}
                          </span>
                          {row.lastError ? <span className="text-xs text-muted-foreground">{row.lastError}</span> : null}
                        </div>
                      )}
                    </TableCell>
                    <TableCell>
                      <Switch
                        aria-label={row.enabled ? `Pause ${row.name}` : `Resume ${row.name}`}
                        checked={row.enabled}
                        disabled={busy === row.id || (!row.enabled && !row.allowed)}
                        onCheckedChange={(enabled) =>
                          void act(
                            row.id,
                            () => update({ scheduleId: row.id, enabled, ...payload }),
                            enabled ? "Schedule resumed." : "Schedule paused.",
                            "Could not change the schedule.",
                          )
                        }
                      />
                    </TableCell>
                    <TableCell>
                      <div className="flex justify-end gap-1">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="size-8"
                          aria-label={`Run ${row.name} now`}
                          title="Run now"
                          disabled={busy === row.id || !row.allowed}
                          onClick={() =>
                            void act(row.id, () => runNow({ scheduleId: row.id }), "Report started. It appears below when it is ready.", "Could not run the report.")
                          }
                        >
                          {busy === row.id ? <Spinner /> : <Play />}
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="size-8"
                          aria-label={`Edit ${row.name}`}
                          title="Edit"
                          disabled={!row.allowed}
                          onClick={() => onCreate(draft)}
                        >
                          <Pencil />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="size-8"
                          aria-label={`Delete ${row.name}`}
                          title="Delete"
                          onClick={() => setDeleting({ id: row.id, name: row.name })}
                        >
                          <Trash2 />
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
      </TableFrame>
      {atLimit ? (
        <p className="text-sm text-muted-foreground">You have {listed?.limit} scheduled reports, the most one person can keep.</p>
      ) : null}

      <AlertDialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {deleting?.name}?</AlertDialogTitle>
            <AlertDialogDescription>It stops running. Files it already made stay in your recent exports until they expire.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                const target = deleting;
                if (target) void act(target.id, () => remove({ scheduleId: target.id }), "Scheduled report deleted.", "Could not delete it.");
              }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Section>
  );
}

export function ScheduleDialog({
  draft,
  kinds,
  onClose,
}: {
  draft: ScheduleDraft | null;
  kinds: ExportKind[];
  onClose: () => void;
}) {
  return (
    <Dialog open={draft !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{draft?.id ? "Edit scheduled report" : "Schedule a report"}</DialogTitle>
          <DialogDescription>It runs as you, with what you can see when it runs. If you lose access, it pauses and tells you.</DialogDescription>
        </DialogHeader>
        {draft ? <ScheduleForm key={draft.id ?? draft.kind} initial={draft} kinds={kinds} onDone={onClose} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function ScheduleForm({ initial, kinds, onDone }: { initial: ScheduleDraft; kinds: ExportKind[]; onDone: () => void }) {
  const create = useMutation(api.reportSchedules.create);
  const update = useMutation(api.reportSchedules.update);
  const access = useMyAccess();
  const timeZone = access?.company?.timeZone ?? DEFAULT_TIME_ZONE;
  const [draft, setDraft] = useState(initial);
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof ScheduleDraft>(key: K, value: ScheduleDraft[K]) => setDraft((current) => ({ ...current, [key]: value }));
  const monthly = exportUsesPeriod(draft.kind);
  const formats = exportFormatsFor(draft.kind);
  function setKind(kind: ExportKind) {
    setDraft((current) => ({
      ...current,
      kind,
      format: exportFormatsFor(kind).includes(current.format) ? current.format : exportFormatsFor(kind)[0]!,
      ...(exportUsesPeriod(kind) ? { frequency: "monthly" as const } : {}),
    }));
  }

  async function submit() {
    const fields = {
      name: draft.name,
      kind: draft.kind,
      format: draft.format,
      includeArchived: exportHasArchived(draft.kind) && draft.includeArchived,
      ...(draft.kind === "assets" && draft.assetStatus ? { assetStatus: draft.assetStatus } : {}),
      frequency: draft.frequency,
      ...(draft.frequency === "weekly" ? { dayOfWeek: draft.dayOfWeek } : { dayOfMonth: draft.dayOfMonth }),
      hourUtc: draft.hourUtc,
      emailOwner: draft.emailOwner,
    };
    setBusy(true);
    try {
      if (draft.id) {
        await update({ scheduleId: draft.id, enabled: draft.enabled, ...fields });
        toast.success("Scheduled report saved.");
      } else {
        await create(fields);
        toast.success("Report scheduled.");
      }
      onDone();
    } catch (error) {
      toast.error(readConvexError(error, "Could not save the scheduled report."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <Field>
        <FieldLabel htmlFor="schedule-name">Name</FieldLabel>
        <Input
          id="schedule-name"
          value={draft.name}
          maxLength={REPORT_NAME_MAX}
          placeholder={`${EXPORT_KIND_LABELS[draft.kind]} report`}
          autoComplete="off"
          onChange={(event) => set("name", event.target.value)}
        />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="schedule-kind">Data</FieldLabel>
          <OptionSelect
            id="schedule-kind"
            value={draft.kind}
            onValueChange={(value) => setKind(value as ExportKind)}
            options={kinds.map((kind) => ({ value: kind, label: EXPORT_KIND_LABELS[kind] }))}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="schedule-format">Format</FieldLabel>
          <OptionSelect
            id="schedule-format"
            value={draft.format}
            onValueChange={(value) => set("format", value as ExportFormat)}
            options={formats.map((format) => ({ value: format, label: EXPORT_FORMAT_LABELS[format] }))}
          />
        </Field>
      </div>
      {draft.kind === "assets" ? (
        <Field>
          <FieldLabel htmlFor="schedule-status">Asset status</FieldLabel>
          <OptionSelect
            id="schedule-status"
            value={draft.assetStatus}
            onValueChange={(value) => set("assetStatus", value as AssetStatus | "")}
            options={[{ value: "", label: "Any status" }, ...ASSET_STATUSES.map((status) => ({ value: status, label: ASSET_STATUS_LABELS[status] }))]}
          />
        </Field>
      ) : null}
      {monthly ? (
        <p className="text-sm text-muted-foreground">
          Each run covers the whole calendar month before it. Run it on the 1st to get last month as soon as it closes.
        </p>
      ) : null}
      {exportHasArchived(draft.kind) ? (
        <CheckField
          id="schedule-archived"
          label="Include archived"
          checked={draft.includeArchived}
          onCheckedChange={(value) => set("includeArchived", value)}
        />
      ) : null}
      <div className="grid gap-4 sm:grid-cols-3">
        <Field>
          <FieldLabel htmlFor="schedule-frequency">Repeats</FieldLabel>
          <OptionSelect
            id="schedule-frequency"
            value={draft.frequency}
            onValueChange={(value) => set("frequency", value as ReportFrequency)}
            options={
              monthly
                ? [{ value: "monthly", label: "Monthly" }]
                : [
                    { value: "weekly", label: "Weekly" },
                    { value: "monthly", label: "Monthly" },
                  ]
            }
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="schedule-day">{draft.frequency === "weekly" ? "Day" : "Day of month"}</FieldLabel>
          {draft.frequency === "weekly" ? (
            <OptionSelect
              id="schedule-day"
              value={String(draft.dayOfWeek)}
              onValueChange={(value) => set("dayOfWeek", Number(value))}
              options={WEEKDAY_NAMES.map((name, index) => ({ value: String(index), label: name }))}
            />
          ) : (
            <OptionSelect
              id="schedule-day"
              value={String(draft.dayOfMonth)}
              onValueChange={(value) => set("dayOfMonth", Number(value))}
              options={Array.from({ length: REPORT_MAX_DAY_OF_MONTH }, (_, index) => ({
                value: String(index + 1),
                label: String(index + 1),
              }))}
            />
          )}
        </Field>
        <Field>
          <FieldLabel htmlFor="schedule-hour">Time</FieldLabel>
          <OptionSelect
            id="schedule-hour"
            value={String(draft.hourUtc)}
            onValueChange={(value) => set("hourUtc", Number(value))}
            options={Array.from({ length: 24 }, (_, hour) => ({ value: String(hour), label: hourLabel(hour, timeZone) }))}
          />
        </Field>
      </div>
      <Field>
        <CheckField
          id="schedule-email"
          label="Email me a link when it is ready"
          checked={draft.emailOwner}
          onCheckedChange={(value) => set("emailOwner", value)}
        />
        <FieldDescription>Failures always reach your inbox. Monthly reports run on day 1 to 28 so every month has the day.</FieldDescription>
      </Field>
      <div className="flex justify-end">
        <Button type="submit" disabled={busy}>
          {busy ? <Spinner /> : <CalendarClock />}
          {draft.id ? "Save" : "Schedule"}
        </Button>
      </div>
    </form>
  );
}
