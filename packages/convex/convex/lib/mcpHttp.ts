import { sha256Hex } from "@itam/shared";
import { internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import {
  MCP_INSTRUCTIONS,
  MCP_PROMPTS,
  MCP_RESOURCES,
  MCP_SERVER_INFO,
  mcpToolByName,
  negotiateProtocolVersion,
} from "./mcpSpec";

export const MCP_BODY_MAX = 100_000;

export const mcpCors: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
  "access-control-allow-headers": "authorization, content-type, accept, mcp-protocol-version, mcp-session-id",
  "access-control-expose-headers": "mcp-protocol-version, mcp-session-id",
};

function mcpJson(status: number, body: unknown, protocolVersion?: string) {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: {
      ...(body === null ? {} : { "content-type": "application/json; charset=utf-8" }),
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...(protocolVersion ? { "mcp-protocol-version": protocolVersion } : {}),
      ...mcpCors,
    },
  });
}

function mcpError(id: unknown, code: number, message: string) {
  return { jsonrpc: "2.0" as const, id: id ?? null, error: { code, message } };
}

function mcpPromptMessages(name: string, args: Record<string, unknown>) {
  if (name === "warranty-audit") {
    const days = typeof args.days === "string" || typeof args.days === "number" ? String(args.days) : "90";
    return {
      description: "Warranty expiration review",
      messages: [
        {
          role: "user" as const,
          content: {
            type: "text" as const,
            text: `Use search_assets to find all assets whose warranties expire in the next ${days} days. Group them by location and category, highlight any assigned devices, and summarize total replacement cost.`,
          },
        },
      ],
    };
  }
  if (name === "project-brief") {
    const project = typeof args.project === "string" ? args.project : "";
    return {
      description: "IT project status brief",
      messages: [
        {
          role: "user" as const,
          content: {
            type: "text" as const,
            text: `Use get_project${project ? ` for "${project}"` : ""} (or search_projects if needed) to summarize status, owner, due date, budget, open checklist tasks, and linked assets.`,
          },
        },
      ],
    };
  }
  if (name === "low-stock-check") {
    return {
      description: "Low-stock inventory check",
      messages: [
        {
          role: "user" as const,
          content: {
            type: "text" as const,
            text: "Use search_stock with lowStockOnly=true to list every stock item at or below its reorder point, grouped by location with current quantities.",
          },
        },
      ],
    };
  }
  return null;
}

function extractConvexErrorMessage(error: unknown, fallback: string) {
  const data = (error as { data?: { message?: unknown } })?.data;
  if (typeof data?.message === "string" && data.message.trim()) return data.message;
  return fallback;
}

export type McpRunner = Pick<ActionCtx, "runQuery" | "runMutation">;

