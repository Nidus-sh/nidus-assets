import {
  DEFAULT_LABEL_SIZE_ID,
  EXTENDED_LABEL_SIZE_IDS,
  EXTENDED_LABEL_SIZES,
  LABEL_COPIES_MAX,
  buildCustomLabelSheet,
  buildZplLabels,
  extendedLabelCounts,
  isDefaultMinimalTemplate,
  isExtendedLabelSizeId,
  isLabelSizeId,
  labelPageInches,
  labelsPerPage,
  isPairedLabelSize,
  type DymoPrinter,
  type DymoTwinTurboRoll,
  type ExtendedLabelSizeId,
  type LabelSizeId,
  type RichLabelContent,
} from "@itam/shared";
import { api } from "@itam/convex/api";
import { useQuery } from "convex/react";
import { Download, PrinterIcon, RefreshCw } from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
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
  DialogTrigger,
} from "~/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { findDymoService, listDymoPrinters, printWithDymo, type DymoService } from "~/lib/dymo-connect";

const SIZE_KEY = "itam.labelSize.v1";

const SIZE_OPTIONS = EXTENDED_LABEL_SIZE_IDS.map((id) => ({
  value: id,
  label: `${EXTENDED_LABEL_SIZES[id].name} — ${EXTENDED_LABEL_SIZES[id].nominal}`,
}));

function readStoredSize(fallback: ExtendedLabelSizeId = DEFAULT_LABEL_SIZE_ID): ExtendedLabelSizeId {
  try {
    const stored = window.localStorage.getItem(SIZE_KEY);
    return isExtendedLabelSizeId(stored) ? stored : fallback;
  } catch {
    return fallback;
  }
}

/**
 * Prints a label sheet from a hidden iframe so only the labels print. The
 * sheet's `@page` rule sets the exact Dymo size with no margin.
 */
function printHtml(html: string) {
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;opacity:0;";
  let removed = false;
  const remove = () => {
    if (!removed) {
      removed = true;
      frame.remove();
    }
  };
  frame.onload = () => {
    const win = frame.contentWindow;
    if (!win) {
      remove();
      return;
    }
    win.addEventListener("afterprint", () => window.setTimeout(remove, 500));
    win.focus();
    win.print();
    // Fallback cleanup for browsers that do not fire afterprint.
    window.setTimeout(remove, 60_000);
  };
  frame.srcdoc = html;
  document.body.appendChild(frame);
}

const PREVIEW_PX_PER_IN = 96;
const PREVIEW_MAX_PX = 260;

/**
 * Screen preview of the first label as it will print. The sheet is plain
 * HTML with no scripts and loads in a fully sandboxed iframe. On 2-up stock
 * the page is turned a quarter turn so the labels read the way they do once
 * peeled off the roll. Paired stock (30333) shows one item's pair: the QR
 * label above the name label. Every label prints only the QR code and the
 * name (the tag stands in when there is no name).
 */
