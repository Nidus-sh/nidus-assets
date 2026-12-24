import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { SheetHeader } from "~/components/sheet";
import { Field, FormScreen, NavRow, Section } from "~/components/ui";
import { useLive, useMutation, useRun } from "~/lib/data";
import { formatTicketNumber, ticketingProviderLabel } from "~/lib/ticketing";

/** Link an invoice or a support ticket to a project. */
export default function ProjectLinkSheet() {
  const { projectId, kind } = useLocalSearchParams<{ projectId: string; kind: "invoice" | "ticket" }>();
  const router = useRouter();
  const link = useMutation(api.projects.link);
  const { run } = useRun();
  const [term, setTerm] = useState("");
  const [debounced, setDebounced] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(term.trim()), 300);
    return () => clearTimeout(timer);
  }, [term]);
  const invoices = useLive(api.invoices.search, kind === "invoice" && debounced ? { query: debounced } : "skip");
  const tickets = useLive(api.projects.ticketOptions, kind === "ticket" ? { search: debounced || undefined } : "skip");
  const options =
    kind === "invoice"
      ? (invoices.data?.invoices ?? []).slice(0, 20).map((row) => ({ id: row.id as string, title: row.invoiceNumber ?? row.fileName, detail: row.vendor ?? row.fileName }))
      : (tickets.data?.tickets ?? []).map((row) => ({
          id: row.id as string,
          title: formatTicketNumber(row.externalTicketId ?? row.number, row.provider),
          detail: `${ticketingProviderLabel(row.provider, row.providerLabel)} · ${row.subject} · ${row.status}`,
        }));
  return (
    <>
      <SheetHeader title={kind === "invoice" ? "Link an invoice" : "Link a ticket"} />
      <FormScreen>
        <Section>
          <Field placeholder={kind === "invoice" ? "Invoice number or vendor" : "Subject or ticket number"} autoCorrect={false} onChangeText={setTerm} autoFocus />
          {options.length === 0 ? <NavRow title={!debounced && kind === "invoice" ? "Search for an invoice by number or vendor." : "Nothing found."} /> : null}
          {options.map((option) => (
            <NavRow
              key={option.id}
              title={option.title}
              subtitle={option.detail}
              onPress={() =>
                void run(async () => {
                  await link({ projectId: projectId as Id<"projects">, kind, targetId: option.id });
                  router.back();
                })
              }
            />
          ))}
        </Section>
      </FormScreen>
    </>
  );
}
