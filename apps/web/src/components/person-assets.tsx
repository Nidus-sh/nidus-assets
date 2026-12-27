import { api } from "@itam/convex/api";
import { useMyAccess } from "~/components/access-gate";
import { ASSET_CONDITION_LABELS, readConvexError, type PersonLifecycle } from "@itam/shared";
import { useNavigate } from "@tanstack/react-router";
import { useMutation } from "convex/react";
import { ChevronRight } from "lucide-react";
import { toast } from "sonner";
import { Section, TableFrame, TableMessage, clickableRow, formatDate } from "~/components/page-kit";
import { formatDay } from "~/components/projects-kit";
import { ToneBadge } from "~/components/status-badges";
import { Button } from "~/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";

export const LIFECYCLE_LABELS: Record<PersonLifecycle, string> = {
  active: "Active",
  offboarding: "Offboarding",
  offboarded: "Offboarded",
};

export function lifecycleTone(lifecycle: PersonLifecycle) {
  return lifecycle === "active" ? "good" : lifecycle === "offboarding" ? "warn" : "muted";
}

/** Offboarding buttons for the page header. Flags assets for return; never retires or unassigns them. */
export function LifecycleActions({ userId, lifecycle }: { userId: string; lifecycle: PersonLifecycle }) {
  const access = useMyAccess();
  const setLifecycle = useMutation(api.people.setLifecycle);
  if (!(access?.permissions.includes("assets.assign") ?? false)) {
    return null;
  }
  const change = (next: PersonLifecycle) => {
    void setLifecycle({ userId: userId as never, lifecycle: next })
      .then(() =>
        toast.success(
          next === "offboarding" ? "Offboarding started. Their assets are flagged for return." : "Lifecycle updated.",
        ),
      )
      .catch((error: unknown) => toast.error(readConvexError(error, "Could not update this person.")));
  };
  return (
    <>
      {lifecycle === "active" ? (
        <Button type="button" variant="outline" onClick={() => change("offboarding")}>
          Start offboarding
        </Button>
      ) : null}
      {lifecycle === "offboarding" ? (
        <Button type="button" variant="outline" onClick={() => change("offboarded")}>
          Mark offboarded
        </Button>
      ) : null}
      {lifecycle !== "active" ? (
        <Button type="button" variant="outline" onClick={() => change("active")}>
          Mark active again
        </Button>
      ) : null}
    </>
  );
}

type HistoryRow = {
  assignmentId: string;
  assetId: string;
  assetTag: string;
  assetName: string;
  status: string;
  assignedAt: number;
  returnedAt: number | null;
  returnCondition: keyof typeof ASSET_CONDITION_LABELS | null;
  handoffComplete: boolean;
  returnRequestedAt: number | null;
};

type ScheduledRow = {
  id: string;
  assetId: string;
  assetTag: string;
  assetName: string;
  startDay: string;
  notes: string | null;
};

