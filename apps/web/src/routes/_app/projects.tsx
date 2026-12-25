import { api } from "@itam/convex/api";
import { useMyAccess } from "~/components/access-gate";
import { PROJECT_STATUS_LABELS, PROJECT_STATUSES, type ProjectStatus } from "@itam/shared";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQuery } from "convex/react";
import { ChevronRight, FileDown, Plus } from "lucide-react";
import { useState } from "react";
import { PageSkeleton, TableSkeleton } from "~/components/loading";
import { ProjectForm, emptyProject } from "~/components/project-form";
import { ModuleOff, ProjectStatusBadge, formatDay } from "~/components/projects-kit";
import { CheckField } from "~/components/check-field";
import {
  FilterSelect,
  Page,
  PageHeader,
  SearchInput,
  SortHeader,
  TableFrame,
  TableMessage,
  Toolbar,
  ariaSortFor,
  clickableRow,
  type SortState,
} from "~/components/page-kit";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "~/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { useFeature } from "~/lib/features";
import { useDebounced } from "~/lib/use-debounced";
import { Link } from "@tanstack/react-router";

export const Route = createFileRoute("/_app/projects")({
  head: () => ({ meta: [{ title: "Projects · Nidus" }] }),
  component: ProjectsPage,
});

type StatusFilter = ProjectStatus | "open" | "";
type ProjectSortKey = "name" | "status" | "owner" | "dates" | "tasks";

function ProjectsPage() {
  const access = useMyAccess();
  const on = useFeature("projects");
  if (access === undefined || on === undefined) return <PageSkeleton variant="list" label="Loading projects…" />;
  if (!on) return <ModuleOff feature="projects" />;
  if (!access?.permissions.includes("projects.read")) {
    return (
      <Alert>
        <AlertTitle>Projects are closed</AlertTitle>
        <AlertDescription>Projects need the View projects permission.</AlertDescription>
      </Alert>
    );
  }
  return <ProjectsList canExport={!access.locationScope} />;
}

