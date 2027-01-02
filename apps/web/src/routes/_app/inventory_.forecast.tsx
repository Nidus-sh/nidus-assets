import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  DEFAULT_LEAD_TIME_DAYS,
  DEFAULT_TARGET_COVER_DAYS,
  STOCK_FORECAST_RISK_LABELS,
  STOCK_FORECAST_RISKS,
  formatMinor,
  readConvexError,
  type StockForecastRisk,
} from "@itam/shared";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { ArrowLeft, Check, ShoppingCart, Sparkles } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { PageSkeleton } from "~/components/loading";
import {
  FilterSelect,
  Page,
  PageHeader,
  Section,
  StatGrid,
  StatTile,
  TableFrame,
  TableMessage,
  Toolbar,
  formatWhen,
} from "~/components/page-kit";
import { ToneBadge } from "~/components/status-badges";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "~/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";

export const Route = createFileRoute("/_app/inventory_/forecast")({
  head: () => ({ meta: [{ title: "Stock demand forecast · Nidus" }] }),
  component: StockForecastPage,
});

function riskTone(risk: StockForecastRisk) {
  if (risk === "stockout_now" || risk === "critical") return "bad" as const;
  if (risk === "soon") return "warn" as const;
  if (risk === "healthy") return "good" as const;
  return "neutral" as const;
}

