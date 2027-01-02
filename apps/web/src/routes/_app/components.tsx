import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  COMPONENT_CATEGORIES,
  COMPONENT_CATEGORY_LABELS,
  formatMinor,
  readConvexError,
  type ComponentCategory,
} from "@itam/shared";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { ChevronRight, Cpu, Plus } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { LocationPicker } from "~/components/catalog-pickers";
import { CheckField } from "~/components/check-field";
import { TableSkeleton } from "~/components/loading";
import { MoneyFields, moneyDraft, readMoney } from "~/components/money-fields";
import { OptionSelect } from "~/components/option-select";
import {
  FilterSelect,
  Page,
  PageHeader,
  SearchInput,
  StatGrid,
  StatTile,
  TableFrame,
  TableMessage,
  Toolbar,
  clickableRow,
} from "~/components/page-kit";
import { ToneBadge } from "~/components/status-badges";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "~/components/ui/dialog";
import { Field, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { Textarea } from "~/components/ui/textarea";
import { VendorInput } from "~/components/vendor-picker";

export const Route = createFileRoute("/_app/components")({
  head: () => ({ meta: [{ title: "Components · Nidus" }] }),
  component: ComponentsPage,
});

function ComponentsPage() {
  const navigate = useNavigate();
  const [includeArchived, setIncludeArchived] = useState(false);
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<string>("");
  const [creating, setCreating] = useState(false);
  const data = useQuery(api.assetComponents.list, { includeArchived });

  const items = useMemo(() => {
    const term = search.trim().toLowerCase();
    return (data?.items ?? []).filter((row) => {
      if (categoryFilter && row.category !== categoryFilter) return false;
      if (!term) return true;
      return (
        row.name.toLowerCase().includes(term) ||
        (row.partNumber ?? "").toLowerCase().includes(term) ||
        (row.vendor ?? "").toLowerCase().includes(term) ||
        row.categoryLabel.toLowerCase().includes(term)
      );
    });
  }, [categoryFilter, data?.items, search]);

  const totals = useMemo(() => {
    const active = (data?.items ?? []).filter((i) => !i.isArchived);
    return {
      types: active.length,
      totalQty: active.reduce((s, i) => s + i.totalQty, 0),
      installedQty: active.reduce((s, i) => s + i.installedQty, 0),
      availableQty: active.reduce((s, i) => s + i.availableQty, 0),
    };
  }, [data?.items]);

  return (
    <Page>
      <PageHeader
        title="Components"
        description="Internal hardware components like RAM kits, NVMe drives, optics, GPUs, and power supplies installed inside assets."
        actions={
          data?.canManage ? (
            <Button type="button" onClick={() => setCreating(true)}>
              <Plus />
              Add component
            </Button>
          ) : null
        }
      />

      <StatGrid>
        <StatTile label="Component types" value={totals.types} />
        <StatTile label="Total units" value={totals.totalQty} />
        <StatTile label="Installed in assets" value={totals.installedQty} />
        <StatTile
          label="Available spares"
          value={totals.availableQty}
          tone={totals.availableQty === 0 && totals.types > 0 ? "warn" : undefined}
        />
      </StatGrid>

      <Toolbar>
        <SearchInput value={search} onChange={setSearch} placeholder="Search name, part number, vendor, or type" />
        <FilterSelect
          ariaLabel="Category"
          value={categoryFilter}
          onValueChange={setCategoryFilter}
          options={[
            { value: "", label: "All types" },
            ...COMPONENT_CATEGORIES.map((c) => ({ value: c, label: COMPONENT_CATEGORY_LABELS[c] })),
          ]}
        />
        <CheckField
          id="components-show-archived"
          label="Show archived"
          checked={includeArchived}
          onCheckedChange={setIncludeArchived}
        />
      </Toolbar>

      <TableFrame>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Component</TableHead>
              <TableHead className="hidden sm:table-cell">Type</TableHead>
              <TableHead className="hidden md:table-cell">Vendor / Location</TableHead>
              <TableHead className="text-right">Installed</TableHead>
              <TableHead className="text-right">Available</TableHead>
              <TableHead className="hidden text-right lg:table-cell">Unit cost</TableHead>
              <TableHead className="w-8" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {data === undefined ? (
              <TableSkeleton colSpan={7} label="Loading components…" />
            ) : items.length === 0 ? (
              <TableMessage colSpan={7}>
                <span className="inline-flex items-center gap-2">
                  <Cpu className="size-4 text-muted-foreground" />
                  {data.items.length === 0 ? "No hardware components yet." : "No component matches these filters."}
                </span>
              </TableMessage>
            ) : (
              items.map((row) => (
                <TableRow
                  key={row.id}
                  {...clickableRow(
                    () => void navigate({ to: "/components/$componentId", params: { componentId: row.id } }),
                    `Open ${row.name}`,
                  )}
                >
                  <TableCell>
                    <div className="flex flex-wrap items-center gap-2 font-medium">
                      <span>{row.name}</span>
                      {row.isArchived ? <ToneBadge tone="muted">Archived</ToneBadge> : null}
                    </div>
                    {row.partNumber ? (
                      <div className="font-mono text-xs text-muted-foreground">{row.partNumber}</div>
                    ) : null}
                  </TableCell>
                  <TableCell className="hidden text-sm sm:table-cell">{row.categoryLabel}</TableCell>
                  <TableCell className="hidden text-sm text-muted-foreground md:table-cell">
                    {[row.vendor, row.locationName].filter(Boolean).join(" · ") || "—"}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{row.installedQty}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    <ToneBadge tone={row.availableQty > 0 ? "good" : "warn"}>
                      {row.availableQty} / {row.totalQty}
                    </ToneBadge>
                  </TableCell>
                  <TableCell className="hidden text-right tabular-nums lg:table-cell">
                    {row.unitCostMinor !== null && row.currency ? formatMinor(row.unitCostMinor, row.currency) : "—"}
                  </TableCell>
                  <TableCell>
                    <ChevronRight className="size-4 text-muted-foreground" />
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </TableFrame>

      <Dialog open={creating} onOpenChange={setCreating}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Add hardware component</DialogTitle>
            <DialogDescription>Track spare or installed parts by quantity, part number, and cost.</DialogDescription>
          </DialogHeader>
          {creating ? <ComponentForm onDone={() => setCreating(false)} /> : null}
        </DialogContent>
      </Dialog>
    </Page>
  );
}

export function ComponentForm({
  initial,
  onDone,
}: {
  initial?: {
    id: Id<"assetComponents">;
    name: string;
    category: ComponentCategory;
    partNumber: string | null;
    vendor: string | null;
    vendorId: Id<"vendors"> | null;
    locationId: Id<"locations"> | null;
    totalQty: number;
    unitCostMinor: number | null;
    currency: string | null;
    notes: string | null;
  };
  onDone: () => void;
}) {
  const save = useMutation(api.assetComponents.save);
  const locations = useQuery(api.locations.list, {});
  const [name, setName] = useState(initial?.name ?? "");
  const [category, setCategory] = useState<ComponentCategory>(initial?.category ?? "memory");
  const [partNumber, setPartNumber] = useState(initial?.partNumber ?? "");
  const [vendor, setVendor] = useState(initial?.vendor ?? "");
  const [vendorId, setVendorId] = useState<Id<"vendors"> | undefined>(initial?.vendorId ?? undefined);
  const [locationId, setLocationId] = useState<string>(initial?.locationId ?? "");
  const [totalQty, setTotalQty] = useState(String(initial?.totalQty ?? 1));
  const [price, setPrice] = useState(() =>
    moneyDraft(initial?.unitCostMinor ?? undefined, initial?.currency ?? undefined),
  );
  const [notes, setNotes] = useState(initial?.notes ?? "");
  const [busy, setBusy] = useState(false);

  const money = readMoney(price, "Unit cost");

  async function submit() {
    if (!money.ok) return;
    setBusy(true);
    try {
      await save({
        ...(initial ? { componentId: initial.id } : {}),
        name: name.trim(),
        category,
        partNumber: partNumber.trim() || undefined,
        vendor: vendor.trim() || undefined,
        ...(vendorId ? { vendorId } : {}),
        ...(locationId ? { locationId: locationId as Id<"locations"> } : {}),
        totalQty: Number(totalQty),
        ...(money.value ? { unitCostMinor: money.value.minor, currency: money.value.currency } : {}),
        notes: notes.trim() || undefined,
      });
      toast.success(initial ? "Component updated." : "Component added.");
      onDone();
    } catch (error) {
      toast.error(readConvexError(error, "Could not save component."));
      setBusy(false);
    }
  }

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <Field>
        <FieldLabel htmlFor="comp-name">Name</FieldLabel>
        <Input
          id="comp-name"
          required
          maxLength={120}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="32GB DDR5 SO-DIMM, 1TB NVMe M.2, 10G SFP+ Transceiver…"
        />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="comp-category">Type</FieldLabel>
          <OptionSelect
            id="comp-category"
            value={category}
            onValueChange={(val) => setCategory(val as ComponentCategory)}
            options={COMPONENT_CATEGORIES.map((c) => ({ value: c, label: COMPONENT_CATEGORY_LABELS[c] }))}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="comp-qty">Total quantity</FieldLabel>
          <Input
            id="comp-qty"
            type="number"
            min={0}
            required
            value={totalQty}
            onChange={(e) => setTotalQty(e.target.value)}
          />
        </Field>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="comp-part">Part number (optional)</FieldLabel>
          <Input id="comp-part" maxLength={80} value={partNumber} onChange={(e) => setPartNumber(e.target.value)} />
        </Field>
        <Field>
          <FieldLabel htmlFor="comp-vendor">Vendor (optional)</FieldLabel>
          <VendorInput
            id="comp-vendor"
            value={vendor}
            onChange={(val, id) => {
              setVendor(val);
              setVendorId(id);
            }}
          />
        </Field>
      </div>
      <Field>
        <FieldLabel>Storage location (optional)</FieldLabel>
        <LocationPicker
          ariaLabel="Storage location"
          locations={locations?.locations ?? []}
          loading={locations === undefined}
          value={locationId}
          onValueChange={setLocationId}
          noneLabel="No location"
        />
      </Field>
      <MoneyFields id="comp-price" label="Unit cost (optional)" value={price} onChange={setPrice} />
      <Field>
        <FieldLabel htmlFor="comp-notes">Notes (optional)</FieldLabel>
        <Textarea id="comp-notes" rows={2} maxLength={800} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </Field>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" disabled={busy || !name.trim() || !money.ok}>
          {initial ? "Save changes" : "Add component"}
        </Button>
      </DialogFooter>
    </form>
  );
}
