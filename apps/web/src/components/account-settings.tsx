import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { readConvexError } from "@itam/shared";
import { useMutation, useQuery } from "convex/react";
import { Copy, Download, KeyRound, Laptop, LogOut, Smartphone, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { renderSVG } from "uqr";
import { BlockSkeleton } from "~/components/loading";
import { SettingsActions, SettingsSection } from "~/components/settings-section";
import { EditNameDialog } from "~/components/edit-name-dialog";
import { formatWhen } from "~/components/page-kit";
import { ToneBadge } from "~/components/status-badges";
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
} from "~/components/ui/alert-dialog";
import { Button } from "~/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { authClient } from "~/lib/auth-client";
import { localPasswordProblem } from "~/lib/password-policy";
import { createPasskey, passkeyErrorMessage, passkeysSupported } from "~/lib/passkey-browser";

type CodeResult = { status: "ok" | "mismatch" | "locked"; retryAt: number | null; recoveryCodes: string[] };

function codeProblem(result: CodeResult) {
  if (result.status === "locked") {
    const at = result.retryAt ? new Date(result.retryAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : null;
    return at ? `Too many codes tried. Try again after ${at}.` : "Too many codes tried. Wait a few minutes.";
  }
  if (result.status === "mismatch") {
    return "That code is not right. Use the current code from your app, or a recovery code.";
  }
  return null;
}

// --- Profile ---

export function ProfileSection({
  displayName,
  email,
  roles,
  companyName,
  customName,
  directoryDisplayName,
}: {
  displayName: string;
  email: string | null;
  roles: string[];
  companyName: string | null;
  customName: boolean;
  directoryDisplayName: string | null;
}) {
  const [editing, setEditing] = useState(false);
  const updateName = useMutation(api.profile.updateMyDisplayName);
  return (
    <SettingsSection
      id="profile"
      card
      title="Account details"
      description="Your name shows in people lists, assignments, and the activity log for this company."
    >
      <EditNameDialog
        open={editing}
        onOpenChange={setEditing}
        title="Your name"
        description="This name shows in people lists, assignments, and the activity log for this company."
        currentName={displayName}
        directoryName={directoryDisplayName}
        customName={customName}
        onSave={async (name) => {
          await updateName({ displayName: name });
          toast.success("Name saved.");
        }}
      />
      <dl className="grid gap-x-6 gap-y-4 text-sm sm:grid-cols-2">
        <div className="flex flex-col gap-0.5">
          <dt className="text-xs text-muted-foreground">Name</dt>
          <dd className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{displayName}</span>
            <Button type="button" size="sm" variant="outline" onClick={() => setEditing(true)}>
              Edit
            </Button>
          </dd>
        </div>
        <div className="flex flex-col gap-0.5">
          <dt className="text-xs text-muted-foreground">Email</dt>
          <dd className="break-words">{email ?? "—"}</dd>
        </div>
        <div className="flex flex-col gap-0.5">
          <dt className="text-xs text-muted-foreground">Company</dt>
          <dd>{companyName ?? "—"}</dd>
        </div>
        <div className="flex flex-col gap-0.5">
          <dt className="text-xs text-muted-foreground">Role</dt>
          <dd className="flex flex-wrap gap-1">
            {roles.length > 0
              ? roles.map((role) => (
                  <ToneBadge key={role} tone={role.toLowerCase() === "admin" ? "info" : "neutral"}>
                    {role}
                  </ToneBadge>
                ))
              : "No role"}
          </dd>
        </div>
      </dl>
      <p className="text-xs text-muted-foreground">
        Your email and role are set by a company admin. Ask them if either is wrong.
      </p>
    </SettingsSection>
  );
}

// --- Password ---

/** Confirm the sign-in email so self-service password reset links can be sent to it. */
function EmailConfirmation({ email, verifiedAt }: { email: string | null; verifiedAt: number | null }) {
  const requestVerification = useMutation(api.emails.requestEmailVerification);
  const [pending, setPending] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  if (!email) return null;
  if (verifiedAt) {
    return (
      <p className="text-sm text-muted-foreground">
        <span className="font-medium text-foreground">{email}</span> is confirmed, so you can reset a forgotten password from the sign-in page.
      </p>
    );
  }
  return (
    <Alert>
      <AlertTitle>Confirm your email</AlertTitle>
      <AlertDescription className="flex flex-col items-start gap-3">
        <span>
          {sentTo
            ? `We sent a confirmation link to ${sentTo}. It expires in 24 hours.`
            : `Confirm ${email} so you can reset a forgotten password yourself. Until then, an admin has to reset it for you.`}
        </span>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={pending}
          onClick={() => {
            setPending(true);
            void requestVerification({})
              .then((result) => {
                if (result.sent) setSentTo(result.email);
                else toast.success("Your email is already confirmed.");
              })
              .catch((caught: unknown) => toast.error(readConvexError(caught, "Could not send the email.")))
              .finally(() => setPending(false));
          }}
        >
          {pending ? "Sending…" : sentTo ? "Send again" : "Send confirmation email"}
        </Button>
      </AlertDescription>
    </Alert>
  );
}

export function PasswordSection({
  email,
  passwordSetAt,
  emailVerifiedAt = null,
}: {
  email: string | null;
  passwordSetAt: number | null;
  emailVerifiedAt?: number | null;
}) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  return (
    <SettingsSection
      id="password"
      card
      title="Password"
      description="This password signs in to this company only. The same email in another company has its own password."
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          const problem = localPasswordProblem(next, email) ?? (next !== confirm ? "The new passwords do not match." : null);
          if (problem) {
            setError(problem);
            return;
          }
          setPending(true);
          setError(null);
          void (async () => {
            try {
              const result = await authClient.$fetch<{ ok: boolean; otherSessionsSignedOut?: number }>("/company/change-password", {
                method: "POST",
                body: { currentPassword: current, newPassword: next },
              });
              if (result.error) {
                throw new Error(result.error.message || "Password change failed.");
              }
              // The server signed every other device out and moved this one
              // to a fresh session cookie; pick it up so the session list and
              // the next Convex token use it.
              authClient.$store.notify("$sessionSignal");
              setCurrent("");
              setNext("");
              setConfirm("");
              const others = result.data?.otherSessionsSignedOut ?? 0;
              toast.success(
                others > 0
                  ? `Password changed. Signed out ${others === 1 ? "1 other device" : `${others} other devices`}.`
                  : "Password changed. Any other devices were signed out.",
              );
            } catch (caught) {
              setError(readConvexError(caught, "Password change failed."));
            } finally {
              setPending(false);
            }
          })();
        }}
      >
        <EmailConfirmation email={email} verifiedAt={emailVerifiedAt} />
        {passwordSetAt ? (
          <p className="text-sm text-muted-foreground">Last changed {formatWhen(passwordSetAt)}.</p>
        ) : null}
        {error ? (
          <Alert variant="destructive">
            <AlertTitle>Password not changed</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        {email ? <input type="email" autoComplete="username" value={email} readOnly hidden /> : null}
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="account-current-password">Current password</FieldLabel>
            <Input
              id="account-current-password"
              type="password"
              autoComplete="current-password"
              value={current}
              onChange={(event) => setCurrent(event.target.value)}
              required
            />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="account-new-password">New password</FieldLabel>
              <Input
                id="account-new-password"
                type="password"
                autoComplete="new-password"
                minLength={12}
                maxLength={128}
                value={next}
                onChange={(event) => setNext(event.target.value)}
                required
              />
              <FieldDescription>12 to 128 characters, and not your email address.</FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="account-confirm-password">Confirm new password</FieldLabel>
              <Input
                id="account-confirm-password"
                type="password"
                autoComplete="new-password"
                value={confirm}
                onChange={(event) => setConfirm(event.target.value)}
                required
              />
            </Field>
          </div>
        </FieldGroup>
        <p className="text-sm text-muted-foreground">Changing your password signs out your other devices.</p>
        <SettingsActions>
          <Button type="submit" disabled={pending}>
            {pending ? "Saving…" : "Change password"}
          </Button>
        </SettingsActions>
      </form>
    </SettingsSection>
  );
}

