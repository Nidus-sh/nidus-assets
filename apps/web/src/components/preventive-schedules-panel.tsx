import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  PM_INTERVAL_UNITS,
  PM_INTERVAL_UNIT_LABELS,
  readConvexError,
  type PmIntervalUnit,
} from "@itam/shared";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { CalendarSync, CheckCircle2, Pause, Play, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { CheckField } from "~/components/check-field";
import { ConfirmDialog } from "~/components/confirm-dialog";
import { ItemSearchPicker, type ItemHit } from "~/components/item-search-picker";
import { OptionSelect } from "~/components/option-select";
import { Section, StatGrid, StatTile, TableFrame, TableMessage } from "~/components/page-kit";
import { formatDay, todayDay } from "~/components/projects-kit";
import { ToneBadge } from "~/components/status-badges";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "~/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { Textarea } from "~/components/ui/textarea";
import { VendorInput } from "~/components/vendor-picker";

export function PreventiveSchedulesPanel() {
  const [includeInactive, setIncludeInactive] = useState(false);
  const [creating, setCreating] = useState(false);
  const data = useQuery(api.preventiveMaintenance.list, { includeInactive });
  const setActive = useMutation(api.preventiveMaintenance.setActive);
  const completeNow = useMutation(api.preventiveMaintenance.completeNow);
  const remove = useMutation(api.preventiveMaintenance.remove);

  return (
    <Section
      title="Preventive maintenance schedules"
      description="Recurring inspections and service intervals for assets or whole categories. Due schedules open records ahead of time and can pause overdue loaners."
      actions={
        <div className="flex flex-wrap items-center gap-3">
          <CheckField
            id="pm-include-paused"
            label="Show paused"
            checked={includeInactive}
            onCheckedChange={setIncludeInactive}
          />
          {data?.canManage ? (
            <Button type="button" size="sm" variant="outline" onClick={() => setCreating(true)}>
              <Plus />
              New schedule
            </Button>
          ) : null}
        </div>
      }
    >
      {data ? (
        <StatGrid>
          <StatTile label="Active schedules" value={data.summary.active} />
          <StatTile
            label="Overdue"
            value={data.summary.overdue}
            tone={data.summary.overdue > 0 ? "bad" : "good"}
          />
          <StatTile
            label="Due soon"
            value={data.summary.dueSoon}
            tone={data.summary.dueSoon > 0 ? "warn" : undefined}
          />
          <StatTile
            label="PM compliance"
            value={`${data.summary.compliantPct}%`}
            tone={data.summary.compliantPct === 100 ? "good" : data.summary.compliantPct >= 80 ? "warn" : "bad"}
          />
        </StatGrid>
      ) : null}

      <TableFrame>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Schedule</TableHead>
              <TableHead>Target</TableHead>
              <TableHead className="hidden sm:table-cell">Cadence</TableHead>
              <TableHead>Next due</TableHead>
              <TableHead className="text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data === undefined ? (
              <TableMessage colSpan={5}>Loading schedules…</TableMessage>
            ) : data.schedules.length === 0 ? (
              <TableMessage colSpan={5}>
                <span className="inline-flex items-center gap-2">
                  <CalendarSync className="size-4 text-muted-foreground" />
                  No preventive maintenance schedules yet.
                </span>
              </TableMessage>
            ) : (
              data.schedules.map((row) => (
                <TableRow key={row.id}>
                  <TableCell>
                    <div className="flex flex-wrap items-center gap-2 font-medium">
                      <span>{row.title}</span>
                      {!row.isActive ? <ToneBadge tone="muted">Paused</ToneBadge> : null}
                      {row.blockLoanersWhenOverdue ? (
                        <ToneBadge tone="info">Blocks overdue loaners</ToneBadge>
                      ) : null}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {[
                        row.defaultVendor,
                        row.checklistSteps.length > 0 ? `${row.checklistSteps.length} checklist steps` : null,
                      ]
                        .filter(Boolean)
                        .join(" · ") || "—"}
                    </div>
                  </TableCell>
                  <TableCell className="text-sm">
                    {row.targetType === "asset" && row.assetId ? (
                      <Link
                        to="/assets/$assetId"
                        params={{ assetId: row.assetId }}
                        className="font-medium text-primary hover:underline"
                      >
                        <span className="font-mono text-xs">{row.assetTag}</span>
                        {row.assetName ? ` · ${row.assetName}` : ""}
                      </Link>
                    ) : (
                      <span>Category: {row.categoryName ?? "—"}</span>
                    )}
                  </TableCell>
                  <TableCell className="hidden text-sm text-muted-foreground sm:table-cell">
                    Every {row.intervalValue} {row.intervalUnit} (lead {row.leadDays}d)
                  </TableCell>
                  <TableCell>
                    <ToneBadge tone={row.overdue ? "bad" : row.dueSoon ? "warn" : "good"}>
                      {row.overdue ? `Overdue · ${formatDay(row.nextDueDay)}` : formatDay(row.nextDueDay)}
                    </ToneBadge>
                  </TableCell>
                  <TableCell className="text-right">
                    {data.canManage ? (
                      <div className="flex flex-wrap justify-end gap-1.5">
                        {row.isActive ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              void completeNow({ scheduleId: row.id })
                                .then((res) => toast.success(`Completed. Next due ${res.nextDueDay}.`))
                                .catch((e: unknown) => toast.error(readConvexError(e, "Could not complete schedule.")));
                            }}
                          >
                            <CheckCircle2 />
                            Complete
                          </Button>
                        ) : null}
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          aria-label={row.isActive ? "Pause schedule" : "Resume schedule"}
                          onClick={() => {
                            void setActive({ scheduleId: row.id, isActive: !row.isActive })
                              .then(() => toast.success(row.isActive ? "Schedule paused." : "Schedule resumed."))
                              .catch((e: unknown) => toast.error(readConvexError(e, "Could not update schedule.")));
                          }}
                        >
                          {row.isActive ? <Pause /> : <Play />}
                        </Button>
                        <ConfirmDialog
                          trigger={
                            <Button type="button" size="sm" variant="ghost" aria-label={`Delete ${row.title}`}>
                              <Trash2 />
                            </Button>
                          }
                          title={`Delete "${row.title}"?`}
                          description="This removes the recurring schedule. Completed maintenance records stay in history."
                          confirmLabel="Delete"
                          destructive
                          onConfirm={async () => {
                            try {
                              await remove({ scheduleId: row.id });
                              toast.success("Schedule deleted.");
                            } catch (e) {
                              toast.error(readConvexError(e, "Could not delete schedule."));
                              return false;
                            }
                          }}
                        />
                      </div>
                    ) : null}
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </TableFrame>

      <Dialog open={creating} onOpenChange={setCreating}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>New preventive maintenance schedule</DialogTitle>
            <DialogDescription>Set an interval and checklist for an asset or a category.</DialogDescription>
          </DialogHeader>
          {creating ? (
            <ScheduleForm
              canCategory={data?.canManageCategorySchedules ?? false}
              onDone={() => setCreating(false)}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </Section>
  );
}

function ScheduleForm({ canCategory, onDone }: { canCategory: boolean; onDone: () => void }) {
  const save = useMutation(api.preventiveMaintenance.save);
  const categories = useQuery(api.categories.list, canCategory ? {} : "skip");
  const assetCategories = (categories?.categories ?? []).filter((c) => !c.isArchived && c.kind !== "stock");

  const [title, setTitle] = useState("");
  const [targetType, setTargetType] = useState<"asset" | "category">("asset");
  const [asset, setAsset] = useState<ItemHit | null>(null);
  const [categoryId, setCategoryId] = useState("");
  const [intervalValue, setIntervalValue] = useState("6");
  const [intervalUnit, setIntervalUnit] = useState<PmIntervalUnit>("months");
  const [leadDays, setLeadDays] = useState("14");
  const [nextDueDay, setNextDueDay] = useState(todayDay());
  const [vendor, setVendor] = useState("");
  const [vendorId, setVendorId] = useState<Id<"vendors"> | undefined>(undefined);
  const [stepsText, setStepsText] = useState("");
  const [blockLoaners, setBlockLoaners] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit() {
    setBusy(true);
    try {
      const cat = targetType === "category" ? (categoryId || assetCategories[0]?.id) : undefined;
      await save({
        title: title.trim(),
        targetType,
        ...(targetType === "asset" && asset ? { assetId: asset.id as Id<"assets"> } : {}),
        ...(targetType === "category" && cat ? { categoryId: cat as Id<"categories"> } : {}),
        intervalValue: Number(intervalValue),
        intervalUnit,
        leadDays: Number(leadDays),
        nextDueDay,
        checklistSteps: stepsText
          .split("\n")
          .map((s) => s.trim())
          .filter(Boolean),
        defaultVendor: vendor.trim() || undefined,
        ...(vendorId ? { defaultVendorId: vendorId } : {}),
        blockLoanersWhenOverdue: blockLoaners,
      });
      toast.success("Preventive maintenance schedule saved.");
      onDone();
    } catch (error) {
      toast.error(readConvexError(error, "Could not save schedule."));
      setBusy(false);
    }
  }

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <Field>
        <FieldLabel htmlFor="pm-title">Title</FieldLabel>
        <Input
          id="pm-title"
          required
          maxLength={120}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="UPS battery load test, AV projector filter clean…"
        />
      </Field>
      {canCategory ? (
        <Field>
          <FieldLabel>Applies to</FieldLabel>
          <OptionSelect
            value={targetType}
            onValueChange={(v) => setTargetType(v as "asset" | "category")}
            options={[
              { value: "asset", label: "Single asset" },
              { value: "category", label: "Entire asset category" },
            ]}
          />
        </Field>
      ) : null}
      {targetType === "asset" ? (
        <Field>
          <FieldLabel>Asset</FieldLabel>
          <ItemSearchPicker
            kind="asset"
            selected={asset}
            clearable
            placeholder="Search by tag, serial, or name"
            onPick={setAsset}
          />
        </Field>
      ) : (
        <Field>
          <FieldLabel>Category</FieldLabel>
          <OptionSelect
            value={categoryId || assetCategories[0]?.id || ""}
            onValueChange={setCategoryId}
            options={assetCategories.map((c) => ({ value: c.id, label: c.name }))}
          />
        </Field>
      )}
      <div className="grid gap-4 sm:grid-cols-3">
        <Field>
          <FieldLabel htmlFor="pm-int-val">Every</FieldLabel>
          <Input
            id="pm-int-val"
            type="number"
            min={1}
            max={3650}
            required
            value={intervalValue}
            onChange={(e) => setIntervalValue(e.target.value)}
          />
        </Field>
        <Field>
          <FieldLabel>Unit</FieldLabel>
          <OptionSelect
            value={intervalUnit}
            onValueChange={(v) => setIntervalUnit(v as PmIntervalUnit)}
            options={PM_INTERVAL_UNITS.map((u) => ({ value: u, label: PM_INTERVAL_UNIT_LABELS[u] }))}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="pm-lead">Lead days</FieldLabel>
          <Input
            id="pm-lead"
            type="number"
            min={0}
            max={90}
            required
            value={leadDays}
            onChange={(e) => setLeadDays(e.target.value)}
          />
        </Field>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="pm-next">Next due date</FieldLabel>
          <Input id="pm-next" type="date" required value={nextDueDay} onChange={(e) => setNextDueDay(e.target.value)} />
        </Field>
        <Field>
          <FieldLabel htmlFor="pm-vendor">Default vendor (optional)</FieldLabel>
          <VendorInput
            id="pm-vendor"
            value={vendor}
            onChange={(val, id) => {
              setVendor(val);
              setVendorId(id);
            }}
          />
        </Field>
      </div>
      <Field>
        <FieldLabel htmlFor="pm-steps">Checklist steps (one per line, optional)</FieldLabel>
        <Textarea
          id="pm-steps"
          rows={3}
          value={stepsText}
          onChange={(e) => setStepsText(e.target.value)}
          placeholder={"Inspect battery voltage\nClean dust filters\nVerify firmware version"}
        />
        <FieldDescription>Up to 20 steps.</FieldDescription>
      </Field>
      <CheckField
        id="pm-block-loaners"
        label="Pause loaner bookings while overdue"
        checked={blockLoaners}
        onCheckedChange={setBlockLoaners}
      />
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone}>
          Cancel
        </Button>
        <Button
          type="submit"
          disabled={
            busy ||
            !title.trim() ||
            (targetType === "asset" && !asset) ||
            (targetType === "category" && assetCategories.length === 0)
          }
        >
          Save schedule
        </Button>
      </DialogFooter>
    </form>
  );
}
