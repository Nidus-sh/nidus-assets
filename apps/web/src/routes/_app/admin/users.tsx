import { api } from "@itam/convex/api";
import { useMyAccess } from "~/components/access-gate";
import { ROLE_DETAILS, ROLE_KEYS, readConvexError, type RoleKey } from "@itam/shared";
import { createFileRoute, Outlet, useMatch, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { ChevronRight, UserPlus } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { TableSkeleton } from "~/components/loading";
import { Initials } from "~/components/initials";
import { OptionSelect } from "~/components/option-select";
import {
  Page,
  SearchInput,
  StatGrid,
  StatTile,
  TableFrame,
  TableMessage,
  Toolbar,
  clickableRow,
} from "~/components/page-kit";
import { ToneBadge } from "~/components/status-badges";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "~/components/ui/dialog";
import { Field, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { track } from "~/lib/analytics";

export const Route = createFileRoute("/_app/admin/users")({
  head: () => ({ meta: [{ title: "Users · Nidus" }] }),
  component: UsersRoute,
});

function UsersRoute() {
  const detail = useMatch({ from: "/_app/admin/users/$userId", shouldThrow: false });
  return detail ? <Outlet /> : <UsersPage />;
}

const roleName = (key: string) => (ROLE_DETAILS as Record<string, { name: string } | undefined>)[key]?.name ?? key;
const roleOptions = ROLE_KEYS.map((key) => ({ value: key, label: roleName(key) }));

function UsersPage() {
  const access = useMyAccess();
  const allowed = access?.permissions.includes("admin.access") ?? false;
  const data = useQuery(api.companyUsers.listUsers, allowed ? {} : "skip");
  const navigate = useNavigate();
  const [adding, setAdding] = useState(false);
  const [search, setSearch] = useState("");
  const [role, setRoleFilter] = useState<RoleKey | "">("");

  if (access && !allowed) {
    return (
      <Alert>
        <AlertTitle>Administration is closed</AlertTitle>
        <AlertDescription>User management requires the Admin role.</AlertDescription>
      </Alert>
    );
  }
  // SSO-only once the add-on is enabled and a directory is configured;
  // until then password sign-in (and direct roles) stay available.
  const sso = (data?.ssoAddonEnabled ?? false) && (data?.ssoConfigured ?? false);
  const users = data?.users ?? [];
  const term = search.trim().toLowerCase();
  const visible = users
    .filter((user) => !role || user.roles.some((row) => row.key === role))
    .filter((user) => !term || user.displayName.toLowerCase().includes(term) || (user.email ?? "").toLowerCase().includes(term));
  const withRole = (key: RoleKey) => users.filter((user) => user.roles.some((row) => row.key === key)).length;
  const noRole = users.filter((user) => user.roles.length === 0).length;
  const pick = (key: RoleKey) => setRoleFilter((now) => (now === key ? "" : key));

  return (
    <Page>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="max-w-2xl text-sm text-muted-foreground">
          {sso
            ? "People sign in with Microsoft. Roles come from Entra group mappings."
            : "People who can sign in to this company, and the role each one has."}
        </p>
        {!sso ? (
          <Button type="button" onClick={() => setAdding(true)} className="shrink-0 self-start sm:self-auto">
            <UserPlus />
            Add person
          </Button>
        ) : null}
      </div>

      <StatGrid>
        <StatTile label="Users" value={data ? users.length : null} onClick={() => setRoleFilter("")} active={role === ""} />
        <StatTile label="Admins" value={data ? withRole("admin") : null} onClick={() => pick("admin")} active={role === "admin"} />
        <StatTile label="Techs" value={data ? withRole("tech") : null} onClick={() => pick("tech")} active={role === "tech"} />
        <StatTile label="No role" value={data ? noRole : null} tone={noRole > 0 ? "warn" : undefined} hint="Cannot see company data" />
      </StatGrid>

      <div className="flex flex-col gap-3">
        <Toolbar>
          <SearchInput value={search} onChange={setSearch} placeholder="Search name or email" />
        </Toolbar>
        <TableFrame>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Roles</TableHead>
                <TableHead className="w-8" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {data === undefined ? (
                <TableSkeleton colSpan={3} label="Loading users…" />
              ) : visible.length === 0 ? (
                <TableMessage colSpan={3}>No user matches these filters.</TableMessage>
              ) : (
                visible.map((user) => (
                  <TableRow key={user.id} {...clickableRow(() => void navigate({ to: "/admin/users/$userId", params: { userId: user.id } }))}>
                    <TableCell>
                      <div className="flex items-center gap-3">
                        <Initials name={user.displayName} />
                        <div className="min-w-0">
                          <div className="truncate font-medium">
                            {user.displayName}
                            {user.isOwner ? <span className="ml-2 text-xs font-normal text-muted-foreground">Owner</span> : null}
                          </div>
                          <div className="truncate text-xs text-muted-foreground">{user.email ?? "—"}</div>
                        </div>
                      </div>
                    </TableCell>
                    <TableCell>
                      <span className="flex flex-wrap gap-1">
                        {user.roles.length === 0 ? <ToneBadge tone="muted">No role</ToneBadge> : null}
                        {user.roles.map((row) => (
                          <ToneBadge key={`${row.key}-${row.source}`} tone={row.key === "admin" ? "info" : "neutral"}>
                            {roleName(row.key)}
                          </ToneBadge>
                        ))}
                        {user.locationScope.length > 0 && !user.roles.some((row) => row.key === "admin") ? (
                          <ToneBadge tone="warn">
                            {user.locationScope.length === 1 ? user.locationScope[0]!.name : `${user.locationScope.length} locations`}
                          </ToneBadge>
                        ) : null}
                      </span>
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
        {data?.capped ? <p className="text-sm text-muted-foreground">Showing the first 50 people.</p> : null}
      </div>

      <Dialog open={adding} onOpenChange={setAdding}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add a person</DialogTitle>
            <DialogDescription>
              They sign in on this company host with this email and a password. The same email in another company is a separate
              account.
            </DialogDescription>
          </DialogHeader>
          <AddUserForm emailReady={data?.emailReady === true} onDone={() => setAdding(false)} />
        </DialogContent>
      </Dialog>

    </Page>
  );
}

function AddUserForm({ emailReady, onDone }: { emailReady: boolean; onDone: () => void }) {
  const createUser = useMutation(api.companyUsers.createUser);
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [method, setMethod] = useState<"invite" | "password">(emailReady ? "invite" : "password");
  const invite = emailReady && method === "invite";
  const [roleKey, setRoleKey] = useState<RoleKey>("viewer");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        setPending(true);
        setError(null);
        void createUser({ displayName, email, roleKey, ...(invite ? {} : { password }) })
          .then((result) => {
            track("user_added");
            toast.success(result.invited ? `Invite sent to ${result.email}` : "User created");
            onDone();
          })
          .catch((caught: unknown) => setError(readConvexError(caught, "User could not be created.")))
          .finally(() => setPending(false));
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="u-name">Name</FieldLabel>
          <Input id="u-name" value={displayName} onChange={(event) => setDisplayName(event.target.value)} required />
        </Field>
        <Field>
          <FieldLabel htmlFor="u-email">Email</FieldLabel>
          <Input id="u-email" type="email" value={email} onChange={(event) => setEmail(event.target.value)} required />
        </Field>
        {emailReady ? (
          <Field>
            <FieldLabel htmlFor="u-method">Password</FieldLabel>
            <OptionSelect
              id="u-method"
              value={method}
              onValueChange={(value) => setMethod(value as "invite" | "password")}
              options={[
                { value: "invite", label: "Email them an invite link" },
                { value: "password", label: "Set a first password now" },
              ]}
            />
          </Field>
        ) : null}
        {!invite ? (
          <Field>
            <FieldLabel htmlFor="u-password">First password</FieldLabel>
            <Input
              id="u-password"
              type="password"
              autoComplete="new-password"
              minLength={12}
              placeholder="12+ characters"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              required
            />
          </Field>
        ) : null}
        <Field>
          <FieldLabel htmlFor="u-role">Role</FieldLabel>
          <OptionSelect id="u-role" value={roleKey} onValueChange={(value) => setRoleKey(value as RoleKey)} options={roleOptions} />
        </Field>
      </div>
      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      <DialogFooter>
        <Button type="button" variant="outline" disabled={pending} onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" disabled={pending}>
          {pending ? "Adding…" : invite ? "Add and send invite" : "Add person"}
        </Button>
      </DialogFooter>
    </form>
  );
}

