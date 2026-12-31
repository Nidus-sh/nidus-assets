import type { Id } from "@itam/convex/dataModel";
import { isMonthPeriod } from "@itam/shared";
import { createFileRoute } from "@tanstack/react-router";
import { PageSkeleton } from "~/components/loading";
import { MonthlyExecutiveSummaryView } from "~/components/monthly-executive-summary";
import { ModuleOff } from "~/components/projects-kit";
import { useFeature } from "~/lib/features";

type MonthlySummarySearch = {
  summaryId?: string;
  period?: string;
};

export const Route = createFileRoute("/_app/reports_/monthly")({
  validateSearch: (search: Record<string, unknown>): MonthlySummarySearch => ({
    ...(typeof search.summaryId === "string" && search.summaryId ? { summaryId: search.summaryId } : {}),
    ...(typeof search.period === "string" && isMonthPeriod(search.period) ? { period: search.period } : {}),
  }),
  head: () => ({ meta: [{ title: "Monthly executive summary · Nidus" }] }),
  component: MonthlyExecutiveSummaryPage,
});

function MonthlyExecutiveSummaryPage() {
  const on = useFeature("reports");
  const { summaryId, period } = Route.useSearch();
  if (on === undefined) return <PageSkeleton variant="detail" label="Loading monthly executive summaries…" />;
  if (!on) return <ModuleOff feature="reports" />;
  return (
    <MonthlyExecutiveSummaryView
      initialSummaryId={summaryId as Id<"monthlyExecutiveSummaries"> | undefined}
      initialPeriod={period}
    />
  );
}
