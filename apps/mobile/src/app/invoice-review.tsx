import { OrderInvoice } from "~/components/order-invoice";
import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { computeWarrantyEndFromPurchase } from "@itam/shared";
import { Picker, Row, Switch } from "@expo/ui";
import { useConvex } from "convex/react";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useMemo, useState } from "react";
import { LocationPicker } from "~/components/pickers";
import { SheetHeader } from "~/components/sheet";
import { ActionRow, ErrorNote, Field, FormScreen, InfoRow, Loading, NavRow, Note, Section, SectionFooter } from "~/components/ui";
import { errorMessage, useLive } from "~/lib/data";
import { formatMoney, formatUtcDate } from "~/lib/format";
import { readByLabel } from "~/lib/invoice-read";
import { awaitPick } from "~/lib/pick-bus";
import { useSession } from "~/lib/session";
import { useTheme } from "~/lib/theme";

type Action = "createAssets" | "linkAssets" | "receiveExisting" | "receiveNew" | "skip";
const ACTION_LABELS: Record<Action, string> = {
  createAssets: "Create new assets",
  linkAssets: "Link existing assets",
  receiveExisting: "Receive into a stock item",
  receiveNew: "Create a new stock item",
  skip: "Skip",
};
const isStock = (action: Action) => action === "receiveExisting" || action === "receiveNew";
const isAsset = (action: Action) => action === "createAssets" || action === "linkAssets";
const MAX_ASSET_UNITS = 50;

type Line = {
  description: string;
  kind: string;
  quantity: number;
  unitPriceMinor: number | null;
  manufacturer: string | null;
  model: string | null;
  partNumber: string | null;
  serialNumbers: string[];
  warrantyMonths?: number | null;
  warrantyExpires?: number | null;
};
type Match = {
  existingAssets: { serial: string; assetId: string; assetTag: string; name: string }[];
  stockItem: { id: string; sku: string; name: string; exactSku: boolean } | null;
  categoryId: string | null;
};
type Unit = { tag: string; serial: string };
type Draft = {
  id: number;
  manual: boolean;
  line: Line;
  match: Match | null;
  action: Action;
  name: string;
  categoryId: string | null;
  units: Unit[];
  linkAssets: { assetId: string; assetTag: string; name: string }[];
  stockItem: { id: string; sku: string; name: string } | null;
  sku: string;
  quantity: string;
  setUnitCost: boolean;
};

