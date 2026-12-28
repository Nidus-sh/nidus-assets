import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { filterSaasApps, readConvexError, SAAS_FILTERS, SAAS_SETUP } from "@itam/shared";
import { Link } from "@tanstack/react-router";
import { useMutation, usePaginatedQuery, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "~/components/confirm-dialog";
import { PageSkeleton } from "~/components/loading";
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
  formatWhen,
} from "~/components/page-kit";
import { ToneBadge } from "~/components/status-badges";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "~/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";

type App = FunctionReturnType<typeof api.saas.list>["page"][number];

export function SaasDiscovery({ initialAppId }: { initialAppId?: string } = {}) {
  const state = useQuery(api.saas.status, {});
  const sync = useMutation(api.saas.setSync);
  const { results, status, loadMore } = usePaginatedQuery(api.saas.list, state?.asOf ? { asOf: state.asOf } : "skip", {
    initialNumItems: 150,
  });
  const [filter, setFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(50);
  const [selected, setSelected] = useState<App>();
  const [saving, setSaving] = useState(false);
  const [confirmStop, setConfirmStop] = useState(false);
  const openedInitialRef = useRef<string | null>(null);
  useEffect(() => {
    if (status === "CanLoadMore") loadMore(150);
  }, [status, loadMore]);
  const ready = state?.asOf !== null && state?.asOf !== undefined && status === "Exhausted";
  useEffect(() => {
    if (!ready || !initialAppId || openedInitialRef.current === initialAppId) return;
    const match = results.find((row) => row.appId === initialAppId);
    if (match) {
      openedInitialRef.current = initialAppId;
      setSelected(match);
    }
  }, [ready, initialAppId, results]);
  if (!state) return <PageSkeleton variant="list" label="Loading SaaS discovery…" />;
  const apps = filterSaasApps(results, filter, search);
  async function toggle(enabled: boolean) {
    setSaving(true);
    try {
      await sync({ enabled });
      toast.success(enabled ? "SaaS sync started." : "SaaS discovery stopped.");
      setSelected(undefined);
    } catch (error) {
      toast.error(readConvexError(error, "Could not update SaaS discovery."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Page>
      <PageHeader
        breadcrumbs={[
          <Link key="discovery" className="hover:text-foreground hover:underline" to="/discovery">
            Discovery
          </Link>,
          "SaaS apps",
        ]}
        title="SaaS apps"
        description="Enterprise apps, OAuth consent and successful Entra sign-ins over the last 30 days."
        actions={
          <>
            {state.canLink ? (
              <Button asChild variant="outline">
                <Link to="/licenses/savings">Overlap & savings</Link>
              </Button>
            ) : null}
            {state.canAdmin ? (
              <>
                {state.enabled ? (
                  <Button variant="outline" disabled={saving} onClick={() => setConfirmStop(true)}>
                    Turn off
                  </Button>
                ) : null}
                {state.configured ? (
                  <Button disabled={saving || state.running} onClick={() => void toggle(true)}>
                    {state.running ? "Syncing…" : state.enabled ? "Sync now" : "Enable daily sync"}
                  </Button>
                ) : (
                  <Button asChild>
                    <Link to="/admin/entra">Configure Entra</Link>
                  </Button>
                )}
              </>
            ) : null}
          </>
        }
      />
      {!state.enabled || state.error ? (
        <Alert>
          <AlertTitle>{state.error ?? "SaaS discovery is off"}</AlertTitle>
          <AlertDescription>
            {state.canAdmin ? SAAS_SETUP : "Ask an admin to check the Microsoft Entra connection."}
            {state.asOf ? " Showing the last successful sync." : ""}
          </AlertDescription>
        </Alert>
      ) : null}
      {state.enabled && !ready ? (
        <p role="status">{state.running || state.asOf ? "Loading app activity…" : "No sync has completed yet."}</p>
      ) : null}
      {ready ? (
        <>
          <StatGrid>
            <StatTile label="Apps" value={results.length} onClick={() => setFilter("all")} active={filter === "all"} />
            <StatTile
              label="With sign-ins"
              value={results.filter((app) => app.users).length}
              onClick={() => setFilter("active")}
              active={filter === "active"}
            />
            <StatTile
              label="Needs review"
              value={results.filter((app) => !app.licenseId && !app.unapproved).length}
              onClick={() => setFilter("new")}
              active={filter === "new"}
            />
            <StatTile
              label="Unapproved"
              value={results.filter((app) => app.unapproved).length}
              onClick={() => setFilter("unapproved")}
              active={filter === "unapproved"}
            />
          </StatGrid>
          <Toolbar>
            <SearchInput value={search} onChange={setSearch} placeholder="App, publisher, license or scope" />
            <FilterSelect ariaLabel="Filter apps" options={SAAS_FILTERS} value={filter} onValueChange={setFilter} />
            <span className="text-sm text-muted-foreground">
              {apps.length} apps · Updated {state.asOf ? formatWhen(state.asOf) : "—"}
            </span>
          </Toolbar>
          <TableFrame>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>App</TableHead>
                  <TableHead>OAuth grants</TableHead>
                  <TableHead>Users</TableHead>
                  <TableHead>Last sign-in</TableHead>
                  <TableHead>Review</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {!apps.length ? <TableMessage colSpan={6}>No matching apps.</TableMessage> : null}
                {apps.slice(0, limit).map((app) => (
                  <TableRow key={app.id}>
                    <TableCell>
                      <div className="font-medium">{app.name}</div>
                      <div className="text-xs text-muted-foreground">{app.publisher}</div>
                    </TableCell>
                    <TableCell>
                      {app.grants}
                      {app.tenantConsent ? " · Company-wide" : ""}
                    </TableCell>
                    <TableCell>{app.users}</TableCell>
                    <TableCell>{app.lastUsed ? formatWhen(app.lastUsed) : "None observed"}</TableCell>
                    <TableCell>
                      {app.licenseId ? (
                        <Link
                          className="text-primary hover:underline"
                          to="/licenses/$licenseId"
                          params={{ licenseId: app.licenseId }}
                        >
                          {app.licenseName}
                        </Link>
                      ) : (
                        <ToneBadge tone={app.unapproved ? "bad" : "muted"}>
                          {app.unapproved ? "Unapproved" : "Needs review"}
                        </ToneBadge>
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      <Button variant="outline" size="sm" onClick={() => setSelected(app)}>
                        {app.canEdit ? "Review" : "Details"}
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableFrame>
          {apps.length > limit ? (
            <Button className="self-start" variant="outline" onClick={() => setLimit(limit + 50)}>
              Show more apps
            </Button>
          ) : null}
          <p className="text-sm text-muted-foreground">
            Each person with a successful sign-in counts once per app. Consent alone does not count as use. Marking an app
            unapproved records a decision in Nidus and leaves Microsoft access unchanged.
          </p>
        </>
      ) : null}
      <ConfirmDialog
        open={confirmStop}
        onOpenChange={setConfirmStop}
        destructive
        busy={saving}
        title="Stop SaaS discovery?"
        description="Stop daily sync and remove synced app activity? License links and review decisions will be kept."
        confirmLabel="Turn off"
        onConfirm={() => toggle(false)}
      />
      {selected ? (
        <AppReview
          app={selected}
          close={() => setSelected(undefined)}
          canReview={selected.canEdit}
          licenses={state.canLink}
        />
      ) : null}
    </Page>
  );
}

function AppReview({
  app,
  close,
  canReview,
  licenses,
}: {
  app: App;
  close: () => void;
  canReview: boolean;
  licenses: boolean;
}) {
  const listed = useQuery(api.licenses.list, licenses && canReview ? {} : "skip");
  const review = useMutation(api.saas.review);
  const [decision, setDecision] = useState<string>(app.licenseId ?? (app.unapproved ? "unapproved" : "clear"));
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    try {
      await review({
        id: app.id,
        decision: decision === "clear" || decision === "unapproved" ? decision : (decision as Id<"softwareLicenses">),
      });
      toast.success("App review saved.");
      close();
    } catch (error) {
      toast.error(readConvexError(error, "Could not save the review."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{app.name}</DialogTitle>
          <DialogDescription>
            {app.publisher ? app.publisher + " · " : ""}
            {app.appId}
          </DialogDescription>
        </DialogHeader>
        <p className="text-sm">
          {app.users} users · {app.grants} OAuth grants{app.tenantConsent ? " · Company-wide consent" : ""}
        </p>
        {app.scopeCount ? (
          <div className="text-sm break-words">
            <strong>Delegated permissions</strong>
            <p>
              {app.scopes.join(", ")}
              {app.scopeCount > app.scopes.length ? ` and ${app.scopeCount - app.scopes.length} more` : ""}
            </p>
          </div>
        ) : null}
        {canReview ? (
          <>
            <OptionSelect
              ariaLabel="Review decision"
              value={decision}
              onValueChange={setDecision}
              options={[
                { value: "clear", label: "Needs review" },
                { value: "unapproved", label: "Unapproved" },
                ...(listed?.licenses ?? []).map((license) => ({
                  value: license.id,
                  label: `Link to ${license.name}${license.vendor ? " · " + license.vendor : ""}`,
                })),
              ]}
            />
            {!licenses || listed?.licenses.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {licenses
                  ? "Add a software license to link this app."
                  : "Linking requires Software licenses and permission to edit licenses."}
              </p>
            ) : null}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={close}>
                Cancel
              </Button>
              <Button type="button" onClick={() => void save()} disabled={busy || (licenses && !listed)}>
                Save review
              </Button>
            </DialogFooter>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
