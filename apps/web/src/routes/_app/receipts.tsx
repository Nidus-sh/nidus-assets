import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { useMyAccess } from "~/components/access-gate";
import {
  RECEIPT_KINDS,
  RECEIPT_KIND_LABELS,
  RECEIPT_STATUSES,
  RECEIPT_STATUS_LABELS,
  type ReceiptKind,
  type ReceiptStatus,
} from "@itam/shared";
import { createFileRoute, Link, Outlet, useMatch, useNavigate } from "@tanstack/react-router";
import { useQuery } from "convex/react";
import { ChevronRight, Package, Plus, ShoppingCart, User } from "lucide-react";
import { useMemo, useState } from "react";
import { KitCheckout } from "~/components/kits";
import { TableSkeleton } from "~/components/loading";
import {
  FilterSelect,
  Page,
  PageHeader,
  SearchInput,
  SortHeader,
  TableFrame,
  TableMessage,
  Toolbar,
  ariaSortFor,
  clickableRow,
  formatDate,
  type SortState,
} from "~/components/page-kit";
import { PersonPicker, type PickedPerson } from "~/components/person-picker";
import { ModuleOff } from "~/components/projects-kit";
import { CheckoutDialog, ReceiptStatusBadge } from "~/components/receipts";
import { ToneBadge } from "~/components/status-badges";
import { Button } from "~/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "~/components/ui/dialog";
import { Field, FieldLabel } from "~/components/ui/field";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { useFeature } from "~/lib/features";
import { useDebounced } from "~/lib/use-debounced";

export const Route = createFileRoute("/_app/receipts")({
  head: () => ({ meta: [{ title: "Receipts · Nidus" }] }),
  component: ReceiptsPage,
});

function ReceiptsPage() {
  const on = useFeature("receipts");
  if (on === undefined) return null;
  if (!on) return <ModuleOff feature="receipts" />;
  return <ReceiptsPageGated />;
}

function ReceiptsPageGated() {
  const detail = useMatch({ from: "/_app/receipts/$receiptId", shouldThrow: false });
  if (detail) {
    return <Outlet />;
  }
  return <ReceiptsList />;
}

const ALL = "all";

type ReceiptRow = {
  id: string;
  reference: string;
  kind?: ReceiptKind;
  status: ReceiptStatus;
  recipientName: string;
  lineCount: number;
  requestedAt: number;
  signedAt: number | null;
  itemsChanged?: boolean | null;
};

type ReceiptSortKey = "reference" | "recipient" | "status" | "requested";
type CheckoutTarget = { userId: Id<"users"> } | { personId: Id<"directoryPeople"> };

