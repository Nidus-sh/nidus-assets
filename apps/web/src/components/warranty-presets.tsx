import { addMonthsUtc } from "@itam/shared";
import { Button } from "~/components/ui/button";

const PRESETS = [
  { label: "+1 yr", months: 12 },
  { label: "+2 yr", months: 24 },
  { label: "+3 yr", months: 36 },
] as const;

function utcIso(ms: number) {
  return new Date(ms).toISOString().slice(0, 10);
}

function parseIsoUtc(value: string | null | undefined): number | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const ms = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isNaN(ms) ? null : ms;
}

/**
 * Quick 1/2/3-year warranty buttons calculated from a purchase or invoice date.
 * Handy for retail purchases (Amazon, B&H, etc.) without a manufacturer API.
 */
export function WarrantyPresetButtons({
  baseDate,
  onPick,
  label = "From purchase date:",
}: {
  /** YYYY-MM-DD string or UTC ms timestamp. */
  baseDate: string | number | null | undefined;
  onPick: (isoDate: string) => void;
  label?: string;
}) {
  const baseMs = typeof baseDate === "number" ? baseDate : parseIsoUtc(baseDate);
  if (baseMs === null || !Number.isFinite(baseMs)) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5 pt-1">
      <span className="text-xs text-muted-foreground">{label}</span>
      {PRESETS.map((preset) => (
        <Button
          key={preset.months}
          type="button"
          variant="outline"
          size="sm"
          className="h-6 px-2 text-xs"
          onClick={() => onPick(utcIso(addMonthsUtc(baseMs, preset.months)))}
        >
          {preset.label}
        </Button>
      ))}
    </div>
  );
}
