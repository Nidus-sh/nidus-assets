import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  TICKETING_PROVIDER_LABELS,
  TICKETING_PROVIDERS,
  readConvexError,
  ticketingAssetContext,
  type FreshdeskAssetContextInput,
  type TicketingProvider,
} from "@itam/shared";
import { useAction } from "convex/react";
import { ExternalLink, Link2, Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { OptionSelect } from "~/components/option-select";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "~/components/ui/dialog";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";
import { TICKETING_PROVIDER_COPY, defaultTicketingProvider, formatTicketRef } from "~/lib/ticketing";

export type ConnectedTicketingProvider = {
  provider: TicketingProvider;
  label: string;
  newTicketUrl: string | null;
  supportsCreate: boolean;
};

/**
 * Technician actions on an asset's Support tab. Supports creating a ticket
 * directly in any connected provider (or opening its portal with copied asset
 * context) and linking an existing ticket from any provider.
 */
export function AssetSupportActions({
  assetId,
  connectedProviders,
  asset,
}: {
  assetId: Id<"assets">;
  connectedProviders: readonly ConnectedTicketingProvider[];
  asset: FreshdeskAssetContextInput;
}) {
  const [creating, setCreating] = useState(false);
  const [linking, setLinking] = useState(false);
  const context = ticketingAssetContext(asset);
  const single = connectedProviders.length === 1 ? connectedProviders[0] : null;

  return (
    <div className="flex flex-wrap gap-2">
      {connectedProviders.length > 0 ? (
        <Button type="button" size="sm" onClick={() => setCreating(true)} title={context.subject}>
          <Plus />
          {single ? `New ticket in ${single.label}` : "New ticket"}
        </Button>
      ) : null}
      <Button type="button" size="sm" variant="outline" onClick={() => setLinking(true)}>
        <Link2 />
        Link existing ticket
      </Button>
      {connectedProviders.length > 0 ? (
        <CreateTicketDialog
          open={creating}
          onOpenChange={setCreating}
          assetId={assetId}
          assetTag={asset.assetTag}
          connectedProviders={connectedProviders}
          defaultSubject={context.subject}
          defaultDescription={context.description}
          clipboardText={context.clipboard}
        />
      ) : null}
      <LinkTicketDialog
        open={linking}
        onOpenChange={setLinking}
        assetTag={asset.assetTag}
        connectedProviders={connectedProviders}
        defaultSubject={context.subject}
      />
    </div>
  );
}

function CreateTicketDialog({
  open,
  onOpenChange,
  assetId,
  assetTag,
  connectedProviders,
  defaultSubject,
  defaultDescription,
  clipboardText,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  assetId: Id<"assets">;
  assetTag: string;
  connectedProviders: readonly ConnectedTicketingProvider[];
  defaultSubject: string;
  defaultDescription: string;
  clipboardText: string;
}) {
  const createTicket = useAction(api.support.createTicket);
  const [provider, setProvider] = useState<TicketingProvider>(() => defaultTicketingProvider(connectedProviders));
  const [subject, setSubject] = useState(defaultSubject);
  const [description, setDescription] = useState(defaultDescription);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    if (open) {
      setProvider(defaultTicketingProvider(connectedProviders));
      setSubject(defaultSubject);
      setDescription(defaultDescription);
    }
  }, [open, connectedProviders, defaultSubject, defaultDescription]);

  const selected = connectedProviders.find((item) => item.provider === provider) ?? connectedProviders[0];
  if (!selected) return null;

  function openInPortal() {
    if (!selected?.newTicketUrl) return;
    window.open(selected.newTicketUrl, "_blank", "noopener,noreferrer");
    const text = subject.trim() ? `${subject.trim()}\n\n${description.trim()}`.trim() : clipboardText;
    void navigator.clipboard
      ?.writeText(text)
      .then(() => toast.success(`Ticket details for ${assetTag} copied. Paste them into ${selected.label}.`))
      .catch(() => toast.message(`Start the subject with [${assetTag}] so the ticket links to this asset.`));
    onOpenChange(false);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!selected.supportsCreate) {
              openInPortal();
              return;
            }
            setPending(true);
            void createTicket({
              provider: selected.provider,
              assetId,
              subject: subject.trim(),
              ...(description.trim() ? { description: description.trim() } : {}),
            })
              .then((result) => {
                const ref = formatTicketRef(result.provider, result.externalTicketId);
                toast.success(`Created ${selected.label} ticket ${ref} and linked it to ${assetTag}.`);
                onOpenChange(false);
              })
              .catch((error: unknown) => toast.error(readConvexError(error, "Ticket was not created.")))
              .finally(() => setPending(false));
          }}
        >
          <DialogHeader>
            <DialogTitle>New support ticket</DialogTitle>
            <DialogDescription>
              Open a ticket linked to <span className="font-mono">{assetTag}</span>.
            </DialogDescription>
          </DialogHeader>
          <FieldGroup>
            {connectedProviders.length > 1 ? (
              <Field>
                <FieldLabel htmlFor="asset-create-provider">Ticketing system</FieldLabel>
                <OptionSelect
                  id="asset-create-provider"
                  value={selected.provider}
                  onValueChange={(value) => setProvider(value as TicketingProvider)}
                  options={connectedProviders.map((item) => ({ value: item.provider, label: item.label }))}
                />
              </Field>
            ) : null}
            <Field>
              <FieldLabel htmlFor="asset-create-subject">Subject</FieldLabel>
              <Input
                id="asset-create-subject"
                required
                maxLength={240}
                value={subject}
                onChange={(event) => setSubject(event.target.value)}
                autoFocus
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="asset-create-description">Details</FieldLabel>
              <Textarea
                id="asset-create-description"
                rows={5}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
              />
              <FieldDescription>
                {selected.supportsCreate
                  ? `Creates the ticket in ${selected.label} and links it to ${assetTag}.`
                  : `Copies these details and opens ${selected.label} so you can paste them into a new ticket.`}
              </FieldDescription>
            </Field>
          </FieldGroup>
          <DialogFooter className="gap-2 sm:justify-between">
            {selected.supportsCreate && selected.newTicketUrl ? (
              <Button type="button" variant="ghost" onClick={openInPortal}>
                <ExternalLink />
                Open in {selected.label}
              </Button>
            ) : (
              <span />
            )}
            <div className="flex gap-2">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={pending || !subject.trim()}>
                {selected.supportsCreate
                  ? pending
                    ? `Creating in ${selected.label}…`
                    : `Create in ${selected.label}`
                  : `Open in ${selected.label}`}
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function LinkTicketDialog({
  open,
  onOpenChange,
  assetTag,
  connectedProviders,
  defaultSubject,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  assetTag: string;
  connectedProviders: readonly ConnectedTicketingProvider[];
  defaultSubject: string;
}) {
  const linkManual = useAction(api.support.linkManual);
  const [provider, setProvider] = useState<TicketingProvider>(() => defaultTicketingProvider(connectedProviders));
  const [ticketId, setTicketId] = useState("");
  const [subject, setSubject] = useState(defaultSubject);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    if (open) {
      setProvider(defaultTicketingProvider(connectedProviders));
      setTicketId("");
      setSubject(defaultSubject);
    }
  }, [open, connectedProviders, defaultSubject]);

  const connected = connectedProviders.some((item) => item.provider === provider);
  const providerLabel = TICKETING_PROVIDER_LABELS[provider];
  const placeholder = TICKETING_PROVIDER_COPY[provider].ticketPlaceholder;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            setPending(true);
            void linkManual({
              provider,
              externalTicketId: ticketId,
              assetTag,
              ...(connected ? {} : { subject: subject.trim() || defaultSubject }),
            })
              .then((result) => {
                const ref = formatTicketRef(result.provider, result.externalTicketId);
                toast.success(
                  result.linked
                    ? `Linked ${ref} to ${assetTag}: ${result.subject} (${result.status})`
                    : `${ref} was already linked`,
                );
                onOpenChange(false);
              })
              .catch((error: unknown) => toast.error(readConvexError(error, "Ticket was not linked.")))
              .finally(() => setPending(false));
          }}
        >
          <DialogHeader>
            <DialogTitle>Link a support ticket</DialogTitle>
            <DialogDescription>
              Attach an existing ticket to <span className="font-mono">{assetTag}</span>.
            </DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="asset-link-provider">Ticketing provider</FieldLabel>
              <OptionSelect
                id="asset-link-provider"
                value={provider}
                onValueChange={(value) => setProvider(value as TicketingProvider)}
                options={TICKETING_PROVIDERS.map((value) => ({
                  value,
                  label: connectedProviders.some((item) => item.provider === value)
                    ? `${TICKETING_PROVIDER_LABELS[value]} (connected)`
                    : TICKETING_PROVIDER_LABELS[value],
                }))}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="asset-link-ticket">Ticket number or link</FieldLabel>
              <Input
                id="asset-link-ticket"
                value={ticketId}
                onChange={(event) => setTicketId(event.target.value)}
                className="font-mono"
                placeholder={placeholder}
                autoFocus
              />
              <FieldDescription>
                {connected
                  ? `Nidus reads the subject and status from ${providerLabel}.`
                  : `${providerLabel} is not connected, so enter the subject below.`}
              </FieldDescription>
            </Field>
            {!connected ? (
              <Field>
                <FieldLabel htmlFor="asset-link-subject">Subject</FieldLabel>
                <Input
                  id="asset-link-subject"
                  value={subject}
                  onChange={(event) => setSubject(event.target.value)}
                />
              </Field>
            ) : null}
          </FieldGroup>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending || !ticketId.trim() || (!connected && !subject.trim())}>
              {pending ? (connected ? `Checking ${providerLabel}…` : "Linking…") : "Link ticket"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
