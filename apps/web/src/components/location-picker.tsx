import { Check, ChevronDown, Plus } from "lucide-react";
import { useMemo, useState } from "react";
import { ToneBadge } from "~/components/status-badges";
import { Button } from "~/components/ui/button";
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "~/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "~/components/ui/popover";
import { filterLocations, prepareLocations, type LocationOption } from "~/lib/location-picker";
import { cn } from "~/lib/utils";

export type { LocationOption };

/**
 * Searchable location combobox styled like `PersonPicker`. Searches by name,
 * parent trail, path, code, kind, and address.
 */
export function LocationCombobox({
  id,
  value,
  onValueChange,
  locations,
  noneLabel,
  placeholder = "Choose a location",
  label,
  onCreate,
  ariaLabel,
  disabled,
  loading,
  className,
}: {
  id?: string;
  value: string;
  onValueChange: (value: string) => void;
  locations: readonly LocationOption[];
  /** When set, offers an empty `""` choice with this label. */
  noneLabel?: string;
  placeholder?: string;
  /** Optional override for the trigger label of a chosen location. */
  label?: (row: LocationOption) => string;
  /** When set, renders a "New location…" action at the bottom of the list. */
  onCreate?: (typed: string) => void;
  ariaLabel?: string;
  disabled?: boolean;
  loading?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");

  const prepared = useMemo(() => prepareLocations(locations), [locations]);
  const filtered = useMemo(() => filterLocations(prepared, text), [prepared, text]);
  const selected = useMemo(() => prepared.find((row) => row.id === value) ?? null, [prepared, value]);

  const trimmed = text.trim();
  const showNone =
    noneLabel !== undefined && (!trimmed || noneLabel.toLowerCase().includes(trimmed.toLowerCase()));
  const hasExactMatch =
    trimmed.length > 0 && prepared.some((row) => row.name.trim().toLowerCase() === trimmed.toLowerCase());
  const showEmptyCreate = !loading && !showNone && filtered.length === 0 && Boolean(trimmed && onCreate);

  const triggerCreate = () => {
    if (!onCreate) return;
    const draft = trimmed;
    setOpen(false);
    setText("");
    onCreate(draft);
  };

  const triggerText = selected
    ? label
      ? label(selected)
      : selected.name
    : value === "" && noneLabel !== undefined
      ? noneLabel
      : null;

  const triggerDetail =
    selected && !label
      ? [selected.trail.join(" / "), selected.detail].filter(Boolean).join(" · ")
      : "";

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setText("");
      }}
    >
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          aria-label={ariaLabel}
          disabled={disabled}
          className={cn("w-full justify-between font-normal", className)}
        >
          <span className={cn("flex min-w-0 items-baseline gap-1.5 truncate", !selected && "text-muted-foreground")}>
            <span className="truncate">{triggerText ?? (loading ? "Loading locations…" : placeholder)}</span>
            {triggerDetail ? (
              <span className="truncate text-xs text-muted-foreground">{triggerDetail}</span>
            ) : null}
          </span>
          <ChevronDown className="size-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-(--radix-popover-trigger-width) min-w-64 p-0" align="start">
        <Command shouldFilter={false}>
          <CommandInput
            value={text}
            onValueChange={setText}
            placeholder="Search name, path, or code"
            onKeyDown={(event) => {
              if (event.key === "Enter" && showEmptyCreate) {
                event.preventDefault();
                triggerCreate();
              }
            }}
          />
          <CommandList>
            {!showNone && filtered.length === 0 ? (
              showEmptyCreate ? (
                <div className="flex flex-col items-center gap-2.5 px-3 py-5 text-center">
                  <p className="text-sm text-muted-foreground">No location matches “{trimmed}”.</p>
                  <Button type="button" size="sm" variant="secondary" onClick={triggerCreate}>
                    <Plus className="size-4" />
                    <span className="truncate">Create “{trimmed}”</span>
                  </Button>
                </div>
              ) : (
                <p className="py-6 text-center text-sm text-muted-foreground">
                  {loading ? "Loading locations…" : "No location matches."}
                </p>
              )
            ) : null}
            {showNone || filtered.length > 0 ? (
              <CommandGroup>
                {showNone ? (
                  <CommandItem
                    key="__none__"
                    value="__none__"
                    onSelect={() => {
                      onValueChange("");
                      setOpen(false);
                      setText("");
                    }}
                  >
                    <Check className={cn("size-4", value === "" ? "opacity-100" : "opacity-0")} />
                    <span className="truncate text-muted-foreground">{noneLabel}</span>
                  </CommandItem>
                ) : null}
                {filtered.map((row) => (
                  <CommandItem
                    key={row.id}
                    value={row.id}
                    onSelect={() => {
                      onValueChange(row.id);
                      setOpen(false);
                      setText("");
                    }}
                  >
                    <Check className={cn("size-4", value === row.id ? "opacity-100" : "opacity-0")} />
                    <div className="min-w-0 flex-1">
                      <div className="truncate">{row.name}</div>
                      {row.subtitle ? (
                        <div className="truncate text-xs text-muted-foreground">{row.subtitle}</div>
                      ) : null}
                    </div>
                    {row.kindName ? <ToneBadge tone="muted">{row.kindName}</ToneBadge> : null}
                  </CommandItem>
                ))}
              </CommandGroup>
            ) : null}
            {onCreate && !showEmptyCreate ? (
              <>
                {showNone || filtered.length > 0 ? <CommandSeparator /> : null}
                <CommandGroup>
                  <CommandItem value="__itam_new_location__" onSelect={triggerCreate}>
                    <Plus className="size-4" />
                    <span className="truncate">
                      {trimmed && !hasExactMatch ? `Create “${trimmed}”` : "New location…"}
                    </span>
                  </CommandItem>
                </CommandGroup>
              </>
            ) : null}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
