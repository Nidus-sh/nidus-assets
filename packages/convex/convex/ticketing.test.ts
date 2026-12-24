/// <reference types="vite/client" />
import {
  canonicalPublicHttpsOrigin,
  canonicalZendeskSubdomain,
  normalizeTicketingProvider,
  parseTicketingRef,
  ticketingNewTicketUrl,
  ticketingTicketHref,
} from "@itam/shared";
import { afterEach, describe, expect, test, vi } from "vitest";
import { bootTwoCompanies } from "../test/kit";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { bearerToken, sidebarTokenFor, tokenMatches } from "./lib/freshdeskAuth";
import { isCurrentlySealed, openSecret } from "./lib/secretBox";
import {
  autotaskHeaders,
  checkTicketingConnection,
  connectWiseHeaders,
  createTicketingTicket,
  extractJiraDescription,
  fetchTicketingTicket,
  fetchTicketingTickets,
  jiraHeaders,
  parseTicketingPayload,
  zendeskHeaders,
} from "./lib/ticketingFetch";
import type {
  AutotaskRuntime,
  ConnectWiseRuntime,
  HaloPsaRuntime,
  JiraSmRuntime,
  ZendeskRuntime,
} from "./lib/ticketingSources";

const TEST_SECRETS_KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.ITAM_SECRETS_KEY;
  delete process.env.ITAM_FRESHDESK_DRY_RUN;
  delete process.env.ITAM_LOCAL_DEV_BYPASS;
  delete process.env.SITE_URL;
});

/* -------------------------- 1. Shared URL & Ref Guards -------------------------- */

describe("ticketing shared URL, SSRF, and ref parsing", () => {
  test("canonicalPublicHttpsOrigin enforces HTTPS and rejects private/loopback/internal hosts", () => {
    expect(canonicalPublicHttpsOrigin("https://acme.halopsa.com/")).toBe("https://acme.halopsa.com");
    expect(canonicalPublicHttpsOrigin("acme.atlassian.net")).toBe("https://acme.atlassian.net");
    expect(canonicalPublicHttpsOrigin("http://acme.halopsa.com")).toBeNull();
    expect(canonicalPublicHttpsOrigin("HTTP://acme.halopsa.com")).toBeNull();
    expect(canonicalPublicHttpsOrigin("https://127.0.0.1")).toBeNull();
    expect(canonicalPublicHttpsOrigin("https://10.0.0.5")).toBeNull();
    expect(canonicalPublicHttpsOrigin("https://169.254.169.254")).toBeNull();
    expect(canonicalPublicHttpsOrigin("https://[::1]")).toBeNull();
    expect(canonicalPublicHttpsOrigin("https://localhost")).toBeNull();
    expect(canonicalPublicHttpsOrigin("https://foo.localhost")).toBeNull();
    expect(canonicalPublicHttpsOrigin("https://desk.local")).toBeNull();
    expect(canonicalPublicHttpsOrigin("https://desk.corp.internal")).toBeNull();
    expect(canonicalPublicHttpsOrigin("https://desk.home.arpa")).toBeNull();
    expect(canonicalPublicHttpsOrigin("https://desk.lan")).toBeNull();
    expect(canonicalPublicHttpsOrigin("https://user:pass@acme.halopsa.com")).toBeNull();
    expect(canonicalPublicHttpsOrigin("https://acme.halopsa.com:8443")).toBeNull();
  });

  test("canonicalZendeskSubdomain normalizes short labels and full domains", () => {
    expect(canonicalZendeskSubdomain("acme")).toBe("acme.zendesk.com");
    expect(canonicalZendeskSubdomain("acme.zendesk.com")).toBe("acme.zendesk.com");
    expect(canonicalZendeskSubdomain("https://acme.zendesk.com/agent/tickets/1")).toBe("acme.zendesk.com");
    expect(canonicalZendeskSubdomain("http://acme.zendesk.com")).toBeNull();
    expect(canonicalZendeskSubdomain("https://evil.example")).toBeNull();
  });

  test("parseTicketingRef parses IDs and URLs across all 5 new providers and rejects foreign hosts", () => {
    expect(parseTicketingRef("halopsa", "#420", "https://acme.halopsa.com")).toEqual({ ok: true, ticketId: "420" });
    expect(parseTicketingRef("halopsa", "https://acme.halopsa.com/tickets?id=420", "https://acme.halopsa.com")).toEqual({
      ok: true,
      ticketId: "420",
    });
    expect(parseTicketingRef("halopsa", "https://other.halopsa.com/tickets?id=420", "https://acme.halopsa.com").ok).toBe(false);

    expect(parseTicketingRef("connectwise", "9876", "https://api-na.myconnectwise.net")).toEqual({ ok: true, ticketId: "9876" });
    expect(
      parseTicketingRef(
        "connectwise",
        "https://api-na.myconnectwise.net/v4_6_release/services/system_io/Service/fv_sr100_request.rails?service_recid=9876",
        "https://api-na.myconnectwise.net",
      ),
    ).toEqual({ ok: true, ticketId: "9876" });

    expect(parseTicketingRef("autotask", "T20261224.0001", "https://webservices3.autotask.net")).toEqual({
      ok: true,
      ticketId: "T20261224.0001",
    });
    expect(
      parseTicketingRef(
        "autotask",
        "https://webservices3.autotask.net/Autotask/AutotaskExtend/ExecuteCommand.aspx?Code=OpenTicketDetail&TicketID=555",
        "https://webservices3.autotask.net",
      ),
    ).toEqual({ ok: true, ticketId: "555" });

    expect(parseTicketingRef("zendesk", "https://acme.zendesk.com/agent/tickets/77", "acme.zendesk.com")).toEqual({
      ok: true,
      ticketId: "77",
    });
    expect(parseTicketingRef("zendesk", "https://evil.zendesk.com/agent/tickets/77", "acme.zendesk.com").ok).toBe(false);

    expect(parseTicketingRef("jira_sm", "it-123", "https://acme.atlassian.net")).toEqual({ ok: true, ticketId: "IT-123" });
    expect(parseTicketingRef("jira_sm", "https://acme.atlassian.net/browse/IT-123", "https://acme.atlassian.net")).toEqual({
      ok: true,
      ticketId: "IT-123",
    });
    expect(parseTicketingRef("jira_sm", "https://other.atlassian.net/browse/IT-123", "https://acme.atlassian.net").ok).toBe(false);
  });

  test("ticket URLs, new ticket URLs, and default provider normalization", () => {
    expect(normalizeTicketingProvider(undefined)).toBe("freshdesk");
    expect(normalizeTicketingProvider(null)).toBe("freshdesk");
    expect(normalizeTicketingProvider("jira_sm")).toBe("jira_sm");
    expect(ticketingTicketHref("jira_sm", null, "https://acme.atlassian.net", "IT-42")).toBe(
      "https://acme.atlassian.net/browse/IT-42",
    );
    expect(ticketingNewTicketUrl("jira_sm", "https://acme.atlassian.net", { projectKey: "IT" })).toBe(
      "https://acme.atlassian.net/jira/servicedesk/projects/IT/queues",
    );
    expect(ticketingNewTicketUrl("zendesk", "acme.zendesk.com")).toBe("https://acme.zendesk.com/agent/tickets/new/1");
    expect(ticketingNewTicketUrl("halopsa", "https://acme.halopsa.com")).toBe("https://acme.halopsa.com/tickets?newticket=true");
  });
});

