import { api } from "@itam/convex/api";
import { Switch, Text } from "@expo/ui";
import { type Href, Stack, useRouter } from "expo-router";
import { useState } from "react";
import { BillingBanner, WideBillingBanner } from "~/components/billing-banner";
import { HeaderAccountButton, HeaderScanButton } from "~/components/header";
import { ActionRow, FormScreen, InfoRow, Loading, NavRow, Note, Section, SectionFooter } from "~/components/ui";
import { useLive, useMutation } from "~/lib/data";
import { formatDay, formatMoney, relativeTime, whole } from "~/lib/format";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";
import { useTheme } from "~/lib/theme";
import { useTrips } from "~/lib/trips";
import { isTicketingProvider } from "~/lib/ticketing";
import { useWide } from "~/lib/wide";
import { DashboardCard, DashboardRow, KpiTile, WideDashboard } from "~/components/wide-home";
import { RECENT_ICONS, recentHref, useRecents } from "~/lib/recents";

/** Signed-in landing screen: what needs you, your equipment, and company numbers. */
export default function HomeScreen() {
  const session = useSession();
  const { can, has, access } = session;
  const theme = useTheme();
  const router = useRouter();
  const trips = useTrips();
  const allowed = access?.status === "allowed";
  const [customizingCards, setCustomizingCards] = useState(false);

  const board = useLive(api.reporting.dashboard, allowed ? {} : "skip");
  const acks = useLive(api.custody.pendingAcknowledgments, allowed && can("acknowledgments.respond") ? {} : "skip");
  const mine = useLive(api.custody.myAssignments, allowed ? {} : "skip");
  const tasks = useLive(api.projects.myTasks, allowed && has("projects") && has("projectTasks") ? {} : "skip");
  const waiting = useLive(api.approvals.waiting, allowed && has("approvals") ? {} : "skip");
  const overBudget = useLive(api.projects.overBudget, allowed && has("projects") && can("projects.read") ? {} : "skip");
  const onboarding = useLive(api.onboarding.checklist, allowed && can("admin.access") ? {} : "skip");
  const askStatus = useLive(
    api.askData.status,
    allowed && (can("assets.read") || can("inventory.read") || can("projects.read")) ? {} : "skip",
  );
  const dismissOnboarding = useMutation(api.onboarding.dismiss);
  const saveDashboardLayout = useMutation(api.reporting.setDashboardLayout);

  const kpis = board.data?.assetKpis;
  const financial = board.data?.financial;
  const reliability = board.data?.reliability;
  const availableCards = (board.data?.cards ?? []).filter((card) => card.available);
  const todo = (board.data?.tasks ?? []).filter((task) => task.count > 0);
  const upcomingHandoffs = board.data?.upcomingHandoffs?.items ?? [];
  const unread = board.data?.alertSummary?.unread ?? 0;
  const openIntegrations = (board.data?.integrations ?? []).filter((item) => item.enabled && item.configured);

  const onboardingRows: { key: "location" | "category" | "asset" | "teammate"; title: string; href: Href }[] = [
    { key: "location", title: "Add your first location", href: routes.locations },
    { key: "category", title: "Set up categories from a template", href: routes.categoryTemplates },
    { key: "asset", title: "Add an asset", href: routes.newAsset() },
    { key: "teammate", title: "Invite a teammate", href: routes.adminPage("users") },
  ];

  function toggleCard(cardKey: string, visible: boolean) {
    const currentHidden = new Set((board.data?.cards ?? []).filter((c) => c.hidden).map((c) => c.key));
    if (visible) currentHidden.delete(cardKey as never);
    else currentHidden.add(cardKey as never);
    void saveDashboardLayout({ hiddenCardKeys: [...currentHidden] }).catch(() => undefined);
  }
  const integrationHref = (provider: string) =>
    isTicketingProvider(provider)
      ? can("support.read")
        ? routes.support
        : null
      : can("discovery.read")
        ? routes.discovery()
        : null;
  const taskHref = (key: string) =>
    key === "discovery" ? routes.discovery() : key === "discrepancies" ? routes.inventoryActivity : key === "reviews" ? routes.support : null;

  const wide = useWide();
  const sidebarShown = wide?.sidebarPinned ?? false;
  const recents = useRecents();
  const locationScoped = Boolean(access && "locationScope" in access && access.locationScope);
  const showReports = can("reports.read") && !locationScoped;
  const showExports = has("exports") && !locationScoped && (can("assets.read") || can("inventory.read") || can("support.read"));
  const showImports = has("imports") && (can("assets.write") || can("inventory.write"));

  return (
    <>
      <Stack.Screen
        options={{
          title: access?.company?.brandName ?? "Nidus",
          headerBackVisible: false,
          // With the wide layout's sidebar showing, the account and Scan buttons live there.
          headerLeft: sidebarShown ? undefined : () => <HeaderAccountButton />,
          headerRight: sidebarShown ? undefined : () => <HeaderScanButton />,
        }}
      />
      {wide ? (
        allowed && board.status === "loading" ? (
          <Loading />
        ) : (
        <WideDashboard
          kpis={
            kpis ? (
              <>
                <KpiTile title="Active" value={whole(kpis.active)} icon="assets" tint={theme.highlight} onPress={() => router.navigate({ pathname: "/assets", params: { status: "" } })} />
                <KpiTile title="Assigned" value={whole(kpis.assigned)} icon="personCheck" tint={theme.highlight} onPress={() => router.navigate({ pathname: "/assets", params: { status: "assigned" } })} />
                <KpiTile title="In stock" value={whole(kpis.inStock)} icon="boxFill" tint={theme.highlight} onPress={() => router.navigate({ pathname: "/assets", params: { status: "in_stock" } })} />
                <KpiTile
                  title="Missing from source"
                  value={whole(kpis.sourceAbsent)}
                  icon="help"
                  tint={kpis.sourceAbsent > 0 ? theme.warning : theme.highlight}
                  onPress={() => (can("discovery.read") ? router.push(routes.discovery("absent")) : router.navigate("/assets"))}
                />
              </>
            ) : undefined
          }
        >
          <WideBillingBanner />
          {session.accessError ? (
            <DashboardCard title="Access" icon="warning" tint={theme.warning}>
              <DashboardRow title={session.accessError} />
            </DashboardCard>
          ) : null}
          {access && !allowed ? (
            <DashboardCard title={access.status === "pending" ? "Checking your access" : "No access yet"} icon="lock">
              <DashboardRow title="Ask your Nidus administrator to give you a role." />
            </DashboardCard>
          ) : null}
          {onboarding.data ? (
            <DashboardCard title="Getting started" icon="checklist">
              {onboardingRows.map((step) => {
                const done = onboarding.data?.steps.find((s) => s.key === step.key)?.done ?? false;
                return (
                  <DashboardRow
                    key={step.key}
                    icon={done ? "checkCircle" : "checkCircleOutline"}
                    title={step.title}
                    value={done ? "Done" : "Open"}
                    onPress={() => router.push(step.href)}
                  />
                );
              })}
              <DashboardRow
                title="Dismiss checklist"
                icon="close"
                onPress={() => void dismissOnboarding({}).catch(() => undefined)}
              />
            </DashboardCard>
          ) : null}
          {acks.data && acks.data.acknowledgments.length > 0 ? (
            <DashboardCard title="Waiting for your signature" icon="signature" count={acks.data.acknowledgments.length}>
              {acks.data.acknowledgments.map((ack) => (
                <DashboardRow
                  key={ack.acknowledgmentId}
                  icon="signature"
                  title={ack.name}
                  subtitle={`${ack.assetTag} · requested ${relativeTime(ack.requestedAt)}`}
                  onPress={() => router.push({ pathname: "/acknowledge/[id]", params: { id: ack.acknowledgmentId, name: ack.name, tag: ack.assetTag } })}
                />
              ))}
            </DashboardCard>
          ) : null}
          {todo.length > 0 ? (
            <DashboardCard title="To do" icon="checklist">
              {todo.map((task) => {
                const href = taskHref(task.key);
                return <DashboardRow key={task.key} title={task.title} value={whole(task.count)} onPress={href ? () => router.push(href) : undefined} />;
              })}
            </DashboardCard>
          ) : null}
          {upcomingHandoffs.length > 0 ? (
            <DashboardCard title="Upcoming handoffs" icon="calendar" count={board.data?.upcomingHandoffs?.total ?? upcomingHandoffs.length}>
              {upcomingHandoffs.slice(0, 8).map((item) => (
                <DashboardRow
                  key={item.id}
                  icon="calendar"
                  title={item.assetName}
                  subtitle={`${item.assetTag} · for ${item.assigneeName}`}
                  value={formatDay(item.startDay)}
                  onPress={() => router.push(routes.asset(item.assetId))}
                />
              ))}
            </DashboardCard>
          ) : null}
          {tasks.data && tasks.data.tasks.length > 0 ? (
            <DashboardCard title="My tasks" icon="checkCircleOutline" count={tasks.data.tasks.length}>
              {tasks.data.tasks.slice(0, 8).map((task) => (
                <DashboardRow
                  key={task.id}
                  title={task.title}
                  subtitle={[task.projectName, task.dueDay].filter(Boolean).join(" · ")}
                  onPress={() => router.push(routes.project(task.projectId))}
                />
              ))}
            </DashboardCard>
          ) : null}
          {waiting.data && waiting.data.count > 0 ? (
            <DashboardCard title="Waiting for your approval" icon="checklist" count={waiting.data.count}>
              <DashboardRow
                title="Review submitted trips, time, and requests"
                value={`${whole(waiting.data.count)}${waiting.data.count >= 100 ? "+" : ""}`}
                onPress={() => router.push(routes.approvals)}
              />
            </DashboardCard>
          ) : null}
          {overBudget.data && overBudget.data.projects.length > 0 ? (
            <DashboardCard title="Projects over budget" icon="warning" tint={theme.warning} count={overBudget.data.projects.length}>
              {overBudget.data.projects.slice(0, 8).map((project) => (
                <DashboardRow
                  key={project.id}
                  title={project.name}
                  value={`${formatMoney(project.spentMinor, project.currency)} of ${formatMoney(project.budgetMinor, project.currency)}`}
                  onPress={() => router.push(routes.project(project.id))}
                />
              ))}
            </DashboardCard>
          ) : null}
          {financial && (financial.currencies.length > 0 || financial.warrantyExpiring30 > 0) ? (
            <DashboardCard title="Book value & warranty" icon="money">
              {financial.currencies.map((bucket) => (
                <DashboardRow
                  key={bucket.currency}
                  title={`Book value (${bucket.currency})`}
                  subtitle={`${whole(bucket.assetCount)} owned · cost ${formatMoney(bucket.costMinor, bucket.currency)}`}
                  value={formatMoney(bucket.bookValueMinor, bucket.currency)}
                  onPress={showReports ? () => router.push(routes.reports) : undefined}
                />
              ))}
              {financial.warrantyExpiring30 > 0 ? (
                <DashboardRow
                  title="Warranties expiring in 30 days"
                  value={whole(financial.warrantyExpiring30)}
                  onPress={showReports ? () => router.push(routes.reports) : undefined}
                />
              ) : null}
            </DashboardCard>
          ) : null}
          {reliability && (reliability.openReviews > 0 || reliability.replacementRecommended > 0) ? (
            <DashboardCard title="Reliability" icon="support">
              <DashboardRow
                title="Open 5-in-90 reviews"
                value={whole(reliability.openReviews)}
                onPress={can("support.read") ? () => router.push(routes.support) : undefined}
              />
              {reliability.replacementRecommended > 0 ? (
                <DashboardRow
                  title="Replacement recommended"
                  value={whole(reliability.replacementRecommended)}
                  onPress={can("support.read") ? () => router.push(routes.support) : undefined}
                />
              ) : null}
            </DashboardCard>
          ) : null}
          {mine.data && mine.data.assignments.length > 0 ? (
            <DashboardCard title="Assigned to you" icon="personSquare" count={mine.data.assignments.length}>
              {mine.data.assignments.slice(0, 8).map((item) => (
                <DashboardRow key={item.assetId} title={item.name} subtitle={item.assetTag} monospacedSubtitle onPress={() => router.push(routes.asset(item.assetId))} />
              ))}
            </DashboardCard>
          ) : null}
          {recents.viewed.length > 0 ? (
            <DashboardCard title="Recently viewed" icon="history">
              {recents.viewed.slice(0, 6).map((item) => (
                <DashboardRow
                  key={`${item.kind}-${item.id}`}
                  title={item.title}
                  subtitle={item.subtitle}
                  monospacedSubtitle
                  icon={RECENT_ICONS[item.kind]}
                  onPress={() => router.push(recentHref(item))}
                />
              ))}
            </DashboardCard>
          ) : null}
          {openIntegrations.length > 0 ? (
            <DashboardCard title="Integrations" icon="puzzle">
              {openIntegrations.map((item) => {
                const href = integrationHref(item.provider);
                return (
                  <DashboardRow
                    key={item.provider}
                    title={item.label}
                    subtitle={item.lastStatus === "failed" ? item.lastError : undefined}
                    value={item.lastStatus == null ? "No run yet" : item.lastStatus === "succeeded" ? "Synced" : item.lastStatus.charAt(0).toUpperCase() + item.lastStatus.slice(1)}
                    onPress={href ? () => router.push(href) : undefined}
                  />
                );
              })}
            </DashboardCard>
          ) : null}
          <DashboardCard title="Quick actions" icon="bolt">
            <DashboardRow title="My equipment" icon="personSquare" onPress={() => router.push(routes.myEquipment)} />
            {askStatus.data?.enabled ? (
              <DashboardRow title="Ask GUS" icon="sparkles" onPress={() => router.push(routes.ask)} />
            ) : null}
            <DashboardRow title="Scan a label" icon="scan" onPress={() => router.push(routes.scan)} />
            {has("approvals") ? (
              <DashboardRow title="Approvals" icon="checkCircleOutline" value={waiting.data && waiting.data.count > 0 ? whole(waiting.data.count) : undefined} onPress={() => router.push(routes.approvals)} />
            ) : null}
            {has("loaners") && can("assets.write") ? (
              <DashboardRow title="Loaner desk" icon="hand" onPress={() => router.push(routes.loanerDesk())} />
            ) : null}
            {can("notifications.read") ? (
              <DashboardRow title="Inbox" icon="inbox" value={unread > 0 ? whole(unread) : undefined} onPress={() => router.push(routes.inbox)} />
            ) : null}
            {can("inventory.write") || can("assets.write") ? (
              <DashboardRow title="Count stock" icon="number" onPress={() => router.push(routes.counts)} />
            ) : null}
            {can("assets.read") ? (
              <DashboardRow title="Self-Audits" icon="verified" onPress={() => router.push(routes.audits)} />
            ) : null}
            {can("assets.read") || can("discovery.read") ? (
              <DashboardRow title="AI Governance" icon="shield" onPress={() => router.push(routes.aiGovernance)} />
            ) : null}
            {can("discovery.read") ? (
              <DashboardRow title="Review discovered devices" icon="discovery" onPress={() => router.push(routes.discovery())} />
            ) : null}
            {availableCards.length > 0 ? (
              <DashboardRow
                title={customizingCards ? "Done customizing dashboard" : "Customize dashboard cards"}
                icon="tune"
                onPress={() => setCustomizingCards((v) => !v)}
              />
            ) : null}
          </DashboardCard>
          {customizingCards && availableCards.length > 0 ? (
            <DashboardCard title="Dashboard cards" icon="tune">
              {availableCards.map((card) => (
                <DashboardRow
                  key={card.key}
                  icon={card.hidden ? "eyeOff" : "eye"}
                  title={card.label}
                  value={card.hidden ? "Hidden" : "Shown"}
                  onPress={() => toggleCard(card.key, card.hidden)}
                />
              ))}
            </DashboardCard>
          ) : null}
        </WideDashboard>
        )
      ) : (
      <FormScreen>
        <BillingBanner />
        {session.accessError ? (
          <Section>
            <NavRow icon="warning" iconColor={theme.warning} title={session.accessError} />
          </Section>
        ) : null}

        {access && !allowed ? (
          <Section title={access.status === "pending" ? "Checking your access" : "No access yet"}>
            <NavRow icon="lock" title="Ask your Nidus administrator to give you a role." />
          </Section>
        ) : null}

        {board.status === "error" ? (
          <Section>
            <SectionFooter>
              <Note tone="danger">{`Some of your dashboard did not load. ${board.error}`}</Note>
            </SectionFooter>
          </Section>
        ) : null}

        {onboarding.data ? (
          <Section title="Getting started">
            {onboardingRows.map((step) => {
              const done = onboarding.data?.steps.find((s) => s.key === step.key)?.done ?? false;
              return (
                <NavRow
                  key={step.key}
                  icon={done ? "checkCircle" : "checkCircleOutline"}
                  title={step.title}
                  value={done ? "Done" : undefined}
                  onPress={() => router.push(step.href)}
                />
              );
            })}
            <ActionRow label="Dismiss checklist" onPress={() => void dismissOnboarding({}).catch(() => undefined)} />
          </Section>
        ) : null}

        {acks.data && acks.data.acknowledgments.length > 0 ? (
          <Section title="Waiting for your signature">
            {acks.data.acknowledgments.map((ack) => (
              <NavRow
                key={ack.acknowledgmentId}
                icon="signature"
                title={ack.name}
                subtitle={`${ack.assetTag} · requested ${relativeTime(ack.requestedAt)}`}
                onPress={() => router.push({ pathname: "/acknowledge/[id]", params: { id: ack.acknowledgmentId, name: ack.name, tag: ack.assetTag } })}
              />
            ))}
          </Section>
        ) : null}

        {kpis ? (
          <Section title="Assets">
            <NavRow icon="assets" iconColor={theme.highlight} title="Active" value={whole(kpis.active)} onPress={() => router.navigate({ pathname: "/assets", params: { status: "" } })} />
            <NavRow icon="person" iconColor={theme.highlight} title="Assigned" value={whole(kpis.assigned)} onPress={() => router.navigate({ pathname: "/assets", params: { status: "assigned" } })} />
            <NavRow icon="inventory" iconColor={theme.highlight} title="In stock" value={whole(kpis.inStock)} onPress={() => router.navigate({ pathname: "/assets", params: { status: "in_stock" } })} />
            <NavRow
              icon="help"
              iconColor={kpis.sourceAbsent > 0 ? theme.warning : theme.highlight}
              title="Missing from source"
              value={whole(kpis.sourceAbsent)}
              onPress={() => (can("discovery.read") ? router.push(routes.discovery("absent")) : router.navigate("/assets"))}
            />
          </Section>
        ) : null}

        {todo.length > 0 ? (
          <Section title="To do">
            {todo.map((task) => {
              const href = taskHref(task.key);
              return (
                <NavRow key={task.key} title={task.title} value={whole(task.count)} onPress={href ? () => router.push(href) : undefined} />
              );
            })}
          </Section>
        ) : null}

        {upcomingHandoffs.length > 0 ? (
          <Section title="Upcoming handoffs">
            {upcomingHandoffs.slice(0, 8).map((item) => (
              <NavRow
                key={item.id}
                icon="calendar"
                title={item.assetName}
                subtitle={`${item.assetTag} · for ${item.assigneeName}`}
                value={formatDay(item.startDay)}
                onPress={() => router.push(routes.asset(item.assetId))}
              />
            ))}
          </Section>
        ) : null}

        {tasks.data && tasks.data.tasks.length > 0 ? (
          <Section title="My tasks">
            {tasks.data.tasks.slice(0, 8).map((task) => (
              <NavRow
                key={task.id}
                icon="task"
                title={task.title}
                subtitle={[task.projectName, task.dueDay].filter(Boolean).join(" · ")}
                onPress={() => router.push(routes.project(task.projectId))}
              />
            ))}
          </Section>
        ) : null}

        {waiting.data && waiting.data.count > 0 ? (
          <Section title="Waiting for your approval">
            <NavRow
              icon="checkCircleOutline"
              title="Review submitted trips, time, and requests"
              value={`${whole(waiting.data.count)}${waiting.data.count >= 100 ? "+" : ""}`}
              onPress={() => router.push(routes.approvals)}
            />
          </Section>
        ) : null}

        {overBudget.data && overBudget.data.projects.length > 0 ? (
          <Section title="Projects over budget">
            {overBudget.data.projects.slice(0, 8).map((project) => (
              <NavRow
                key={project.id}
                title={project.name}
                value={`${formatMoney(project.spentMinor, project.currency)} of ${formatMoney(project.budgetMinor, project.currency)}`}
                onPress={() => router.push(routes.project(project.id))}
              />
            ))}
          </Section>
        ) : null}

        {financial && (financial.currencies.length > 0 || financial.warrantyExpiring30 > 0) ? (
          <Section title="Book value & warranty">
            {financial.currencies.map((bucket) => (
              <InfoRow
                key={bucket.currency}
                label={`Book value (${bucket.currency})`}
                value={formatMoney(bucket.bookValueMinor, bucket.currency)}
              />
            ))}
            {financial.warrantyExpiring30 > 0 ? (
              <NavRow
                icon="clock"
                title="Warranties expiring in 30 days"
                value={whole(financial.warrantyExpiring30)}
                onPress={showReports ? () => router.push(routes.reports) : undefined}
              />
            ) : null}
          </Section>
        ) : null}

        {reliability && (reliability.openReviews > 0 || reliability.replacementRecommended > 0) ? (
          <Section title="Reliability">
            <NavRow
              icon="support"
              title="Open 5-in-90 reviews"
              value={whole(reliability.openReviews)}
              onPress={can("support.read") ? () => router.push(routes.support) : undefined}
            />
            {reliability.replacementRecommended > 0 ? (
              <NavRow
                icon="warning"
                title="Replacement recommended"
                value={whole(reliability.replacementRecommended)}
                onPress={can("support.read") ? () => router.push(routes.support) : undefined}
              />
            ) : null}
          </Section>
        ) : null}

        {openIntegrations.length > 0 ? (
          <Section title="Integrations">
            {openIntegrations.map((item) => {
              const href = integrationHref(item.provider);
              return (
                <NavRow
                  key={item.provider}
                  title={item.label}
                  subtitle={item.lastStatus === "failed" ? (item.lastError ?? undefined) : undefined}
                  value={item.lastStatus == null ? "No run yet" : item.lastStatus === "succeeded" ? "Synced" : item.lastStatus.charAt(0).toUpperCase() + item.lastStatus.slice(1)}
                  onPress={href ? () => router.push(href) : undefined}
                />
              );
            })}
          </Section>
        ) : null}

        {mine.data && mine.data.assignments.length > 0 ? (
          <Section title="Assigned to you">
            {mine.data.assignments.map((item) => (
              <NavRow key={item.assetId} icon="assets" title={item.name} subtitle={item.assetTag} onPress={() => router.push(routes.asset(item.assetId))} />
            ))}
          </Section>
        ) : null}

        <Section title="Work">
          <NavRow icon="personSquare" title="My equipment" onPress={() => router.push(routes.myEquipment)} />
          {askStatus.data?.enabled ? <NavRow icon="sparkles" title="GUS" onPress={() => router.push(routes.ask)} /> : null}
          {has("approvals") ? (
            <NavRow
              icon="checkCircleOutline"
              title="Approvals"
              value={waiting.data && waiting.data.count > 0 ? whole(waiting.data.count) : undefined}
              onPress={() => router.push(routes.approvals)}
            />
          ) : null}
          {can("notifications.read") ? (
            <NavRow icon="inbox" title="Inbox" value={unread > 0 ? whole(unread) : undefined} onPress={() => router.push(routes.inbox)} />
          ) : null}
          {has("loaners") && can("assets.read") ? (
            <NavRow icon="hand" title="Loaners" onPress={() => router.push(routes.loaners)} />
          ) : null}
          {has("maintenance") && can("assets.read") ? (
            <NavRow icon="repair" title="Repairs & RMAs" onPress={() => router.push(routes.repairs)} />
          ) : null}
          {can("assets.read") ? (
            <NavRow icon="truck" title="Shipments" onPress={() => router.push(routes.shipments)} />
          ) : null}
          {has("lifecycle") && can("people.read") ? (
            <NavRow icon="checklist" title="Onboarding & offboarding" onPress={() => router.push(routes.lifecycle)} />
          ) : null}
          {can("inventory.write") || can("assets.write") ? (
            <NavRow icon="number" title="Count stock" onPress={() => router.push(routes.counts)} />
          ) : null}
          {can("assets.read") ? (
            <NavRow icon="verified" title="Self-Audits" onPress={() => router.push(routes.audits)} />
          ) : null}
          {can("assets.read") || can("discovery.read") ? (
            <NavRow icon="shield" title="AI Governance" onPress={() => router.push(routes.aiGovernance)} />
          ) : null}
          {can("discovery.read") ? <NavRow icon="discovery" title="Discovery" onPress={() => router.push(routes.discovery())} /> : null}
          {can("support.read") ? <NavRow icon="support" title="Support tickets" onPress={() => router.push(routes.support)} /> : null}
          {has("receipts") && (can("people.read") || can("acknowledgments.respond")) ? (
            <NavRow icon="signature" title="Receipts" onPress={() => router.push(routes.receipts)} />
          ) : null}
        </Section>

        {(has("projects") && can("projects.read")) || has("mileage") || has("vehicles") || has("timeLog") ? (
          <Section title="Projects and field">
            {has("projects") && can("projects.read") ? <NavRow icon="folder" title="Projects" onPress={() => router.push(routes.projects)} /> : null}
            {has("mileage") ? <NavRow icon="car" title="Mileage" onPress={() => router.push(routes.mileage)} /> : null}
            {has("mileage") && !trips.active ? (
              <NavRow icon="location" title="Start a GPS trip" onPress={() => void trips.start()} />
            ) : null}
            {has("vehicles") ? <NavRow icon="car" title="Vehicles" onPress={() => router.push(routes.vehicles)} /> : null}
            {has("timeLog") ? <NavRow icon="clock" title="Time" onPress={() => router.push(routes.time)} /> : null}
          </Section>
        ) : null}

        {can("assets.read") || can("inventory.read") ? (
          <Section title="Catalog">
            {can("assets.read") ? <NavRow icon="puzzle" title="Components" onPress={() => router.push(routes.components)} /> : null}
            <NavRow icon="company" title="Vendors" onPress={() => router.push(routes.vendors)} />
            <NavRow icon="location" title="Locations" onPress={() => router.push(routes.locations)} />
            <NavRow icon="grid" title="Categories" onPress={() => router.push(routes.categories)} />
            <NavRow icon="category" title="Category templates" onPress={() => router.push(routes.categoryTemplates)} />
            {has("licenses") && can("assets.read") ? <NavRow icon="key" title="Software licenses" onPress={() => router.push(routes.licenses)} /> : null}
            {has("invoices") ? <NavRow icon="document" title="Invoices" onPress={() => router.push(routes.invoices)} /> : null}
            {has("contracts") && can("assets.read") ? <NavRow icon="document" title="Contracts" onPress={() => router.push(routes.contracts)} /> : null}
            <NavRow icon="checklist" title="Counts and discrepancies" onPress={() => router.push(routes.inventoryActivity)} />
          </Section>
        ) : null}

        {showReports || showExports || showImports ? (
          <Section title="Data">
            {showReports ? <NavRow icon="chart" title="Reports" onPress={() => router.push(routes.reports)} /> : null}
            {showExports ? <NavRow icon="download" title="Exports" onPress={() => router.push(routes.exports)} /> : null}
            {showImports ? <NavRow icon="upload" title="Import CSV" onPress={() => router.push(routes.imports)} /> : null}
          </Section>
        ) : null}

        <Section title="Apps and support">
          <NavRow icon="download" title="Get apps" onPress={() => router.push(routes.getApps)} />
          <NavRow icon="bug" title="Bug reports" onPress={() => router.push(routes.bugReports)} />
        </Section>

        {availableCards.length > 0 ? (
          <Section title={customizingCards ? "Dashboard cards" : undefined}>
            <ActionRow
              icon="tune"
              label={customizingCards ? "Done customizing dashboard" : "Customize dashboard cards"}
              onPress={() => setCustomizingCards((v) => !v)}
            />
            {customizingCards
              ? availableCards.map((card) => (
                  <Switch
                    key={card.key}
                    label={card.label}
                    value={!card.hidden}
                    onValueChange={(on) => toggleCard(card.key, on)}
                  />
                ))
              : null}
          </Section>
        ) : null}

        {can("admin.access") ? (
          <Section>
            <NavRow icon="settings" title="Admin" onPress={() => router.push(routes.admin)} />
          </Section>
        ) : null}

        {session.backend.id !== "production" ? (
          <Section>
            <SectionFooter>
              <Text textStyle={{ color: theme.warning, fontSize: 13, fontWeight: "bold" }}>{`DEV · ${session.backend.deployment}`}</Text>
            </SectionFooter>
          </Section>
        ) : null}
      </FormScreen>
      )}
    </>
  );
}

