import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  AUDIT_RESPONSE_LABELS,
  AUDIT_SUBMIT_CHOICES,
  readConvexError,
  type AuditSubmitChoice,
} from "@itam/shared";
import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { CheckCircle2, ShieldAlert } from "lucide-react";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { AuthLayout } from "~/components/auth/auth-layout";
import { formatDay } from "~/components/projects-kit";
import { ToneBadge } from "~/components/status-badges";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Textarea } from "~/components/ui/textarea";

/**
 * Public no-login page behind an emailed employee self-audit link.
 */
export const Route = createFileRoute("/audit-confirm")({
  validateSearch: (search: Record<string, unknown>): { token?: string } =>
    typeof search.token === "string" ? { token: search.token } : {},
  head: () => ({
    meta: [
      { title: "Confirm your equipment · Nidus" },
      { name: "robots", content: "noindex" },
      { name: "referrer", content: "no-referrer" },
    ],
  }),
  component: PublicAuditConfirmPage,
});

function Shell({ children }: { children: ReactNode }) {
  return (
    <AuthLayout wide aside={false}>
      <div className="flex flex-col gap-6">{children}</div>
    </AuthLayout>
  );
}

function PublicAuditConfirmPage() {
  const { token } = Route.useSearch();
  const data = useQuery(api.auditCampaigns.byLink, token ? { token } : "skip");
  const submit = useMutation(api.auditCampaigns.submitByLink);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  if (!token || data?.state === "invalid") {
    return (
      <Shell>
        <Alert variant="destructive">
          <ShieldAlert />
          <AlertTitle>This check-in link does not work</AlertTitle>
          <AlertDescription>
            It may have been replaced by a newer reminder email, or copied incompletely. Open the newest email from IT.
          </AlertDescription>
        </Alert>
      </Shell>
    );
  }
  if (data === undefined) {
    return (
      <Shell>
        <p className="text-sm text-muted-foreground">Loading your equipment list…</p>
      </Shell>
    );
  }
  if (data.state === "expired") {
    return (
      <Shell>
        <p className="text-sm text-muted-foreground">{data.companyName}</p>
        <Alert variant="destructive">
          <ShieldAlert />
          <AlertTitle>This link has expired</AlertTitle>
          <AlertDescription>Ask IT to send a new reminder email or confirm in My equipment.</AlertDescription>
        </Alert>
      </Shell>
    );
  }

  const remaining = data.items.filter((i) => i.status === "pending").length;

  async function respond(attestationId: Id<"auditAttestations">, status: AuditSubmitChoice) {
    if (!token) return;
    setBusyId(attestationId);
    try {
      await submit({
        token,
        attestationId,
        status,
        note: notes[attestationId]?.trim() || undefined,
      });
      toast.success(status === "confirmed" ? "Equipment confirmed." : "Response recorded for IT.");
    } catch (error) {
      toast.error(readConvexError(error, "Could not save your response."));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <Shell>
      <header className="flex flex-col gap-1">
        <p className="text-sm text-muted-foreground">{data.companyName}</p>
        <h1 className="text-2xl font-semibold">{data.campaignName}</h1>
        <p className="text-sm text-muted-foreground">
          Assigned to {data.holderName} · Due {formatDay(data.dueDay)}
        </p>
      </header>

      {data.note ? <p className="text-sm">{data.note}</p> : null}

      {data.campaignStatus !== "open" ? (
        <Alert>
          <AlertTitle>This check-in campaign is closed</AlertTitle>
          <AlertDescription>Your recorded responses are shown below.</AlertDescription>
        </Alert>
      ) : remaining === 0 ? (
        <Alert>
          <CheckCircle2 />
          <AlertTitle>All items confirmed</AlertTitle>
          <AlertDescription>Thank you. You can close this page.</AlertDescription>
        </Alert>
      ) : null}

      <div className="flex flex-col gap-4">
        {data.items.map((item) => {
          const isBusy = busyId === item.id;
          return (
            <div key={item.id} className="flex flex-col gap-3 rounded-lg border p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm font-semibold">{item.assetTag}</span>
                    <span className="font-medium">{item.assetName}</span>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {[item.assetSerial ? `S/N ${item.assetSerial}` : null, item.locationName]
                      .filter(Boolean)
                      .join(" · ") || "Assigned equipment"}
                  </p>
                </div>
                <ToneBadge
                  tone={
                    item.status === "confirmed" ? "good" : item.status === "pending" ? "neutral" : "warn"
                  }
                >
                  {item.statusLabel}
                </ToneBadge>
              </div>

              {item.responseNote ? (
                <p className="text-xs text-muted-foreground">Note: {item.responseNote}</p>
              ) : null}

              {data.campaignStatus === "open" ? (
                <div className="flex flex-col gap-2">
                  <Textarea
                    rows={2}
                    placeholder="Optional note (e.g. returned to front desk, screen cracked, transferred to teammate)…"
                    value={notes[item.id] ?? item.responseNote ?? ""}
                    onChange={(event) =>
                      setNotes((prev) => ({ ...prev, [item.id]: event.target.value }))
                    }
                  />
                  <div className="flex flex-wrap gap-2">
                    {AUDIT_SUBMIT_CHOICES.map((choice) => (
                      <Button
                        key={choice}
                        type="button"
                        size="sm"
                        variant={choice === "confirmed" ? "default" : "outline"}
                        disabled={isBusy}
                        onClick={() => void respond(item.id, choice)}
                      >
                        {choice === "confirmed" ? "I have this item" : AUDIT_RESPONSE_LABELS[choice]}
                      </Button>
                    ))}
                  </div>
                </div>
              ) : null}
            </div>
          );
        })}
      </div>

      <p className="text-xs text-muted-foreground">
        This page opened from a private check-in link emailed by IT. Do not share it.
      </p>
    </Shell>
  );
}
