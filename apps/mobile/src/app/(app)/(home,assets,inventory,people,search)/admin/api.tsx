import { api } from "@itam/convex/api";
import { API_SCOPES, WEBHOOK_EVENTS } from "@itam/shared";
import { Switch } from "@expo/ui";
import * as Clipboard from "expo-clipboard";
import { Stack, useRouter } from "expo-router";
import { useState } from "react";
import { Alert } from "react-native";
import { ActionRow, ErrorNote, Field, FormScreen, InfoRow, Message, NavRow, Note, RouteError, Section, SectionFooter } from "~/components/ui";
import { errorMessage, useLive, useMutation, useRun } from "~/lib/data";
import { formatDateTime, whole } from "~/lib/format";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";

export { RouteError as ErrorBoundary };

export default function AdminApiScreen() {
  const router = useRouter();
  const session = useSession();
  const { can, has } = session;
  const { busy, run } = useRun();

  const apiOn = has("api");
  const scimOn = has("scim");

  const keys = useLive(api.publicApi.listKeys, can("admin.access") && apiOn ? {} : "skip");
  const webhooks = useLive(api.publicApi.listWebhooks, can("admin.access") && apiOn ? {} : "skip");
  const mcp = useLive(api.mcpOAuth.listConnections, can("admin.access") ? {} : "skip");
  const scimTokens = useLive(api.scim.listTokens, can("admin.access") && scimOn ? {} : "skip");
  const scimGroups = useLive(api.scim.groupsOverview, can("admin.access") && scimOn ? {} : "skip");

  const createKey = useMutation(api.publicApi.createKey);
  const revokeKey = useMutation(api.publicApi.revokeKey);
  const createWebhook = useMutation(api.publicApi.createWebhook);
  const updateWebhook = useMutation(api.publicApi.updateWebhook);
  const deleteWebhook = useMutation(api.publicApi.deleteWebhook);
  const sendTestWebhook = useMutation(api.publicApi.sendTest);
  const revokeMcp = useMutation(api.mcpOAuth.revokeConnection);
  const createScimToken = useMutation(api.scim.createToken);
  const revokeScimToken = useMutation(api.scim.revokeToken);

  const [keyName, setKeyName] = useState("");
  const [selectedScopes, setSelectedScopes] = useState<Set<string>>(() => new Set(["assets.read"]));
  const [issuedKey, setIssuedKey] = useState<string | null>(null);

  const [hookUrl, setHookUrl] = useState("");
  const [hookDesc, setHookDesc] = useState("");
  const [selectedEvents, setSelectedEvents] = useState<Set<string>>(() => new Set([WEBHOOK_EVENTS[0]!]));
  const [issuedHookSecret, setIssuedHookSecret] = useState<string | null>(null);

  const [issuedScimToken, setIssuedScimToken] = useState<string | null>(null);
  const [formKey, setFormKey] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!can("admin.access")) {
    return (
      <>
        <Stack.Screen options={{ title: "API & SCIM" }} />
        <Message icon="lock" title="Admin access required" message="Only company administrators can manage API keys, webhooks, MCP, and SCIM." />
      </>
    );
  }

  const baseUrl = session.backend.siteUrl.replace(/\/$/, "");
  const restUrl = `${baseUrl}/api/v1`;
  const mcpUrl = `${baseUrl}/mcp`;
  const scimUrl = `${baseUrl}/scim/v2`;

  function toggleSet(setter: React.Dispatch<React.SetStateAction<Set<string>>>, item: string, on: boolean) {
    setter((prev) => {
      const next = new Set(prev);
      if (on) next.add(item);
      else next.delete(item);
      return next;
    });
  }

  return (
    <>
      <Stack.Screen options={{ title: "API, MCP & SCIM" }} />
      <FormScreen>
        {notice ? (
          <Section>
            <SectionFooter>
              <Note>{notice}</Note>
            </SectionFooter>
          </Section>
        ) : null}
        <ErrorNote message={error} />

        <Section title="Endpoints">
          <ActionRow
            icon="link"
            label={`Copy REST API URL (${restUrl})`}
            onPress={() =>
              void Clipboard.setStringAsync(restUrl).then(() => setNotice("REST API URL copied."))
            }
          />
          <ActionRow
            icon="link"
            label={`Copy MCP server URL (${mcpUrl})`}
            onPress={() =>
              void Clipboard.setStringAsync(mcpUrl).then(() => setNotice("MCP server URL copied."))
            }
          />
          <ActionRow
            icon="link"
            label={`Copy SCIM 2.0 URL (${scimUrl})`}
            onPress={() =>
              void Clipboard.setStringAsync(scimUrl).then(() => setNotice("SCIM base URL copied."))
            }
          />
        </Section>

        {!apiOn ? (
          <Section title="Public API & webhooks">
            <NavRow
              icon="tune"
              title="Turn on API & webhooks in Features"
              subtitle="Public API keys and outbound webhooks are currently off."
              onPress={() => router.push(routes.adminPage("features"))}
            />
          </Section>
        ) : (
          <>
            <Section title={`API keys (${keys.data?.keys.length ?? 0})`}>
              {(keys.data?.keys ?? []).map((k) => (
                <NavRow
                  key={k.id}
                  icon="key"
                  title={`${k.name} (${k.prefix}…)`}
                  subtitle={[
                    k.scopes.join(", "),
                    k.lastUsedAt ? `Used ${formatDateTime(k.lastUsedAt)}` : "Never used",
                  ].join(" · ")}
                  onPress={() =>
                    Alert.alert(`Revoke ${k.name}?`, "Requests using this key will stop immediately.", [
                      { text: "Cancel", style: "cancel" },
                      {
                        text: "Revoke",
                        style: "destructive",
                        onPress: () => void run(() => revokeKey({ keyId: k.id })),
                      },
                    ])
                  }
                />
              ))}
              {issuedKey ? (
                <ActionRow
                  icon="key"
                  label="Copy newly created API key (shown once)"
                  onPress={() =>
                    void Clipboard.setStringAsync(issuedKey).then(() => setNotice("API key copied."))
                  }
                />
              ) : null}
              <Field
                key={`kn-${formKey}`}
                label="New key name"
                placeholder="BI warehouse or script"
                onChangeText={setKeyName}
              />
              {API_SCOPES.map((scope) => (
                <Switch
                  key={scope}
                  label={scope}
                  value={selectedScopes.has(scope)}
                  onValueChange={(on) => toggleSet(setSelectedScopes, scope, on)}
                />
              ))}
              <ActionRow
                icon="add"
                label="Create API key"
                disabled={busy || !keyName.trim() || selectedScopes.size === 0}
                onPress={() =>
                  void (async () => {
                    setError(null);
                    setNotice(null);
                    try {
                      const res = await createKey({ name: keyName.trim(), scopes: [...selectedScopes] });
                      setIssuedKey(res.key);
                      setKeyName("");
                      setFormKey((n) => n + 1);
                      setNotice("API key created. Copy it now — it is shown only once.");
                    } catch (caught) {
                      setError(errorMessage(caught));
                    }
                  })()
                }
              />
            </Section>

            <Section title={`Webhooks (${webhooks.data?.endpoints.length ?? 0})`}>
              {(webhooks.data?.endpoints ?? []).map((ep) => {
                const last = ep.recent[0];
                return (
                  <NavRow
                    key={ep.id}
                    icon={ep.consecutiveFailures > 0 ? "warning" : "network"}
                    title={ep.description || ep.url}
                    subtitle={[
                      ep.description ? ep.url : null,
                      ep.enabled ? "Enabled" : "Paused",
                      `${ep.events.length} event${ep.events.length === 1 ? "" : "s"}`,
                      last ? `Last: ${last.event} (${last.status})` : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                    onPress={() =>
                      Alert.alert(ep.description || "Webhook", ep.url, [
                        {
                          text: "Send test ping",
                          onPress: () =>
                            void run(async () => {
                              await sendTestWebhook({ endpointId: ep.id });
                              setNotice("Test webhook queued.");
                            }),
                        },
                        {
                          text: ep.enabled ? "Pause webhook" : "Enable webhook",
                          onPress: () =>
                            void run(() =>
                              updateWebhook({
                                endpointId: ep.id,
                                enabled: !ep.enabled,
                                events: ep.events,
                              }),
                            ),
                        },
                        {
                          text: "Delete",
                          style: "destructive",
                          onPress: () => void run(() => deleteWebhook({ endpointId: ep.id })),
                        },
                        { text: "Cancel", style: "cancel" },
                      ])
                    }
                  />
                );
              })}
              {issuedHookSecret ? (
                <ActionRow
                  icon="key"
                  label="Copy webhook signing secret (shown once)"
                  onPress={() =>
                    void Clipboard.setStringAsync(issuedHookSecret).then(() =>
                      setNotice("Webhook signing secret copied."),
                    )
                  }
                />
              ) : null}
              <Field
                key={`hu-${formKey}`}
                label="HTTPS URL"
                placeholder="https://example.com/webhooks/nidus"
                keyboardType="url"
                autoCapitalize="none"
                autoCorrect={false}
                onChangeText={setHookUrl}
              />
              <Field
                key={`hd-${formKey}`}
                label="Description"
                placeholder="Optional label"
                onChangeText={setHookDesc}
              />
              {WEBHOOK_EVENTS.map((ev) => (
                <Switch
                  key={ev}
                  label={ev}
                  value={selectedEvents.has(ev)}
                  onValueChange={(on) => toggleSet(setSelectedEvents, ev, on)}
                />
              ))}
              <ActionRow
                icon="add"
                label="Add webhook endpoint"
                disabled={busy || !hookUrl.trim() || selectedEvents.size === 0}
                onPress={() =>
                  void (async () => {
                    setError(null);
                    setNotice(null);
                    try {
                      const res = await createWebhook({
                        url: hookUrl.trim(),
                        events: [...selectedEvents],
                        description: hookDesc.trim() || undefined,
                      });
                      setIssuedHookSecret(res.secret);
                      setHookUrl("");
                      setHookDesc("");
                      setFormKey((n) => n + 1);
                      setNotice("Webhook added. Copy the signing secret now — it is shown once.");
                    } catch (caught) {
                      setError(errorMessage(caught));
                    }
                  })()
                }
              />
            </Section>
          </>
        )}

        <Section title={`Connected MCP apps (${mcp.data?.connections.length ?? 0})`}>
          {(mcp.data?.connections ?? []).length === 0 ? (
            <InfoRow label="No active MCP OAuth connections" value="" />
          ) : null}
          {(mcp.data?.connections ?? []).map((conn) => (
            <NavRow
              key={conn.id}
              icon="puzzle"
              title={conn.clientName}
              subtitle={[
                conn.userName,
                conn.scopes.join(", "),
                conn.lastUsedAt ? `Used ${formatDateTime(conn.lastUsedAt)}` : `Connected ${formatDateTime(conn.createdAt)}`,
              ].join(" · ")}
              onPress={() =>
                Alert.alert(`Disconnect ${conn.clientName}?`, `Revoke ${conn.userName}'s MCP connection?`, [
                  { text: "Cancel", style: "cancel" },
                  {
                    text: "Disconnect",
                    style: "destructive",
                    onPress: () => void run(() => revokeMcp({ tokenId: conn.id })),
                  },
                ])
              }
            />
          ))}
          <SectionFooter>
            <Note>Claude, ChatGPT, Cursor, and other MCP clients connect with OAuth 2.1 + PKCE using live user roles and location scope.</Note>
          </SectionFooter>
        </Section>

        {!scimOn ? (
          <Section title="SCIM 2.0 provisioning">
            <NavRow
              icon="tune"
              title="Turn on SCIM in Features"
              subtitle="Provision directory people from Okta, Entra ID, or OneLogin."
              onPress={() => router.push(routes.adminPage("features"))}
            />
          </Section>
        ) : (
          <Section title={`SCIM 2.0 tokens (${scimTokens.data?.tokens.length ?? 0})`}>
            {(scimTokens.data?.tokens ?? []).map((tok) => (
              <NavRow
                key={tok.id}
                icon="key"
                title={`${tok.prefix}…`}
                subtitle={
                  tok.lastUsedAt
                    ? `Last used ${formatDateTime(tok.lastUsedAt)}`
                    : `Created ${formatDateTime(tok.createdAt)}`
                }
                onPress={() =>
                  Alert.alert(`Revoke ${tok.prefix}…?`, "Provisioning with this bearer token stops immediately.", [
                    { text: "Cancel", style: "cancel" },
                    {
                      text: "Revoke",
                      style: "destructive",
                      onPress: () => void run(() => revokeScimToken({ tokenId: tok.id })),
                    },
                  ])
                }
              />
            ))}
            {issuedScimToken ? (
              <ActionRow
                icon="key"
                label="Copy new SCIM bearer token (shown once)"
                onPress={() =>
                  void Clipboard.setStringAsync(issuedScimToken).then(() =>
                    setNotice("SCIM bearer token copied."),
                  )
                }
              />
            ) : null}
            <ActionRow
              icon="add"
              label="Generate SCIM bearer token"
              disabled={busy}
              onPress={() =>
                void (async () => {
                  setError(null);
                  try {
                    const res = await createScimToken({});
                    setIssuedScimToken(res.token);
                    setNotice("SCIM token created. Copy it now — it is shown once.");
                  } catch (caught) {
                    setError(errorMessage(caught));
                  }
                })()
              }
            />
            {(scimGroups.data?.groups.length ?? 0) > 0 ? (
              <>
                {scimGroups.data!.groups.map((g) => (
                  <InfoRow key={g.id} label={`Group · ${g.displayName}`} value={`${whole(g.members)} members`} />
                ))}
              </>
            ) : null}
          </Section>
        )}
      </FormScreen>
    </>
  );
}
