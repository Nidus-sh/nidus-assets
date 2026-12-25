import { useNavigate, useRouterState } from "@tanstack/react-router";
import { useMyAccess } from "~/components/access-gate";
import { OptionSelect } from "~/components/option-select";
import { adminGroupsForSso, adminHubForPath, type NavPath } from "~/lib/navigation";

/**
 * Compact mobile hub switcher for Administration. Kept as a small standalone
 * helper in case any sub-view needs it; AdminLayout now uses SettingsShell.
 */
export function AdminSectionNav() {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const navigate = useNavigate();
  const access = useMyAccess();
  const ssoAddonEnabled = access?.company?.ssoAddonEnabled;
  const { groups, footer } = adminGroupsForSso(ssoAddonEnabled);
  const { hub } = adminHubForPath(pathname, ssoAddonEnabled);
  const allHubs = [...groups.flatMap((group) => group.hubs), ...footer];

  return (
    <div className="lg:hidden">
      <OptionSelect
        ariaLabel="Administration section"
        value={hub.id}
        onValueChange={(nextId) => {
          const target = allHubs.find((entry) => entry.id === nextId);
          if (target) void navigate({ to: target.defaultTo as NavPath });
        }}
        options={allHubs.map((entry) => ({
          value: entry.id,
          label: entry.label,
        }))}
      />
    </div>
  );
}
