import { api } from "@itam/convex/api";
import { Picker } from "@expo/ui";
import { useConvex } from "convex/react";
import { useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { useLive } from "~/lib/data";
import { pickCode } from "~/lib/scan-bus";
import { useSession } from "~/lib/session";
import { ActionRow, Field, NavRow, Note, SectionFooter, SelectPicker } from "./ui";

/** A location from the company's list (menu picker). */
export function LocationPicker({
  value,
  onChange,
  noneLabel = "Choose…",
  exclude,
}: {
  value: string | null;
  onChange: (id: string | null) => void;
  noneLabel?: string;
  exclude?: string | null;
}) {
  const locations = useLive(api.locations.list, {});
  const rows = (locations.data?.locations ?? []).filter((row) => row.id !== exclude);
  return (
    <SelectPicker selectedValue={value ?? ""} onValueChange={(next) => onChange(next ? String(next) : null)}>
      <Picker.Item label={noneLabel} value="" />
      {rows.map((row) => (
        <Picker.Item key={row.id} label={row.path ?? row.name} value={row.id} />
      ))}
    </SelectPicker>
  );
}
(LocationPicker as { __selfStyledRow?: boolean }).__selfStyledRow = true;

/** "Scan location label": opens the scanner and resolves the label to a location id. */
export function ScanLocationRow({ onLocation, onError }: { onLocation: (id: string) => void; onError: (message: string) => void }) {
  const router = useRouter();
  const convex = useConvex();
  return (
    <ActionRow
      icon="scan"
      label="Scan location label"
      onPress={() =>
        void (async () => {
          const code = await pickCode(router, "Scan location");
          if (!code) return;
          const result = await convex.query(api.scan.identify, { code });
          const hit = result.matches.find((match) => match.kind === "location");
          if (hit && hit.kind === "location") onLocation(hit.locationId);
          else onError(`${code} is not a location label.`);
        })()
      }
    />
  );
}

/** An open project (optional). */
export function ProjectPicker({ value, onChange }: { value: string | null; onChange: (id: string | null) => void }) {
  const { has } = useSession();
  const options = useLive(api.projects.options, has("projects") ? {} : "skip");
  return (
    <SelectPicker selectedValue={value ?? ""} onValueChange={(next) => onChange(next ? String(next) : null)}>
      <Picker.Item label="No project" value="" />
      {(options.data?.options ?? []).map((row) => (
        <Picker.Item key={row.id} label={row.code ? `${row.name} (${row.code})` : row.name} value={row.id} />
      ))}
    </SelectPicker>
  );
}
(ProjectPicker as { __selfStyledRow?: boolean }).__selfStyledRow = true;

export type Recipient = {
  key: string;
  userId: string | null;
  personId: string | null;
  displayName: string;
  email: string | null;
  detail: string | null;
  directoryOnly: boolean;
};

/** Search people who can hold equipment (accounts and directory-only people). */
export function RecipientSearch({ selected, onSelect }: { selected: Recipient | null; onSelect: (person: Recipient | null) => void }) {
  const [term, setTerm] = useState("");
  const [debounced, setDebounced] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(term.trim()), 250);
    return () => clearTimeout(timer);
  }, [term]);
  const results = useLive(api.people.searchRecipients, selected ? "skip" : { search: debounced, limit: 30 });

  if (selected) {
    return (
      <>
        <NavRow icon="person" title={selected.displayName} subtitle={selected.email ?? selected.detail ?? undefined} value={selected.directoryOnly ? "Directory" : undefined} />
        <ActionRow label="Choose someone else" onPress={() => onSelect(null)} />
      </>
    );
  }
  return (
    <>
      <Field placeholder="Name or email" onChangeText={setTerm} autoCapitalize="none" autoCorrect={false} />
      {(results.data?.recipients ?? []).map((person) => {
        const recipient: Recipient = {
          key: person.key,
          userId: person.userId ?? null,
          personId: person.personId ?? null,
          displayName: person.displayName,
          email: person.email ?? null,
          detail: person.detail ?? null,
          directoryOnly: person.userId == null,
        };
        return (
          <NavRow
            key={person.key}
            icon="person"
            title={person.displayName}
            subtitle={person.email ?? person.detail ?? undefined}
            value={recipient.directoryOnly ? "Directory" : undefined}
            onPress={() => onSelect(recipient)}
          />
        );
      })}
      {results.data?.more ? (
        <SectionFooter>
          <Note>More people match. Type more of the name.</Note>
        </SectionFooter>
      ) : null}
    </>
  );
}
