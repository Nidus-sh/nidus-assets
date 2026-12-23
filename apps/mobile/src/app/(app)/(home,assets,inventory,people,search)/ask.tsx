import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import type { FunctionReturnType } from "convex/server";
import { Stack, useRouter } from "expo-router";
import { useState } from "react";
import { ActionRow, ErrorNote, Field, FormScreen, InfoRow, Loading, NavRow, Note, Section } from "~/components/ui";
import { errorMessage, useAction, useLive } from "~/lib/data";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";

export { RouteError as ErrorBoundary } from "~/components/ui";

export default function AskScreen() {
  const { can, access } = useSession();
  const allowed = can("assets.read") || can("inventory.read");
  const status = useLive(api.askData.status, allowed ? {} : "skip");
  if (!access || (allowed && status.status === "loading")) return <Loading />;
  return (
    <>
      <Stack.Screen options={{ title: "Ask Nidus" }} />
      {status.data?.enabled ? (
        <Questions
          key={access.user?.id + "-" + status.data.version}
          examples={status.data.examples}
          provider={status.data.provider}
          version={status.data.version}
        />
      ) : (
        <FormScreen>
          <Note>{status.error ?? "Ask Nidus is unavailable for this account."}</Note>
        </FormScreen>
      )}
    </>
  );
}

function Questions({ provider, version, examples }: { provider: string; version: number; examples: string[] }) {
  const ask = useAction(api.ask.ask);
  const router = useRouter();
  const [text, setText] = useState("");
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<{ question: string; answer: FunctionReturnType<typeof api.ask.ask> }>();
  const [licenseId, setLicenseId] = useState<Id<"softwareLicenses">>();
  const selected = useLive(api.licenses.get, licenseId ? { licenseId } : "skip");
  const a = result?.answer;
  function fill(value: string) {
    setText(value);
    setRevision((i) => i + 1);
  }
  async function submit() {
    const question = text.trim();
    if (!question || busy) return;
    setBusy(true);
    setResult(undefined);
    setError("");
    try {
      const answer = await ask({ question, version });
      setResult({ question, answer });
      fill("");
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  if (licenseId) {
    const license = selected.data?.license;
    return (
      <FormScreen>
        <Section title={license?.name ?? "Software license"}>
          {selected.status === "loading" ? <Note>Loading…</Note> : null}
          {selected.error ? <ErrorNote message={selected.error} /> : null}
          {license ? (
            <>
              <InfoRow label="Vendor" value={license.vendor ?? "Unknown"} />
              <InfoRow label="Assigned seats" value={String(license.seatsUsed)} />
              <InfoRow label="Renewal" value={license.renewalDay ?? "No date"} />
              <InfoRow label="Owner" value={license.ownerName ?? "Unassigned"} />
            </>
          ) : null}
          <ActionRow label="Back to answer" onPress={() => setLicenseId(undefined)} />
        </Section>
      </FormScreen>
    );
  }
  return (
    <FormScreen>
      <Section title="Ask a question">
        <Field
          key={revision}
          defaultValue={text}
          placeholder={examples[0] ?? "Ask about inventory"}
          maxLength={600}
          onChangeText={setText}
          editable={!busy}
        />
        <Note>{`${provider} receives your question. Matching records stay in Nidus.`}</Note>
        <ActionRow
          label={busy ? "Checking records…" : "Ask Nidus"}
          disabled={busy || !text.trim()}
          onPress={() => void submit()}
        />
      </Section>
      {error ? <ErrorNote message={error} /> : null}
      {result && a ? (
        <>
          <Section title={result.question}>
            <InfoRow label={a.heading} value={String(a.count)} />
            {a.filters ? <Note>{a.filters}</Note> : null}
            {a.notes.map((note) => (
              <Note key={note}>{note}</Note>
            ))}
            {a.groups.map((g) => (
              <InfoRow key={g.label} label={g.label} value={String(g.count)} />
            ))}
            <ActionRow label="Clear answer" onPress={() => setResult(undefined)} />
          </Section>
          <Section title={a.count > a.rows.length ? "First 50 matches" : "Matches"}>
            {a.rows.length === 0 ? <Note>No matches. Try a broader question.</Note> : null}
            {a.rows.map((r, i) => (
              <NavRow
                key={r.id + i}
                title={r.title}
                subtitle={[r.detail, r.date, r.cost].filter(Boolean).join(" · ")}
                onPress={
                  r.kind === "license"
                    ? () => setLicenseId(r.id as Id<"softwareLicenses">)
                    : () => router.push(r.kind === "asset" ? routes.asset(r.id) : routes.stock(r.id))
                }
              />
            ))}
          </Section>
        </>
      ) : !busy ? (
        <Section title="Try a question">
          {examples.map((example) => (
            <ActionRow key={example} label={example} onPress={() => fill(example)} />
          ))}
        </Section>
      ) : null}
    </FormScreen>
  );
}
