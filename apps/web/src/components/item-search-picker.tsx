import { api } from "@itam/convex/api";
import { useQuery } from "convex/react";
import { Check, ChevronDown, Plus, X } from "lucide-react";
import { useState } from "react";
import { Button } from "~/components/ui/button";
import { Command, CommandGroup, CommandInput, CommandItem, CommandList } from "~/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "~/components/ui/popover";
import { useDebounced } from "~/lib/use-debounced";
import { cn } from "~/lib/utils";

/** An asset or stock item found by search. `code` is the asset tag or the SKU. */
export type ItemHit = { id: string; code: string; name: string };

type ItemSearchPickerBaseProps = {
  id?: string;
  kind: "asset" | "stock";
  /** The chosen item, shown on the button. Leave null for an "add" picker. */
  selected: ItemHit | null;
  onCreate?: (typed: string) => void;
  placeholder?: string;
  /** What the search box starts with when opened, e.g. the invoice line's part number. */
  initialSearch?: string;
  /** Items to leave out, e.g. assets already picked. */
  excludeIds?: readonly string[];
  ariaLabel?: string;
  disabled?: boolean;
  className?: string;
};

export type ItemSearchPickerProps =
  | (ItemSearchPickerBaseProps & {
      clearable?: false;
      onPick: (hit: ItemHit) => void;
      onClear?: () => void;
    })
  | (ItemSearchPickerBaseProps & {
      clearable: true;
      onPick: (hit: ItemHit | null) => void;
      onClear?: () => void;
    });

/**
 * Searchable picker for an existing asset or stock item. Shows default/recent
 * items immediately on open and searches the full catalog on the server (tag,
 * serial, SKU, or name). When `onCreate` is set, the list ends with a "Create
 * new" choice that receives whatever was typed, so a missing item is one click
 * away.
 */
export function ItemSearchPicker(props: ItemSearchPickerProps) {
  const {
    id,
    kind,
    selected,
    onCreate,
    onClear,
    placeholder,
    initialSearch = "",
    excludeIds = [],
    ariaLabel,
    disabled,
    clearable = false,
    className,
  } = props;
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const term = useDebounced(text.trim(), 200);
  const assets = useQuery(api.assets.search, open && kind === "asset" ? { query: term, includeArchived: false } : "skip");
  const stock = useQuery(api.stock.search, open && kind === "stock" ? { query: term, includeArchived: false } : "skip");
  const hits: ItemHit[] | undefined =
    kind === "asset"
      ? assets?.assets.map((row) => ({ id: row.id, code: row.assetTag, name: row.name }))
      : stock?.items.map((row) => ({ id: row.id, code: row.sku, name: row.name }));
  const shown = (hits ?? []).filter((hit) => !excludeIds.includes(hit.id)).slice(0, 20);
  const loading = open && (hits === undefined || term !== text.trim());
  const noun = kind === "asset" ? "asset" : "stock item";
  const canClear = clearable && selected !== null && !disabled;

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setText(next ? initialSearch : "");
      }}
    >
      <div className={cn("relative flex w-full items-center", className)}>
        <PopoverTrigger asChild>
          <Button
            id={id}
            type="button"
            variant="outline"
            role="combobox"
            aria-expanded={open}
            aria-label={ariaLabel}
            disabled={disabled}
            className={cn("w-full justify-between font-normal", canClear && "pr-14")}
          >
            <span className={cn("truncate", !selected && "text-muted-foreground")}>
              {selected ? `${selected.code} · ${selected.name}` : (placeholder ?? `Search for a ${noun}`)}
            </span>
            <ChevronDown className="size-4 shrink-0 opacity-50" />
          </Button>
        </PopoverTrigger>
        {canClear ? (
          <button
            type="button"
            aria-label={`Clear ${noun}`}
            onClick={(event) => {
              event.stopPropagation();
              if (onClear) {
                onClear();
              } else if (props.clearable) {
                props.onPick(null);
              }
            }}
            className="absolute right-8 inline-flex size-6 cursor-pointer items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            <X className="size-3.5" aria-hidden="true" />
          </button>
        ) : null}
      </div>
      <PopoverContent className="w-(--radix-popover-trigger-width) min-w-72 p-0" align="start">
        <Command shouldFilter={false}>
          <CommandInput
            value={text}
            onValueChange={setText}
            placeholder={kind === "asset" ? "Asset tag, serial, or name" : "SKU or name"}
          />
          <CommandList>
            {shown.length === 0 ? (
              <p className="px-3 py-3 text-center text-sm text-muted-foreground">
                {loading
                  ? term
                    ? "Searching…"
                    : `Loading ${noun}s…`
                  : term
                    ? `No ${noun} matches.`
                    : `No ${noun}s available.`}
              </p>
            ) : null}
            {shown.length > 0 ? (
              <CommandGroup>
                {shown.map((hit) => (
                  <CommandItem
                    key={hit.id}
                    value={hit.id}
                    onSelect={() => {
                      props.onPick(hit);
                      setOpen(false);
                    }}
                  >
                    <Check className={cn("size-4", selected?.id === hit.id ? "opacity-100" : "opacity-0")} />
                    <div className="min-w-0 flex-1">
                      <div className="truncate">{hit.name}</div>
                      <div className="truncate font-mono text-xs text-muted-foreground">{hit.code}</div>
                    </div>
                  </CommandItem>
                ))}
              </CommandGroup>
            ) : null}
            {onCreate ? (
              <CommandGroup>
                <CommandItem
                  value="__create__"
                  onSelect={() => {
                    onCreate(text.trim());
                    setOpen(false);
                  }}
                >
                  <Plus className="size-4" />
                  {text.trim() ? `Create new ${noun} “${text.trim()}”` : `Create a new ${noun}`}
                </CommandItem>
              </CommandGroup>
            ) : null}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
