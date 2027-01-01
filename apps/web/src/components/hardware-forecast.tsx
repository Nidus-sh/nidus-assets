import { api } from "@itam/convex/api";
import {
  HARDWARE_REPLACEMENT_PRIORITY_LABELS,
  forecastGroupKey,
  forecastYears,
  groupForecast,
  formatMinor,
  isoDate,
  MONTH_NAMES,
} from "@itam/shared";
import { Link, useNavigate } from "@tanstack/react-router";
import { usePaginatedQuery, useQuery } from "convex/react";
import { useCallback, useEffect, useState } from "react";
import { HardwareReplacementAdvice, type AssetAdviceBadgeInfo } from "~/components/hardware-replacement-advice";
import { PageSkeleton } from "~/components/loading";
import { OptionSelect } from "~/components/option-select";
import { Page, PageHeader, Section, TableFrame, TableMessage } from "~/components/page-kit";
import { ToneBadge } from "~/components/status-badges";
import { Button } from "~/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { useFeature } from "~/lib/features";

const PAGE_SIZE = 250;
const quarters = [1, 2, 3, 4];

export function HardwareForecast({ year, runId }: { year?: number; runId?: string }) {
  const policy = useQuery(api.fiscal.policy, {});
  const exportsOn = useFeature("exports");
  const { results, status, loadMore } = usePaginatedQuery(api.fiscal.refreshForecast, {}, { initialNumItems: PAGE_SIZE });
  const navigate = useNavigate({ from: "/budgets" });
  const [quarter, setQuarter] = useState("");
  const [group, setGroup] = useState("");
  const [limit, setLimit] = useState(50);
  const [adviceByAsset, setAdviceByAsset] = useState<ReadonlyMap<string, AssetAdviceBadgeInfo>>(() => new Map());
  const handleAdviceMap = useCallback((map: ReadonlyMap<string, AssetAdviceBadgeInfo>) => {
    setAdviceByAsset(map);
  }, []);

  // Showing partial totals could make an over-budget center look funded.
  useEffect(() => {
    if (status === "CanLoadMore") loadMore(PAGE_SIZE);
  }, [loadMore, status]);

  if (!policy || status !== "Exhausted") return <PageSkeleton variant="list" label="Calculating hardware refresh…" />;
  const selected = year ?? policy.currentFiscalYear;
  const years = forecastYears(results, policy.currentFiscalYear);
  if (!years.includes(selected)) years.push(selected);
  years.sort((a, b) => a - b);
  const due = results.filter((row) => row.fiscalYear === selected);
  const undated = results.filter((row) => row.due === null);
  const missing = due.filter((row) => row.estimateMinor === null).length;
  const groups = groupForecast(due);
  const activeGroup = groups.some((row) => row.key === group) ? group : "";
  const devices = (
    quarter === "missing"
      ? undated
      : due.filter(
          (row) => (!quarter || String(row.quarter) === quarter) && (!activeGroup || forecastGroupKey(row) === activeGroup),
        )
  ).sort((a, b) => (a.due ?? 0) - (b.due ?? 0) || a.assetTag.localeCompare(b.assetTag));
  const start = policy.fiscalYearStartMonth - 1;
  const quarterLabel = (q: number) => {
    const month = start + (q - 1) * 3;
    return `${MONTH_NAMES[month % 12]!.slice(0, 3)}–${MONTH_NAMES[(month + 2) % 12]!.slice(0, 3)}`;
  };

  return (
    <Page>
      <PageHeader
        eyebrow={
          <Link className="text-primary hover:underline" to="/budgets" search={{ year: selected }}>
            Budgets · FY{selected}
          </Link>
        }
        title="Hardware refresh forecast"
        description="Replacement estimates for owned devices, grouped by fiscal quarter and cost center."
        actions={
          <>
            {policy.canEdit ? (
              <Button variant="outline" asChild>
                <Link to="/admin/finance">Refresh policies</Link>
              </Button>
            ) : null}
            {exportsOn ? (
              <Button variant="outline" asChild>
                <Link to="/exports" search={{ kind: "hardware_refresh" }}>
                  Export or schedule
                </Link>
              </Button>
            ) : null}
          </>
        }
      />
      <Section
        title={`${due.length} device${due.length === 1 ? "" : "s"} due in FY${selected}`}
        description="Balance is the annual budget minus forecast replacements alone. Actual purchases are shown on Budgets."
        actions={
          <OptionSelect
            ariaLabel="Fiscal year"
            className="w-36"
            value={String(selected)}
            onValueChange={(value) => {
              void navigate({ search: { view: "refresh", year: Number(value) } });
              setQuarter("");
              setGroup("");
              setLimit(50);
            }}
            options={years.map((y) => ({ value: String(y), label: `FY${y}` }))}
          />
        }
      >
        <TableFrame>
          <Table stack={false}>
            <TableHeader>
              <TableRow>
                <TableHead>Cost center</TableHead>
                {quarters.map((q) => (
                  <TableHead key={q} className="text-right">
                    Q{q} <span className="block text-xs font-normal text-muted-foreground">{quarterLabel(q)}</span>
                  </TableHead>
                ))}
                <TableHead className="text-right">Forecast</TableHead>
                <TableHead className="text-right">Budget</TableHead>
                <TableHead className="text-right">Balance</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {groups.length === 0 ? (
                <TableMessage colSpan={8}>
                  {!policy.refreshCategories.some((category) => category.policy)
                    ? "No refresh policies yet. An admin can set them in Administration → Finance."
                    : "No replacements due this fiscal year. Check another year or review missing dates below."}
                </TableMessage>
              ) : (
                groups.map((row) => (
                  <TableRow key={row.key} className="tabular-nums">
                    <TableCell className="font-medium">
                      {row.center}
                      <div className="text-xs text-muted-foreground">{row.currency ?? "Missing cost"}</div>
                    </TableCell>
                    {row.quarters.map((bucket, index) => (
                      <TableCell key={index} className="text-right">
                        {bucket.count ? (
                          <>
                            {row.currency ? formatMinor(bucket.cost, row.currency) : "Unknown"}
                            <div className="text-xs text-muted-foreground">
                              {bucket.count} device{bucket.count === 1 ? "" : "s"}
                            </div>
                          </>
                        ) : (
                          "—"
                        )}
                      </TableCell>
                    ))}
                    <TableCell className="text-right font-medium">
                      {row.currency ? formatMinor(row.total, row.currency) : "Unknown"}
                    </TableCell>
                    <TableCell className="text-right">
                      {row.budget !== null && row.currency ? formatMinor(row.budget, row.currency) : "—"}
                    </TableCell>
                    <TableCell
                      className={`text-right ${row.budget !== null && row.total > row.budget ? "text-destructive" : ""}`}
                    >
                      {row.budget !== null && row.currency ? formatMinor(row.budget - row.total, row.currency) : "—"}
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </TableFrame>
        {missing > 0 ? (
          <p className="text-sm text-muted-foreground">
            Missing cost for {missing} device{missing === 1 ? "" : "s"}. Their replacements are excluded from monetary
            totals.
          </p>
        ) : null}
      </Section>
      <HardwareReplacementAdvice initialRunId={runId} onAdviceByAsset={handleAdviceMap} />
      <Section
        title={quarter === "missing" ? "Missing dates across all years" : "Devices due"}
        description={
          undated.length
            ? `${undated.length} device${undated.length === 1 ? " needs" : "s need"} a purchase or warranty date before they can be scheduled.`
            : undefined
        }
        actions={
          <div className="flex flex-wrap gap-2">
            {quarter !== "missing" ? (
              <OptionSelect
                ariaLabel="Cost center and currency"
                className="w-52"
                value={activeGroup}
                onValueChange={(value) => {
                  setGroup(value);
                  setLimit(50);
                }}
                options={[
                  { value: "", label: "All cost centers" },
                  ...groups.map((row) => ({
                    value: row.key,
                    label: `${row.center} · ${row.currency ?? "Missing cost"}`,
                  })),
                ]}
              />
            ) : null}
            <OptionSelect
              ariaLabel="Fiscal quarter"
              className="w-44"
              value={quarter}
              onValueChange={(value) => {
                setQuarter(value);
                setLimit(50);
              }}
              options={[
                { value: "", label: "All quarters" },
                ...quarters.map((q) => ({ value: String(q), label: `Q${q} · ${quarterLabel(q)}` })),
                { value: "missing", label: `Missing dates (${undated.length})` },
              ]}
            />
          </div>
        }
      >
        <TableFrame>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Device</TableHead>
                <TableHead>Cost center</TableHead>
                <TableHead>Due</TableHead>
                <TableHead>Policy</TableHead>
                <TableHead className="text-right">Estimate</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {!devices.length ? <TableMessage colSpan={5}>No devices match this selection.</TableMessage> : null}
              {devices.slice(0, limit).map((row) => {
                const advice = adviceByAsset.get(row.assetId);
                return (
                <TableRow key={row.assetId}>
                  <TableCell>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Link
                        to="/assets/$assetId"
                        params={{ assetId: row.assetId }}
                        className="font-medium text-primary hover:underline"
                      >
                        {row.assetTag} · {row.name}
                      </Link>
                      {advice ? (
                        <ToneBadge tone={advice.priority === "urgent" ? "bad" : advice.priority === "high" ? "warn" : "info"}>
                          AI: {HARDWARE_REPLACEMENT_PRIORITY_LABELS[advice.priority]}
                          {advice.decisionStatus === "planned"
                            ? advice.plannedQuarter
                              ? ` · Planned (${advice.plannedQuarter})`
                              : " · Planned"
                            : ""}
                        </ToneBadge>
                      ) : null}
                    </div>
                    <div className="text-xs text-muted-foreground">{row.category}</div>
                  </TableCell>
                  <TableCell>{row.costCenter ?? "No cost center"}</TableCell>
                  <TableCell>{row.due === null ? "Date missing" : `Q${row.quarter} · ${isoDate(row.due)}`}</TableCell>
                  <TableCell>{row.basis === "warranty" ? "Warranty end" : `${row.months} months after purchase`}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {row.currency && row.estimateMinor !== null ? formatMinor(row.estimateMinor, row.currency) : "Unknown"}
                    <div className="text-xs text-muted-foreground">
                      {row.priceSource === "category"
                        ? "Category price"
                        : row.priceSource === "purchase"
                          ? "Purchase cost"
                          : "Missing cost"}
                    </div>
                  </TableCell>
                </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </TableFrame>
        {devices.length > limit ? (
          <Button className="self-start" variant="outline" onClick={() => setLimit(limit + 50)}>
            Show more devices
          </Button>
        ) : null}
      </Section>
    </Page>
  );
}