/* -------------------------- 2. Provider Fetch & Auth -------------------------- */

describe("multi-provider HTTP fetchers, auth headers, and parsers", () => {
  test("HaloPSA: OAuth token exchange, test connection, list, lookup, create, and webhook parse", async () => {
    const runtime: HaloPsaRuntime = {
      provider: "halopsa",
      baseUrl: "https://acme.halopsa.com",
      clientId: "halo-client-id",
      clientSecret: "halo-secret-123456",
      tenant: "acme",
      ticketTypeId: "1",
      assetTagField: "CFasset_tag",
      webhookSecret: "halo-webhook-secret",
      ingestSince: Date.UTC(2026, 11, 1),
      persistWatermark: false,
    };
    const calls: Array<{ url: string; method: string; auth: string | null }> = [];
    const fetchMock = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      calls.push({ url, method: init?.method ?? "GET", auth: headers.get("authorization") });
      if (url.startsWith("https://acme.halopsa.com/auth/token")) {
        expect(url).toContain("tenant=acme");
        return jsonResponse({ access_token: "halo-tok-xyz" });
      }
      if (url.endsWith("/api/Agent/me")) {
        return jsonResponse({ name: "Halo Tech" });
      }
      if (url.includes("/api/Tickets?pageinate=true")) {
        return jsonResponse({
          tickets: [
            {
              id: 501,
              summary: "Dock not charging",
              statusname: "New",
              dateoccurred: "2026-12-20T12:00:00Z",
              user_email: "ada@acme.example",
              details: "USB-C port dead",
              customfields: [{ name: "CFasset_tag", value: "LAP-501" }],
            },
          ],
        });
      }
      if (url.endsWith("/api/Tickets/501")) {
        return jsonResponse({ id: 501, summary: "Dock not charging", statusname: "In Progress", dateoccurred: "2026-12-20T12:00:00Z" });
      }
      if (url.endsWith("/api/Tickets") && init?.method === "POST") {
        const sent = JSON.parse(String(init.body)) as Array<Record<string, unknown>>;
        expect(sent[0]).toMatchObject({ tickettype_id: 1, customfields: [{ name: "CFasset_tag", value: "LAP-501" }] });
        return jsonResponse([{ id: 502, summary: sent[0]?.summary, statusname: "New", dateoccurred: "2026-12-24T00:00:00Z" }]);
      }
      return jsonResponse({}, 404);
    }) as typeof fetch;

    expect(await checkTicketingConnection(runtime, fetchMock)).toEqual({ ok: true, detail: "Halo Tech" });
    const list = await fetchTicketingTickets(runtime, fetchMock);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ freshdeskTicketId: "501", explicitTags: ["LAP-501"], requesterEmail: "ada@acme.example" });
    const single = await fetchTicketingTicket(runtime, "501", fetchMock);
    expect(single.ok && single.ticket.status).toBe("In Progress");
    const created = await createTicketingTicket(
      runtime,
      { subject: "[LAP-501] Broken fan", description: "Loud fan", requesterEmail: "ada@acme.example", requesterName: "Ada", assetTag: "LAP-501" },
      fetchMock,
    );
    expect(created.ok && created.ticket.freshdeskTicketId).toBe("502");
    expect(calls.some((c) => c.auth === "Bearer halo-tok-xyz")).toBe(true);
    const webhookParsed = parseTicketingPayload(
      "halopsa",
      { ticket: { id: 503, summary: "Webhook [LAP-501]", statusname: "Open" } },
      "CFasset_tag",
      runtime.baseUrl,
    );
    expect(webhookParsed?.freshdeskTicketId).toBe("503");
  });

  test("ConnectWise: auth headers, test connection, list, lookup, create, and callback Entity parse", async () => {
    const runtime: ConnectWiseRuntime = {
      provider: "connectwise",
      siteUrl: "https://api-na.myconnectwise.net",
      companyId: "acme",
      publicKey: "pubKey123",
      privateKey: "privKeySecret999",
      clientId: "cw-client-uuid",
      boardName: "Service Desk",
      assetTagField: "Asset Tag",
      webhookSecret: "cw-webhook-secret",
      ingestSince: Date.UTC(2026, 11, 1),
      persistWatermark: false,
    };
    const hdrs = connectWiseHeaders(runtime);
    expect(hdrs.Authorization).toBe(`Basic ${btoa("acme+pubKey123:privKeySecret999")}`);
    expect(hdrs.clientId).toBe("cw-client-uuid");

    const fetchMock = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      expect(headers.get("clientId")).toBe("cw-client-uuid");
      if (url.endsWith("/system/info")) return jsonResponse({ version: "2025.4" });
      if (url.includes("/service/tickets?")) {
        expect(decodeURIComponent(url)).toContain('board/name="Service Desk"');
        return jsonResponse([
          {
            id: 7001,
            summary: "VPN issue",
            status: { name: "New" },
            _info: { dateEntered: "2026-12-21T10:00:00Z" },
            contactEmailAddress: "bob@acme.example",
            customFields: [{ caption: "Asset Tag", value: "CW-10" }],
          },
        ]);
      }
      if (url.endsWith("/service/tickets/7001")) {
        return jsonResponse({ id: 7001, summary: "VPN issue", status: { name: "In Progress" } });
      }
      if (url.endsWith("/service/tickets") && init?.method === "POST") {
        return jsonResponse({ id: 7002, summary: "[CW-10] Screen crack", status: { name: "New" } });
      }
      return jsonResponse({}, 404);
    }) as typeof fetch;

    expect(await checkTicketingConnection(runtime, fetchMock)).toEqual({ ok: true, detail: "ConnectWise PSA 2025.4" });
    const list = await fetchTicketingTickets(runtime, fetchMock);
    expect(list[0]).toMatchObject({ freshdeskTicketId: "7001", explicitTags: ["CW-10"] });
    const one = await fetchTicketingTicket(runtime, "7001", fetchMock);
    expect(one.ok && one.ticket.status).toBe("In Progress");
    const created = await createTicketingTicket(
      runtime,
      { subject: "[CW-10] Screen crack", description: "Cracked glass", requesterEmail: "bob@acme.example", requesterName: "Bob", assetTag: "CW-10" },
      fetchMock,
    );
    expect(created.ok && created.ticket.freshdeskTicketId).toBe("7002");

    // ConnectWise callback sends Entity as a stringified JSON payload.
    const parsedCb = parseTicketingPayload(
      "connectwise",
      { Entity: JSON.stringify({ id: 7003, summary: "Callback [CW-10]", status: { name: "Open" } }) },
      "Asset Tag",
      runtime.siteUrl,
      { companyId: "acme" },
    );
    expect(parsedCb).toMatchObject({ freshdeskTicketId: "7003", subject: "Callback [CW-10]" });
  });

  test("Autotask: headers, query pagination with same-origin SSRF check, lookup by number, and create", async () => {
    const runtime: AutotaskRuntime = {
      provider: "autotask",
      zoneUrl: "https://webservices3.autotask.net",
      username: "api@acme.com",
      integrationCode: "INT-CODE-123",
      secret: "autotask-secret-999",
      companyId: "42",
      queueId: "100",
      assetTagField: "AssetTag",
      webhookSecret: "at-webhook-secret",
      ingestSince: Date.UTC(2026, 11, 1),
      persistWatermark: false,
    };
    expect(autotaskHeaders(runtime)).toMatchObject({
      ApiIntegrationCode: "INT-CODE-123",
      UserName: "api@acme.com",
      Secret: "autotask-secret-999",
    });

    const visited: string[] = [];
    const fetchMock = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      visited.push(url);
      if (url.endsWith("/Tickets/entityInformation")) return jsonResponse({ info: { name: "Ticket" } });
      if (url.endsWith("/Tickets/query")) {
        const body = JSON.parse(String(init?.body)) as { filter: Array<{ field: string; value: string }> };
        if (body.filter[0]?.field === "ticketNumber") {
          return jsonResponse({
            items: [{ id: 88, ticketNumber: "T20261224.0001", title: "Printer jam", status: 1, createDate: "2026-12-24T01:00:00Z" }],
          });
        }
        return jsonResponse({
          items: [
            {
              id: 87,
              ticketNumber: "T20261223.0009",
              title: "Keyboard dead",
              status: 8,
              createDate: "2026-12-23T01:00:00Z",
              userDefinedFields: [{ name: "AssetTag", value: "AT-87" }],
            },
          ],
          // Cross-origin nextPageUrl must be ignored (SSRF protection).
          pageDetails: { nextPageUrl: "https://evil.example/steal" },
        });
      }
      if (url.endsWith("/Tickets") && init?.method === "POST") {
        return jsonResponse({ itemId: 89 });
      }
      if (url.endsWith("/Tickets/89")) {
        return jsonResponse({
          item: {
            id: 89,
            ticketNumber: "T20261224.0089",
            title: "[AT-87] Won't boot",
            status: 1,
            createDate: "2026-12-24T02:00:00Z",
          },
        });
      }
      return jsonResponse({}, 404);
    }) as typeof fetch;

    expect(await checkTicketingConnection(runtime, fetchMock)).toEqual({ ok: true, detail: "Connected to Autotask" });
    const list = await fetchTicketingTickets(runtime, fetchMock);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ freshdeskTicketId: "T20261223.0009", status: "In Progress", explicitTags: ["AT-87"] });
    expect(visited.some((u) => u.includes("evil.example"))).toBe(false);

    const byNum = await fetchTicketingTicket(runtime, "T20261224.0001", fetchMock);
    expect(byNum.ok && byNum.ticket.subject).toBe("Printer jam");

    // createAutotaskTicket reads back /Tickets/89 so the canonical ticketNumber matches sync.
    const created = await createTicketingTicket(
      runtime,
      { subject: "[AT-87] Won't boot", description: "No power", requesterEmail: "u@acme.com", requesterName: "U", assetTag: "AT-87" },
      fetchMock,
    );
    expect(created.ok && created.ticket.freshdeskTicketId).toBe("T20261224.0089");

    const missingCompany = await createTicketingTicket(
      { ...runtime, companyId: null },
      { subject: "Test", description: "Desc", requesterEmail: "u@acme.com", requesterName: "U", assetTag: "AT-87" },
      fetchMock,
    );
    expect(missingCompany.ok).toBe(false);
  });

  test("Zendesk: token basic auth, incremental sync with SSRF guard, lookup, and create", async () => {
    const runtime: ZendeskRuntime = {
      provider: "zendesk",
      subdomain: "acme.zendesk.com",
      email: "agent@acme.com",
      apiToken: "zd-api-token-1234",
      assetTagField: "360001",
      webhookSecret: "zd-webhook-secret",
      ingestSince: Date.UTC(2026, 11, 1),
      persistWatermark: false,
    };
    expect(zendeskHeaders(runtime).Authorization).toBe(`Basic ${btoa("agent@acme.com/token:zd-api-token-1234")}`);

    const fetchMock = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/v2/users/me.json")) return jsonResponse({ user: { name: "Zoe Agent" } });
      if (url.includes("/api/v2/incremental/tickets.json")) {
        return jsonResponse({
          tickets: [
            {
              id: 301,
              subject: "Wifi drops",
              status: "open",
              created_at: "2026-12-22T09:00:00Z",
              tags: ["hardware"],
              custom_fields: [{ id: 360001, value: "ZD-301" }],
            },
          ],
          end_of_stream: true,
        });
      }
      if (url.endsWith("/api/v2/tickets/301.json")) {
        return jsonResponse({ ticket: { id: 301, subject: "Wifi drops", status: "pending", created_at: "2026-12-22T09:00:00Z" } });
      }
      if (url.endsWith("/api/v2/tickets.json") && init?.method === "POST") {
        return jsonResponse({ ticket: { id: 302, subject: "[ZD-301] New issue", status: "new", created_at: "2026-12-24T09:00:00Z" } });
      }
      return jsonResponse({}, 404);
    }) as typeof fetch;

    expect(await checkTicketingConnection(runtime, fetchMock)).toEqual({ ok: true, detail: "Zoe Agent" });
    const list = await fetchTicketingTickets(runtime, fetchMock);
    expect(list[0]).toMatchObject({ freshdeskTicketId: "301", status: "Open", explicitTags: ["hardware", "ZD-301"] });
    const one = await fetchTicketingTicket(runtime, "301", fetchMock);
    expect(one.ok && one.ticket.status).toBe("Pending");
    const created = await createTicketingTicket(
      runtime,
      { subject: "[ZD-301] New issue", description: "Needs battery", requesterEmail: "u@acme.com", requesterName: "U", assetTag: "ZD-301" },
      fetchMock,
    );
    expect(created.ok && created.ticket.freshdeskTicketId).toBe("302");
  });

  test("Jira Service Management: basic auth, ADF text extraction, JQL search, lookup, and create", async () => {
    const runtime: JiraSmRuntime = {
      provider: "jira_sm",
      siteUrl: "https://acme.atlassian.net",
      email: "it@acme.com",
      apiToken: "jira-token-123456",
      projectKey: "IT",
      issueType: "Incident",
      assetTagField: "customfield_10050",
      webhookSecret: "jira-webhook-secret",
      ingestSince: Date.UTC(2026, 11, 1),
      persistWatermark: false,
    };
    expect(jiraHeaders(runtime).Authorization).toBe(`Basic ${btoa("it@acme.com:jira-token-123456")}`);
    expect(
      extractJiraDescription({
        type: "doc",
        version: 1,
        content: [{ type: "paragraph", content: [{ type: "text", text: "Battery swollen on" }, { type: "text", text: "JSM-9" }] }],
      }),
    ).toBe("Battery swollen on JSM-9");

    const fetchMock = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/rest/api/3/myself")) return jsonResponse({ displayName: "Jira Admin" });
      if (url.includes("/rest/api/3/search/jql")) {
        return jsonResponse({
          issues: [
            {
              key: "IT-42",
              fields: {
                summary: "Laptop overheating",
                status: { name: "Waiting for support" },
                created: "2026-12-23T15:00:00.000+0000",
                reporter: { emailAddress: "sam@acme.com" },
                labels: ["laptop"],
                customfield_10050: "JSM-9",
                description: { type: "doc", version: 1, content: [{ type: "paragraph", content: [{ type: "text", text: "Fan loud" }] }] },
              },
            },
          ],
        });
      }
      if (url.endsWith("/rest/api/3/issue/IT-42")) {
        return jsonResponse({
          key: "IT-42",
          fields: { summary: "Laptop overheating", status: { name: "In Progress" }, created: "2026-12-23T15:00:00.000+0000" },
        });
      }
      if (url.endsWith("/rest/api/3/issue") && init?.method === "POST") {
        const payload = JSON.parse(String(init.body)) as { fields: Record<string, unknown> };
        expect(payload.fields.project).toEqual({ key: "IT" });
        expect(payload.fields.customfield_10050).toBe("JSM-9");
        return jsonResponse({ id: "10043", key: "IT-43" });
      }
      return jsonResponse({}, 404);
    }) as typeof fetch;

    expect(await checkTicketingConnection(runtime, fetchMock)).toEqual({ ok: true, detail: "Jira Admin" });
    const list = await fetchTicketingTickets(runtime, fetchMock);
    expect(list[0]).toMatchObject({
      freshdeskTicketId: "IT-42",
      status: "Waiting for support",
      requesterEmail: "sam@acme.com",
      description: "Fan loud",
      explicitTags: ["JSM-9", "laptop"],
    });
    const one = await fetchTicketingTicket(runtime, "it-42", fetchMock);
    expect(one.ok && one.ticket.freshdeskTicketId).toBe("IT-42");
    const created = await createTicketingTicket(
      runtime,
      { subject: "[JSM-9] Cracked hinge", description: "Hinge snapped", requesterEmail: "sam@acme.com", requesterName: "Sam", assetTag: "JSM-9" },
      fetchMock,
    );
    expect(created.ok && created.ticket.freshdeskTicketId).toBe("IT-43");
  });
});

