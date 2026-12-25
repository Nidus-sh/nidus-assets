import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { useMyAccess } from "~/components/access-gate";
import { PERMISSION_LABELS, ROLE_DETAILS, ROLE_KEYS, readConvexError, type RoleKey } from "@itam/shared";
import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { Plus, X } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "~/components/confirm-dialog";
import { PageSkeleton, TableSkeleton } from "~/components/loading";
import { OptionSelect } from "~/components/option-select";
import { Page, SearchInput, StatGrid, StatTile, TableFrame, TableMessage, Toolbar } from "~/components/page-kit";
import { SsoAddonNotice } from "~/components/sso-addon-notice";
import { ToneBadge } from "~/components/status-badges";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "~/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";

export const Route = createFileRoute("/_app/admin/groups")({
  head: () => ({ meta: [{ title: "Group mappings · Nidus" }] }),
  component: GroupMappingsPage,
});

const roleOptions = ROLE_KEYS.map((key) => ({
  value: key,
  label: (ROLE_DETAILS as Record<string, { name: string } | undefined>)[key]?.name ?? key,
}));

function GroupMappingsPage() {
  const access = useMyAccess();
  const allowed = access?.permissions.includes("admin.access") ?? false;
  const ssoAddonEnabled = access?.company?.ssoAddonEnabled;
  const showSsoNotice = access !== undefined && ssoAddonEnabled === false;
  const mappings = useQuery(api.authz.listGroupMappings, allowed && !showSsoNotice ? {} : "skip");
  const catalog = useQuery(api.authz.listRoleCatalog, allowed && !showSsoNotice ? {} : "skip");
  const remove = useMutation(api.authz.removeGroupMapping);
  const [adding, setAdding] = useState(false);
  const [search, setSearch] = useState("");
  const [removing, setRemoving] = useState<{ id: Id<"entraGroupRoleMappings">; label: string } | null>(null);

  if (access === undefined) {
    return <PageSkeleton variant="list" label="Loading group mappings…" />;
  }
  if (!allowed) {
    return (
      <Alert>
        <AlertTitle>Administration is closed</AlertTitle>
        <AlertDescription>Group mappings require the Admin role. Your current roles do not include it.</AlertDescription>
      </Alert>
    );
  }
  if (showSsoNotice) {
    return <SsoAddonNotice />;
  }

  const rows = mappings?.mappings ?? [];
  const term = search.trim().toLowerCase();
  const visible = rows.filter(
    (row) =>
      !term ||
      (row.displayLabel ?? "").toLowerCase().includes(term) ||
      row.entraGroupObjectId.toLowerCase().includes(term) ||
      row.roleName.toLowerCase().includes(term),
  );
  const rolesUsed = new Set(rows.map((row) => row.roleName)).size;

  return (
    <Page>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="max-w-2xl text-sm text-muted-foreground">
          Map Microsoft Entra security groups to Nidus roles. People in no mapped group stay signed in and blocked.
        </p>
        <Button type="button" onClick={() => setAdding(true)} className="shrink-0 self-start sm:self-auto">
          <Plus />
          Add mapping
        </Button>
      </div>

      <StatGrid className="lg:grid-cols-3">
        <StatTile label="Mappings" value={mappings ? rows.length : null} />
        <StatTile label="Roles granted" value={mappings ? rolesUsed : null} hint={`of ${ROLE_KEYS.length}`} />
        <StatTile
          label="Admin groups"
          value={mappings ? rows.filter((row) => row.roleName.toLowerCase() === "admin").length : null}
          tone={mappings && !rows.some((row) => row.roleName.toLowerCase() === "admin") ? "warn" : undefined}
          hint="Keep at least one"
        />
      </StatGrid>

      <Tabs defaultValue="mappings" className="gap-4">
        <TabsList>
          <TabsTrigger value="mappings">Mappings</TabsTrigger>
          <TabsTrigger value="roles">Role permissions</TabsTrigger>
        </TabsList>

        <TabsContent value="mappings" className="flex flex-col gap-3">
          <Toolbar>
            <SearchInput value={search} onChange={setSearch} placeholder="Search label, object ID, or role" />
          </Toolbar>
          <TableFrame>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Group</TableHead>
                  <TableHead>Role</TableHead>
                  <TableHead className="w-10" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {mappings === undefined ? (
                  <TableSkeleton colSpan={3} label="Loading mappings…" />
                ) : visible.length === 0 ? (
                  <TableMessage colSpan={3}>
                    {rows.length === 0
                      ? "No mappings yet. Set ITAM_BOOTSTRAP_ADMIN_GROUP_ID if the first admin cannot reach this screen."
                      : "No mapping matches that search."}
                  </TableMessage>
                ) : (
                  visible.map((mapping) => (
                    <TableRow key={mapping.id}>
                      <TableCell>
                        <div className="font-medium">{mapping.displayLabel ?? "Unlabeled group"}</div>
                        <div className="font-mono text-xs text-muted-foreground">{mapping.entraGroupObjectId}</div>
                      </TableCell>
                      <TableCell>
                        <ToneBadge tone={mapping.roleName.toLowerCase() === "admin" ? "info" : "neutral"}>{mapping.roleName}</ToneBadge>
                      </TableCell>
                      <TableCell>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="size-8"
                          aria-label={`Remove mapping for ${mapping.displayLabel ?? mapping.entraGroupObjectId}`}
                          onClick={() =>
                            setRemoving({
                              id: mapping.id,
                              label: mapping.displayLabel ?? mapping.entraGroupObjectId,
                            })
                          }
                        >
                          <X />
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </TableFrame>
          {mappings?.capped ? <p className="text-sm text-muted-foreground">Showing the first 50 mappings.</p> : null}
        </TabsContent>

        <TabsContent value="roles" className="flex flex-col gap-3">
          <p className="text-sm text-muted-foreground">
            The first seed writes this matrix. Later edits in the database are kept; this screen does not rewrite them.
          </p>
          <div className="grid gap-3 md:grid-cols-2">
            {(catalog ?? []).map((role) => (
              <div key={role.key} className="flex flex-col gap-2 rounded-lg border bg-card p-4 text-card-foreground">
                <div>
                  <p className="font-medium">{role.name}</p>
                  <p className="text-sm text-muted-foreground">{role.description}</p>
                </div>
                <div className="flex flex-wrap gap-1">
                  {role.permissions.map((permission) => (
                    <ToneBadge key={permission} tone="muted">
                      {PERMISSION_LABELS[permission as keyof typeof PERMISSION_LABELS] ?? permission}
                    </ToneBadge>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </TabsContent>
      </Tabs>

      <ConfirmDialog
        destructive
        open={removing !== null}
        onOpenChange={(next) => !next && setRemoving(null)}
        title={`Remove mapping for “${removing?.label}”?`}
        description="People who rely only on this Entra group will lose this Nidus role on their next access refresh."
        confirmLabel="Remove mapping"
        onConfirm={async () => {
          if (!removing) return;
          try {
            await remove({ mappingId: removing.id });
            toast.success("Mapping removed");
          } catch (caught) {
            toast.error(readConvexError(caught, "Remove failed"));
            return false;
          }
        }}
      />

      <Dialog open={adding} onOpenChange={setAdding}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add a mapping</DialogTitle>
            <DialogDescription>
              The tenant is the organization saved in Entra sign-in settings, or MICROSOFT_TENANT_ID until those are saved.
            </DialogDescription>
          </DialogHeader>
          <AddMappingForm onDone={() => setAdding(false)} />
        </DialogContent>
      </Dialog>
    </Page>
  );
}

function AddMappingForm({ onDone }: { onDone: () => void }) {
  const upsert = useMutation(api.authz.upsertGroupMapping);
  const [groupId, setGroupId] = useState("");
  const [roleKey, setRoleKey] = useState<RoleKey>("viewer");
  const [label, setLabel] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        setPending(true);
        setError(null);
        void upsert({ entraGroupObjectId: groupId, roleKey, displayLabel: label.trim() || undefined })
          .then(() => {
            toast.success("Group mapping saved");
            onDone();
          })
          .catch((caught: unknown) => setError(readConvexError(caught, "The mapping was rejected.")))
          .finally(() => setPending(false));
      }}
    >
      <Field data-invalid={error ? true : undefined}>
        <FieldLabel htmlFor="group-id">Group object ID</FieldLabel>
        <Input
          id="group-id"
          value={groupId}
          onChange={(event) => setGroupId(event.target.value)}
          placeholder="00000000-0000-0000-0000-000000000000"
          autoComplete="off"
          aria-invalid={error ? true : undefined}
          className="font-mono"
        />
        <FieldDescription>Entra admin center → Groups → the group → Object ID. Not the group name.</FieldDescription>
        {error ? <FieldError>{error}</FieldError> : null}
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="role">Role</FieldLabel>
          <OptionSelect id="role" value={roleKey} onValueChange={(value) => setRoleKey(value as RoleKey)} options={roleOptions} />
        </Field>
        <Field>
          <FieldLabel htmlFor="label">Label</FieldLabel>
          <Input id="label" value={label} onChange={(event) => setLabel(event.target.value)} placeholder="IT asset admins" />
        </Field>
      </div>
      <p className="text-xs text-muted-foreground">The label is shown here only. It is never used to match a sign-in.</p>
      <DialogFooter>
        <Button type="button" variant="outline" disabled={pending} onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" disabled={pending}>
          {pending ? "Saving…" : "Save mapping"}
        </Button>
      </DialogFooter>
    </form>
  );
}
