import { api } from "@itam/convex/api";
import { useMyAccess } from "~/components/access-gate";
import type { Id } from "@itam/convex/dataModel";
import { API_READ_SCOPES, API_SCOPES, API_SCOPE_LABELS, WEBHOOK_EVENTS, readConvexError, type ApiScope } from "@itam/shared";
import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { ChevronDown, Copy, ExternalLink, KeyRound, Plus, Send, Trash2, Webhook } from "lucide-react";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { CheckField } from "~/components/check-field";
import { ConfirmDialog } from "~/components/confirm-dialog";
import { BlockSkeleton, PageSkeleton, TableSkeleton } from "~/components/loading";
import { Page, TableFrame, TableMessage, formatWhen } from "~/components/page-kit";
import { ModuleOff } from "~/components/projects-kit";
import { SettingsSection } from "~/components/settings-section";
import { ToneBadge } from "~/components/status-badges";
import { SwitchField } from "~/components/switch-field";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "~/components/ui/collapsible";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "~/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { useFeature } from "~/lib/features";

export const Route = createFileRoute("/_app/admin/api")({
  head: () => ({ meta: [{ title: "API and webhooks · Nidus" }] }),
  component: ApiPage,
});

function ApiPage() {
  const access = useMyAccess();
  const on = useFeature("api");
  const scimOn = useFeature("scim");
  const allowed = access?.permissions.includes("admin.access") ?? false;
  if (access === undefined || on === undefined || scimOn === undefined) {
    return (
      <Page narrow>
        <PageSkeleton variant="settings" label="Loading API settings…" />
      </Page>
    );
  }
  if (!allowed) {
    return (
      <Alert>
        <AlertTitle>Administration is closed</AlertTitle>
        <AlertDescription>API settings require the Admin role.</AlertDescription>
      </Alert>
    );
  }
  if (!on && !scimOn) return <ModuleOff feature="api" />;
  return (
    <Page narrow>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-2xl text-sm text-muted-foreground">
          Read and write data from other tools at{" "}
          <span className="font-mono text-xs">{typeof window === "undefined" ? "" : window.location.origin}/api/v1</span>,
          connect AI agents over MCP, or receive signed webhooks.
        </p>
        {on ? (
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                if (typeof window !== "undefined") {
                  copy(`${window.location.origin}/api/v1/openapi.json`, "OpenAPI spec URL");
                }
              }}
            >
              <Copy />
              Copy OpenAPI URL
            </Button>
            <Button size="sm" variant="outline" asChild>
              <a href="/api/v1/openapi.json" target="_blank" rel="noopener noreferrer">
                <ExternalLink />
                OpenAPI 3.1 JSON
              </a>
            </Button>
          </div>
        ) : null}
      </div>
      <SettingsSection flush title="Developer connections" description="Expand a section to manage credentials, endpoints, or connected apps.">
        {on ? <ApiKeys /> : null}
        {on ? <McpSection /> : null}
        {on ? <Webhooks /> : null}
        {scimOn ? <ScimSection /> : null}
      </SettingsSection>
    </Page>
  );
}

function ApiDisclosure({
  title,
  summary,
  badge,
  defaultOpen = false,
  children,
}: {
  title: string;
  summary: string;
  badge?: ReactNode;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger className="flex w-full items-center justify-between gap-4 px-5 py-3.5 text-left transition-colors hover:bg-muted/40">
        <div className="min-w-0">
          <p className="text-sm font-medium">{title}</p>
          <p className="mt-0.5 text-xs text-muted-foreground">{summary}</p>
        </div>
        <div className="flex shrink-0 items-center gap-2.5">
          {badge}
          <ChevronDown className={`size-4 text-muted-foreground transition-transform ${open ? "rotate-180" : ""}`} aria-hidden />
        </div>
      </CollapsibleTrigger>
      <CollapsibleContent className="border-t bg-muted/15 px-5 py-4">
        {children}
      </CollapsibleContent>
    </Collapsible>
  );
}

function copy(value: string, label: string) {
  void navigator.clipboard
    ?.writeText(value)
    .then(() => toast.success(`${label} copied`))
    .catch(() => toast.error("Copy failed. Select the text instead."));
}

