import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { formatMinor, formatRate, periodDays, tripRoute } from "@itam/shared";
import { Picker } from "@expo/ui";
import * as Print from "expo-print";
import { Stack } from "expo-router";
import * as Sharing from "expo-sharing";
import { useState } from "react";
import { type Recipient, RecipientSearch } from "~/components/pickers";
import { toolbarIcons } from "~/components/toolbar";
import { ActionRow, EmptyState, FormScreen, InfoRow, Loading, Message, NavRow, Note, Section, SectionFooter } from "~/components/ui";
import { useLive, useRun } from "~/lib/data";
import { formatDay } from "~/lib/format";
import { monthRange } from "~/lib/months";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";
import { useListRouter } from "~/lib/wide";

export { RouteError as ErrorBoundary } from "~/components/ui";

function escapeHtml(text: string) {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export default function MileageStatementScreen() {
  const { has } = useSession();
  const router = useListRouter();
  const { run } = useRun();
  const [back, setBack] = useState(1);
  const [person, setPerson] = useState<Recipient | null>(null);
  const [pickingPerson, setPickingPerson] = useState(false);

  const enabled = has("mileage");
  const config = useLive(api.mileage.config, enabled ? {} : "skip");
  const selectedMonth = monthRange(back);
  const bounds = periodDays(`${selectedMonth.from.slice(0, 7)}`) ?? { from: selectedMonth.from, to: selectedMonth.to };

  const statement = useLive(
    api.mileage.statement,
    enabled
      ? {
          from: bounds.from,
          to: bounds.to,
          ...(person?.userId
            ? { userId: person.userId as Id<"users"> }
            : person?.personId
              ? { personId: person.personId as Id<"directoryPeople"> }
              : {}),
        }
      : "skip",
  );

  if (!enabled) {
    return (
      <>
        <Stack.Screen options={{ title: "Mileage statement", headerLargeTitle: false }} />
        <Message icon="car" title="Mileage is off" message="An admin can turn Mileage on in Administration → Features." />
      </>
    );
  }

  const s = statement.data;

  function buildStatementHtml() {
    if (!s) return "";
    const rowsHtml = s.trips
      .map((trip) => {
        const route = tripRoute(trip.from, trip.stops, trip.to);
        const rate = trip.rateMinor != null && trip.currency ? formatRate(trip.rateMinor, trip.currency, trip.unit) : "—";
        const amt =
          trip.reimbursementMinor != null && trip.currency ? formatMinor(trip.reimbursementMinor, trip.currency) : "—";
        const extra =
          trip.expenseMinor && trip.expenseCurrency
            ? `<div style="font-size:11px;color:#666">+ ${escapeHtml(formatMinor(trip.expenseMinor, trip.expenseCurrency))} tolls/parking</div>`
            : "";
        return `<tr>
          <td>${escapeHtml(formatDay(trip.day))}</td>
          <td>${escapeHtml(trip.purpose)}${trip.projectName ? `<div style="font-size:11px;color:#666">${escapeHtml(trip.projectName)}</div>` : ""}</td>
          <td>${escapeHtml(route)}</td>
          <td style="text-align:right">${Math.round(trip.distance * 10) / 10} ${escapeHtml(trip.unit)}</td>
          <td style="text-align:right">${escapeHtml(rate)}</td>
          <td style="text-align:right">${escapeHtml(amt)}${extra}</td>
        </tr>`;
      })
      .join("");
    const totalsHtml = s.totals.money
      .map(
        (m) =>
          `<div style="font-size:15px;font-weight:600">Total due: ${escapeHtml(formatMinor(m.countedMinor, m.currency))}</div>`,
      )
      .join("");
    return `<!doctype html><html><head><meta charset="utf-8"><style>
      body{font-family:-apple-system,BlinkMacSystemFont,sans-serif;padding:24px;color:#111}
      header{display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:20px}
      table{width:100%;border-collapse:collapse;font-size:13px}
      th,td{border-bottom:1px solid #e5e5e5;padding:8px 6px;text-align:left;vertical-align:top}
      th{font-size:11px;color:#666;text-transform:uppercase}
      footer{margin-top:16px;text-align:right;font-size:13px}
    </style></head><body>
      <header>
        <div><h2 style="margin:0">${escapeHtml(s.company)}</h2><div style="color:#666;font-size:13px">Mileage reimbursement statement</div></div>
        <div style="text-align:right;font-size:13px"><strong>${escapeHtml(s.person)}</strong><div style="color:#666">${escapeHtml(formatDay(s.from))} to ${escapeHtml(formatDay(s.to))}</div></div>
      </header>
      <table>
        <thead><tr><th>Date</th><th>Purpose</th><th>Route</th><th style="text-align:right">Distance</th><th style="text-align:right">Rate</th><th style="text-align:right">Amount</th></tr></thead>
        <tbody>${rowsHtml || `<tr><td colspan="6" style="text-align:center;color:#666;padding:20px">No approved trips in this period.</td></tr>`}</tbody>
      </table>
      <footer>
        <div>Total distance: <strong>${Math.round(s.totals.countedDistance * 10) / 10} ${escapeHtml(s.totals.unit)}</strong></div>
        ${totalsHtml}
      </footer>
    </body></html>`;
  }

  async function printOrShare(mode: "print" | "pdf") {
    if (!s) return;
    await run(async () => {
      const html = buildStatementHtml();
      if (mode === "print") {
        await Print.printAsync({ html });
      } else {
        const { uri } = await Print.printToFileAsync({ html });
        await Sharing.shareAsync(uri, { mimeType: "application/pdf", dialogTitle: `Mileage statement · ${s.person}` });
      }
    }, "Couldn't export statement");
  }

  return (
    <>
      <Stack.Screen options={{ title: "Mileage statement", headerLargeTitle: false }} />
      {s ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Menu icon={toolbarIcons.share()} accessibilityLabel="Print or share">
            <Stack.Toolbar.MenuAction onPress={() => void printOrShare("print")}>Print…</Stack.Toolbar.MenuAction>
            <Stack.Toolbar.MenuAction onPress={() => void printOrShare("pdf")}>Share PDF…</Stack.Toolbar.MenuAction>
          </Stack.Toolbar.Menu>
        </Stack.Toolbar>
      ) : null}

      {statement.status === "loading" && !s ? (
        <Loading />
      ) : statement.status === "error" ? (
        <Message icon="warning" title="Couldn't load statement" message={statement.error} />
      ) : (
        <FormScreen>
          <Section title="Period">
            <Picker selectedValue={back} onValueChange={(v) => setBack(Number(v))}>
              {Array.from({ length: 18 }, (_, i) => (
                <Picker.Item key={i} label={monthRange(i).label} value={i} />
              ))}
            </Picker>
            {config.data?.canManage ? (
              pickingPerson ? (
                <>
                  <RecipientSearch
                    selected={person}
                    onSelect={(picked) => {
                      setPerson(picked);
                      if (picked) setPickingPerson(false);
                    }}
                  />
                  {person ? <ActionRow label="Reset to my trips" onPress={() => { setPerson(null); setPickingPerson(false); }} /> : null}
                  <ActionRow label="Done" onPress={() => setPickingPerson(false)} />
                </>
              ) : (
                <NavRow
                  icon="person"
                  title="Driver"
                  value={person?.displayName ?? config.data.me.name}
                  onPress={() => setPickingPerson(true)}
                />
              )
            ) : null}
          </Section>

          {s ? (
            <>
              <Section title="Summary">
                <InfoRow label="Person" value={s.person} />
                <InfoRow label="Dates" value={`${formatDay(s.from)} – ${formatDay(s.to)}`} />
                <InfoRow label="Approved distance" value={`${Math.round(s.totals.countedDistance * 10) / 10} ${s.totals.unit}`} />
                {s.totals.money.map((m) => (
                  <InfoRow key={m.currency} label={`Total due (${m.currency})`} value={formatMinor(m.countedMinor, m.currency)} />
                ))}
                {s.excluded > 0 ? (
                  <SectionFooter>
                    <Note>{`${s.excluded} ${s.excluded === 1 ? "trip is" : "trips are"} not approved yet and excluded from this statement.`}</Note>
                  </SectionFooter>
                ) : null}
              </Section>

              <Section title={`Approved & paid trips (${s.trips.length})`}>
                {s.trips.length === 0 ? (
                  <EmptyState icon="car" title="No approved trips" message="Only approved and paid trips appear on a reimbursement statement." />
                ) : null}
                {s.trips.map((trip) => (
                  <NavRow
                    key={trip.id}
                    icon="car"
                    title={trip.purpose}
                    subtitle={[
                      formatDay(trip.day),
                      `${Math.round(trip.distance * 10) / 10} ${trip.unit}`,
                      tripRoute(trip.from, trip.stops, trip.to) || null,
                      trip.projectName,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                    value={
                      trip.reimbursementMinor != null && trip.currency
                        ? formatMinor(trip.reimbursementMinor + (trip.expenseMinor ?? 0), trip.currency)
                        : undefined
                    }
                    onPress={() => router.push(routes.trip(trip.id))}
                  />
                ))}
              </Section>
            </>
          ) : null}
        </FormScreen>
      )}
    </>
  );
}
