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

type AskAnswer = FunctionReturnType<typeof api.ask.ask>;
type Turn =
  | { id: string; question: string; answer: AskAnswer }
  | { id: string; question: string; error: string };

export default function AskScreen() {
  const { can, access } = useSession();
  const allowed = can("assets.read") || can("inventory.read") || can("projects.read");
  const status = useLive(api.askData.status, allowed ? {} : "skip");
  if (!access || (allowed && status.status === "loading")) return <Loading />;
  return (
    <>
      <Stack.Screen options={{ title: "GUS" }} />
      {status.data?.enabled ? (
        <Chat
          key={access.user?.id + "-" + status.data.version}
          examples={status.data.examples}
          capabilities={status.data.capabilities}
          provider={status.data.provider}
          version={status.data.version}
        />
      ) : (
        <FormScreen>
          <Note>{status.error ?? "GUS is unavailable for this account."}</Note>
        </FormScreen>
      )}
    </>
  );
}

function Chat({
  provider,
  version,
  examples,
  capabilities,
}: {
  provider: string;
  version: number;
  examples: string[];
  capabilities: string[];
}) {
  const ask = useAction(api.ask.ask);
  const router = useRouter();
  const [text, setText] = useState("");
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [licenseId, setLicenseId] = useState<Id<"softwareLicenses">>();
  const [contractId, setContractId] = useState<Id<"contracts">>();
  const selectedLicense = useLive(api.licenses.get, licenseId ? { licenseId } : "skip");
  const selectedContract = useLive(api.contracts.get, contractId ? { contractId } : "skip");

  function clearInput() {
    setText("");
    setRevision((i) => i + 1);
  }

  async function submit(override?: string) {
    const question = (override ?? text).trim();
    if (!question || busy) return;
    setBusy(true);
    clearInput();
    const history = turns
      .filter((t): t is Extract<Turn, { answer: AskAnswer }> => "answer" in t && Boolean(t.answer.plan))
      .slice(-6)
      .map((t) => ({ question: t.question, plan: t.answer.plan }));
    try {
      const answer = await ask({ question, version, ...(history.length ? { history } : {}) });
      setTurns((prev) => [...prev, { id: String(Date.now()), question, answer }]);
    } catch (e) {
      setTurns((prev) => [...prev, { id: String(Date.now()), question, error: errorMessage(e) }]);
    } finally {
      setBusy(false);
    }
  }

  if (licenseId) {
    const license = selectedLicense.data?.license;
    return (
      <FormScreen>
        <Section title={license?.name ?? "Software license"}>
          {selectedLicense.status === "loading" ? <Note>Loading…</Note> : null}
          {selectedLicense.error ? <ErrorNote message={selectedLicense.error} /> : null}
          {license ? (
            <>
              <InfoRow label="Vendor" value={license.vendor ?? "Unknown"} />
              <InfoRow label="Assigned seats" value={String(license.seatsUsed)} />
              <InfoRow label="Renewal" value={license.renewalDay ?? "No date"} />
              <InfoRow label="Owner" value={license.ownerName ?? "Unassigned"} />
            </>
          ) : null}
          <ActionRow label="Back to chat" onPress={() => setLicenseId(undefined)} />
        </Section>
      </FormScreen>
    );
  }

  if (contractId) {
    const contract = selectedContract.data?.contract;
    return (
      <FormScreen>
        <Section title={contract?.name ?? "Contract"}>
          {selectedContract.status === "loading" ? <Note>Loading…</Note> : null}
          {selectedContract.error ? <ErrorNote message={selectedContract.error} /> : null}
          {contract ? (
            <>
              <InfoRow label="Vendor" value={contract.vendor ?? "Unknown"} />
              <InfoRow label="Type" value={contract.kind} />
              <InfoRow label="Ends" value={contract.endDay ?? "No end date"} />
              <InfoRow label="Owner" value={contract.ownerName ?? "Unassigned"} />
            </>
          ) : null}
          <ActionRow label="Back to chat" onPress={() => setContractId(undefined)} />
        </Section>
      </FormScreen>
    );
  }

  const latest = turns[turns.length - 1];
  const followUps = latest && "answer" in latest ? latest.answer.suggestions : [];

  return (
    <FormScreen>
      {turns.length === 0 ? (
        <Section title="GUS">
          <Note>
            {`Hey! I'm GUS, your read-only IT sidekick. Ask me about ${
              capabilities.length ? capabilities.join(", ") : "your records"
            } — partial names, typos, and follow-ups all work.`}
          </Note>
        </Section>
      ) : null}

      {turns.map((turn, index) => {
        const isLatest = index === turns.length - 1;
        if ("error" in turn) {
          return (
            <Section key={turn.id} title={`You: ${turn.question}`}>
              <ErrorNote message={turn.error} />
            </Section>
          );
        }
        const a = turn.answer;
        return (
          <Section key={turn.id} title={`You: ${turn.question}`}>
            <Note>{`GUS: ${a.reply}`}</Note>
            {a.kind === "results" ? (
              <>
                <InfoRow label={a.heading} value={String(a.count)} />
                {a.filters ? <Note>{a.filters}</Note> : null}
                {a.groups.map((g) => (
                  <InfoRow key={g.label} label={g.label} value={String(g.count)} />
                ))}
                {a.notes.map((note) => (
                  <Note key={note}>{note}</Note>
                ))}
                {(isLatest ? a.rows : a.rows.slice(0, 5)).map((r, i) => (
                  <NavRow
                    key={r.id + i}
                    title={r.title}
                    subtitle={[r.detail, r.date, r.cost].filter(Boolean).join(" · ")}
                    onPress={
                      r.kind === "license"
                        ? () => setLicenseId(r.id as Id<"softwareLicenses">)
                        : r.kind === "contract"
                          ? () => setContractId(r.id as Id<"contracts">)
                          : r.kind === "project"
                            ? () => router.push(routes.project(r.id))
                            : () => router.push(r.kind === "asset" ? routes.asset(r.id) : routes.stock(r.id))
                    }
                  />
                ))}
              </>
            ) : null}
          </Section>
        );
      })}

      {followUps.length > 0 && !busy ? (
        <Section title="Follow up">
          {followUps.map((suggestion) => (
            <ActionRow key={suggestion} label={suggestion} onPress={() => void submit(suggestion)} />
          ))}
        </Section>
      ) : null}

      <Section title={turns.length ? "Reply to GUS" : "Ask GUS"}>
        <Field
          key={revision}
          defaultValue={text}
          placeholder={turns.length ? "Ask a follow-up…" : (examples[0] ?? "Ask about inventory or projects")}
          maxLength={600}
          onChangeText={setText}
          editable={!busy}
        />
        <Note>{`${provider} reads your question. Matching records stay in Nidus.`}</Note>
        <ActionRow
          label={busy ? "Digging through records…" : "Send"}
          disabled={busy || !text.trim()}
          onPress={() => void submit()}
        />
        {turns.length > 0 ? (
          <ActionRow label="New chat" disabled={busy} onPress={() => setTurns([])} />
        ) : null}
      </Section>

      {turns.length === 0 && !busy ? (
        <Section title="Try asking">
          {examples.map((example) => (
            <ActionRow key={example} label={example} onPress={() => void submit(example)} />
          ))}
        </Section>
      ) : null}
    </FormScreen>
  );
}
