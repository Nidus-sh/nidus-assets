import { createFileRoute, Link } from "@tanstack/react-router";
import { RotateCcw } from "lucide-react";
import { useMyAccess } from "~/components/access-gate";
import { AskChatThread, AskComposer, NidusAvatar, useAskNidus } from "~/components/ask-nidus-chat";
import { PageSkeleton } from "~/components/loading";
import { Page, PageHeader } from "~/components/page-kit";
import { Button } from "~/components/ui/button";

export const Route = createFileRoute("/_app/ask")({
  head: () => ({ meta: [{ title: "GUS · Nidus" }] }),
  component: AskPage,
});

function AskPage() {
  const access = useMyAccess();
  const ctx = useAskNidus();
  const allowed =
    access?.permissions.includes("assets.read") ||
    access?.permissions.includes("inventory.read") ||
    access?.permissions.includes("projects.read");

  if (!access || (allowed && (!ctx || !ctx.status))) {
    return <PageSkeleton variant="list" label="Loading GUS…" />;
  }
  const admin = access.permissions.includes("admin.access");
  const status = ctx?.status;

  return (
    <Page className="mx-auto w-full max-w-4xl">
      <PageHeader
        title="GUS"
        description="Chat with GUS to explore the records you can access. Answers are read-only."
        actions={
          <div className="flex items-center gap-2">
            {ctx && ctx.messages.length > 0 ? (
              <Button type="button" variant="outline" size="sm" disabled={ctx.busy} onClick={ctx.clear}>
                <RotateCcw className="size-4" /> New chat
              </Button>
            ) : null}
            {admin ? (
              <Button asChild variant="outline" size="sm">
                <Link to="/admin/ai">AI settings</Link>
              </Button>
            ) : null}
          </div>
        }
      />
      {!allowed ? (
        <p className="text-sm text-muted-foreground">Asset, project, or inventory access is required.</p>
      ) : !status?.enabled || !ctx ? (
        <p className="text-sm text-muted-foreground">
          {admin ? "Enable GUS in AI settings to get started." : "Ask an admin to enable GUS."}
        </p>
      ) : (
        <section className="flex h-[calc(100dvh-13rem)] min-h-[480px] flex-col overflow-hidden rounded-2xl border bg-background shadow-xs">
          <header className="flex shrink-0 items-center justify-between gap-2 border-b bg-card/70 px-4 py-3">
            <div className="flex items-center gap-2.5">
              <NidusAvatar size="md" />
              <div className="leading-tight">
                <p className="text-sm font-semibold">GUS</p>
                <p className="text-xs text-muted-foreground">
                  {ctx.busy ? "Checking your records…" : "IT sidekick · Read-only · Follow-ups enabled"}
                </p>
              </div>
            </div>
            <p className="hidden text-xs text-muted-foreground sm:block">Tip: press ⌘J / Ctrl+J from any page for the quick popover</p>
          </header>

          <AskChatThread
            status={status}
            messages={ctx.messages}
            busy={ctx.busy}
            onSend={(q) => void ctx.send(q)}
          />

          <AskComposer
            provider={status.provider}
            placeholder={
              ctx.messages.length ? "Ask a follow-up question…" : (status.examples[0] ?? "Ask about assets, projects, or stock…")
            }
            busy={ctx.busy}
            autoFocus
            onSend={(q) => void ctx.send(q)}
          />
        </section>
      )}
    </Page>
  );
}
