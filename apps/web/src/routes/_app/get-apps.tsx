import { api } from "@itam/convex/api";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "convex/react";
import { AppDownloadsGrid } from "~/components/app-downloads-grid";
import { Page, PageHeader } from "~/components/page-kit";

export const Route = createFileRoute("/_app/get-apps")({
  head: () => ({ meta: [{ title: "Get the apps · Nidus Assets" }] }),
  component: GetAppsPage,
});

function GetAppsPage() {
  const view = useQuery(api.appDownloads.downloads, {});
  return (
    <Page>
      <PageHeader
        title="Get the apps"
        description="Nidus Assets runs on iPhone, iPad, Android, Mac, Windows, and Linux. Sign in with your company account on each one."
      />
      <AppDownloadsGrid view={view} />
    </Page>
  );
}
