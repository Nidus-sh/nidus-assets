import { api } from "@itam/convex/api";
import { TICKETING_PROVIDER_LABELS, TICKETING_PROVIDER_META, TICKETING_PROVIDERS, type TicketingProvider } from "@itam/shared";
import { Picker } from "@expo/ui";
import { useAction } from "convex/react";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { SheetHeader } from "~/components/sheet";
import { ErrorNote, Field, FormScreen, Note, Section, SectionFooter } from "~/components/ui";
import { errorMessage, useLive } from "~/lib/data";
import { isTicketingProvider } from "~/lib/ticketing";

/** Link a support ticket from any ticketing provider to an asset by its number, key, or link. */
export default function LinkTicketSheet() {
  const params = useLocalSearchParams<{ assetTag?: string; provider?: string }>();
  const router = useRouter();
  const overview = useLive(api.support.overview, {});
  const link = useAction(api.support.linkManual);
  const initialProvider: TicketingProvider = isTicketingProvider(params.provider) ? params.provider : "freshdesk";
  const [provider, setProvider] = useState<TicketingProvider>(initialProvider);
  const [providerTouched, setProviderTouched] = useState(isTicketingProvider(params.provider));
  const [ticket, setTicket] = useState("");
  const [subject, setSubject] = useState("");
  const [tag, setTag] = useState(params.assetTag ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const connected = overview.status === "ready" ? (overview.data.connectedProviders ?? []) : [];

  useEffect(() => {
    if (providerTouched || connected.length === 0) return;
    setProvider(connected[0].provider);
  }, [connected, providerTouched]);

  const providerOptions: ReadonlyArray<{ provider: TicketingProvider; label: string }> =
    connected.length > 0
      ? connected.map((item) => ({ provider: item.provider, label: item.label }))
      : TICKETING_PROVIDERS.map((id) => ({ provider: id, label: TICKETING_PROVIDER_LABELS[id] }));

  const meta = TICKETING_PROVIDER_META[provider];

  return (
    <>
      <SheetHeader
        title="Link ticket"
        confirm="Link"
        busy={busy}
        disabled={!ticket.trim() || !tag.trim()}
        onConfirm={() =>
          void (async () => {
            setBusy(true);
            setError(null);
            try {
              await link({
                provider,
                externalTicketId: ticket.trim(),
                freshdeskTicketId: ticket.trim(),
                subject: subject.trim() || undefined,
                assetTag: tag.trim(),
              });
              router.back();
            } catch (caught) {
              setError(errorMessage(caught));
            } finally {
              setBusy(false);
            }
          })()
        }
      />
      <FormScreen>
        <Section>
          {providerOptions.length > 1 ? (
            <Picker
              selectedValue={provider}
              onValueChange={(value) => {
                setProviderTouched(true);
                setProvider(String(value) as TicketingProvider);
              }}
            >
              {providerOptions.map((option) => (
                <Picker.Item key={option.provider} label={`Provider: ${option.label}`} value={option.provider} />
              ))}
            </Picker>
          ) : null}
          <Field
            placeholder={meta.ticketIdPlaceholder}
            keyboardType="url"
            autoCapitalize="none"
            autoCorrect={false}
            onChangeText={setTicket}
            autoFocus
          />
          <Field placeholder="Subject (optional)" onChangeText={setSubject} />
          <Field placeholder="Asset tag" defaultValue={params.assetTag ?? ""} autoCapitalize="characters" onChangeText={setTag} />
          <SectionFooter>
            <Note>{`Enter a ${meta.label} ticket ID, key, or link.`}</Note>
          </SectionFooter>
        </Section>
        <ErrorNote message={error} />
      </FormScreen>
    </>
  );
}
