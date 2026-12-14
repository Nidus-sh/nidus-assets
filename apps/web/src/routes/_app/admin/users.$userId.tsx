import { api } from "@itam/convex/api";
import { useMyAccess } from "~/components/access-gate";
import type { Id } from "@itam/convex/dataModel";
import { ROLE_DETAILS, ROLE_KEYS, readConvexError, type RoleKey } from "@itam/shared";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { ChevronRight, Pencil } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { BlockSkeleton, PageSkeleton } from "~/components/loading";
import { EditNameDialog } from "~/components/edit-name-dialog";
import { Initials } from "~/components/initials";
import { OptionSelect } from "~/components/option-select";
import { Page, PageHeader, Section } from "~/components/page-kit";
import { ToneBadge } from "~/components/status-badges";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Input } from "~/components/ui/input";

export const Route = createFileRoute("/_app/admin/users/$userId")({
  component: UserPage,
});

const roleName = (key: string) => (ROLE_DETAILS as Record<string, { name: string } | undefined>)[key]?.name ?? key;
const roleOptions = ROLE_KEYS.map((key) => ({ value: key, label: roleName(key) }));

type ScopeRow = { id: Id<"locations">; name: string; path: string; isArchived: boolean };

function UserPage() {
  const { userId } = Route.useParams();
  const access = useMyAccess();
  const allowed = access?.permissions.includes("admin.access") ?? false;
  const data = useQuery(api.companyUsers.getUser, allowed ? { userId: userId as Id<"users"> } : "skip");
  const setName = useMutation(api.companyUsers.setUserDisplayName);
  const [renaming, setRenaming] = useState(false);

  if (access && !allowed) {
    return (
      <Alert>
        <AlertTitle>Administration is closed</AlertTitle>
        <AlertDescription>User management requires the Admin role.</AlertDescription>
      </Alert>
    );
  }
  if (data === undefined) {
    return <PageSkeleton variant="settings" label="Loading person…" />;
  }
  const { user } = data;
  // SSO-only once the add-on is enabled and a directory is configured;
  // until then password sign-in (and direct roles) stay available.
  const sso = data.ssoAddonEnabled && data.ssoConfigured;
  const isAdmin = user.roles.some((row) => row.key === "admin");

  return (
    <Page>
      <PageHeader
        eyebrow={
          <span className="flex items-center gap-1">
            <Link to="/admin/users" className="hover:text-foreground hover:underline">
              Users
            </Link>
            <ChevronRight className="size-3" />
          </span>
        }
        title={
          <span className="flex items-center gap-3">
            <Initials name={user.displayName} className="size-10 text-sm" />
            {user.displayName}
          </span>
        }
        description={
          <span className="mt-1 flex flex-wrap items-center gap-2">
            {user.isOwner ? <ToneBadge tone="info">Company owner</ToneBadge> : null}
            {user.roles.length === 0 ? <ToneBadge tone="muted">No role</ToneBadge> : null}
            {user.roles.map((row) => (
              <ToneBadge key={`${row.key}-${row.source}`} tone={row.key === "admin" ? "info" : "neutral"}>
                {roleName(row.key)}
              </ToneBadge>
            ))}
            <span className="break-all">{user.email ?? "No email"}</span>
          </span>
        }
        actions={
          <Button type="button" variant="outline" onClick={() => setRenaming(true)}>
            <Pencil />
            Edit name
          </Button>
        }
      />

      {/* Role and Sign-in sit side by side with the same header height and stretched boxes, so they line up. */}
      <div className="grid gap-6 lg:grid-cols-2">
        <RoleSection userId={user.id} roles={user.roles} sso={sso} />
        {!sso ? (
          <SignInSection
            userId={user.id}
            hasPassword={user.hasPassword}
            invitePending={user.invitePending}
            emailVerified={user.emailVerified}
            emailReady={data.emailReady}
          />
        ) : null}
      </div>
      <LocationScopeSection key={user.id} userId={user.id} saved={user.locationScope} isAdmin={isAdmin} />

      <EditNameDialog
        open={renaming}
        onOpenChange={setRenaming}
        title={`Edit name for ${user.displayName}`}
        description="The new name shows everywhere in this company. This writes an audit event."
        currentName={user.displayName}
        directoryName={user.fromDirectory ? user.directoryDisplayName : null}
        customName={user.customName}
        onSave={async (name) => {
          await setName({ userId: user.id, displayName: name });
          toast.success("Name saved");
        }}
      />
    </Page>
  );
}

