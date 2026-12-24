import { api } from "@itam/convex/api";
import { useMyAccess } from "~/components/access-gate";
import { formatMinor, readConvexError } from "@itam/shared";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { toast } from "sonner";
import { HeaderSkeleton, SectionSkeleton, StatsSkeleton } from "~/components/loading";
import { AcknowledgmentSigner } from "~/components/acknowledgment-signer";
import { OnboardingChecklist } from "~/components/onboarding-checklist";
import { PendingReceiptsPrompt } from "~/components/receipts";
import { ProjectWorkCards } from "~/components/project-work-cards";
import { ChevronRight, Settings2 } from "lucide-react";
import { Page, PageHeader, Section, StatGrid, StatTile } from "~/components/page-kit";
import { ToneBadge } from "~/components/status-badges";
import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";

export const Route = createFileRoute("/_app/dashboard")({
  component: DashboardPage,
});


function DashboardPage() {
  const navigate = useNavigate();
  const access = useMyAccess();
  const dashboard = useQuery(api.reporting.dashboard, access?.status === "allowed" ? {} : "skip");
  const pending = useQuery(
    api.custody.pendingAcknowledgments,
    access?.permissions.includes("acknowledgments.respond") ? {} : "skip",
  );
  const myReceipts = useQuery(
    api.receipts.listMine,
    access?.permissions.includes("acknowledgments.respond") ? {} : "skip",
  );
  const delivery = useQuery(
    api.notifications.deliveryMode,
    access?.permissions.includes("notifications.read") ? {} : "skip",
  );
  const loadSample = useMutation(api.alerts.loadSample);

  // Wait for every query that inserts a section above the cards, so the
  // dashboard appears in one step instead of pushing the cards down.
  const sectionsLoading =
    (access?.permissions.includes("acknowledgments.respond") === true && pending === undefined) ||
    (access?.permissions.includes("notifications.read") === true && delivery === undefined);
  if (!access || access.status !== "allowed" || !access.user || dashboard === undefined || sectionsLoading) {
    return (
      <div role="status" aria-busy="true" className="flex flex-col gap-6">
        <span className="sr-only">Loading your dashboard</span>
        <HeaderSkeleton actions={1} />
        <StatsSkeleton />
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
          <div className="flex flex-col gap-6">
            <SectionSkeleton lines={4} />
            <SectionSkeleton lines={3} />
          </div>
          <SectionSkeleton lines={5} />
        </div>
      </div>
    );
  }

  const visible = dashboard.cards.filter((card) => card.available && !card.hidden);
  const shows = (key: string) => visible.some((card) => card.key === key);
  const openIntegrations = (dashboard.integrations ?? []).filter((row) => row.enabled && row.configured);
  const firstName = access.user.displayName.split(" ")[0] ?? access.user.displayName;
  const hour = new Date().getHours();
  const greeting = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  const kpis = dashboard.assetKpis;
  const tasks = shows("tasks") && dashboard.tasks ? dashboard.tasks : [];
  const sideCards = [
    shows("reliability") && dashboard.reliability,
    shows("financial") && dashboard.financial,
    shows("integrations") && openIntegrations.length > 0,
  ].some(Boolean);

  return (
    <Page>
      <PageHeader
        title={`${greeting}, ${firstName}`}
        description={
          <>
            {access.company?.name ?? "This company"} · {access.roles.map((role) => role.name).join(", ") || "No role"}
          </>
        }
        actions={
          <>
            {delivery?.mode === "fixtures" ? (
              <Button
                type="button"
                variant="outline"
                title="Sample alerts stay in this company and do not call email or Teams."
                onClick={() => {
                  void loadSample({})
                    .then((result) =>
                      toast.success(result.created > 0 ? "Sample alerts are in your inbox." : "Sample alerts were already loaded."),
                    )
                    .catch((error: unknown) => toast.error(readConvexError(error, "Could not load sample alerts.")));
                }}
              >
                Load sample alerts
              </Button>
            ) : null}
            <Button asChild variant="outline">
              <Link to="/profile" hash="dashboard">
                <Settings2 />
                Customize
              </Link>
            </Button>
          </>
        }
      />

      <OnboardingChecklist />
      <PendingReceiptsPrompt receipts={myReceipts?.receipts ?? []} />
      <AcknowledgmentSigner
        acknowledgments={(pending?.acknowledgments ?? []).filter(
          (row) => !(myReceipts?.pendingAssignmentIds ?? []).includes(row.assignmentId),
        )}
      />
      <ProjectWorkCards />

      {shows("asset_kpis") && kpis ? (
        <StatGrid>
          <StatTile label="Active assets" value={kpis.active} onClick={() => void navigate({ to: "/assets" })} />
          <StatTile label="Assigned" value={kpis.assigned} onClick={() => void navigate({ to: "/assets" })} />
          <StatTile label="In stock" value={kpis.inStock} onClick={() => void navigate({ to: "/assets" })} />
          <StatTile
            label="Missing from source"
            value={kpis.sourceAbsent}
            tone={kpis.sourceAbsent > 0 ? "warn" : undefined}
            hint={`${kpis.archivedExcluded} archived not counted${kpis.capped ? " · capped" : ""}`}
          />
        </StatGrid>
      ) : null}

      <div className={sideCards ? "grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]" : "grid gap-6"}>
        <div className="flex min-w-0 flex-col gap-6">
          {tasks.length > 0 ? (
            <Section title="Needs attention">
              <ul className="divide-y rounded-lg border">
                {tasks.map((task) => {
                  const linked = task.href === "/inventory" || task.href === "/discovery" || task.href === "/support";
                  const body = (
                    <>
                      <span
                        className={cn(
                          "flex size-9 shrink-0 items-center justify-center rounded-md text-sm font-semibold tabular-nums",
                          task.count > 0 ? "bg-amber-500/15 text-amber-700 dark:text-amber-300" : "bg-muted text-muted-foreground",
                        )}
                      >
                        {task.count}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block font-medium">{task.title}</span>
                        <span className="block text-xs text-muted-foreground">
                          {linked ? "Open to review" : "Shown above when it is yours to sign"}
                        </span>
                      </span>
                      {linked ? <ChevronRight className="size-4 text-muted-foreground" /> : null}
                    </>
                  );
                  return (
                    <li key={task.key}>
                      {linked ? (
                        <Link to={task.href as "/inventory"} className="flex items-center gap-3 px-4 py-3 text-sm hover:bg-accent/50">
                          {body}
                        </Link>
                      ) : (
                        <div className="flex items-center gap-3 px-4 py-3 text-sm">{body}</div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </Section>
          ) : null}

          {shows("alerts") && dashboard.alertSummary ? (
            <Section
              title="Alerts"
              description={`${dashboard.alertSummary.unread} unread, ${dashboard.alertSummary.urgentUnread} urgent`}
            >
              {dashboard.alertSummary.latest.length === 0 ? (
                <p className="rounded-lg border px-4 py-6 text-center text-sm text-muted-foreground">No unread alerts.</p>
              ) : (
                <ul className="divide-y rounded-lg border">
                  {dashboard.alertSummary.latest.map((alert) => (
                    <li key={alert.id} className="flex items-center gap-3 px-4 py-3 text-sm">
                      <span
                        className={cn(
                          "size-2 shrink-0 rounded-full",
                          alert.severity === "urgent" ? "bg-destructive" : "bg-sky-500",
                        )}
                        aria-hidden
                      />
                      <span className="min-w-0 flex-1 truncate">{alert.title}</span>
                      <ToneBadge tone={alert.severity === "urgent" ? "bad" : "info"}>
                        {alert.severity === "urgent" ? "Urgent" : "Info"}
                      </ToneBadge>
                    </li>
                  ))}
                </ul>
              )}
            </Section>
          ) : null}
        </div>

        {sideCards ? (
          <aside className="flex flex-col gap-4">
            {shows("reliability") && dashboard.reliability ? (
              <SideCard title="Reliability" href="/support" linkLabel="Open support">
                <MiniStat label="Open reviews" value={dashboard.reliability.openReviews} tone="bad" />
                <MiniStat label="Replacement recommended" value={dashboard.reliability.replacementRecommended} tone="warn" />
              </SideCard>
            ) : null}
            {shows("financial") && dashboard.financial ? (
              <SideCard
                title="Book value"
                href={access.permissions.includes("reports.read") ? "/reports" : undefined}
                linkLabel="Open reports"
              >
                {dashboard.financial.currencies.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No purchase amounts yet.</p>
                ) : (
                  dashboard.financial.currencies.map((row) => (
                    <div key={row.currency}>
                      <p className="text-2xl font-semibold tabular-nums">{formatMinor(row.bookValueMinor, row.currency)}</p>
                      <p className="text-xs text-muted-foreground">
                        {row.assetCount} assets · straight-line book value
                      </p>
                    </div>
                  ))
                )}
                {dashboard.financial.leaseMonthly.map((row) => (
                  <div key={`lease-${row.currency}`}>
                    <p className="text-lg font-semibold tabular-nums">{formatMinor(row.monthlyMinor, row.currency)}/month</p>
                    <p className="text-xs text-muted-foreground">
                      {row.contracts} {row.contracts === 1 ? "lease" : "leases"} · not in book value
                    </p>
                  </div>
                ))}
                {dashboard.financial.saleProceeds.map((row) => (
                  <div key={`sales-${row.currency}`}>
                    <p className="text-lg font-semibold tabular-nums">{formatMinor(row.proceedsMinor, row.currency)}</p>
                    <p className="text-xs text-muted-foreground">
                      {row.count} {row.count === 1 ? "asset sold" : "assets sold"} · sale proceeds
                    </p>
                  </div>
                ))}
                <MiniStat label="Warranties ending in 30 days" value={dashboard.financial.warrantyExpiring30} tone="warn" />
                <MiniStat label="Missing purchase data" value={dashboard.financial.missingPurchaseData} />
                {dashboard.financial.notOwnedCount > 0 ? (
                  <MiniStat label="Leased, rented or vendor-managed" value={dashboard.financial.notOwnedCount} />
                ) : null}
              </SideCard>
            ) : null}
            {shows("integrations") && openIntegrations.length > 0 ? (
              <SideCard title="Integrations">
                {openIntegrations.map((row) => (
                  <div key={row.provider} className="flex items-center justify-between gap-2 text-sm">
                    <span>{row.label}</span>
                    <ToneBadge
                      tone={row.lastStatus === "failed" ? "bad" : row.lastStatus === "succeeded" ? "good" : "neutral"}
                    >
                      {row.lastStatus ?? "No run yet"}
                    </ToneBadge>
                  </div>
                ))}
              </SideCard>
            ) : null}
          </aside>
        ) : null}
      </div>
    </Page>
  );
}

function SideCard({
  title,
  href,
  linkLabel,
  children,
}: {
  title: string;
  href?: "/support" | "/reports";
  linkLabel?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-3 rounded-lg border bg-card p-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-medium">{title}</h2>
        {href ? (
          <Link to={href} className="text-xs text-muted-foreground hover:text-foreground hover:underline">
            {linkLabel}
          </Link>
        ) : null}
      </div>
      {children}
    </div>
  );
}

function MiniStat({ label, value, tone }: { label: string; value: number; tone?: "warn" | "bad" }) {
  return (
    <div className="flex items-center justify-between gap-2 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <span
        className={cn(
          "font-semibold tabular-nums",
          value > 0 && tone === "bad" && "text-destructive",
          value > 0 && tone === "warn" && "text-amber-600 dark:text-amber-400",
        )}
      >
        {value}
      </span>
    </div>
  );
}
