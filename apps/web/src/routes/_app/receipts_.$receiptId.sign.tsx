import { api } from "@itam/convex/api";
import { useMyAccess } from "~/components/access-gate";
import type { Id } from "@itam/convex/dataModel";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { CheckCircle2, ChevronRight, Mail, TabletSmartphone, XCircle } from "lucide-react";
import { useState } from "react";
import { PageSkeleton } from "~/components/loading";
import { Page, PageHeader, Section } from "~/components/page-kit";
import { ModuleOff } from "~/components/projects-kit";
import { DownloadReceiptPdfButton, ReceiptLinesTable, ReceiptSignForm } from "~/components/receipts";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { useFeature } from "~/lib/features";

/**
 * Signing in person: the signed-in IT person hands this phone, tablet or
 * computer to the recipient, who signs here. IT is recorded as the witness and
 * the recipient is emailed the signed copy (PDF). A full page, not a sheet.
 */
export const Route = createFileRoute("/_app/receipts_/$receiptId/sign")({
  head: () => ({ meta: [{ title: "Sign receipt · Nidus" }] }),
  component: SignInPersonPage,
});

function SignInPersonPage() {
  const on = useFeature("receipts");
  if (on === undefined) return null;
  if (!on) return <ModuleOff feature="receipts" />;
  return <SignInPersonGated />;
}

type Outcome = { kind: "signed"; copyEmailedTo: string | null } | { kind: "declined" };

function SignInPersonGated() {
  const { receiptId } = Route.useParams();
  const id = receiptId as Id<"staffReceipts">;
  const receipt = useQuery(api.receipts.get, { receiptId: id });
  const access = useMyAccess();
  const sign = useMutation(api.receipts.signInPerson);
  const decline = useMutation(api.receipts.declineInPerson);
  const [outcome, setOutcome] = useState<Outcome | null>(null);

  if (receipt === undefined) {
    return <PageSkeleton variant="detail" label="Loading receipt…" />;
  }
  if (receipt === null) {
    return <p className="text-sm text-muted-foreground">This receipt was not found.</p>;
  }

  const firstName = receipt.recipientName.split(" ")[0] ?? receipt.recipientName;
  const witnessName = access?.user?.displayName ?? "IT";
  const backLink = (
    <Button asChild variant="outline">
      <Link to="/receipts/$receiptId" params={{ receiptId }}>
        Back to the receipt
      </Link>
    </Button>
  );

  if (outcome) {
    return (
      <Page>
        <div className="mx-auto flex max-w-xl flex-col items-center gap-4 py-10 text-center">
          {outcome.kind === "signed" ? (
            <CheckCircle2 className="size-12 text-emerald-600 dark:text-emerald-400" />
          ) : (
            <XCircle className="size-12 text-muted-foreground" />
          )}
          <h1 className="text-2xl font-semibold">
            {outcome.kind === "signed" ? `Thanks, ${firstName}. You're all set.` : "Thanks. IT has been told."}
          </h1>
          {outcome.kind === "signed" ? (
            <p className="text-muted-foreground">
              {outcome.copyEmailedTo ? (
                <>
                  <Mail className="mr-1 inline size-4 align-text-bottom" />A signed copy (PDF) is on its way to{" "}
                  <span className="font-medium text-foreground">{outcome.copyEmailedTo}</span>.
                </>
              ) : (
                "There is no email address on file, so IT can print the receipt for you."
              )}
            </p>
          ) : (
            <p className="text-muted-foreground">Nothing was signed. IT can correct the receipt and ask you again.</p>
          )}
          <p className="text-lg font-medium">Please hand the device back to {witnessName}.</p>
          <div className="flex flex-wrap justify-center gap-2">
            {outcome.kind === "signed" ? <DownloadReceiptPdfButton receiptId={id} /> : null}
            {backLink}
          </div>
        </div>
      </Page>
    );
  }

  const blocked = !receipt.canSignInPerson;
  return (
    <Page>
      <PageHeader
        eyebrow={
          <span className="flex items-center gap-1">
            <Link to="/receipts/$receiptId" params={{ receiptId }} className="hover:text-foreground hover:underline">
              {receipt.kind === "sale" ? "Sale receipt" : "Receipt"} {receipt.reference}
            </Link>
            <ChevronRight className="size-3" />
          </span>
        }
        title={`${receipt.recipientName}, please check and sign`}
        description={
          <span className="flex items-center gap-2">
            <TabletSmartphone className="size-4" />
            Signing in person on {witnessName}&apos;s device. {witnessName} is recorded as the witness.
          </span>
        }
      />

      {blocked ? (
        <Alert>
          <XCircle />
          <AlertTitle>This receipt can't be signed here</AlertTitle>
          <AlertDescription>
            {receipt.status !== "pending"
              ? "It is no longer waiting for a signature."
              : receipt.viewerIsRecipient
                ? "It is your own receipt. Someone else in IT has to hand you their device, or sign it from your receipts page."
                : receipt.changes.length > 0
                  ? "Some items changed since it was made. Reissue it first."
                  : !receipt.verification.content
                    ? "It failed its integrity check. Reissue it."
                    : receipt.kind === "sale"
                      ? "You need permission to archive and dispose of assets to witness a sale receipt."
                      : "You need permission to hand out assets or stock to witness a receipt."}
          </AlertDescription>
        </Alert>
      ) : null}

      <Section title={receipt.kind === "sale" ? "Device sold" : `Items (${receipt.lineCount})`}>
        {receipt.printable.intro ? <p className="text-sm text-muted-foreground">{receipt.printable.intro}</p> : null}
        {receipt.note ? <p className="text-sm">{receipt.note}</p> : null}
        {/* No links: the person holding the device should stay on this page. */}
        <ReceiptLinesTable lines={receipt.lines} changes={receipt.changes} linkItems={{ assets: false, stock: false, invoices: false }} />
      </Section>

      {blocked ? (
        backLink
      ) : (
        <>
          <ReceiptSignForm
            kind={receipt.kind}
            defaultName={receipt.recipientName}
            statement={receipt.inPersonStatement}
            footer={receipt.printable.footer}
            declineDescription={`Tell ${witnessName} what does not match. Nothing is signed.`}
            onSign={async (input) => {
              const result = await sign({ receiptId: id, confirmed: true, ...input });
              setOutcome({ kind: "signed", copyEmailedTo: result.copyEmailedTo });
            }}
            onDecline={async (reason) => {
              await decline({ receiptId: id, ...(reason ? { reason } : {}) });
              setOutcome({ kind: "declined" });
            }}
          />
          {receipt.email.to ? (
            <p className="text-sm text-muted-foreground">
              After you sign, a copy goes to <span className="font-medium text-foreground">{receipt.email.to}</span>.
            </p>
          ) : null}
        </>
      )}
    </Page>
  );
}
