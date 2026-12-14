import { createFileRoute } from "@tanstack/react-router";
import { forwardPublicApi } from "~/lib/api-proxy";
import { workerProof } from "~/lib/worker-proxy";

const forward = (request: Request) =>
  forwardPublicApi(request, { siteUrl: import.meta.env.VITE_CONVEX_SITE_URL, getProof: workerProof });

export const Route = createFileRoute("/api/v1/$")({
  server: {
    handlers: {
      GET: ({ request }) => forward(request),
      POST: ({ request }) => forward(request),
      PATCH: ({ request }) => forward(request),
    },
  },
});