export function LabelPreview({
  label,
  sizeId,
  copies,
  template,
  companyName,
}: {
  label: RichLabelContent;
  sizeId: ExtendedLabelSizeId;
  copies: number;
  template?: Parameters<typeof buildCustomLabelSheet>[0]["template"];
  companyName?: string;
}) {
  const dymoSize = isLabelSizeId(sizeId);
  const across = dymoSize ? labelsPerPage(sizeId) : 1;
  const paired = dymoSize ? isPairedLabelSize(sizeId) : false;
  const size = EXTENDED_LABEL_SIZES[sizeId];
  const html = useMemo(() => {
    const sheet = buildCustomLabelSheet({
      labels: [label],
      sizeId: size.sheet ? "zebra_225x125" : sizeId,
      copies: paired ? 1 : Math.min(across, Math.max(1, copies || 1)),
      template,
      companyName,
      title: "Label preview",
    });
    return sheet.ok ? sheet.html : null;
  }, [label, sizeId, size.sheet, copies, across, paired, template, companyName]);
  if (!html) return null;
  const page = dymoSize ? labelPageInches(sizeId) : size.sheet ? { widthIn: 2.25, heightIn: 1.25 } : { widthIn: size.widthIn, heightIn: size.heightIn };
  const pageW = page.widthIn * PREVIEW_PX_PER_IN;
  const pageH = page.heightIn * PREVIEW_PX_PER_IN;
  const rotated = across > 1;
  const shownW = rotated ? pageH : pageW;
  const shownH = rotated ? pageW : pageH;
  const scale = Math.min(PREVIEW_MAX_PX / shownW, 3);
  return (
    <figure className="flex flex-col items-center gap-2" data-testid="label-preview" data-size={sizeId}>
      <div
        className="relative overflow-hidden rounded-sm bg-white shadow-sm ring-1 ring-border"
        style={{ width: shownW * scale, height: shownH * scale }}
      >
        <iframe
          title={`Preview of the ${size.id} label`}
          sandbox=""
          srcDoc={html}
          scrolling="no"
          tabIndex={-1}
          className="pointer-events-none absolute left-0 top-0 origin-top-left border-0"
          style={{
            width: pageW,
            height: pageH,
            transform: rotated
              ? `translateX(${shownW * scale}px) rotate(90deg) scale(${scale})`
              : `scale(${scale})`,
          }}
        />
      </div>
      <figcaption className="text-center text-xs text-muted-foreground">
        {size.name} · {size.nominal}
        {size.sheet
          ? ` · ${size.sheet.cols * size.sheet.rows} labels per Letter sheet`
          : paired
            ? " · QR label + name label, shown as peeled"
            : rotated
              ? ` · ${across} labels across the roll, shown as peeled`
              : ""}
      </figcaption>
    </figure>
  );
}

type PrinterChoice = { printer: string; roll: DymoTwinTurboRoll };
type DirectState =
  | { status: "off" }
  | { status: "finding" }
  | { status: "missing" }
  | { status: "ready"; service: DymoService; printers: DymoPrinter[] };

/** Set once someone turns on direct printing; later dialogs look for DYMO Connect on open. */
const DIRECT_KEY = "itam.dymoDirect.v1";
/** The printer (and Twin Turbo roll) last used for each label size, on this browser. */
const PRINTERS_KEY = "itam.labelPrinter.v1";
/** "" in the printer select: the browser's own print dialog. */
const BROWSER_PRINT = "";
const ROLL_OPTIONS = [
  { value: "Auto", label: "Either roll" },
  { value: "Left", label: "Left roll" },
  { value: "Right", label: "Right roll" },
] as const;

