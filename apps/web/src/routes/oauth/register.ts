import { createFileRoute } from "@tanstack/react-router";
import { forwardOAuth } from "~/lib/api-proxy";
import { workerProof } from "~/lib/worker-proxy";

const forward = (request: Request) =>
  forwardOAuth(request, { siteUrl: import.meta.env.VITE_CONVEX_SITE_URL, getProof: workerProof });

export const Route = createFileRoute("/oauth/register")({
  server: {
    handlers: {
      POST: ({ request }) => forward(request),
      OPTIONS: ({ request }) => forward(request),
    },
  },
});
