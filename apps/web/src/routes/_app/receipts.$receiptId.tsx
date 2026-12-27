import { api } from "@itam/convex/api";
import { useMyAccess } from "~/components/access-gate";
import type { Id } from "@itam/convex/dataModel";
import { buildPrintableReceiptHtml, RECEIPT_KIND_LABELS, readConvexError } from "@itam/shared";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import {
  Ban,
  Mail,
  MoreHorizontal,
  Printer,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  TabletSmartphone,
  Trash2,
  XCircle,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { PageSkeleton } from "~/components/loading";
import { DetailList, Page, PageHeader, Section, formatWhen } from "~/components/page-kit";
import {
  DownloadReceiptPdfButton,
  ReceiptLinesTable,
  ReceiptSigner,
  ReceiptStatusBadge,
  SendReceiptCopyDialog,
} from "~/components/receipts";
import { SignatureView } from "~/components/signature-pad";
import { ToneBadge } from "~/components/status-badges";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "~/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "~/components/ui/dropdown-menu";
import { Field, FieldLabel } from "~/components/ui/field";
import { Textarea } from "~/components/ui/textarea";
import { useFeature } from "~/lib/features";
import { printHtmlDocument } from "~/lib/print-html";
import { ModuleOff } from "~/components/projects-kit";

export const Route = createFileRoute("/_app/receipts/$receiptId")({
  head: () => ({ meta: [{ title: "Receipt · Nidus" }] }),
  component: ReceiptPage,
});

function ReceiptPage() {
  const on = useFeature("receipts");
  if (on === undefined) return null;
  if (!on) return <ModuleOff feature="receipts" />;
  return <ReceiptPageGated />;
}

function ReceiptPageGated() {
  const { receiptId } = Route.useParams();
  const access = useMyAccess();
  const receipt = useQuery(api.receipts.get, { receiptId: receiptId as Id<"staffReceipts"> });

  if (receipt === undefined) {
    return <PageSkeleton variant="detail" label="Loading receipt…" />;
  }
  if (receipt === null) {
    return <p className="text-sm text-muted-foreground">This receipt was not found, or it belongs to someone else.</p>;
  }

  const permissions = access?.permissions ?? [];
  const linkItems = {
    assets: permissions.includes("assets.read"),
    stock: permissions.includes("inventory.read"),
    invoices: permissions.includes("assets.read") || permissions.includes("inventory.read"),
  };
  const pendingForMe = receipt.viewerIsRecipient && receipt.status === "pending";
  const companyBrand = access?.company
    ? {
        name: access.company.brandName?.trim() || access.company.name,
        primaryColor: access.company.primaryColor,
        logoUrl: access.company.logoUrl,
      }
    : null;

  return (
    <Page>
      <PageHeader
        breadcrumbs={[
          <Link key="receipts" to="/receipts" className="hover:text-foreground hover:underline">
            Receipts
          </Link>,
          receipt.reference,
        ]}
        title={
          <span className="font-mono">
            {receipt.kind === "sale" ? "Sale receipt" : "Receipt"} {receipt.reference}
          </span>
        }
        description={
          <span className="mt-1 flex flex-wrap items-center gap-2">
            {receipt.kind === "sale" ? <ToneBadge tone="info">{RECEIPT_KIND_LABELS.sale}</ToneBadge> : null}
            <ReceiptStatusBadge status={receipt.status} itemsChanged={receipt.changes.length > 0} />
            <span>
              {receipt.kind === "sale" ? "Buyer" : "For"} {receipt.recipientName} · {receipt.lineCount}{" "}
              {receipt.lineCount === 1 ? "item" : "items"}
            </span>
          </span>
        }
        actions={<ReceiptHeaderActions receipt={receipt} company={companyBrand} />}
      />

      {!receipt.verification.intact ? (
        <Alert variant="destructive">
          <ShieldAlert />
          <AlertTitle>Integrity check failed</AlertTitle>
          <AlertDescription>
            The stored receipt no longer matches the fingerprint taken when it was {receipt.signedAt ? "signed" : "requested"}.
            Treat it as unreliable and reissue it.
          </AlertDescription>
        </Alert>
      ) : null}

      {pendingForMe && receipt.changes.length > 0 ? (
        <Alert>
          <XCircle />
          <AlertTitle>This receipt is out of date</AlertTitle>
          <AlertDescription>Some items changed after IT sent it. IT needs to send you a new one before you can sign.</AlertDescription>
        </Alert>
      ) : null}

      {receipt.status === "superseded" && receipt.supersededByReceiptId ? (
        <Alert>
          <RefreshCw />
          <AlertTitle>Replaced by a newer receipt</AlertTitle>
          <AlertDescription>
            <Link to="/receipts/$receiptId" params={{ receiptId: receipt.supersededByReceiptId }} className="underline">
              Open the current receipt
            </Link>
          </AlertDescription>
        </Alert>
      ) : null}

      <Section title={receipt.kind === "sale" ? "Device sold" : "Items"}>
        {receipt.printable.intro ? <p className="text-sm text-muted-foreground">{receipt.printable.intro}</p> : null}
        {receipt.note ? <p className="text-sm">{receipt.note}</p> : null}
        <ReceiptLinesTable lines={receipt.lines} changes={receipt.changes} linkItems={linkItems} />
      </Section>

      {receipt.canSign ? (
        <ReceiptSigner
          receiptId={receipt.id}
          kind={receipt.kind}
          defaultName={receipt.recipientName}
          statement={receipt.printable.statement}
          footer={receipt.printable.footer}
        />
      ) : null}

      {receipt.signedAt ? (
        <Section title="Signature">
          <div className="flex flex-col gap-3 rounded-lg border bg-card p-4 text-card-foreground">
            {receipt.signatureStrokes ? <SignatureView strokes={receipt.signatureStrokes} /> : null}
            <p className="text-sm">
              Signed as <span className="font-medium">{receipt.signerName ?? receipt.recipientName}</span>{" "}
              {receipt.signedVia === "email_link"
                ? `from the private link emailed to ${receipt.signedEmail ?? "them"}, without a Nidus sign-in,`
                : receipt.signedVia === "in_person"
                  ? `in person on ${receipt.witnessedByName ?? "an IT person"}'s device, witnessed by ${receipt.witnessedByName ?? "them"},`
                  : `by ${receipt.recipientName}'s own Nidus sign-in${receipt.recipientEmail ? ` (${receipt.recipientEmail})` : ""},`}{" "}
              on {new Date(receipt.signedAt).toLocaleString()}.
            </p>
          </div>
        </Section>
      ) : null}

      <Section title="Record">
        <DetailList
          items={[
            ["Type", RECEIPT_KIND_LABELS[receipt.kind]],
            [receipt.kind === "sale" ? "Buyer" : "Recipient", `${receipt.recipientName}${receipt.recipientEmail ? ` · ${receipt.recipientEmail}` : ""}`],
            ["Requested", `${formatWhen(receipt.requestedAt)}${receipt.requestedByName ? ` by ${receipt.requestedByName}` : ""}`],
            ["Signed", receipt.signedAt ? new Date(receipt.signedAt).toLocaleString() : "Not signed"],
            ["Email", <EmailStatus key="email" email={receipt.email} inPerson={receipt.inPersonRequested} />],
            ...(receipt.signedAt
              ? ([["Signed copy", <SignedCopyStatus key="copy" copy={receipt.signedCopy} />]] as Array<[string, ReactNode]>)
              : []),
            ...(receipt.extraCopies.length > 0
              ? ([
                  [
                    "Copies sent",
                    <ul key="copies" className="flex flex-col gap-1">
                      {receipt.extraCopies.map((copy) => (
                        <li key={copy.requestedAt}>
                          {copy.name ? `${copy.name} · ` : ""}
                          {copy.to}: {DELIVERY_LABELS[copy.delivery] ?? copy.delivery} · {new Date(copy.requestedAt).toLocaleString()}
                          {copy.byName ? ` by ${copy.byName}` : ""}
                        </li>
                      ))}
                    </ul>,
                  ],
                ] as Array<[string, ReactNode]>)
              : []),
            ...(receipt.declinedAt
              ? ([["Declined", `${new Date(receipt.declinedAt).toLocaleString()}${receipt.declineReason ? ` · “${receipt.declineReason}”` : ""}`]] as Array<[string, string]>)
              : []),
            ...(receipt.revokedAt
              ? ([
                  [
                    "Revoked",
                    `${new Date(receipt.revokedAt).toLocaleString()}${receipt.revokedByName ? ` by ${receipt.revokedByName}` : ""}${receipt.revokeReason ? ` · “${receipt.revokeReason}”` : ""}`,
                  ],
                ] as Array<[string, string]>)
              : []),
            ...(receipt.supersedesReceiptId
              ? ([
                  [
                    "Replaces",
                    <Link
                      key="replaces"
                      to="/receipts/$receiptId"
                      params={{ receiptId: receipt.supersedesReceiptId }}
                      className="underline"
                    >
                      Earlier receipt
                    </Link>,
                  ],
                ] as Array<[string, ReactNode]>)
              : []),
            [
              "Integrity",
              <span key="integrity" className="flex items-center gap-1">
                {receipt.verification.intact ? (
                  <>
                    <ShieldCheck className="size-4 text-emerald-600 dark:text-emerald-400" /> Matches its fingerprint
                  </>
                ) : (
                  <>
                    <ShieldAlert className="size-4 text-destructive" /> Does not match
                  </>
                )}
              </span>,
            ],
            ["Wording", receipt.printable.hasCustomWording ? "Custom company template" : receipt.textVersion],
          ]}
        />
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer">Fingerprints (SHA-256)</summary>
          <div className="mt-2 flex flex-col gap-1 font-mono break-all">
            <span>Content: {receipt.contentHash}</span>
            {receipt.signatureHash ? <span>Signature: {receipt.signatureHash}</span> : null}
          </div>
        </details>
      </Section>
    </Page>
  );
}

type ManagedReceipt = NonNullable<FunctionReturnType<typeof api.receipts.get>>;

function ReceiptHeaderActions({
  receipt,
  company,
}: {
  receipt: ManagedReceipt;
  company: { name: string; primaryColor: string; logoUrl: string | null } | null;
}) {
  const reissue = useMutation(api.receipts.reissue);
  const revoke = useMutation(api.receipts.revoke);
  const resend = useMutation(api.receipts.resendEmail);
  const resendCopy = useMutation(api.receipts.resendSignedCopy);
  const remove = useMutation(api.receipts.remove);
  const navigate = useNavigate();

  function doPrint() {
    const howSigned =
      receipt.signedVia === "in_person"
        ? `In person, on a device handed to them and witnessed by ${receipt.witnessedByName ?? "IT"}`
        : receipt.signedVia === "email_link"
          ? `From the private link emailed to ${receipt.signedEmail ?? receipt.email.to ?? "them"}, without a sign-in`
          : `Signed in to their own account as ${receipt.recipientName}`;
    const html = buildPrintableReceiptHtml({
      kind: receipt.kind,
      companyName: company?.name ?? "Nidus",
      primaryColor: company?.primaryColor ?? null,
      logoUrl: company?.logoUrl ?? null,
      title: receipt.printable.title,
      intro: receipt.printable.intro,
      reference: receipt.reference,
      status: receipt.status,
      recipientName: receipt.recipientName,
      recipientEmail: receipt.recipientEmail,
      requestedByName: receipt.requestedByName,
      requestedAtText: new Date(receipt.requestedAt).toLocaleString(),
      note: receipt.note,
      lines: receipt.lines,
      statement: receipt.signedVia === "in_person" ? receipt.inPersonStatement : receipt.printable.statement,
      footer: receipt.printable.footer,
      contentHash: receipt.contentHash,
      signed:
        receipt.signedAt && receipt.signatureHash
          ? {
              signerName: receipt.signerName ?? receipt.recipientName,
              signedAtText: new Date(receipt.signedAt).toLocaleString(),
              howSigned,
              strokes: receipt.signatureStrokes,
              contentHash: receipt.contentHash,
              signatureHash: receipt.signatureHash,
            }
          : null,
    });
    printHtmlDocument(html);
  }

  const [sendCopyOpen, setSendCopyOpen] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const [reason, setReason] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [deleteReason, setDeleteReason] = useState("");
  const [busy, setBusy] = useState(false);

  const canReissue =
    receipt.canManage && (receipt.status === "pending" || receipt.status === "signed" || receipt.status === "declined");
  const canRevoke = receipt.canManage && (receipt.status === "pending" || receipt.status === "signed");
  const canResendEmail = receipt.canManage && receipt.canResendEmail;
  const canResendSignedCopy = receipt.canManage && receipt.canResendSignedCopy;
  const canDelete = receipt.canManage && receipt.canDelete;

  const promoteReissue = canReissue && (receipt.changes.length > 0 || receipt.status === "declined");
  const promoteResendEmail = canResendEmail && !promoteReissue && !receipt.canDownload;
  const resendEmailLabel = receipt.inPersonRequested && !receipt.email.delivery ? "Email signing link" : "Resend email";

  const overflowResendEmail = canResendEmail && !promoteResendEmail;
  const overflowReissue = canReissue && !promoteReissue;
  const hasSecondaryOverflow = overflowResendEmail || canResendSignedCopy || overflowReissue;
  const hasDestructiveOverflow = canRevoke || canDelete;
  const hasOverflow = hasSecondaryOverflow || hasDestructiveOverflow;

  async function doDelete() {
    setBusy(true);
    try {
      await remove({ receiptId: receipt.id, reason: deleteReason });
      toast.success(`Receipt ${receipt.reference} deleted`);
      void navigate({ to: "/receipts" });
    } catch (error) {
      toast.error(readConvexError(error, "Could not delete the receipt."));
      setBusy(false);
    }
  }

  async function doResend() {
    setBusy(true);
    try {
      await resend({ receiptId: receipt.id });
      toast.success(
        receipt.email.delivery
          ? `A new link is on its way to ${receipt.email.to}. The old link no longer works.`
          : `A signing link is on its way to ${receipt.email.to}.`,
      );
    } catch (error) {
      toast.error(readConvexError(error, "Could not send the email again."));
    } finally {
      setBusy(false);
    }
  }

  async function doResendCopy() {
    setBusy(true);
    try {
      const sent = await resendCopy({ receiptId: receipt.id });
      toast.success(`The signed copy is on its way to ${sent.to}.`);
    } catch (error) {
      toast.error(readConvexError(error, "Could not send the signed copy."));
    } finally {
      setBusy(false);
    }
  }

  async function doReissue() {
    setBusy(true);
    try {
      const created = await reissue({ receiptId: receipt.id });
      toast.success(
        created.droppedLines > 0
          ? `Receipt ${created.reference} sent. ${created.droppedLines} returned ${created.droppedLines === 1 ? "item was" : "items were"} left off.`
          : `Receipt ${created.reference} sent.`,
      );
      void navigate({ to: "/receipts/$receiptId", params: { receiptId: created.receiptId } });
    } catch (error) {
      toast.error(readConvexError(error, "Could not reissue the receipt."));
    } finally {
      setBusy(false);
    }
  }

  async function doRevoke() {
    setBusy(true);
    try {
      await revoke({ receiptId: receipt.id, reason });
      setRevoking(false);
      toast.success("Receipt revoked");
    } catch (error) {
      toast.error(readConvexError(error, "Could not revoke the receipt."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button type="button" variant="outline" onClick={doPrint}>
        <Printer />
        Print
      </Button>
      {receipt.canDownload ? <DownloadReceiptPdfButton receiptId={receipt.id} /> : null}
      {receipt.canSendCopy ? (
        <Button type="button" variant="outline" onClick={() => setSendCopyOpen(true)}>
          <Send />
          Send a copy
        </Button>
      ) : null}
      {promoteResendEmail ? (
        <Button type="button" variant="outline" disabled={busy} onClick={() => void doResend()}>
          <Mail />
          {resendEmailLabel}
        </Button>
      ) : null}
      {promoteReissue ? (
        <Button
          type="button"
          disabled={busy}
          title="Send a new receipt with these items as they are now. Returned items are left off."
          onClick={() => void doReissue()}
        >
          <RefreshCw />
          Reissue
        </Button>
      ) : null}
      {receipt.canSignInPerson ? (
        <Button asChild variant={promoteReissue ? "outline" : "default"}>
          <Link to="/receipts/$receiptId/sign" params={{ receiptId: receipt.id }}>
            <TabletSmartphone />
            Sign on this device
          </Link>
        </Button>
      ) : null}
      {hasOverflow ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="outline" size="icon" aria-label="More receipt actions" disabled={busy}>
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {overflowResendEmail ? (
              <DropdownMenuItem disabled={busy} onSelect={() => void doResend()}>
                <Mail />
                {resendEmailLabel}
              </DropdownMenuItem>
            ) : null}
            {canResendSignedCopy ? (
              <DropdownMenuItem disabled={busy} onSelect={() => void doResendCopy()}>
                <Mail />
                Resend their copy
              </DropdownMenuItem>
            ) : null}
            {overflowReissue ? (
              <DropdownMenuItem disabled={busy} onSelect={() => void doReissue()}>
                <RefreshCw />
                Reissue
              </DropdownMenuItem>
            ) : null}
            {hasSecondaryOverflow && hasDestructiveOverflow ? <DropdownMenuSeparator /> : null}
            {canRevoke ? (
              <DropdownMenuItem disabled={busy} onSelect={() => setRevoking(true)}>
                <Ban />
                Revoke
              </DropdownMenuItem>
            ) : null}
            {canDelete ? (
              <DropdownMenuItem variant="destructive" disabled={busy} onSelect={() => setDeleting(true)}>
                <Trash2 />
                Delete
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}

      {sendCopyOpen ? (
        <SendReceiptCopyDialog receiptId={receipt.id} reference={receipt.reference} onClose={() => setSendCopyOpen(false)} />
      ) : null}

      <Dialog open={deleting} onOpenChange={setDeleting}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete receipt {receipt.reference}</DialogTitle>
            <DialogDescription>
              The receipt is removed for good and its emailed link stops working. A copy of it, with the signature, stays in the
              audit log. To keep it on record instead, revoke it.
            </DialogDescription>
          </DialogHeader>
          <Field>
            <FieldLabel htmlFor="delete-reason">Reason</FieldLabel>
            <Textarea
              id="delete-reason"
              value={deleteReason}
              maxLength={400}
              onChange={(event) => setDeleteReason(event.target.value)}
            />
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setDeleting(false)}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={busy || deleteReason.trim().length < 3}
              onClick={() => void doDelete()}
            >
              Delete receipt
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={revoking} onOpenChange={setRevoking}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Revoke receipt {receipt.reference}</DialogTitle>
            <DialogDescription>
              The receipt stays on record with its signature, marked revoked. The person can no longer sign it.
            </DialogDescription>
          </DialogHeader>
          <Field>
            <FieldLabel htmlFor="revoke-reason">Reason</FieldLabel>
            <Textarea id="revoke-reason" value={reason} maxLength={400} onChange={(event) => setReason(event.target.value)} />
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setRevoking(false)}>
              Cancel
            </Button>
            <Button type="button" variant="destructive" disabled={busy || reason.trim().length < 3} onClick={() => void doRevoke()}>
              Revoke
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

const DELIVERY_LABELS: Record<string, string> = {
  queued: "Sending",
  sent: "Sent",
  failed: "Failed to send. Try again with the send button above.",
  not_configured: "Not sent: email is not set up on this deployment (ITAM_EMAIL_API_KEY, ITAM_EMAIL_FROM).",
  skipped: "Not sent",
  no_address: "No email address. They sign from their Nidus inbox.",
};

function SignedCopyStatus({ copy }: { copy: ManagedReceipt["signedCopy"] }) {
  if (!copy.to || !copy.delivery) return <>Not sent: no email address on file.</>;
  return (
    <span>
      PDF to {copy.to}: {DELIVERY_LABELS[copy.delivery] ?? copy.delivery}
      {copy.sentAt ? ` · ${new Date(copy.sentAt).toLocaleString()}` : ""}
    </span>
  );
}

function EmailStatus({ email, inPerson }: { email: ManagedReceipt["email"]; inPerson: boolean }) {
  if (!email.delivery) return <>{inPerson ? "No signing link sent: made to sign in person on IT's device." : "—"}</>;
  return (
    <span>
      {email.to ? `${email.to}: ` : ""}
      {DELIVERY_LABELS[email.delivery] ?? email.delivery}
      {email.sentAt ? ` · ${new Date(email.sentAt).toLocaleString()}` : ""}
      {email.linkExpiresAt && email.delivery === "sent" ? ` · link works until ${new Date(email.linkExpiresAt).toLocaleDateString()}` : ""}
    </span>
  );
}