function readFlag(key: string) {
  try {
    return window.localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

function writeFlag(key: string, on: boolean) {
  try {
    if (on) window.localStorage.setItem(key, "1");
    else window.localStorage.removeItem(key);
  } catch {
    // Private mode: not remembered.
  }
}

function readPrinterChoices(): Partial<Record<LabelSizeId, PrinterChoice>> {
  try {
    const value = JSON.parse(window.localStorage.getItem(PRINTERS_KEY) ?? "{}") as Record<string, unknown>;
    const choices: Partial<Record<LabelSizeId, PrinterChoice>> = {};
    for (const [sizeId, raw] of Object.entries(value)) {
      const choice = raw as Partial<PrinterChoice> | null;
      if (!isLabelSizeId(sizeId) || typeof choice?.printer !== "string") continue;
      const roll = ROLL_OPTIONS.some((option) => option.value === choice.roll) ? (choice.roll as DymoTwinTurboRoll) : "Auto";
      choices[sizeId] = { printer: choice.printer.slice(0, 200), roll };
    }
    return choices;
  } catch {
    return {};
  }
}

function rememberPrinterChoice(sizeId: LabelSizeId, choice: PrinterChoice) {
  try {
    window.localStorage.setItem(PRINTERS_KEY, JSON.stringify({ ...readPrinterChoices(), [sizeId]: choice }));
  } catch {
    // Private mode: not remembered.
  }
}

/** One lookup per page load, shared by every print dialog; Refresh starts a new one. */
let directLookup: Promise<DirectState> | null = null;

function lookUpDymo(refresh = false) {
  if (!directLookup || refresh) {
    directLookup = (async (): Promise<DirectState> => {
      const service = await findDymoService();
      if (!service) return { status: "missing" };
      try {
        return { status: "ready", service, printers: await listDymoPrinters(service) };
      } catch {
        return { status: "missing" };
      }
    })();
  }
  return directLookup;
}

/**
 * The printer for a size: the one remembered for it if DYMO Connect still
 * lists it (or the browser dialog if that was the choice), else the first
 * connected LabelWriter.
 */
function choiceFor(sizeId: LabelSizeId, printers: DymoPrinter[]): PrinterChoice {
  const remembered = readPrinterChoices()[sizeId];
  if (remembered && (remembered.printer === BROWSER_PRINT || printers.some((p) => p.name === remembered.printer))) {
    return remembered;
  }
  const first = printers.find((p) => p.isConnected) ?? printers[0];
  return { printer: first?.name ?? BROWSER_PRINT, roll: "Auto" };
}

export function PrintLabelButton({
  labels,
  label = "Print label",
  disabled,
}: {
  labels: RichLabelContent[];
  label?: string;
  disabled?: boolean;
}) {
  const companyTemplate = useQuery(api.labelSettings.get, {});
  const [open, setOpen] = useState(false);
  const [sizeId, setSizeId] = useState<ExtendedLabelSizeId>(DEFAULT_LABEL_SIZE_ID);
  const [copies, setCopies] = useState("1");
  const [direct, setDirect] = useState<DirectState>({ status: "off" });
  const [choice, setChoice] = useState<PrinterChoice>({ printer: BROWSER_PRINT, roll: "Auto" });
  const [printing, setPrinting] = useState(false);
  const sizeFieldId = useId();
  const copiesFieldId = useId();
  const printerFieldId = useId();
  const rollFieldId = useId();

  useEffect(() => {
    setSizeId(readStoredSize(companyTemplate?.defaultSizeId ?? DEFAULT_LABEL_SIZE_ID));
  }, [companyTemplate?.defaultSizeId]);

  const dymoSize = isLabelSizeId(sizeId);
  const supportsDirectDymo = dymoSize && isDefaultMinimalTemplate(companyTemplate);

  function findPrinters(refresh = false) {
    setDirect({ status: "finding" });
    void lookUpDymo(refresh).then((state) => {
      setDirect(state);
      if (state.status === "ready") writeFlag(DIRECT_KEY, true);
    });
  }

  // Look for DYMO Connect when the dialog opens, once direct printing is on.
  useEffect(() => {
    if (open && direct.status === "off" && readFlag(DIRECT_KEY)) {
      findPrinters();
    }
  }, [open]);

  const printers = direct.status === "ready" ? direct.printers : null;
  // Switch to the printer remembered for this size whenever the size or the printer list changes.
  useEffect(() => {
    if (printers && isLabelSizeId(sizeId)) setChoice(choiceFor(sizeId, printers));
  }, [sizeId, printers]);

  const selectedPrinter =
    supportsDirectDymo && printers && choice.printer !== BROWSER_PRINT
      ? printers.find((p) => p.name === choice.printer) ?? null
      : null;

  function rememberSize() {
    try {
      window.localStorage.setItem(SIZE_KEY, sizeId);
    } catch {
      // Private mode: the size just is not remembered.
    }
  }

  async function printDirect(service: DymoService, printer: DymoPrinter) {
    if (!isLabelSizeId(sizeId)) return;
    setPrinting(true);
    try {
      const result = await printWithDymo(service, {
        labels,
        sizeId,
        copies: Number(copies),
        printerName: printer.name,
        roll: printer.isTwinTurbo ? choice.roll : undefined,
        title: labels.length === 1 ? labels[0].payload : `${labels.length} labels`,
      });
      rememberSize();
      rememberPrinterChoice(sizeId, { printer: printer.name, roll: choice.roll });
      if (result.rejected.length > 0) {
        toast.warning(`Skipped ${result.rejected.length} label(s) with unsupported characters.`);
      }
      toast.success(`Sent ${result.labelCount} ${result.labelCount === 1 ? "label" : "labels"} to ${printer.name}.`);
      setOpen(false);
    } catch (error) {
      const message = error instanceof Error && error.name !== "TimeoutError" ? error.message : "DYMO Connect did not answer.";
      toast.error(`${message} Check that DYMO Connect is running and the printer is on, or choose Browser print dialog.`);
    } finally {
      setPrinting(false);
    }
  }

  function downloadZpl() {
    const out = buildZplLabels({
      labels,
      sizeId,
      copies: Number(copies),
      template: companyTemplate,
      companyName: companyTemplate?.companyName,
    });
    if (!out.ok) {
      toast.error(out.error);
      return;
    }
    const blob = new Blob([out.zpl], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = labels.length === 1 ? `${labels[0]!.payload}.zpl` : `nidus-labels-${labels.length}.zpl`;
    a.click();
    URL.revokeObjectURL(url);
    rememberSize();
    toast.success(`Downloaded ZPL file for ${out.count} ${out.count === 1 ? "label" : "labels"}.`);
  }

  function print() {
    if (supportsDirectDymo && direct.status === "ready" && selectedPrinter) {
      void printDirect(direct.service, selectedPrinter);
      return;
    }
    const sheet = buildCustomLabelSheet({
      labels,
      sizeId,
      copies: Number(copies),
      template: companyTemplate,
      companyName: companyTemplate?.companyName,
      title: labels.length === 1 ? labels[0].payload : `${labels.length} labels`,
    });
    if (!sheet.ok) {
      toast.error(sheet.error);
      return;
    }
    if (sheet.rejected.length > 0) {
      toast.warning(`Skipped ${sheet.rejected.length} label(s) with unsupported characters.`);
    }
    rememberSize();
    if (printers && isLabelSizeId(sizeId)) rememberPrinterChoice(sizeId, { printer: BROWSER_PRINT, roll: choice.roll });
    printHtml(sheet.html);
    setOpen(false);
  }

  const size = EXTENDED_LABEL_SIZES[sizeId];
  const across = dymoSize ? labelsPerPage(sizeId) : 1;
  const paired = dymoSize ? isPairedLabelSize(sizeId) : false;
  const page = dymoSize ? labelPageInches(sizeId) : { widthIn: size.widthIn, heightIn: size.heightIn };
  const counts = extendedLabelCounts(sizeId, labels.length, Number(copies));
  const printerOptions = printers
    ? [
        ...printers.map((p) => ({ value: p.name, label: p.isConnected ? p.name : `${p.name} (not connected)` })),
        { value: BROWSER_PRINT, label: "Browser print dialog" },
      ]
    : [];
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant="outline" disabled={disabled || labels.length === 0}>
          <PrinterIcon />
          {label}
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{labels.length === 1 ? "Print label" : `Print ${labels.length} labels`}</DialogTitle>
          <DialogDescription>
            {selectedPrinter
              ? `Prints straight to ${selectedPrinter.name} on ${size.id} (${size.nominal}) paper, with no print dialog.`
              : `In the print dialog pick the Dymo printer, set the paper to ${size.id} (${size.nominal}${across > 1 ? `, ${across}-up` : ""}), margins none, scale 100%, and turn off fit to page.`}
            {" Labels print only the QR code and the name."}
            {paired
              ? ` Each ${page.widthIn}" x ${page.heightIn}" page is one pair: a QR label and a name label.`
              : across > 1
                ? ` Each ${page.widthIn}" x ${page.heightIn}" page prints ${across} labels side by side.`
                : ""}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-4">
          {labels[0] ? (
            <LabelPreview
              label={labels[0]}
              sizeId={sizeId}
              copies={Number(copies)}
              template={companyTemplate}
              companyName={companyTemplate?.companyName}
            />
          ) : null}
          <Field>
            <FieldLabel htmlFor={sizeFieldId}>Label size & printer stock</FieldLabel>
            <OptionSelect
              id={sizeFieldId}
              value={sizeId}
              onValueChange={(value) => {
                if (isExtendedLabelSizeId(value)) setSizeId(value);
              }}
              options={SIZE_OPTIONS}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={printerFieldId}>Printer</FieldLabel>
            {direct.status === "ready" ? (
              <>
                <div className="flex gap-2">
                  <OptionSelect
                    id={printerFieldId}
                    value={choice.printer}
                    onValueChange={(value) => setChoice((current) => ({ ...current, printer: value }))}
                    options={printerOptions}
                    className="min-w-0 flex-1"
                  />
                  <Button type="button" variant="outline" size="icon" aria-label="Refresh printers" onClick={() => findPrinters(true)}>
                    <RefreshCw />
                  </Button>
                </div>
                <FieldDescription>
                  {direct.printers.length === 0
                    ? "DYMO Connect is running but lists no LabelWriter. Connect one, then refresh."
                    : `Remembered for ${size.id} labels on this computer.`}
                </FieldDescription>
              </>
            ) : (
              <>
                <p id={printerFieldId} className="text-sm">
                  {direct.status === "finding" ? "Looking for DYMO Connect…" : "Browser print dialog"}
                </p>
                <FieldDescription>
                  {direct.status === "missing"
                    ? "DYMO Connect was not found on this computer. Install it and keep it running to print without the dialog. Your browser may ask to allow access to apps on this device."
                    : "With DYMO Connect installed, Nidus can pick the LabelWriter and paper for each label size and skip the print dialog."}
                </FieldDescription>
                {direct.status !== "finding" ? (
                  <Button type="button" variant="outline" size="sm" className="self-start" onClick={() => findPrinters(true)}>
                    {direct.status === "missing" ? "Try again" : "Use DYMO Connect"}
                  </Button>
                ) : null}
              </>
            )}
          </Field>
          {selectedPrinter?.isTwinTurbo ? (
            <Field>
              <FieldLabel htmlFor={rollFieldId}>Roll</FieldLabel>
              <OptionSelect
                id={rollFieldId}
                value={choice.roll}
                onValueChange={(value) => {
                  const roll = ROLL_OPTIONS.find((option) => option.value === value)?.value;
                  if (roll) setChoice((current) => ({ ...current, roll }));
                }}
                options={ROLL_OPTIONS}
              />
              <FieldDescription>The Twin Turbo roll loaded with {size.id} labels.</FieldDescription>
            </Field>
          ) : null}
          <Field>
            <FieldLabel htmlFor={copiesFieldId}>{paired ? "Copies of each pair" : "Copies of each label"}</FieldLabel>
            <Input
              id={copiesFieldId}
              type="number"
              inputMode="numeric"
              min={1}
              max={LABEL_COPIES_MAX}
              value={copies}
              onChange={(event) => setCopies(event.target.value)}
            />
            <FieldDescription data-testid="label-page-count">
              Up to {LABEL_COPIES_MAX}.{" "}
              {paired
                ? "Each copy prints one QR label and one name label."
                : across > 1
                  ? `Labels fill the page ${across} at a time.`
                  : "Each label prints on its own page."}{" "}
              Prints {counts.pages} {counts.pages === 1 ? "page" : "pages"}
              {counts.labels !== counts.pages ? ` (${counts.labels} labels)` : ""}.
            </FieldDescription>
          </Field>
        </div>
        <DialogFooter>
          {size.supportsZpl || size.brand === "zebra" ? (
            <Button type="button" variant="outline" onClick={downloadZpl}>
              <Download />
              Download ZPL
            </Button>
          ) : null}
          <Button type="button" onClick={print} disabled={printing || direct.status === "finding"}>
            <PrinterIcon />
            {printing ? "Printing…" : "Print"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
