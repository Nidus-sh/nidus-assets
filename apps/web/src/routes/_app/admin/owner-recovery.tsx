import { api } from "@itam/convex/api";
import { useMyAccess } from "~/components/access-gate";
import type { Id } from "@itam/convex/dataModel";
import { readConvexError } from "@itam/shared";
import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { renderSVG } from "uqr";
import { toast } from "sonner";
import { PageSkeleton } from "~/components/loading";
import { OptionSelect } from "~/components/option-select";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "~/components/ui/alert-dialog";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { PageHeader } from "~/components/page-kit";
import { SettingsSection } from "~/components/settings-section";

export const Route = createFileRoute("/_app/admin/owner-recovery")({
  component: OwnerRecoveryPage,
});

async function postOwnerRecovery(path: string, slug: string, body: Record<string, string>) {
  const response = await fetch(path, {
    method: "POST",
    credentials: "include",
    headers: {
      "content-type": "application/json",
      "x-itam-company": slug,
    },
    body: JSON.stringify(body),
  });
  if (response.ok) {
    return;
  }
  let message = "Owner recovery could not be updated.";
  try {
    const payload = (await response.json()) as { message?: unknown };
    if (typeof payload.message === "string" && payload.message.length > 0 && payload.message.length < 180) {
      message = payload.message;
    }
  } catch {
    message = "Owner recovery could not be updated.";
  }
  throw new Error(message);
}

function OwnerRecoveryPage() {
  const access = useMyAccess();
  const allowed = access?.permissions.includes("admin.access") ?? false;
  const status = useQuery(api.ownerRecovery.getStatus, allowed ? {} : "skip");

  if (access === undefined || (allowed && status === undefined)) {
    return <PageSkeleton variant="settings" label="Loading owner recovery…" />;
  }
  if (!allowed || !status) {
    return (
      <Alert>
        <AlertTitle>Administration is closed</AlertTitle>
        <AlertDescription>Owner recovery requires the Admin role.</AlertDescription>
      </Alert>
    );
  }

  return <OwnerRecoveryPanel key={`${status.slug}:${status.owner?.id ?? "none"}:${status.recovery.ready}`} status={status} />;
}

