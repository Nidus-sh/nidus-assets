import { api } from "@itam/convex/api";
import { useMyAccess } from "~/components/access-gate";
import {
  RELIABILITY_QUALIFYING_THRESHOLD,
  RELIABILITY_STATUS_LABELS,
  RELIABILITY_WINDOW_DAYS,
  TICKET_CLASSIFICATION_LABELS,
  TICKET_CLASSIFICATIONS,
  TICKETING_PROVIDER_LABELS,
  TICKETING_PROVIDERS,
  readConvexError,
  type TicketClassification,
  type TicketingProvider,
} from "@itam/shared";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useAction, useMutation, useQuery } from "convex/react";
import { ExternalLink, Link2, MoreHorizontal, Sparkles } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { PageSkeleton } from "~/components/loading";
import { OptionSelect } from "~/components/option-select";
import {
  FilterSelect,
  Page,
  PageHeader,
  SearchInput,
  StatGrid,
  StatTile,
  TableFrame,
  TableMessage,
  Toolbar,
  formatDate,
} from "~/components/page-kit";
import { ToneBadge } from "~/components/status-badges";
import { TicketSummaryPanel } from "~/components/ticket-summary-panel";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "~/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "~/components/ui/dropdown-menu";
import { Field, FieldDescription, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "~/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";
import {
  TICKETING_PROVIDER_COPY,
  defaultTicketingProvider,
  formatTicketRef,
  summarizeConnectedProviders,
} from "~/lib/ticketing";

export const Route = createFileRoute("/_app/support")({
  validateSearch: (search: Record<string, unknown>) => ({
    tab: typeof search.tab === "string" ? search.tab : undefined,
    runId: typeof search.runId === "string" ? search.runId : undefined,
  }),
  head: () => ({ meta: [{ title: "Support · Nidus" }] }),
  component: SupportPage,
});

function SupportPage() {
  const { tab: initialTab, runId: initialRunId } = Route.useSearch();
  const access = useMyAccess();
  const allowed = access?.permissions.includes("support.read") ?? false;
  const canReadAssets = access?.permissions.includes("assets.read") ?? false;
  const overview = useQuery(api.support.overview, allowed ? {} : "skip");
  const canWrite = access?.permissions.includes("support.write") ?? false;
  const [tab, setTab] = useState(
    initialTab === "reviews" || initialTab === "recurring" || initialTab === "summary" ? initialTab : "tickets",
  );
  const [linking, setLinking] = useState(false);
  const [search, setSearch] = useState("");
  const [providerFilter, setProviderFilter] = useState<TicketingProvider | "">("");
  const [classification, setClassification] = useState<TicketClassification | "">("");
  const [unmatchedOnly, setUnmatchedOnly] = useState(false);

  const loadSample = useMutation(api.support.loadSample);
  const [loadingSample, setLoadingSample] = useState(false);

  const openReviews = useMemo(
    () => (overview?.reviews ?? []).filter((review) => review.status === "open"),
    [overview?.reviews],
  );
  const decided = useMemo(
    () => (overview?.reviews ?? []).filter((review) => review.status !== "open"),
    [overview?.reviews],
  );
  const unmatched = useMemo(
    () => (overview?.tickets ?? []).filter((ticket) => ticket.itam.links.length === 0),
    [overview?.tickets],
  );
  const tickets = useMemo(() => {
    const term = search.trim().toLowerCase();
    return (overview?.tickets ?? [])
      .filter((ticket) => !unmatchedOnly || ticket.itam.links.length === 0)
      .filter((ticket) => !providerFilter || ticket.provider === providerFilter)
      .filter((ticket) => !classification || ticket.itam.classification === classification)
      .filter(
        (ticket) =>
          !term ||
          ticket.external.subject.toLowerCase().includes(term) ||
          ticket.external.ticketId.toLowerCase().includes(term) ||
          ticket.providerLabel.toLowerCase().includes(term) ||
          ticket.itam.links.some((link) => link.assetTag.toLowerCase().includes(term)),
      );
  }, [classification, overview?.tickets, providerFilter, search, unmatchedOnly]);

  if (access === undefined || (allowed && overview === undefined)) {
    return <PageSkeleton variant="list" label="Loading support…" />;
  }
  if (!allowed || !overview) {
    return (
      <Alert>
        <AlertTitle>Support is closed</AlertTitle>
        <AlertDescription>Linked support tickets require the support read permission.</AlertDescription>
      </Alert>
    );
  }

  const triggerLoadSample = () => {
    if (!canWrite || loadingSample) return;
    setLoadingSample(true);
    void loadSample({})
      .then((stats) => {
        toast.success(`Sample stored ${stats.inserted} tickets, linked ${stats.linked}, opened ${stats.reviewsOpened} reviews.`);
      })
      .catch((error: unknown) => toast.error(readConvexError(error, "Sample tickets were rejected.")))
      .finally(() => setLoadingSample(false));
  };

  return (
    <Page>
      <PageHeader
        title="Support"
        description={`Support tickets linked to assets. ${RELIABILITY_QUALIFYING_THRESHOLD} hardware tickets in ${RELIABILITY_WINDOW_DAYS} days opens a replacement review.`}
        actions={
          <>
            {canWrite ? (
              <Button type="button" onClick={() => setLinking(true)}>
                <Link2 />
                Link ticket
              </Button>
            ) : null}
            {overview.sampleAllowed && canWrite ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button type="button" variant="outline" size="icon" aria-label="More actions">
                    <MoreHorizontal />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem disabled={loadingSample} onSelect={triggerLoadSample}>
                    <Sparkles />
                    {loadingSample ? "Loading sample tickets…" : "Load sample tickets"}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
          </>
        }
      />

      <StatGrid>
        <StatTile
          label="Tickets"
          value={overview.tickets.length}
          hint={summarizeConnectedProviders(overview.connectedProviders, overview.connector.enabled)}
          onClick={() => {
            setTab("tickets");
            setUnmatchedOnly(false);
          }}
          active={tab === "tickets" && !unmatchedOnly}
        />
        <StatTile
          label="No asset linked"
          value={unmatched.length}
          tone={unmatched.length > 0 ? "warn" : undefined}
          onClick={() => {
            setTab("tickets");
            setUnmatchedOnly((value) => !value);
          }}
          active={tab === "tickets" && unmatchedOnly}
        />
        <StatTile
          label="Open reviews"
          value={openReviews.length}
          tone={openReviews.length > 0 ? "bad" : undefined}
          onClick={() => setTab("reviews")}
          active={tab === "reviews"}
        />
        <StatTile
          label="Recurring signals"
          value={overview.recurringSignals.length}
          hint="Provisional"
          onClick={() => setTab("recurring")}
          active={tab === "recurring"}
        />
      </StatGrid>

      <Tabs value={tab} onValueChange={setTab} className="gap-4">
        <TabsList>
          <TabsTrigger value="tickets">Tickets</TabsTrigger>
          <TabsTrigger value="reviews">
            Reviews
            {openReviews.length > 0 ? (
              <Badge variant="secondary" className="ml-1 px-1.5 tabular-nums">
                {openReviews.length}
              </Badge>
            ) : null}
          </TabsTrigger>
          <TabsTrigger value="recurring">Recurring</TabsTrigger>
          {canReadAssets ? (
            <TabsTrigger value="summary">
              <Sparkles className="mr-1 size-3.5" />
              AI summary
            </TabsTrigger>
          ) : null}
        </TabsList>

        <TabsContent value="tickets" className="flex flex-col gap-3">
          <Toolbar>
            <SearchInput value={search} onChange={setSearch} placeholder="Search subject, ticket, provider, or tag" />
            <FilterSelect
              ariaLabel="Provider"
              value={providerFilter}
              onValueChange={(value) => setProviderFilter(value as TicketingProvider | "")}
              options={[
                { value: "", label: "Any provider" },
                ...TICKETING_PROVIDERS.map((value) => ({ value, label: TICKETING_PROVIDER_LABELS[value] })),
              ]}
            />
            <FilterSelect
              ariaLabel="Classification"
              value={classification}
              onValueChange={(value) => setClassification(value as TicketClassification | "")}
              options={[
                { value: "", label: "Any classification" },
                ...TICKET_CLASSIFICATIONS.map((value) => ({ value, label: TICKET_CLASSIFICATION_LABELS[value] })),
              ]}
            />
          </Toolbar>
          <TableFrame>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Ticket</TableHead>
                  <TableHead>Asset</TableHead>
                  <TableHead className="w-44">Classification</TableHead>
                  <TableHead className="hidden text-right sm:table-cell">Opened</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {tickets.length === 0 ? (
                  <TableMessage colSpan={4}>
                    {overview.tickets.length === 0 ? (
                      overview.sampleAllowed && canWrite ? (
                        <div className="flex flex-col items-center gap-3">
                          <span>No support tickets are stored for this company yet.</span>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            title={`Sample tickets use tags ${overview.fixtureTags.link}, ${overview.fixtureTags.review}, and ${overview.fixtureTags.unknown}.`}
                            disabled={loadingSample}
                            onClick={triggerLoadSample}
                          >
                            {loadingSample ? "Loading…" : "Load sample tickets"}
                          </Button>
                        </div>
                      ) : (
                        "No support tickets are stored for this company yet."
                      )
                    ) : (
                      "No ticket matches these filters."
                    )}
                  </TableMessage>
                ) : (
                  tickets.map((ticket) => {
                    const ticketRef = formatTicketRef(ticket.provider, ticket.external.ticketId);
                    return (
                      <TableRow key={ticket.id}>
                        <TableCell className="whitespace-normal">
                          <div className="flex flex-col gap-0.5">
                            <span className="font-medium">{ticket.external.subject}</span>
                            <span className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                              <Badge variant="outline" className="font-normal">
                                {ticket.providerLabel}
                              </Badge>
                              {ticket.external.url ? (
                                <a
                                  href={ticket.external.url}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="inline-flex items-center gap-1 font-mono hover:underline"
                                >
                                  {ticketRef}
                                  <ExternalLink className="size-3" />
                                </a>
                              ) : (
                                <span className="font-mono">{ticketRef}</span>
                              )}
                              <TicketStatus status={ticket.external.status} />
                              {ticket.itam.origin === "manual" ? <span>Linked by hand</span> : null}
                            </span>
                          </div>
                        </TableCell>
                        <TableCell className="whitespace-normal">
                          {ticket.itam.links.length === 0 ? (
                            <span className="text-sm text-muted-foreground">
                              {ticket.itam.assetTagsSeen.length === 0
                                ? "—"
                                : `Unmatched ${ticket.itam.assetTagsSeen.join(", ")}`}
                            </span>
                          ) : (
                            <div className="flex flex-col gap-1">
                              {ticket.itam.links.map((link) => (
                                <Link
                                  key={link.id}
                                  to="/assets/$assetId"
                                  params={{ assetId: link.assetId }}
                                  className="font-mono text-sm hover:underline"
                                >
                                  {link.assetTag}
                                </Link>
                              ))}
                            </div>
                          )}
                        </TableCell>
                        <TableCell>
                          <ClassifyControl
                            ticketId={ticket.id}
                            classification={ticket.itam.classification}
                            canWrite={canWrite}
                          />
                        </TableCell>
                        <TableCell className="hidden text-right text-muted-foreground sm:table-cell">
                          {formatDate(ticket.external.openedAt)}
                        </TableCell>
                      </TableRow>
                    );
                  })
                )}
              </TableBody>
            </Table>
          </TableFrame>
          {overview.capped ? (
            <p className="text-sm text-muted-foreground">Showing the latest {overview.tickets.length} tickets.</p>
          ) : null}
        </TabsContent>

        <TabsContent value="reviews" className="flex flex-col gap-3">
          <p className="text-sm text-muted-foreground">
            Dismiss and recommend leave the asset in its current status. Archive and retire stay manual.
          </p>
          <TableFrame>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Asset</TableHead>
                  <TableHead className="text-right">Tickets</TableHead>
                  <TableHead>Review</TableHead>
                  <TableHead className="text-right">{canWrite ? "Decide" : ""}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {overview.reviews.length === 0 ? (
                  <TableMessage colSpan={4}>No replacement reviews.</TableMessage>
                ) : (
                  [...openReviews, ...decided].map((review) => (
                    <ReviewRow key={review.id} review={review} canWrite={canWrite} />
                  ))
                )}
              </TableBody>
            </Table>
          </TableFrame>
        </TabsContent>

        <TabsContent value="recurring" className="flex flex-col gap-3">
          <p className="text-sm text-muted-foreground">
            Provisional: three tickets in {RELIABILITY_WINDOW_DAYS} days with the same classification. This does not open a
            review on its own.
          </p>
          <TableFrame>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Asset</TableHead>
                  <TableHead>Pattern</TableHead>
                  <TableHead className="text-right">Qualifying</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {overview.recurringSignals.length === 0 ? (
                  <TableMessage colSpan={3}>No recurring signal under the five-ticket line.</TableMessage>
                ) : (
                  overview.recurringSignals.map((signal) => (
                    <TableRow key={signal.assetId}>
                      <TableCell>
                        <Link to="/assets/$assetId" params={{ assetId: signal.assetId }} className="font-mono hover:underline">
                          {signal.assetTag}
                        </Link>
                      </TableCell>
                      <TableCell>
                        {signal.recurringIncidentCount} {signal.recurringClassification} tickets
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{signal.qualifyingTicketCount}</TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </TableFrame>
        </TabsContent>

        {canReadAssets ? (
          <TabsContent value="summary" className="flex flex-col gap-3">
            <TicketSummaryPanel scope="fleet" initialRunId={initialRunId} />
          </TabsContent>
        ) : null}
      </Tabs>

      <Dialog open={linking} onOpenChange={setLinking}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Link a ticket</DialogTitle>
            <DialogDescription>Attach a support ticket to an asset that already exists in this company.</DialogDescription>
          </DialogHeader>
          <ManualLinkForm connectedProviders={overview.connectedProviders} onDone={() => setLinking(false)} />
        </DialogContent>
      </Dialog>
    </Page>
  );
}

function TicketStatus({ status }: { status: string }) {
  const lower = status.toLowerCase();
  const tone = lower === "open" ? "warn" : lower === "pending" ? "info" : "muted";
  return <ToneBadge tone={tone}>{status}</ToneBadge>;
}

function ManualLinkForm({
  connectedProviders,
  onDone,
}: {
  connectedProviders: ReadonlyArray<{ provider: TicketingProvider; label: string }>;
  onDone: () => void;
}) {
  const linkManual = useAction(api.support.linkManual);
  const [provider, setProvider] = useState<TicketingProvider>(() => defaultTicketingProvider(connectedProviders));
  const [ticketId, setTicketId] = useState("");
  const [subject, setSubject] = useState("");
  const [assetTag, setAssetTag] = useState("");
  const [pending, setPending] = useState(false);

  const connected = connectedProviders.some((item) => item.provider === provider);
  const providerLabel = TICKETING_PROVIDER_LABELS[provider];
  const placeholder = TICKETING_PROVIDER_COPY[provider].ticketPlaceholder;
  const ready = ticketId.trim() && assetTag.trim() && (connected || subject.trim());

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        setPending(true);
        void linkManual({
          provider,
          externalTicketId: ticketId,
          assetTag,
          ...(subject.trim() ? { subject } : {}),
        })
          .then((result) => {
            const ref = formatTicketRef(result.provider, result.externalTicketId);
            toast.success(
              result.linked
                ? `Linked ${ref}: ${result.subject} (${result.status})`
                : `${ref} was already linked`,
            );
            onDone();
          })
          .catch((error: unknown) => toast.error(readConvexError(error, "Ticket was not linked.")))
          .finally(() => setPending(false));
      }}
    >
      <Field>
        <FieldLabel htmlFor="manual-provider">Ticketing provider</FieldLabel>
        <OptionSelect
          id="manual-provider"
          value={provider}
          onValueChange={(value) => setProvider(value as TicketingProvider)}
          options={TICKETING_PROVIDERS.map((value) => ({
            value,
            label: connectedProviders.some((item) => item.provider === value)
              ? `${TICKETING_PROVIDER_LABELS[value]} (connected)`
              : TICKETING_PROVIDER_LABELS[value],
          }))}
        />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="manual-ticket">Ticket number or link</FieldLabel>
          <Input
            id="manual-ticket"
            value={ticketId}
            onChange={(event) => setTicketId(event.target.value)}
            className="font-mono"
            placeholder={placeholder}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="manual-tag">Asset tag</FieldLabel>
          <Input
            id="manual-tag"
            value={assetTag}
            onChange={(event) => setAssetTag(event.target.value.toUpperCase())}
            className="font-mono"
          />
        </Field>
      </div>
      {connected ? (
        <p className="text-sm text-muted-foreground">
          Nidus reads the subject and status from {providerLabel} and refuses a ticket it cannot find.
        </p>
      ) : (
        <Field>
          <FieldLabel htmlFor="manual-subject">Subject</FieldLabel>
          <Input id="manual-subject" value={subject} onChange={(event) => setSubject(event.target.value)} />
          <FieldDescription>
            {providerLabel} is not connected, so Nidus cannot read the ticket. Type its subject.
          </FieldDescription>
        </Field>
      )}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" disabled={pending || !ready}>
          {pending ? (connected ? `Checking ${providerLabel}…` : "Linking…") : "Link ticket"}
        </Button>
      </DialogFooter>
    </form>
  );
}

function ClassifyControl({
  ticketId,
  classification,
  canWrite,
}: {
  ticketId: string;
  classification: TicketClassification;
  canWrite: boolean;
}) {
  const classify = useMutation(api.support.classify);
  if (!canWrite) {
    return <ToneBadge tone="muted">{TICKET_CLASSIFICATION_LABELS[classification]}</ToneBadge>;
  }
  return (
    <Select
      value={classification}
      onValueChange={(next) => {
        void classify({ ticketId: ticketId as never, classification: next as TicketClassification })
          .then(() => toast.success("Classification saved"))
          .catch((error: unknown) => toast.error(readConvexError(error, "Classification was rejected.")));
      }}
    >
      <SelectTrigger
        size="sm"
        aria-label="Issue classification"
        className="h-7 w-auto gap-1.5 border-transparent bg-muted/60 px-2.5 text-xs font-medium text-foreground shadow-none hover:border-border hover:bg-muted focus-visible:border-ring"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          {TICKET_CLASSIFICATIONS.map((value) => (
            <SelectItem key={value} value={value}>
              {TICKET_CLASSIFICATION_LABELS[value]}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}

function ReviewRow({
  review,
  canWrite,
}: {
  review: {
    id: string;
    assetId: string;
    assetTag: string;
    assetName: string;
    status: "open" | "dismissed" | "replacement_recommended";
    qualifyingTicketCount: number;
    recurringIncidentCount: number;
    assetStatus: string;
    assetArchived: boolean;
  };
  canWrite: boolean;
}) {
  const dismiss = useMutation(api.support.dismissReview);
  const recommend = useMutation(api.support.recommendReplacement);
  return (
    <TableRow>
      <TableCell>
        <Link to="/assets/$assetId" params={{ assetId: review.assetId }} className="font-mono hover:underline">
          {review.assetTag}
        </Link>
        <div className="text-xs text-muted-foreground">
          {review.assetName} · {review.assetArchived ? "archived" : review.assetStatus.replace(/_/g, " ")}
        </div>
      </TableCell>
      <TableCell className="text-right tabular-nums">{review.qualifyingTicketCount}</TableCell>
      <TableCell>
        <ToneBadge tone={review.status === "open" ? "bad" : review.status === "replacement_recommended" ? "warn" : "muted"}>
          {RELIABILITY_STATUS_LABELS[review.status]}
        </ToneBadge>
      </TableCell>
      <TableCell className="text-right">
        {canWrite && review.status === "open" ? (
          <div className="flex justify-end gap-1">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                void dismiss({ reviewId: review.id as never })
                  .then(() => toast.success("Review dismissed"))
                  .catch((error: unknown) => toast.error(readConvexError(error, "Review was not dismissed.")));
              }}
            >
              Dismiss
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => {
                void recommend({ reviewId: review.id as never })
                  .then(() => toast.success("Replacement recommended"))
                  .catch((error: unknown) => toast.error(readConvexError(error, "Review was not updated.")));
              }}
            >
              Recommend replacement
            </Button>
          </div>
        ) : null}
      </TableCell>
    </TableRow>
  );
}
