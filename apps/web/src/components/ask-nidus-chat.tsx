import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  GUS_MAX_HISTORY_TURNS,
  GUS_MAX_MESSAGE_CHARS,
  formatGusMoney,
  humanizeGusStatus,
  readConvexError,
  stripGusMarkdown,
  type GusPlanSummary,
  type GusRecordKind,
  type GusTargetRef,
  type GusTraceStep,
  type Permission,
} from "@itam/shared";
import { Link } from "@tanstack/react-router";
import { useAction, useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import {
  AlertCircle,
  ArrowUp,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  FileEdit,
  FileText,
  FolderKanban,
  HelpCircle,
  ImagePlus,
  KeyRound,
  Laptop,
  Package,
  RotateCcw,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import { GusMarkdown } from "~/components/gus-markdown";
import { ToneBadge } from "~/components/status-badges";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Spinner } from "~/components/ui/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "~/components/ui/tooltip";
import { compressImage, isImageFile, PHOTO_ACCEPT } from "~/lib/image-compress";
import { cn } from "~/lib/utils";

export type AskAnswer = FunctionReturnType<typeof api.ask.ask>;
export type AskStatus = FunctionReturnType<typeof api.askData.status>;

export type GusAttachedPhoto = {
  base64: string;
  contentType: "image/jpeg" | "image/png" | "image/webp";
  previewUrl: string;
  fileName: string;
};

export type ChatMessage =
  | { id: string; role: "user"; text: string; photoPreviewUrl?: string; photoName?: string }
  | { id: string; role: "assistant"; answer: AskAnswer; decisionNote?: string }
  | { id: string; role: "assistant"; error: string };

type AskNidusContextValue = {
  allowed: boolean;
  status: AskStatus | undefined;
  open: boolean;
  setOpen: (open: boolean) => void;
  toggle: () => void;
  messages: ChatMessage[];
  busy: boolean;
  send: (question: string, photo?: GusAttachedPhoto) => Promise<void>;
  recordPlanDecision: (messageId: string, note: string) => void;
  clear: () => void;
};

const AskNidusContext = createContext<AskNidusContextValue | null>(null);

const THINKING_LINES = [
  "Checking your records…",
  "Running lookups in Nidus…",
  "Verifying details and permissions…",
  "Putting the answer together…",
];

function formatCapabilities(items: readonly string[]): string {
  if (items.length === 0) return "your permitted records";
  if (items.length === 1) return items[0]!;
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`;
}

function canUseAsk(permissions: readonly Permission[]) {
  return (
    permissions.includes("assets.read") ||
    permissions.includes("inventory.read") ||
    permissions.includes("projects.read")
  );
}

function summarizeAssistantForHistory(msg: Extract<ChatMessage, { answer: AskAnswer }>): string {
  const parts: string[] = [stripGusMarkdown(msg.answer.reply)];
  if (msg.answer.rows.length > 0) {
    const sample = msg.answer.rows
      .slice(0, 6)
      .map((r) => `${r.kind}:${r.title}(${r.id})`)
      .join(", ");
    parts.push(`[Records referenced: ${sample}]`);
  }
  if (msg.decisionNote) {
    parts.push(`[User decision: ${msg.decisionNote}]`);
  }
  return parts.join(" ").slice(0, GUS_MAX_MESSAGE_CHARS);
}

export function AskNidusProvider({
  permissions,
  userId,
  children,
}: {
  permissions: readonly Permission[];
  userId?: string | null;
  children: ReactNode;
}) {
  const allowed = canUseAsk(permissions);
  const status = useQuery(api.askData.status, allowed ? {} : "skip");
  const askAction = useAction(api.ask.ask);

  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [busy, setBusy] = useState(false);
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const busyRef = useRef(busy);
  busyRef.current = busy;

  const sessionKey = `${userId ?? ""}-${status?.version ?? 0}`;
  const prevKeyRef = useRef(sessionKey);
  useEffect(() => {
    if (prevKeyRef.current !== sessionKey) {
      prevKeyRef.current = sessionKey;
      setMessages([]);
      setBusy(false);
    }
  }, [sessionKey]);

  const lastTriggerRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      const active = typeof document !== "undefined" ? document.activeElement : null;
      lastTriggerRef.current = active instanceof HTMLElement ? active : null;
    } else if (!open && wasOpenRef.current) {
      const trigger = lastTriggerRef.current;
      lastTriggerRef.current = null;
      if (trigger && trigger.isConnected) {
        requestAnimationFrame(() => trigger.focus());
      }
    }
    wasOpenRef.current = open;
  }, [open]);

  // Global keyboard shortcut: Cmd/Ctrl + J toggles GUS popover; Escape closes it.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.key.toLowerCase() === "j" && (event.metaKey || event.ctrlKey) && !event.altKey) {
        event.preventDefault();
        if (status?.enabled) {
          setOpen((v) => !v);
        } else if (!allowed || status !== undefined) {
          toast("GUS isn't enabled for this company", {
            id: "gus-disabled",
            description: "A company admin can turn on GUS in Administration → AI.",
          });
        }
      } else if (event.key === "Escape" && open) {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [allowed, status, open]);

  const send = useCallback(
    async (raw: string, photo?: GusAttachedPhoto) => {
      const question = raw.trim() || (photo ? "Read this photo and help me look it up in Nidus." : "");
      if (!question || busyRef.current || !status?.enabled) return;

      const history: Array<{ role: "user" | "assistant"; text: string }> = [];
      for (const msg of messagesRef.current.slice(-GUS_MAX_HISTORY_TURNS)) {
        if (msg.role === "user") {
          history.push({ role: "user", text: msg.text });
        } else if ("answer" in msg) {
          history.push({ role: "assistant", text: summarizeAssistantForHistory(msg) });
        }
      }

      const userMsg: ChatMessage = {
        id: `u-${Date.now()}-${Math.random()}`,
        role: "user",
        text: question,
        ...(photo ? { photoPreviewUrl: photo.previewUrl, photoName: photo.fileName } : {}),
      };
      setMessages((prev) => [...prev, userMsg]);
      setBusy(true);

      try {
        const answer = await askAction({
          question,
          version: status.version,
          ...(history.length ? { history } : {}),
          ...(photo ? { imageBase64: photo.base64, imageContentType: photo.contentType } : {}),
        });
        setMessages((prev) => [...prev, { id: `a-${Date.now()}-${Math.random()}`, role: "assistant", answer }]);
      } catch (e) {
        const error = readConvexError(e, "I couldn't handle that just now. Try rephrasing or asking again.");
        setMessages((prev) => [...prev, { id: `e-${Date.now()}-${Math.random()}`, role: "assistant", error }]);
      } finally {
        setBusy(false);
      }
    },
    [askAction, status?.enabled, status?.version],
  );

  const recordPlanDecision = useCallback((messageId: string, note: string) => {
    setMessages((prev) =>
      prev.map((msg) => (msg.id === messageId && msg.role === "assistant" && "answer" in msg ? { ...msg, decisionNote: note } : msg)),
    );
  }, []);

  const clear = useCallback(() => {
    setMessages([]);
  }, []);

  const toggle = useCallback(() => {
    setOpen((v) => !v);
  }, []);

  const value = useMemo<AskNidusContextValue>(
    () => ({ allowed, status, open, setOpen, toggle, messages, busy, send, recordPlanDecision, clear }),
    [allowed, status, open, toggle, messages, busy, send, recordPlanDecision, clear],
  );

  return (
    <AskNidusContext.Provider value={value}>
      {children}
      {status?.enabled ? <AskNidusPanel /> : null}
    </AskNidusContext.Provider>
  );
}

export function useAskNidus() {
  return useContext(AskNidusContext);
}

function useIsMac() {
  const [mac, setMac] = useState(false);
  useEffect(() => {
    setMac(typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform));
  }, []);
  return mac;
}

/** Header trigger button for GUS (rendered only when GUS/AI is enabled for the company). */
export function AskNidusTrigger({
  compact = false,
  className,
}: {
  compact?: boolean;
  className?: string;
}) {
  const ctx = useAskNidus();
  const isMac = useIsMac();

  if (!ctx || !ctx.status?.enabled) return null;
  const { open, toggle, messages } = ctx;
  const shortcut = isMac ? "⌘J" : "Ctrl+J";
  const hasActivity = !open && messages.length > 0;

  if (compact) {
    return (
      <Button
        type="button"
        variant={open ? "secondary" : "ghost"}
        size="icon"
        aria-label={open ? "Close GUS" : "Ask GUS"}
        aria-expanded={open}
        onClick={toggle}
        className={cn("relative size-10 shrink-0", className)}
      >
        <Sparkles className="size-4.5" />
        {hasActivity ? (
          <span
            aria-hidden
            className="absolute top-1.5 right-1.5 size-2 rounded-full bg-emerald-500 ring-2 ring-background"
          />
        ) : null}
      </Button>
    );
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={open ? "Close GUS" : "Ask GUS"}
          aria-expanded={open}
          onClick={toggle}
          className={cn(
            "relative inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium shadow-2xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
            open
              ? "border-primary/40 bg-accent text-accent-foreground"
              : "border-border bg-background text-foreground hover:bg-accent hover:text-accent-foreground",
            className,
          )}
        >
          <Sparkles className="size-3.5 text-brand" aria-hidden />
          <span>GUS</span>
          <kbd className="pointer-events-none hidden rounded border bg-muted px-1 font-mono text-[10px] font-medium text-muted-foreground lg:inline-block">
            {shortcut}
          </kbd>
          {hasActivity ? (
            <span
              aria-hidden
              className="absolute -top-0.5 -right-0.5 size-2 rounded-full bg-emerald-500 ring-2 ring-background"
            />
          ) : null}
        </button>
      </TooltipTrigger>
      <TooltipContent>{open ? "Close GUS" : `Ask GUS (${shortcut})`}</TooltipContent>
    </Tooltip>
  );
}

export function NidusAvatar({ size = "sm", className }: { size?: "xs" | "sm" | "md"; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "grid shrink-0 place-items-center bg-brand/12 text-brand ring-1 ring-inset ring-brand/25",
        size === "md" ? "size-8 rounded-xl" : size === "xs" ? "size-5 rounded-md" : "size-7 rounded-lg",
        className,
      )}
    >
      <Sparkles className={size === "md" ? "size-4" : size === "xs" ? "size-3" : "size-3.5"} />
    </span>
  );
}

function AskNidusPanel() {
  const ctx = useAskNidus();
  const [thinkingIdx, setThinkingIdx] = useState(0);
  const [mobileViewport, setMobileViewport] = useState<{ top: number; height: number } | null>(null);

  useEffect(() => {
    if (!ctx?.busy) return;
    setThinkingIdx(Math.floor(Math.random() * THINKING_LINES.length));
    const timer = window.setInterval(() => setThinkingIdx((i) => (i + 1) % THINKING_LINES.length), 2400);
    return () => window.clearInterval(timer);
  }, [ctx?.busy]);

  useEffect(() => {
    if (!ctx?.open || typeof window === "undefined") {
      setMobileViewport(null);
      return;
    }
    const vv = window.visualViewport;
    if (!vv) return;
    const sync = () => {
      if (window.innerWidth >= 768) {
        setMobileViewport(null);
        return;
      }
      const keyboardOpen = window.innerHeight - vv.height > 90;
      if (!keyboardOpen) {
        setMobileViewport(null);
        return;
      }
      const topOffset = Math.max(8, Math.round(vv.offsetTop) + 8);
      const availHeight = Math.max(220, Math.round(vv.height) - 16);
      setMobileViewport({ top: topOffset, height: availHeight });
    };
    sync();
    vv.addEventListener("resize", sync);
    vv.addEventListener("scroll", sync);
    return () => {
      vv.removeEventListener("resize", sync);
      vv.removeEventListener("scroll", sync);
    };
  }, [ctx?.open]);

  if (!ctx || !ctx.status?.enabled || !ctx.open) return null;
  const { setOpen, messages, busy, clear, status, recordPlanDecision } = ctx;

  return (
    <section
      role="dialog"
      aria-label="GUS chat"
      style={mobileViewport ? { top: `${mobileViewport.top}px`, height: `${mobileViewport.height}px` } : undefined}
      className={cn(
        "fixed z-50 flex flex-col overflow-hidden rounded-2xl border border-border/80 bg-background shadow-2xl ring-1 ring-black/5 dark:ring-white/10",
        "top-[calc(var(--desktop-titlebar,0px)+3.5rem)] right-4 h-[min(700px,calc(100dvh-var(--desktop-titlebar,0px)-4.5rem))] w-[min(500px,calc(100vw-2rem))]",
        "max-md:inset-x-3 max-md:top-[calc(3.75rem+env(safe-area-inset-top))] max-md:right-3 max-md:h-[min(76dvh,calc(100dvh-9.75rem-env(safe-area-inset-top)-env(safe-area-inset-bottom)))] max-md:w-auto",
        "animate-in fade-in-0 zoom-in-95 slide-in-from-top-2 duration-150",
      )}
    >
      <header className="flex shrink-0 items-center justify-between gap-2 border-b border-border/70 bg-background/95 px-4 py-3 backdrop-blur">
        <div className="flex min-w-0 items-center gap-2.5">
          <NidusAvatar size="md" />
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <p className="truncate text-sm font-semibold tracking-tight text-foreground">GUS</p>
              <span
                className={cn(
                  "inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[10.5px] font-medium leading-none",
                  status.actionsEnabled
                    ? "border border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                    : "bg-muted text-muted-foreground",
                )}
              >
                {status.actionsEnabled ? "Approval mode" : "Read-only"}
              </span>
            </div>
            <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
              {busy
                ? THINKING_LINES[thinkingIdx]
                : status.actionsEnabled
                  ? "IT sidekick · Edits wait for your approval"
                  : "IT sidekick · Live workspace lookups"}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          {messages.length > 0 ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-8 text-muted-foreground hover:text-foreground"
                  aria-label="New chat"
                  disabled={busy}
                  onClick={clear}
                >
                  <RotateCcw className="size-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>New chat</TooltipContent>
            </Tooltip>
          ) : null}
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-8 text-muted-foreground hover:text-foreground"
                aria-label="Close GUS"
                onClick={() => setOpen(false)}
              >
                <X className="size-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Close (Esc)</TooltipContent>
          </Tooltip>
        </div>
      </header>

      <AskChatThread
        compact
        status={status}
        messages={messages}
        busy={busy}
        thinkingLine={THINKING_LINES[thinkingIdx]!}
        onSend={(q) => void ctx.send(q)}
        onPlanDecision={recordPlanDecision}
        onNavigateRecord={() => {
          if (window.innerWidth < 768) setOpen(false);
        }}
      />

      <AskComposer
        compact
        provider={status.provider}
        actionsEnabled={status.actionsEnabled}
        placeholder={
          messages.length
            ? "Reply or ask a follow-up…"
            : status.actionsEnabled
              ? "Ask a question or draft a change…"
              : (status.examples[0] ?? "Ask GUS anything…")
        }
        busy={busy}
        autoFocus
        onSend={(q, photo) => void ctx.send(q, photo)}
      />
    </section>
  );
}

export function AskChatThread({
  compact = false,
  status,
  messages,
  busy,
  thinkingLine = "Checking your records…",
  onSend,
  onPlanDecision,
  onNavigateRecord,
}: {
  compact?: boolean;
  status: AskStatus;
  messages: readonly ChatMessage[];
  busy: boolean;
  thinkingLine?: string;
  onSend: (question: string) => void;
  onPlanDecision?: (messageId: string, note: string) => void;
  onNavigateRecord?: () => void;
}) {
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages.length, busy]);

  const capabilitiesText = formatCapabilities(status.capabilities);
  const writeText = formatCapabilities(status.writeCapabilities);

  return (
    <div
      aria-live="polite"
      className={cn(
        "flex-1 overflow-y-auto scroll-smooth",
        compact ? "px-4 py-4" : "px-6 py-6",
      )}
    >
      {messages.length === 0 ? (
        <div className="flex h-full flex-col justify-between gap-6 py-2">
          <div className="space-y-2.5 pt-2">
            <NidusAvatar size="md" />
            <div className="space-y-1">
              <h2 className="text-base font-semibold tracking-tight text-foreground">How can I help?</h2>
              <p className="text-[13px] leading-relaxed text-muted-foreground">
                Ask anything about {capabilitiesText}.
                {status.actionsEnabled
                  ? ` I can also ${writeText} — always with a preview for your approval first.`
                  : " I'll show every lookup I run and ask if anything is unclear."}
              </p>
            </div>
          </div>

          {status.examples.length > 0 ? (
            <div className="space-y-2">
              <p className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">Try asking</p>
              <div className="space-y-1.5">
                {status.examples.map((example) => (
                  <button
                    key={example}
                    type="button"
                    disabled={busy}
                    onClick={() => onSend(example)}
                    className="group flex w-full items-center justify-between gap-3 rounded-xl border border-border/70 bg-card/50 px-3.5 py-2.5 text-left text-[13px] text-foreground transition-colors hover:border-brand/40 hover:bg-accent/50 disabled:opacity-50"
                  >
                    <span className="leading-snug">{example}</span>
                    <ChevronRight className="size-3.5 shrink-0 text-muted-foreground/60 transition-transform group-hover:translate-x-0.5 group-hover:text-foreground" />
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      ) : (
        <div className={cn(compact ? "space-y-5" : "space-y-6")}>
          {messages.map((msg, idx) => {
            const isLast = idx === messages.length - 1;
            if (msg.role === "user") {
              return (
                <div key={msg.id} className="flex justify-end">
                  <div className="max-w-[82%] space-y-2 break-words rounded-2xl rounded-br-md border border-border/70 bg-secondary px-3.5 py-2 text-[13.5px] leading-relaxed text-secondary-foreground">
                    {msg.photoPreviewUrl ? (
                      <img
                        src={msg.photoPreviewUrl}
                        alt={msg.photoName ?? "Attached photo"}
                        className="max-h-40 rounded-lg border border-border/60 object-cover"
                      />
                    ) : null}
                    <p>{msg.text}</p>
                  </div>
                </div>
              );
            }

            if ("error" in msg) {
              return (
                <div key={msg.id} className="space-y-2">
                  <div className="flex items-center gap-2">
                    <NidusAvatar size="xs" />
                    <span className="text-xs font-semibold text-foreground">GUS</span>
                  </div>
                  <div className="flex items-start gap-2 rounded-xl border border-destructive/30 bg-destructive/8 px-3 py-2.5 text-[13px] leading-relaxed text-foreground">
                    <AlertCircle className="mt-0.5 size-4 shrink-0 text-destructive" />
                    <p>{msg.error}</p>
                  </div>
                </div>
              );
            }

            const a = msg.answer;
            const initialPlan = parsePlanJson(a.actionPlanJson);
            return (
              <AssistantTurn
                key={msg.id}
                answer={a}
                initialPlan={initialPlan}
                compact={compact}
                showSuggestions={isLast && !busy && a.suggestions.length > 0}
                onSend={onSend}
                onNavigateRecord={onNavigateRecord}
                onDecided={(note) => onPlanDecision?.(msg.id, note)}
              />
            );
          })}

          {busy ? (
            <div role="status" className="flex items-center gap-2.5 py-1">
              <NidusAvatar size="xs" />
              <Spinner className="size-3.5 text-muted-foreground" />
              <span className="text-xs text-muted-foreground">{thinkingLine}</span>
            </div>
          ) : null}
        </div>
      )}

      <div ref={bottomRef} />
    </div>
  );
}

function AssistantTurn({
  answer: a,
  initialPlan,
  compact,
  showSuggestions,
  onSend,
  onNavigateRecord,
  onDecided,
}: {
  answer: AskAnswer;
  initialPlan: GusPlanSummary | null;
  compact: boolean;
  showSuggestions: boolean;
  onSend: (question: string) => void;
  onNavigateRecord?: () => void;
  onDecided: (note: string) => void;
}) {
  const defaultTraceOpen = a.kind === "proposal" || a.steps.some((s) => s.status === "error");
  const [traceOpen, setTraceOpen] = useState(defaultTraceOpen);

  const traceLabel = useMemo(() => {
    const readCount = a.steps.filter((s) => s.kind === "read").length;
    const proposeCount = a.steps.filter((s) => s.kind === "propose").length;
    const parts: string[] = [];
    if (readCount > 0) parts.push(`Checked ${readCount} ${readCount === 1 ? "source" : "sources"}`);
    if (proposeCount > 0) parts.push(`Drafted ${proposeCount} ${proposeCount === 1 ? "change" : "changes"}`);
    if (parts.length === 0 && a.steps.length > 0) {
      parts.push(`${a.steps.length} ${a.steps.length === 1 ? "step" : "steps"}`);
    }
    return parts.join(" · ");
  }, [a.steps]);

  return (
    <div className="space-y-2.5">
      {/* Compact assistant identity + inline collapsible trace */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-1.5">
          <NidusAvatar size="xs" />
          <span className="text-xs font-semibold text-foreground">GUS</span>
        </div>
        {a.steps.length > 0 ? (
          <button
            type="button"
            onClick={() => setTraceOpen((v) => !v)}
            aria-expanded={traceOpen}
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <span>{traceLabel}</span>
            {traceOpen ? <ChevronUp className="size-3" /> : <ChevronDown className="size-3" />}
          </button>
        ) : null}
        {a.kind === "clarify" ? (
          <ToneBadge tone="info" className="h-5 px-2 text-[10.5px]">
            Needs clarification
          </ToneBadge>
        ) : null}
      </div>

      {/* Lightweight left-railed activity timeline when expanded */}
      {traceOpen && a.steps.length > 0 ? (
        <ul className="ml-2.5 space-y-1.5 border-l border-border/80 pl-3 py-0.5">
          {a.steps.map((step) => (
            <TraceStepItem key={step.id} step={step} />
          ))}
        </ul>
      ) : null}

      {/* Main rendered Markdown response */}
      {a.kind === "clarify" ? (
        <div className="space-y-1.5 rounded-xl border border-sky-500/25 bg-sky-500/5 px-3.5 py-2.5">
          {a.clarificationReason ? (
            <p className="text-xs text-muted-foreground">{a.clarificationReason}</p>
          ) : null}
          <GusMarkdown content={a.reply} className="font-medium" />
        </div>
      ) : (
        <GusMarkdown content={a.reply} />
      )}

      {/* Approval-gated proposed action plan */}
      {a.actionPlanId ? (
        <ActionPlanCard
          planId={a.actionPlanId}
          initialPlan={initialPlan}
          onNavigateRecord={onNavigateRecord}
          onDecided={onDecided}
        />
      ) : null}

      {/* Grounded clickable record cards */}
      {a.rows.length > 0 && a.kind !== "proposal" ? (
        <AnswerCard answer={a} compact={compact} onNavigateRecord={onNavigateRecord} />
      ) : null}

      {/* Clarification choices or follow-up suggestions */}
      {showSuggestions ? (
        <div className="flex flex-wrap gap-1.5 pt-0.5">
          {a.suggestions.map((suggestion) => (
            <button
              key={suggestion}
              type="button"
              onClick={() => onSend(suggestion)}
              className={cn(
                "text-left text-xs transition-colors",
                a.kind === "clarify"
                  ? "rounded-lg border border-brand/35 bg-card px-3 py-1.5 font-medium text-foreground shadow-2xs hover:border-brand hover:bg-brand/10"
                  : "rounded-full border border-border/75 bg-card/60 px-3 py-1 text-muted-foreground hover:border-brand/45 hover:text-foreground",
              )}
            >
              {suggestion}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function TraceStepItem({ step }: { step: GusTraceStep }) {
  return (
    <li className="flex items-start gap-2 text-[11.5px]">
      {step.status === "error" ? (
        <AlertCircle className="mt-0.5 size-3.5 shrink-0 text-destructive" />
      ) : step.kind === "propose" ? (
        <FileEdit className="mt-0.5 size-3.5 shrink-0 text-brand" />
      ) : step.kind === "clarify" ? (
        <HelpCircle className="mt-0.5 size-3.5 shrink-0 text-sky-500" />
      ) : (
        <Search className="mt-0.5 size-3.5 shrink-0 text-muted-foreground/80" />
      )}
      <div className="min-w-0 flex-1 leading-snug">
        <span className="font-medium text-foreground/90">{step.label}</span>
        {step.detail ? (
          <span className={cn("ml-1.5", step.status === "error" ? "text-destructive" : "text-muted-foreground")}>
            {step.detail}
          </span>
        ) : null}
      </div>
    </li>
  );
}

function parsePlanJson(raw: string | undefined): GusPlanSummary | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as GusPlanSummary;
  } catch {
    return null;
  }
}

function formatDiffDisplay(field: string, value: string | null): string {
  if (value === null) return "—";
  const f = field.toLowerCase();
  if (f.includes("status") || f.includes("condition") || f === "state") {
    return humanizeGusStatus(value) || value;
  }
  return formatGusMoney(value);
}

function TargetRecordLink({
  target,
  onNavigate,
  className,
  children,
}: {
  target: GusTargetRef;
  onNavigate?: () => void;
  className?: string;
  children?: ReactNode;
}) {
  const linkClass = className ?? "font-medium text-brand underline-offset-4 hover:underline";
  const content = children ?? target.label;
  if (target.kind === "asset") {
    return (
      <Link to="/assets/$assetId" params={{ assetId: target.id }} className={linkClass} onClick={onNavigate}>
        {content}
      </Link>
    );
  }
  if (target.kind === "stock") {
    return (
      <Link to="/inventory/$itemId" params={{ itemId: target.id }} className={linkClass} onClick={onNavigate}>
        {content}
      </Link>
    );
  }
  if (target.kind === "license") {
    return (
      <Link to="/licenses/$licenseId" params={{ licenseId: target.id }} className={linkClass} onClick={onNavigate}>
        {content}
      </Link>
    );
  }
  if (target.kind === "project") {
    return (
      <Link to="/projects/$projectId" params={{ projectId: target.id }} className={linkClass} onClick={onNavigate}>
        {content}
      </Link>
    );
  }
  return (
    <Link to="/contracts/$contractId" params={{ contractId: target.id }} className={linkClass} onClick={onNavigate}>
      {content}
    </Link>
  );
}

function ActionPlanCard({
  planId,
  initialPlan,
  onNavigateRecord,
  onDecided,
}: {
  planId: Id<"gusActionPlans">;
  initialPlan: GusPlanSummary | null;
  onNavigateRecord?: () => void;
  onDecided?: (note: string) => void;
}) {
  const livePlan = useQuery(api.gusTools.getPlan, { planId });
  const approvePlan = useMutation(api.gusTools.approvePlan);
  const cancelPlan = useMutation(api.gusTools.cancelPlan);

  const plan = livePlan ?? initialPlan;
  const [selectedIds, setSelectedIds] = useState<string[]>(() => initialPlan?.actions.map((a) => a.id) ?? []);
  const [submitting, setSubmitting] = useState<"approve" | "cancel" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    if (plan && selectedIds.length === 0 && plan.actions.length > 0 && plan.status === "pending") {
      setSelectedIds(plan.actions.map((a) => a.id));
    }
  }, [plan, selectedIds.length]);

  if (!plan) return null;

  const isPending = plan.status === "pending";
  const multiAction = plan.actions.length > 1;
  const selectedSet = new Set(selectedIds);

  function toggleAction(id: string, checked: boolean) {
    setSelectedIds((prev) => (checked ? (prev.includes(id) ? prev : [...prev, id]) : prev.filter((x) => x !== id)));
  }

  async function handleApprove() {
    if (!plan) return;
    setSubmitting("approve");
    setActionError(null);
    try {
      const res = await approvePlan({
        planId,
        ...(multiAction ? { selectedActionIds: selectedIds } : {}),
      });
      const appliedCount = res.plan.results.filter((r) => r.status === "applied").length;
      toast.success(`Applied ${appliedCount} ${appliedCount === 1 ? "change" : "changes"}.`);
      onDecided?.(`Approved and applied ${appliedCount} change(s): ${res.plan.results.map((r) => r.message).join("; ")}`);
    } catch (caught) {
      const message = readConvexError(caught, "Could not apply the approved changes. Nothing was saved.");
      setActionError(message);
      toast.error(message);
    } finally {
      setSubmitting(null);
    }
  }

  async function handleCancel() {
    setSubmitting("cancel");
    setActionError(null);
    try {
      await cancelPlan({ planId });
      toast("Proposed changes cancelled.");
      onDecided?.("Cancelled proposed changes (nothing applied).");
    } catch (caught) {
      const message = readConvexError(caught, "Could not cancel the proposal.");
      setActionError(message);
    } finally {
      setSubmitting(null);
    }
  }

  return (
    <div className="overflow-hidden rounded-xl border border-border/80 bg-card text-xs shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-muted/35 px-3.5 py-2.5">
        <span className="font-semibold text-foreground">
          {multiAction ? `Proposed changes (${plan.actions.length})` : "Proposed change"}
        </span>
        {plan.status === "pending" ? (
          <ToneBadge tone="warn">Awaiting approval</ToneBadge>
        ) : plan.status === "applied" ? (
          <ToneBadge tone="good">Applied</ToneBadge>
        ) : plan.status === "cancelled" ? (
          <ToneBadge tone="muted">Cancelled</ToneBadge>
        ) : (
          <ToneBadge tone="muted">Expired</ToneBadge>
        )}
      </div>

      {plan.status === "applied" && plan.results.length > 0 ? (
        <ul className="divide-y divide-border/60">
          {plan.results.map((outcome) => (
            <li key={outcome.actionId} className="flex items-start gap-2.5 px-3.5 py-2.5">
              <CheckCircle2
                className={cn(
                  "mt-0.5 size-4 shrink-0",
                  outcome.status === "applied" ? "text-emerald-600 dark:text-emerald-400" : "text-muted-foreground",
                )}
              />
              <div className="min-w-0 flex-1 space-y-0.5">
                <p className="font-medium text-foreground">{outcome.message}</p>
                {outcome.record ? (
                  <div>
                    <TargetRecordLink target={outcome.record} onNavigate={onNavigateRecord} />
                  </div>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <ul className="divide-y divide-border/60">
          {plan.actions.map((action, index) => {
            const checked = !multiAction || selectedSet.has(action.id);
            return (
              <li
                key={action.id}
                className={cn(
                  "space-y-2.5 px-3.5 py-3",
                  !checked && isPending ? "opacity-55" : "",
                )}
              >
                <div className="flex items-start gap-2.5">
                  {isPending && multiAction ? (
                    <Checkbox
                      aria-label={`Include step ${index + 1}: ${action.title}`}
                      checked={checked}
                      disabled={submitting !== null}
                      onCheckedChange={(v) => toggleAction(action.id, v === true)}
                      className="mt-0.5"
                    />
                  ) : null}
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <p className="font-semibold text-foreground">
                      {multiAction ? `${index + 1}. ` : ""}
                      {action.title}
                    </p>
                    <p className="text-[11.5px] leading-relaxed text-muted-foreground">{action.summary}</p>
                    {action.target ? (
                      <div className="pt-0.5 text-[11.5px]">
                        <span className="text-muted-foreground">Record: </span>
                        <TargetRecordLink target={action.target} onNavigate={onNavigateRecord} />
                      </div>
                    ) : null}
                  </div>
                </div>

                {action.changes.length > 0 ? (
                  <div className="overflow-x-auto rounded-lg border border-border/70 bg-background/70">
                    <table className="w-full text-[11.5px]">
                      <thead>
                        <tr className="border-b border-border/60 bg-muted/35 text-left text-[11px] text-muted-foreground">
                          <th className="px-2.5 py-1.5 font-medium">Field</th>
                          <th className="px-2.5 py-1.5 font-medium">Before</th>
                          <th className="px-2.5 py-1.5 font-medium">After</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border/50">
                        {action.changes.map((diff) => (
                          <tr key={diff.field}>
                            <td className="px-2.5 py-1.5 font-medium text-foreground">{diff.field}</td>
                            <td className="px-2.5 py-1.5 text-muted-foreground">
                              {formatDiffDisplay(diff.field, diff.before)}
                            </td>
                            <td className="px-2.5 py-1.5 font-medium text-emerald-700 dark:text-emerald-400">
                              {formatDiffDisplay(diff.field, diff.after)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : null}

                {action.warnings.length > 0 ? (
                  <div className="space-y-0.5 text-[11.5px] text-amber-700 dark:text-amber-400">
                    {action.warnings.map((w, i) => (
                      <p key={i}>Note: {w}</p>
                    ))}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}

      {actionError ? (
        <div className="border-t border-destructive/30 bg-destructive/8 px-3.5 py-2 text-[11.5px] text-destructive">
          {actionError}
        </div>
      ) : null}

      {isPending ? (
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border/60 bg-muted/25 px-3.5 py-2.5">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7.5 text-xs"
            disabled={submitting !== null}
            onClick={() => void handleCancel()}
          >
            {submitting === "cancel" ? <Spinner className="size-3" /> : null}
            Cancel
          </Button>
          <Button
            type="button"
            size="sm"
            className="h-7.5 text-xs"
            disabled={submitting !== null || (multiAction && selectedIds.length === 0)}
            onClick={() => void handleApprove()}
          >
            {submitting === "approve" ? <Spinner className="size-3" /> : <Check className="size-3.5" />}
            {submitting === "approve"
              ? "Applying…"
              : multiAction
                ? `Approve & apply (${selectedIds.length})`
                : "Approve & apply"}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function RecordKindIcon({ kind }: { kind: GusRecordKind }) {
  const cls = "size-4";
  switch (kind) {
    case "asset":
      return <Laptop className={cls} />;
    case "stock":
      return <Package className={cls} />;
    case "license":
      return <KeyRound className={cls} />;
    case "project":
      return <FolderKanban className={cls} />;
    case "contract":
      return <FileText className={cls} />;
  }
}

function formatRecordHeading(count: number, heading: string): string {
  const base = heading.trim().toLowerCase();
  if (!base) return `${count.toLocaleString()} ${count === 1 ? "record" : "records"}`;
  const normalized = count === 1 && base.endsWith("s") ? base.slice(0, -1) : base;
  return `${count.toLocaleString()} ${normalized}`;
}

function AnswerCard({
  answer: a,
  compact,
  onNavigateRecord,
}: {
  answer: AskAnswer;
  compact: boolean;
  onNavigateRecord?: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const compactLimit = 5;
  const visibleRows = compact && !expanded ? a.rows.slice(0, compactLimit) : a.rows;

  return (
    <div className="space-y-1.5 pt-0.5">
      <p className="text-[11px] font-medium text-muted-foreground">
        {formatRecordHeading(a.count || a.rows.length, a.heading)}
      </p>

      <div className="overflow-hidden rounded-xl border border-border/75 bg-card/75">
        <ul className="divide-y divide-border/60">
          {visibleRows.map((row, i) => {
            const costDisplay = formatGusMoney(row.cost);
            return (
              <li key={row.id + i}>
                <TargetRecordLink
                  target={{ kind: row.kind, id: row.id, label: row.title }}
                  onNavigate={onNavigateRecord}
                  className="group flex items-center gap-2.5 px-3 py-2.5 transition-colors hover:bg-accent/50"
                >
                  <span
                    aria-hidden
                    className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted/75 text-muted-foreground transition-colors group-hover:text-foreground"
                  >
                    <RecordKindIcon kind={row.kind} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[12.5px] font-medium text-foreground transition-colors group-hover:text-brand">
                      {row.title}
                    </p>
                    {row.detail ? (
                      <p className="truncate text-[11.5px] text-muted-foreground">{row.detail}</p>
                    ) : null}
                  </div>
                  {costDisplay || row.date ? (
                    <div className="shrink-0 text-right leading-snug">
                      {costDisplay ? (
                        <p className="text-[12px] font-medium text-foreground tabular-nums">{costDisplay}</p>
                      ) : null}
                      {row.date ? (
                        <p className="text-[11px] text-muted-foreground tabular-nums">{row.date}</p>
                      ) : null}
                    </div>
                  ) : null}
                  <ChevronRight className="size-3.5 shrink-0 text-muted-foreground/50 transition-transform group-hover:translate-x-0.5 group-hover:text-foreground" />
                </TargetRecordLink>
              </li>
            );
          })}
        </ul>
        {a.rows.length > compactLimit ? (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="flex w-full items-center justify-center gap-1 border-t border-border/60 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
          >
            {expanded ? (
              <>
                Show fewer <ChevronUp className="size-3.5" />
              </>
            ) : (
              <>
                Show all {a.rows.length} records <ChevronDown className="size-3.5" />
              </>
            )}
          </button>
        ) : null}
      </div>
    </div>
  );
}

async function blobToGusPhoto(file: File): Promise<GusAttachedPhoto> {
  if (!isImageFile(file)) {
    throw new Error("Please select an image file (JPEG, PNG, WebP, or HEIC).");
  }
  const compressed = await compressImage(file, "photo");
  const rawType = (compressed.type || file.type || "image/jpeg").toLowerCase();
  const contentType: "image/jpeg" | "image/png" | "image/webp" =
    rawType === "image/png" ? "image/png" : rawType === "image/webp" ? "image/webp" : "image/jpeg";
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(new Error("Could not read that photo."));
    reader.readAsDataURL(compressed);
  });
  const commaIdx = dataUrl.indexOf(",");
  const base64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
  if (base64.length > 5_400_000) {
    throw new Error("Photo is too large after compression. Try a smaller image.");
  }
  return {
    base64,
    contentType,
    previewUrl: dataUrl,
    fileName: file.name || "photo.jpg",
  };
}

export function AskComposer({
  compact = false,
  provider,
  actionsEnabled = false,
  placeholder,
  busy,
  autoFocus = false,
  onSend,
}: {
  compact?: boolean;
  provider: string;
  actionsEnabled?: boolean;
  placeholder: string;
  busy: boolean;
  autoFocus?: boolean;
  onSend: (question: string, photo?: GusAttachedPhoto) => void;
}) {
  const [text, setText] = useState("");
  const [photo, setPhoto] = useState<GusAttachedPhoto | null>(null);
  const [readingPhoto, setReadingPhoto] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (autoFocus) inputRef.current?.focus();
  }, [autoFocus]);

  function handleSubmit() {
    const q = text.trim();
    if ((!q && !photo) || busy || readingPhoto) return;
    const attached = photo ?? undefined;
    setText("");
    setPhoto(null);
    if (inputRef.current) inputRef.current.style.height = "auto";
    onSend(q || "Read this photo and help me look it up in Nidus.", attached);
  }

  async function onPickFile(file: File | undefined) {
    if (!file) return;
    setReadingPhoto(true);
    try {
      const prepared = await blobToGusPhoto(file);
      setPhoto(prepared);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not attach photo.");
    } finally {
      setReadingPhoto(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  return (
    <form
      className={cn("shrink-0 border-t border-border/70 bg-background/95", compact ? "px-3.5 py-3" : "px-5 py-4")}
      onSubmit={(e) => {
        e.preventDefault();
        handleSubmit();
      }}
    >
      <input
        ref={fileRef}
        type="file"
        accept={PHOTO_ACCEPT}
        className="hidden"
        onChange={(e) => void onPickFile(e.target.files?.[0])}
      />
      {photo ? (
        <div className="mb-2 flex items-center gap-2 rounded-xl border border-border/70 bg-muted/40 px-2.5 py-1.5">
          <img
            src={photo.previewUrl}
            alt={photo.fileName}
            className="size-9 rounded-md object-cover border border-border/60"
          />
          <span className="min-w-0 flex-1 truncate text-xs text-foreground">{photo.fileName}</span>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-6 text-muted-foreground hover:text-foreground"
            aria-label="Remove photo"
            onClick={() => setPhoto(null)}
          >
            <X className="size-3.5" />
          </Button>
        </div>
      ) : null}
      <div className="flex items-end gap-1.5 rounded-2xl border border-border/80 bg-card/70 py-1.5 pr-1.5 pl-2 shadow-2xs transition-shadow focus-within:border-brand/60 focus-within:ring-2 focus-within:ring-brand/15">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-8 shrink-0 rounded-full text-muted-foreground hover:text-foreground"
              aria-label="Attach equipment or label photo"
              disabled={busy || readingPhoto}
              onClick={() => fileRef.current?.click()}
            >
              {readingPhoto ? <Spinner className="size-3.5" /> : <ImagePlus className="size-4" />}
            </Button>
          </TooltipTrigger>
          <TooltipContent>Attach photo (label, damaged device, sticker)</TooltipContent>
        </Tooltip>
        <textarea
          ref={inputRef}
          aria-label="Message GUS"
          className="block max-h-28 min-h-8 flex-1 resize-none bg-transparent py-1 text-[13.5px] leading-6 outline-none placeholder:text-muted-foreground"
          placeholder={placeholder}
          rows={1}
          maxLength={GUS_MAX_MESSAGE_CHARS}
          disabled={busy}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            e.target.style.height = "auto";
            e.target.style.height = `${Math.min(e.target.scrollHeight, 112)}px`;
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              handleSubmit();
            }
          }}
        />
        <Button
          type="submit"
          size="icon"
          className="size-8 shrink-0 rounded-full"
          aria-label="Send message"
          disabled={busy || readingPhoto || (!text.trim() && !photo)}
        >
          {busy ? <Spinner className="size-3.5" /> : <ArrowUp className="size-4" />}
        </Button>
      </div>
      <p className="mt-1.5 px-1 text-[11px] text-muted-foreground/85">
        {actionsEnabled
          ? `${provider} · Every edit requires your approval · Photos supported`
          : `${provider} · Read-only · Photos supported`}
      </p>
    </form>
  );
}
