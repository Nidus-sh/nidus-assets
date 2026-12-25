import { FieldReports, FieldAdmin } from "~/components/record-fields";
import { api } from "@itam/convex/api";
import {
  CATEGORY_KINDS,
  CATEGORY_KIND_LABELS,
  readConvexError,
  type CategoryKind,
} from "@itam/shared";
import { createFileRoute, Link, Outlet, useMatch, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { ChevronRight, LayoutTemplate, Plus } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { TableSkeleton } from "~/components/loading";
import { OptionSelect } from "~/components/option-select";
import {
  Page,
  PageHeader,
  SearchInput,
  SortHeader,
  StatGrid,
  StatTile,
  TableFrame,
  TableMessage,
  Toolbar,
  ariaSortFor,
  clickableRow,
  type SortState,
} from "~/components/page-kit";
import { ToneBadge } from "~/components/status-badges";
import { Button } from "~/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "~/components/ui/dialog";
import { Field, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";

export const Route = createFileRoute("/_app/categories")({
  head: () => ({ meta: [{ title: "Categories · Nidus" }] }),
  component: CategoriesRoute,
});

function CategoriesRoute() {
  const detail = useMatch({ from: "/_app/categories/$categoryId", shouldThrow: false });
  return detail ? <Outlet /> : <CategoriesPage />;
}

const KIND_TONES = { asset: "info", stock: "good", both: "neutral" } as const;
type CategorySortKey = "name" | "kind";

function CategoriesPage() {
  const categories = useQuery(api.categories.list, { includeArchived: false });
  const [creating, setCreating] = useState(false);
  const navigate = useNavigate();
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState<CategoryKind | "">("");
  const [sort, setSort] = useState<SortState<CategorySortKey>>({ key: "name", direction: "asc" });
  const rows = categories?.categories ?? [];
  const term = search.trim().toLowerCase();
  const filtered = rows
    .filter((row) => !kind || row.kind === kind)
    .filter((row) => !term || row.name.toLowerCase().includes(term));
  const visible = [...filtered].sort((left, right) => {
    const cmp =
      sort.key === "name"
        ? left.name.localeCompare(right.name)
        : CATEGORY_KIND_LABELS[left.kind].localeCompare(CATEGORY_KIND_LABELS[right.kind]);
    return sort.direction === "asc" ? cmp : -cmp;
  });
  const count = (value: CategoryKind) => rows.filter((row) => row.kind === value).length;
  const pick = (value: CategoryKind) => setKind((now) => (now === value ? "" : value));

  return (
    <Page>
      <PageHeader
        title="Categories"
        description="How assets and stock are grouped, and the custom fields each category asks for."
        actions={
          <>
            <Button asChild variant="outline">
              <Link to="/categories/templates">
                <LayoutTemplate />
                From a template
              </Link>
            </Button>
            <Button type="button" onClick={() => setCreating(true)}>
              <Plus />
              New category
            </Button>
          </>
        }
      />

      <Tabs defaultValue="categories" className="gap-6">
        <TabsList>
          <TabsTrigger value="categories">Categories</TabsTrigger>
          <TabsTrigger value="fields">Custom fields</TabsTrigger>
        </TabsList>

        <TabsContent value="categories" className="flex flex-col gap-6">
          <StatGrid>
            <StatTile label="Categories" value={categories ? rows.length : null} onClick={() => setKind("")} active={kind === ""} />
            <StatTile label="Asset" value={categories ? count("asset") : null} onClick={() => pick("asset")} active={kind === "asset"} />
            <StatTile label="Stock" value={categories ? count("stock") : null} onClick={() => pick("stock")} active={kind === "stock"} />
            <StatTile label="Both" value={categories ? count("both") : null} onClick={() => pick("both")} active={kind === "both"} />
          </StatGrid>

          <div className="flex flex-col gap-3">
            <Toolbar>
              <SearchInput value={search} onChange={setSearch} placeholder="Search categories" />
            </Toolbar>
            <TableFrame>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead aria-sort={ariaSortFor(sort, "name")}>
                      <SortHeader column="name" sort={sort} onSort={setSort}>
                        Name
                      </SortHeader>
                    </TableHead>
                    <TableHead aria-sort={ariaSortFor(sort, "kind")}>
                      <SortHeader column="kind" sort={sort} onSort={setSort}>
                        Used for
                      </SortHeader>
                    </TableHead>
                    <TableHead className="w-8" />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {categories === undefined ? (
                    <TableSkeleton colSpan={3} label="Loading categories…" />
                  ) : visible.length === 0 ? (
                    <TableMessage colSpan={3}>
                      {rows.length === 0 ? (
                        <>
                          No categories yet.{" "}
                          <Link to="/categories/templates" className="text-primary hover:underline">
                            Start from a template
                          </Link>
                          .
                        </>
                      ) : (
                        "No category matches these filters."
                      )}
                    </TableMessage>
                  ) : (
                    visible.map((category) => (
                      <TableRow
                        key={category.id}
                        {...clickableRow(
                          () => void navigate({ to: "/categories/$categoryId", params: { categoryId: category.id } }),
                          `Open ${category.name}`,
                        )}
                      >
                        <TableCell>
                          <div>
                            <Link
                              to="/categories/$categoryId"
                              params={{ categoryId: category.id }}
                              className="font-medium hover:underline"
                            >
                              {category.name}
                            </Link>
                          </div>
                          {category.description ? (
                            <div className="truncate text-xs text-muted-foreground">{category.description}</div>
                          ) : null}
                        </TableCell>
                        <TableCell>
                          <ToneBadge tone={KIND_TONES[category.kind]}>{CATEGORY_KIND_LABELS[category.kind]}</ToneBadge>
                        </TableCell>
                        <TableCell>
                          <ChevronRight className="size-4 text-muted-foreground" />
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </TableFrame>
          </div>
        </TabsContent>

        <TabsContent value="fields" className="flex flex-col gap-6">
          <FieldAdmin />
          <FieldReports kind="categories" />
          <FieldReports kind="assetModels" />
        </TabsContent>
      </Tabs>

      <Dialog open={creating} onOpenChange={setCreating}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>New category</DialogTitle>
            <DialogDescription>Asset and stock categories can define custom fields. Both-kind categories apply category fields to tagged assets.</DialogDescription>
          </DialogHeader>
          <CreateCategoryForm onCreated={() => setCreating(false)} />
        </DialogContent>
      </Dialog>
    </Page>
  );
}

function CreateCategoryForm({ onCreated }: { onCreated: () => void }) {
  const create = useMutation(api.categories.create);
  const [name, setName] = useState("");
  const [kind, setKind] = useState<CategoryKind>("asset");
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        setBusy(true);
        void create({ name, kind })
          .then(() => {
            toast.success("Category created");
            onCreated();
          })
          .catch((error: unknown) => toast.error(readConvexError(error, "Could not create the category.")))
          .finally(() => setBusy(false));
      }}
    >
      <div className="grid gap-4 sm:grid-cols-[1fr_10rem]">
        <Field>
          <FieldLabel htmlFor="category-name">Name</FieldLabel>
          <Input id="category-name" value={name} onChange={(event) => setName(event.target.value)} required />
        </Field>
        <Field>
          <FieldLabel htmlFor="category-kind">Used for</FieldLabel>
          <OptionSelect
            id="category-kind"
            value={kind}
            onValueChange={(value) => setKind(value as CategoryKind)}
            options={CATEGORY_KINDS.map((value) => ({ value, label: CATEGORY_KIND_LABELS[value] }))}
          />
          {kind === "both" ? (
            <p className="text-xs text-muted-foreground">Stock you can issue as assets, one per unit, like laptops.</p>
          ) : null}
        </Field>
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCreated}>
          Cancel
        </Button>
        <Button type="submit" disabled={busy}>
          Create category
        </Button>
      </DialogFooter>
    </form>
  );
}