function OwnerRecoveryPanel({
  status,
}: {
  status: {
    slug: string;
    isOwner: boolean;
    canClaim: boolean;
    owner: { id: string; displayName: string; email: string | null } | null;
    recovery: {
      passwordSet: boolean;
      totpEnrolled: boolean;
      ready: boolean;
      disabledAt: number | null;
      email: string | null;
    };
    transferCandidates: Array<{ id: string; displayName: string; email: string | null }>;
  };
}) {
  const claim = useMutation(api.ownerRecovery.claim);
  const transfer = useMutation(api.ownerRecovery.transfer);
  const beginTotp = useMutation(api.ownerRecovery.beginTotpEnrollment);
  const disable = useMutation(api.ownerRecovery.disable);
  const [password, setPasswordValue] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [code, setCode] = useState("");
  const [enrollment, setEnrollment] = useState<{ secret: string; otpauthUrl: string } | null>(null);
  const [targetId, setTargetId] = useState(status.transferCandidates[0]?.id ?? "");
  const [confirmDisable, setConfirmDisable] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const qr = enrollment ? renderSVG(enrollment.otpauthUrl, { ecc: "M", border: 1 }) : null;

  async function run(action: () => Promise<void>, success: string) {
    setPending(true);
    setError(null);
    try {
      await action();
      toast.success(success);
    } catch (caught) {
      setError(readConvexError(caught, "Owner recovery could not be updated."));
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Owner recovery"
        description={<>Microsoft Entra stays the sign-in for this company. The owner can also enroll an email, password, and verification app, and use them on this company's host if Entra is unavailable.</>}
      />
      {error ? (
        <Alert variant="destructive">
          <AlertTitle>Owner recovery was not saved</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      <SettingsSection
        title="Owner"
        description={<>{status.owner ? `${status.owner.displayName}${status.owner.email ? ` · ${status.owner.email}` : ""}` : "No owner is designated yet."}</>}
      >
        <div className="flex min-w-0 flex-col gap-4 rounded-xl border bg-card p-5 text-sm">
          <div className="flex flex-wrap gap-2">
            <Badge variant={status.recovery.ready ? "secondary" : "outline"}>
              {status.recovery.ready ? "Recovery enrolled" : "Recovery not enrolled"}
            </Badge>
            {status.isOwner ? <Badge variant="outline">You are the owner</Badge> : null}
          </div>
          {status.canClaim ? (
            <Button
              type="button"
              disabled={pending}
              onClick={() => void run(async () => { await claim({}); }, "You are now the company owner.")}
            >
              Become the owner
            </Button>
          ) : null}
          {!status.isOwner && !status.canClaim ? (
            <p className="text-muted-foreground">
              Only the owner can set the recovery password or verification app. Everyone else continues
              with Microsoft.
            </p>
          ) : null}
        </div>
      </SettingsSection>
      {status.isOwner ? (
        <SettingsSection
          title="Password and verification app"
          description={<>{status.recovery.email ? `Recovery email: ${status.recovery.email}. The secret is shown once and is not stored in the browser after you leave.` : "Set a password, then confirm a code from an authenticator app. The secret is shown once."}</>}
        >
          <div className="flex min-w-0 flex-col gap-4 rounded-xl border bg-card p-5">
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="owner-password">
                  {status.recovery.ready ? "New password" : "Password"}
                </FieldLabel>
                <Input
                  id="owner-password"
                  type="password"
                  autoComplete="new-password"
                  value={password}
                  onChange={(event) => setPasswordValue(event.target.value)}
                />
                <FieldDescription>12–128 characters. This password works only for this company.</FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor="owner-password-confirm">Confirm password</FieldLabel>
                <Input
                  id="owner-password-confirm"
                  type="password"
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(event) => setConfirmPassword(event.target.value)}
                />
              </Field>
            </FieldGroup>
            <Button
              type="button"
              disabled={pending || password.length < 12 || password !== confirmPassword}
              onClick={() =>
                void run(async () => {
                  await postOwnerRecovery("/api/auth/owner-recovery/password", status.slug, { password });
                  setPasswordValue("");
                  setConfirmPassword("");
                  setEnrollment(null);
                }, status.recovery.ready ? "Password updated." : "Password saved.")
              }
            >
              {status.recovery.ready ? "Update password" : "Save password"}
            </Button>
            {status.recovery.passwordSet && !status.recovery.totpEnrolled ? (
              <div className="flex flex-col gap-4">
                {enrollment && qr ? (
                  <>
                    <p className="text-sm text-muted-foreground">
                      Add this account to an authenticator app, then enter the current 6-digit code.
                      Starting setup again replaces this secret.
                    </p>
                    <div className="w-48 bg-white p-2" dangerouslySetInnerHTML={{ __html: qr }} />
                    <p className="font-mono text-xs break-all">{enrollment.secret}</p>
                    <Field>
                      <FieldLabel htmlFor="owner-totp">6-digit code</FieldLabel>
                      <Input
                        id="owner-totp"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        value={code}
                        onChange={(event) => setCode(event.target.value)}
                      />
                    </Field>
                    <Button
                      type="button"
                      disabled={pending || code.trim().length < 6}
                      onClick={() =>
                        void run(async () => {
                          await postOwnerRecovery("/api/auth/owner-recovery/confirm-totp", status.slug, { code });
                          setEnrollment(null);
                          setCode("");
                        }, "Verification app enrolled.")
                      }
                    >
                      Confirm verification app
                    </Button>
                  </>
                ) : (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={pending}
                    onClick={() =>
                      void run(async () => {
                        const started = await beginTotp({});
                        setEnrollment(started);
                      }, "Scan the new verification secret.")
                    }
                  >
                    Set up verification app
                  </Button>
                )}
              </div>
            ) : null}
            {status.recovery.passwordSet || status.recovery.totpEnrolled || status.recovery.disabledAt ? (
              <AlertDialog open={confirmDisable} onOpenChange={setConfirmDisable}>
                <AlertDialogTrigger asChild>
                  <Button type="button" variant="outline" disabled={pending}>
                    Disable owner recovery
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Disable owner recovery?</AlertDialogTitle>
                    <AlertDialogDescription>
                      This removes the password and the verification secret. Entra sign-in stays as it is.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
                    <AlertDialogAction
                      variant="destructive"
                      disabled={pending}
                      onClick={(event) => {
                        event.preventDefault();
                        void run(async () => {
                          await disable({});
                          setConfirmDisable(false);
                          setEnrollment(null);
                        }, "Owner recovery disabled. Microsoft sign-in is unchanged.");
                      }}
                    >
                      Confirm disable
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            ) : null}
          </div>
        </SettingsSection>
      ) : null}
      {status.isOwner ? (
        <SettingsSection
          title="Transfer ownership"
          description="The next owner must already be an Admin. Their recovery enrollment starts over, and this password stops working."
        >
          <div className="flex min-w-0 flex-col gap-4 rounded-xl border bg-card p-5">
            {status.transferCandidates.length === 0 ? (
              <p className="text-sm text-muted-foreground">Add another Admin before ownership can move.</p>
            ) : (
              <>
                <Field>
                  <FieldLabel htmlFor="owner-transfer">New owner</FieldLabel>
                  <OptionSelect
                    id="owner-transfer"
                    value={targetId}
                    onValueChange={setTargetId}
                    options={status.transferCandidates.map((person) => ({
                      value: person.id,
                      label: person.email ? `${person.displayName} (${person.email})` : person.displayName,
                    }))}
                  />
                </Field>
                <Button
                  type="button"
                  variant="outline"
                  disabled={pending || !targetId}
                  onClick={() =>
                    void run(async () => {
                      await transfer({ userId: targetId as Id<"users"> });
                    }, "Ownership transferred.")
                  }
                >
                  Transfer ownership
                </Button>
              </>
            )}
          </div>
        </SettingsSection>
      ) : null}
    </div>
  );
}
