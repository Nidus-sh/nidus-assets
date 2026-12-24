import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import type { TicketingProvider } from "@itam/shared";
import { Picker } from "@expo/ui";
import { useAction } from "convex/react";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { Alert, Linking } from "react-native";
import { SheetHeader } from "~/components/sheet";
import { ErrorNote, Field, FormScreen, Loading, Message, Note, Section, SectionFooter } from "~/components/ui";
import { errorMessage, useLive } from "~/lib/data";
import { formatTicketNumber, isTicketingProvider, openInProviderLabel } from "~/lib/ticketing";

/** Open a new support ticket linked to an asset in any connected ticketing provider. */
export default function CreateTicketSheet() {
  const params = useLocalSearchParams<{ assetId: string; assetTag?: string; assetName?: string; provider?: string }>();
  const assetId = params.assetId as Id<"assets">;
  const router = useRouter();
  const support = useLive(api.support.forAsset, assetId ? { assetId } : "skip");
  const createTicket = useAction(api.support.createTicket);

  const defaultSubject = [params.assetTag ? `[${params.assetTag}]` : null, params.assetName].filter(Boolean).join(" ");
  const [provider, setProvider] = useState<TicketingProvider>(
    isTicketingProvider(params.provider) ? params.provider : "freshdesk",
  );
  const [providerTouched, setProviderTouched] = useState(isTicketingProvider(params.provider));
  const [subject, setSubject] = useState(defaultSubject);
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const providers = (support.status === "ready" ? support.data.connectedProviders : []).filter((p) => p.supportsCreate);

  useEffect(() => {
    if (providerTouched || providers.length === 0) return;
    setProvider(providers[0].provider);
  }, [providers, providerTouched]);

  if (support.status === "loading") {
    return (
      <>
        <SheetHeader title="Open ticket" />
        <Loading />
      </>
    );
  }
  if (support.status === "error") {
    return (
      <>
        <SheetHeader title="Open ticket" />
        <Message icon="warning" title="Couldn't load" message={support.error} />
      </>
    );
  }
  if (providers.length === 0) {
    return (
      <>
        <SheetHeader title="Open ticket" />
        <Message
          icon="info"
          title="No ticketing provider ready"
          message="Connect a ticketing provider in Admin → Integrations to create tickets from Nidus."
        />
      </>
    );
  }

  const activeProvider = providers.find((item) => item.provider === provider) ?? providers[0];

  return (
    <>
      <SheetHeader
        title="Open ticket"
        confirm="Create"
        busy={busy}
        disabled={subject.trim().length < 2}
        onConfirm={() =>
          void (async () => {
            setBusy(true);
            setError(null);
            try {
              const res = await createTicket({
                provider: activeProvider.provider,
                assetId,
                subject: subject.trim(),
                description: description.trim() || undefined,
              });
              const ticketNum = formatTicketNumber(res.externalTicketId, res.provider);
              Alert.alert(
                `Ticket ${ticketNum} created`,
                `Linked to ${params.assetTag ?? "this asset"} in ${activeProvider.label}.`,
                [
                  ...(res.url
                    ? [
                        {
                          text: openInProviderLabel(res.provider, activeProvider.label),
                          onPress: () => {
                            void Linking.openURL(res.url!);
                            router.back();
                          },
                        },
                      ]
                    : []),
                  { text: "Done", onPress: () => router.back() },
                ],
              );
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
          {providers.length > 1 ? (
            <Picker
              selectedValue={activeProvider.provider}
              onValueChange={(value) => {
                setProviderTouched(true);
                setProvider(String(value) as TicketingProvider);
              }}
            >
              {providers.map((item) => (
                <Picker.Item key={item.provider} label={`Provider: ${item.label}`} value={item.provider} />
              ))}
            </Picker>
          ) : null}
          <Field
            label="Subject"
            placeholder="Describe the issue"
            defaultValue={defaultSubject}
            onChangeText={setSubject}
            autoFocus
          />
          <Field
            label="Details"
            placeholder="Optional details"
            onChangeText={setDescription}
            multiline
          />
          <SectionFooter>
            <Note>{`Opens a ticket in ${activeProvider.label} and links it to ${params.assetTag ?? "this asset"}.`}</Note>
          </SectionFooter>
        </Section>
        <ErrorNote message={error} />
      </FormScreen>
    </>
  );
}