// --- Two-step verification ---

function RecoveryCodesPanel({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const text = codes.join("\n");
  return (
    <div className="flex flex-col gap-3">
      <Alert>
        <AlertTitle>Save your recovery codes now</AlertTitle>
        <AlertDescription>
          Each code signs you in once if you lose your phone. This is the only time they are shown. Keep them
          somewhere safe, like a password manager.
        </AlertDescription>
      </Alert>
      <ol className="grid grid-cols-2 gap-2 rounded-md border bg-muted/40 p-3 font-mono text-sm sm:grid-cols-5">
        {codes.map((code) => (
          <li key={code}>{code}</li>
        ))}
      </ol>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => {
            void navigator.clipboard
              .writeText(text)
              .then(() => toast.success("Recovery codes copied."))
              .catch(() => toast.error("Copy failed. Select the codes and copy them."));
          }}
        >
          <Copy />
          Copy
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => {
            const blob = new Blob([`Nidus recovery codes\n\n${text}\n`], { type: "text/plain" });
            const url = URL.createObjectURL(blob);
            const link = document.createElement("a");
            link.href = url;
            link.download = "nidus-recovery-codes.txt";
            link.click();
            URL.revokeObjectURL(url);
          }}
        >
          <Download />
          Download
        </Button>
        <Button type="button" size="sm" onClick={onDone}>
          I saved them
        </Button>
      </div>
    </div>
  );
}