/* ----------------------- 3. Convex End-to-End Scenarios ----------------------- */

async function getCompany(admin: Awaited<ReturnType<typeof bootTwoCompanies>>["admin"]) {
  const access = await admin.query(api.authz.getMyAccess, {});
  if (!access.company) throw new Error("missing company");
  return access.company;
}

async function createAssetIn(
  admin: Awaited<ReturnType<typeof bootTwoCompanies>>["admin"],
  args: { assetTag: string; name: string; locationId?: Id<"locations"> },
) {
  const cat = await admin.mutation(api.categories.create, { name: `Cat ${args.assetTag}`, kind: "asset" });
  const created = await admin.mutation(api.assets.create, {
    assetTag: args.assetTag,
    categoryId: cat.categoryId,
    name: args.name,
    condition: "good",
    status: "in_stock",
    ...(args.locationId ? { locationId: args.locationId } : {}),
    serials: [],
    customFields: [],
  });
  return created.assetId;
}

describe("multi-provider ticketing end-to-end (settings, sync, create, link, self-service, isolation)", () => {
  test("seals secrets per tenant, redacts from queries/errors, enforces RBAC and SSRF validation", async () => {
    process.env.ITAM_SECRETS_KEY = TEST_SECRETS_KEY;
    const { t, admin, viewer, other } = await bootTwoCompanies();
    const company = await getCompany(admin);

    await expect(viewer.query(api.support.listProviderSettings, {})).rejects.toThrow();
    await expect(
      admin.mutation(api.support.saveProviderSettings, {
        provider: "halopsa",
        enabled: true,
        fields: { baseUrl: "https://127.0.0.1", clientId: "cid" },
        secrets: { clientSecret: "super-secret-value-1" },
      }),
    ).rejects.toThrow(/public https/);
    await expect(
      admin.mutation(api.support.saveProviderSettings, {
        provider: "zendesk",
        enabled: true,
        fields: { subdomain: "http://acme.zendesk.com", email: "it@acme.com" },
        secrets: { apiToken: "zd-secret-token-9999" },
      }),
    ).rejects.toThrow(/zendesk\.com/);

    await admin.mutation(api.support.saveProviderSettings, {
      provider: "jira_sm",
      enabled: true,
      fields: { siteUrl: "https://acme.atlassian.net", email: "it@acme.com", projectKey: "IT", issueType: "Incident" },
      secrets: { apiToken: "jira-secret-token-7788", webhookSecret: "jira-hook-secret-1122" },
    });

    // Secret is stored sealed (enc:v2:) and bound to tenantId.
    const row = await t.run(async (ctx) =>
      ctx.db
        .query("integrationConfigs")
        .withIndex("by_company_and_provider", (q) => q.eq("tenantId", company.id).eq("provider", "jira_sm"))
        .first(),
    );
    expect(isCurrentlySealed(row?.secretValue)).toBe(true);
    expect(row?.secretValue).not.toContain("jira-secret-token-7788");
    expect(() => openSecret(row!.secretValue, "integration", "wrong-tenant-id")).toThrow();

    // listProviderSettings never leaks raw secrets and generates derived sidebar token.
    const list = await admin.query(api.support.listProviderSettings, {});
    expect(JSON.stringify(list)).not.toContain("jira-secret-token-7788");
    expect(JSON.stringify(list)).not.toContain("jira-hook-secret-1122");
    const jira = list.providers.find((p) => p.provider === "jira_sm")!;
    expect(jira).toMatchObject({
      enabled: true,
      fields: { siteUrl: "https://acme.atlassian.net", projectKey: "IT" },
      secretsConfigured: { apiToken: true, webhookSecret: true },
      secretsLast4: { apiToken: "7788", webhookSecret: "1122" },
      webhookPath: `/ticketing/webhook/jira_sm/${company.slug}`,
      sidebarPath: `/ticketing/sidebar/jira_sm/${company.slug}`,
    });
    expect(jira.sidebarToken).toMatch(/^tks_/);
    expect(jira.sidebarToken).not.toBe("jira-hook-secret-1122");

    // testProviderConnection redacts secrets if an error mentions them.
    vi.stubGlobal("fetch", async () => jsonResponse({}, 401));
    const check = await admin.action(api.support.testProviderConnection, { provider: "jira_sm" });
    expect(check.ok).toBe(false);
    expect(JSON.stringify(check)).not.toContain("jira-secret-token-7788");

    // Blank secrets on subsequent save preserve existing secrets.
    await admin.mutation(api.support.saveProviderSettings, {
      provider: "jira_sm",
      enabled: true,
      fields: { siteUrl: "https://acme.atlassian.net", email: "it@acme.com", projectKey: "SD", issueType: "Task" },
      secrets: {},
    });
    const updated = await admin.query(api.support.listProviderSettings, {});
    expect(updated.providers.find((p) => p.provider === "jira_sm")?.secretsLast4).toEqual({
      apiToken: "7788",
      webhookSecret: "1122",
    });

    // Tenant B admin sees only Northwind's unconfigured settings, never Tenant A's.
    const otherList = await other.query(api.support.listProviderSettings, {});
    const otherJira = otherList.providers.find((p) => p.provider === "jira_sm")!;
    expect(otherJira).toMatchObject({
      enabled: false,
      webhookPath: "/ticketing/webhook/jira_sm/northwind",
      secretsConfigured: { apiToken: false, webhookSecret: false },
    });
    expect(JSON.stringify(otherList)).not.toContain("acme.atlassian.net");
  });

  test("enforces billing entitlement when enabling, syncing, or listing connected providers", async () => {
    const { t, admin } = await bootTwoCompanies();
    const company = await getCompany(admin);
    const assetId = await createAssetIn(admin, { assetTag: "ENT-1", name: "Entitled Test" });

    // Enable Zendesk while company is legacy (entitled), then downgrade to Free without add-ons.
    await admin.mutation(api.support.saveProviderSettings, {
      provider: "zendesk",
      enabled: true,
      fields: { subdomain: "acme.zendesk.com", email: "it@acme.com" },
      secrets: { apiToken: "zd-token-12345678" },
    });
    await t.run(async (ctx) => {
      await ctx.db.insert("companyBilling", {
        tenantId: company.id,
        plan: "free",
        interval: "month",
        addons: [],
        status: "active",
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
    });

    // Without the Ticketing entitlement, support module permissions are stripped
    // and syncNow / saveProviderSettings(enabled: true) refuse with upgrade guidance.
    await expect(admin.query(api.support.overview, {})).rejects.toThrow(/support\.read/);
    await expect(admin.query(api.support.forAsset, { assetId })).rejects.toThrow(/support\.read/);
    await expect(admin.mutation(api.support.syncNow, { provider: "zendesk" })).rejects.toThrow(/Ticketing add-on/);
    await expect(
      admin.mutation(api.support.saveProviderSettings, {
        provider: "connectwise",
        enabled: true,
        fields: { siteUrl: "https://api-na.myconnectwise.net", companyId: "acme", publicKey: "pub", clientId: "cid" },
        secrets: { privateKey: "priv-secret-123456" },
      }),
    ).rejects.toThrow(/Ticketing add-on/);
    // Saving disabled is allowed so admins don't lose work.
    await admin.mutation(api.support.saveProviderSettings, {
      provider: "connectwise",
      enabled: false,
      fields: { siteUrl: "https://api-na.myconnectwise.net", companyId: "acme", publicKey: "pub", clientId: "cid" },
      secrets: { privateKey: "priv-secret-123456" },
    });
  });

  test("syncs multiple providers, avoids numeric ID collisions across providers, links/unlinks, and preserves legacy Freshdesk rows", async () => {
    const { t, admin } = await bootTwoCompanies(["projects"]);
    const company = await getCompany(admin);
    const assetId = await createAssetIn(admin, { assetTag: "LAP-77", name: "MacBook Pro 14" });

    // Insert a legacy Freshdesk ticket (provider omitted) with ID "1001".
    await t.run(async (ctx) => {
      const legacyId = await ctx.db.insert("tickets", {
        tenantId: company.id,
        freshdeskTicketId: "1001",
        subject: "Legacy Freshdesk [LAP-77]",
        status: "Open",
        openedAt: Date.now() - 3600_000,
        origin: "webhook_new",
        classification: "hardware",
        assetTagsSeen: ["LAP-77"],
      });
      await ctx.db.insert("ticketAssetLinks", {
        tenantId: company.id,
        ticketId: legacyId,
        assetId,
        linkSource: "asset_tag",
        openedAt: Date.now() - 3600_000,
        qualifying: true,
        linkedAt: Date.now() - 3600_000,
      });
    });

    // Configure Zendesk + Jira SM.
    await admin.mutation(api.support.saveProviderSettings, {
      provider: "zendesk",
      enabled: true,
      fields: { subdomain: "acme.zendesk.com", email: "it@acme.com" },
      secrets: { apiToken: "zd-token-12345678", webhookSecret: "zd-hook-12345678" },
    });
    await admin.mutation(api.support.saveProviderSettings, {
      provider: "jira_sm",
      enabled: true,
      fields: { siteUrl: "https://acme.atlassian.net", email: "it@acme.com", projectKey: "IT" },
      secrets: { apiToken: "jira-token-12345678", webhookSecret: "jira-hook-12345678" },
    });

    // Stub fetch for Zendesk sync (returning ticket #1001 — same numeric ID as legacy Freshdesk!) and Jira sync.
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("acme.zendesk.com/api/v2/incremental/tickets.json")) {
        return jsonResponse({
          tickets: [{ id: 1001, subject: "[LAP-77] Zendesk ticket 1001", status: "open", created_at: new Date().toISOString() }],
          end_of_stream: true,
        });
      }
      if (url.includes("acme.atlassian.net/rest/api/3/search/jql")) {
        return jsonResponse({
          issues: [{ key: "IT-99", fields: { summary: "[LAP-77] Jira keyboard issue", status: { name: "Open" }, created: new Date().toISOString() } }],
        });
      }
      if (url.endsWith("acme.atlassian.net/rest/api/3/issue") && init?.method === "POST") {
        return jsonResponse({ id: "10100", key: "IT-100" });
      }
      return jsonResponse({}, 404);
    });

    const zdSync = await t.action(internal.support.syncCompanyProvider, { tenantId: company.id, provider: "zendesk" });
    expect(zdSync.ok).toBe(true);
    const jiraSync = await t.action(internal.support.syncCompanyProvider, { tenantId: company.id, provider: "jira_sm" });
    expect(jiraSync.ok).toBe(true);

    // Create a ticket directly from the asset in Jira SM.
    const created = await admin.action(api.support.createTicket, {
      provider: "jira_sm",
      assetId,
      subject: "Trackpad stuck",
      description: "Bottom click unresponsive",
    });
    expect(created).toMatchObject({ ok: true, provider: "jira_sm", externalTicketId: "IT-100" });

    // All 4 tickets appear on asset support view (legacy Freshdesk #1001, Zendesk #1001, Jira IT-99, Jira IT-100).
    const assetSupport = await admin.query(api.support.forAsset, { assetId });
    expect(assetSupport.connectedProviders.map((p) => p.provider)).toEqual(["zendesk", "jira_sm"]);
    expect(assetSupport.tickets).toHaveLength(4);
    expect(assetSupport.tickets.find((tk) => tk.provider === "freshdesk" && tk.external.ticketId === "1001")).toBeTruthy();
    expect(assetSupport.tickets.find((tk) => tk.provider === "zendesk" && tk.external.ticketId === "1001")?.href).toBe(
      "https://acme.zendesk.com/agent/tickets/1001",
    );
    expect(assetSupport.tickets.find((tk) => tk.provider === "jira_sm" && tk.external.ticketId === "IT-100")?.href).toBe(
      "https://acme.atlassian.net/browse/IT-100",
    );

    // Overview filters cleanly by provider.
    const jiraOnly = await admin.query(api.support.overview, { provider: "jira_sm" });
    expect(jiraOnly.tickets).toHaveLength(2);
    expect(jiraOnly.tickets.every((tk) => tk.provider === "jira_sm")).toBe(true);

    // Unlink one asset-ticket link.
    const jiraTicket = jiraOnly.tickets[0]!;
    const linkId = jiraTicket.itam.links[0]!.id;
    await admin.mutation(api.support.unlinkAsset, { linkId });
    const afterUnlink = await admin.query(api.support.forAsset, { assetId });
    expect(afterUnlink.tickets).toHaveLength(3);

    // Sidebar read by ticket returns linked assets for remaining Jira ticket.
    const remainingJira = afterUnlink.tickets.find((tk) => tk.provider === "jira_sm")!;
    const sidebarByTicket = await t.query(internal.support.sidebarReadByTicket, {
      tenantId: company.id,
      provider: "jira_sm",
      externalTicketId: remainingJira.external.ticketId,
    });
    expect(sidebarByTicket.found).toBe(true);
    if (sidebarByTicket.found) {
      expect(sidebarByTicket.linkedAssets.map((a) => a.assetTag)).toEqual(["LAP-77"]);
    }

    // Projects can link multi-provider tickets and return provider metadata.
    const { projectId } = await admin.mutation(api.projects.create, {
      name: "Q4 Refresh",
      status: "active",
      members: [],
      locationIds: [],
    });
    await admin.mutation(api.projects.link, { projectId, kind: "ticket", targetId: remainingJira.id });
    const projLinks = await admin.query(api.projects.links, { projectId });
    expect(projLinks.tickets[0]).toMatchObject({
      provider: "jira_sm",
      providerLabel: "Jira Service Management",
      externalTicketId: remainingJira.external.ticketId,
    });
    const options = await admin.query(api.projects.ticketOptions, { search: "Jira" });
    expect(options.tickets.some((tk) => tk.provider === "jira_sm")).toBe(true);

    // Scheduled cron syncAll schedules every enabled provider.
    const cronResult = await t.mutation(internal.support.syncAll, {});
    expect(cronResult.scheduled).toBe(2);
  });

  test("self-service portal exposes configured ticketing providers and creates tickets via chosen provider", async () => {
    const { admin, viewer, userId } = await bootTwoCompanies();
    const assetId = await createAssetIn(admin, { assetTag: "SS-10", name: "Surface Laptop" });
    const viewerUserId = await userId("ba-viewer");
    await admin.mutation(api.custody.assign, { assetId, assigneeId: viewerUserId });

    await admin.mutation(api.support.saveProviderSettings, {
      provider: "halopsa",
      enabled: true,
      fields: { baseUrl: "https://acme.halopsa.com", clientId: "halo-cid" },
      secrets: { clientSecret: "halo-secret-999999" },
    });

    const eq = await viewer.query(api.selfService.myEquipment, {});
    expect(eq.problemReporting.ticketingAvailable).toBe(true);
    expect(eq.problemReporting.ticketingProviders).toEqual([{ provider: "halopsa", label: "HaloPSA" }]);

    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/auth/token")) return jsonResponse({ access_token: "halo-ss-tok" });
      if (url.endsWith("/api/Tickets") && init?.method === "POST") {
        return jsonResponse([{ id: 8801, summary: "[SS-10] Won't charge", statusname: "New", dateoccurred: new Date().toISOString() }]);
      }
      return jsonResponse({}, 404);
    });

    const reported = await viewer.action(api.selfService.reportProblem, {
      assetId,
      channel: "ticket",
      provider: "halopsa",
      summary: "Won't charge",
      details: "Charger light stays off",
    });
    expect(reported).toMatchObject({
      ok: true,
      channel: "ticket",
      provider: "halopsa",
      providerLabel: "HaloPSA",
      ticketNumber: "8801",
    });

    const assetSupport = await admin.query(api.support.forAsset, { assetId });
    expect(assetSupport.tickets.some((tk) => tk.provider === "halopsa" && tk.external.ticketId === "8801")).toBe(true);
  });

  test("enforces per-user location scope and cross-tenant isolation on link, unlink, create, and sidebar tokens", async () => {
    const { t, admin, tech, other, userId } = await bootTwoCompanies();
    const company = await getCompany(admin);
    const hq = (await admin.mutation(api.locations.create, { name: "HQ", kind: "office" })).locationId;
    const branch = (await admin.mutation(api.locations.create, { name: "Branch", kind: "office" })).locationId;
    const hqAsset = await createAssetIn(admin, { assetTag: "HQ-1", name: "HQ Laptop", locationId: hq });
    const branchAsset = await createAssetIn(admin, { assetTag: "BR-1", name: "Branch Laptop", locationId: branch });

    // Scope `tech` strictly to HQ.
    const adminUserId = await userId("ba-admin");
    const techUserId = await userId("ba-tech");
    await t.run(async (ctx) => {
      await ctx.db.insert("userLocationScopes", {
        tenantId: company.id,
        userId: techUserId,
        locationId: hq,
        grantedByUserId: adminUserId,
        createdAt: Date.now(),
      });
    });

    // Tech can link HQ asset, but is rejected on out-of-scope Branch asset.
    await tech.action(api.support.linkManual, {
      provider: "zendesk",
      externalTicketId: "55",
      subject: "HQ issue",
      assetTag: "HQ-1",
    });
    await expect(
      tech.action(api.support.linkManual, {
        provider: "zendesk",
        externalTicketId: "56",
        subject: "Branch issue",
        assetTag: "BR-1",
      }),
    ).rejects.toThrow(/No asset uses that tag/);

    // Admin links Branch asset; scoped tech and cross-tenant user cannot see or unlink it.
    await admin.action(api.support.linkManual, {
      provider: "zendesk",
      externalTicketId: "56",
      subject: "Branch issue",
      assetTag: "BR-1",
    });
    const adminBranch = await admin.query(api.support.forAsset, { assetId: branchAsset });
    const branchLinkId = adminBranch.tickets[0]!.itam.links[0]!.id;
    await expect(tech.mutation(api.support.unlinkAsset, { linkId: branchLinkId })).rejects.toThrow(/not found/i);
    await expect(other.mutation(api.support.unlinkAsset, { linkId: branchLinkId })).rejects.toThrow();

    const techOverview = await tech.query(api.support.overview, {});
    expect(techOverview.tickets.map((tk) => tk.external.ticketId)).toEqual(["55"]);
    expect(hqAsset).toBeTruthy();

    // Sidebar tokens are provider-scoped and distinct from webhook secrets.
    const fdTok = await sidebarTokenFor("same-secret-1234", "freshdesk");
    const zdTok = await sidebarTokenFor("same-secret-1234", "zendesk");
    const jiraTok = await sidebarTokenFor("same-secret-1234", "jira_sm");
    expect(fdTok.startsWith("fds_")).toBe(true);
    expect(zdTok.startsWith("tks_")).toBe(true);
    expect(zdTok).not.toBe(fdTok);
    expect(zdTok).not.toBe(jiraTok);
    expect(await tokenMatches(zdTok, "same-secret-1234")).toBe(false);
    expect(bearerToken(new Request("https://example.com", { headers: { "x-itam-ticketing-token": zdTok } }))).toBe(zdTok);
  });
});
