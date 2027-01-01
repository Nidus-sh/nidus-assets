import { Link } from "@tanstack/react-router";
import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { OptionSelect } from "~/components/option-select";
import { cn } from "~/lib/utils";

export type SettingsNavItem = {
  id: string;
  label: string;
  icon: LucideIcon;
  to?: string;
  active?: boolean;
  onSelect?: () => void;
};

export type SettingsNavGroup = {
  label: string;
  items: readonly SettingsNavItem[];
};

export type SettingsSubTab = {
  id: string;
  label: string;
  to?: string;
  active: boolean;
  onSelect?: () => void;
};

/**
 * Shared 2-column settings shell used by both Company Administration (/admin/*)
 * and Personal Settings (/profile). Keeps left navigation calm and grouped on
 * desktop (`lg:` and up), switches to a compact dropdown on narrow screens, and
 * optionally renders a unified hub header + sub-tabs above the active pane.
 */
export function SettingsShell({
  ariaLabel,
  groups,
  footerItems,
  activeId,
  onSelectId,
  header,
  tabs,
  children,
}: {
  ariaLabel: string;
  groups: readonly SettingsNavGroup[];
  footerItems?: readonly SettingsNavItem[];
  activeId: string;
  onSelectId: (id: string) => void;
  header?: { title: string; description?: ReactNode; actions?: ReactNode } | null;
  tabs?: readonly SettingsSubTab[];
  children: ReactNode;
}) {
  const flatMobileOptions = [
    ...groups.flatMap((group) =>
      group.items.map((item) => ({
        value: item.id,
        label: groups.length > 1 ? `${group.label} · ${item.label}` : item.label,
      })),
    ),
    ...(footerItems ?? []).map((item) => ({ value: item.id, label: item.label })),
  ];

  const renderNavItem = (item: SettingsNavItem) => {
    const Icon = item.icon;
    const active = item.active ?? item.id === activeId;
    const classes = cn(
      "flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-sm transition-colors outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
      active
        ? "bg-secondary font-medium text-foreground"
        : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
    );

    if (item.to) {
      return (
        <Link
          key={item.id}
          to={item.to}
          aria-current={active ? "page" : undefined}
          className={classes}
        >
          <Icon className="size-4 shrink-0 opacity-80" aria-hidden />
          <span className="truncate">{item.label}</span>
        </Link>
      );
    }

    return (
      <button
        key={item.id}
        type="button"
        aria-current={active ? "page" : undefined}
        onClick={() => (item.onSelect ? item.onSelect() : onSelectId(item.id))}
        className={classes}
      >
        <Icon className="size-4 shrink-0 opacity-80" aria-hidden />
        <span className="truncate">{item.label}</span>
      </button>
    );
  };

  return (
    <div className="flex min-w-0 flex-col gap-5 lg:flex-row lg:items-start lg:gap-8">
      {/* Compact switcher on phone & tablet */}
      <div className="lg:hidden">
        <OptionSelect
          ariaLabel={ariaLabel}
          value={activeId}
          onValueChange={onSelectId}
          options={flatMobileOptions}
        />
      </div>

      {/* Calm sticky grouped navigation on desktop */}
      <nav
        aria-label={ariaLabel}
        className="hidden w-52 shrink-0 flex-col gap-5 lg:sticky lg:top-16 lg:flex"
      >
        {groups.map((group) => (
          <div key={group.label} className="flex flex-col gap-1">
            <p className="px-2.5 text-[11px] font-medium tracking-wider text-muted-foreground uppercase">
              {group.label}
            </p>
            <div className="flex flex-col gap-0.5">{group.items.map(renderNavItem)}</div>
          </div>
        ))}
        {footerItems && footerItems.length > 0 ? (
          <div className="flex flex-col gap-0.5 border-t pt-3">
            {footerItems.map(renderNavItem)}
          </div>
        ) : null}
      </nav>

      {/* Focused settings content column */}
      <div className="flex min-w-0 flex-1 flex-col gap-6">
        {header || (tabs && tabs.length > 1) ? (
          <div className="flex flex-col gap-4">
            {header ? (
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0 flex-1">
                  <h1 className="text-2xl font-semibold tracking-tight">{header.title}</h1>
                  {header.description ? (
                    <p className="mt-1 max-w-2xl text-sm text-muted-foreground">{header.description}</p>
                  ) : null}
                </div>
                {header.actions ? (
                  <div className="flex shrink-0 flex-wrap items-center gap-2">{header.actions}</div>
                ) : null}
              </div>
            ) : null}
            {tabs && tabs.length > 1 ? (
              <div
                role="tablist"
                aria-label={header ? `${header.title} sections` : "Settings sections"}
                className="inline-flex w-fit max-w-full items-center justify-start gap-0.5 overflow-x-auto rounded-lg bg-muted p-[3px] text-muted-foreground"
                onKeyDown={(event) => {
                  if (!["ArrowRight", "ArrowLeft", "Home", "End"].includes(event.key)) return;
                  const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("[role='tab']"));
                  if (items.length === 0) return;
                  const currentIdx = items.indexOf(document.activeElement as HTMLElement);
                  const activeIdx = currentIdx >= 0 ? currentIdx : Math.max(0, tabs.findIndex((t) => t.active));
                  const nextIdx =
                    event.key === "Home"
                      ? 0
                      : event.key === "End"
                        ? items.length - 1
                        : event.key === "ArrowRight"
                          ? (activeIdx + 1) % items.length
                          : (activeIdx - 1 + items.length) % items.length;
                  event.preventDefault();
                  const nextEl = items[nextIdx];
                  nextEl?.focus();
                  nextEl?.click();
                }}
              >
                {tabs.map((tab) => {
                  const tabClasses = cn(
                    "inline-flex shrink-0 items-center justify-center rounded-md px-3 py-1 text-sm font-medium whitespace-nowrap transition-all outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
                    tab.active
                      ? "bg-background text-foreground shadow-sm dark:bg-input/30 dark:border dark:border-input"
                      : "text-foreground/70 hover:text-foreground",
                  );
                  if (tab.to) {
                    return (
                      <Link
                        key={tab.id}
                        role="tab"
                        aria-selected={tab.active}
                        tabIndex={tab.active ? 0 : -1}
                        to={tab.to}
                        className={tabClasses}
                      >
                        {tab.label}
                      </Link>
                    );
                  }
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={tab.active}
                      tabIndex={tab.active ? 0 : -1}
                      onClick={tab.onSelect}
                      className={tabClasses}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>
        ) : null}
        <div className="min-w-0">{children}</div>
      </div>
    </div>
  );
}
