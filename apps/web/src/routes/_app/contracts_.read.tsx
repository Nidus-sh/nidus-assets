import type { Id } from "@itam/convex/dataModel";
import { createFileRoute } from "@tanstack/react-router";
import { ContractPdfReview } from "~/components/contract-pdf-review";
import { PageSkeleton } from "~/components/loading";
import { ModuleOff } from "~/components/projects-kit";
import { useFeature } from "~/lib/features";

type ReadSearch = {
  contractId?: string;
  extractionId?: string;
};

export const Route = createFileRoute("/_app/contracts_/read")({
  validateSearch: (search: Record<string, unknown>): ReadSearch => ({
    ...(typeof search.contractId === "string" && search.contractId ? { contractId: search.contractId } : {}),
    ...(typeof search.extractionId === "string" && search.extractionId ? { extractionId: search.extractionId } : {}),
  }),
  head: () => ({ meta: [{ title: "Read contract PDF · Nidus" }] }),
  component: ContractReadPage,
});

function ContractReadPage() {
  const on = useFeature("contracts");
  const { contractId, extractionId } = Route.useSearch();
  if (on === undefined) return <PageSkeleton variant="detail" label="Loading contract reader…" />;
  if (!on) return <ModuleOff feature="contracts" />;
  return (
    <ContractPdfReview
      initialContractId={contractId as Id<"contracts"> | undefined}
      initialExtractionId={extractionId as Id<"contractExtractions"> | undefined}
    />
  );
}
