import { api } from "@itam/convex/api";
import { ConvexHttpClient } from "convex/browser";
import { createFileRoute, isRedirect, Outlet, redirect, useLoaderData } from "@tanstack/react-router";
import { useConvexAuth, useQuery } from "convex/react";
import { useEffect } from "react";
import { OperatorShell } from "~/components/operator/shell";
import { Skeleton } from "~/components/ui/skeleton";
import { setCompanySlug } from "~/lib/company-session";
import { convexIsPlaceholder } from "~/lib/utils";

export const Route = createFileRoute("/platform/_console")({
  beforeLoad: ({ context }) => {
    if (!context.isAuthenticated) {
      throw redirect({ to: "/platform/sign-in" });
    }
  },
  loader: async ({ context }) => {
    if (typeof window !== "undefined" || convexIsPlaceholder() || !context.token) {
      return { sessionSnapshot: undefined };
    }
    try {
      const client = new ConvexHttpClient(import.meta.env.VITE_CONVEX_URL);
      client.setAuth(context.token);
      const session = await client.query(api.platform.session, {});
      if (session.state !== "ready") {
        throw redirect({ to: "/platform/sign-in" });
      }
      return { sessionSnapshot: session };
    } catch (error) {
      // Re-throw TanStack Router redirects instead of swallowing them.
      if (isRedirect(error)) {
        throw error;
      }
      return { sessionSnapshot: undefined };
    }
  },
  component: ConsoleLayout,
});

function ConsoleLayout() {
  const { isAuthenticated, isLoading } = useConvexAuth();
  const snapshot = useLoaderData({ from: "/platform/_console" }).sessionSnapshot;
  const live = useQuery(api.platform.session, isAuthenticated ? {} : "skip");
  const session = isLoading ? snapshot : (live ?? snapshot);

  useEffect(() => {
    setCompanySlug("");
  }, []);

  useEffect(() => {
    if (isLoading) {
      return;
    }
    if (!isAuthenticated) {
      window.location.assign("/platform/sign-in");
      return;
    }
    if (live && live.state !== "ready") {
      window.location.assign("/platform/sign-in");
    }
  }, [isAuthenticated, isLoading, live]);

  if (!session || session.state !== "ready") {
    return (
      <main className="mx-auto flex max-w-3xl flex-col gap-3 px-6 py-16">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-4 w-72" />
        <p className="text-sm text-muted-foreground">Checking the operator session…</p>
      </main>
    );
  }

  return (
    <OperatorShell displayName={session.displayName} email={session.email}>
      {isLoading ? (
        <div className="flex flex-col gap-3 py-6">
          <Skeleton className="h-8 w-48" />
          <Skeleton className="h-4 w-72" />
        </div>
      ) : (
        <Outlet />
      )}
    </OperatorShell>
  );
}
