import { createFileRoute } from "@tanstack/react-router";
import { oauthAuthorizationServerMetadata } from "~/lib/api-proxy";

const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, OPTIONS",
  "content-type": "application/json; charset=utf-8",
  "cache-control": "public, max-age=300",
};

export const Route = createFileRoute("/.well-known/oauth-authorization-server")({
  server: {
    handlers: {
      GET: ({ request }) =>
        new Response(JSON.stringify(oauthAuthorizationServerMetadata(new URL(request.url).origin)), { headers: cors }),
      OPTIONS: () => new Response(null, { status: 204, headers: cors }),
    },
  },
});
