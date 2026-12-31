/**
 * Shared page layout pieces, so every app page has the same shape:
 * header (title, one-line description, actions on the right), an optional
 * row of stat tiles, then content (usually tabs, a toolbar, and a bordered
 * table whose rows open a detail page). Loading states live in ./loading.
 */
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronRight, Search } from "lucide-react";
import { Children, Fragment, isValidElement, type ComponentProps, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { OptionSelect } from "~/components/option-select";
import { Input } from "~/components/ui/input";
import { Skeleton } from "~/components/ui/skeleton";
import { TableCell, TableRow } from "~/components/ui/table";
import { isNestedInteractiveTarget as isBaseNestedInteractiveTarget } from "~/lib/clickable-row";
import { cn } from "~/lib/utils";

export function PageHeader({
  title,
  description,
  actions,
  eyebrow,
  breadcrumbs,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  /** Small line above the title, e.g. a back link or an ID. */
  eyebrow?: ReactNode;
  /** Structured breadcrumb trail; separators render only between non-empty segments. */
  breadcrumbs?: readonly ReactNode[];
}) {
  const trail = (breadcrumbs ?? []).filter(
    (segment) => segment !== null && segment !== undefined && segment !== false && segment !== "",
  );
  const headerEyebrow =
    trail.length > 0 ? (
      <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-1">
        {trail.map((segment, index) => (
          <Fragment key={index}>
            {index > 0 ? <ChevronRight className="size-3 shrink-0 text-muted-foreground/70" aria-hidden="true" /> : null}
            <span className={index === trail.length - 1 ? "text-foreground/80" : undefined}>{segment}</span>
          </Fragment>
        ))}
      </nav>
    ) : (
      eyebrow
    );

  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0 flex-1">
        {headerEyebrow ? (
          <div className="mb-1 text-sm text-muted-foreground [&>span>svg.lucide-chevron-right:last-child]:hidden [&>svg.lucide-chevron-right:last-child]:hidden">
            {headerEyebrow}
          </div>
        ) : null}
        <h1 className="text-2xl font-semibold tracking-tight break-words">{title}</h1>
        {description ? <div className="mt-1 text-sm text-muted-foreground">{description}</div> : null}
      </div>
      {actions ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2 sm:justify-end">{actions}</div>
      ) : null}
    </div>
  );
}

export function Page({
  narrow = false,
  className,
  ...props
}: ComponentProps<"div"> & {
  /** Constrain width to `max-w-5xl` for settings and form screens. */
  narrow?: boolean;
}) {
  return <div className={cn("flex flex-col gap-6", narrow && "w-full max-w-5xl", className)} {...props} />;
}

function countStatChildren(children: ReactNode): number {
  let count = 0;
  Children.forEach(children, (child) => {
    if (child === null || child === undefined || typeof child === "boolean") return;
    if (isValidElement(child) && child.type === Fragment) {
      count += countStatChildren((child.props as { children?: ReactNode }).children);
    } else {
      count += 1;
    }
  });
  return count;
}