/** What a person holds now, what is scheduled for them, and everything they have held. */
export function PersonAssets({
  current,
  scheduled = [],
  history,
}: {
  current: HistoryRow[];
  scheduled?: ScheduledRow[];
  history: HistoryRow[];
}) {
  const navigate = useNavigate();
  const past = history.filter((row) => row.status !== "active");
  const open = (assetId: string) => void navigate({ to: "/assets/$assetId", params: { assetId } });
  return (
    <>
      {scheduled.length > 0 ? (
        <Section title="Upcoming handoffs" description="Held for this person until the start date.">
          <TableFrame>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Asset</TableHead>
                  <TableHead>Starts</TableHead>
                  <TableHead className="hidden sm:table-cell">Notes</TableHead>
                  <TableHead className="w-8" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {scheduled.map((row) => (
                  <TableRow key={row.id} {...clickableRow(() => open(row.assetId))}>
                    <TableCell>
                      <div className="font-medium">{row.assetName}</div>
                      <div className="font-mono text-xs text-muted-foreground">{row.assetTag}</div>
                    </TableCell>
                    <TableCell>
                      <ToneBadge tone="warn">{formatDay(row.startDay)}</ToneBadge>
                    </TableCell>
                    <TableCell className="hidden text-muted-foreground sm:table-cell">{row.notes ?? "—"}</TableCell>
                    <TableCell>
                      <ChevronRight className="size-4 text-muted-foreground" />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableFrame>
        </Section>
      ) : null}
      <Section title="Holding now" description="Offboarding flags these for return. Return each asset from its own page.">
        <TableFrame>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Asset</TableHead>
                <TableHead className="hidden sm:table-cell">Since</TableHead>
                <TableHead>Handoff</TableHead>
                <TableHead className="w-8" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {current.length === 0 ? (
                <TableMessage colSpan={4}>Not holding any assets.</TableMessage>
              ) : (
                current.map((row) => (
                  <TableRow key={row.assignmentId} {...clickableRow(() => open(row.assetId))}>
                    <TableCell>
                      <div className="font-medium">{row.assetName}</div>
                      <div className="font-mono text-xs text-muted-foreground">{row.assetTag}</div>
                    </TableCell>
                    <TableCell className="hidden text-muted-foreground sm:table-cell">{formatDate(row.assignedAt)}</TableCell>
                    <TableCell>
                      <span className="flex flex-wrap gap-1">
                        <ToneBadge tone={row.handoffComplete ? "good" : "warn"}>{row.handoffComplete ? "Signed" : "Unsigned"}</ToneBadge>
                        {row.returnRequestedAt ? <ToneBadge tone="bad">Return requested</ToneBadge> : null}
                      </span>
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
      {past.length > 0 ? (
        <Section title="Returned">
          <TableFrame>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Asset</TableHead>
                  <TableHead className="hidden sm:table-cell">Held</TableHead>
                  <TableHead>Condition</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {past.map((row) => (
                  <TableRow key={row.assignmentId} {...clickableRow(() => open(row.assetId))}>
                    <TableCell>
                      <div className="font-medium">{row.assetName}</div>
                      <div className="font-mono text-xs text-muted-foreground">{row.assetTag}</div>
                    </TableCell>
                    <TableCell className="hidden text-muted-foreground sm:table-cell">
                      {formatDate(row.assignedAt)} – {row.returnedAt ? formatDate(row.returnedAt) : row.status}
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {row.returnCondition ? ASSET_CONDITION_LABELS[row.returnCondition] : "—"}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableFrame>
        </Section>
      ) : null}
    </>
  );
}

type IssuedRow = {
  movementId: string;
  stockItemId: string;
  sku: string;
  name: string;
  unit: string;
  quantity: number;
  reason: string | null;
  createdAt: number;
};

/** Stock issued to this person (#65). Hidden when nothing was issued. */
export function IssuedStock({ rows }: { rows: IssuedRow[] }) {
  const navigate = useNavigate();
  if (rows.length === 0) return null;
  return (
    <Section title="Stock issued" description={rows.length >= 50 ? "The 50 most recent issues." : undefined}>
      <TableFrame>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Item</TableHead>
              <TableHead className="hidden sm:table-cell">Reason</TableHead>
              <TableHead className="text-right">Quantity</TableHead>
              <TableHead className="text-right">When</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow
                key={row.movementId}
                {...clickableRow(() => void navigate({ to: "/inventory/$itemId", params: { itemId: row.stockItemId } }))}
              >
                <TableCell>
                  <div className="font-medium">{row.name}</div>
                  <div className="font-mono text-xs text-muted-foreground">{row.sku}</div>
                </TableCell>
                <TableCell className="hidden text-muted-foreground sm:table-cell">{row.reason ?? "—"}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {row.quantity} {row.unit}
                </TableCell>
                <TableCell className="text-right text-muted-foreground">{formatDate(row.createdAt)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableFrame>
    </Section>
  );
}
