import { api } from "@itam/convex/api";
import { LICENSE_BILLING_LABELS, LICENSE_KIND_LABELS, type LicenseKind } from "@itam/shared";
import { Switch } from "@expo/ui";
import { Stack } from "expo-router";
import { useState } from "react";
import { HeaderButton } from "~/components/header";
import { toolbarIcons } from "~/components/toolbar";
import { EmptyState, FormScreen, InfoRow, Loading, Message, NavRow, Section } from "~/components/ui";
import { useLive } from "~/lib/data";
import { formatDay, formatMoney, whole } from "~/lib/format";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";
import { useTheme } from "~/lib/theme";
import { ScreenOptions, useIsSelected, useListColumn, useListRouter } from "~/lib/wide";

export { RouteError as ErrorBoundary } from "~/components/ui";

export default function LicensesScreen() {
  const router = useListRouter();
  const isSelected = useIsSelected();
  const inColumn = Boolean(useListColumn());
  const theme = useTheme();
  const { access, can, has } = useSession();
  const [search, setSearch] = useState("");
  const [includeArchived, setIncludeArchived] = useState(false);

  const enabled = has("licenses");
  const locationScoped = Boolean(access && "locationScope" in access && access.locationScope);
  const list = useLive(api.licenses.list, enabled ? { includeArchived } : "skip");

  if (!enabled) {
    return (
      <>
        <ScreenOptions options={{ title: "Licenses" }} />
        <Message
          icon="key"
          title="Licenses is off"
          message="An admin can turn Software licenses on in Administration → Features."
        />
      </>
    );
  }

  const term = search.trim().toLowerCase();
  const visible = (list.data?.licenses ?? []).filter(
    (lic) =>
      !term ||
      lic.name.toLowerCase().includes(term) ||
      (lic.vendor ?? "").toLowerCase().includes(term) ||
      LICENSE_KIND_LABELS[lic.kind as LicenseKind].toLowerCase().includes(term),
  );
  const totals = list.data?.totals;
  const canManage = Boolean(list.data?.canManage);

  return (
    <>
      <ScreenOptions
        options={{
          title: "Licenses",
          headerSearchBarOptions: {
            placeholder: "Software, vendor, or type",
            onChangeText: (event) => setSearch(event.nativeEvent.text),
          },
        }}
        columnRight={
          canManage
            ? () => <HeaderButton icon="add" label="New license" onPress={() => router.push(routes.licenseForm())} />
            : undefined
        }
      />
      {!inColumn && canManage ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Button
            icon={toolbarIcons.add()}
            accessibilityLabel="New license"
            onPress={() => router.push(routes.licenseForm())}
          />
        </Stack.Toolbar>
      ) : null}

      {list.status === "loading" && !list.data ? (
        <Loading />
      ) : list.status === "error" ? (
        <Message icon="warning" title="Couldn't load licenses" message={list.error} />
      ) : (
        <FormScreen>
          {totals ? (
            <Section>
              <InfoRow label="Active licenses" value={whole(totals.count)} />
              {totals.renewingSoon > 0 ? <InfoRow label="Renewing soon" value={whole(totals.renewingSoon)} /> : null}
              {totals.overAllocated > 0 ? <InfoRow label="Over-allocated" value={whole(totals.overAllocated)} /> : null}
              {totals.annualCostMinor > 0 && totals.annualCurrency ? (
                <InfoRow
                  label="Annual spend"
                  value={`${formatMoney(totals.annualCostMinor, totals.annualCurrency)}${totals.mixedCurrencies ? " (multiple currencies)" : ""}`}
                />
              ) : null}
            </Section>
          ) : null}

          {!locationScoped && has("discovery") && can("discovery.read") ? (
            <Section>
              <NavRow
                icon="grid"
                title="Discovered SaaS apps"
                subtitle="Entra sign-ins and consent"
                onPress={() => router.push(routes.saas)}
              />
              {can("discovery.approve") && can("assets.write") ? (
                <NavRow
                  icon="sparkles"
                  title="Overlap & potential savings (AI)"
                  onPress={() => router.push(routes.saasSavings())}
                />
              ) : null}
            </Section>
          ) : null}

          <Section>
            <Switch label="Show archived" value={includeArchived} onValueChange={setIncludeArchived} />
          </Section>

          <Section>
            {visible.length === 0 ? (
              <EmptyState
                icon="key"
                title={term ? "No matches" : "No software licenses"}
                message={term ? `Nothing matches “${search}”.` : "Track subscriptions, SaaS seats, and perpetual keys."}
              />
            ) : null}
            {visible.map((lic) => {
              const seatsLabel =
                lic.seats == null ? `${whole(lic.seatsUsed)} seats` : `${whole(lic.seatsUsed)} / ${whole(lic.seats)}`;
              const renewalText =
                lic.renewalState === "overdue"
                  ? `Overdue (${formatDay(lic.renewalDay)})`
                  : lic.renewalState === "soon"
                    ? lic.daysToRenewal === 0
                      ? "Renews today"
                      : `Renews in ${lic.daysToRenewal}d`
                    : lic.renewalDay
                      ? `Renews ${formatDay(lic.renewalDay)}`
                      : null;
              const costText =
                lic.costMinor != null && lic.currency
                  ? `${formatMoney(lic.costMinor, lic.currency)}${lic.billing ? `/${LICENSE_BILLING_LABELS[lic.billing].toLowerCase()}` : ""}`
                  : undefined;
              const warn = lic.overAllocated || lic.renewalState === "overdue";
              const soon = lic.renewalState === "soon";
              return (
                <NavRow
                  key={lic.id}
                  icon={warn ? "warning" : "key"}
                  iconColor={warn ? theme.danger : soon ? theme.warning : undefined}
                  title={lic.name}
                  subtitle={[
                    lic.vendor,
                    LICENSE_KIND_LABELS[lic.kind as LicenseKind],
                    seatsLabel,
                    renewalText,
                    lic.isArchived ? "Archived" : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                  value={costText}
                  onPress={() => router.push(routes.license(lic.id))}
                  selected={isSelected(routes.license(lic.id))}
                />
              );
            })}
          </Section>
        </FormScreen>
      )}
    </>
  );
}