function StockForecastPage() {
  const navigate = useNavigate();
  const [targetCoverDays, setTargetCoverDays] = useState(DEFAULT_TARGET_COVER_DAYS);
  const [defaultLeadTimeDays, setDefaultLeadTimeDays] = useState(DEFAULT_LEAD_TIME_DAYS);
  const [riskFilter, setRiskFilter] = useState<StockForecastRisk | "all">("all");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [poOpen, setPoOpen] = useState(false);
  const [poNumber, setPoNumber] = useState(() => `PO-RESTOCK-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}`);
  const [poVendor, setPoVendor] = useState("");
  const [poCostCenter, setPoCostCenter] = useState("IT");
  const [poCurrency, setPoCurrency] = useState("USD");
  const [poExpectedDay, setPoExpectedDay] = useState(() =>
    new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10),
  );
  const [busy, setBusy] = useState<"ai" | "po" | null>(null);

  const data = useQuery(api.stockForecast.live, { targetCoverDays, defaultLeadTimeDays });
  const startAi = useMutation(api.stockForecast.startAiAnalysis);
  const applyReorder = useMutation(api.stockForecast.applyReorderPoint);
  const createPo = useMutation(api.stockForecast.createReplenishmentPo);

  const filteredItems = useMemo(() => {
    if (!data) return [];
    return data.snapshot.items.filter((item) => riskFilter === "all" || item.risk === riskFilter);
  }, [data, riskFilter]);

  const selectedItems = useMemo(() => {
    if (!data) return [];
    const set = new Set(selectedIds);
    return data.snapshot.items.filter((item) => set.has(item.stockItemId));
  }, [data, selectedIds]);

  if (data === undefined) {
    return <PageSkeleton variant="list" label="Calculating stock demand forecast…" />;
  }

  const { snapshot } = data;

  function toggleSelect(id: string) {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  function openPoDialog() {
    const firstVendor = selectedItems.find((i) => i.lastVendorName)?.lastVendorName ?? "";
    const firstCurrency = selectedItems.find((i) => i.unitCurrency)?.unitCurrency ?? "USD";
    setPoVendor(firstVendor);
    setPoCurrency(firstCurrency);
    setPoOpen(true);
  }

  async function onCreatePo(event: React.FormEvent) {
    event.preventDefault();
    if (selectedItems.length === 0) return;
    setBusy("po");
    try {
      await createPo({
        number: poNumber,
        vendor: poVendor,
        expectedDay: poExpectedDay,
        costCenter: poCostCenter,
        currency: poCurrency,
        lines: selectedItems.map((item) => ({
          stockItemId: item.stockItemId as Id<"stockItems">,
          quantity: Math.max(1, item.suggestedOrderQty || item.currentReorderPoint || 5),
          unitCostMinor: item.unitCostMinor ?? 0,
        })),
      });
      toast.success(`Created replenishment PO ${poNumber}.`);
      setPoOpen(false);
      setSelectedIds([]);
      void navigate({ to: "/purchase-orders" });
    } catch (error) {
      toast.error(readConvexError(error, "Could not create replenishment purchase order."));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Page>
      <div className="mb-1">
        <Button asChild variant="ghost" size="sm" className="-ml-2">
          <Link to="/inventory">
            <ArrowLeft />
            Inventory
          </Link>
        </Button>
      </div>
      <PageHeader
        title="Stock demand forecast & replenishment"
        description="Deterministic 30/90/180-day burn velocity, PO lead times, upcoming onboarding kit demand, and 1-click replenishment POs."
        actions={
          <>
            {data.canCreatePo && selectedIds.length > 0 ? (
              <Button type="button" onClick={openPoDialog}>
                <ShoppingCart />
                Draft PO ({selectedIds.length})
              </Button>
            ) : null}
            {data.canWriteStock && data.aiEnabled ? (
              <Button
                type="button"
                variant="outline"
                disabled={busy !== null}
                onClick={async () => {
                  setBusy("ai");
                  try {
                    await startAi({ targetCoverDays, defaultLeadTimeDays });
                    toast.success("Started AI stock forecast review.");
                  } catch (error) {
                    toast.error(readConvexError(error, "Could not start AI forecast review."));
                  } finally {
                    setBusy(null);
                  }
                }}
              >
                <Sparkles />
                {busy === "ai" ? "Analyzing…" : "AI forecast summary"}
              </Button>
            ) : null}
          </>
        }
      />

      <StatGrid>
        <StatTile
          label="Out of stock"
          value={snapshot.counts.stockout_now}
          tone={snapshot.counts.stockout_now > 0 ? "bad" : undefined}
          onClick={() => setRiskFilter(riskFilter === "stockout_now" ? "all" : "stockout_now")}
          active={riskFilter === "stockout_now"}
        />
        <StatTile
          label="Critical (< 14d)"
          value={snapshot.counts.critical}
          tone={snapshot.counts.critical > 0 ? "bad" : undefined}
          onClick={() => setRiskFilter(riskFilter === "critical" ? "all" : "critical")}
          active={riskFilter === "critical"}
        />
        <StatTile
          label="Reorder soon"
          value={snapshot.counts.soon}
          tone={snapshot.counts.soon > 0 ? "warn" : undefined}
          onClick={() => setRiskFilter(riskFilter === "soon" ? "all" : "soon")}
          active={riskFilter === "soon"}
        />
        <StatTile
          label="Slow / dead stock"
          value={snapshot.counts.dead_stock}
          onClick={() => setRiskFilter(riskFilter === "dead_stock" ? "all" : "dead_stock")}
          active={riskFilter === "dead_stock"}
        />
      </StatGrid>

      {data.latestRun?.status === "running" ? (
        <Alert>
          <AlertTitle>AI forecast analysis running</AlertTitle>
          <AlertDescription>Deterministic velocity numbers are live below while AI summarizes priorities…</AlertDescription>
        </Alert>
      ) : null}

      {data.latestRun?.status === "failed" && data.latestRun.error ? (
        <Alert variant="destructive">
          <AlertTitle>AI forecast analysis failed</AlertTitle>
          <AlertDescription>{data.latestRun.error}</AlertDescription>
        </Alert>
      ) : null}

      {data.latestRun?.aiResult ? (
        <Section
          title="AI replenishment insights"
          description={`Generated ${formatWhen(data.latestRun.updatedAt)}${data.latestRun.readBy ? ` · ${data.latestRun.readBy}` : ""} · Zero PII sent.`}
        >
          <p className="text-sm">{data.latestRun.aiResult.overview}</p>
          <div className="grid gap-3 md:grid-cols-2">
            {data.latestRun.aiResult.insights.map((ins) => (
              <div key={ins.id} className="flex flex-col gap-1.5 rounded-lg border p-4">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold">{ins.title}</h3>
                  <ToneBadge tone={ins.severity === "high" ? "bad" : ins.severity === "medium" ? "warn" : "neutral"}>
                    {ins.severity}
                  </ToneBadge>
                </div>
                <p className="text-xs text-muted-foreground">{ins.summary}</p>
                <p className="text-xs font-medium">{ins.recommendedAction}</p>
              </div>
            ))}
          </div>
        </Section>
      ) : null}

      <div className="flex flex-col gap-3">
        <Toolbar>
          <FilterSelect
            ariaLabel="Risk filter"
            value={riskFilter}
            onValueChange={(v) => setRiskFilter(v as StockForecastRisk | "all")}
            options={[
              { value: "all", label: `All items (${snapshot.totalSkus})` },
              ...STOCK_FORECAST_RISKS.map((r) => ({
                value: r,
                label: `${STOCK_FORECAST_RISK_LABELS[r]} (${snapshot.counts[r]})`,
              })),
            ]}
          />
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <span>Cover target (days)</span>
            <Input
              type="number"
              min={14}
              max={180}
              className="w-20"
              value={targetCoverDays}
              onChange={(e) => setTargetCoverDays(Math.max(14, Math.min(180, Number(e.target.value) || 45)))}
            />
            <span>Lead time (days)</span>
            <Input
              type="number"
              min={1}
              max={90}
              className="w-20"
              value={defaultLeadTimeDays}
              onChange={(e) => setDefaultLeadTimeDays(Math.max(1, Math.min(90, Number(e.target.value) || 10)))}
            />
          </div>
        </Toolbar>

        <TableFrame>
          <Table>
            <TableHeader>
              <TableRow>
                {data.canCreatePo ? <TableHead className="w-10" /> : null}
                <TableHead>Item</TableHead>
                <TableHead>Risk</TableHead>
                <TableHead className="text-right">On hand / PO</TableHead>
                <TableHead className="hidden text-right md:table-cell">30d / 90d burn</TableHead>
                <TableHead className="hidden text-right sm:table-cell">Cover</TableHead>
                <TableHead className="text-right">Suggested order</TableHead>
                <TableHead className="w-40 text-right">Reorder pt</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filteredItems.length === 0 ? (
                <TableMessage colSpan={data.canCreatePo ? 8 : 7}>No stock items match this filter.</TableMessage>
              ) : (
                filteredItems.map((item) => {
                  const checked = selectedIds.includes(item.stockItemId);
                  const reorderDiff = item.suggestedReorderPoint !== item.currentReorderPoint;
                  return (
                    <TableRow key={item.stockItemId}>
                      {data.canCreatePo ? (
                        <TableCell>
                          <Checkbox
                            aria-label={`Select ${item.name}`}
                            checked={checked}
                            onCheckedChange={() => toggleSelect(item.stockItemId)}
                          />
                        </TableCell>
                      ) : null}
                      <TableCell>
                        <Link
                          to="/inventory/$itemId"
                          params={{ itemId: item.stockItemId }}
                          className="font-medium hover:underline"
                        >
                          {item.name}
                        </Link>
                        <div className="font-mono text-xs text-muted-foreground">
                          {item.sku}
                          {item.lastVendorName ? ` · ${item.lastVendorName}` : ""}
                        </div>
                      </TableCell>
                      <TableCell>
                        <ToneBadge tone={riskTone(item.risk)}>{STOCK_FORECAST_RISK_LABELS[item.risk]}</ToneBadge>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        <div className="font-medium">{item.onHand}</div>
                        {item.incomingPoQty > 0 || item.upcomingKitDemand > 0 ? (
                          <div className="text-[11px] text-muted-foreground">
                            {item.incomingPoQty > 0 ? `+${item.incomingPoQty} PO` : ""}
                            {item.incomingPoQty > 0 && item.upcomingKitDemand > 0 ? " · " : ""}
                            {item.upcomingKitDemand > 0 ? `-${item.upcomingKitDemand} kits` : ""}
                          </div>
                        ) : null}
                      </TableCell>
                      <TableCell className="hidden text-right tabular-nums text-muted-foreground md:table-cell">
                        {item.issued30d} / {item.issued90d}
                      </TableCell>
                      <TableCell className="hidden text-right tabular-nums sm:table-cell">
                        {item.daysOfCover !== null ? `${item.daysOfCover}d` : "—"}
                        {item.projectedStockoutDay ? (
                          <div className="text-[11px] text-muted-foreground">Out {item.projectedStockoutDay}</div>
                        ) : null}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {item.suggestedOrderQty > 0 ? (
                          <div>
                            <span className="font-semibold">+{item.suggestedOrderQty}</span>
                            {item.estimatedOrderMinor != null && item.unitCurrency ? (
                              <div className="text-[11px] text-muted-foreground">
                                {formatMinor(item.estimatedOrderMinor, item.unitCurrency)}
                              </div>
                            ) : null}
                          </div>
                        ) : (
                          "—"
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex items-center justify-end gap-1.5">
                          <span className="text-xs tabular-nums">
                            {item.currentReorderPoint}
                            {reorderDiff ? ` → ${item.suggestedReorderPoint}` : ""}
                          </span>
                          {reorderDiff && data.canWriteStock ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() =>
                                void applyReorder({
                                  stockItemId: item.stockItemId as Id<"stockItems">,
                                  reorderPoint: item.suggestedReorderPoint,
                                })
                                  .then(() => toast.success(`Updated reorder point for ${item.sku} to ${item.suggestedReorderPoint}.`))
                                  .catch((e: unknown) => toast.error(readConvexError(e, "Could not update reorder point.")))
                              }
                            >
                              <Check />
                              Apply
                            </Button>
                          ) : null}
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
        </TableFrame>
      </div>

      <Dialog open={poOpen} onOpenChange={setPoOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Create replenishment purchase order</DialogTitle>
            <DialogDescription>
              Creates an order for {selectedItems.length} selected stock {selectedItems.length === 1 ? "item" : "items"} using their suggested replenishment quantities.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={(e) => void onCreatePo(e)} className="flex flex-col gap-4">
            <FieldGroup>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="po-num">PO number</FieldLabel>
                  <Input id="po-num" required value={poNumber} onChange={(e) => setPoNumber(e.target.value)} />
                </Field>
                <Field>
                  <FieldLabel htmlFor="po-vendor">Vendor</FieldLabel>
                  <Input
                    id="po-vendor"
                    required
                    placeholder="CDW, Amazon Business…"
                    value={poVendor}
                    onChange={(e) => setPoVendor(e.target.value)}
                  />
                </Field>
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                <Field>
                  <FieldLabel htmlFor="po-cc">Cost center</FieldLabel>
                  <Input id="po-cc" required value={poCostCenter} onChange={(e) => setPoCostCenter(e.target.value)} />
                </Field>
                <Field>
                  <FieldLabel htmlFor="po-cur">Currency</FieldLabel>
                  <Input id="po-cur" required maxLength={3} value={poCurrency} onChange={(e) => setPoCurrency(e.target.value.toUpperCase())} />
                </Field>
                <Field>
                  <FieldLabel htmlFor="po-day">Expected date</FieldLabel>
                  <Input id="po-day" type="date" required value={poExpectedDay} onChange={(e) => setPoExpectedDay(e.target.value)} />
                </Field>
              </div>
            </FieldGroup>
            <div className="max-h-48 overflow-y-auto rounded-md border p-3 text-xs">
              {selectedItems.map((i) => (
                <div key={i.stockItemId} className="flex justify-between py-1">
                  <span>
                    {i.name} ({i.sku})
                  </span>
                  <span className="font-mono font-medium">
                    Qty {Math.max(1, i.suggestedOrderQty || i.currentReorderPoint || 5)}
                  </span>
                </div>
              ))}
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setPoOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={busy === "po"}>
                {busy === "po" ? "Creating…" : "Create purchase order"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </Page>
  );
}
