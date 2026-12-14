import { createFileRoute, Navigate, Outlet, useRouterState } from "@tanstack/react-router";
import { useMyAccess } from "~/components/access-gate";
import { PageSkeleton } from "~/components/loading";
import { AdminSectionNav } from "~/components/admin-section-nav";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { adminLandingPath } from "~/lib/navigation";

export const Route = createFileRoute("/_app/admin")({
  component: AdminLayout,
});

function AdminLayout() {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const access = useMyAccess();
  const isIndex = pathname === "/admin" || pathname === "/admin/";

  if (access === undefined) {
    return <PageSkeleton variant="settings" label="Loading administration…" />;
  }

  if (!access.permissions.includes("admin.access")) {
    return (
      <Alert>
        <AlertTitle>Administration is closed</AlertTitle>
        <AlertDescription>
          You do not have permission to view company administration settings. Ask a company admin if you need access.
        </AlertDescription>
      </Alert>
    );
  }

  if (isIndex) {
    return <Navigate to={adminLandingPath(access.company?.ssoAddonEnabled)} />;
  }

  return (
    <div className="flex flex-col gap-6">
      <AdminSectionNav />
      <Outlet />
    </div>
  );
}
