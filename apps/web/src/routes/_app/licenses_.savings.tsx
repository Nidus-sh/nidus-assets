import type { Id } from "@itam/convex/dataModel";
import { createFileRoute } from "@tanstack/react-router";
import { PageSkeleton } from "~/components/loading";
import { ModuleOff } from "~/components/projects-kit";
import { SaasSavingsReview } from "~/components/saas-savings-review";
import { useFeature } from "~/lib/features";

type SavingsSearch = {
  runId?: string;
};

export const Route = createFileRoute("/_app/licenses_/savings")({
  validateSearch: (search: Record<string, unknown>): SavingsSearch =>
    typeof search.runId === "string" && search.runId ? { runId: search.runId } : {},
  head: () => ({ meta: [{ title: "SaaS overlap and savings · Nidus" }] }),
  component: SaasSavingsPage,
});

function SaasSavingsPage() {
  const on = useFeature("licenses");
  const { runId } = Route.useSearch();
  if (on === undefined) return <PageSkeleton variant="detail" label="Loading SaaS overlap and savings…" />;
  if (!on) return <ModuleOff feature="licenses" />;
  return <SaasSavingsReview initialRunId={runId as Id<"saasSavingsRuns"> | undefined} />;
}