function RoleSection({ userId, roles, sso }: { userId: Id<"users">; roles: Array<{ key: string; source: string }>; sso: boolean }) {
  const setRole = useMutation(api.companyUsers.setUserRole);
  return (
    <Section title="Role" description={sso ? "Set by Entra group mappings." : "What this person can see and do."}>
      <div className="flex-1 rounded-lg border p-4">
        {sso ? (
          <div className="flex flex-wrap gap-1">
            {roles.length === 0 ? <ToneBadge tone="muted">No role</ToneBadge> : null}
            {roles.map((row) => (
              <ToneBadge key={`${row.key}-${row.source}`}>{roleName(row.key)}</ToneBadge>
            ))}
          </div>
        ) : (
          <OptionSelect
            ariaLabel="Role"
            value={roles[0]?.key ?? "viewer"}
            onValueChange={(value) => {
              void setRole({ userId, roleKey: value as RoleKey })
                .then(() => toast.success("Role saved"))
                .catch((error: unknown) => toast.error(readConvexError(error, "Role failed")));
            }}
            options={roleOptions}
          />
        )}
      </div>
    </Section>
  );
}

/**
 * Location scope (#66): limits a person's asset and stock work to some
 * locations and everything under them. Nothing ticked means all locations.
 */
function LocationScopeSection({ userId, saved, isAdmin }: { userId: Id<"users">; saved: ScopeRow[]; isAdmin: boolean }) {
  const locations = useQuery(api.locations.list, {});
  const setScope = useMutation(api.companyUsers.setLocationScope);
  const [picked, setPicked] = useState<Set<string>>(() => new Set(saved.map((row) => row.id)));
  const [saving, setSaving] = useState(false);
  const savedKey = saved.map((row) => row.id).sort().join(",");
  const dirty = [...picked].sort().join(",") !== savedKey;
  const rows = locations?.locations ?? [];
  // Archived scope roots stay listed so they can be removed.
  const archivedSaved = saved.filter((row) => row.isArchived && !rows.some((location) => location.id === row.id));
  const toggle = (id: string, on: boolean) =>
    setPicked((current) => {
      const next = new Set(current);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  return (
    <Section
      title="Locations"
      description={
        isAdmin
          ? "Admins always work in every location. A limit saved here applies only if they lose the Admin role."
          : "Limit this person's asset and stock work to these locations and everything under them. Leave all unticked for every location."
      }
      actions={
        <span className="text-sm text-muted-foreground">
          {picked.size === 0 ? "Every location" : `${picked.size} selected`}
        </span>
      }
    >
      {locations === undefined ? (
        <BlockSkeleton lines={6} label="Loading locations…" />
      ) : rows.length === 0 && archivedSaved.length === 0 ? (
        <p className="text-sm text-muted-foreground">No locations yet.</p>
      ) : (
        // One block per top-level location, flowed into columns on wide screens.
        <div className="columns-1 gap-6 rounded-lg border p-3 sm:columns-2 xl:columns-3">
          {groupByRoot([...rows, ...archivedSaved]).map((group) => (
            <div key={group[0]!.id} className="mb-3 break-inside-avoid">
              {group.map((location) => {
                const depth = Math.max(0, location.path.split("/").filter(Boolean).length - 1);
                const id = `scope-${location.id}`;
                return (
                  <label
                    key={location.id}
                    htmlFor={id}
                    className={`flex items-center gap-2 rounded-md py-1.5 pr-2 text-sm hover:bg-muted/50 ${depth === 0 ? "font-medium" : ""}`}
                    style={{ paddingLeft: 8 + depth * 20 }}
                  >
                    <Checkbox id={id} checked={picked.has(location.id)} onCheckedChange={(value) => toggle(location.id, value === true)} />
                    <span className="truncate">{location.name}</span>
                    {location.isArchived ? <ToneBadge tone="muted">Archived</ToneBadge> : null}
                  </label>
                );
              })}
            </div>
          ))}
        </div>
      )}
      <div className="flex items-center gap-2">
        <Button
          type="button"
          disabled={!dirty || saving}
          onClick={() => {
            setSaving(true);
            void setScope({ userId, locationIds: [...picked] as Array<Id<"locations">> })
              .then((result) =>
                toast.success(
                  result.locationCount === 0
                    ? "Works in every location"
                    : `Limited to ${result.locationCount} location${result.locationCount === 1 ? "" : "s"}`,
                ),
              )
              .catch((error: unknown) => toast.error(readConvexError(error, "Could not save locations")))
              .finally(() => setSaving(false));
          }}
        >
          {saving ? "Saving…" : "Save locations"}
        </Button>
        {picked.size > 0 ? (
          <Button type="button" variant="ghost" disabled={saving} onClick={() => setPicked(new Set())}>
            Clear
          </Button>
        ) : null}
      </div>
    </Section>
  );
}

/** Splits a path-sorted location list into runs that each start at a top-level location. */
function groupByRoot<T extends { path: string }>(rows: T[]) {
  const sorted = [...rows].sort((left, right) => left.path.localeCompare(right.path));
  const groups: T[][] = [];
  for (const row of sorted) {
    const depth = row.path.split("/").filter(Boolean).length - 1;
    if (depth <= 0 || groups.length === 0) groups.push([row]);
    else groups[groups.length - 1]!.push(row);
  }
  return groups;
}

function SignInSection({
  userId,
  hasPassword,
  invitePending,
  emailVerified,
  emailReady,
}: {
  userId: Id<"users">;
  hasPassword: boolean;
  invitePending: boolean;
  emailVerified: boolean;
  emailReady: boolean;
}) {
  const sendLink = useMutation(api.passwordReset.sendCompanyResetLink);
  const resetPassword = useMutation(api.companyUsers.resetUserPassword);
  const [sending, setSending] = useState(false);
  const [password, setPassword] = useState("");
  return (
    <Section
      title="Sign-in"
      description={
        !hasPassword
          ? "No password yet. Set one to let them sign in."
          : invitePending
            ? "They have not set a password from their invite yet."
            : emailVerified
              ? "They can reset a forgotten password from the sign-in page."
              : "Self-service reset stays off until they confirm their email."
      }
      actions={
        hasPassword ? (
          invitePending ? (
            <ToneBadge tone="warn">Invite not accepted</ToneBadge>
          ) : emailVerified ? (
            <ToneBadge tone="good">Email confirmed</ToneBadge>
          ) : (
            <ToneBadge tone="muted">Email not confirmed</ToneBadge>
          )
        ) : null
      }
    >
      <div className="flex flex-1 flex-col gap-3 rounded-lg border p-4">
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void resetPassword({ userId, password })
              .then(() => {
                toast.success("Password reset");
                setPassword("");
              })
              .catch((error: unknown) => toast.error(readConvexError(error, "Reset failed")));
          }}
        >
          <Input
            type="password"
            aria-label="New password"
            placeholder="New password (12+ characters)"
            autoComplete="new-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
          <Button type="submit" variant="outline" disabled={password.length < 12}>
            Reset
          </Button>
        </form>
        {hasPassword && emailReady ? (
          <Button
            type="button"
            variant="outline"
            className="self-start"
            disabled={sending}
            onClick={() => {
              setSending(true);
              void sendLink({ userId })
                .then((result) => toast.success(result.kind === "invite" ? `Invite sent to ${result.email}` : `Reset link sent to ${result.email}`))
                .catch((error: unknown) => toast.error(readConvexError(error, "Email failed")))
                .finally(() => setSending(false));
            }}
          >
            {sending ? "Sending…" : invitePending ? "Resend invite" : "Or email them a reset link"}
          </Button>
        ) : null}
      </div>
    </Section>
  );
}
