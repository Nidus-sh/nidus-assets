import { api } from "@itam/convex/api";
import { useMyAccess } from "~/components/access-gate";
import type { Id } from "@itam/convex/dataModel";
import { readConvexError } from "@itam/shared";
import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { ArrowBigUp, Check } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { FeatureStatusBadge, voteLabel, type FeatureRequestStatus } from "~/components/feature-request-status";
import { BlockSkeleton, PageSkeleton } from "~/components/loading";
import { Page, PageHeader, formatWhen } from "~/components/page-kit";
import { SettingsActions, SettingsSection } from "~/components/settings-section";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "~/components/ui/empty";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";

export const Route = createFileRoute("/_app/admin/feature-requests")({
  head: () => ({ meta: [{ title: "Feature requests · Nidus" }] }),
  component: FeatureRequestsPage,
});

function useDebounced<T>(value: T, delayMs: number) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

type Row = {
  id: Id<"featureRequests">;
  title: string;
  status: FeatureRequestStatus;
  voteCount: number;
  operatorNote: string | null;
  votedByUs: boolean;
  ourNote: string | null;
  createdByUs: boolean;
  updatedAt: number;
};

function FeatureRequestsPage() {
  const access = useMyAccess();
  if (access === undefined) {
    return (
      <Page narrow>
        <PageSkeleton variant="settings" label="Loading feature requests…" />
      </Page>
    );
  }
  if (!access?.company || !access.permissions.includes("admin.access")) {
    return (
      <Alert>
        <AlertTitle>Administration is closed</AlertTitle>
        <AlertDescription>Feature requests require the Admin role.</AlertDescription>
      </Alert>
    );
  }
  return (
    <Page narrow>
      <PageHeader
        title="Feature requests"
        description="Tell the Nidus team what you need. When another company already asked for the same thing, your request counts as a vote on theirs."
      />
      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <RequestForm />
        <RequestLists />
      </div>
    </Page>
  );
}

function RequestForm() {
  const [title, setTitle] = useState("");
  const [details, setDetails] = useState("");
  const [pending, setPending] = useState(false);
  const submit = useMutation(api.featureRequests.submit);
  const searchTitle = useDebounced(title.trim(), 300);
  const searchDetails = useDebounced(details.trim(), 600);
  const similar = useQuery(
    api.featureRequests.findSimilar,
    searchTitle.length >= 4 ? { title: searchTitle, description: searchDetails } : "skip",
  );
  const merging = similar?.find((row) => row.willMerge) ?? null;

  async function send(upvoteId?: Id<"featureRequests">) {
    setPending(true);
    try {
      const result = await submit({ title, description: details, ...(upvoteId ? { upvoteId } : {}) });
      if (result.outcome === "created") {
        toast.success("Request sent to the Nidus team.");
      } else if (result.outcome === "upvoted") {
        toast.success(`Added your vote to “${result.title}”.`);
      } else {
        toast.info(`Your company already voted for “${result.title}”. Your details were kept.`);
      }
      setTitle("");
      setDetails("");
    } catch (caught) {
      toast.error(readConvexError(caught, "Request could not be sent."));
    } finally {
      setPending(false);
    }
  }

  return (
    <SettingsSection
      card
      title="Ask for a feature"
      description="The title may be shown to other companies so they can vote for it. Your details go only to the Nidus team."
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="feature-title">What should Nidus do?</FieldLabel>
            <Input
              id="feature-title"
              placeholder="Export the asset list to CSV"
              maxLength={120}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              required
            />
            <FieldDescription>One short line. Leave out names and internal details.</FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor="feature-details">Details (optional)</FieldLabel>
            <Textarea
              id="feature-details"
              rows={4}
              maxLength={2000}
              placeholder="Why you need it, how you work around it today, how often it comes up."
              value={details}
              onChange={(event) => setDetails(event.target.value)}
            />
          </Field>
        </FieldGroup>

        {similar && similar.length > 0 ? (
          <div className="flex flex-col gap-2 rounded-md border bg-muted/40 p-3">
            <p className="text-sm font-medium">Already asked for</p>
            <ul className="flex flex-col gap-2">
              {similar.map((row) => (
                <li key={row.id} className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="min-w-0 flex-1">
                    {row.title}
                    <span className="ml-2 text-xs text-muted-foreground">{voteLabel(row.voteCount)}</span>
                  </span>
                  <FeatureStatusBadge status={row.status} />
                  {row.votedByUs ? (
                    <span className="flex items-center gap-1 text-xs text-muted-foreground">
                      <Check className="size-3.5" /> Voted
                    </span>
                  ) : row.status === "open" || row.status === "planned" || row.status === "in_progress" ? (
                    <Button type="button" size="sm" variant="outline" disabled={pending || title.trim().length < 4} onClick={() => void send(row.id)}>
                      <ArrowBigUp />
                      Upvote this instead
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        <SettingsActions>
          <Button type="submit" disabled={pending || title.trim().length < 4}>
            {pending ? "Sending…" : merging ? "Send as a vote" : "Send request"}
          </Button>
          {merging ? (
            <p className="text-xs text-muted-foreground">
              This matches “{merging.title}”, so it will be added as your company's vote with your details.
            </p>
          ) : null}
        </SettingsActions>
      </form>
    </SettingsSection>
  );
}

function RequestLists() {
  const lists = useQuery(api.featureRequests.listForCompany, {});
  const upvote = useMutation(api.featureRequests.upvote);
  const removeVote = useMutation(api.featureRequests.removeVote);

  if (lists === undefined) {
    return <BlockSkeleton lines={5} label="Loading feature requests…" className="bg-card" />;
  }

  function row(item: Row) {
    return (
      <div key={item.id} className="flex flex-col gap-1.5 px-5 py-3.5">
        <div className="flex flex-wrap items-start gap-2">
          <p className="min-w-0 flex-1 text-sm font-medium">{item.title}</p>
          <FeatureStatusBadge status={item.status} />
        </div>
        {item.operatorNote ? (
          <p className="rounded-md bg-muted/60 px-2 py-1 text-sm">
            <span className="font-medium">Nidus team: </span>
            {item.operatorNote}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <span>{voteLabel(item.voteCount)}</span>
          <span>{item.createdByUs ? "Asked by your company" : item.votedByUs ? "Your company voted" : null}</span>
          <span>Updated {formatWhen(item.updatedAt)}</span>
          <span className="ml-auto flex gap-1">
            {item.votedByUs ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-7"
                onClick={() => {
                  void removeVote({ requestId: item.id })
                    .then(() => toast.success("Vote removed."))
                    .catch((caught: unknown) => toast.error(readConvexError(caught, "Could not remove the vote.")));
                }}
              >
                Remove vote
              </Button>
            ) : (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7"
                onClick={() => {
                  void upvote({ requestId: item.id })
                    .then(() => toast.success("Vote added."))
                    .catch((caught: unknown) => toast.error(readConvexError(caught, "Could not vote.")));
                }}
              >
                <ArrowBigUp />
                Upvote
              </Button>
            )}
          </span>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      {lists.ours.length === 0 ? (
        <SettingsSection title="Your company's requests">
          <Empty>
            <EmptyHeader>
              <EmptyTitle>No requests yet</EmptyTitle>
              <EmptyDescription>Requests you send or upvote show up here with their status.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        </SettingsSection>
      ) : (
        <SettingsSection flush title="Your company's requests">
          {lists.ours.map(row)}
        </SettingsSection>
      )}
      {lists.popular.length > 0 ? (
        <SettingsSection flush title="Popular with other companies">
          {lists.popular.map(row)}
        </SettingsSection>
      ) : null}
    </div>
  );
}