function SortableReceiptsTable({
  receipts,
  showRecipient,
  empty,
}: {
  receipts: ReceiptRow[] | undefined;
  showRecipient: boolean;
  empty: string;
}) {
  const navigate = useNavigate();
  const [sort, setSort] = useState<SortState<ReceiptSortKey>>({ key: "requested", direction: "desc" });
  const columns = showRecipient ? 5 : 4;

  const sorted = useMemo(() => {
    if (!receipts) return [];
    const dir = sort.direction === "asc" ? 1 : -1;
    return [...receipts].sort((left, right) => {
      switch (sort.key) {
        case "reference":
          return left.reference.localeCompare(right.reference) * dir;
        case "recipient":
          return left.recipientName.localeCompare(right.recipientName) * dir;
        case "status":
          return RECEIPT_STATUS_LABELS[left.status].localeCompare(RECEIPT_STATUS_LABELS[right.status]) * dir;
        case "requested":
          return (left.requestedAt - right.requestedAt) * dir;
      }
    });
  }, [receipts, sort]);

  return (
    <TableFrame>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead aria-sort={ariaSortFor(sort, "reference")}>
              <SortHeader column="reference" sort={sort} onSort={setSort}>
                Receipt
              </SortHeader>
            </TableHead>
            {showRecipient ? (
              <TableHead aria-sort={ariaSortFor(sort, "recipient")}>
                <SortHeader column="recipient" sort={sort} onSort={setSort}>
                  Recipient
                </SortHeader>
              </TableHead>
            ) : null}
            <TableHead aria-sort={ariaSortFor(sort, "status")}>
              <SortHeader column="status" sort={sort} onSort={setSort}>
                Status
              </SortHeader>
            </TableHead>
            <TableHead className="hidden text-right sm:table-cell" aria-sort={ariaSortFor(sort, "requested")}>
              <SortHeader column="requested" sort={sort} onSort={setSort} defaultDirection="desc" align="right">
                Requested
              </SortHeader>
            </TableHead>
            <TableHead className="w-8" />
          </TableRow>
        </TableHeader>
        <TableBody>
          {receipts === undefined ? (
            <TableSkeleton colSpan={columns} label="Loading receipts…" />
          ) : sorted.length === 0 ? (
            <TableMessage colSpan={columns}>{empty}</TableMessage>
          ) : (
            sorted.map((row) => (
              <TableRow
                key={row.id}
                {...clickableRow(() => void navigate({ to: "/receipts/$receiptId", params: { receiptId: row.id } }))}
              >
                <TableCell>
                  <div className="flex flex-wrap items-center gap-2">
                    <Link
                      to="/receipts/$receiptId"
                      params={{ receiptId: row.id }}
                      className="font-mono font-medium hover:underline"
                    >
                      {row.reference}
                    </Link>
                    {row.kind === "sale" ? <ToneBadge tone="info">{RECEIPT_KIND_LABELS.sale}</ToneBadge> : null}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {row.lineCount} {row.lineCount === 1 ? "item" : "items"}
                  </div>
                </TableCell>
                {showRecipient ? <TableCell className="whitespace-normal">{row.recipientName}</TableCell> : null}
                <TableCell>
                  <ReceiptStatusBadge status={row.status} itemsChanged={row.itemsChanged} />
                  {row.signedAt ? <div className="mt-1 text-xs text-muted-foreground">{formatDate(row.signedAt)}</div> : null}
                </TableCell>
                <TableCell className="hidden text-right text-muted-foreground sm:table-cell">
                  {formatDate(row.requestedAt)}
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
  );
}

function ReceiptsList() {
  const navigate = useNavigate();
  const access = useMyAccess();
  const permissions = access?.permissions ?? [];
  const canReadAll = permissions.includes("people.read");
  const canStartReceipt = permissions.some((permission) => permission === "assets.assign" || permission === "inventory.write");
  const mine = useQuery(api.receipts.listMine, access ? {} : "skip");
  const [status, setStatus] = useState<ReceiptStatus | typeof ALL>("pending");
  const [kind, setKind] = useState<ReceiptKind | typeof ALL>(ALL);
  const [search, setSearch] = useState("");
  const [mineSearch, setMineSearch] = useState("");
  const [mineStatus, setMineStatus] = useState<ReceiptStatus | typeof ALL>(ALL);
  const [startOpen, setStartOpen] = useState(false);
  const [pickedPerson, setPickedPerson] = useState<PickedPerson | null>(null);
  const [checkoutTarget, setCheckoutTarget] = useState<CheckoutTarget | null>(null);
  const [kitTarget, setKitTarget] = useState<CheckoutTarget | null>(null);
  const term = useDebounced(search.trim(), 250);
  const everyone = useQuery(
    api.receipts.list,
    canReadAll
      ? {
          ...(status === ALL ? {} : { status }),
          ...(kind === ALL ? {} : { kind }),
          ...(term ? { search: term } : {}),
        }
      : "skip",
  );

  const filteredMine = useMemo(() => {
    if (!mine?.receipts) return undefined;
    const needle = mineSearch.trim().toLowerCase();
    return mine.receipts.filter((row) => {
      if (mineStatus !== ALL && row.status !== mineStatus) return false;
      if (!needle) return true;
      return row.reference.toLowerCase().includes(needle) || row.recipientName.toLowerCase().includes(needle);
    });
  }, [mine?.receipts, mineSearch, mineStatus]);

  const pickedTarget: CheckoutTarget | null = pickedPerson?.userId
    ? { userId: pickedPerson.userId }
    : pickedPerson?.personId
      ? { personId: pickedPerson.personId }
      : null;

  const mineSection = (
    <div className="flex flex-col gap-3">
      <Toolbar>
        <SearchInput
          value={mineSearch}
          onChange={setMineSearch}
          placeholder="Search reference"
          label="Search my receipts"
        />
        <FilterSelect
          ariaLabel="Status"
          value={mineStatus}
          onValueChange={(value) => setMineStatus(value as ReceiptStatus | typeof ALL)}
          options={[
            { value: ALL, label: "Every status" },
            ...RECEIPT_STATUSES.map((value) => ({ value, label: RECEIPT_STATUS_LABELS[value] })),
          ]}
        />
      </Toolbar>
      <SortableReceiptsTable
        receipts={filteredMine}
        showRecipient={false}
        empty={
          mineSearch.trim() || mineStatus !== ALL
            ? "No receipts match these filters."
            : "Nobody has asked you to sign a receipt."
        }
      />
    </div>
  );

  return (
    <Page>
      <PageHeader
        title="Receipts"
        description="Signed receipts for equipment handed to staff and asset sales. Only the named person can sign their own receipt."
        actions={
          canStartReceipt ? (
            <Button
              type="button"
              onClick={() => {
                setPickedPerson(null);
                setStartOpen(true);
              }}
            >
              <Plus />
              New receipt
            </Button>
          ) : null
        }
      />
      {canReadAll ? (
        <Tabs defaultValue="everyone">
          <TabsList>
            <TabsTrigger value="everyone">Everyone</TabsTrigger>
            <TabsTrigger value="mine">Mine</TabsTrigger>
          </TabsList>
          <TabsContent value="everyone" className="flex flex-col gap-3">
            <Toolbar>
              <SearchInput
                value={search}
                onChange={setSearch}
                placeholder="Person, reference, tag or serial"
                label="Search receipts"
              />
              <FilterSelect
                ariaLabel="Type"
                value={kind}
                onValueChange={(value) => setKind(value as ReceiptKind | typeof ALL)}
                options={[
                  { value: ALL, label: "Every type" },
                  ...RECEIPT_KINDS.map((value) => ({ value, label: RECEIPT_KIND_LABELS[value] })),
                ]}
              />
              <FilterSelect
                ariaLabel="Status"
                value={status}
                onValueChange={(value) => setStatus(value as ReceiptStatus | typeof ALL)}
                options={[
                  { value: ALL, label: "Every status" },
                  ...RECEIPT_STATUSES.map((value) => ({ value, label: RECEIPT_STATUS_LABELS[value] })),
                ]}
              />
            </Toolbar>
            <SortableReceiptsTable
              receipts={everyone?.receipts}
              showRecipient
              empty="No receipts match. Start a checkout above, request one from a person's page, or sell a device."
            />
            {everyone?.capped ? (
              <p className="text-xs text-muted-foreground">
                {term
                  ? "Showing the first 100 matches among recent receipts. Type more to narrow it down."
                  : "Showing the 100 most recent. Search to find older ones."}
              </p>
            ) : null}
          </TabsContent>
          <TabsContent value="mine">{mineSection}</TabsContent>
        </Tabs>
      ) : (
        mineSection
      )}

      <Dialog open={startOpen} onOpenChange={setStartOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>New receipt</DialogTitle>
            <DialogDescription>
              Pick who is receiving equipment. Check out assets and stock on one receipt, issue a kit, or open their page to
              request a receipt for items they already hold.
            </DialogDescription>
          </DialogHeader>
          <Field>
            <FieldLabel htmlFor="receipt-start-person">Recipient</FieldLabel>
            <PersonPicker id="receipt-start-person" clearable value={pickedPerson} onChange={setPickedPerson} />
          </Field>
          <DialogFooter className="flex-wrap gap-2">
            {pickedPerson ? (
              <Button
                type="button"
                variant="ghost"
                className="mr-auto"
                onClick={() => {
                  setStartOpen(false);
                  if (pickedPerson.personId) {
                    void navigate({ to: "/people/directory/$personId", params: { personId: pickedPerson.personId } });
                  } else if (pickedPerson.userId) {
                    void navigate({ to: "/people/$userId", params: { userId: pickedPerson.userId } });
                  }
                }}
              >
                <User />
                Open person
              </Button>
            ) : null}
            <Button
              type="button"
              variant="outline"
              disabled={!pickedTarget}
              onClick={() => {
                if (!pickedTarget) return;
                setStartOpen(false);
                setKitTarget(pickedTarget);
              }}
            >
              <Package />
              Check out kit
            </Button>
            <Button
              type="button"
              disabled={!pickedTarget}
              onClick={() => {
                if (!pickedTarget) return;
                setStartOpen(false);
                setCheckoutTarget(pickedTarget);
              }}
            >
              <ShoppingCart />
              Check out items
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {checkoutTarget ? <CheckoutDialog target={checkoutTarget} onClose={() => setCheckoutTarget(null)} /> : null}
      {kitTarget ? <KitCheckout target={kitTarget} close={() => setKitTarget(null)} /> : null}
    </Page>
  );
}
