import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { useQuery } from "convex/react";
import { Check, ChevronDown, X } from "lucide-react";
import { useState } from "react";
import { ToneBadge } from "~/components/status-badges";
import { Button } from "~/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "~/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "~/components/ui/popover";
import { useDebounced } from "~/lib/use-debounced";
import { cn } from "~/lib/utils";

/**
 * A person who can hold an asset or receive stock (#65). `account` people
 * can sign in to Nidus; `directory` people exist only in the synced Entra
 * directory. Picking one never creates an account.
 */
export type PickedPerson = {
  key: string;
  kind: "account" | "directory";
  userId: Id<"users"> | null;
  personId: Id<"directoryPeople"> | null;
  displayName: string;
};

type PersonPickerBaseProps = {
  id?: string;
  value: PickedPerson | null;
  placeholder?: string;
  disabled?: boolean;
  /** Restrict results to people who have a synced Entra directory record (`personId !== null`). */
  directoryOnly?: boolean;
  className?: string;
};

export type PersonPickerProps =
  | (PersonPickerBaseProps & {
      clearable?: false;
      onChange: (person: PickedPerson) => void;
    })
  | (PersonPickerBaseProps & {
      clearable: true;
      onChange: (person: PickedPerson | null) => void;
    });

/**
 * Searchable person picker. Matches come from the server (name or email), so
 * people beyond any first page are reachable. Only active people are offered:
 * account holders and directory people, following the People list rules for
 * unlicensed people.
 */
export function PersonPicker(props: PersonPickerProps) {
  const { id, value, placeholder = "Select a person", disabled, directoryOnly = false, clearable = false, className } = props;
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [showHidden, setShowHidden] = useState(false);
  const term = useDebounced(text.trim(), 200);
  const results = useQuery(
    api.people.searchRecipients,
    open ? { search: term, limit: 20, ...(showHidden ? { showHidden: true } : {}) } : "skip",
  );
  const loading = results === undefined || term !== text.trim();
  const recipients = (results?.recipients ?? []).filter((person) => !directoryOnly || person.personId !== null);
  const canClear = clearable && value !== null && !disabled;

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setText("");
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
            disabled={disabled}
            className={cn("w-full justify-between font-normal", canClear && "pr-14")}
          >
            <span className={cn("truncate", !value && "text-muted-foreground")}>{value?.displayName ?? placeholder}</span>
            <ChevronDown className="size-4 shrink-0 opacity-50" />
          </Button>
        </PopoverTrigger>
        {canClear ? (
          <button
            type="button"
            aria-label="Clear person"
            onClick={(event) => {
              event.stopPropagation();
              if (props.clearable) {
                props.onChange(null);
              }
            }}
            className="absolute right-8 inline-flex size-6 cursor-pointer items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            <X className="size-3.5" aria-hidden="true" />
          </button>
        ) : null}
      </div>
      <PopoverContent className="w-(--radix-popover-trigger-width) min-w-64 p-0" align="start">
        <Command shouldFilter={false}>
          <CommandInput value={text} onValueChange={setText} placeholder="Search name or email" />
          <CommandList>
            <CommandEmpty>
              {loading
                ? "Searching…"
                : directoryOnly
                  ? "No active directory person matches."
                  : "No active person matches."}
            </CommandEmpty>
            {recipients.length > 0 ? (
              <CommandGroup>
                {recipients.map((person) => (
                  <CommandItem
                    key={person.key}
                    value={person.key}
                    onSelect={() => {
                      props.onChange({
                        key: person.key,
                        kind: person.kind,
                        userId: person.userId,
                        personId: person.personId,
                        displayName: person.displayName,
                      });
                      setOpen(false);
                      setText("");
                    }}
                  >
                    <Check className={cn("size-4", value?.key === person.key ? "opacity-100" : "opacity-0")} />
                    <div className="min-w-0 flex-1">
                      <div className="truncate">{person.displayName}</div>
                      {person.email || person.detail ? (
                        <div className="truncate text-xs text-muted-foreground">
                          {[person.email, person.detail].filter(Boolean).join(" · ")}
                        </div>
                      ) : null}
                    </div>
                    {person.kind === "directory" ? (
                      <ToneBadge tone="muted">
                        No account
                      </ToneBadge>
                    ) : null}
                  </CommandItem>
                ))}
              </CommandGroup>
            ) : null}
            {results?.more ? (
              <p className="px-3 py-2 text-xs text-muted-foreground">More people match. Keep typing to narrow the list.</p>
            ) : null}
            {results?.hidingUnlicensed ? (
              <button
                type="button"
                className="w-full px-3 py-2 text-left text-xs text-muted-foreground hover:text-foreground hover:underline"
                onClick={() => setShowHidden(true)}
              >
                Unlicensed people are hidden. Show them
              </button>
            ) : null}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

/** Small label shown next to a holder who has no Nidus sign-in. */
export function NoAccountBadge({ kind }: { kind: "account" | "directory" | "location" | null | undefined }) {
  if (kind === "location") return <ToneBadge tone="muted">Location</ToneBadge>;
  if (kind !== "directory") return null;
  return (
    <ToneBadge tone="muted">
      No account
    </ToneBadge>
  );
}
