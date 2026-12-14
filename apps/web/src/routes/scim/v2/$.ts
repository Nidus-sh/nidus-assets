import { createFileRoute } from "@tanstack/react-router";
import { forwardScim } from "~/lib/api-proxy";
import { workerProof } from "~/lib/worker-proxy";

const forward = (request: Request) =>
  forwardScim(request, { siteUrl: import.meta.env.VITE_CONVEX_SITE_URL, getProof: workerProof });

export const Route = createFileRoute("/scim/v2/$")({
  server: {
    handlers: {
      GET: ({ request }) => forward(request),
      POST: ({ request }) => forward(request),
      PUT: ({ request }) => forward(request),
      PATCH: ({ request }) => forward(request),
      DELETE: ({ request }) => forward(request),
    },
  },
});
