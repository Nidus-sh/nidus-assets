import { api } from "@itam/convex/api";
import { useMyAccess } from "~/components/access-gate";
import {
  RECEIPT_KINDS,
  RECEIPT_KIND_LABELS,
  RECEIPT_STATUSES,
  RECEIPT_STATUS_LABELS,
  type ReceiptKind,
  type ReceiptStatus,
} from "@itam/shared";
import { createFileRoute, Outlet, useMatch } from "@tanstack/react-router";
import { useQuery } from "convex/react";
import { useState } from "react";
import { FilterSelect, Page, PageHeader, SearchInput, Toolbar } from "~/components/page-kit";
import { useDebounced } from "~/lib/use-debounced";
import { ReceiptsTable } from "~/components/receipts";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { useFeature } from "~/lib/features";
import { ModuleOff } from "~/components/projects-kit";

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

function ReceiptsList() {
  const access = useMyAccess();
  const canReadAll = access?.permissions.includes("people.read") ?? false;
  const mine = useQuery(api.receipts.listMine, access ? {} : "skip");
  const [status, setStatus] = useState<ReceiptStatus | typeof ALL>("pending");
  const [kind, setKind] = useState<ReceiptKind | typeof ALL>(ALL);
  const [search, setSearch] = useState("");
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

  const mineTable = (
    <ReceiptsTable receipts={mine?.receipts} showRecipient={false} empty="Nobody has asked you to sign a receipt." />
  );

  return (
    <Page>
      <PageHeader
        title="Receipts"
        description="Signed receipts for equipment handed to staff and asset sales. Only the named person can sign their own receipt."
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
            <ReceiptsTable
              receipts={everyone?.receipts}
              showRecipient
              empty="No receipts match. Request one from a person's page, when assigning an asset, or when selling a device."
            />
            {everyone?.capped ? (
              <p className="text-xs text-muted-foreground">
                {term
                  ? "Showing the first 100 matches among recent receipts. Type more to narrow it down."
                  : "Showing the 100 most recent. Search to find older ones."}
              </p>
            ) : null}
          </TabsContent>
          <TabsContent value="mine">{mineTable}</TabsContent>
        </Tabs>
      ) : (
        mineTable
      )}
    </Page>
  );
}
