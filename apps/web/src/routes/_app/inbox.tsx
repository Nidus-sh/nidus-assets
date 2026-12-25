import { api } from "@itam/convex/api";
import { useMyAccess } from "~/components/access-gate";
import { ALERT_RULE_DEFAULTS, readConvexError } from "@itam/shared";
import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import type { FunctionReturnType } from "convex/server";
import { useMutation, usePaginatedQuery, useQuery } from "convex/react";
import { ArrowRight, Bell, BellOff, CheckCheck, Mail, MailOpen, Siren, X } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { TableBlockSkeleton } from "~/components/loading";
import { Page, PageHeader } from "~/components/page-kit";
import { ToneBadge } from "~/components/status-badges";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "~/components/ui/empty";
import { Spinner } from "~/components/ui/spinner";
import { Tabs, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { alertAge, alertWebHref } from "~/lib/alert-links";
import { cn } from "~/lib/utils";

type View = "unread" | "all";

export const Route = createFileRoute("/_app/inbox")({
  head: () => ({ meta: [{ title: "Inbox · Nidus" }] }),
  validateSearch: (search: Record<string, unknown>): { view?: View } =>
    search.view === "all" ? { view: "all" } : {},
  component: InboxPage,
});

type InboxItem = FunctionReturnType<typeof api.notifications.inbox>["page"][number];

const PAGE_SIZE = 25;
const RULE_LABELS = new Map<string, string>([
  ...ALERT_RULE_DEFAULTS.map((rule) => [rule.key, rule.label] as const),
  ["scheduled_report", "Scheduled report"],
]);

function InboxPage() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const view: View = search.view ?? "unread";
  const access = useMyAccess();
  const allowed = access?.permissions.includes("notifications.read");
  const canAdmin = access?.permissions.includes("admin.access") ?? false;
  const unread = useQuery(api.notifications.unreadCount, allowed ? {} : "skip");
  const { results, status, loadMore } = usePaginatedQuery(
    api.notifications.inbox,
    allowed ? { view } : "skip",
    { initialNumItems: PAGE_SIZE },
  );
  const markAllRead = useMutation(api.notifications.markAllRead);
  const [markingAll, setMarkingAll] = useState(false);
  const now = useNow();

  async function onMarkAllRead() {
    setMarkingAll(true);
    try {
      let total = 0;
      // Each call marks one batch; keep going until none are left.
      for (let round = 0; round < 50; round += 1) {
        const result = await markAllRead({});
        total += result.marked;
        if (!result.remaining) break;
      }
      toast.success(total === 1 ? "1 alert marked read" : `${total} alerts marked read`);
    } catch (error) {
      toast.error(readConvexError(error, "Could not mark alerts read."));
    } finally {
      setMarkingAll(false);
    }
  }

  if (access !== undefined && !allowed) {
    return (
      <Page>
        <PageHeader title="Inbox" />
        <Alert>
          <AlertTitle>Inbox is closed</AlertTitle>
          <AlertDescription>Your role does not include alerts.</AlertDescription>
        </Alert>
      </Page>
    );
  }

  const unreadCount = unread?.count ?? 0;
  const unreadLabel = unread?.capped ? `${unreadCount}+` : String(unreadCount);

  return (
    <Page>
      <PageHeader
        title="Inbox"
        description="Sync failures, integration health, and other alerts for you. They update live."
        actions={
          <>
            <Button type="button" variant="outline" asChild>
              <Link to="/profile" hash="notifications">
                My settings
              </Link>
            </Button>
            {canAdmin ? (
              <Button type="button" variant="outline" asChild>
                <Link to="/admin/alerts">Alert rules</Link>
              </Button>
            ) : null}
            <Button type="button" variant="outline" disabled={markingAll || unreadCount === 0} onClick={() => void onMarkAllRead()}>
              {markingAll ? <Spinner /> : <CheckCheck />}
              Mark all read
            </Button>
          </>
        }
      />

      <Tabs value={view} onValueChange={(next) => void navigate({ search: next === "all" ? { view: "all" } : {}, replace: true })}>
        <TabsList>
          <TabsTrigger value="unread">
            Unread
            {unreadCount > 0 ? <span className="ml-1 tabular-nums text-muted-foreground">{unreadLabel}</span> : null}
          </TabsTrigger>
          <TabsTrigger value="all">All</TabsTrigger>
        </TabsList>
      </Tabs>

      {status === "LoadingFirstPage" || access === undefined ? (
        <TableBlockSkeleton rows={5} columns={2} />
      ) : results.length === 0 ? (
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">{view === "unread" ? <Bell /> : <BellOff />}</EmptyMedia>
            <EmptyTitle>{view === "unread" ? "You're all caught up" : "No alerts yet"}</EmptyTitle>
            <EmptyDescription>
              {view === "unread"
                ? "New sync failures and warnings show up here as they happen."
                : "Alerts appear when a rule under Administration → Alerts fires for you."}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="flex flex-col gap-3">
          <ul className="divide-y rounded-lg border bg-card text-card-foreground">
            {results.map((item) => (
              <AlertRow key={item.id} item={item} now={now} />
            ))}
          </ul>
          {status === "CanLoadMore" || status === "LoadingMore" ? (
            <Button
              type="button"
              variant="outline"
              className="self-center"
              disabled={status === "LoadingMore"}
              onClick={() => loadMore(PAGE_SIZE)}
            >
              {status === "LoadingMore" ? <Spinner /> : null}
              Load more
            </Button>
          ) : (
            <p className="text-center text-xs text-muted-foreground">That's everything.</p>
          )}
        </div>
      )}
    </Page>
  );
}

