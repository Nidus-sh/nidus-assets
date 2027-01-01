import { OrderInvoice } from "~/components/order-invoice";
import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { Row } from "@expo/ui";
import { useConvex } from "convex/react";
import * as DocumentPicker from "expo-document-picker";
import { File, Paths } from "expo-file-system";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Alert, Linking, Share } from "react-native";
import { RecordProjects } from "~/components/record-projects";
import { toolbarIcons } from "~/components/toolbar";
import { ActionRow, Field, FormScreen, InfoRow, Loading, Message, NavRow, Note, Section, SectionFooter } from "~/components/ui";
import { errorMessage, useLive, useMutation, useRun } from "~/lib/data";
import { uploadToSignedUrl } from "~/lib/files";
import { formatDate, formatMoney, formatUtcDate } from "~/lib/format";
import { readByLabel, readOnDevice, READ_BY, unavailableReason } from "~/lib/invoice-read";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";
import { useTheme } from "~/lib/theme";

export { RouteError as ErrorBoundary } from "~/components/ui";

export default function InvoiceDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const invoiceId = id as Id<"invoices">;
  const router = useRouter();
  const convex = useConvex();
  const theme = useTheme();
  const { can } = useSession();
  const { run } = useRun();
  const invoice = useLive(api.invoices.get, { invoiceId });
  const readState = useLive(api.invoiceImport.latest, { invoiceId });
  const categories = useLive(api.categories.list, {});
  const link = useMutation(api.invoices.link);
  const unlink = useMutation(api.invoices.unlink);
  const replaceFile = useMutation(api.invoices.replaceFile);
  const uploadUrl = useMutation(api.invoices.generateUploadUrl);
  const startRead = useMutation(api.invoiceImport.start);
  const saveDeviceRead = useMutation(api.invoiceImport.saveDeviceRead);
  const [linkTag, setLinkTag] = useState("");
  const [progress, setProgress] = useState<string | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [formKey, setFormKey] = useState(0);
  const openReviewWhenReady = useRef(false);
  const canWrite = can("assets.write") || can("inventory.write");
  const extraction = readState.data?.extraction ?? null;

  // A read that just finished opens the review.
  useEffect(() => {
    if (openReviewWhenReady.current && extraction?.status === "ready") {
      openReviewWhenReady.current = false;
      if (!invoice.data?.hasPurchaseOrder) router.push({ pathname: "/invoice-review", params: { invoiceId, mode: "read" } });
    }
  }, [extraction?.status, invoiceId, invoice.data?.hasPurchaseOrder, router]);

  if (invoice.status === "loading") return <Loading />;
  if (invoice.status === "error") return <Message icon="warning" title="Couldn't load" message={invoice.error} />;
  if (!invoice.data) return <Message icon="document" title="Invoice not found" />;
  const inv = invoice.data;
  const deviceReason = unavailableReason();

  async function readHere() {
    if (!inv.url) return;
    setReadError(null);
    setProgress("Opening the invoice…");
    try {
      const file = new File(Paths.cache, `invoice-${invoiceId}`);
      if (file.exists) file.delete();
      const downloaded = await File.downloadFileAsync(inv.url, file);
      const all = (categories.data?.categories ?? []).filter((c) => !c.isArchived);
      const read = await readOnDevice(
        downloaded.uri,
        inv.contentType,
        { asset: all.filter((c) => c.kind !== "stock").map((c) => c.name), stock: all.filter((c) => c.kind !== "asset").map((c) => c.name) },
        setProgress,
      );
      setProgress("Saving…");
      openReviewWhenReady.current = true;
      await saveDeviceRead({ invoiceId, readBy: READ_BY, read: read as never });
    } catch (error) {
      setReadError(errorMessage(error));
    } finally {
      setProgress(null);
    }
  }

  async function replace() {
    const result = await DocumentPicker.getDocumentAsync({ type: ["application/pdf", "image/jpeg", "image/png", "image/webp"], copyToCacheDirectory: true });
    if (result.canceled) return;
    const picked = result.assets[0];
    await run(async () => {
      const { uploadUrl: url } = await uploadUrl({});
      const contentType = picked.mimeType ?? "application/pdf";
      const storageId = await uploadToSignedUrl(url, picked.uri, contentType);
      await replaceFile({ invoiceId, storageId, fileName: picked.name, contentType });
    });
  }

  async function linkByTag() {
    await run(async () => {
      const result = await convex.query(api.scan.identify, { code: linkTag });
      const hit = result.matches.find((match) => match.kind === "asset");
      if (!hit || hit.kind !== "asset") throw new Error(`No asset has the tag ${linkTag}.`);
      await link({ invoiceId, assetId: hit.assetId });
      setLinkTag("");
      setFormKey((key) => key + 1);
    }, "Couldn't link");
  }

  const reading = !!progress || extraction?.status === "reading";
  const applied = extraction?.appliedSummary as { assets?: number; linked?: number; stockLines?: number } | null;

  return (
    <>
      <Stack.Screen options={{ title: inv.invoiceNumber ?? "Invoice", headerLargeTitle: false }} />
      {canWrite ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Menu icon={toolbarIcons.more()} accessibilityLabel="More">
            <Stack.Toolbar.MenuAction icon={toolbarIcons.edit()} onPress={() => router.push({ pathname: "/invoice-details", params: { invoiceId } })}>
              Edit details
            </Stack.Toolbar.MenuAction>
            <Stack.Toolbar.MenuAction onPress={() => router.push({ pathname: "/invoice-name", params: { invoiceId } })}>Rename or renumber</Stack.Toolbar.MenuAction>
            <Stack.Toolbar.MenuAction icon={toolbarIcons.copy()} onPress={() => void replace()}>
              Replace file
            </Stack.Toolbar.MenuAction>
          </Stack.Toolbar.Menu>
        </Stack.Toolbar>
      ) : null}
      <FormScreen key={formKey}>
        <Section>
          <InfoRow label="Number" value={inv.invoiceNumber ?? "—"} />
          {inv.vendor ? <InfoRow label="Vendor" value={inv.vendor} /> : null}
          {inv.invoiceDate ? <InfoRow label="Date" value={formatUtcDate(inv.invoiceDate)} /> : null}
          {inv.amountMinor != null ? <InfoRow label="Amount" value={formatMoney(inv.amountMinor, inv.currency ?? "USD")} /> : null}
          <InfoRow label="File" value={inv.fileName} />
          <InfoRow label="Added" value={formatDate(inv.createdAt)} />
          {inv.url ? <NavRow icon="pdf" title="Open invoice" onPress={() => void Linking.openURL(inv.url!)} /> : null}
          {inv.url ? <NavRow icon="share" title="Share" onPress={() => void Share.share({ url: inv.url!, message: inv.url! })} /> : null}
        </Section>

        <OrderInvoice invoiceId={invoiceId} linked={inv.hasPurchaseOrder} />
        <Section title="Items on this invoice">
          {progress ? <NavRow icon="sparkles" title={progress} subtitle="On this device. The file is not sent anywhere to be read." /> : null}
          {!progress && extraction?.status === "reading" ? (
            <NavRow icon="clock" title={`Reading${readByLabel(extraction.readBy) ? ` with ${readByLabel(extraction.readBy)}` : ""}… This usually takes under a minute.`} />
          ) : null}
          {!reading && extraction?.status === "failed" ? <NavRow icon="warning" iconColor={theme.warning} title={extraction.error ?? "The invoice could not be read."} /> : null}
          {!reading && extraction?.status === "applied" ? (
            <NavRow
              icon="checkCircle"
              iconColor={theme.success}
              title={`Confirmed ${formatDate(extraction.createdAt)}: ${applied?.assets ?? 0} assets created, ${applied?.linked ?? 0} linked, ${applied?.stockLines ?? 0} stock lines received.`}
            />
          ) : null}
          {!inv.hasPurchaseOrder && !reading && extraction?.status === "ready" && extraction.result ? (
            <NavRow
              title={`Review ${extraction.result.lines.length} ${extraction.result.lines.length === 1 ? "line" : "lines"}`}
              subtitle={readByLabel(extraction.readBy) ? `Read by ${readByLabel(extraction.readBy)}` : undefined}
              onPress={canWrite ? () => router.push({ pathname: "/invoice-review", params: { invoiceId, mode: "read" } }) : undefined}
            />
          ) : null}
          {readError ? <NavRow icon="warning" iconColor={theme.danger} title={readError} /> : null}
          {canWrite && !reading ? (
            <>
              {!deviceReason ? (
                <ActionRow icon="sparkles" label={extraction ? "Read again on this device" : "Read on this device"} disabled={!inv.url} onPress={() => void readHere()} />
              ) : null}
              {readState.data?.enabled ? (
                <ActionRow
                  icon="sparkles"
                  label={extraction ? "Read again with your company's AI" : "Read with your company's AI"}
                  onPress={() =>
                    void run(async () => {
                      openReviewWhenReady.current = true;
                      await startRead({ invoiceId });
                    }, "Couldn't start the read")
                  }
                />
              ) : null}
              {!inv.hasPurchaseOrder ? <ActionRow
                icon="list"
                label={extraction?.status === "applied" ? "Add more items by hand" : "Add items by hand"}
                onPress={() => router.push({ pathname: "/invoice-review", params: { invoiceId, mode: "hand" } })}
              /> : null}
            </>
          ) : null}
          {canWrite && !reading && (!extraction || extraction.status === "failed") ? (
            <SectionFooter>
              <Note>
                {deviceReason
                  ? readState.data?.enabled
                    ? `${deviceReason} You can still read it with your company's AI.`
                    : deviceReason
                  : "Apple Intelligence reads the vendor, totals and line items on this device, without sending the file anywhere. You check each line before anything is created."}
              </Note>
            </SectionFooter>
          ) : null}
        </Section>

        <Section title="Assets">
          {inv.assets.map((asset) => (
            <NavRow
              key={asset.id}
              icon="assets"
              title={asset.name}
              value={asset.assetTag}
              onPress={() =>
                Alert.alert(asset.name, asset.assetTag, [
                  { text: "Open asset", onPress: () => router.push(routes.asset(asset.id)) },
                  ...(can("assets.write") && !asset.fromOrder ? [{ text: "Unlink", style: "destructive" as const, onPress: () => void run(() => unlink({ invoiceId, assetId: asset.id })) }] : []),
                  { text: "Cancel", style: "cancel" as const },
                ])
              }
            />
          ))}
          {can("assets.write") ? (
            <Row spacing={8} alignment="center">
              <Field placeholder="Link asset by tag" autoCapitalize="characters" autoCorrect={false} onChangeText={setLinkTag} onSubmitEditing={() => void linkByTag()} />
              <ActionRow icon="link" label="Link" disabled={!linkTag.trim()} onPress={() => void linkByTag()} />
            </Row>
          ) : null}
        </Section>

        <RecordProjects kind="invoice" targetId={invoiceId} />

        <Section title="Stock">
          {inv.stock.map((item) => (
            <NavRow
              key={item.id}
              icon="inventory"
              title={item.name}
              value={item.sku}
              onPress={() =>
                Alert.alert(item.name, item.sku, [
                  { text: "Open stock item", onPress: () => router.push(routes.stock(item.id)) },
                  ...(can("inventory.write") && !item.fromOrder ? [{ text: "Unlink", style: "destructive" as const, onPress: () => void run(() => unlink({ invoiceId, stockItemId: item.id })) }] : []),
                  { text: "Cancel", style: "cancel" as const },
                ])
              }
            />
          ))}
          {can("inventory.write") ? (
            <ActionRow icon="add" label="Link stock item" onPress={() => router.push({ pathname: "/stock-picker", params: { purpose: "invoice", invoiceId } })} />
          ) : null}
        </Section>
      </FormScreen>
    </>
  );
}
