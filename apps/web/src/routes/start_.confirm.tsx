import { createFileRoute } from "@tanstack/react-router";

function platformOrigin(): string {
  const override = (import.meta.env.VITE_NIDUS_PLATFORM_URL as string | undefined)?.trim();
  if (override) {
    try {
      return new URL(override).origin;
    } catch {
      // fall through
    }
  }
  return import.meta.env.DEV ? "http://localhost:43125" : "https://nidus.sh";
}

export const Route = createFileRoute("/start_/confirm")({
  server: {
    handlers: {
      GET: ({ request }) => {
        const incoming = new URL(request.url);
        const target = new URL(`/start/confirm${incoming.search}`, platformOrigin());
        return Response.redirect(target.toString(), 302);
      },
    },
  },
});