export async function handleMcpHttp(ctx: McpRunner, request: Request): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === "OPTIONS") return new Response(null, { status: 204, headers: mcpCors });
  if (method === "DELETE") return new Response(null, { status: 204, headers: mcpCors });
  if (method === "GET") {
    return new Response(JSON.stringify({ error: "Use POST for stateless MCP JSON-RPC requests." }), {
      status: 405,
      headers: { "content-type": "application/json", allow: "POST, DELETE, OPTIONS", ...mcpCors },
    });
  }
  if (method !== "POST") return mcpJson(405, mcpError(null, -32600, "Method not allowed."));

  const header = request.headers.get("authorization") ?? "";
  const key = header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
  if (!key.startsWith("nds_") || key.length > 100) {
    return mcpJson(401, mcpError(null, -32001, "Send a Nidus API key as Authorization: Bearer nds_…"));
  }
  const auth = await ctx.runMutation(internal.publicApi.authorize, {
    keyHash: await sha256Hex(new TextEncoder().encode(key)),
  });
  if (!auth.ok) {
    return mcpJson(auth.status, mcpError(null, -32001, auth.message));
  }

  const raw = await request.text();
  if (raw.length > MCP_BODY_MAX) {
    return mcpJson(413, mcpError(null, -32600, "MCP request body is too large."));
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return mcpJson(400, mcpError(null, -32700, "Invalid JSON."));
  }

  const isBatch = Array.isArray(parsed);
  const messages: unknown[] = Array.isArray(parsed) ? parsed : [parsed];
  if (messages.length === 0 || messages.length > 10) {
    return mcpJson(400, mcpError(null, -32600, "Send 1 to 10 JSON-RPC messages per request."));
  }

  const headerVersion = request.headers.get("mcp-protocol-version");
  let negotiatedVersion = negotiateProtocolVersion(headerVersion);
  const responses: unknown[] = [];

  for (const item of messages) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      responses.push(mcpError(null, -32600, "Invalid JSON-RPC request."));
      continue;
    }
    const msg = item as { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown };
    const id = msg.id;
    const rpcMethod = typeof msg.method === "string" ? msg.method : "";
    const isNotification = id === undefined || rpcMethod.startsWith("notifications/");

    if (msg.jsonrpc !== "2.0" || !rpcMethod) {
      if (!isNotification) responses.push(mcpError(id, -32600, "Invalid JSON-RPC 2.0 envelope."));
      continue;
    }
    if (isNotification) continue;

    const params =
      msg.params && typeof msg.params === "object" && !Array.isArray(msg.params)
        ? (msg.params as Record<string, unknown>)
        : {};

    if (rpcMethod === "initialize") {
      negotiatedVersion = negotiateProtocolVersion(params.protocolVersion);
      responses.push({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: negotiatedVersion,
          capabilities: {
            tools: { listChanged: false },
            resources: { listChanged: false },
            prompts: { listChanged: false },
          },
          serverInfo: MCP_SERVER_INFO,
          instructions: MCP_INSTRUCTIONS,
        },
      });
      continue;
    }

    if (rpcMethod === "ping") {
      responses.push({ jsonrpc: "2.0", id, result: {} });
      continue;
    }

    if (rpcMethod === "tools/list") {
      const info = await ctx.runQuery(internal.mcp.context, { tenantId: auth.tenantId, scopes: auth.scopes });
      responses.push({ jsonrpc: "2.0", id, result: { tools: info.tools } });
      continue;
    }

    if (rpcMethod === "tools/call") {
      const name = typeof params.name === "string" ? params.name : "";
      const toolArgs =
        params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments)
          ? params.arguments
          : {};
      const def = mcpToolByName(name);
      if (!def) {
        responses.push(mcpError(id, -32602, `Unknown tool: ${name}`));
        continue;
      }
      try {
        const data =
          def.kind === "read"
            ? await ctx.runQuery(internal.mcp.callRead, {
                tenantId: auth.tenantId,
                scopes: auth.scopes,
                tool: name,
                args: toolArgs,
              })
            : await ctx.runMutation(internal.mcp.callWrite, {
                keyId: auth.keyId,
                tool: name,
                args: toolArgs,
              });
        responses.push({
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
            structuredContent: data,
          },
        });
      } catch (error) {
        responses.push({
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: extractConvexErrorMessage(error, "Tool call failed.") }],
            isError: true,
          },
        });
      }
      continue;
    }

    if (rpcMethod === "resources/list") {
      responses.push({ jsonrpc: "2.0", id, result: { resources: MCP_RESOURCES } });
      continue;
    }

    if (rpcMethod === "resources/read") {
      const uri = typeof params.uri === "string" ? params.uri : "";
      const toolMap: Record<string, string> = {
        "nidus://overview": "nidus_overview",
        "nidus://locations": "list_locations",
        "nidus://categories": "list_categories",
      };
      const tool = toolMap[uri];
      if (!tool) {
        responses.push(mcpError(id, -32602, `Unknown resource URI: ${uri}`));
        continue;
      }
      try {
        const data = await ctx.runQuery(internal.mcp.callRead, {
          tenantId: auth.tenantId,
          scopes: auth.scopes,
          tool,
          args: {},
        });
        responses.push({
          jsonrpc: "2.0",
          id,
          result: {
            contents: [{ uri, mimeType: "application/json", text: JSON.stringify(data, null, 2) }],
          },
        });
      } catch (error) {
        responses.push(mcpError(id, -32002, extractConvexErrorMessage(error, "Could not read resource.")));
      }
      continue;
    }

    if (rpcMethod === "prompts/list") {
      responses.push({ jsonrpc: "2.0", id, result: { prompts: MCP_PROMPTS } });
      continue;
    }

    if (rpcMethod === "prompts/get") {
      const name = typeof params.name === "string" ? params.name : "";
      const promptArgs =
        params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments)
          ? (params.arguments as Record<string, unknown>)
          : {};
      const prompt = mcpPromptMessages(name, promptArgs);
      if (!prompt) {
        responses.push(mcpError(id, -32602, `Unknown prompt: ${name}`));
        continue;
      }
      responses.push({ jsonrpc: "2.0", id, result: prompt });
      continue;
    }

    responses.push(mcpError(id, -32601, `Method not found: ${rpcMethod}`));
  }

  if (responses.length === 0) {
    return mcpJson(202, null, negotiatedVersion);
  }
  return mcpJson(200, isBatch ? responses : responses[0], negotiatedVersion);
}
