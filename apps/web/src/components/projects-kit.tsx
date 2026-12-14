import { api } from "@itam/convex/api";
import { useMyAccess } from "~/components/access-gate";
import type { Id } from "@itam/convex/dataModel";
import {
  COMPANY_FEATURE_DETAILS,
  DISTANCE_UNIT_LABELS,
  ENTRY_STATUS_LABELS,
  PROJECT_STATUS_LABELS,
  type CompanyFeature,
  type DistanceUnit,
  type EntryStatus,
  type ProjectStatus,
} from "@itam/shared";
import { Link } from "@tanstack/react-router";
import { useQuery } from "convex/react";
import { OptionSelect } from "~/components/option-select";
import { ToneBadge, type Tone } from "~/components/status-badges";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";

const PROJECT_TONES: Record<ProjectStatus, Tone> = {
  planned: "neutral",
  active: "info",
  on_hold: "warn",
  done: "good",
  cancelled: "muted",
};

export function ProjectStatusBadge({ status }: { status: ProjectStatus }) {
  return <ToneBadge tone={PROJECT_TONES[status]}>{PROJECT_STATUS_LABELS[status]}</ToneBadge>;
}

const ENTRY_TONES: Record<EntryStatus, Tone> = {
  draft: "neutral",
  submitted: "info",
  approved: "good",
  rejected: "bad",
  paid: "muted",
};

export function EntryStatusBadge({ status }: { status: EntryStatus }) {
  return <ToneBadge tone={ENTRY_TONES[status]}>{ENTRY_STATUS_LABELS[status]}</ToneBadge>;
}

export function formatDistance(value: number, unit: DistanceUnit) {
  return `${value.toLocaleString(undefined, { maximumFractionDigits: 1 })} ${DISTANCE_UNIT_LABELS[unit].short}`;
}

/** "2026-03-04" → "Mar 4, 2026" without a time zone shift. */
export function formatDay(day: string | null | undefined) {
  if (!day) return null;
  const [year, month, date] = day.split("-").map(Number);
  return new Date(Date.UTC(year!, month! - 1, date!)).toLocaleDateString([], {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

/** Today as a local calendar day. */
export function todayDay() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

export function shiftDay(day: string, days: number) {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(Date.UTC(year!, month! - 1, date! + days)).toISOString().slice(0, 10);
}

/** Monday of the week a day falls in. */
export function weekStart(day: string) {
  const [year, month, date] = day.split("-").map(Number);
  const weekday = new Date(Date.UTC(year!, month! - 1, date!)).getUTCDay();
  return shiftDay(day, -((weekday + 6) % 7));
}

/** Shown in place of a page whose module is off. */
export function ModuleOff({ feature }: { feature: CompanyFeature }) {
  const access = useMyAccess();
  const admin = access?.permissions.includes("admin.access") ?? false;
  return (
    <Alert>
      <AlertTitle>{COMPANY_FEATURE_DETAILS[feature].label} is off</AlertTitle>
      <AlertDescription>
        {admin ? (
          <>
            Turn it on in{" "}
            <Link to="/admin/features" className="text-primary hover:underline">
              Administration → Features
            </Link>
            .
          </>
        ) : (
          "An admin can turn it on for your company."
        )}
      </AlertDescription>
    </Alert>
  );
}

/** Open projects, for trips, time and stock issues. Needs Projects on. */
export function ProjectSelect({
  id,
  value,
  onValueChange,
  noneLabel = "No project",
  includeProjectId,
  required,
}: {
  id?: string;
  value: string;
  onValueChange: (value: string) => void;
  noneLabel?: string;
  includeProjectId?: Id<"projects"> | null;
  required?: boolean;
}) {
  const options = useQuery(api.projects.options, includeProjectId ? { includeProjectId } : {});
  return (
    <OptionSelect
      id={id}
      value={value}
      onValueChange={onValueChange}
      placeholder={options === undefined ? "Loading projects…" : "Choose a project"}
      options={[
        ...(required ? [] : [{ value: "", label: noneLabel }]),
        ...(options?.options ?? []).map((row) => ({ value: row.id, label: row.code ? `${row.name} (${row.code})` : row.name })),
      ]}
    />
  );
}
