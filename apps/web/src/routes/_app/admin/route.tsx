import { createFileRoute, Link, Navigate, Outlet, useNavigate, useRouterState } from "@tanstack/react-router";
import { ArrowLeft, LockKeyhole, UserCog } from "lucide-react";
import { useMyAccess } from "~/components/access-gate";
import { PageSkeleton } from "~/components/loading";
import { SettingsShell, type SettingsNavGroup, type SettingsNavItem } from "~/components/settings-shell";
import { Button } from "~/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia } from "~/components/ui/empty";
import { adminGroupsForSso, adminHubForPath, adminLandingPath, type NavPath } from "~/lib/navigation";

export const Route = createFileRoute("/_app/admin")({
  component: AdminLayout,
});

function AdminLayout() {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const navigate = useNavigate();
  const access = useMyAccess();
  const isIndex = pathname === "/admin" || pathname === "/admin/";

  if (access === undefined) {
    return <PageSkeleton variant="settings" label="Loading administration…" />;
  }

  if (!access.permissions.includes("admin.access")) {
    return (
      <div className="flex flex-1 items-center justify-center py-10">
        <Empty className="max-w-md border border-dashed bg-card">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <LockKeyhole aria-hidden />
            </EmptyMedia>
            <h1 className="text-lg font-semibold tracking-tight">Administration is restricted</h1>
            <EmptyDescription>
              You do not have permission to view company administration settings. Ask a company admin if you need access.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button asChild variant="outline">
              <Link to="/dashboard">
                <ArrowLeft aria-hidden />
                Back to Dashboard
              </Link>
            </Button>
          </EmptyContent>
        </Empty>
      </div>
    );
  }

  const ssoAddonEnabled = access.company?.ssoAddonEnabled;
  if (isIndex) {
    return <Navigate to={adminLandingPath(ssoAddonEnabled)} />;
  }

  const { groups, footer } = adminGroupsForSso(ssoAddonEnabled);
  const { hub, activeTab, isDetail } = adminHubForPath(pathname, ssoAddonEnabled);
  const allHubs = [...groups.flatMap((group) => group.hubs), ...footer];

  const navGroups: SettingsNavGroup[] = groups.map((group) => ({
    label: group.label,
    items: group.hubs.map((entry) => ({
      id: entry.id,
      label: entry.label,
      icon: entry.icon,
      to: entry.defaultTo,
      active: entry.id === hub.id,
    })),
  }));

  const footerItems: SettingsNavItem[] = [
    ...footer.map((entry) => ({
      id: entry.id,
      label: entry.label,
      icon: entry.icon,
      to: entry.defaultTo,
      active: entry.id === hub.id,
    })),
    {
      id: "personal-profile",
      label: "Personal settings",
      icon: UserCog,
      to: "/profile",
      active: false,
    },
  ];

  // Multi-tab hubs (General, Users & access, AI & developer) render a unified
  // hub header + sub-tabs right here unless viewing a single detail record
  // (e.g. /admin/users/$userId). Single-page hubs (Alerts, Billing, Audit,
  // Integrations, Feature requests) render their own PageHeader with actions.
  const showHubChrome = hub.tabs.length > 1 && !isDetail;

  return (
    <SettingsShell
      ariaLabel="Administration settings"
      groups={navGroups}
      footerItems={footerItems}
      activeId={hub.id}
      onSelectId={(id) => {
        if (id === "personal-profile") {
          void navigate({ to: "/profile" });
          return;
        }
        const target = allHubs.find((entry) => entry.id === id);
        if (target) {
          void navigate({ to: target.defaultTo as NavPath });
        }
      }}
      header={showHubChrome ? { title: hub.label, description: hub.description } : null}
      tabs={
        showHubChrome
          ? hub.tabs.map((tab) => ({
              id: tab.to,
              label: tab.label,
              to: tab.to,
              active: tab.to === activeTab.to,
            }))
          : undefined
      }
    >
      <Outlet />
    </SettingsShell>
  );
}
