import { api } from "@itam/convex/api";
import { useMyAccess } from "~/components/access-gate";
import type { Id } from "@itam/convex/dataModel";
import { formatMinor, isValidFiscalYear, readConvexError } from "@itam/shared";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { MoreHorizontal, Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "~/components/confirm-dialog";
import { HardwareForecast } from "~/components/hardware-forecast";
import { PageSkeleton } from "~/components/loading";
import { MoneyFields, moneyDraft, readMoney } from "~/components/money-fields";
import { OptionSelect } from "~/components/option-select";
import { Page, PageHeader, Section, StatGrid, StatTile, TableFrame, TableMessage, formatDate } from "~/components/page-kit";
import { formatDay } from "~/components/projects-kit";
import { ReceiptStatusBadge } from "~/components/receipts";
import { useScoped } from "~/components/scope-notice";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "~/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "~/components/ui/dropdown-menu";
import { Field, FieldDescription, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { combineBudgetTotals, type BudgetCurrencyTotal } from "~/lib/asset-sale";

export const Route = createFileRoute("/_app/budgets")({
  head: () => ({ meta: [{ title: "Budgets · Nidus" }] }),
  validateSearch: (search: Record<string, unknown>): { view?: "refresh"; year?: number; runId?: string } => ({
    ...(search.view === "refresh" ? { view: "refresh" } : {}),
    ...(isValidFiscalYear(search.year) ? { year: search.year } : {}),
    ...(typeof search.runId === "string" && search.runId.trim() ? { runId: search.runId.trim() } : {}),
  }),
  component: BudgetsPage,
});

type Editing = {
  costCenter: string;
  currency: string;
  amountMinor: number | null;
  notes: string | null;
  locked: boolean;
};

function BudgetsPage() {
  const { view, year, runId } = Route.useSearch();
  const navigate = Route.useNavigate();
  const forecast = view === "refresh";
  const access = useMyAccess();
  const scoped = useScoped();
  const allowed = (access?.permissions.includes("reports.read") ?? false) && !scoped;
  const summary = useQuery(api.fiscal.budgets, allowed && !forecast ? { fiscalYear: year } : "skip");
  const remove = useMutation(api.fiscal.deleteBudget);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [removingBudget, setRemovingBudget] = useState<{ id: Id<"costCenterBudgets">; costCenter: string } | null>(null);

  if (forecast && allowed) return <HardwareForecast year={year} runId={runId} />;
  if (access === undefined || (allowed && summary === undefined)) {
    return <PageSkeleton variant="list" label="Loading budgets…" />;
  }
  if (!allowed || !summary) {
    return (
      <Alert>
        <AlertTitle>Budgets are closed</AlertTitle>
        <AlertDescription>
          {scoped
            ? "Budgets cover the whole company, so a role limited to some locations cannot open them."
            : "Budgets need the View reports permission."}
        </AlertDescription>
      </Alert>
    );
  }

  // Plan across the same 20-year horizon as category refresh policies.
  const years = Array.from({ length: 23 }, (_, i) => summary.currentFiscalYear - 2 + i).filter(isValidFiscalYear);
  if (!years.includes(summary.fiscalYear)) years.push(summary.fiscalYear);
  const totals = combineBudgetTotals(summary.rows, summary.unassigned, summary.saleProceeds.totals);
  const hasSales = summary.saleProceeds.sales.length > 0;
  const totalSold = summary.saleProceeds.totals.reduce((sum, row) => sum + row.count, 0);
  const lastDay = summary.end - 86_400_000;

  return (
    <Page>
      <PageHeader
        title="Budgets"
        description={`Cost center budgets, purchases, and asset sale proceeds in FY${summary.fiscalYear} (${formatDate(summary.start)} to ${formatDate(lastDay)}).`}
        actions={
          <>
            <OptionSelect
              ariaLabel="Fiscal year"
              className="w-32"
              value={String(summary.fiscalYear)}
              onValueChange={(value) => void navigate({ search: { year: Number(value) } })}
              options={years.sort((left, right) => right - left).map((year) => ({ value: String(year), label: `FY${year}` }))}
            />
            <Button variant="outline" asChild>
              <Link to="/budgets" search={{ view: "refresh", year: summary.fiscalYear }}>Hardware refresh</Link>
            </Button>
            {summary.canEdit ? (
              <Button
                type="button"
                onClick={() => setEditing({ costCenter: "", currency: totals[0]?.currency ?? "USD", amountMinor: null, notes: null, locked: false })}
              >
                <Plus />
                Add budget
              </Button>
            ) : null}
          </>
        }
      />

      {totals.length === 0 ? null : (
        <StatGrid className={hasSales ? "lg:grid-cols-5" : undefined}>
          <StatTile label="Budgeted" value={<MoneyLines rows={totals} pick={(row) => row.budget} />} />
          <StatTile label="Spent" value={<MoneyLines rows={totals} pick={(row) => row.spent} />} hint="Assets bought this year" />
          <StatTile
            label="Remaining"
            value={<MoneyLines rows={totals} pick={(row) => row.budget - row.chargedToBudget} />}
            tone={totals.some((row) => row.budget - row.chargedToBudget < 0) ? "bad" : undefined}
            hint="Budget minus spend charged to it"
          />
          <StatTile
            label="No cost center"
            value={<MoneyLines rows={totals} pick={(row) => row.unassigned} />}
            tone={totals.some((row) => row.unassigned > 0) ? "warn" : undefined}
            hint="Spend not charged to any budget"
          />
          {hasSales ? (
            <StatTile
              label="Sale proceeds"
              value={<MoneyLines rows={totals} pick={(row) => row.proceeds} />}
              tone="good"
              hint={`${totalSold} asset${totalSold === 1 ? "" : "s"} sold this year`}
            />
          ) : null}
        </StatGrid>
      )}

      <TableFrame>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Cost center</TableHead>
              <TableHead className="text-right">Budget</TableHead>
              <TableHead className="text-right">Spent</TableHead>
              {hasSales ? <TableHead className="hidden text-right lg:table-cell">Sale proceeds</TableHead> : null}
              {hasSales ? <TableHead className="hidden text-right xl:table-cell">Net spend</TableHead> : null}
              <TableHead className="hidden text-right sm:table-cell">Remaining</TableHead>
              <TableHead className="hidden w-40 md:table-cell">Used</TableHead>
              {summary.canEdit ? <TableHead className="w-10" /> : null}
            </TableRow>
          </TableHeader>
          <TableBody>
            {summary.rows.length === 0 ? (
              <TableMessage colSpan={(summary.canEdit ? 6 : 5) + (hasSales ? 2 : 0)}>
                {summary.canEdit
                  ? "No budgets or charged spend this year. Add a budget, or give assets a cost center."
                  : "No budgets or charged spend this year."}
              </TableMessage>
            ) : (
              summary.rows.map((row) => {
                const over = row.remainingMinor !== null && row.remainingMinor < 0;
                const used = row.budgetMinor ? Math.min(100, Math.round((row.actualMinor / row.budgetMinor) * 100)) : null;
                return (
                  <TableRow key={row.key}>
                    <TableCell>
                      <div className="font-medium">{row.costCenter}</div>
                      {row.notes ? <div className="text-xs text-muted-foreground">{row.notes}</div> : null}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {row.budgetMinor !== null ? (
                        formatMinor(row.budgetMinor, row.currency)
                      ) : (
                        <span className="text-muted-foreground">No budget</span>
                      )}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatMinor(row.actualMinor, row.currency)}
                      <div className="text-xs text-muted-foreground">
                        {row.assetCount} asset{row.assetCount === 1 ? "" : "s"}
                      </div>
                    </TableCell>
                    {hasSales ? (
                      <TableCell className="hidden text-right tabular-nums lg:table-cell">
                        {row.soldCount > 0 ? (
                          <>
                            {formatMinor(row.proceedsMinor, row.currency)}
                            <div className="text-xs text-muted-foreground">
                              {row.soldCount} sold
                            </div>
                          </>
                        ) : (
                          "—"
                        )}
                      </TableCell>
                    ) : null}
                    {hasSales ? (
                      <TableCell className="hidden text-right tabular-nums xl:table-cell">
                        {formatMinor(row.netSpendMinor, row.currency)}
                      </TableCell>
                    ) : null}
                    <TableCell className={`hidden text-right tabular-nums sm:table-cell ${over ? "text-destructive" : ""}`}>
                      {row.remainingMinor !== null ? formatMinor(row.remainingMinor, row.currency) : "—"}
                    </TableCell>
                    <TableCell className="hidden md:table-cell">
                      {used !== null ? (
                        <div className="flex items-center gap-2">
                          <div
                            className="h-2 flex-1 overflow-hidden rounded-full bg-muted"
                            role="progressbar"
                            aria-valuenow={used}
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-label={`${row.costCenter} budget used`}
                          >
                            <div className={`h-full ${over ? "bg-destructive" : "bg-brand"}`} style={{ width: `${used}%` }} />
                          </div>
                          <span className="w-10 text-right text-xs tabular-nums text-muted-foreground">
                            {row.budgetMinor ? Math.round((row.actualMinor / row.budgetMinor) * 100) : 0}%
                          </span>
                        </div>
                      ) : null}
                    </TableCell>
                    {summary.canEdit ? (
                      <TableCell>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button type="button" variant="ghost" size="icon" className="size-8" aria-label={`Actions for ${row.costCenter}`}>
                              <MoreHorizontal />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem
                              onSelect={() =>
                                setEditing({
                                  costCenter: row.costCenter,
                                  currency: row.currency,
                                  amountMinor: row.budgetMinor,
                                  notes: row.notes,
                                  locked: true,
                                })
                              }
                            >
                              <Pencil />
                              {row.budgetId ? "Edit budget" : "Set budget"}
                            </DropdownMenuItem>
                            {row.budgetId ? (
                              <DropdownMenuItem
                                variant="destructive"
                                onSelect={() =>
                                  setRemovingBudget({
                                    id: row.budgetId as Id<"costCenterBudgets">,
                                    costCenter: row.costCenter,
                                  })
                                }
                              >
                                <Trash2 />
                                Remove budget
                              </DropdownMenuItem>
                            ) : null}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </TableCell>
                    ) : null}
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
      </TableFrame>

      {summary.projectBudgets.length > 0 ? (
        <Section title="Project budgets">
          <TableFrame>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Project budget</TableHead>
                  <TableHead>Cost center</TableHead>
                  <TableHead className="text-right">Budget</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {summary.projectBudgets.map((project) => (
                  <TableRow key={project.id}>
                    <TableCell>
                      <Link to="/projects/$projectId" params={{ projectId: project.id }} className="font-medium text-primary hover:underline">
                        {project.name}
                      </Link>
                    </TableCell>
                    <TableCell>{project.costCenter}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatMinor(project.budgetMinor, project.currency)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableFrame>
        </Section>
      ) : null}

      {hasSales ? (
        <Section
          title={`Asset sales in FY${summary.fiscalYear}`}
          description="Proceeds recorded when devices were sold during this fiscal year."
        >
          <TableFrame>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Asset</TableHead>
                  <TableHead>Sold</TableHead>
                  <TableHead className="hidden sm:table-cell">Buyer</TableHead>
                  <TableHead className="hidden md:table-cell">Cost center</TableHead>
                  <TableHead className="hidden md:table-cell">Receipt</TableHead>
                  <TableHead className="text-right">Proceeds</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {summary.saleProceeds.sales.map((sale) => (
                  <TableRow key={sale.disposalId}>
                    <TableCell>
                      <Link to="/assets/$assetId" params={{ assetId: sale.assetId }} className="font-medium text-primary hover:underline">
                        <span className="font-mono text-xs">{sale.assetTag}</span> · {sale.assetName}
                      </Link>
                    </TableCell>
                    <TableCell className="text-sm">{formatDay(sale.soldDay)}</TableCell>
                    <TableCell className="hidden sm:table-cell text-sm">{sale.buyerName ?? "—"}</TableCell>
                    <TableCell className="hidden md:table-cell text-sm text-muted-foreground">{sale.costCenter ?? "No cost center"}</TableCell>
                    <TableCell className="hidden md:table-cell text-sm">
                      {sale.receiptId && sale.receiptStatus ? (
                        <Link to="/receipts/$receiptId" params={{ receiptId: sale.receiptId }} className="inline-flex items-center hover:opacity-80">
                          <ReceiptStatusBadge status={sale.receiptStatus} />
                        </Link>
                      ) : (
                        "—"
                      )}
                    </TableCell>
                    <TableCell className="text-right font-medium tabular-nums">
                      {formatMinor(sale.proceedsMinor, sale.currency)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableFrame>
        </Section>
      ) : null}

      <div className="flex flex-col gap-1 text-sm text-muted-foreground">
        <p>
          Spent is the purchase cost of assets bought in this fiscal year, archived ones included. Sale proceeds follow the sale
          date in this fiscal year. An asset is charged to its own cost center, set on the asset
          {summary.directoryCostCenters ? ", or else to its current holder's directory cost center" : ""}. There is no currency
          conversion.
        </p>
        {summary.saleProceeds.unassigned.length > 0 ? (
          <p>
            Sale proceeds without a cost center:{" "}
            {summary.saleProceeds.unassigned.map((row) => formatMinor(row.proceedsMinor, row.currency)).join(" + ")}.
          </p>
        ) : null}
        {summary.missingCost > 0 ? (
          <p>
            {summary.missingCost} asset{summary.missingCost === 1 ? " was" : "s were"} bought this year without a purchase cost and{" "}
            {summary.missingCost === 1 ? "is" : "are"} not counted.
          </p>
        ) : null}
        {summary.capped || summary.saleProceeds.capped ? (
          <p>Only the first 5,000 records were read, so totals may be low.</p>
        ) : null}
        {summary.canEdit ? (
          <p>
            Depreciation and the fiscal year start are set in{" "}
            <Link to="/admin/finance" className="text-primary hover:underline">
              Administration → Finance
            </Link>
            .
          </p>
        ) : null}
      </div>

      <ConfirmDialog
        open={removingBudget !== null}
        onOpenChange={(open) => {
          if (!open) setRemovingBudget(null);
        }}
        destructive
        title="Remove budget?"
        description={
          removingBudget
            ? `Remove the FY${summary.fiscalYear} budget for ${removingBudget.costCenter}? Recorded spend on assets stays unchanged.`
            : undefined
        }
        confirmLabel="Remove budget"
        onConfirm={async () => {
          if (!removingBudget) return;
          try {
            await remove({ budgetId: removingBudget.id });
            toast.success(`Removed the ${removingBudget.costCenter} budget.`);
            setRemovingBudget(null);
          } catch (error) {
            toast.error(readConvexError(error, "Could not remove the budget."));
            return false;
          }
        }}
      />

      <Dialog open={editing !== null} onOpenChange={(open) => (open ? null : setEditing(null))}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editing?.locked ? `${editing.costCenter} budget` : "Add budget"}</DialogTitle>
            <DialogDescription>FY{summary.fiscalYear}. One budget per cost center and currency.</DialogDescription>
          </DialogHeader>
          {editing ? (
            <BudgetForm
              fiscalYear={summary.fiscalYear}
              initial={editing}
              suggestions={summary.rows.map((row) => row.costCenter)}
              onSaved={() => setEditing(null)}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </Page>
  );
}

function BudgetForm({
  fiscalYear,
  initial,
  suggestions,
  onSaved,
}: {
  fiscalYear: number;
  initial: Editing;
  suggestions: string[];
  onSaved: () => void;
}) {
  const save = useMutation(api.fiscal.setBudget);
  const [costCenter, setCostCenter] = useState(initial.costCenter);
  const [amount, setAmount] = useState(() => moneyDraft(initial.amountMinor, initial.currency));
  const [notes, setNotes] = useState(initial.notes ?? "");
  const [busy, setBusy] = useState(false);

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        const money = readMoney(amount, "Budget");
        if (!money.ok) {
          toast.error(money.error);
          return;
        }
        if (!money.value) {
          toast.error("Enter the budget amount.");
          return;
        }
        setBusy(true);
        void save({
          fiscalYear,
          costCenter,
          currency: money.value.currency,
          amountMinor: money.value.minor,
          ...(notes.trim() ? { notes: notes.trim() } : {}),
        })
          .then(() => {
            toast.success("Budget saved.");
            onSaved();
          })
          .catch((error: unknown) => toast.error(readConvexError(error, "Could not save the budget.")))
          .finally(() => setBusy(false));
      }}
    >
      <Field>
        <FieldLabel htmlFor="budget-cost-center">Cost center</FieldLabel>
        <Input
          id="budget-cost-center"
          value={costCenter}
          maxLength={64}
          required
          disabled={initial.locked}
          autoComplete="off"
          list="budget-cost-centers"
          onChange={(event) => setCostCenter(event.target.value)}
        />
        <datalist id="budget-cost-centers">
          {[...new Set(suggestions)].map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
        <FieldDescription>Matches the cost center on assets and in the directory, ignoring case.</FieldDescription>
      </Field>
      <MoneyFields id="budget-amount" label="Budget" value={amount} onChange={setAmount} placeholder="50000.00" />
      <Field>
        <FieldLabel htmlFor="budget-notes">Notes (optional)</FieldLabel>
        <Input id="budget-notes" value={notes} maxLength={200} onChange={(event) => setNotes(event.target.value)} />
      </Field>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onSaved}>
          Cancel
        </Button>
        <Button type="submit" disabled={busy}>
          Save budget
        </Button>
      </DialogFooter>
    </form>
  );
}

function MoneyLines({ rows, pick }: { rows: BudgetCurrencyTotal[]; pick: (row: BudgetCurrencyTotal) => number }) {
  return (
    <span className="flex flex-col tabular-nums">
      {rows.map((row) => (
        <span key={row.currency} className={rows.length > 1 ? "text-lg" : undefined}>
          {formatMinor(pick(row), row.currency)}
        </span>
      ))}
    </span>
  );
}
