import { createFileRoute } from "@tanstack/react-router";
import { brandedAuthErrorRedirect } from "~/lib/api-proxy";
import { handler } from "~/lib/auth-server";
import { stampCompanyHost } from "~/lib/company-host";
import { withWorkerProof } from "~/lib/worker-proxy";

export const Route = createFileRoute("/api/auth/$")({
  server: {
    handlers: {
      GET: async ({ request }) =>
        brandedAuthErrorRedirect(request) ?? handler(await withWorkerProof(stampCompanyHost(request))),
      POST: async ({ request }) => handler(await withWorkerProof(stampCompanyHost(request))),
    },
  },
});