/** Letters, digits and . _ / - (a tag or SKU), uppercased; empty when it can't be one. */
function code(value: string) {
  const text = value.trim().toUpperCase().replace(/\s+/g, "-");
  return /^[A-Z0-9][A-Z0-9._/-]{0,39}$/.test(text) ? text : "";
}
const lineName = (line: Line) => {
  const made = [line.manufacturer, line.model].filter(Boolean).join(" ").trim();
  return (made || line.description).slice(0, 120);
};
function unitsFor(line: Line, match: Match | null, atLeastOne: boolean): Unit[] {
  const known = new Set((match?.existingAssets ?? []).map((asset) => asset.serial));
  const serials = line.serialNumbers.filter((serial) => !known.has(serial));
  const wanted = atLeastOne ? Math.max(Math.round(line.quantity), 1) : line.kind === "asset" ? Math.round(line.quantity) - known.size : 0;
  const count = Math.min(MAX_ASSET_UNITS, Math.max(wanted, serials.length, 0));
  return Array.from({ length: count }, (_, i) => ({ tag: code(serials[i] ?? ""), serial: serials[i] ?? "" }));
}
function initialDrafts(lines: Line[], matches: Match[]): Draft[] {
  return lines.map((line, index) => {
    const match = matches[index] ?? null;
    const units = unitsFor(line, match, false);
    let action: Action = "skip";
    if (line.kind === "asset") action = units.length ? "createAssets" : match?.existingAssets.length ? "linkAssets" : "skip";
    else if (line.kind === "stock") action = match?.stockItem?.exactSku ? "receiveExisting" : "receiveNew";
    return {
      id: index,
      manual: false,
      line,
      match,
      action,
      name: lineName(line),
      categoryId: match?.categoryId ?? null,
      units,
      linkAssets: match?.existingAssets.map(({ assetId, assetTag, name }) => ({ assetId, assetTag, name })) ?? [],
      stockItem: match?.stockItem ? { id: match.stockItem.id, sku: match.stockItem.sku, name: match.stockItem.name } : null,
      sku: code(line.partNumber ?? ""),
      quantity: String(Math.round(line.quantity)),
      setUnitCost: line.unitPriceMinor != null,
    };
  });
}
function manualDraft(id: number, kind: "asset" | "stock"): Draft {
  return {
    id,
    manual: true,
    line: {
      description: kind === "asset" ? "Asset added by hand" : "Stock added by hand",
      kind,
      quantity: 1,
      unitPriceMinor: null,
      manufacturer: null,
      model: null,
      partNumber: null,
      serialNumbers: [],
    },
    match: null,
    action: kind === "asset" ? "createAssets" : "receiveExisting",
    name: "",
    categoryId: null,
    units: kind === "asset" ? [{ tag: "", serial: "" }] : [],
    linkAssets: [],
    stockItem: null,
    sku: "",
    quantity: "1",
    setUnitCost: false,
  };
}
function problem(draft: Draft): string | null {
  switch (draft.action) {
    case "skip":
      return null;
    case "linkAssets":
      return draft.linkAssets.length ? null : "Choose at least one asset to link.";
    case "createAssets": {
      if (!draft.categoryId) return "Choose a category.";
      if (!draft.name.trim()) return "Enter a name.";
      if (!draft.units.length) return "Add at least one unit.";
      const tags = draft.units.map((unit) => unit.tag.trim().toUpperCase());
      if (tags.some((tag) => !tag)) return "Every unit needs an asset tag.";
      if (new Set(tags).size !== tags.length) return "Asset tags must be different.";
      return null;
    }
    default: {
      const quantity = Number(draft.quantity);
      if (!Number.isInteger(quantity) || quantity < 1) return "Quantity must be a whole number of 1 or more.";
      if (draft.action === "receiveExisting" && !draft.stockItem) return "Choose a stock item.";
      if (draft.action === "receiveNew") {
        if (!code(draft.sku)) return "Enter a SKU (letters, digits, . _ / -).";
        if (!draft.name.trim()) return "Enter a name.";
      }
      return null;
    }
  }
}

/**
 * Review what an AI read off an invoice (`mode=read`), or add lines by hand
 * (`mode=hand`). Nothing is created until Create; a retry skips lines that
 * already went through.
 */
export default function InvoiceReviewSheet() {
  const { invoiceId, mode } = useLocalSearchParams<{ invoiceId: string; mode: "read" | "hand" }>();
  const invoice = useLive(api.invoices.get, { invoiceId: invoiceId as Id<"invoices"> });
  const read = useLive(api.invoiceImport.latest, mode === "read" ? { invoiceId: invoiceId as Id<"invoices"> } : "skip");
  if (!invoice.data || (mode === "read" && !read.data)) return <Loading />;
  if (invoice.data.hasPurchaseOrder) return (
    <>
      <SheetHeader title="Purchase order" cancelLabel="Close" />
      <FormScreen>
        <OrderInvoice invoiceId={invoice.data.id} linked />
        <Section><NavRow title="Receive items from the order to avoid creating them twice." /></Section>
      </FormScreen>
    </>
  );
  const extraction = mode === "read" ? (read.data?.extraction ?? null) : null;
  return <Review invoice={invoice.data} extraction={extraction?.result ? extraction : null} />;
}

type Invoice = NonNullable<ReturnType<typeof useLive<typeof api.invoices.get>>["data"]>;
type Extraction = NonNullable<NonNullable<ReturnType<typeof useLive<typeof api.invoiceImport.latest>>["data"]>["extraction"]>;

