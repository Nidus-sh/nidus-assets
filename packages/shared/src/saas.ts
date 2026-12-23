export const SAAS_FILTERS = [
  { value: "all", label: "All apps" },
  { value: "active", label: "With sign-ins" },
  { value: "grants", label: "With consent" },
  { value: "new", label: "Needs review" },
  { value: "linked", label: "Linked" },
  { value: "unapproved", label: "Unapproved" },
];

export const SAAS_SETUP =
  "Grant admin consent for Microsoft Graph application permissions Directory.Read.All and AuditLog.Read.All on the company’s Entra app. Sign-in logs require Entra ID P1 or P2.";
export const SAAS_USAGE =
  "Potentially unused means no successful Entra sign-in observed for a seat held at least 30 days. Check with the holder before freeing a seat.";
export const SEAT_ACTIVITY = {
  active: "Active",
  unused: "Potentially unused",
  recent: "Assigned recently",
  unknown: "Unknown",
};

type App = {
  name: string;
  publisher?: string;
  appId: string;
  licenseName: string | null;
  users: number;
  grants: number;
  scopes: string[];
  unapproved: boolean;
};

export function filterSaasApps<T extends App>(apps: T[], filter: string, search: string) {
  const term = search.trim().toLowerCase();
  return apps.filter((app) => {
    if (
      term &&
      ![app.name, app.publisher, app.appId, app.licenseName, ...app.scopes].some((value) =>
        value?.toLowerCase().includes(term),
      )
    )
      return false;
    switch (filter) {
      case "active":
        return app.users > 0;
      case "grants":
        return app.grants > 0;
      case "new":
        return !app.unapproved && !app.licenseName;
      case "linked":
        return !!app.licenseName;
      case "unapproved":
        return app.unapproved;
      default:
        return true;
    }
  });
}
