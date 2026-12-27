import { RecordFields } from "~/components/record-fields";
import { api } from "@itam/convex/api";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "convex/react";
import { Package, ShoppingCart } from "lucide-react";
import { useEffect, useState } from "react";
import { useMyAccess } from "~/components/access-gate";
import { KitCheckout } from "~/components/kits";
import { PageSkeleton } from "~/components/loading";
import { Initials } from "~/components/initials";
import { DetailList, Page, PageHeader, Section, StatGrid, StatTile } from "~/components/page-kit";
import { IssuedStock, LIFECYCLE_LABELS, LifecycleActions, PersonAssets, lifecycleTone } from "~/components/person-assets";
import { CheckoutDialog, PersonReceipts } from "~/components/receipts";
import { ToneBadge } from "~/components/status-badges";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { useFeature } from "~/lib/features";

export const Route = createFileRoute("/_app/people/$userId")({
  component: PersonPage,
});

function PersonPage() {
  const { userId } = Route.useParams();
  const access = useMyAccess();
  const receiptsOn = useFeature("receipts");
  const profile = useQuery(api.people.get, { userId: userId as never });
  const [userSelectedTab, setUserSelectedTab] = useState<"profile" | "assets" | null>(null);
  const [checkingOut, setCheckingOut] = useState(false);
  const [issuingKit, setIssuingKit] = useState(false);

  useEffect(() => {
    setUserSelectedTab(null);
  }, [userId]);

  if (profile === undefined) {
    return <PageSkeleton variant="detail" label="Loading person…" />;
  }
  const { person } = profile;
  const holding = profile.currentAssets.length;
  const unsigned = profile.currentAssets.filter((row) => !row.handoffComplete).length;
  const toReturn = profile.currentAssets.filter((row) => row.returnRequestedAt).length;
  const permissions = access?.permissions ?? [];
  const canCheckout =
    Boolean(receiptsOn) && permissions.some((permission) => permission === "assets.assign" || permission === "inventory.write");
  const activeTab = userSelectedTab ?? (holding > 0 ? "assets" : "profile");
  const target = { userId: person.id };

  return (
    <Page>
      <PageHeader
        breadcrumbs={[
          <Link key="people" to="/people" className="hover:text-foreground hover:underline">
            People
          </Link>,
          person.displayName,
        ]}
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
        actions={
          <>
            {canCheckout ? (
              <>
                <Button type="button" onClick={() => setCheckingOut(true)}>
                  <ShoppingCart />
                  Check out
                </Button>
                <Button type="button" variant="outline" onClick={() => setIssuingKit(true)}>
                  <Package />
                  Check out kit
                </Button>
              </>
            ) : null}
            <LifecycleActions userId={userId} lifecycle={person.lifecycle} />
          </>
        }
      />
      <StatGrid>
        <StatTile label="Holding" value={holding} hint="Assets assigned now" />
        <StatTile label="Unsigned" value={unsigned} tone={unsigned > 0 ? "warn" : undefined} hint="Handoffs not signed" />
        <StatTile label="To return" value={toReturn} tone={toReturn > 0 ? "bad" : undefined} hint="Flagged by offboarding" />
        <StatTile label="All time" value={profile.history.length} hint="Assignments" />
      </StatGrid>
      <Tabs value={activeTab} onValueChange={(value) => setUserSelectedTab(value as "profile" | "assets")} className="gap-4">
        <TabsList>
          <TabsTrigger value="profile">Profile</TabsTrigger>
          <TabsTrigger value="assets">
            Assets
            {holding > 0 ? (
              <Badge variant="secondary" className="ml-1 px-1.5 tabular-nums">
                {holding}
              </Badge>
            ) : null}
          </TabsTrigger>
        </TabsList>
        <TabsContent value="profile" className="flex flex-col gap-6">
          <Section title="Profile">
            <DetailList
              items={[
                ["Name", person.displayName],
                ["Email", person.email ?? person.userPrincipalName],
                ["Job title", person.jobTitle],
                ["Department", person.department],
                ["Lifecycle", LIFECYCLE_LABELS[person.lifecycle]],
                ["Account", person.accountEnabled ? "Enabled" : "Disabled"],
              ]}
            />
          </Section>
          <RecordFields key={userId} kind="users" id={userId} />
        </TabsContent>
        <TabsContent value="assets" className="flex flex-col gap-6">
          <PersonAssets
            current={profile.currentAssets}
            scheduled={profile.scheduledCheckouts}
            history={profile.history}
          />
          <IssuedStock rows={profile.stockIssued} />
          <PersonReceipts userId={person.id} showCheckoutActions={false} />
        </TabsContent>
      </Tabs>
      {checkingOut ? <CheckoutDialog target={target} onClose={() => setCheckingOut(false)} /> : null}
      {issuingKit ? <KitCheckout target={target} close={() => setIssuingKit(false)} /> : null}
    </Page>
  );
}
