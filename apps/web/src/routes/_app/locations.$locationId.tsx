import { RecordFields } from "~/components/record-fields";
import { api } from "@itam/convex/api";
import { useMyAccess } from "~/components/access-gate";
import { LOCATION_KIND_LABELS, locationLabelPayload } from "@itam/shared";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery } from "convex/react";
import { ChevronRight, MoreHorizontal, Pencil } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { extraFieldRows } from "~/components/extra-fields-editor";
import { PageSkeleton } from "~/components/loading";
import { LocationContents } from "~/components/location-contents";
import { LocationForm } from "~/components/location-form";
import { DetailList, Page, PageHeader, Section, TableFrame, TableMessage, clickableRow } from "~/components/page-kit";
import { PrintLabelButton } from "~/components/print-label";
import { ScanLabel } from "~/components/scan-label";
import { ToneBadge } from "~/components/status-badges";
import { Button } from "~/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "~/components/ui/dropdown-menu";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { treeOrder } from "~/lib/location-tree";

export const Route = createFileRoute("/_app/locations/$locationId")({
  component: LocationPage,
});

function LocationPage() {
  const { locationId } = Route.useParams();
  const navigate = useNavigate();
  const locations = useQuery(api.locations.list, {});
  const access = useMyAccess();
  const permissions = access?.permissions ?? [];
  const canWriteAssets = permissions.includes("assets.write");
  const canWriteStock = permissions.includes("inventory.write");
  const canWrite = canWriteAssets || canWriteStock;
  const [editing, setEditing] = useState(false);
  const tree = useMemo(() => treeOrder(locations?.locations ?? []), [locations]);
  if (locations === undefined) {
    return <PageSkeleton variant="detail" stats={0} label="Loading location…" />;
  }
  const current = tree.find((row) => row.id === locationId);
  if (!current) {
    return <p className="text-sm text-muted-foreground">This location was not found in your company.</p>;
  }
  const parent = tree.find((row) => row.id === current.parentId) ?? null;
  const children = tree.filter((row) => row.parentId === current.id);
  const open = (id: string) => void navigate({ to: "/locations/$locationId", params: { locationId: id } });

  return (
    <Page>
      <PageHeader
        eyebrow={
          <span className="flex flex-wrap items-center gap-1">
            <Link to="/locations" className="hover:text-foreground hover:underline">
              Locations
            </Link>
            <ChevronRight className="size-3" />
            {current.trail.length > 0 ? (
              <>
                <span>{current.trail.join(" / ")}</span>
                <ChevronRight className="size-3" />
              </>
            ) : null}
          </span>
        }
        title={current.name}
        description={
          <span className="mt-1 flex flex-wrap items-center gap-2">
            <ToneBadge tone={current.kind === "office" ? "info" : "neutral"}>
              {current.kindName ?? LOCATION_KIND_LABELS[current.kind]}
            </ToneBadge>
            <span className="font-mono text-xs">{current.code ?? "No code"}</span>
          </span>
        }
        actions={
          <>
            {current.code ? (
              <PrintLabelButton labels={[{ payload: locationLabelPayload(current.code), name: current.name }]} />
            ) : null}
            {canWrite ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button type="button" variant="outline" size="icon" aria-label="More actions">
                    <MoreHorizontal />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem disabled={editing} onSelect={() => setEditing(true)}>
                    <Pencil />
                    Edit location
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
          </>
        }
      />

      {editing && canWrite ? (
        <Section title="Edit location">
          <div className="rounded-lg border p-4">
            <LocationForm
              key={current.id}
              locations={tree}
              location={current}
              onSaved={() => setEditing(false)}
              onCancel={() => setEditing(false)}
            />
          </div>
        </Section>
      ) : current.address || (current.extraFields ?? []).length > 0 ? (
        <Section title="Details">
          <div className="rounded-lg border p-4">
            <DetailList
              items={[
                ...(current.address
                  ? [
                      [
                        "Address",
                        <a
                          href={`https://maps.apple.com/?q=${encodeURIComponent(current.address)}`}
                          target="_blank"
                          rel="noreferrer"
                          className="hover:underline"
                        >
                          {current.address}
                        </a>,
                      ] as [string, ReactNode],
                    ]
                  : []),
                ...extraFieldRows(current.extraFields ?? []),
              ]}
            />
          </div>
        </Section>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="flex min-w-0 flex-col gap-6">
          <Section
            title="Inside"
            description={children.length === 0 ? undefined : "Rooms, shelves, and bins under this location."}
          >
            <TableFrame>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Location</TableHead>
                    <TableHead>Code</TableHead>
                    <TableHead className="hidden sm:table-cell">Kind</TableHead>
                    <TableHead className="w-8" />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {children.length === 0 ? (
                    <TableMessage colSpan={4}>Nothing is nested under this location.</TableMessage>
                  ) : (
                    children.map((row) => (
                      <TableRow key={row.id} {...clickableRow(() => open(row.id))}>
                        <TableCell className="font-medium">{row.name}</TableCell>
                        <TableCell className="font-mono text-xs">{row.code ?? <span className="text-muted-foreground">—</span>}</TableCell>
                        <TableCell className="hidden sm:table-cell">
                          <ToneBadge tone={row.kind === "office" ? "info" : "neutral"}>{row.kindName ?? LOCATION_KIND_LABELS[row.kind]}</ToneBadge>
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
          </Section>
          <LocationContents
            key={current.id}
            locationId={current.id}
            locationName={current.name}
            canWriteAssets={canWriteAssets}
            canWriteStock={canWriteStock}
          />
          {parent ? (
            <p className="text-sm text-muted-foreground">
              Inside{" "}
              <button type="button" className="font-medium text-foreground hover:underline" onClick={() => open(parent.id)}>
                {parent.name}
              </button>
              .
            </p>
          ) : null}
        </div>
        <Section title="Label">
          <div className="rounded-lg border p-4">
            {current.code ? (
              <ScanLabel title="Location label" payload={locationLabelPayload(current.code)} />
            ) : (
              <p className="text-sm text-muted-foreground">This location has no code, so it has no label to scan or print.</p>
            )}
          </div>
        </Section>
      </div>
      <RecordFields key={locationId} kind="locations" id={locationId} />
    </Page>
  );
}
