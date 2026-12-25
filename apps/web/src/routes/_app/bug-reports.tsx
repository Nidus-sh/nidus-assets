import { api } from "@itam/convex/api";
import { readConvexError } from "@itam/shared";
import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { Bug, ImagePlus, Mail, X } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { BugStatusBadge } from "~/components/bug-report-status";
import { BlockSkeleton } from "~/components/loading";
import { Page, PageHeader, formatWhen } from "~/components/page-kit";
import { SettingsActions, SettingsSection } from "~/components/settings-section";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "~/components/ui/empty";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";
import { ImageDecodeError, PHOTO_ACCEPT, compressImage, isImageFile } from "~/lib/image-compress";
import { CONTACT_EMAIL } from "~/lib/seo";

/** Screenshots go through the photo pipeline (compressed, then R2). */
const SCREENSHOT_MAX_BYTES = 25 * 1024 * 1024;

export const Route = createFileRoute("/_app/bug-reports")({
  head: () => ({ meta: [{ title: "Report a bug · Nidus" }] }),
  /** `from`: the app page the person was on when they chose Report a bug. */
  validateSearch: (search: Record<string, unknown>): { from?: string } =>
    typeof search.from === "string" && search.from.startsWith("/") && search.from.length <= 300 ? { from: search.from } : {},
  component: BugReportsPage,
});

function BugReportsPage() {
  return (
    <Page narrow>
      <PageHeader
        title="Report a bug"
        description="Something broken or confusing? Tell the Nidus team. We read every report and reply here."
      />
      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <ReportForm />
        <ReportList />
      </div>
    </Page>
  );
}

