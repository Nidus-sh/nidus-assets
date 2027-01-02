import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { VENDOR_KINDS, VENDOR_KIND_LABELS, type VendorKind } from "@itam/shared";
import { Picker } from "@expo/ui";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { SheetHeader } from "~/components/sheet";
import { ErrorNote, Field, FormScreen, Loading, Section, SelectPicker } from "~/components/ui";
import { errorMessage, useLive, useMutation } from "~/lib/data";

export default function VendorFormSheet() {
  const { vendorId } = useLocalSearchParams<{ vendorId?: string }>();
  const router = useRouter();
  const existing = useLive(api.vendors.get, vendorId ? { vendorId: vendorId as Id<"vendors"> } : "skip");
  const create = useMutation(api.vendors.create);
  const update = useMutation(api.vendors.update);

  const [initialized, setInitialized] = useState(!vendorId);
  const [name, setName] = useState("");
  const [kind, setKind] = useState<VendorKind>("hardware");
  const [aliasesText, setAliasesText] = useState("");
  const [accountNumber, setAccountNumber] = useState("");
  const [paymentTerms, setPaymentTerms] = useState("");
  const [website, setWebsite] = useState("");
  const [supportUrl, setSupportUrl] = useState("");
  const [rmaPortalUrl, setRmaPortalUrl] = useState("");
  const [contactName, setContactName] = useState("");
  const [contactEmail, setContactEmail] = useState("");
  const [contactPhone, setContactPhone] = useState("");
  const [supportEmail, setSupportEmail] = useState("");
  const [supportPhone, setSupportPhone] = useState("");
  const [rmaInstructions, setRmaInstructions] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!vendorId || initialized || !existing.data) return;
    const v = existing.data.vendor;
    setName(v.name);
    setKind(v.kind as VendorKind);
    setAliasesText(v.aliases.join(", "));
    setAccountNumber(v.accountNumber ?? "");
    setPaymentTerms(v.paymentTerms ?? "");
    setWebsite(v.website ?? "");
    setSupportUrl(v.supportUrl ?? "");
    setRmaPortalUrl(v.rmaPortalUrl ?? "");
    setContactName(v.contactName ?? "");
    setContactEmail(v.contactEmail ?? "");
    setContactPhone(v.contactPhone ?? "");
    setSupportEmail(v.supportEmail ?? "");
    setSupportPhone(v.supportPhone ?? "");
    setRmaInstructions(v.rmaInstructions ?? "");
    setNotes(v.notes ?? "");
    setInitialized(true);
  }, [existing.data, initialized, vendorId]);

  if (vendorId && !initialized) return <Loading />;

  async function save() {
    if (!name.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const aliases = aliasesText
        .split(/[,\n]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const payload = {
        name: name.trim(),
        kind,
        aliases: aliases.length > 0 ? aliases : undefined,
        accountNumber: accountNumber.trim() || undefined,
        paymentTerms: paymentTerms.trim() || undefined,
        website: website.trim() || undefined,
        supportUrl: supportUrl.trim() || undefined,
        rmaPortalUrl: rmaPortalUrl.trim() || undefined,
        contactName: contactName.trim() || undefined,
        contactEmail: contactEmail.trim() || undefined,
        contactPhone: contactPhone.trim() || undefined,
        supportEmail: supportEmail.trim() || undefined,
        supportPhone: supportPhone.trim() || undefined,
        rmaInstructions: rmaInstructions.trim() || undefined,
        notes: notes.trim() || undefined,
      };
      if (vendorId) {
        await update({ vendorId: vendorId as Id<"vendors">, ...payload });
      } else {
        await create(payload);
      }
      router.back();
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <SheetHeader
        title={vendorId ? "Edit vendor" : "Add vendor"}
        confirm="Save"
        disabled={!name.trim()}
        busy={busy}
        onConfirm={() => void save()}
      />
      <FormScreen>
        <Section title="Vendor">
          <Field label="Name" placeholder="Dell Technologies" defaultValue={name} onChangeText={setName} />
          <SelectPicker
            accessibilityLabel="Type"
            selectedValue={kind}
            onValueChange={(v) => setKind(v as VendorKind)}
          >
            {VENDOR_KINDS.map((k) => (
              <Picker.Item key={k} label={`Type: ${VENDOR_KIND_LABELS[k]}`} value={k} />
            ))}
          </SelectPicker>
          <Field label="Account number" placeholder="Optional" defaultValue={accountNumber} onChangeText={setAccountNumber} />
          <Field label="Payment terms" placeholder="Net 30" defaultValue={paymentTerms} onChangeText={setPaymentTerms} />
          <Field label="Aliases (comma-separated)" placeholder="Dell, Dell depot" defaultValue={aliasesText} onChangeText={setAliasesText} />
        </Section>

        <Section title="Portals & contacts">
          <Field label="Website" placeholder="https://www.dell.com" defaultValue={website} autoCapitalize="none" onChangeText={setWebsite} />
          <Field label="Support portal" placeholder="https://..." defaultValue={supportUrl} autoCapitalize="none" onChangeText={setSupportUrl} />
          <Field label="RMA portal" placeholder="https://..." defaultValue={rmaPortalUrl} autoCapitalize="none" onChangeText={setRmaPortalUrl} />
          <Field label="Account rep" placeholder="Optional" defaultValue={contactName} onChangeText={setContactName} />
          <Field label="Rep email" placeholder="Optional" defaultValue={contactEmail} autoCapitalize="none" keyboardType="email-address" onChangeText={setContactEmail} />
          <Field label="Rep phone" placeholder="Optional" defaultValue={contactPhone} onChangeText={setContactPhone} />
          <Field label="Support email" placeholder="Optional" defaultValue={supportEmail} autoCapitalize="none" keyboardType="email-address" onChangeText={setSupportEmail} />
          <Field label="Support phone" placeholder="Optional" defaultValue={supportPhone} onChangeText={setSupportPhone} />
        </Section>

        <Section title="RMA instructions & notes">
          <Field label="RMA instructions" placeholder="Packaging rules, advance replacement steps…" defaultValue={rmaInstructions} multiline onChangeText={setRmaInstructions} />
          <Field label="Notes" placeholder="Optional" defaultValue={notes} multiline onChangeText={setNotes} />
        </Section>

        <ErrorNote message={error} />
      </FormScreen>
    </>
  );
}
