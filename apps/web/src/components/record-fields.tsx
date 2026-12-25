import { api } from "@itam/convex/api";
import { FIELD_TYPES, FIELD_TYPE_LABELS, readConvexError, toCsv, type CustomFieldDraft, type FieldType } from "@itam/shared";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ChevronRight } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { useCompanyModules } from "~/lib/features";
import { displayFieldValue, parseFieldUpdates } from "~/lib/record-field-csv";
import { useMyAccess } from "./access-gate";
import { buildCustomFields, CustomFieldControl, rawValuesFrom, shownValue } from "./category-fields";
import { CheckField } from "./check-field";
import { OptionSelect } from "./option-select";
import { DetailList, Section, TableFrame } from "./page-kit";
import { ToneBadge } from "./status-badges";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "./ui/alert-dialog";
import { Button } from "./ui/button";
import { Field, FieldLabel } from "./ui/field";
import { Input } from "./ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "./ui/table";

export { parseFieldUpdates };

const labels = {
  softwareLicenses: "Software licenses",
  stockItems: "Stock items",
  users: "User accounts",
  directoryPeople: "Directory people",
  categories: "Categories",
  assetModels: "Asset models",
  contracts: "Contracts",
  locations: "Locations",
};
type Kind = keyof typeof labels;
const kinds = Object.keys(labels) as Kind[];

