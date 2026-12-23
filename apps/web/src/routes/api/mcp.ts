import { createFileRoute } from "@tanstack/react-router";
import { forwardMcp } from "~/lib/api-proxy";
import { workerProof } from "~/lib/worker-proxy";

const forward = (request: Request) =>
  forwardMcp(request, { siteUrl: import.meta.env.VITE_CONVEX_SITE_URL, getProof: workerProof });

export const Route = createFileRoute("/api/mcp")({
  server: {
    handlers: {
      GET: ({ request }) => forward(request),
      POST: ({ request }) => forward(request),
      DELETE: ({ request }) => forward(request),
      OPTIONS: ({ request }) => forward(request),
    },
  },
});