function ReportForm() {
  const { from } = Route.useSearch();
  const context = useQuery(api.bugReports.formContext, {});
  const submit = useMutation(api.bugReports.submit);
  const uploadUrl = useMutation(api.bugReports.generateScreenshotUploadUrl);
  const [title, setTitle] = useState("");
  const [details, setDetails] = useState("");
  const [expected, setExpected] = useState("");
  const [errorCode, setErrorCode] = useState("");
  const [page, setPage] = useState(from ?? "");
  const [includeRecent, setIncludeRecent] = useState(true);
  const [screenshot, setScreenshot] = useState<File | null>(null);
  const [pending, setPending] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const recent = context?.recentErrors ?? [];

  function pickScreenshot(file: File | undefined) {
    if (!file) return;
    if (!isImageFile(file)) {
      toast.error("Screenshots must be images.");
      return;
    }
    if (file.size > SCREENSHOT_MAX_BYTES) {
      toast.error("That image is too large.");
      return;
    }
    setScreenshot(file);
  }

  async function uploadScreenshot(file: File) {
    const blob = await compressImage(file, "photo");
    const { uploadUrl: url } = await uploadUrl({});
    const response = await fetch(url, { method: "POST", headers: { "Content-Type": blob.type }, body: blob });
    if (!response.ok) {
      throw new Error(`Upload failed (${response.status}).`);
    }
    const { storageId } = (await response.json()) as { storageId: string };
    return storageId;
  }

  async function send() {
    setPending(true);
    try {
      const receipt = screenshot ? await uploadScreenshot(screenshot) : undefined;
      await submit({
        title,
        details,
        ...(expected.trim() ? { expected } : {}),
        ...(errorCode.trim() ? { errorCodes: [errorCode] } : {}),
        includeRecentErrors: includeRecent,
        ...(page.trim() ? { path: page.trim() } : {}),
        userAgent: typeof navigator === "undefined" ? undefined : navigator.userAgent,
        ...(receipt ? { screenshot: receipt } : {}),
      });
      toast.success("Report sent to the Nidus team. Thank you.");
      setTitle("");
      setDetails("");
      setExpected("");
      setErrorCode("");
      setScreenshot(null);
      if (fileRef.current) fileRef.current.value = "";
    } catch (caught) {
      toast.error(caught instanceof ImageDecodeError ? caught.message : readConvexError(caught, "Report could not be sent."));
    } finally {
      setPending(false);
    }
  }

  return (
    <SettingsSection
      card
      title="What went wrong?"
      description="Only the Nidus team and your company's admins see reports. Never include a password, recovery code, or API key."
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="bug-title">Summary</FieldLabel>
            <Input
              id="bug-title"
              placeholder="Saving a new asset shows an error"
              minLength={4}
              maxLength={120}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              required
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="bug-details">What happened</FieldLabel>
            <Textarea
              id="bug-details"
              rows={5}
              minLength={10}
              maxLength={4000}
              placeholder="What you did, step by step, and what you saw."
              value={details}
              onChange={(event) => setDetails(event.target.value)}
              required
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="bug-expected">What you expected (optional)</FieldLabel>
            <Textarea
              id="bug-expected"
              rows={2}
              maxLength={1000}
              value={expected}
              onChange={(event) => setExpected(event.target.value)}
            />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="bug-page">Page</FieldLabel>
              <Input
                id="bug-page"
                className="font-mono"
                placeholder="/assets"
                maxLength={300}
                value={page}
                onChange={(event) => setPage(event.target.value)}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="bug-code">Error code (optional)</FieldLabel>
              <Input
                id="bug-code"
                className="font-mono"
                placeholder="NX-6C3B0F2A"
                maxLength={20}
                value={errorCode}
                onChange={(event) => setErrorCode(event.target.value)}
              />
            </Field>
          </div>
          <Field>
            <FieldLabel>Screenshot (optional)</FieldLabel>
            <input
              ref={fileRef}
              type="file"
              accept={PHOTO_ACCEPT}
              className="sr-only"
              aria-label="Choose a screenshot"
              onChange={(event) => pickScreenshot(event.target.files?.[0])}
            />
            {screenshot ? (
              <div className="flex items-center gap-2 rounded-md border bg-muted/40 px-3 py-2 text-sm">
                <span className="min-w-0 flex-1 truncate">{screenshot.name}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label="Remove screenshot"
                  onClick={() => {
                    setScreenshot(null);
                    if (fileRef.current) fileRef.current.value = "";
                  }}
                >
                  <X />
                </Button>
              </div>
            ) : (
              <div>
                <Button type="button" variant="outline" onClick={() => fileRef.current?.click()}>
                  <ImagePlus />
                  Add screenshot
                </Button>
              </div>
            )}
          </Field>
        </FieldGroup>

        {recent.length > 0 ? (
          <div className="flex flex-col gap-2 rounded-md border bg-muted/40 p-3">
            <label className="flex items-start gap-2 text-sm">
              <Checkbox checked={includeRecent} onCheckedChange={(value) => setIncludeRecent(value === true)} className="mt-0.5" />
              <span>
                <span className="font-medium">Include the error codes you saw today</span>
                <FieldDescription>They let us find the exact failed request.</FieldDescription>
              </span>
            </label>
            <ul className="flex flex-col gap-1 pl-6 text-xs text-muted-foreground">
              {recent.map((row) => (
                <li key={row.code}>
                  <span className="font-mono text-foreground">{row.code}</span>
                  {row.shown ? ` · ${row.shown}` : ""}
                  {row.path ? ` · ${row.path}` : ""} · {formatWhen(row.at)}
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        <p className="text-xs text-muted-foreground">Your browser version is sent with the report.</p>
        <SettingsActions>
          <Button type="submit" disabled={pending || title.trim().length < 4 || details.trim().length < 10}>
            <Bug />
            {pending ? "Sending…" : "Send report"}
          </Button>
        </SettingsActions>
      </form>
    </SettingsSection>
  );
}

function ReportList() {
  const list = useQuery(api.bugReports.listForCompany, {});
  return (
    <SettingsSection
      title={list?.companyWide ? "Reports from your company" : "Your reports"}
      description={
        <>
          Urgent, such as everyone locked out? Email{" "}
          <a href={`mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent("Urgent: Nidus support")}`} className="font-medium text-foreground underline-offset-4 hover:underline">
            {CONTACT_EMAIL}
          </a>
          .
        </>
      }
    >
      {list === undefined ? (
        <BlockSkeleton lines={4} label="Loading bug reports…" className="bg-card" />
      ) : list.reports.length === 0 ? (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>No reports yet</EmptyTitle>
            <EmptyDescription>Reports you send show here with their status and our reply.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <ul className="flex flex-col gap-3">
          {list.reports.map((report) => (
            <li key={report.id} className="flex flex-col gap-2 rounded-xl border bg-card p-4 text-card-foreground">
              <div className="flex flex-wrap items-start gap-2">
                <p className="min-w-0 flex-1 font-medium">{report.title}</p>
                <BugStatusBadge status={report.status} />
              </div>
              <p className="text-xs text-muted-foreground">
                {list.companyWide && !report.mine ? `${report.reporterName} · ` : ""}
                Sent {formatWhen(report.createdAt)}
                {report.path ? ` · ${report.path}` : ""}
                {report.errorCodes.length > 0 ? ` · ${report.errorCodes.join(", ")}` : ""}
              </p>
              <p className="line-clamp-4 whitespace-pre-wrap break-words text-sm text-muted-foreground">{report.details}</p>
              {report.screenshotUrl ? (
                <a href={report.screenshotUrl} target="_blank" rel="noreferrer" className="w-fit">
                  <img src={report.screenshotUrl} alt="Screenshot" className="max-h-32 rounded-md border object-contain" />
                </a>
              ) : null}
              {report.operatorNote ? (
                <div className="flex gap-2 rounded-md bg-muted/60 p-3 text-sm">
                  <Mail aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                  <p className="whitespace-pre-wrap break-words">
                    <span className="font-medium">Nidus team: </span>
                    {report.operatorNote}
                  </p>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </SettingsSection>
  );
}
