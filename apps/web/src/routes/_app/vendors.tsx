import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { VENDOR_KINDS, VENDOR_KIND_LABELS, readConvexError, type VendorKind } from "@itam/shared";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { ChevronRight, Download, Plus } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { CheckField } from "~/components/check-field";
import { TableSkeleton } from "~/components/loading";
import { OptionSelect } from "~/components/option-select";
import {
  FilterSelect,
  Page,
  PageHeader,
  SearchInput,
  SortHeader,
  StatGrid,
  StatTile,
  TableFrame,
  TableMessage,
  Toolbar,
  ariaSortFor,
  clickableRow,
  type SortState,
} from "~/components/page-kit";
import { ToneBadge } from "~/components/status-badges";
import { Button } from "~/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "~/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { VendorForm, emptyVendor } from "~/components/vendor-picker";

export const Route = createFileRoute("/_app/vendors")({
  head: () => ({ meta: [{ title: "Vendors · Nidus" }] }),
  component: VendorsPage,
});

type VendorSortKey = "name" | "kind" | "records" | "rmas";

function VendorsPage() {
  const navigate = useNavigate();
  const [archived, setArchived] = useState(false);
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);
  const [search, setSearch] = useState("");
  const [kindFilter, setKindFilter] = useState<string>("");
  const [onlyOpenRmas, setOnlyOpenRmas] = useState(false);
  const [sort, setSort] = useState<SortState<VendorSortKey>>({ key: "name", direction: "asc" });

  const data = useQuery(api.vendors.list, archived ? { includeArchived: true } : {});

  const visible = useMemo(() => {
    const term = search.trim().toLowerCase();
    const filtered = (data?.vendors ?? [])
      .filter((vendor) => !kindFilter || vendor.kind === kindFilter)
      .filter((vendor) => !onlyOpenRmas || vendor.counts.openRmas > 0)
      .filter(
        (vendor) =>
          !term ||
          vendor.name.toLowerCase().includes(term) ||
          vendor.aliases.some((alias) => alias.toLowerCase().includes(term)) ||
          (vendor.accountNumber ?? "").toLowerCase().includes(term) ||
          (vendor.contactName ?? "").toLowerCase().includes(term) ||
          (vendor.contactEmail ?? "").toLowerCase().includes(term) ||
          VENDOR_KIND_LABELS[vendor.kind].toLowerCase().includes(term),
      );
    return [...filtered].sort((left, right) => {
      let cmp = 0;
      if (sort.key === "name") cmp = left.name.localeCompare(right.name);
      else if (sort.key === "kind") cmp = VENDOR_KIND_LABELS[left.kind].localeCompare(VENDOR_KIND_LABELS[right.kind]);
      else if (sort.key === "records") cmp = left.counts.totalRecords - right.counts.totalRecords;
      else cmp = left.counts.openRmas - right.counts.openRmas;
      return sort.direction === "asc" ? cmp : -cmp;
    });
  }, [data?.vendors, kindFilter, onlyOpenRmas, search, sort.direction, sort.key]);

  return (
    <Page>
      <PageHeader
        title="Vendors"
        description="Manufacturers, resellers, software providers, repair depots, and recyclers linked to your assets, orders, invoices, contracts, and RMAs."
        actions={
          data?.canManage ? (
            <>
              {data.totals.unlinkedVendorNames > 0 ? (
                <Button type="button" variant="outline" onClick={() => setImporting(true)}>
                  <Download />
                  Import from records ({data.totals.unlinkedVendorNames})
                </Button>
              ) : null}
              <Button type="button" onClick={() => setAdding(true)}>
                <Plus />
                Add vendor
              </Button>
            </>
          ) : null
        }
      />

      {data ? (
        <StatGrid cols={data.canManage && data.totals.unlinkedVendorNames > 0 ? 4 : 3}>
          <StatTile
            label="Active vendors"
            value={data.totals.count}
            onClick={() => {
              setKindFilter("");
              setOnlyOpenRmas(false);
            }}
            active={!kindFilter && !onlyOpenRmas}
          />
          <StatTile label="With active contracts" value={data.totals.withContracts} />
          <StatTile
            label="With open RMAs"
            value={data.totals.withOpenRmas}
            tone={data.totals.withOpenRmas > 0 ? "warn" : undefined}
            onClick={() => setOnlyOpenRmas((cur) => !cur)}
            active={onlyOpenRmas}
          />
          {data.canManage && data.totals.unlinkedVendorNames > 0 ? (
            <StatTile
              label="Unlinked vendor names"
              value={data.totals.unlinkedVendorNames}
              tone="warn"
              hint="Found on existing records"
              onClick={() => setImporting(true)}
            />
          ) : null}
        </StatGrid>
      ) : null}

      <div className="flex flex-col gap-3">
        <Toolbar>
          <SearchInput value={search} onChange={setSearch} placeholder="Search name, alias, account #, or contact" />
          <FilterSelect
            ariaLabel="Type"
            value={kindFilter}
            onValueChange={setKindFilter}
            options={[
              { value: "", label: "Any type" },
              ...VENDOR_KINDS.map((kind) => ({ value: kind, label: VENDOR_KIND_LABELS[kind] })),
            ]}
          />
          <CheckField id="vendors-archived" label="Include archived" checked={archived} onCheckedChange={setArchived} />
        </Toolbar>

        <TableFrame>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead aria-sort={ariaSortFor(sort, "name")}>
                  <SortHeader column="name" sort={sort} onSort={setSort}>
                    Vendor
                  </SortHeader>
                </TableHead>
                <TableHead className="hidden sm:table-cell" aria-sort={ariaSortFor(sort, "kind")}>
                  <SortHeader column="kind" sort={sort} onSort={setSort}>
                    Type
                  </SortHeader>
                </TableHead>
                <TableHead className="hidden md:table-cell">Contact / Support</TableHead>
                <TableHead className="hidden text-right md:table-cell" aria-sort={ariaSortFor(sort, "records")}>
                  <SortHeader column="records" sort={sort} onSort={setSort} defaultDirection="desc" align="right">
                    Records
                  </SortHeader>
                </TableHead>
                <TableHead className="text-right" aria-sort={ariaSortFor(sort, "rmas")}>
                  <SortHeader column="rmas" sort={sort} onSort={setSort} defaultDirection="desc" align="right">
                    Open RMAs
                  </SortHeader>
                </TableHead>
                <TableHead className="w-8" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {data === undefined ? (
                <TableSkeleton colSpan={6} label="Loading vendors…" />
              ) : visible.length === 0 ? (
                <TableMessage colSpan={6}>
                  {data.vendors.length === 0
                    ? "No vendors yet. Add one or import names from your existing records."
                    : "No vendor matches these filters."}
                </TableMessage>
              ) : (
                visible.map((vendor) => {
                  const summaryParts = [
                    vendor.counts.assets > 0 ? `${vendor.counts.assets} asset${vendor.counts.assets === 1 ? "" : "s"}` : null,
                    vendor.counts.purchaseOrders > 0 ? `${vendor.counts.purchaseOrders} PO${vendor.counts.purchaseOrders === 1 ? "" : "s"}` : null,
                    vendor.counts.invoices > 0 ? `${vendor.counts.invoices} invoice${vendor.counts.invoices === 1 ? "" : "s"}` : null,
                    vendor.counts.contracts > 0 ? `${vendor.counts.contracts} contract${vendor.counts.contracts === 1 ? "" : "s"}` : null,
                    vendor.counts.licenses > 0 ? `${vendor.counts.licenses} license${vendor.counts.licenses === 1 ? "" : "s"}` : null,
                  ].filter(Boolean);
                  const subtitle = [
                    vendor.accountNumber ? `Acct ${vendor.accountNumber}` : null,
                    vendor.aliases.length > 0 ? `Also: ${vendor.aliases.slice(0, 2).join(", ")}` : null,
                  ]
                    .filter(Boolean)
                    .join(" · ");
                  return (
                    <TableRow
                      key={vendor.id}
                      {...clickableRow(
                        () => void navigate({ to: "/vendors/$vendorId", params: { vendorId: vendor.id } }),
                        `Open ${vendor.name}`,
                      )}
                    >
                      <TableCell>
                        <div className="flex flex-wrap items-center gap-2">
                          <Link
                            to="/vendors/$vendorId"
                            params={{ vendorId: vendor.id }}
                            className="font-medium hover:underline"
                          >
                            {vendor.name}
                          </Link>
                          {vendor.isArchived ? <ToneBadge tone="muted">Archived</ToneBadge> : null}
                        </div>
                        {subtitle ? <div className="text-xs text-muted-foreground">{subtitle}</div> : null}
                      </TableCell>
                      <TableCell className="hidden text-sm sm:table-cell">{VENDOR_KIND_LABELS[vendor.kind]}</TableCell>
                      <TableCell className="hidden text-xs text-muted-foreground md:table-cell">
                        <div>{vendor.contactName ?? vendor.supportEmail ?? vendor.supportPhone ?? "—"}</div>
                        {vendor.contactEmail ? <div>{vendor.contactEmail}</div> : null}
                      </TableCell>
                      <TableCell className="hidden text-right text-xs text-muted-foreground md:table-cell">
                        {summaryParts.length > 0 ? summaryParts.join(" · ") : "—"}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {vendor.counts.openRmas > 0 ? (
                          <ToneBadge tone="warn">{vendor.counts.openRmas}</ToneBadge>
                        ) : (
                          <span className="text-muted-foreground">0</span>
                        )}
                      </TableCell>
                      <TableCell>
                        <ChevronRight className="size-4 text-muted-foreground" />
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
        </TableFrame>
      </div>

      <Dialog open={adding} onOpenChange={setAdding}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Add vendor</DialogTitle>
            <DialogDescription>Keep contacts, payment terms, aliases, and RMA portal info in one place.</DialogDescription>
          </DialogHeader>
          {adding ? (
            <VendorForm
              initial={emptyVendor()}
              onDone={(vendorId) => {
                setAdding(false);
                void navigate({ to: "/vendors/$vendorId", params: { vendorId } });
              }}
            />
          ) : null}
        </DialogContent>
      </Dialog>

      <Dialog open={importing} onOpenChange={setImporting}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Import vendors from existing records</DialogTitle>
            <DialogDescription>
              Create vendor records from names already used on your assets, POs, invoices, contracts, licenses, repairs, and disposals — or attach a variant as an alias to an existing vendor.
            </DialogDescription>
          </DialogHeader>
          {importing ? (
            <ImportVendorsDialog
              existingVendors={(data?.vendors ?? []).filter((v) => !v.isArchived)}
              onClose={() => setImporting(false)}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </Page>
  );
}

function ImportVendorsDialog({
  existingVendors,
  onClose,
}: {
  existingVendors: ReadonlyArray<{ id: Id<"vendors">; name: string }>;
  onClose: () => void;
}) {
  const discovered = useQuery(api.vendors.discoverUnlinked, {});
  const importDiscovered = useMutation(api.vendors.importDiscovered);
  const addAlias = useMutation(api.vendors.addAlias);
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [kinds, setKinds] = useState<Record<string, VendorKind>>({});
  const [aliasTarget, setAliasTarget] = useState<Record<string, string>>({});
  const [pending, setPending] = useState(false);

  const suggestions = discovered?.suggestions ?? [];

  const isSelected = (name: string) => selected[name] ?? true;

  async function importChecked() {
    const items = suggestions
      .filter((item) => isSelected(item.name) && !aliasTarget[item.name])
      .map((item) => ({ name: item.name, kind: kinds[item.name] ?? item.suggestedKind }));
    const aliases = suggestions
      .filter((item) => Boolean(aliasTarget[item.name]))
      .map((item) => ({ vendorId: aliasTarget[item.name] as Id<"vendors">, alias: item.name }));

    if (items.length === 0 && aliases.length === 0) {
      toast.error("Select at least one vendor to import or merge as an alias.");
      return;
    }
    setPending(true);
    try {
      let created = 0;
      if (items.length > 0) {
        const res = await importDiscovered({ items: items.slice(0, 50) });
        created = res.created;
      }
      for (const entry of aliases) {
        await addAlias(entry);
      }
      toast.success(
        [
          created > 0 ? `Imported ${created} vendor${created === 1 ? "" : "s"}` : null,
          aliases.length > 0 ? `added ${aliases.length} alias${aliases.length === 1 ? "" : "es"}` : null,
        ]
          .filter(Boolean)
          .join(" and ") + ".",
      );
      onClose();
    } catch (caught) {
      toast.error(readConvexError(caught, "Could not import vendors."));
      setPending(false);
    }
  }

  if (discovered === undefined) {
    return <p className="py-4 text-sm text-muted-foreground">Scanning existing records…</p>;
  }
  if (suggestions.length === 0) {
    return (
      <div className="flex flex-col gap-4">
        <p className="text-sm text-muted-foreground">Every vendor name found in your records already matches a Vendor.</p>
        <DialogFooter>
          <Button type="button" onClick={onClose}>
            Done
          </Button>
        </DialogFooter>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="max-h-96 overflow-y-auto rounded-lg border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Type</TableHead>
              {existingVendors.length > 0 ? <TableHead>Or alias into</TableHead> : null}
            </TableRow>
          </TableHeader>
          <TableBody>
            {suggestions.map((item) => {
              const mergeInto = aliasTarget[item.name] ?? "";
              return (
                <TableRow key={item.name}>
                  <TableCell>
                    <CheckField
                      id={`imp-${item.name}`}
                      label={
                        <span>
                          {item.name}{" "}
                          <span className="text-xs text-muted-foreground">
                            ({item.total} record{item.total === 1 ? "" : "s"})
                          </span>
                        </span>
                      }
                      checked={Boolean(mergeInto) || isSelected(item.name)}
                      disabled={Boolean(mergeInto)}
                      onCheckedChange={(checked) => setSelected((cur) => ({ ...cur, [item.name]: checked }))}
                    />
                  </TableCell>
                  <TableCell>
                    <OptionSelect
                      value={kinds[item.name] ?? item.suggestedKind}
                      disabled={Boolean(mergeInto)}
                      onValueChange={(value) => setKinds((cur) => ({ ...cur, [item.name]: value as VendorKind }))}
                      options={VENDOR_KINDS.map((kind) => ({ value: kind, label: VENDOR_KIND_LABELS[kind] }))}
                    />
                  </TableCell>
                  {existingVendors.length > 0 ? (
                    <TableCell>
                      <OptionSelect
                        value={mergeInto}
                        onValueChange={(value) => setAliasTarget((cur) => ({ ...cur, [item.name]: value }))}
                        options={[
                          { value: "", label: "Create new" },
                          ...existingVendors.map((v) => ({ value: v.id, label: `Alias → ${v.name}` })),
                        ]}
                      />
                    </TableCell>
                  ) : null}
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button type="button" disabled={pending} onClick={() => void importChecked()}>
          {pending ? "Importing…" : "Apply"}
        </Button>
      </DialogFooter>
    </div>
  );
}
