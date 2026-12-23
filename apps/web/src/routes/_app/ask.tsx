import { api } from "@itam/convex/api";
import { readConvexError } from "@itam/shared";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useAction, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ArrowUp, ArrowUpRight, Sparkles } from "lucide-react";
import { useState } from "react";
import { useMyAccess } from "~/components/access-gate";
import { PageSkeleton } from "~/components/loading";
import { Page, PageHeader } from "~/components/page-kit";
import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";

export const Route = createFileRoute("/_app/ask")({
  head: () => ({ meta: [{ title: "Ask Nidus · Nidus" }] }),
  component: AskPage,
});

type Answer = FunctionReturnType<typeof api.ask.ask>;

function AskPage() {
  const access = useMyAccess();
  const allowed = access?.permissions.includes("assets.read") || access?.permissions.includes("inventory.read");
  const status = useQuery(api.askData.status, allowed ? {} : "skip");
  if (!access || (allowed && !status)) return <PageSkeleton variant="list" label="Loading Ask Nidus…" />;
  const admin = access.permissions.includes("admin.access");
  return (
    <Page className="mx-auto w-full max-w-4xl">
      <PageHeader
        title="Ask Nidus"
        description="Explore the records you can access. Answers are read-only."
        actions={
          admin ? (
            <Button asChild variant="outline">
              <Link to="/admin/ai">AI settings</Link>
            </Button>
          ) : undefined
        }
      />
      {!allowed ? (
        <p>Asset or inventory access is required.</p>
      ) : !status?.enabled ? (
        <p>{admin ? "Enable Ask Nidus in AI settings to get started." : "Ask an admin to enable Ask Nidus."}</p>
      ) : (
        <Questions
          key={access.user?.id + "-" + status.version}
          examples={status.examples}
          provider={status.provider}
          version={status.version}
        />
      )}
    </Page>
  );
}

function Questions({ provider, version, examples }: { provider: string; version: number; examples: string[] }) {
  const ask = useAction(api.ask.ask);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<{ question: string; answer: Answer }>();
  async function submit(value: string) {
    const question = value.trim();
    if (!question || busy) return;
    setBusy(true);
    setError("");
    setResult(undefined);
    setText(question);
    try {
      const answer = await ask({ question, version });
      setResult({ question, answer });
      setText("");
    } catch (e) {
      setError(readConvexError(e, "Could not answer that question. Try again."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <form
        className="rounded-xl border bg-card p-4 shadow-sm focus-within:border-brand focus-within:ring-1 focus-within:ring-brand"
        onSubmit={(e) => {
          e.preventDefault();
          void submit(text);
        }}
      >
        <textarea
          aria-label="Ask a question"
          className="min-h-20 w-full resize-y bg-transparent text-base outline-none placeholder:text-muted-foreground"
          placeholder={examples[0] ?? "Ask about inventory"}
          rows={2}
          maxLength={600}
          disabled={busy}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void submit(text);
            }
          }}
        />
        <div className="flex items-center justify-between gap-3">
          <p className="flex items-center gap-2 text-xs text-muted-foreground">
            <Sparkles className="size-4 shrink-0" /> {provider} receives your question. Matching records stay in Nidus.
          </p>
          <Button
            type="submit"
            disabled={busy || !text.trim()}
            className="border border-brand focus-visible:ring-brand disabled:border-muted-foreground/50 disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100"
          >
            {busy ? <Spinner /> : <ArrowUp />} Ask
          </Button>
        </div>
      </form>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {busy ? (
        <p role="status" className="text-sm text-muted-foreground">
          Checking your question against accessible records…
        </p>
      ) : result ? (
        <section aria-live="polite" className="space-y-4">
          <div className="flex items-center justify-between gap-3">
            <h2 className="break-words font-medium">{result.question}</h2>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setResult(undefined);
                setText("");
              }}
            >
              Clear
            </Button>
          </div>
          <Results answer={result.answer} />
        </section>
      ) : (
        <section>
          <h2 className="mb-3 text-sm font-medium text-muted-foreground">Try a question</h2>
          <div className="grid gap-2 sm:grid-cols-2">
            {examples.map((example) => (
              <button
                type="button"
                key={example}
                onClick={() => setText(example)}
                className="flex items-center justify-between gap-3 rounded-lg border bg-card p-4 text-left text-sm hover:bg-muted"
              >
                {example}
                <ArrowUpRight className="size-4 shrink-0 text-muted-foreground" />
              </button>
            ))}
          </div>
        </section>
      )}
    </>
  );
}

function Results({ answer: a }: { answer: Answer }) {
  const largest = a.groups[0]?.count ?? 1;
  return (
    <>
      <div className="space-y-2 rounded-xl border bg-card p-5">
        <h3 className="flex items-baseline gap-3">
          <span className="text-3xl font-semibold tabular-nums">{a.count.toLocaleString()}</span>
          {a.heading}
        </h3>
        {a.filters && <p className="text-sm text-muted-foreground">{a.filters}</p>}
        {a.notes.map((n) => (
          <p key={n} className="text-sm">
            {n}
          </p>
        ))}
        {a.groups.length > 0 && (
          <ul aria-label="Counts by group" className="space-y-2 border-t pt-4">
            {a.groups.map((g) => (
              <li key={g.label} className="grid grid-cols-[minmax(6rem,1fr)_2fr_auto] items-center gap-3 text-sm">
                <span className="break-words">{g.label}</span>
                <div aria-hidden className="h-2 rounded-full bg-muted">
                  <div className="h-full rounded-full bg-brand" style={{ width: (100 * g.count) / largest + "%" }} />
                </div>
                <span className="text-right tabular-nums">{g.count.toLocaleString()}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      {a.rows.length ? (
        <div className="overflow-hidden rounded-xl border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Record</TableHead>
                <TableHead>Details</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {a.rows.map((row, i) => (
                <TableRow key={row.id + i}>
                  <TableCell className="whitespace-normal">
                    <div className="font-medium text-brand [&_a]:underline [&_a]:underline-offset-4 [&_a:hover]:text-foreground">
                      {row.kind === "asset" ? (
                        <Link to="/assets/$assetId" params={{ assetId: row.id }}>
                          {row.title}
                        </Link>
                      ) : row.kind === "stock" ? (
                        <Link to="/inventory/$itemId" params={{ itemId: row.id }}>
                          {row.title}
                        </Link>
                      ) : (
                        <Link to="/licenses/$licenseId" params={{ licenseId: row.id }}>
                          {row.title}
                        </Link>
                      )}
                    </div>
                    {row.date && <span className="text-xs text-muted-foreground">{row.date}</span>}
                  </TableCell>
                  <TableCell className="whitespace-normal">
                    {row.detail}
                    {row.cost && <p className="text-xs text-muted-foreground">{row.cost}</p>}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : (
        <p>No matching records. Check the filters or try a broader question.</p>
      )}
      {a.count > a.rows.length && (
        <p className="text-sm text-muted-foreground">
          Showing the first {a.rows.length} records. Totals include every match.
        </p>
      )}
    </>
  );
}
