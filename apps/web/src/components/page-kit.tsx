/**
 * Shared page layout pieces, so every app page has the same shape:
 * header (title, one-line description, actions on the right), an optional
 * row of stat tiles, then content (usually tabs, a toolbar, and a bordered
 * table whose rows open a detail page). Loading states live in ./loading.
 */
import { Search } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { OptionSelect } from "~/components/option-select";
import { Input } from "~/components/ui/input";
import { Skeleton } from "~/components/ui/skeleton";
import { TableCell, TableRow } from "~/components/ui/table";
import { cn } from "~/lib/utils";

export function PageHeader({
  title,
  description,
  actions,
  eyebrow,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  /** Small line above the title, e.g. a back link or an ID. */
  eyebrow?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        {eyebrow ? <div className="mb-1 text-sm text-muted-foreground">{eyebrow}</div> : null}
        <h1 className="truncate text-2xl font-semibold tracking-tight">{title}</h1>
        {description ? <p className="text-sm text-muted-foreground">{description}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
    </div>
  );
}

export function Page({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("flex flex-col gap-6", className)} {...props} />;
}

export function StatGrid({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("grid grid-cols-2 gap-3 lg:grid-cols-4", className)} {...props} />;
}

export function StatTile({
  label,
  value,
  hint,
  tone,
  onClick,
  active,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  tone?: "warn" | "bad" | "good";
  onClick?: () => void;
  active?: boolean;
}) {
  const valueClass =
    tone === "bad"
      ? "text-destructive"
      : tone === "warn"
        ? "text-amber-600 dark:text-amber-400"
        : tone === "good"
          ? "text-emerald-600 dark:text-emerald-400"
          : "";
  const body = (
    <>
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      {value === null || value === undefined ? (
        // Null means the count is still loading: hold the number's space.
        <Skeleton className="my-1 h-7 w-12" aria-label="Loading" />
      ) : (
        <span className={cn("text-2xl font-semibold tabular-nums", valueClass)}>{value}</span>
      )}
      {hint ? <span className="text-xs text-muted-foreground">{hint}</span> : null}
    </>
  );
  const base = "flex flex-col items-start gap-1 rounded-lg border bg-card p-4 text-left";
  if (!onClick) {
    return <div className={base}>{body}</div>;
  }
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        base,
        "transition-colors hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
        active && "border-primary ring-1 ring-primary",
      )}
    >
      {body}
    </button>
  );
}

export function Toolbar({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("flex flex-wrap items-center gap-2", className)} {...props} />;
}

export function SearchInput({
  value,
  onChange,
  placeholder,
  label,
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  label?: string;
  className?: string;
}) {
  return (
    <div className={cn("relative w-full sm:max-w-xs", className)}>
      <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        aria-label={label ?? placeholder}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        className="pl-8"
      />
    </div>
  );
}

/** A toolbar dropdown: full width on phones, a fixed width beside the search on larger screens. */
export function FilterSelect(props: ComponentProps<typeof OptionSelect>) {
  return <OptionSelect {...props} className={cn("w-full sm:w-44", props.className)} />;
}

/** Bordered frame for a full-width table. */
export function TableFrame({ className, ...props }: ComponentProps<"div">) {
  return <div data-slot="table-frame" className={cn("rounded-lg border", className)} {...props} />;
}

/** A single centered row for loading and empty states inside a table body. */
export function TableMessage({ colSpan, children }: { colSpan: number; children: ReactNode }) {
  return (
    <TableRow className="hover:bg-transparent">
      <TableCell colSpan={colSpan} className="py-10 text-center text-sm whitespace-normal text-muted-foreground">
        {children}
      </TableCell>
    </TableRow>
  );
}

const INTERACTIVE_ROW_CHILD_SELECTOR =
  "a, button, input, select, textarea, label, summary, [role='button'], [role='link'], [role='checkbox'], [role='switch'], [role='menuitem'], [contenteditable='true']";

/** True when an event started inside an interactive control nested within a clickable row. */
export function isNestedInteractiveTarget(target: EventTarget | null, currentTarget: EventTarget | null): boolean {
  if (!target || typeof (target as { closest?: unknown }).closest !== "function") {
    return false;
  }
  const match = (target as Element).closest(INTERACTIVE_ROW_CHILD_SELECTOR);
  return match !== null && match !== currentTarget;
}

/** Row props that make a table row open something on click or Enter/Space. */
export function clickableRow(onOpen: () => void, label?: string) {
  return {
    role: "link" as const,
    ...(label ? { "aria-label": label } : {}),
    className: "cursor-pointer",
    tabIndex: 0,
    onClick: (event: React.MouseEvent) => {
      if (event.defaultPrevented || isNestedInteractiveTarget(event.target, event.currentTarget)) {
        return;
      }
      if (typeof window !== "undefined" && window.getSelection()?.toString()) {
        return;
      }
      onOpen();
    },
    onKeyDown: (event: React.KeyboardEvent) => {
      if (event.defaultPrevented || event.target !== event.currentTarget) {
        return;
      }
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        onOpen();
      }
    },
  };
}

/** A titled block inside a detail page or sheet. */
export function Section({
  title,
  description,
  actions,
  children,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("flex flex-col gap-3", className)}>
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="text-sm font-medium">{title}</h2>
          {description ? <p className="text-sm text-muted-foreground">{description}</p> : null}
        </div>
        {actions}
      </div>
      {children}
    </section>
  );
}

/** Label/value pairs, two columns on wider screens. */
export function DetailList({ items, className }: { items: Array<[ReactNode, ReactNode]>; className?: string }) {
  return (
    <dl className={cn("grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2", className)}>
      {items.map(([label, value], index) => (
        <div key={index} className="flex flex-col gap-0.5">
          <dt className="text-xs text-muted-foreground">{label}</dt>
          <dd className="break-words">{value ?? "—"}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Short relative time for recent events, a date for older ones. */
export function formatWhen(timestamp: number) {
  const date = new Date(timestamp);
  const now = new Date();
  const time = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  // Future times (loan due dates, reservations) count calendar days ahead.
  if (timestamp > now.getTime()) {
    const startOf = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
    const ahead = Math.round((startOf(date) - startOf(now)) / 86_400_000);
    if (ahead === 0) return `today ${time}`;
    if (ahead === 1) return `tomorrow ${time}`;
    if (ahead < 7) return `in ${ahead}d`;
    return date.toLocaleDateString([], { month: "short", day: "numeric", year: ahead > 300 ? "numeric" : undefined });
  }
  const days = Math.floor((now.getTime() - timestamp) / 86_400_000);
  if (days < 1) return `today ${time}`;
  if (days < 7) return `${days}d ago`;
  return date.toLocaleDateString([], { month: "short", day: "numeric", year: days > 300 ? "numeric" : undefined });
}

export function formatDate(timestamp: number | null | undefined) {
  if (!timestamp) return null;
  return new Date(timestamp).toLocaleDateString([], { year: "numeric", month: "short", day: "numeric" });
}
