import { RecordFields } from "~/components/record-fields";
import { api } from "@itam/convex/api";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "convex/react";
import { ChevronRight } from "lucide-react";
import { PageSkeleton } from "~/components/loading";
import { Initials } from "~/components/initials";
import { Page, PageHeader, StatGrid, StatTile } from "~/components/page-kit";
import { IssuedStock, LIFECYCLE_LABELS, LifecycleActions, PersonAssets, lifecycleTone } from "~/components/person-assets";
import { PersonReceipts } from "~/components/receipts";
import { ToneBadge } from "~/components/status-badges";

export const Route = createFileRoute("/_app/people/$userId")({
  component: PersonPage,
});

function PersonPage() {
  const { userId } = Route.useParams();
  const profile = useQuery(api.people.get, { userId: userId as never });

  if (profile === undefined) {
    return <PageSkeleton variant="detail" label="Loading person…" />;
  }
  const { person } = profile;
  const unsigned = profile.currentAssets.filter((row) => !row.handoffComplete).length;
  const toReturn = profile.currentAssets.filter((row) => row.returnRequestedAt).length;

  return (
    <Page>
      <PageHeader
        eyebrow={
          <span className="flex items-center gap-1">
            <Link to="/people" className="hover:text-foreground hover:underline">
              People
            </Link>
            <ChevronRight className="size-3" />
          </span>
        }
        title={
          <span className="flex items-center gap-3">
            <Initials name={person.displayName} className="size-10 text-sm" />
            {person.displayName}
          </span>
        }
        description={
          <span className="mt-1 flex flex-wrap items-center gap-2">
            <ToneBadge tone={lifecycleTone(person.lifecycle)}>{LIFECYCLE_LABELS[person.lifecycle]}</ToneBadge>
            <span>{[person.jobTitle, person.department].filter(Boolean).join(" · ") || "No title"}</span>
            <span className="break-all">{person.email ?? person.userPrincipalName ?? "No email"}</span>
          </span>
        }
        actions={<LifecycleActions userId={userId} lifecycle={person.lifecycle} />}
      />
      <StatGrid>
        <StatTile label="Holding" value={profile.currentAssets.length} hint="Assets assigned now" />
        <StatTile label="Unsigned" value={unsigned} tone={unsigned > 0 ? "warn" : undefined} hint="Handoffs not signed" />
        <StatTile label="To return" value={toReturn} tone={toReturn > 0 ? "bad" : undefined} hint="Flagged by offboarding" />
        <StatTile label="All time" value={profile.history.length} hint="Assignments" />
      </StatGrid>
      <PersonAssets current={profile.currentAssets} history={profile.history} />
      <IssuedStock rows={profile.stockIssued} />
      <PersonReceipts userId={person.id} />
      <RecordFields key={userId} kind="users" id={userId} />
    </Page>
  );
}