function OnceValue({ label, value, onDone }: { label: string; value: string; onDone: () => void }) {
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm">This is shown once. Store it somewhere safe now; Nidus keeps only a fingerprint.</p>
      <div className="flex gap-2">
        <Input readOnly value={value} className="font-mono text-xs" aria-label={label} />
        <Button type="button" variant="outline" onClick={() => copy(value, label)}>
          <Copy />
          Copy
        </Button>
      </div>
      <DialogFooter>
        <Button type="button" onClick={onDone}>
          Done
        </Button>
      </DialogFooter>
    </div>
  );
}

function ApiKeys() {
  const keys = useQuery(api.publicApi.listKeys, {});
  const create = useMutation(api.publicApi.createKey);
  const revoke = useMutation(api.publicApi.revokeKey);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<ApiScope[]>(["assets.read"]);
  const [issued, setIssued] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [revoking, setRevoking] = useState<{ id: Id<"apiKeys">; name: string } | null>(null);

  const count = keys?.keys.length ?? 0;

  return (
    <ApiDisclosure
      title="API keys"
      summary="Bearer tokens for REST API (/api/v1) and MCP clients."
      badge={keys ? <ToneBadge tone={count > 0 ? "good" : "muted"}>{count > 0 ? `${count} active` : "None"}</ToneBadge> : null}
      defaultOpen
    >
      <div className="flex min-w-0 flex-col gap-3">
        <p className="text-xs text-muted-foreground">
          Send as <span className="font-mono">Authorization: Bearer nds_…</span> (120 req/min). Endpoints:{" "}
          <span className="font-mono">/assets</span> (incl. <span className="font-mono">/assign</span>,{" "}
          <span className="font-mono">/return</span>, <span className="font-mono">/telemetry</span>),{" "}
          <span className="font-mono">/stock/movements</span>, <span className="font-mono">/vendors</span>,{" "}
          <span className="font-mono">/shipments</span>, <span className="font-mono">/repairs</span>,{" "}
          <span className="font-mono">/contracts</span>, <span className="font-mono">/licenses/{"{id}"}/seats</span>,{" "}
          <span className="font-mono">/purchase-orders</span>, <span className="font-mono">/people</span>,{" "}
          <span className="font-mono">/locations</span>, <span className="font-mono">/categories</span>, and{" "}
          <span className="font-mono">POST /discovery/network</span>.
        </p>
        <TableFrame>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Key</TableHead>
                <TableHead className="hidden md:table-cell">Can read</TableHead>
                <TableHead className="hidden sm:table-cell">Last used</TableHead>
                <TableHead className="w-12" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {keys === undefined ? (
                <TableSkeleton colSpan={5} rows={3} label="Loading API keys…" />
              ) : keys.keys.length === 0 ? (
                <TableMessage colSpan={5}>No keys yet.</TableMessage>
              ) : (
                keys.keys.map((key) => (
                  <TableRow key={key.id}>
                    <TableCell>{key.name}</TableCell>
                    <TableCell className="font-mono text-xs">{key.prefix}…</TableCell>
                    <TableCell className="hidden md:table-cell text-xs">{key.scopes.map((scope) => API_SCOPE_LABELS[scope as ApiScope] ?? scope).join(", ")}</TableCell>
                    <TableCell className="hidden sm:table-cell text-xs text-muted-foreground">{key.lastUsedAt ? formatWhen(key.lastUsedAt) : "Never"}</TableCell>
                    <TableCell>
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        aria-label={`Revoke ${key.name}`}
                        onClick={() => setRevoking({ id: key.id, name: key.name })}
                      >
                        <Trash2 />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </TableFrame>
        <div>
          <Button type="button" variant="outline" onClick={() => setOpen(true)}>
            <KeyRound />
            New API key
          </Button>
        </div>
      </div>
      <ConfirmDialog
        destructive
        open={revoking !== null}
        onOpenChange={(next) => !next && setRevoking(null)}
        title={`Revoke “${revoking?.name}”?`}
        description="Any tool or script using this key will stop working right away. This cannot be undone."
        confirmLabel="Revoke key"
        onConfirm={async () => {
          if (!revoking) return;
          try {
            await revoke({ keyId: revoking.id });
            toast.success("Key revoked.");
          } catch (caught) {
            toast.error(readConvexError(caught, "Could not revoke the key."));
            return false;
          }
        }}
      />
      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) {
            setIssued(null);
            setName("");
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{issued ? "Copy your API key" : "New API key"}</DialogTitle>
            {!issued ? <DialogDescription>Name it after what will use it (like ChatGPT, Claude, or Power BI), and choose its scopes.</DialogDescription> : null}
          </DialogHeader>
          {issued ? (
            <OnceValue label="API key" value={issued} onDone={() => setOpen(false)} />
          ) : (
            <div className="flex flex-col gap-4">
              <Field>
                <FieldLabel htmlFor="key-name">Name</FieldLabel>
                <Input id="key-name" value={name} onChange={(event) => setName(event.target.value)} placeholder="ChatGPT / MCP agent" />
              </Field>
              <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" variant="outline" onClick={() => setScopes([...API_READ_SCOPES])}>
                  Read-only preset
                </Button>
                <Button type="button" size="sm" variant="outline" onClick={() => setScopes([...API_SCOPES])}>
                  Full agent preset
                </Button>
              </div>
              <div className="flex max-h-64 flex-col gap-2 overflow-y-auto pr-1">
                {API_SCOPES.map((scope) => (
                  <CheckField
                    key={scope}
                    id={`scope-${scope}`}
                    label={API_SCOPE_LABELS[scope]}
                    checked={scopes.includes(scope)}
                    onCheckedChange={(checked) => setScopes((current) => (checked ? [...current, scope] : current.filter((value) => value !== scope)))}
                  />
                ))}
              </div>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                  Cancel
                </Button>
                <Button
                  type="button"
                  disabled={!name.trim() || scopes.length === 0 || creating}
                  onClick={() => {
                    setCreating(true);
                    void create({ name, scopes })
                      .then((result) => setIssued(result.key))
                      .catch((caught: unknown) => toast.error(readConvexError(caught, "Could not create the key.")))
                      .finally(() => setCreating(false));
                  }}
                >
                  {creating ? "Creating…" : "Create key"}
                </Button>
              </DialogFooter>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </ApiDisclosure>
  );
}

function McpSection() {
  const connections = useQuery(api.mcpOAuth.listConnections, {});
  const revokeConnection = useMutation(api.mcpOAuth.revokeConnection);
  const [revokingConn, setRevokingConn] = useState<{ id: Id<"mcpOAuthTokens">; clientName: string; userName: string } | null>(null);
  const origin = typeof window === "undefined" ? "https://your-company.nidus.sh" : window.location.origin;
  const mcpUrl = `${origin}/api/mcp`;
  const clientConfig = JSON.stringify(
    {
      mcpServers: {
        nidus: {
          url: mcpUrl,
          headers: {
            Authorization: "Bearer nds_YOUR_API_KEY",
          },
        },
      },
    },
    null,
    2,
  );
  const connCount = connections?.connections.length ?? 0;

  return (
    <ApiDisclosure
      title="MCP & OAuth apps"
      summary="Connect ChatGPT, Claude, Cursor, or Codex with Sign in with Nidus (OAuth 2.1) or an API key."
      badge={connections ? <ToneBadge tone={connCount > 0 ? "good" : "muted"}>{connCount > 0 ? `${connCount} connected` : "No apps"}</ToneBadge> : null}
    >
      <div className="flex min-w-0 flex-col gap-4 text-sm">
        <Field>
          <FieldLabel htmlFor="mcp-url">MCP Server URL</FieldLabel>
          <div className="flex gap-2">
            <Input id="mcp-url" readOnly value={mcpUrl} className="font-mono text-xs" />
            <Button type="button" variant="outline" onClick={() => copy(mcpUrl, "MCP URL")}>
              <Copy />
              Copy
            </Button>
          </div>
          <FieldDescription>
            In ChatGPT: open Settings → Connectors → Create connector, paste this URL, and choose <strong>OAuth</strong> (recommended — signs in with Entra SSO or Nidus password automatically via <span className="font-mono">/.well-known/oauth-protected-resource</span>) or supply an API key above.
          </FieldDescription>
        </Field>
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-medium text-muted-foreground">API-key client config (Cursor, Codex, T3 Code, Claude Desktop)</p>
            <Button type="button" size="sm" variant="outline" onClick={() => copy(clientConfig, "MCP config")}>
              <Copy />
              Copy JSON
            </Button>
          </div>
          <pre className="overflow-x-auto rounded-lg border bg-muted/50 p-3 font-mono text-xs leading-relaxed">{clientConfig}</pre>
        </div>
        <div className="flex flex-col gap-2 border-t pt-4">
          <p className="text-xs font-medium text-muted-foreground">Connected OAuth apps</p>
          <TableFrame>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>App</TableHead>
                  <TableHead>Person</TableHead>
                  <TableHead className="hidden md:table-cell">Scopes</TableHead>
                  <TableHead className="hidden sm:table-cell">Last used</TableHead>
                  <TableHead className="w-12" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {connections === undefined ? (
                  <TableSkeleton colSpan={5} rows={3} label="Loading connected OAuth apps…" />
                ) : connections.connections.length === 0 ? (
                  <TableMessage colSpan={5}>No connected OAuth apps yet.</TableMessage>
                ) : (
                  connections.connections.map((conn) => (
                    <TableRow key={conn.id}>
                      <TableCell className="font-medium">{conn.clientName}</TableCell>
                      <TableCell className="text-xs">
                        {conn.userName}
                        {conn.userEmail ? <span className="block text-muted-foreground">{conn.userEmail}</span> : null}
                      </TableCell>
                      <TableCell className="hidden md:table-cell text-xs">
                        {conn.scopes.map((scope) => API_SCOPE_LABELS[scope as ApiScope] ?? scope).join(", ")}
                      </TableCell>
                      <TableCell className="hidden sm:table-cell text-xs text-muted-foreground">
                        {conn.lastUsedAt ? formatWhen(conn.lastUsedAt) : "Never"}
                      </TableCell>
                      <TableCell>
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          aria-label={`Revoke ${conn.clientName} for ${conn.userName}`}
                          onClick={() => setRevokingConn({ id: conn.id, clientName: conn.clientName, userName: conn.userName })}
                        >
                          <Trash2 />
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </TableFrame>
        </div>
      </div>
      <ConfirmDialog
        destructive
        open={revokingConn !== null}
        onOpenChange={(next) => !next && setRevokingConn(null)}
        title={`Revoke ${revokingConn?.clientName ?? "connection"}?`}
        description={`${revokingConn?.userName ?? "This user"} will lose access from ${revokingConn?.clientName ?? "this app"} until they authorize it again.`}
        confirmLabel="Revoke connection"
        onConfirm={async () => {
          if (!revokingConn) return;
          try {
            await revokeConnection({ tokenId: revokingConn.id });
            toast.success("Connection revoked.");
          } catch (caught) {
            toast.error(readConvexError(caught, "Could not revoke connection."));
            return false;
          }
        }}
      />
    </ApiDisclosure>
  );
}

function Webhooks() {
  const data = useQuery(api.publicApi.listWebhooks, {});
  const create = useMutation(api.publicApi.createWebhook);
  const update = useMutation(api.publicApi.updateWebhook);
  const remove = useMutation(api.publicApi.deleteWebhook);
  const test = useMutation(api.publicApi.sendTest);
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState("");
  const [events, setEvents] = useState<string[]>(["asset.created", "asset.updated", "asset.assigned", "asset.returned"]);
  const [issued, setIssued] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<{ id: Id<"webhookEndpoints">; url: string } | null>(null);
  const endpointCount = data?.endpoints.length ?? 0;
  const failing = data?.endpoints.some((e) => e.consecutiveFailures > 0) ?? false;

  return (
    <ApiDisclosure
      title="Webhooks"
      summary="Signed HMAC-SHA256 POST notifications when assets or custody change."
      badge={
        data ? (
          <ToneBadge tone={failing ? "bad" : endpointCount > 0 ? "good" : "muted"}>
            {failing ? "Failing" : endpointCount > 0 ? `${endpointCount} configured` : "None"}
          </ToneBadge>
        ) : null
      }
    >
      <div className="flex min-w-0 flex-col gap-3">
        {data === undefined ? (
          <BlockSkeleton lines={3} label="Loading webhooks…" className="bg-card" />
        ) : data.endpoints.length === 0 ? (
          <p className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">No webhooks yet.</p>
        ) : (
          data.endpoints.map((endpoint) => (
            <div key={endpoint.id} className="flex flex-col gap-3 rounded-lg border bg-card p-4 text-card-foreground">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 break-all font-mono text-sm">{endpoint.url}</span>
                <span className="flex items-center gap-2">
                  {endpoint.consecutiveFailures > 0 ? <ToneBadge tone="bad">{endpoint.consecutiveFailures} failing</ToneBadge> : null}
                  <SwitchField
                    id={`hook-${endpoint.id}`}
                    label="On"
                    checked={endpoint.enabled}
                    onCheckedChange={(enabled) =>
                      void update({ endpointId: endpoint.id, enabled, events: endpoint.events }).catch((caught: unknown) =>
                        toast.error(readConvexError(caught, "Could not change the webhook.")),
                      )
                    }
                  />
                </span>
              </div>
              <p className="text-xs text-muted-foreground">{endpoint.events.join(", ")}</p>
              {endpoint.recent.length > 0 ? (
                <ul className="flex flex-col gap-1 text-xs">
                  {endpoint.recent.slice(0, 5).map((delivery) => (
                    <li key={delivery.id} className="flex flex-wrap gap-2">
                      <ToneBadge tone={delivery.status === "sent" ? "good" : delivery.status === "failed" ? "bad" : "warn"}>{delivery.status}</ToneBadge>
                      <span className="font-mono">{delivery.event}</span>
                      <span className="text-muted-foreground">
                        {formatWhen(delivery.createdAt)}
                        {delivery.responseStatus ? ` · HTTP ${delivery.responseStatus}` : ""}
                        {delivery.error && !delivery.responseStatus ? ` · ${delivery.error}` : ""}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : null}
              <div className="flex gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    void test({ endpointId: endpoint.id })
                      .then(() => toast.success("Test event queued."))
                      .catch((caught: unknown) => toast.error(readConvexError(caught, "Could not send a test.")))
                  }
                >
                  <Send />
                  Send test
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="text-destructive"
                  onClick={() => setDeleting({ id: endpoint.id as Id<"webhookEndpoints">, url: endpoint.url })}
                >
                  <Trash2 />
                  Remove
                </Button>
              </div>
            </div>
          ))
        )}
        <div>
          <Button type="button" variant="outline" onClick={() => setOpen(true)}>
            <Webhook />
            Add webhook
          </Button>
        </div>
      </div>
      <ConfirmDialog
        destructive
        open={deleting !== null}
        onOpenChange={(next) => !next && setDeleting(null)}
        title="Remove webhook?"
        description={`Nidus will stop sending events to ${deleting?.url ?? "this endpoint"} and delete its signing secret.`}
        confirmLabel="Remove webhook"
        onConfirm={async () => {
          if (!deleting) return;
          try {
            await remove({ endpointId: deleting.id });
            toast.success("Webhook removed.");
          } catch (caught) {
            toast.error(readConvexError(caught, "Could not remove the webhook."));
            return false;
          }
        }}
      />
      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) {
            setIssued(null);
            setUrl("");
          }
        }}
      >
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>{issued ? "Copy the signing secret" : "Add webhook"}</DialogTitle>
          </DialogHeader>
          {issued ? (
            <OnceValue label="Signing secret" value={issued} onDone={() => setOpen(false)} />
          ) : (
            <div className="flex flex-col gap-4">
              <Field>
                <FieldLabel htmlFor="hook-url">URL</FieldLabel>
                <Input id="hook-url" value={url} onChange={(event) => setUrl(event.target.value)} placeholder="https://example.com/nidus" className="font-mono" />
                <FieldDescription>https on a public address.</FieldDescription>
              </Field>
              <div className="grid gap-2 sm:grid-cols-2">
                {WEBHOOK_EVENTS.map((event) => (
                  <CheckField
                    key={event}
                    id={`event-${event}`}
                    label={<span className="font-mono text-xs">{event}</span>}
                    checked={events.includes(event)}
                    onCheckedChange={(checked) => setEvents((current) => (checked ? [...current, event] : current.filter((value) => value !== event)))}
                  />
                ))}
              </div>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                  Cancel
                </Button>
                <Button
                  type="button"
                  disabled={!url.trim() || events.length === 0}
                  onClick={() =>
                    void create({ url, events })
                      .then((result) => setIssued(result.secret))
                      .catch((caught: unknown) => toast.error(readConvexError(caught, "Could not add the webhook.")))
                  }
                >
                  <Plus />
                  Add webhook
                </Button>
              </DialogFooter>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </ApiDisclosure>
  );
}

function ScimSection() {
  const tokens = useQuery(api.scim.listTokens, {});
  const groups = useQuery(api.scim.groupsOverview, {});
  const create = useMutation(api.scim.createToken);
  const revoke = useMutation(api.scim.revokeToken);
  const [issued, setIssued] = useState<string | null>(null);
  const [revokingToken, setRevokingToken] = useState<{ id: Id<"scimTokens">; prefix: string } | null>(null);
  const base = typeof window === "undefined" ? "" : `${window.location.origin}/scim/v2`;
  const tokenCount = tokens?.tokens.length ?? 0;

  return (
    <ApiDisclosure
      title="SCIM provisioning"
      summary="Sync directory people and trigger offboarding from Okta, Entra ID, or OneLogin."
      badge={tokens ? <ToneBadge tone={tokenCount > 0 ? "good" : "muted"}>{tokenCount > 0 ? `${tokenCount} token${tokenCount === 1 ? "" : "s"}` : "Not set up"}</ToneBadge> : null}
    >
      <div className="flex min-w-0 flex-col gap-3">
        <p className="text-xs text-muted-foreground">
          Base URL: <span className="font-mono">{base}</span>. Deactivated people are disabled and removed ones trigger offboarding.
        </p>
        {tokens === undefined ? (
          <BlockSkeleton lines={2} label="Loading SCIM tokens…" className="bg-card" />
        ) : tokens.tokens.length ? (
          <ul className="flex flex-col divide-y rounded-lg border bg-card text-sm text-card-foreground">
            {tokens.tokens.map((token) => (
              <li key={token.id} className="flex items-center justify-between gap-2 px-3 py-2">
                <span className="font-mono text-xs">{token.prefix}…</span>
                <span className="text-xs text-muted-foreground">{token.lastUsedAt ? `Used ${formatWhen(token.lastUsedAt)}` : "Not used yet"}</span>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="text-destructive"
                  onClick={() => setRevokingToken({ id: token.id, prefix: token.prefix })}
                >
                  Revoke
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">No SCIM token yet.</p>
        )}
        {groups?.groups.length ? (
          <p className="text-sm text-muted-foreground">
            Groups pushed: {groups.groups.map((group) => `${group.displayName} (${group.members})`).join(", ")}. Nidus roles still come from your
            Entra group mappings.
          </p>
        ) : null}
        <div>
          <Button
            type="button"
            variant="outline"
            onClick={() =>
              void create({})
                .then((result) => setIssued(result.token))
                .catch((caught: unknown) => toast.error(readConvexError(caught, "Could not create a token.")))
            }
          >
            <KeyRound />
            New SCIM token
          </Button>
        </div>
      </div>
      <ConfirmDialog
        destructive
        open={revokingToken !== null}
        onOpenChange={(next) => !next && setRevokingToken(null)}
        title={`Revoke SCIM token ${revokingToken?.prefix ?? ""}…?`}
        description="Your identity provider will stop syncing directory people until you replace it with a new token."
        confirmLabel="Revoke token"
        onConfirm={async () => {
          if (!revokingToken) return;
          try {
            await revoke({ tokenId: revokingToken.id });
            toast.success("Token revoked.");
          } catch (caught) {
            toast.error(readConvexError(caught, "Could not revoke the token."));
            return false;
          }
        }}
      />
      <Dialog open={issued !== null} onOpenChange={(open) => !open && setIssued(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Copy the SCIM token</DialogTitle>
          </DialogHeader>
          {issued ? <OnceValue label="SCIM token" value={issued} onDone={() => setIssued(null)} /> : null}
        </DialogContent>
      </Dialog>
    </ApiDisclosure>
  );
}
