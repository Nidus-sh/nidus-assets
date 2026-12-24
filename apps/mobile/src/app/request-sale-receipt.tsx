import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { SheetHeader } from "~/components/sheet";
import { ActionRow, ErrorNote, Field, FormScreen, InfoRow, Note, PrimaryButton, Section, SectionFooter } from "~/components/ui";
import { errorMessage, useMutation } from "~/lib/data";
import { routes } from "~/lib/routes";

/** Request or collect an in-person sale receipt for an already-recorded asset sale. */
export default function RequestSaleReceiptSheet() {
  const params = useLocalSearchParams<{
    disposalId: string;
    assetName?: string;
    buyerName?: string;
    buyerEmail?: string;
    buyerHasAccount?: string;
  }>();
  const router = useRouter();
  const requestSale = useMutation(api.receipts.requestSale);
  const [email, setEmail] = useState(params.buyerEmail ?? "");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const disposalId = params.disposalId as Id<"assetDisposals">;
  const trimmedEmail = email.trim();
  const buyerHasAccount = params.buyerHasAccount === "1";

  async function submit(signInPerson: boolean) {
    setBusy(true);
    setError(null);
    try {
      const created = await requestSale({
        disposalId,
        buyerEmail: trimmedEmail || undefined,
        note: note.trim() || undefined,
        signInPerson,
      });
      if (signInPerson) {
        router.replace({ pathname: "/sign-receipt/[id]", params: { id: created.receiptId, mode: "inPerson" } });
      } else {
        router.back();
        router.push(routes.receipt(created.receiptId));
      }
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <SheetHeader title="Sale receipt" />
      <FormScreen>
        <Section>
          {params.assetName ? <InfoRow label="Asset" value={params.assetName} /> : null}
          {params.buyerName ? <InfoRow label="Buyer" value={params.buyerName} /> : null}
        </Section>
        <Section title="Delivery">
          <Field
            label="Buyer email"
            placeholder="Personal or work email"
            defaultValue={email}
            onChangeText={setEmail}
            keyboardType="email-address"
            autoCapitalize="none"
            autoCorrect={false}
          />
          <Field
            placeholder="Note for the buyer (optional)"
            multiline
            defaultValue={note}
            onChangeText={setNote}
          />
          <SectionFooter>
            <Note>
              {trimmedEmail
                ? `A signed PDF copy goes to ${trimmedEmail} after signing.`
                : buyerHasAccount
                  ? "They can sign this receipt in Nidus, or add an email to send a signing link."
                  : "Add an email to send a signing link, or have the buyer sign on this device."}
            </Note>
          </SectionFooter>
        </Section>
        <ErrorNote message={error} />
        <Section>
          <PrimaryButton
            label={busy ? "Creating…" : "Hand over and sign here"}
            disabled={busy}
            onPress={() => void submit(true)}
          />
          <ActionRow
            icon="mail"
            label={trimmedEmail ? "Email signing link instead" : "Request signature in Nidus"}
            disabled={busy || (!trimmedEmail && !buyerHasAccount)}
            onPress={() => void submit(false)}
          />
        </Section>
      </FormScreen>
    </>
  );
}
