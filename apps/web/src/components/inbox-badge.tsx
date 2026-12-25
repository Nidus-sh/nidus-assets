import { api } from "@itam/convex/api";
import { Link } from "@tanstack/react-router";
import { useQuery } from "convex/react";
import { Bell } from "lucide-react";
import { Button } from "~/components/ui/button";
import { SidebarMenuBadge } from "~/components/ui/sidebar";
import { Tooltip, TooltipContent, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";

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

/** Bell button in the mobile and desktop top bars so unread alerts stay visible even when the sidebar is collapsed. */
export function InboxBellButton({
  size = "mobile",
  className,
}: {
  size?: "mobile" | "desktop";
  className?: string;
} = {}) {
  const label = useUnreadAlerts();
  const isDesktop = size === "desktop";
  const ariaLabel = label ? `Inbox, ${label} unread` : "Inbox";

  const button = (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className={cn("relative shrink-0", isDesktop ? "size-8" : "size-10", className)}
      asChild
    >
      <Link to="/inbox" aria-label={ariaLabel}>
        <Bell className={isDesktop ? "size-4" : undefined} />
        {label ? (
          <span
            className={cn(
              "absolute flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold text-primary-foreground tabular-nums",
              isDesktop ? "-top-0.5 -right-0.5" : "top-1 right-1",
            )}
          >
            {label}
          </span>
        ) : null}
      </Link>
    </Button>
  );

  if (!isDesktop) return button;

  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent>{label ? `Inbox (${label} unread)` : "Inbox"}</TooltipContent>
    </Tooltip>
  );
}