function AlertRow({ item, now }: { item: InboxItem; now: number }) {
  const router = useRouter();
  const markRead = useMutation(api.notifications.markRead);
  const markUnread = useMutation(api.notifications.markUnread);
  const dismiss = useMutation(api.notifications.dismiss);
  const restore = useMutation(api.notifications.restore);
  const href = alertWebHref(item.href);
  const urgent = item.severity === "urgent";
  const rule = item.ruleKey ? (RULE_LABELS.get(item.ruleKey) ?? null) : null;

  const fail = (fallback: string) => (error: unknown) => toast.error(readConvexError(error, fallback));

  function open() {
    if (!href) return;
    if (!item.isRead) void markRead({ notificationId: item.id }).catch(fail("Could not mark the alert read."));
    void router.navigate({ href });
  }

  function onDismiss() {
    void dismiss({ notificationId: item.id })
      .then(() =>
        toast.success("Alert dismissed", {
          action: {
            label: "Undo",
            onClick: () => void restore({ notificationId: item.id }).catch(fail("Could not restore the alert.")),
          },
        }),
      )
      .catch(fail("Could not dismiss the alert."));
  }

  return (
    <li className={cn("flex gap-3 p-4", !item.isRead && "bg-muted/40")}>
      <div
        className={cn(
          "mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full",
          urgent ? "bg-destructive/10 text-destructive" : "bg-muted text-muted-foreground",
        )}
        aria-hidden
      >
        {urgent ? <Siren className="size-4" /> : <Bell className="size-4" />}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          {!item.isRead ? <span className="size-2 rounded-full bg-brand" aria-label="Unread" /> : null}
          <p className={cn("min-w-0 text-sm", item.isRead ? "font-medium" : "font-semibold")}>{item.title}</p>
          {urgent ? <ToneBadge tone="bad">Urgent</ToneBadge> : null}
          {rule ? <ToneBadge tone="muted">{rule}</ToneBadge> : null}
        </div>
        <p className="text-sm whitespace-pre-wrap text-muted-foreground">{item.body}</p>
        <div className="mt-1 flex flex-wrap items-center gap-1">
          <time className="mr-2 text-xs text-muted-foreground" dateTime={new Date(item.createdAt).toISOString()}>
            {alertAge(item.createdAt, now)}
          </time>
          {href ? (
            <Button type="button" size="sm" variant="outline" onClick={open}>
              Open
              <ArrowRight />
            </Button>
          ) : null}
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() =>
              void (item.isRead ? markUnread : markRead)({ notificationId: item.id }).catch(fail("Could not update the alert."))
            }
          >
            {item.isRead ? <Mail /> : <MailOpen />}
            {item.isRead ? "Mark unread" : "Mark read"}
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={onDismiss}>
            <X />
            Dismiss
          </Button>
        </div>
      </div>
    </li>
  );
}

/** Re-renders every minute so "5m ago" stays current. */
function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}