export function StatGrid({
  cols,
  className,
  children,
  ...props
}: ComponentProps<"div"> & {
  /** Explicit desktop column count; otherwise auto-fits to the number of tiles (2, 3, or 4). */
  cols?: 2 | 3 | 4;
}) {
  const count = cols ?? countStatChildren(children);
  const gridCols =
    count <= 1
      ? "grid-cols-1"
      : count === 2
        ? "grid-cols-2"
        : count === 3
          ? "grid-cols-2 sm:grid-cols-3"
          : "grid-cols-2 lg:grid-cols-4";
  return (
    <div className={cn("grid gap-3", gridCols, className)} {...props}>
      {children}
    </div>
  );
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
  const base = "flex flex-col items-start gap-1 rounded-lg border bg-card p-4 text-left text-card-foreground";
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
        "cursor-pointer transition-[background-color,border-color,box-shadow] hover:border-foreground/25 hover:bg-accent/50 hover:shadow-xs focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
        active && "border-brand bg-accent/40 ring-1 ring-brand",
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

/** Bordered card frame for a full-width table. */
export function TableFrame({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="table-frame"
      className={cn("rounded-lg border bg-card text-card-foreground", className)}
      {...props}
    />
  );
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

export type SortDirection = "asc" | "desc";
export type SortState<K extends string = string> = { key: K; direction: SortDirection };

/** Toggle a column sort state, flipping direction when clicking the active column. */
export function toggleSort<K extends string>(
  current: SortState<K>,
  key: K,
  defaultDirection: SortDirection = "asc",
): SortState<K> {
  if (current.key === key) {
    return { key, direction: current.direction === "asc" ? "desc" : "asc" };
  }
  return { key, direction: defaultDirection };
}

/** Compute the ARIA `aria-sort` attribute for a `<TableHead>`. */
export function ariaSortFor<K extends string>(
  sort: SortState<K>,
  key: K,
): "ascending" | "descending" | "none" {
  if (sort.key !== key) return "none";
  return sort.direction === "asc" ? "ascending" : "descending";
}

/**
 * Clickable sort button placed inside `<TableHead>` so `<Table>`'s mobile
 * stacked card label extraction stays aligned.
 */
export function SortHeader<K extends string>({
  column,
  sort,
  onSort,
  defaultDirection = "asc",
  align = "left",
  children,
  className,
}: {
  column: K;
  sort: SortState<K>;
  onSort: (next: SortState<K>) => void;
  defaultDirection?: SortDirection;
  align?: "left" | "right";
  children: ReactNode;
  className?: string;
}) {
  const active = sort.key === column;
  const Icon = !active ? ArrowUpDown : sort.direction === "asc" ? ArrowUp : ArrowDown;
  return (
    <button
      type="button"
      onClick={() => onSort(toggleSort(sort, column, defaultDirection))}
      className={cn(
        "inline-flex cursor-pointer items-center gap-1 rounded-sm font-medium text-foreground/80 transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
        align === "right" && "ml-auto flex-row-reverse",
        active && "text-foreground",
        className,
      )}
    >
      <span>{children}</span>
      <Icon className={cn("size-3.5 shrink-0", active ? "opacity-100" : "opacity-45")} aria-hidden="true" />
    </button>
  );
}

const EXTRA_INTERACTIVE_SELECTOR =
  "[data-slot='select-trigger'], [data-slot='dropdown-menu-trigger'], [data-slot='popover-trigger'], [role='combobox'], [role='option'], [role='tab']";

/** True when an event started inside an interactive control nested within a clickable row. */
export function isNestedInteractiveTarget(target: EventTarget | null, currentTarget: EventTarget | null): boolean {
  const element =
    target && typeof (target as { closest?: unknown }).closest === "function"
      ? (target as Element)
      : target && typeof (target as { parentElement?: unknown }).parentElement === "object"
        ? (((target as unknown as { parentElement: Element | null }).parentElement) ?? null)
        : null;
  if (!element) {
    return false;
  }
  if (isBaseNestedInteractiveTarget(element, currentTarget)) {
    return true;
  }
  const extra = element.closest(EXTRA_INTERACTIVE_SELECTOR);
  return extra !== null && extra !== currentTarget;
}

/**
 * Row props that make a table row open something on plain left-click or
 * Enter/Space while staying out of the way of nested `<Link>` cells (including
 * Cmd/Ctrl/Shift/middle-click) and interactive controls.
 */
export function clickableRow(onOpen: () => void, label?: string) {
  return {
    role: "link" as const,
    ...(label ? { "aria-label": label } : {}),
    className: "cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
    tabIndex: 0,
    onClick: (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey ||
        isNestedInteractiveTarget(event.target, event.currentTarget)
      ) {
        return;
      }
      if (typeof window !== "undefined" && window.getSelection()?.toString()) {
        return;
      }
      onOpen();
    },
    onKeyDown: (event: KeyboardEvent) => {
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
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-base font-semibold tracking-tight">{title}</h2>
          {description ? <p className="text-sm text-muted-foreground">{description}</p> : null}
        </div>
        {actions ? <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div> : null}
      </div>
      {children}
    </section>
  );
}

/** Label/value pairs, two columns on wider screens, in a bordered card by default. */
export function DetailList({
  items,
  bare = false,
  className,
}: {
  items: Array<[ReactNode, ReactNode]>;
  /** Omit the default bordered card wrapper when already inside a card/border container. */
  bare?: boolean;
  className?: string;
}) {
  return (
    <dl
      data-slot="detail-list"
      className={cn(
        "grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2",
        !bare && "rounded-lg border bg-card p-4 text-card-foreground",
        className,
      )}
    >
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
