import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { formatMinor, formatMinutes, readConvexError } from "@itam/shared";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { ChevronLeft, ChevronRight, FileDown, Plus, Send, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "~/components/confirm-dialog";
import { TimeTable } from "~/components/entry-tables";
import { PageSkeleton } from "~/components/loading";
import { Page, PageHeader, StatGrid, StatTile, Toolbar } from "~/components/page-kit";
import { ModuleOff, formatDay, shiftDay, todayDay, weekStart } from "~/components/projects-kit";
import { TimeEntryForm, draftFromEntry, newTimeDraft, type TimeDraft } from "~/components/time-entry-form";
import { Button } from "~/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "~/components/ui/dialog";
import { Tabs, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { useFeature } from "~/lib/features";

export const Route = createFileRoute("/_app/time")({
  head: () => ({ meta: [{ title: "Time · Nidus" }] }),
  component: TimePage,
});

function TimePage() {
  const on = useFeature("timeLog");
  if (on === undefined) return <PageSkeleton variant="list" label="Loading time…" />;
  if (!on) return <ModuleOff feature="timeLog" />;
  return <Timesheet />;
}

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function Timesheet() {
  const config = useQuery(api.timeEntries.config, {});
  const [who, setWho] = useState<"mine" | "all">("mine");
  const [week, setWeek] = useState(() => weekStart(todayDay()));
  const days = Array.from({ length: 7 }, (_, index) => shiftDay(week, index));
  const listed = useQuery(api.timeEntries.list, config ? { who, from: days[0], to: days[6] } : "skip");
  const decide = useMutation(api.timeEntries.decide);
  const remove = useMutation(api.timeEntries.remove);
  const [editing, setEditing] = useState<TimeDraft | null>(null);
  if (config === undefined) return <PageSkeleton variant="list" label="Loading time…" />;

  const perDay = new Map<string, number>();
  for (const entry of listed?.entries ?? []) {
    if (entry.status !== "rejected") perDay.set(entry.day, (perDay.get(entry.day) ?? 0) + entry.minutes);
  }
  const drafts = (listed?.entries ?? []).filter((entry) => who === "mine" && (entry.status === "draft" || entry.status === "rejected"));
  const editingEntry = editing?.entryId ? listed?.entries.find((entry) => entry.id === editing.entryId) : null;

  return (
    <Page>
      <PageHeader
        title="Time"
        description="Hours logged on work and projects, one week at a time."
        actions={
          <>
            {config.canManage ? (
              <Button asChild variant="outline">
                <Link to="/exports" search={{ kind: "time_entries" }}>
                  <FileDown />
                  Export
                </Link>
              </Button>
            ) : null}
            <Button asChild variant="outline">
              <Link to="/exports" search={{ kind: "time_report" }}>
                <FileDown />
                My report
              </Link>
            </Button>
            {config.approvals && drafts.length > 0 ? (
              <Button
                type="button"
                variant="outline"
                onClick={() =>
                  void decide({ entryIds: drafts.map((entry) => entry.id), decision: "submit" })
                    .then((result) => toast.success(`Submitted ${result.changed} entr${result.changed === 1 ? "y" : "ies"}.`))
                    .catch((error: unknown) => toast.error(readConvexError(error, "Could not submit.")))
                }
              >
                <Send />
                Submit week
              </Button>
            ) : null}
            <Button type="button" onClick={() => setEditing(newTimeDraft(undefined, todayDay() >= days[0]! && todayDay() <= days[6]! ? todayDay() : days[0]))}>
              <Plus />
              Log time
            </Button>
          </>
        }
      />
      <Toolbar>
        {config.canManage ? (
          <Tabs value={who} onValueChange={(value) => setWho(value as "mine" | "all")}>
            <TabsList>
              <TabsTrigger value="mine">Mine</TabsTrigger>
              <TabsTrigger value="all">Everyone</TabsTrigger>
            </TabsList>
          </Tabs>
        ) : null}
        <div className="flex flex-wrap items-center gap-1">
          <Button type="button" variant="outline" size="icon" aria-label="Previous week" onClick={() => setWeek(shiftDay(week, -7))}>
            <ChevronLeft />
          </Button>
          <span className="min-w-0 px-1 text-center text-xs font-medium sm:min-w-48 sm:text-sm">
            {formatDay(days[0])} – {formatDay(days[6])}
          </span>
          <Button type="button" variant="outline" size="icon" aria-label="Next week" onClick={() => setWeek(shiftDay(week, 7))}>
            <ChevronRight />
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={() => setWeek(weekStart(todayDay()))}>
            This week
          </Button>
        </div>
      </Toolbar>

      <div className="grid grid-cols-7 gap-0.5 rounded-lg border p-1.5 text-center text-xs sm:gap-1 sm:p-2 sm:text-sm">
        {days.map((day, index) => (
          <button
            key={day}
            type="button"
            className="flex min-w-0 flex-col gap-0.5 rounded-md px-0.5 py-1.5 hover:bg-muted sm:p-2"
            onClick={() => setEditing(newTimeDraft(undefined, day))}
            aria-label={`Log time on ${formatDay(day)}`}
          >
            <span className="truncate text-[11px] text-muted-foreground sm:text-xs">
              {WEEKDAYS[index]} {Number(day.slice(8))}
            </span>
            <span className="truncate font-medium tabular-nums">{perDay.get(day) ? formatMinutes(perDay.get(day)!) : "—"}</span>
          </button>
        ))}
      </div>

      {listed ? (
        <StatGrid>
          <StatTile label="This week" value={formatMinutes(listed.totals.minutes)} hint={`${formatMinutes(listed.totals.countedMinutes)} approved`} />
          <StatTile label="Billable" value={formatMinutes(listed.totals.billableMinutes)} />
          {listed.totals.cost.map((row) => (
            <StatTile key={row.currency} label="Labor cost" value={formatMinor(row.amountMinor, row.currency)} hint="Approved time" />
          ))}
        </StatGrid>
      ) : null}

      <TimeTable
        entries={listed?.entries}
        showPerson={who === "all"}
        empty="No time logged this week."
        onOpen={(id) => {
          const entry = listed?.entries.find((row) => row.id === id);
          if (entry) setEditing(draftFromEntry(entry));
        }}
      />

      <Dialog open={editing !== null} onOpenChange={(open) => (open ? null : setEditing(null))}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editing?.entryId ? "Edit time" : "Log time"}</DialogTitle>
          </DialogHeader>
          {editing ? <TimeEntryForm key={editing.entryId ?? editing.day} initial={editing} onDone={() => setEditing(null)} /> : null}
          {editingEntry?.editable ? (
            <ConfirmDialog
              destructive
              title="Delete time entry?"
              description="This permanently removes the logged time entry."
              confirmLabel="Delete entry"
              trigger={
                <Button type="button" variant="ghost" className="self-start text-destructive">
                  <Trash2 />
                  Delete entry
                </Button>
              }
              onConfirm={async () => {
                try {
                  await remove({ entryId: editingEntry.id as Id<"timeEntries"> });
                  toast.success("Entry deleted.");
                  setEditing(null);
                } catch (error) {
                  toast.error(readConvexError(error, "Could not delete the entry."));
                  return false;
                }
              }}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </Page>
  );
}