/** Asks for a current code before a change that weakens or replaces the second step. */
function CodeConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  destructive,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  confirmLabel: string;
  destructive?: boolean;
  onConfirm: (code: string) => Promise<string | null>;
}) {
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  useEffect(() => {
    if (!open) {
      setCode("");
      setError(null);
    }
  }, [open]);
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            setPending(true);
            setError(null);
            void onConfirm(code)
              .then((problem) => {
                if (problem) {
                  setError(problem);
                } else {
                  onOpenChange(false);
                }
              })
              .finally(() => setPending(false));
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{title}</AlertDialogTitle>
            <AlertDialogDescription>{description}</AlertDialogDescription>
          </AlertDialogHeader>
          <Field>
            <FieldLabel htmlFor="confirm-code">Code from your app, or a recovery code</FieldLabel>
            <Input
              id="confirm-code"
              autoComplete="one-time-code"
              inputMode="text"
              autoFocus
              value={code}
              onChange={(event) => setCode(event.target.value)}
              required
            />
          </Field>
          {error ? (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogCancel type="button">Cancel</AlertDialogCancel>
            {/* A plain submit button: the dialog stays open until the server answers. */}
            <Button type="submit" variant={destructive ? "destructive" : "default"} disabled={pending || code.trim().length === 0}>
              {pending ? "Checking…" : confirmLabel}
            </Button>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function TwoStepSection({
  enabledAt,
  recoveryCodesLeft,
}: {
  enabledAt: number | null;
  recoveryCodesLeft: number;
}) {
  const begin = useMutation(api.account.beginTotpEnrollment);
  const confirmEnrollment = useMutation(api.account.confirmTotpEnrollment);
  const disable = useMutation(api.account.disableTotp);
  const regenerate = useMutation(api.account.regenerateRecoveryCodes);
  const [setup, setSetup] = useState<{ secret: string; otpauthUrl: string } | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [freshCodes, setFreshCodes] = useState<string[] | null>(null);
  const [dialog, setDialog] = useState<"disable" | "regenerate" | null>(null);
  const qr = setup ? renderSVG(setup.otpauthUrl, { ecc: "M", border: 1 }) : null;

  let body: ReactNode;
  if (freshCodes) {
    body = <RecoveryCodesPanel codes={freshCodes} onDone={() => setFreshCodes(null)} />;
  } else if (enabledAt) {
    body = (
      <>
        <div className="flex flex-wrap items-center gap-2">
          <ToneBadge tone="good">On</ToneBadge>
          <span className="text-sm text-muted-foreground">Since {formatWhen(enabledAt)}</span>
        </div>
        <p className="text-sm">
          Signing in with your password also asks for a code from your authenticator app. Passkeys skip the code.
        </p>
        <p className={recoveryCodesLeft <= 2 ? "text-sm text-destructive" : "text-sm text-muted-foreground"}>
          {recoveryCodesLeft === 1 ? "1 recovery code left." : `${recoveryCodesLeft} recovery codes left.`}
          {recoveryCodesLeft <= 2 ? " Make new ones so a lost phone does not lock you out." : ""}
        </p>
        <SettingsActions>
          <Button type="button" size="sm" variant="outline" onClick={() => setDialog("regenerate")}>
            New recovery codes
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={() => setDialog("disable")}>
            Turn off
          </Button>
        </SettingsActions>
      </>
    );
  } else if (setup) {
    body = (
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          setPending(true);
          setError(null);
          void confirmEnrollment({ code })
            .then((result) => {
              const problem = codeProblem(result);
              if (problem) {
                setError(problem);
                return;
              }
              setSetup(null);
              setCode("");
              setFreshCodes(result.recoveryCodes);
              toast.success("Two-step verification is on.");
            })
            .catch((caught: unknown) => setError(readConvexError(caught, "Could not turn on two-step verification.")))
            .finally(() => setPending(false));
        }}
      >
        <ol className="flex list-decimal flex-col gap-1 pl-5 text-sm">
          <li>Open an authenticator app such as Microsoft Authenticator, Google Authenticator, 1Password, or Authy.</li>
          <li>Scan this code, or enter the setup key by hand.</li>
          <li>Type the 6-digit code the app shows.</li>
        </ol>
        <div className="flex flex-wrap items-start gap-4">
          {qr ? (
            <div
              className="w-44 shrink-0 rounded-md bg-white p-2"
              role="img"
              aria-label="QR code for your authenticator app"
              dangerouslySetInnerHTML={{ __html: qr }}
            />
          ) : null}
          <div className="flex min-w-0 flex-col gap-1">
            <span className="text-xs text-muted-foreground">Setup key</span>
            <code className="break-all rounded bg-muted px-2 py-1 font-mono text-sm">{setup.secret.match(/.{1,4}/g)?.join(" ")}</code>
          </div>
        </div>
        <Field className="max-w-48">
          <FieldLabel htmlFor="totp-confirm">6-digit code</FieldLabel>
          <Input
            id="totp-confirm"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9 ]{6,7}"
            maxLength={7}
            value={code}
            onChange={(event) => setCode(event.target.value)}
            required
          />
        </Field>
        {error ? (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        <SettingsActions>
          <Button type="submit" disabled={pending}>
            {pending ? "Checking…" : "Turn on"}
          </Button>
          <Button type="button" variant="ghost" onClick={() => { setSetup(null); setCode(""); setError(null); }}>
            Cancel
          </Button>
        </SettingsActions>
      </form>
    );
  } else {
    body = (
      <>
        <div className="flex flex-wrap items-center gap-2">
          <ToneBadge tone="muted">Off</ToneBadge>
        </div>
        <p className="text-sm">
          Add a code from your phone to every password sign-in, so a leaked password alone cannot get in.
        </p>
        <SettingsActions>
          <Button
            type="button"
            disabled={pending}
            onClick={() => {
              setPending(true);
              setError(null);
              void begin({})
                .then(setSetup)
                .catch((caught: unknown) => toast.error(readConvexError(caught, "Could not start setup.")))
                .finally(() => setPending(false));
            }}
          >
            <Smartphone />
            Set up authenticator app
          </Button>
        </SettingsActions>
      </>
    );
  }

  return (
    <SettingsSection
      id="two-step"
      card
      title="Two-step verification"
      description="A second step after your password: a 6-digit code from an authenticator app, with one-time recovery codes as a backup."
    >
      {body}
      <CodeConfirmDialog
        open={dialog === "disable"}
        onOpenChange={(open) => setDialog(open ? "disable" : null)}
        title="Turn off two-step verification?"
        description="Your password alone will sign you in again. Your recovery codes stop working."
        confirmLabel="Turn off"
        destructive
        onConfirm={async (value) => {
          try {
            const result = await disable({ code: value });
            const problem = codeProblem(result);
            if (!problem) toast.success("Two-step verification is off.");
            return problem;
          } catch (caught) {
            return readConvexError(caught, "Could not turn it off.");
          }
        }}
      />
      <CodeConfirmDialog
        open={dialog === "regenerate"}
        onOpenChange={(open) => setDialog(open ? "regenerate" : null)}
        title="Make new recovery codes?"
        description="Your old recovery codes stop working as soon as the new ones are made."
        confirmLabel="Make new codes"
        onConfirm={async (value) => {
          try {
            const result = await regenerate({ code: value });
            const problem = codeProblem(result);
            if (!problem) setFreshCodes(result.recoveryCodes);
            return problem;
          } catch (caught) {
            return readConvexError(caught, "Could not make new codes.");
          }
        }}
      />
    </SettingsSection>
  );
}

// --- Passkeys ---

type PasskeyRow = { id: Id<"companyPasskeys">; nickname: string; createdAt: number; lastUsedAt: number | null; backedUp: boolean };

function defaultPasskeyName() {
  if (typeof navigator === "undefined") return "This device";
  const agent = navigator.userAgent;
  if (/iPhone/.test(agent)) return "iPhone";
  if (/iPad/.test(agent)) return "iPad";
  if (/Android/.test(agent)) return "Android phone";
  if (/Mac OS X/.test(agent)) return "Mac";
  if (/Windows/.test(agent)) return "Windows PC";
  return "This device";
}

export function PasskeysSection({ passkeys }: { passkeys: PasskeyRow[] }) {
  const begin = useMutation(api.account.beginPasskeyRegistration);
  const finish = useMutation(api.account.finishPasskeyRegistration);
  const rename = useMutation(api.account.renamePasskey);
  const remove = useMutation(api.account.removePasskey);
  const [supported, setSupported] = useState(false);
  const [nickname, setNickname] = useState("This device");
  const [pending, setPending] = useState(false);
  const [editing, setEditing] = useState<{ id: Id<"companyPasskeys">; value: string } | null>(null);
  const [removing, setRemoving] = useState<PasskeyRow | null>(null);

  useEffect(() => {
    setSupported(passkeysSupported());
    setNickname(defaultPasskeyName());
  }, []);

  async function addPasskey() {
    setPending(true);
    try {
      const started = await begin({ origin: window.location.origin, search: window.location.search });
      const created = await createPasskey(started, nickname.trim() || defaultPasskeyName());
      await finish(created);
      toast.success("Passkey saved. Use it next time you sign in.");
    } catch (caught) {
      toast.error(caught instanceof DOMException ? passkeyErrorMessage(caught) : readConvexError(caught, "Passkey could not be saved."));
    } finally {
      setPending(false);
    }
  }

  return (
    <SettingsSection
      id="passkeys"
      card
      title="Passkeys"
      description="Sign in with your fingerprint, face, or device PIN instead of a password. A passkey works only for this company."
    >
      {passkeys.length === 0 ? (
        <p className="text-sm text-muted-foreground">No passkeys yet.</p>
      ) : (
        <ul className="flex flex-col divide-y">
          {passkeys.map((passkey) => (
            <li key={passkey.id} className="flex flex-wrap items-center gap-3 py-3 first:pt-0 last:pb-0">
              <KeyRound className="size-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                {editing?.id === passkey.id ? (
                  <form
                    className="flex flex-wrap gap-2"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void rename({ passkeyId: passkey.id, nickname: editing.value })
                        .then(() => {
                          setEditing(null);
                          toast.success("Passkey renamed.");
                        })
                        .catch((caught: unknown) => toast.error(readConvexError(caught, "Rename failed.")));
                    }}
                  >
                    <Input
                      aria-label="Passkey name"
                      className="h-8 max-w-56"
                      autoFocus
                      maxLength={40}
                      value={editing.value}
                      onChange={(event) => setEditing({ id: passkey.id, value: event.target.value })}
                    />
                    <Button type="submit" size="sm">Save</Button>
                    <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(null)}>Cancel</Button>
                  </form>
                ) : (
                  <>
                    <p className="truncate text-sm font-medium">{passkey.nickname}</p>
                    <p className="text-xs text-muted-foreground">
                      Added {formatWhen(passkey.createdAt)} · {passkey.lastUsedAt ? `Last used ${formatWhen(passkey.lastUsedAt)}` : "Not used yet"}
                      {passkey.backedUp ? " · Synced" : ""}
                    </p>
                  </>
                )}
              </div>
              {editing?.id === passkey.id ? null : (
                <div className="flex gap-1">
                  <Button type="button" size="sm" variant="ghost" onClick={() => setEditing({ id: passkey.id, value: passkey.nickname })}>
                    Rename
                  </Button>
                  <Button type="button" size="icon" variant="ghost" aria-label={`Remove ${passkey.nickname}`} onClick={() => setRemoving(passkey)}>
                    <Trash2 />
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {supported ? (
        <div className="flex flex-wrap items-end gap-2">
          <Field className="min-w-48 max-w-64">
            <FieldLabel htmlFor="passkey-nickname">Name for the new passkey</FieldLabel>
            <Input id="passkey-nickname" maxLength={40} value={nickname} onChange={(event) => setNickname(event.target.value)} />
          </Field>
          <Button type="button" disabled={pending} onClick={() => void addPasskey()}>
            <KeyRound />
            {pending ? "Waiting for your device…" : "Add a passkey"}
          </Button>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">This browser does not support passkeys. Your password still works.</p>
      )}
      <AlertDialog open={removing !== null} onOpenChange={(open) => !open && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove “{removing?.nickname}”?</AlertDialogTitle>
            <AlertDialogDescription>
              That passkey stops signing in to this company. Also delete it from the device or password manager that holds it.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                if (!removing) return;
                void remove({ passkeyId: removing.id })
                  .then(() => toast.success("Passkey removed."))
                  .catch((caught: unknown) => toast.error(readConvexError(caught, "Remove failed.")));
              }}
            >
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SettingsSection>
  );
}

// --- Sessions ---

type SessionRow = {
  id: string;
  token: string;
  createdAt: Date | string;
  updatedAt: Date | string;
  expiresAt: Date | string;
  ipAddress?: string | null;
  userAgent?: string | null;
};

function describeAgent(agent: string | null | undefined) {
  if (!agent) return { label: "Unknown device", mobile: false };
  const browser = /Edg\//.test(agent)
    ? "Edge"
    : /Chrome\//.test(agent)
      ? "Chrome"
      : /Firefox\//.test(agent)
        ? "Firefox"
        : /Safari\//.test(agent)
          ? "Safari"
          : /CFNetwork\//.test(agent)
            ? "Nidus app"
            : "Browser";
  const os = /iPhone|iPad|CFNetwork\//.test(agent)
    ? "iOS"
    : /Android/.test(agent)
      ? "Android"
      : /Mac OS X/.test(agent)
        ? "macOS"
        : /Windows/.test(agent)
          ? "Windows"
          : /Linux/.test(agent)
            ? "Linux"
            : null;
  return { label: os ? `${browser} on ${os}` : browser, mobile: /Mobile|iPhone|Android/.test(agent) };
}

function toMs(value: Date | string) {
  return value instanceof Date ? value.getTime() : new Date(value).getTime();
}

export function SessionsSection() {
  const signOutOthers = useMutation(api.account.signOutOtherSessions);
  const [sessions, setSessions] = useState<SessionRow[] | null>(null);
  const [currentToken, setCurrentToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const load = useCallback(async () => {
    try {
      const [listed, current] = await Promise.all([authClient.listSessions(), authClient.getSession()]);
      if (listed.error) throw new Error(listed.error.message || "Could not load sessions.");
      setSessions((listed.data ?? []) as SessionRow[]);
      setCurrentToken(current.data?.session.token ?? null);
      setError(null);
    } catch (caught) {
      setError(readConvexError(caught, "Could not load sessions."));
    }
  }, []);

  // Reload when this device's session changes (a password change rotates it).
  const sessionId = authClient.useSession().data?.session.id ?? null;
  useEffect(() => {
    void load();
  }, [load, sessionId]);

  const rows = (sessions ?? [])
    .filter((row) => toMs(row.expiresAt) > Date.now())
    .sort((left, right) => (left.token === currentToken ? -1 : right.token === currentToken ? 1 : toMs(right.updatedAt) - toMs(left.updatedAt)));
  const others = rows.filter((row) => row.token !== currentToken);

  return (
    <SettingsSection
      id="sessions"
      card
      title="Where you're signed in"
      description="Browsers and devices signed in to your account. Sign out any you do not recognize, then change your password."
    >
      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      {sessions === null && !error ? <BlockSkeleton bordered={false} lines={2} label="Loading sessions…" /> : null}
      {rows.length > 0 ? (
        <ul className="flex flex-col divide-y">
          {rows.map((row) => {
            const agent = describeAgent(row.userAgent);
            const current = row.token === currentToken;
            return (
              <li key={row.id} className="flex flex-wrap items-center gap-3 py-3 first:pt-0 last:pb-0">
                {agent.mobile ? (
                  <Smartphone className="size-4 shrink-0 text-muted-foreground" />
                ) : (
                  <Laptop className="size-4 shrink-0 text-muted-foreground" />
                )}
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                    {agent.label}
                    {current ? <ToneBadge tone="info">This device</ToneBadge> : null}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Signed in {formatWhen(toMs(row.createdAt))} · Active {formatWhen(toMs(row.updatedAt))}
                    {row.ipAddress ? ` · ${row.ipAddress}` : ""}
                  </p>
                </div>
                {current ? null : (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={pending}
                    onClick={() => {
                      setPending(true);
                      void authClient
                        .revokeSession({ token: row.token })
                        .then(() => {
                          toast.success("Signed out that device.");
                          return load();
                        })
                        .finally(() => setPending(false));
                    }}
                  >
                    Sign out
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      ) : null}
      {others.length > 0 ? (
        <SettingsActions>
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            onClick={() => {
              setPending(true);
              // Server-side, so it is written to the audit log.
              void signOutOthers({})
                .then(() => {
                  toast.success("Signed out every other device.");
                  return load();
                })
                .catch((caught: unknown) => toast.error(readConvexError(caught, "Could not sign out other devices.")))
                .finally(() => setPending(false));
            }}
          >
            <LogOut />
            Sign out all other devices
          </Button>
        </SettingsActions>
      ) : null}
      <p className="text-xs text-muted-foreground">A device you sign out loses access right away. After a password change, this browser's previous session can stay listed for up to 17 minutes.</p>
    </SettingsSection>
  );
}

// --- Activity ---

const ACTIVITY_LABELS: Record<string, string> = {
  "auth.company_signed_in": "Signed in",
  "auth.company_password_changed": "Password changed",
  "company_user.password_reset": "Password reset by an admin",
  "auth.company_totp_enabled": "Two-step verification turned on",
  "auth.company_totp_disabled": "Two-step verification turned off",
  "auth.company_recovery_codes_regenerated": "New recovery codes made",
  "auth.company_passkey_added": "Passkey added",
  "auth.company_passkey_removed": "Passkey removed",
  "auth.other_sessions_ended": "Signed out of other devices",
};

const METHOD_LABELS: Record<string, string> = {
  password: "with password",
  "password+totp": "with password and code",
  "password+recovery": "with password and a recovery code",
  passkey: "with a passkey",
};

export function ActivitySection() {
  const activity = useQuery(api.account.myRecentActivity, {});
  return (
    <SettingsSection
      id="activity"
      card
      title="Recent activity"
      description="Sign-ins and security changes on your account. If something here was not you, change your password and tell your admin."
    >
      {activity === undefined ? <BlockSkeleton bordered={false} lines={3} label="Loading activity…" /> : null}
      {activity && activity.length === 0 ? <p className="text-sm text-muted-foreground">Nothing yet.</p> : null}
      {activity && activity.length > 0 ? (
        <ul className="flex flex-col gap-2 text-sm">
          {activity.map((row) => (
            <li key={row.id} className="flex flex-wrap justify-between gap-x-4">
              <span>
                {ACTIVITY_LABELS[row.action] ?? row.action}
                {row.method && METHOD_LABELS[row.method] ? ` ${METHOD_LABELS[row.method]}` : ""}
              </span>
              <span className="text-muted-foreground">{formatWhen(row.createdAt)}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </SettingsSection>
  );
}
