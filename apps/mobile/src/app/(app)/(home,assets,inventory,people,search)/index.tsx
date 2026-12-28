import { api } from "@itam/convex/api";
import { Text } from "@expo/ui";
import { Stack, useRouter } from "expo-router";
import { BillingBanner } from "~/components/billing-banner";
import { HeaderAccountButton, HeaderScanButton } from "~/components/header";
import { FormScreen, Loading, NavRow, Note, Section, SectionFooter } from "~/components/ui";
import { useLive } from "~/lib/data";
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

  const board = useLive(api.reporting.dashboard, allowed ? {} : "skip");
  const acks = useLive(api.custody.pendingAcknowledgments, allowed && can("acknowledgments.respond") ? {} : "skip");
  const mine = useLive(api.custody.myAssignments, allowed ? {} : "skip");
  const tasks = useLive(api.projects.myTasks, allowed && has("projects") && has("projectTasks") ? {} : "skip");
  const waiting = useLive(api.approvals.waiting, allowed && has("approvals") ? {} : "skip");
  const overBudget = useLive(api.projects.overBudget, allowed && has("projects") && can("projects.read") ? {} : "skip");

  const kpis = board.data?.assetKpis;
  const todo = (board.data?.tasks ?? []).filter((task) => task.count > 0);
  const upcomingHandoffs = board.data?.upcomingHandoffs?.items ?? [];
  const unread = board.data?.alertSummary?.unread ?? 0;
  const openIntegrations = (board.data?.integrations ?? []).filter((item) => item.enabled && item.configured);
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
            <DashboardRow title="Scan a label" icon="scan" onPress={() => router.push(routes.scan)} />
            {can("notifications.read") ? (
              <DashboardRow title="Inbox" icon="inbox" value={unread > 0 ? whole(unread) : undefined} onPress={() => router.push(routes.inbox)} />
            ) : null}
            {can("inventory.write") || can("assets.write") ? (
              <DashboardRow title="Count stock" icon="number" onPress={() => router.push(routes.counts)} />
            ) : null}
            {can("discovery.read") ? (
              <DashboardRow title="Review discovered devices" icon="discovery" onPress={() => router.push(routes.discovery())} />
            ) : null}
          </DashboardCard>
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
              title="Trips and time submitted"
              value={`${whole(waiting.data.count)}${waiting.data.count >= 100 ? "+" : ""}`}
              onPress={() => router.push(routes.mileage)}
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
          {can("notifications.read") ? (
            <NavRow icon="inbox" title="Inbox" value={unread > 0 ? whole(unread) : undefined} onPress={() => router.push(routes.inbox)} />
          ) : null}
          {can("inventory.write") || can("assets.write") ? (
            <NavRow icon="number" title="Count stock" onPress={() => router.push(routes.counts)} />
          ) : null}
          {can("discovery.read") ? <NavRow icon="discovery" title="Discovery" onPress={() => router.push(routes.discovery())} /> : null}
          {can("support.read") ? <NavRow icon="support" title="Support tickets" onPress={() => router.push(routes.support)} /> : null}
          {has("receipts") && (can("people.read") || can("acknowledgments.respond")) ? (
            <NavRow icon="signature" title="Receipts" onPress={() => router.push(routes.receipts)} />
          ) : null}
        </Section>

        {(has("projects") && can("projects.read")) || has("mileage") || has("timeLog") ? (
          <Section title="Projects and field">
            {has("projects") && can("projects.read") ? <NavRow icon="folder" title="Projects" onPress={() => router.push(routes.projects)} /> : null}
            {has("mileage") ? <NavRow icon="car" title="Mileage" onPress={() => router.push(routes.mileage)} /> : null}
            {has("mileage") && !trips.active ? (
              <NavRow icon="location" title="Start a GPS trip" onPress={() => void trips.start()} />
            ) : null}
            {has("timeLog") ? <NavRow icon="clock" title="Time" onPress={() => router.push(routes.time)} /> : null}
          </Section>
        ) : null}

        {can("assets.read") || can("inventory.read") ? (
          <Section title="Catalog">
            <NavRow icon="location" title="Locations" onPress={() => router.push(routes.locations)} />
            <NavRow icon="grid" title="Categories" onPress={() => router.push(routes.categories)} />
            {has("invoices") ? <NavRow icon="document" title="Invoices" onPress={() => router.push(routes.invoices)} /> : null}
            {has("contracts") && can("assets.read") ? <NavRow icon="document" title="Contracts" onPress={() => router.push(routes.contracts)} /> : null}
            <NavRow icon="checklist" title="Counts and discrepancies" onPress={() => router.push(routes.inventoryActivity)} />
          </Section>
        ) : null}

        <Section title="Data">
          {can("reports.read") ? <NavRow icon="chart" title="Reports" onPress={() => router.push(routes.reports)} /> : null}
          {has("exports") && (can("assets.read") || can("inventory.read") || can("support.read")) ? (
            <NavRow icon="download" title="Exports" onPress={() => router.push(routes.exports)} />
          ) : null}
          {has("imports") && (can("assets.write") || can("inventory.write")) ? (
            <NavRow icon="upload" title="Import CSV" onPress={() => router.push(routes.imports)} />
          ) : null}
        </Section>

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

