import { api } from "@itam/convex/api";
import { Link } from "@tanstack/react-router";
import { useQuery } from "convex/react";
import { Bell } from "lucide-react";
import { Button } from "~/components/ui/button";
import { SidebarMenuBadge } from "~/components/ui/sidebar";

/** Live unread alert count. Null while loading or when there is nothing unread. */
export function useUnreadAlerts() {
  const unread = useQuery(api.notifications.unreadCount, {});
  if (!unread || unread.count === 0) return null;
  return unread.capped ? `${unread.count}+` : String(unread.count);
}

/** Count next to the Inbox entry in the sidebar. */
export function InboxNavBadge() {
  const label = useUnreadAlerts();
  if (!label) return null;
  return (
    <SidebarMenuBadge className="bg-sidebar-primary text-sidebar-primary-foreground peer-hover/menu-button:text-sidebar-primary-foreground peer-data-[active=true]/menu-button:text-sidebar-primary-foreground">
      {label}
    </SidebarMenuBadge>
  );
}

/** Bell in the phone top bar, where the sidebar is hidden. */
export function InboxBellButton() {
  const label = useUnreadAlerts();
  return (
    <Button type="button" variant="ghost" size="icon" className="relative size-10" asChild>
      <Link to="/inbox" aria-label={label ? `Inbox, ${label} unread` : "Inbox"}>
        <Bell />
        {label ? (
          <span className="absolute top-1 right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold text-primary-foreground tabular-nums">
            {label}
          </span>
        ) : null}
      </Link>
    </Button>
  );
}