function ProjectsList({ canExport }: { canExport: boolean }) {
  const navigate = useNavigate();
  const [text, setText] = useState("");
  const search = useDebounced(text.trim(), 250);
  const [status, setStatus] = useState<StatusFilter>("open");
  const [mine, setMine] = useState(false);
  const [archived, setArchived] = useState(false);
  const [costCenter, setCostCenter] = useState("");
  const [creating, setCreating] = useState(false);
  const [sort, setSort] = useState<SortState<ProjectSortKey>>({ key: "name", direction: "asc" });
  const listed = useQuery(api.projects.list, {
    ...(search ? { search } : {}),
    ...(status ? { status } : {}),
    ...(mine ? { mine: true } : {}),
    ...(archived ? { includeArchived: true } : {}),
    ...(costCenter ? { costCenter } : {}),
  });
  const projects = [...(listed?.projects ?? [])].sort((left, right) => {
    let cmp = 0;
    if (sort.key === "name") cmp = left.name.localeCompare(right.name);
    else if (sort.key === "status") cmp = PROJECT_STATUS_LABELS[left.status].localeCompare(PROJECT_STATUS_LABELS[right.status]);
    else if (sort.key === "owner") cmp = (left.ownerName ?? "").localeCompare(right.ownerName ?? "");
    else if (sort.key === "dates") {
      const a = left.dueDay ?? left.startDay ?? "9999-99-99";
      const b = right.dueDay ?? right.startDay ?? "9999-99-99";
      cmp = a.localeCompare(b);
    } else {
      cmp = (left.openTasks ?? -1) - (right.openTasks ?? -1);
    }
    return sort.direction === "asc" ? cmp : -cmp;
  });

  return (
    <Page>
      <PageHeader
        title="Projects"
        description="Refreshes, office moves, rollouts: who owns them, where, what they used, and what they cost."
        actions={
          <>
            {canExport ? (
              <Button asChild variant="outline">
                <Link to="/exports" search={{ kind: "projects" }}>
                  <FileDown />
                  Export
                </Link>
              </Button>
            ) : null}
            {listed?.canCreate ? (
              <Button type="button" onClick={() => setCreating(true)}>
                <Plus />
                New project
              </Button>
            ) : null}
          </>
        }
      />
      <div className="flex flex-col gap-3">
        <Toolbar>
          <SearchInput value={text} onChange={setText} placeholder="Name, code, description, or cost center" className="sm:max-w-sm" />
          <FilterSelect
            ariaLabel="Status"
            value={status}
            onValueChange={(value) => setStatus(value as StatusFilter)}
            options={[
              { value: "open", label: "Open" },
              { value: "", label: "Any status" },
              ...PROJECT_STATUSES.map((value) => ({ value, label: PROJECT_STATUS_LABELS[value] })),
            ]}
          />
          {listed && listed.costCenters.length > 0 ? (
            <FilterSelect
              ariaLabel="Cost center"
              value={costCenter}
              onValueChange={setCostCenter}
              options={[{ value: "", label: "Any cost center" }, ...listed.costCenters.map((value) => ({ value, label: value }))]}
            />
          ) : null}
          <CheckField id="projects-mine" label="Mine" checked={mine} onCheckedChange={setMine} />
          <CheckField id="projects-archived" label="Include archived" checked={archived} onCheckedChange={setArchived} />
        </Toolbar>
        <TableFrame>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead aria-sort={ariaSortFor(sort, "name")}>
                  <SortHeader column="name" sort={sort} onSort={setSort}>
                    Project
                  </SortHeader>
                </TableHead>
                <TableHead aria-sort={ariaSortFor(sort, "status")}>
                  <SortHeader column="status" sort={sort} onSort={setSort}>
                    Status
                  </SortHeader>
                </TableHead>
                <TableHead className="hidden md:table-cell" aria-sort={ariaSortFor(sort, "owner")}>
                  <SortHeader column="owner" sort={sort} onSort={setSort}>
                    Owner
                  </SortHeader>
                </TableHead>
                <TableHead className="hidden lg:table-cell" aria-sort={ariaSortFor(sort, "dates")}>
                  <SortHeader column="dates" sort={sort} onSort={setSort}>
                    Dates
                  </SortHeader>
                </TableHead>
                <TableHead className="hidden text-right sm:table-cell" aria-sort={ariaSortFor(sort, "tasks")}>
                  <SortHeader column="tasks" sort={sort} onSort={setSort} defaultDirection="desc" align="right">
                    Open tasks
                  </SortHeader>
                </TableHead>
                <TableHead className="w-8" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {listed === undefined ? (
                <TableSkeleton colSpan={6} label="Loading projects…" />
              ) : projects.length === 0 ? (
                <TableMessage colSpan={6}>
                  {text || status !== "open" || mine ? "No project matches these filters." : "No open projects. Create one to start."}
                </TableMessage>
              ) : (
                projects.map((project) => (
                  <TableRow
                    key={project.id}
                    {...clickableRow(
                      () => void navigate({ to: "/projects/$projectId", params: { projectId: project.id } }),
                      `Open ${project.name}`,
                    )}
                  >
                    <TableCell>
                      <div>
                        <Link
                          to="/projects/$projectId"
                          params={{ projectId: project.id }}
                          className="font-medium hover:underline"
                        >
                          {project.name}
                        </Link>
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {[project.code, project.costCenter, project.isArchived ? "Archived" : null].filter(Boolean).join(" · ") || null}
                      </div>
                    </TableCell>
                    <TableCell>
                      <ProjectStatusBadge status={project.status} />
                    </TableCell>
                    <TableCell className="hidden md:table-cell">{project.ownerName ?? "—"}</TableCell>
                    <TableCell className="hidden text-sm text-muted-foreground lg:table-cell">
                      {project.startDay || project.dueDay ? `${formatDay(project.startDay) ?? "…"} → ${formatDay(project.dueDay) ?? "…"}` : "—"}
                    </TableCell>
                    <TableCell className="hidden text-right tabular-nums sm:table-cell">{project.openTasks ?? "—"}</TableCell>
                    <TableCell>
                      <ChevronRight className="size-4 text-muted-foreground" />
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </TableFrame>
        {listed?.capped ? <p className="text-sm text-muted-foreground">Showing the first 500 projects. Search to narrow.</p> : null}
      </div>

      <Dialog open={creating} onOpenChange={setCreating}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>New project</DialogTitle>
            <DialogDescription>You can link assets, stock, invoices and tickets once it exists.</DialogDescription>
          </DialogHeader>
          {creating ? (
            <ProjectForm
              initial={emptyProject()}
              onDone={(projectId) => {
                setCreating(false);
                void navigate({ to: "/projects/$projectId", params: { projectId } });
              }}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </Page>
  );
}