export function RecordFields({ kind, id }: { kind: Kind; id: string }) {
  const data = useQuery(api.recordFields.get, { kind, id });
  const save = useMutation(api.recordFields.save);
  const [draft, setDraft] = useState<Record<string, string> | null>(null);
  const [busy, setBusy] = useState(false);
  if (!data) return null;
  const raw = rawValuesFrom(data.fields, data.values);
  return (
    <Section title={kind === "assetModels" ? `Shared model fields · ${data.name}` : "Custom fields"}>
      {draft ? (
        <form
          className="grid gap-4 rounded-lg border bg-card p-4 text-card-foreground sm:grid-cols-2"
          onSubmit={async (event) => {
            event.preventDefault();
            const result = buildCustomFields(data.fields, draft);
            if (!result.ok) return void toast.error(result.error);
            setBusy(true);
            try {
              await save({ kind, rows: [{ id, values: result.values }] });
              setDraft(null);
              toast.success("Custom fields saved");
            } catch (error) {
              toast.error(readConvexError(error, "Could not save custom fields."));
            } finally {
              setBusy(false);
            }
          }}
        >
          {data.fields.map((field) => (
            <CustomFieldControl
              key={field.key}
              field={field}
              idPrefix={kind}
              value={shownValue(field, draft)}
              onChange={(value) => setDraft({ ...draft, [field.key]: value })}
            />
          ))}
          <div className="flex gap-2 sm:col-span-2">
            <Button type="submit" disabled={busy}>
              Save changes
            </Button>
            <Button type="button" variant="outline" disabled={busy} onClick={() => setDraft(null)}>
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <div className="flex flex-col gap-3 rounded-lg border bg-card p-4 text-card-foreground">
          <DetailList
            bare
            items={data.fields.map((field) => [field.label, displayFieldValue(field.fieldType, raw[field.key])])}
          />
          {data.canEdit ? (
            <div>
              <Button variant="outline" size="sm" onClick={() => setDraft(raw)}>
                Edit custom fields
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </Section>
  );
}

export function FieldAdmin() {
  const admin = useMyAccess()?.permissions.includes("admin.access");
  const [kind, setKind] = useState<Kind>("softwareLicenses");
  if (!admin) return null;
  return (
    <Section title="Custom fields by record type">
      <div className="max-w-xs">
        <OptionSelect
          ariaLabel="Record type"
          value={kind}
          onValueChange={(value) => setKind(value as Kind)}
          options={kinds.map((value) => ({ value, label: labels[value] }))}
        />
      </div>
      <Definitions key={kind} kind={kind} />
    </Section>
  );
}

function Definitions({ kind }: { kind: Kind }) {
  const fields = useQuery(api.recordFields.settings, { kind });
  const define = useMutation(api.recordFields.define);
  const archive = useMutation(api.recordFields.archive);
  const [fieldType, setType] = useState<FieldType>("text");
  const [required, setRequired] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <div className="flex flex-col gap-4">
      {fields && fields.length > 0 ? (
        <ul className="divide-y rounded-lg border bg-card text-sm text-card-foreground">
          {fields.map((field) => (
            <li key={field.key} className="flex items-center justify-between gap-3 px-3 py-2">
              <div className="min-w-0">
                <div className="font-medium">{field.label}</div>
                <div className="text-xs text-muted-foreground">
                  <span className="font-mono">{field.key}</span> · {FIELD_TYPE_LABELS[field.fieldType]}
                  {field.required ? " · Required" : ""}
                </div>
              </div>
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button size="sm" variant="ghost" disabled={busy}>
                    Archive
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Archive “{field.label}”?</AlertDialogTitle>
                    <AlertDialogDescription>
                      Its values will be hidden and its key ({field.key}) cannot be reused on {labels[kind].toLowerCase()}.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Cancel</AlertDialogCancel>
                    <AlertDialogAction
                      variant="destructive"
                      disabled={busy}
                      onClick={async () => {
                        setBusy(true);
                        try {
                          await archive({ kind, key: field.key });
                          toast.success("Field archived");
                        } catch (error) {
                          toast.error(readConvexError(error, "Could not archive field."));
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      Archive
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </li>
          ))}
        </ul>
      ) : fields ? (
        <p className="text-sm text-muted-foreground">No custom fields configured for {labels[kind].toLowerCase()}.</p>
      ) : null}

      <form
        className="grid items-end gap-3 rounded-lg border bg-card p-4 text-sm text-card-foreground sm:grid-cols-2"
        onSubmit={async (event) => {
          event.preventDefault();
          const form = event.currentTarget;
          const data = new FormData(form);
          setBusy(true);
          try {
            await define({
              kind,
              key: String(data.get("key")).trim(),
              label: String(data.get("label")),
              fieldType,
              required,
              allowedValues: String(data.get("choices") ?? "").split(","),
            });
            form.reset();
            setRequired(false);
            setType("text");
            toast.success("Field added");
          } catch (error) {
            toast.error(readConvexError(error, "Could not add field."));
          } finally {
            setBusy(false);
          }
        }}
      >
        <Field>
          <FieldLabel htmlFor="record-field-label">Label</FieldLabel>
          <Input id="record-field-label" name="label" required maxLength={80} />
        </Field>
        <Field>
          <FieldLabel htmlFor="record-field-key">Key</FieldLabel>
          <Input id="record-field-key" name="key" required placeholder="e.g. cost_center" />
        </Field>
        <Field>
          <FieldLabel htmlFor="record-field-type">Type</FieldLabel>
          <OptionSelect
            id="record-field-type"
            ariaLabel="Field type"
            value={fieldType}
            onValueChange={(value) => setType(value as FieldType)}
            options={FIELD_TYPES.map((value) => ({ value, label: FIELD_TYPE_LABELS[value] }))}
          />
        </Field>
        {fieldType === "select" ? (
          <Field>
            <FieldLabel htmlFor="record-field-choices">Options (comma separated)</FieldLabel>
            <Input id="record-field-choices" name="choices" required />
          </Field>
        ) : null}
        <div className="flex items-end">
          <CheckField id="record-field-required" label="Required when saving fields" checked={required} onCheckedChange={setRequired} />
        </div>
        <div className="flex justify-end sm:col-span-2">
          <Button type="submit" disabled={busy}>
            Add field
          </Button>
        </div>
      </form>
    </div>
  );
}

function useHasCustomFields(kind: Kind | undefined, available: readonly Kind[]) {
  const canProbe = (target: Kind) =>
    available.includes(target) && (kind === undefined || kind === target);

  const softwareLicenses = useQuery(
    api.recordFields.report,
    canProbe("softwareLicenses") ? { kind: "softwareLicenses", cursor: null } : "skip",
  );
  const stockItems = useQuery(
    api.recordFields.report,
    canProbe("stockItems") ? { kind: "stockItems", cursor: null } : "skip",
  );
  const users = useQuery(
    api.recordFields.report,
    canProbe("users") ? { kind: "users", cursor: null } : "skip",
  );
  const directoryPeople = useQuery(
    api.recordFields.report,
    canProbe("directoryPeople") ? { kind: "directoryPeople", cursor: null } : "skip",
  );
  const categories = useQuery(
    api.recordFields.report,
    canProbe("categories") ? { kind: "categories", cursor: null } : "skip",
  );
  const assetModels = useQuery(
    api.recordFields.report,
    canProbe("assetModels") ? { kind: "assetModels", cursor: null } : "skip",
  );
  const contracts = useQuery(
    api.recordFields.report,
    canProbe("contracts") ? { kind: "contracts", cursor: null } : "skip",
  );
  const locations = useQuery(
    api.recordFields.report,
    canProbe("locations") ? { kind: "locations", cursor: null } : "skip",
  );

  const counts: Record<Kind, number> = {
    softwareLicenses: softwareLicenses?.fields.length ?? 0,
    stockItems: stockItems?.fields.length ?? 0,
    users: users?.fields.length ?? 0,
    directoryPeople: directoryPeople?.fields.length ?? 0,
    categories: categories?.fields.length ?? 0,
    assetModels: assetModels?.fields.length ?? 0,
    contracts: contracts?.fields.length ?? 0,
    locations: locations?.fields.length ?? 0,
  };

  return {
    counts,
    populated: available.filter((target) => counts[target] > 0),
  };
}

export function FieldReports({ kind }: { kind?: Kind }) {
  const access = useMyAccess();
  const modules = useCompanyModules();
  const [selected, setSelected] = useState<Kind>();
  const [open, setOpen] = useState(false);
  const available = kinds.filter((value) => {
    const permissions = access?.permissions;
    switch (value) {
      case "assetModels":
        return permissions?.includes("assets.read");
      case "users":
      case "directoryPeople":
        return permissions?.includes("people.read");
      case "stockItems":
        return permissions?.includes("inventory.read") && modules?.features.includes("inventory");
      case "softwareLicenses":
      case "contracts":
        return permissions?.includes("assets.read") && modules?.features.includes(value === "contracts" ? "contracts" : "licenses");
      default:
        return permissions?.includes("assets.read") || permissions?.includes("inventory.read");
    }
  });
  const { counts, populated } = useHasCustomFields(kind, available);
  const activeKinds = kind ? (counts[kind] > 0 ? [kind] : []) : populated;
  const current = kind ?? (selected && activeKinds.includes(selected) ? selected : activeKinds[0]);
  if (!current || !activeKinds.includes(current)) return null;
  const fieldCount = counts[current];
  return (
    <details
      className="group rounded-lg border bg-card text-sm text-card-foreground"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 font-medium transition-colors hover:bg-muted/40 [&::-webkit-details-marker]:hidden">
        <span className="flex items-center gap-2">
          <ChevronRight
            className="size-4 shrink-0 text-muted-foreground transition-transform duration-150 group-open:rotate-90"
            aria-hidden="true"
          />
          <span>{kind ? `${labels[kind]} · Custom fields` : "Custom field report"}</span>
        </span>
        <ToneBadge tone="muted">
          {fieldCount} {fieldCount === 1 ? "field" : "fields"}
        </ToneBadge>
      </summary>
      {open ? (
        <div className="grid gap-4 border-t p-4">
          {!kind && activeKinds.length > 1 ? (
            <div className="max-w-xs">
              <OptionSelect
                ariaLabel="Record type"
                value={current}
                onValueChange={(value) => setSelected(value as Kind)}
                options={activeKinds.map((value) => ({ value, label: labels[value] }))}
              />
            </div>
          ) : null}
          {current === "stockItems" ? <StockReport /> : <FieldPage key={current} kind={current} />}
        </div>
      ) : null}
    </details>
  );
}

type CategoryId = FunctionReturnType<typeof api.categories.list>["categories"][number]["id"];

function StockReport() {
  const categories = useQuery(api.categories.list, {});
  const [categoryId, setCategory] = useState<CategoryId>();
  return (
    <>
      <div className="max-w-xs">
        <OptionSelect
          ariaLabel="Stock field set"
          value={categoryId ?? ""}
          onValueChange={(value) => setCategory(value ? (value as CategoryId) : undefined)}
          options={[
            { value: "", label: "All stock items" },
            ...(categories?.categories ?? [])
              .filter((c) => c.kind === "stock" && !c.isArchived)
              .map((c) => ({ value: c.id, label: c.name })),
          ]}
        />
      </div>
      <FieldPage key={categoryId ?? "all"} kind="stockItems" categoryId={categoryId} />
    </>
  );
}

function FieldPage({ kind, categoryId }: { kind: Kind; categoryId?: CategoryId }) {
  const [history, setHistory] = useState<Array<string | null>>([null]);
  const [pendingImport, setPendingImport] = useState<Array<{ id: string; values: CustomFieldDraft[] }> | null>(null);
  const [busy, setBusy] = useState(false);
  const data = useQuery(api.recordFields.report, { kind, categoryId, cursor: history.at(-1) ?? null });
  const save = useMutation(api.recordFields.save);
  if (!data) return <p className="text-muted-foreground">Loading fields…</p>;
  if (!data.fields.length) return <p className="text-muted-foreground">No fields configured for {labels[kind].toLowerCase()}.</p>;
  const headers = ["id", "name", ...data.fields.map((f) => f.key)];
  const exportRows = data.rows.map((row) => {
    const raw = rawValuesFrom(data.fields, row.values);
    return [row.id, row.name, ...data.fields.map((f) => raw[f.key] ?? "")];
  });
  return (
    <>
      <TableFrame>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              {kind === "assetModels" ? <TableHead>Category</TableHead> : null}
              {data.fields.map((f) => (
                <TableHead key={f.key}>{f.label}</TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={data.fields.length + (kind === "assetModels" ? 2 : 1)} className="text-muted-foreground">
                  No records on this page.
                </TableCell>
              </TableRow>
            ) : (
              data.rows.map((row) => {
                const raw = rawValuesFrom(data.fields, row.values);
                return (
                  <TableRow key={row.id}>
                    <TableCell className="font-medium">{row.name}</TableCell>
                    {kind === "assetModels" ? (
                      <TableCell className="text-muted-foreground">{"subtitle" in row && row.subtitle ? row.subtitle : "—"}</TableCell>
                    ) : null}
                    {data.fields.map((field) => (
                      <TableCell key={field.key}>{displayFieldValue(field.fieldType, raw[field.key])}</TableCell>
                    ))}
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
      </TableFrame>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" disabled={history.length === 1} onClick={() => setHistory(history.slice(0, -1))}>
          Previous
        </Button>
        <span className="text-muted-foreground">Page {history.length}</span>
        <Button size="sm" variant="outline" disabled={!data.cursor} onClick={() => setHistory([...history, data.cursor])}>
          Next
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            const link = document.createElement("a");
            link.href = URL.createObjectURL(new Blob([toCsv(headers, exportRows)], { type: "text/csv;charset=utf-8" }));
            link.download = `${kind}-fields-${history.length}.csv`;
            link.click();
            URL.revokeObjectURL(link.href);
          }}
        >
          Export page as CSV
        </Button>
      </div>
      {data.canEdit ? (
        <Field className="max-w-md">
          <FieldLabel htmlFor={`import-${kind}-${categoryId ?? "all"}`}>
            Import an edited export (up to 100 rows, blank fields clear values)
          </FieldLabel>
          <Input
            id={`import-${kind}-${categoryId ?? "all"}`}
            type="file"
            accept=".csv"
            disabled={busy}
            onChange={async (event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (!file) return;
              try {
                if (file.size > 1_000_000) throw new Error("Use a CSV under 1 MB.");
                const updates = parseFieldUpdates(await file.text(), data.fields);
                setPendingImport(updates);
              } catch (error) {
                toast.error(readConvexError(error, error instanceof Error ? error.message : "Import failed."));
              }
            }}
          />
        </Field>
      ) : null}
      <AlertDialog open={pendingImport !== null} onOpenChange={(next) => (!next && !busy ? setPendingImport(null) : undefined)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Import custom fields?</AlertDialogTitle>
            <AlertDialogDescription>
              Replace custom field values on {pendingImport?.length ?? 0}{" "}
              {pendingImport?.length === 1 ? "record" : "records"}. Blank cells clear optional values.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              onClick={async () => {
                if (!pendingImport) return;
                setBusy(true);
                try {
                  await save({ kind, categoryId, rows: pendingImport });
                  setPendingImport(null);
                  toast.success("Custom fields imported");
                } catch (error) {
                  toast.error(readConvexError(error, "Import failed."));
                } finally {
                  setBusy(false);
                }
              }}
            >
              Import
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