function Review({ invoice, extraction }: { invoice: Invoice; extraction: Extraction | null }) {
  const router = useRouter();
  const convex = useConvex();
  const theme = useTheme();
  const { can } = useSession();
  const categories = useLive(api.categories.list, {});
  const result = useMemo(
    () =>
      (extraction?.result as { vendor: string | null; invoiceNumber: string | null; invoiceDate: number | null; currency: string | null; totalMinor: number | null; lines: Line[] } | null) ?? {
        vendor: invoice.vendor,
        invoiceNumber: invoice.invoiceNumber,
        invoiceDate: invoice.invoiceDate,
        currency: invoice.currency,
        totalMinor: invoice.amountMinor,
        lines: [] as Line[],
      },
    [extraction, invoice],
  );
  const canAssets = can("assets.write");
  const canStock = can("inventory.write");
  const [drafts, setDrafts] = useState<Draft[]>(() =>
    extraction ? initialDrafts(result.lines, (extraction.matches ?? []) as unknown as Match[]) : [manualDraft(10_001, canAssets ? "asset" : "stock")],
  );
  const [nextId, setNextId] = useState(10_002);
  const [locationId, setLocationId] = useState<string | null>(null);
  const missingDetails =
    !!extraction &&
    ((result.vendor != null && invoice.vendor == null) || (result.totalMinor != null && invoice.amountMinor == null) || (result.invoiceDate != null && invoice.invoiceDate == null));
  const [fillDetails, setFillDetails] = useState(missingDetails);
  const [errors, setErrors] = useState<Record<number, string>>({});
  const [done, setDone] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [formKey, setFormKey] = useState(0);
  const sessionKey = useMemo(() => extraction?.id ?? `hand-${Math.random().toString(36).slice(2, 10)}`, [extraction]);
  const all = (categories.data?.categories ?? []).filter((c) => !c.isArchived);
  const open = drafts.filter((draft) => !done.has(`line:${draft.id}`));
  const needsLocation = open.some((draft) => isStock(draft.action));
  const pending = open.filter((draft) => draft.action !== "skip").length;
  const money = (minor: number | null) => (minor == null ? null : result.currency ? formatMoney(minor, result.currency) : (minor / 100).toFixed(2));

  useEffect(() => {
    setFillDetails(missingDetails);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [extraction?.id]);

  const update = (id: number, patch: Partial<Draft>, remount = false) => {
    setDrafts((rows) => rows.map((row) => (row.id === id ? { ...row, ...patch } : row)));
    if (remount) setFormKey((key) => key + 1);
  };
  const actionsFor = (): Action[] =>
    (Object.keys(ACTION_LABELS) as Action[]).filter((action) => (isAsset(action) ? canAssets : isStock(action) ? canStock : true));

  async function apply() {
    const problems: Record<number, string> = {};
    for (const draft of open) {
      const text = problem(draft);
      if (text) problems[draft.id] = text;
    }
    if (needsLocation && !locationId) return setError("Choose where the stock is received.");
    setErrors(problems);
    if (Object.keys(problems).length) return setError("Fix the highlighted lines first.");
    setError(null);
    setBusy(true);
    const completed = new Set(done);
    const failed: Record<number, string> = {};
    const counts = { assets: 0, linked: 0, stockLines: 0 };
    const currency = result.currency;
    const working = [...drafts];
    for (const [index, draft] of working.entries()) {
      if (completed.has(`line:${draft.id}`) || draft.action === "skip") continue;
      try {
        if (draft.action === "createAssets") {
          const warrantyExpiresAt = computeWarrantyEndFromPurchase({
            purchaseDate: result.invoiceDate ?? invoice.invoiceDate,
            warrantyExpires: draft.line.warrantyExpires,
            warrantyMonths: draft.line.warrantyMonths,
          });
          for (const [unitIndex, unit] of draft.units.entries()) {
            const key = `unit:${draft.id}:${unitIndex}`;
            if (completed.has(key)) continue;
            const serial = unit.serial.trim();
            const { assetId } = await convex.mutation(api.assets.create, {
              assetTag: unit.tag.trim(),
              categoryId: draft.categoryId as Id<"categories">,
              name: draft.name.trim(),
              make: draft.line.manufacturer ?? undefined,
              model: draft.line.model ?? undefined,
              condition: "new",
              status: "in_stock",
              locationId: (locationId ?? undefined) as Id<"locations"> | undefined,
              purchaseDate: result.invoiceDate ?? undefined,
              ...(warrantyExpiresAt != null ? { warrantyExpiresAt, warrantySource: "invoice" as const } : {}),
              purchaseCostMinor: currency && draft.line.unitPriceMinor != null ? draft.line.unitPriceMinor : undefined,
              purchaseCurrency: draft.line.unitPriceMinor != null && currency ? currency : undefined,
              vendor: result.vendor ?? undefined,
              serials: serial ? [{ serialRaw: serial, isPrimary: true }] : [],
              customFields: [],
            });
            await convex.mutation(api.invoices.link, { invoiceId: invoice.id, assetId });
            completed.add(key);
            counts.assets += 1;
          }
        } else if (draft.action === "linkAssets") {
          for (const asset of draft.linkAssets) {
            const key = `link:${draft.id}:${asset.assetId}`;
            if (completed.has(key)) continue;
            await convex.mutation(api.invoices.link, { invoiceId: invoice.id, assetId: asset.assetId as Id<"assets"> });
            completed.add(key);
            counts.linked += 1;
          }
        } else {
          const quantity = Number(draft.quantity) || 1;
          let stockItemId = draft.stockItem?.id ?? "";
          const unitCost = draft.setUnitCost && currency ? draft.line.unitPriceMinor : null;
          if (draft.action === "receiveNew") {
            const sku = code(draft.sku);
            const name = draft.name.trim();
            ({ stockItemId } = await convex.mutation(api.stock.create, {
              sku,
              name,
              categoryId: (draft.categoryId ?? undefined) as Id<"categories"> | undefined,
              unitCostMinor: unitCost ?? undefined,
              unitCurrency: unitCost != null ? (currency ?? undefined) : undefined,
            }));
            working[index] = { ...draft, action: "receiveExisting", stockItem: { id: stockItemId, sku, name } };
          } else if (unitCost != null && currency) {
            await convex.mutation(api.stock.setUnitCost, { stockItemId: stockItemId as Id<"stockItems">, unitCostMinor: unitCost, unitCurrency: currency }).catch(() => undefined);
          }
          await convex.mutation(api.stock.move, {
            stockItemId: stockItemId as Id<"stockItems">,
            movementType: "receipt",
            quantity,
            toLocationId: (locationId ?? undefined) as Id<"locations"> | undefined,
            idempotencyKey: `invoice-read:${sessionKey}:${draft.id}`,
            reason: `Invoice ${result.invoiceNumber ?? invoice.invoiceNumber ?? ""}`.trim(),
            invoiceId: invoice.id,
          });
          await convex.mutation(api.invoices.link, { invoiceId: invoice.id, stockItemId: stockItemId as Id<"stockItems"> });
          counts.stockLines += 1;
        }
        completed.add(`line:${draft.id}`);
      } catch (caught) {
        failed[draft.id] = errorMessage(caught);
      }
    }
    setDrafts(working);
    setDone(completed);
    if (Object.keys(failed).length) {
      setErrors(failed);
      setError("Some lines were not created. Fix them and press Create again; finished lines are not repeated.");
      setBusy(false);
      return;
    }
    try {
      if (fillDetails) {
        const useTotal = invoice.amountMinor == null && result.totalMinor != null && currency != null;
        await convex
          .mutation(api.invoices.setDetails, {
            invoiceId: invoice.id,
            amountMinor: useTotal ? result.totalMinor : invoice.amountMinor,
            currency: useTotal ? currency : invoice.currency,
            invoiceDate: invoice.invoiceDate ?? result.invoiceDate,
            vendor: invoice.vendor ?? result.vendor,
          })
          .catch(() => undefined);
      }
      if (extraction) {
        await convex.mutation(api.invoiceImport.markApplied, {
          extractionId: extraction.id,
          summaryJson: JSON.stringify(counts),
        });
      }
      router.back();
    } catch (caught) {
      setError(`Items were created, but the review could not be closed: ${errorMessage(caught)}`);
    } finally {
      setBusy(false);
    }
  }

  const categoryPicker = (draft: Draft, assets: boolean) => (
    <Picker selectedValue={draft.categoryId ?? ""} onValueChange={(value) => update(draft.id, { categoryId: value ? String(value) : null })}>
      <Picker.Item label={assets ? "Category: choose…" : "Category: none"} value="" />
      {all
        .filter((c) => (assets ? c.kind !== "stock" : c.kind !== "asset"))
        .map((c) => (
          <Picker.Item key={c.id} label={`Category: ${c.name}`} value={c.id} />
        ))}
    </Picker>
  );
  const quantityField = (draft: Draft) => (
    <>
      <Field label="Quantity" defaultValue={draft.quantity} keyboardType="number-pad" onChangeText={(quantity) => update(draft.id, { quantity })} />
      {draft.line.unitPriceMinor != null && result.currency ? (
        <Switch label="Set the item's unit cost from the invoice" value={draft.setUnitCost} onValueChange={(setUnitCost) => update(draft.id, { setUnitCost })} />
      ) : null}
    </>
  );
  const lineFooter = (line: Line) =>
    [
      `Qty ${Math.round(line.quantity)}`,
      money(line.unitPriceMinor) ? `${money(line.unitPriceMinor)} each` : null,
      line.partNumber ? `Part ${line.partNumber}` : null,
      line.serialNumbers.length ? `${line.serialNumbers.length} serial${line.serialNumbers.length === 1 ? "" : "s"}` : null,
    ]
      .filter(Boolean)
      .join(" · ");

  return (
    <>
      <SheetHeader title={extraction ? "Review invoice" : "Add invoice items"} confirm={pending === 0 ? "Finish" : "Create"} busy={busy} onConfirm={() => void apply()} />
      <FormScreen key={formKey}>
        <OrderInvoice invoiceId={invoice.id} linked={false} />
        {extraction ? (
          <Section title="What was read">
            <InfoRow label="Vendor" value={result.vendor ?? "—"} />
            <InfoRow label="Invoice number" value={result.invoiceNumber ?? "—"} />
            <InfoRow label="Date" value={result.invoiceDate ? formatUtcDate(result.invoiceDate) : "—"} />
            <InfoRow label="Total" value={money(result.totalMinor) ?? "—"} />
            {missingDetails ? <Switch label="Fill in the invoice's missing vendor, date and total" value={fillDetails} onValueChange={setFillDetails} /> : null}
            <SectionFooter>
              <Note>{`Read by ${readByLabel(extraction.readBy) ?? "AI"}. Check each line; nothing is created until you press Create.`}</Note>
            </SectionFooter>
          </Section>
        ) : (
          <Section>
            <Note>Add a line for each thing on the invoice. Create new assets and stock, or choose ones already in Nidus. Nothing is created until you press Create.</Note>
          </Section>
        )}

        <Section>
          <LocationPicker value={locationId} onChange={setLocationId} noneLabel={needsLocation ? "Location: choose…" : "Location: none"} />
          <SectionFooter>
            <Note>{needsLocation ? "Stock is received here, and new assets are placed here." : "New assets are placed here."}</Note>
          </SectionFooter>
        </Section>

        {drafts.map((draft, position) => {
          const finished = done.has(`line:${draft.id}`);
          const title = draft.manual
            ? `Line ${position + 1}: ${isStock(draft.action) ? "stock" : draft.action === "skip" ? "skipped" : "asset"}`
            : draft.line.description;
          return (
            <Section key={draft.id} title={title}>
              {finished ? (
                <NavRow icon="checkCircle" iconColor={theme.success} title="Created and linked" />
              ) : (
                <>
                  <Picker
                    selectedValue={draft.action}
                    onValueChange={(value) => {
                      const action = value as Action;
                      update(draft.id, {
                        action,
                        ...(action === "createAssets" && draft.units.length === 0 ? { units: unitsFor(draft.line, draft.match, true) } : {}),
                      });
                    }}
                  >
                    {actionsFor().map((action) => (
                      <Picker.Item key={action} label={ACTION_LABELS[action]} value={action} />
                    ))}
                  </Picker>
                  {draft.action === "createAssets" ? (
                    <>
                      <Field placeholder="Name, e.g. Dell Latitude 7440" defaultValue={draft.name} onChangeText={(name) => update(draft.id, { name })} />
                      {categoryPicker(draft, true)}
                      {draft.units.map((unit, unitIndex) => (
                        <Row key={unitIndex} spacing={6} alignment="center">
                          <Field
                            placeholder={draft.units.length > 1 ? `Tag ${unitIndex + 1}` : "Asset tag"}
                            defaultValue={unit.tag}
                            autoCapitalize="characters"
                            autoCorrect={false}
                            onChangeText={(tag) => update(draft.id, { units: draft.units.map((u, i) => (i === unitIndex ? { ...u, tag } : u)) })}
                          />
                          <Field
                            placeholder="Serial (optional)"
                            defaultValue={unit.serial}
                            autoCapitalize="characters"
                            autoCorrect={false}
                            onChangeText={(serial) => update(draft.id, { units: draft.units.map((u, i) => (i === unitIndex ? { ...u, serial } : u)) })}
                          />
                          {draft.units.length > 1 ? (
                            <ActionRow icon="remove" label="" destructive onPress={() => update(draft.id, { units: draft.units.filter((_, i) => i !== unitIndex) }, true)} />
                          ) : null}
                        </Row>
                      ))}
                      {draft.units.length < MAX_ASSET_UNITS ? (
                        <ActionRow icon="add" label="Add unit" onPress={() => update(draft.id, { units: [...draft.units, { tag: "", serial: "" }] })} />
                      ) : null}
                    </>
                  ) : null}
                  {draft.action === "linkAssets" ? (
                    <>
                      {draft.linkAssets.map((asset) => (
                        <NavRow
                          key={asset.assetId}
                          title={asset.name}
                          value={asset.assetTag}
                          onPress={() => update(draft.id, { linkAssets: draft.linkAssets.filter((row) => row.assetId !== asset.assetId) })}
                        />
                      ))}
                      <ActionRow
                        icon="search"
                        label="Choose an asset"
                        onPress={() =>
                          void awaitPick(() =>
                            router.push({ pathname: "/asset-picker", params: { exclude: draft.linkAssets.map((row) => row.assetId).join(",") } }),
                          ).then((picked) => {
                            if (picked) update(draft.id, { linkAssets: [...draft.linkAssets, { assetId: picked.id, assetTag: picked.assetTag ?? "", name: picked.name }] });
                          })
                        }
                      />
                      {draft.linkAssets.length ? (
                        <SectionFooter>
                          <Note>Tap an asset to take it off this line.</Note>
                        </SectionFooter>
                      ) : null}
                    </>
                  ) : null}
                  {draft.action === "receiveExisting" ? (
                    <>
                      <NavRow
                        title="Stock item"
                        value={draft.stockItem ? `${draft.stockItem.name} (${draft.stockItem.sku})` : "Choose…"}
                        onPress={() =>
                          void awaitPick(() => router.push("/stock-picker")).then((picked) => {
                            if (picked) update(draft.id, { stockItem: { id: picked.id, sku: picked.sku ?? "", name: picked.name } });
                          })
                        }
                      />
                      {quantityField(draft)}
                    </>
                  ) : null}
                  {draft.action === "receiveNew" ? (
                    <>
                      <Field placeholder="Name, e.g. USB-C charger" defaultValue={draft.name} onChangeText={(name) => update(draft.id, { name })} />
                      <Field placeholder="SKU, e.g. CHG-USBC-65" defaultValue={draft.sku} autoCapitalize="characters" autoCorrect={false} onChangeText={(sku) => update(draft.id, { sku })} />
                      {categoryPicker(draft, false)}
                      {quantityField(draft)}
                    </>
                  ) : null}
                  {errors[draft.id] ? <NavRow icon="warning" iconColor={theme.danger} title={errors[draft.id]} /> : null}
                  {draft.manual ? (
                    <ActionRow
                      icon="trash"
                      label="Remove line"
                      destructive
                      onPress={() => {
                        setDrafts((rows) => rows.filter((row) => row.id !== draft.id));
                        setFormKey((key) => key + 1);
                      }}
                    />
                  ) : null}
                </>
              )}
              {!draft.manual ? (
                <SectionFooter>
                  <Note>{lineFooter(draft.line)}</Note>
                </SectionFooter>
              ) : null}
            </Section>
          );
        })}

        <Section>
          {canAssets ? (
            <ActionRow
              icon="add"
              label="Add an asset line"
              onPress={() => {
                setDrafts((rows) => [...rows, manualDraft(nextId, "asset")]);
                setNextId((id) => id + 1);
              }}
            />
          ) : null}
          {canStock ? (
            <ActionRow
              icon="add"
              label="Add a stock line"
              onPress={() => {
                setDrafts((rows) => [...rows, manualDraft(nextId, "stock")]);
                setNextId((id) => id + 1);
              }}
            />
          ) : null}
          {extraction ? (
            <SectionFooter>
              <Note>For anything the read missed.</Note>
            </SectionFooter>
          ) : null}
        </Section>
        <ErrorNote message={error} />
      </FormScreen>
    </>
  );
}
