/**
 * Global search (⌘K / Ctrl+K): jump to any page the person can open, or to an
 * asset, person, stock item, or invoice. Every result comes from a query that
 * already enforces the company and permission, so this only hides groups the
 * person could not open anyway.
 */
import { api } from "@itam/convex/api";
import type { Permission } from "@itam/shared";
import { useNavigate } from "@tanstack/react-router";
import { useQuery } from "convex/react";
import { Boxes, FileText, Package, Search, User } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from "~/components/ui/command";
import { cn } from "~/lib/utils";
import type { NavSection } from "~/lib/navigation";
import { useFeature } from "~/lib/features";
import { useSidebar } from "~/components/ui/sidebar";

const SearchContext = createContext<{ open: () => void } | null>(null);

function useDebounced<T>(value: T, ms = 200) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return debounced;
}

function isMac() {
  return typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
}

export function GlobalSearchProvider({
  sections,
  permissions,
  children,
}: {
  sections: NavSection[];
  permissions: readonly Permission[];
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() === "k" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        setOpen((value) => !value);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const context = useMemo(() => ({ open: () => setOpen(true) }), []);
  return (
    <SearchContext.Provider value={context}>
      {children}
      <CommandDialog
        open={open}
        onOpenChange={setOpen}
        title="Search"
        description="Search pages, assets, people, stock, and invoices"
        showCloseButton={false}
        shouldFilter={false}
      >
        {open ? <SearchBody sections={sections} permissions={permissions} onDone={() => setOpen(false)} /> : null}
      </CommandDialog>
    </SearchContext.Provider>
  );
}

function SearchBody({
  sections,
  permissions,
  onDone,
}: {
  sections: NavSection[];
  permissions: readonly Permission[];
  onDone: () => void;
}) {
  const navigate = useNavigate();
  const [text, setText] = useState("");
  const term = useDebounced(text.trim());
  const can = (permission: Permission) => permissions.includes(permission);
  const canAssets = can("assets.read");
  const canStock = can("inventory.read");
  const canPeople = can("people.read");

  const assets = useQuery(api.assets.search, canAssets && term ? { query: term, includeArchived: false } : "skip");
  const stock = useQuery(api.stock.search, canStock && term ? { query: term, includeArchived: false } : "skip");
  const invoicesOn = useFeature("invoices");
  const invoices = useQuery(api.invoices.search, invoicesOn && (canAssets || canStock) && term ? { query: term } : "skip");
  const facets = useQuery(api.directory.facets, canPeople && term ? {} : "skip");
  const directory = useQuery(api.directory.searchPeople, canPeople && facets?.hasDirectory && term ? { search: term } : "skip");
  const accounts = useQuery(
    api.people.search,
    canPeople && facets && !facets.hasDirectory && term ? { search: term, limit: 10 } : "skip",
  );

  // Scan is a camera page: like the sidebar, list it only on a phone-width window.
  const { isMobile } = useSidebar();
  const lower = text.trim().toLowerCase();
  const pages = sections
    .flatMap((section) =>
      section.items.flatMap((item) =>
        item.children
          ? item.children.map((child) => ({ ...child, section: section.label }))
          : [{ ...item, section: section.label }],
      ),
    )
    .filter((item) => isMobile || item.to !== "/scan")
    .filter(
      (item) =>
        !lower ||
        item.label.toLowerCase().includes(lower) ||
        item.description.toLowerCase().includes(lower) ||
        item.section.toLowerCase().includes(lower),
    );
  const people = facets?.hasDirectory
    ? (directory ?? []).map((person) => ({ id: person.id, name: person.displayName, detail: person.jobTitle, directory: true }))
    : (accounts?.people ?? []).map((person) => ({ id: person.id, name: person.displayName, detail: person.email, directory: false }));
  // Typed text waits out the debounce before any query runs, so it counts as searching too:
  // otherwise "No results." flashes before the first answer.
  const searching =
    text.trim() !== term ||
    (Boolean(term) &&
    ((canAssets && assets === undefined) ||
      (canStock && stock === undefined) ||
      (invoicesOn && (canAssets || canStock) && invoices === undefined) ||
      (canPeople && (facets === undefined || (facets.hasDirectory ? directory === undefined : accounts === undefined)))));

  const listRef = useRef<HTMLDivElement>(null);
  const [hasMoreBelow, setHasMoreBelow] = useState(false);

  const updateScrollCue = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    setHasMoreBelow(el.scrollHeight - el.scrollTop - el.clientHeight > 6);
  }, []);

  useEffect(() => {
    updateScrollCue();
    const el = listRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(updateScrollCue);
    observer.observe(el);
    return () => observer.disconnect();
  }, [updateScrollCue, text, pages.length, assets?.assets.length, people.length, stock?.items.length, invoices?.invoices.length]);

  const go = (run: () => void) => {
    onDone();
    run();
  };

  return (
    <>
      <CommandInput value={text} onValueChange={setText} placeholder="Search pages, assets, people, stock, invoices…" />
      <div className="relative">
        <CommandList
          ref={listRef}
          onScroll={updateScrollCue}
          className="max-h-[min(56vh,24rem)] scroll-py-2 pb-3"
        >
        <CommandEmpty>{searching ? "Searching…" : "No results."}</CommandEmpty>
        {pages.length > 0 ? (
          <CommandGroup heading="Pages">
            {pages.slice(0, lower ? 8 : 20).map((item) => {
              const Icon = item.icon;
              return (
                <CommandItem key={item.to} value={`page ${item.to}`} onSelect={() => go(() => void navigate({ to: item.to }))}>
                  <Icon />
                  <span>{item.label}</span>
                  <CommandShortcut className="tracking-normal">{item.section}</CommandShortcut>
                </CommandItem>
              );
            })}
          </CommandGroup>
        ) : null}
        {term && (assets?.assets.length ?? 0) > 0 ? (
          <CommandGroup heading="Assets">
            {assets!.assets.slice(0, 8).map((asset) => (
              <CommandItem
                key={asset.id}
                value={`asset ${asset.id}`}
                onSelect={() => go(() => void navigate({ to: "/assets/$assetId", params: { assetId: asset.id } }))}
              >
                <Boxes />
                <span className="truncate">{asset.name}</span>
                <span className="truncate text-xs text-muted-foreground">
                  {[
                    [asset.make, asset.model].filter(Boolean).join(" "),
                    asset.assigneeName ? `with ${asset.assigneeName}` : asset.statusLabel,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
                <CommandShortcut className="font-mono tracking-normal">{asset.assetTag}</CommandShortcut>
              </CommandItem>
            ))}
          </CommandGroup>
        ) : null}
        {term && people.length > 0 ? (
          <CommandGroup heading="People">
            {people.map((person) => (
              <CommandItem
                key={person.id}
                value={`person ${person.id}`}
                onSelect={() =>
                  go(() =>
                    person.directory
                      ? void navigate({ to: "/people/directory/$personId", params: { personId: person.id } })
                      : void navigate({ to: "/people/$userId", params: { userId: person.id } }),
                  )
                }
              >
                <User />
                <span className="truncate">{person.name}</span>
                {person.detail ? <span className="truncate text-xs text-muted-foreground">{person.detail}</span> : null}
              </CommandItem>
            ))}
          </CommandGroup>
        ) : null}
        {term && (stock?.items.length ?? 0) > 0 ? (
          <CommandGroup heading="Stock">
            {stock!.items.slice(0, 8).map((item) => (
              <CommandItem
                key={item.id}
                value={`stock ${item.id}`}
                onSelect={() => go(() => void navigate({ to: "/inventory/$itemId", params: { itemId: item.id } }))}
              >
                <Package />
                <span className="truncate">{item.name}</span>
                <CommandShortcut className="font-mono tracking-normal">{item.sku}</CommandShortcut>
              </CommandItem>
            ))}
          </CommandGroup>
        ) : null}
        {term && (invoices?.invoices.length ?? 0) > 0 ? (
          <CommandGroup heading="Invoices">
            {invoices!.invoices.slice(0, 6).map((invoice) => (
              <CommandItem
                key={invoice.id}
                value={`invoice ${invoice.id}`}
                onSelect={() => go(() => void navigate({ to: "/invoices/$invoiceId", params: { invoiceId: invoice.id } }))}
              >
                <FileText />
                <span className="truncate">{invoice.invoiceNumber ?? "No number"}</span>
                <span className="truncate text-xs text-muted-foreground">{invoice.fileName}</span>
              </CommandItem>
            ))}
          </CommandGroup>
        ) : null}
        </CommandList>
        {hasMoreBelow ? (
          <div
            aria-hidden
            className="pointer-events-none absolute inset-x-0 bottom-0 h-7 bg-gradient-to-t from-popover via-popover/85 to-transparent"
          />
        ) : null}
      </div>
      <div className="flex items-center justify-between gap-2 border-t bg-muted/40 px-3 py-2 text-[11px] text-muted-foreground">
        <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="inline-flex items-center gap-1">
            <kbd className="rounded border bg-background px-1 py-0.5 font-mono text-[10px]">↑↓</kbd>
            Navigate
          </span>
          <span aria-hidden>·</span>
          <span className="inline-flex items-center gap-1">
            <kbd className="rounded border bg-background px-1 py-0.5 font-mono text-[10px]">↵</kbd>
            Open
          </span>
          <span aria-hidden>·</span>
          <span className="inline-flex items-center gap-1">
            <kbd className="rounded border bg-background px-1 py-0.5 font-mono text-[10px]">Esc</kbd>
            Close
          </span>
        </span>
      </div>
    </>
  );
}

/** Search trigger for the desktop top bar, mobile header, or sidebar. */
export function SearchTrigger({
  className,
  compact,
  variant,
}: {
  className?: string;
  compact?: boolean;
  variant?: "default" | "header" | "icon";
}) {
  const context = useContext(SearchContext);
  const [mac, setMac] = useState(false);
  useEffect(() => setMac(isMac()), []);
  if (!context) return null;
  const mode = variant ?? (compact ? "icon" : "default");
  if (mode === "icon") {
    return (
      <button
        type="button"
        aria-label="Search"
        onClick={context.open}
        className={cn(
          "grid size-11 shrink-0 place-items-center rounded-md text-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring",
          className,
        )}
      >
        <Search className="size-5" />
      </button>
    );
  }
  if (mode === "header") {
    return (
      <button
        type="button"
        aria-label="Search"
        onClick={context.open}
        className={cn(
          "inline-flex h-8 shrink-0 items-center gap-2 rounded-md border border-border bg-background px-2.5 text-xs text-muted-foreground shadow-2xs outline-none transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring",
          className,
        )}
      >
        <Search className="size-3.5 shrink-0" aria-hidden />
        <span className="hidden sm:inline">Search</span>
        <kbd className="pointer-events-none hidden rounded border bg-muted px-1 font-mono text-[10px] font-medium text-muted-foreground sm:inline-block">
          {mac ? "⌘K" : "Ctrl K"}
        </kbd>
      </button>
    );
  }
  return (
    <button
      type="button"
      onClick={context.open}
      className={cn(
        "flex h-8 w-full items-center gap-2 rounded-md border border-sidebar-border bg-background px-2 text-sm text-muted-foreground shadow-xs outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring",
        className,
      )}
    >
      <Search className="size-4 shrink-0" />
      <span className="flex-1 truncate text-left">Search…</span>
      <kbd className="pointer-events-none hidden rounded border bg-muted px-1.5 font-mono text-[10px] font-medium sm:inline-block">
        {mac ? "⌘" : "Ctrl"} K
      </kbd>
    </button>
  );
}
