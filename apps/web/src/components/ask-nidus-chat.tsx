import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  GUS_MAX_HISTORY_TURNS,
  GUS_MAX_MESSAGE_CHARS,
  readConvexError,
  type GusPlanSummary,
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
  ChevronUp,
  FileEdit,
  HelpCircle,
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
import { ToneBadge } from "~/components/status-badges";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Spinner } from "~/components/ui/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";

export type AskAnswer = FunctionReturnType<typeof api.ask.ask>;
export type AskStatus = FunctionReturnType<typeof api.askData.status>;

export type ChatMessage =
  | { id: string; role: "user"; text: string }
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
  send: (question: string) => Promise<void>;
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
  const parts: string[] = [msg.answer.reply];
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

  // Global keyboard shortcut: Cmd/Ctrl + J toggles GUS popover; Escape closes it.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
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
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [allowed, status, open]);

  const send = useCallback(
    async (raw: string) => {
      const question = raw.trim();
      if (!question || busyRef.current || !status?.enabled) return;

      const history: Array<{ role: "user" | "assistant"; text: string }> = [];
      for (const msg of messagesRef.current.slice(-GUS_MAX_HISTORY_TURNS)) {
        if (msg.role === "user") {
          history.push({ role: "user", text: msg.text });
        } else if ("answer" in msg) {
          history.push({ role: "assistant", text: summarizeAssistantForHistory(msg) });
        }
      }

      const userMsg: ChatMessage = { id: `u-${Date.now()}-${Math.random()}`, role: "user", text: question };
      setMessages((prev) => [...prev, userMsg]);
      setBusy(true);

      try {
        const answer = await askAction({
          question,
          version: status.version,
          ...(history.length ? { history } : {}),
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

export function NidusAvatar({ size = "sm", className }: { size?: "sm" | "md"; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "grid shrink-0 place-items-center rounded-full bg-primary text-primary-foreground shadow-xs",
        size === "md" ? "size-8" : "size-7",
        className,
      )}
    >
      <Sparkles className={size === "md" ? "size-4" : "size-3.5"} />
    </span>
  );
}

function AskNidusPanel() {
  const ctx = useAskNidus();
  const [thinkingIdx, setThinkingIdx] = useState(0);

  useEffect(() => {
    if (!ctx?.busy) return;
    setThinkingIdx(Math.floor(Math.random() * THINKING_LINES.length));
    const timer = window.setInterval(() => setThinkingIdx((i) => (i + 1) % THINKING_LINES.length), 2400);
    return () => window.clearInterval(timer);
  }, [ctx?.busy]);

  if (!ctx || !ctx.status?.enabled || !ctx.open) return null;
  const { setOpen, messages, busy, clear, status, recordPlanDecision } = ctx;

  return (
    <section
      role="dialog"
      aria-label="GUS chat"
      className={cn(
        "fixed z-50 flex flex-col overflow-hidden rounded-2xl border bg-background shadow-2xl ring-1 ring-black/5 dark:ring-white/10",
        "top-[calc(var(--desktop-titlebar,0px)+3.5rem)] right-4 h-[min(680px,calc(100dvh-var(--desktop-titlebar,0px)-4.5rem))] w-[min(470px,calc(100vw-2rem))]",
        "max-md:inset-x-3 max-md:top-[calc(3.75rem+env(safe-area-inset-top))] max-md:right-3 max-md:h-[min(74dvh,calc(100dvh-9.75rem-env(safe-area-inset-top)-env(safe-area-inset-bottom)))] max-md:w-auto",
        "animate-in fade-in-0 zoom-in-95 slide-in-from-top-2 duration-150",
      )}
    >
      <header className="flex shrink-0 items-center justify-between gap-2 border-b bg-card/80 px-3.5 py-2.5 backdrop-blur">
        <div className="flex min-w-0 items-center gap-2.5">
          <NidusAvatar size="md" />
          <div className="min-w-0 leading-tight">
            <p className="truncate text-sm font-semibold">GUS</p>
            <p className="truncate text-[11px] text-muted-foreground">
              {busy
                ? THINKING_LINES[thinkingIdx]
                : status.actionsEnabled
                  ? "IT sidekick · Actions require approval"
                  : "IT sidekick · Read-only"}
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
                  className="size-8"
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
                className="size-8"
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
              ? "Ask a question or ask GUS to draft a change…"
              : (status.examples[0] ?? "Ask GUS anything…")
        }
        busy={busy}
        autoFocus
        onSend={(q) => void ctx.send(q)}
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
        compact ? "space-y-3.5 px-3.5 py-3.5" : "space-y-5 px-5 py-5",
      )}
    >
      {/* GUS greeting bubble */}
      <div className="flex items-start gap-2.5">
        <NidusAvatar />
        <div className="min-w-0 max-w-[90%] space-y-2.5">
          <div className="rounded-2xl rounded-tl-sm border bg-card px-3.5 py-2.5 text-sm leading-relaxed shadow-2xs space-y-1.5">
            <p>
              Hey! I&apos;m <span className="font-semibold">GUS</span>. Ask me anything about {capabilitiesText}.
            </p>
            {status.actionsEnabled ? (
              <p className="text-xs text-muted-foreground">
                I can also help {writeText}. I&apos;ll show what I checked, ask if anything is unclear, and always show a preview for your approval before changing anything.
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">
                I&apos;ll show every lookup I run and ask if anything is unclear.
              </p>
            )}
          </div>
          {messages.length === 0 && status.examples.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {status.examples.map((example) => (
                <button
                  key={example}
                  type="button"
                  disabled={busy}
                  onClick={() => onSend(example)}
                  className="rounded-full border bg-background px-3 py-1.5 text-left text-xs text-foreground transition-colors hover:border-brand hover:bg-muted disabled:opacity-50"
                >
                  {example}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      </div>

      {messages.map((msg, idx) => {
        const isLast = idx === messages.length - 1;
        if (msg.role === "user") {
          return (
            <div key={msg.id} className="flex justify-end">
              <div className="max-w-[84%] break-words rounded-2xl rounded-br-sm bg-primary px-3.5 py-2 text-sm leading-relaxed text-primary-foreground shadow-2xs">
                {msg.text}
              </div>
            </div>
          );
        }

        if ("error" in msg) {
          return (
            <div key={msg.id} className="flex items-start gap-2.5">
              <NidusAvatar />
              <div className="min-w-0 max-w-[90%] rounded-2xl rounded-tl-sm border border-destructive/30 bg-destructive/5 px-3.5 py-2.5 text-sm leading-relaxed text-foreground">
                <p>{msg.error}</p>
              </div>
            </div>
          );
        }

        const a = msg.answer;
        const initialPlan = parsePlanJson(a.actionPlanJson);
        return (
          <div key={msg.id} className="flex items-start gap-2.5">
            <NidusAvatar />
            <div className="min-w-0 flex-1 max-w-[92%] space-y-2.5">
              <div className="space-y-2.5 rounded-2xl rounded-tl-sm border bg-card px-3.5 py-2.5 text-sm shadow-2xs">
                {a.steps.length > 0 ? (
                  <TraceSteps
                    steps={a.steps}
                    defaultOpen={a.kind === "proposal" || a.steps.some((s) => s.status === "error")}
                  />
                ) : null}

                {a.kind === "clarify" ? (
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-1.5">
                      <ToneBadge tone="info">Needs clarification</ToneBadge>
                    </div>
                    {a.clarificationReason ? (
                      <p className="text-xs text-muted-foreground">{a.clarificationReason}</p>
                    ) : null}
                    <p className="whitespace-pre-line leading-relaxed font-medium">{a.reply}</p>
                  </div>
                ) : (
                  <p className="whitespace-pre-line leading-relaxed">{a.reply}</p>
                )}

                {a.actionPlanId ? (
                  <ActionPlanCard
                    planId={a.actionPlanId}
                    initialPlan={initialPlan}
                    onNavigateRecord={onNavigateRecord}
                    onDecided={(note) => onPlanDecision?.(msg.id, note)}
                  />
                ) : null}

                {a.rows.length > 0 && a.kind !== "proposal" ? (
                  <AnswerCard answer={a} compact={compact} onNavigateRecord={onNavigateRecord} />
                ) : null}
              </div>

              {isLast && !busy && a.suggestions.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {a.suggestions.map((suggestion) => (
                    <button
                      key={suggestion}
                      type="button"
                      onClick={() => onSend(suggestion)}
                      className={cn(
                        "rounded-full border px-3 py-1.5 text-left text-xs transition-colors hover:border-brand hover:bg-muted",
                        a.kind === "clarify"
                          ? "border-brand/40 bg-background font-medium text-foreground"
                          : "bg-background text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {suggestion}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          </div>
        );
      })}

      {busy ? (
        <div role="status" className="flex items-start gap-2.5">
          <NidusAvatar />
          <div className="flex items-center gap-2 rounded-2xl rounded-tl-sm border bg-card px-3.5 py-2.5 text-sm text-muted-foreground shadow-2xs">
            <Spinner className="size-3.5" />
            <span>{thinkingLine}</span>
          </div>
        </div>
      ) : null}

      <div ref={bottomRef} />
    </div>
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

function TraceSteps({ steps, defaultOpen }: { steps: readonly GusTraceStep[]; defaultOpen: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const readCount = steps.filter((s) => s.kind === "read").length;
  const proposeCount = steps.filter((s) => s.kind === "propose").length;
  const summaryParts: string[] = [];
  if (readCount > 0) summaryParts.push(`Checked ${readCount} ${readCount === 1 ? "source" : "sources"}`);
  if (proposeCount > 0) summaryParts.push(`Drafted ${proposeCount} ${proposeCount === 1 ? "change" : "changes"}`);
  if (summaryParts.length === 0) summaryParts.push(`${steps.length} ${steps.length === 1 ? "step" : "steps"}`);

  return (
    <div className="rounded-lg border bg-muted/40 text-xs">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-[11px] font-medium text-muted-foreground hover:text-foreground"
      >
        <span className="truncate">{summaryParts.join(" · ")}</span>
        <span className="inline-flex shrink-0 items-center gap-0.5">
          <span>{open ? "Hide" : "Show"}</span>
          {open ? <ChevronUp className="size-3" /> : <ChevronDown className="size-3" />}
        </span>
      </button>
      {open ? (
        <ul className="divide-y border-t px-2.5 py-1">
          {steps.map((step) => (
            <li key={step.id} className="flex items-start gap-2 py-1.5 text-[11px]">
              {step.status === "error" ? (
                <AlertCircle className="mt-0.5 size-3.5 shrink-0 text-destructive" />
              ) : step.kind === "propose" ? (
                <FileEdit className="mt-0.5 size-3.5 shrink-0 text-brand" />
              ) : step.kind === "clarify" ? (
                <HelpCircle className="mt-0.5 size-3.5 shrink-0 text-brand" />
              ) : (
                <Search className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
              )}
              <div className="min-w-0 flex-1">
                <p className="font-medium text-foreground">{step.label}</p>
                {step.detail ? (
                  <p className={cn("truncate text-[11px]", step.status === "error" ? "text-destructive" : "text-muted-foreground")}>
                    {step.detail}
                  </p>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function TargetRecordLink({
  target,
  onNavigate,
}: {
  target: GusTargetRef;
  onNavigate?: () => void;
}) {
  const className = "font-medium text-brand underline-offset-4 hover:underline";
  if (target.kind === "asset") {
    return (
      <Link to="/assets/$assetId" params={{ assetId: target.id }} className={className} onClick={onNavigate}>
        {target.label}
      </Link>
    );
  }
  if (target.kind === "stock") {
    return (
      <Link to="/inventory/$itemId" params={{ itemId: target.id }} className={className} onClick={onNavigate}>
        {target.label}
      </Link>
    );
  }
  if (target.kind === "license") {
    return (
      <Link to="/licenses/$licenseId" params={{ licenseId: target.id }} className={className} onClick={onNavigate}>
        {target.label}
      </Link>
    );
  }
  if (target.kind === "project") {
    return (
      <Link to="/projects/$projectId" params={{ projectId: target.id }} className={className} onClick={onNavigate}>
        {target.label}
      </Link>
    );
  }
  return (
    <Link to="/contracts/$contractId" params={{ contractId: target.id }} className={className} onClick={onNavigate}>
      {target.label}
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
    <div className="space-y-2.5 rounded-xl border bg-background p-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-semibold text-foreground">Proposed changes</span>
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
        <ul className="divide-y rounded-lg border bg-card">
          {plan.results.map((outcome) => (
            <li key={outcome.actionId} className="flex items-start gap-2 px-2.5 py-2">
              <CheckCircle2
                className={cn(
                  "mt-0.5 size-3.5 shrink-0",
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
        <ul className="space-y-2">
          {plan.actions.map((action, index) => {
            const checked = !multiAction || selectedSet.has(action.id);
            return (
              <li
                key={action.id}
                className={cn(
                  "space-y-2 rounded-lg border bg-card p-2.5",
                  !checked && isPending ? "opacity-60" : "",
                )}
              >
                <div className="flex items-start gap-2">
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
                    <p className="text-[11px] text-muted-foreground">{action.summary}</p>
                    {action.target ? (
                      <div className="pt-0.5 text-[11px]">
                        <span className="text-muted-foreground">Target: </span>
                        <TargetRecordLink target={action.target} onNavigate={onNavigateRecord} />
                      </div>
                    ) : null}
                  </div>
                </div>

                {action.changes.length > 0 ? (
                  <div className="overflow-x-auto rounded border bg-background">
                    <table className="w-full text-[11px]">
                      <thead>
                        <tr className="border-b bg-muted/40 text-left text-muted-foreground">
                          <th className="px-2 py-1 font-medium">Field</th>
                          <th className="px-2 py-1 font-medium">Before</th>
                          <th className="px-2 py-1 font-medium">After</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y">
                        {action.changes.map((diff) => (
                          <tr key={diff.field}>
                            <td className="px-2 py-1 font-medium text-foreground">{diff.field}</td>
                            <td className="px-2 py-1 text-muted-foreground">{diff.before ?? "—"}</td>
                            <td className="px-2 py-1 font-medium text-foreground">{diff.after ?? "—"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : null}

                {action.warnings.length > 0 ? (
                  <div className="space-y-0.5 text-[11px] text-amber-700 dark:text-amber-400">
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
        <div className="rounded-md border border-destructive/30 bg-destructive/5 px-2.5 py-2 text-[11px] text-destructive">
          {actionError}
        </div>
      ) : null}

      {isPending ? (
        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 text-xs"
            disabled={submitting !== null}
            onClick={() => void handleCancel()}
          >
            {submitting === "cancel" ? <Spinner className="size-3" /> : null}
            Cancel
          </Button>
          <Button
            type="button"
            size="sm"
            className="h-7 text-xs"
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

function RecordLink({
  row,
  onNavigate,
}: {
  row: AskAnswer["rows"][number];
  onNavigate?: () => void;
}) {
  return <TargetRecordLink target={{ kind: row.kind, id: row.id, label: row.title }} onNavigate={onNavigate} />;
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
    <div className="space-y-2 border-t pt-2.5">
      {a.heading ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1 rounded-md bg-muted px-2 py-0.5 text-xs font-medium tabular-nums">
            <span>{a.count.toLocaleString()}</span>
            <span className="text-muted-foreground">{a.heading}</span>
          </span>
        </div>
      ) : null}

      <div className="space-y-1">
        <ul className="divide-y rounded-lg border bg-background">
          {visibleRows.map((row, i) => (
            <li key={row.id + i} className="flex items-start justify-between gap-2 px-2.5 py-2 text-xs">
              <div className="min-w-0">
                <div className="truncate">
                  <RecordLink row={row} onNavigate={onNavigateRecord} />
                </div>
                {row.detail ? <p className="truncate text-[11px] text-muted-foreground">{row.detail}</p> : null}
              </div>
              <div className="shrink-0 text-right text-[11px] text-muted-foreground">
                {row.cost ? <p className="font-medium text-foreground tabular-nums">{row.cost}</p> : null}
                {row.date ? <p className="tabular-nums">{row.date}</p> : null}
              </div>
            </li>
          ))}
        </ul>
        {a.rows.length > compactLimit ? (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="flex w-full items-center justify-center gap-1 rounded-md py-1 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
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
  onSend: (question: string) => void;
}) {
  const [text, setText] = useState("");
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (autoFocus) inputRef.current?.focus();
  }, [autoFocus]);

  function handleSubmit() {
    const q = text.trim();
    if (!q || busy) return;
    setText("");
    if (inputRef.current) inputRef.current.style.height = "auto";
    onSend(q);
  }

  return (
    <form
      className={cn("shrink-0 border-t bg-card/60", compact ? "p-2.5" : "p-3.5")}
      onSubmit={(e) => {
        e.preventDefault();
        handleSubmit();
      }}
    >
      <div className="flex items-end gap-2 rounded-xl border bg-background px-3 py-2 focus-within:border-brand focus-within:ring-1 focus-within:ring-brand">
        <textarea
          ref={inputRef}
          aria-label="Message GUS"
          className="max-h-28 min-h-6 flex-1 resize-none bg-transparent text-sm leading-6 outline-none placeholder:text-muted-foreground"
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
          disabled={busy || !text.trim()}
        >
          {busy ? <Spinner className="size-3.5" /> : <ArrowUp className="size-4" />}
        </Button>
      </div>
      <p className="mt-1.5 px-1 text-[11px] text-muted-foreground">
        {actionsEnabled
          ? `${provider} sees your chat & lookups · Every edit requires approval`
          : `${provider} sees your chat & lookups · Read-only`}
      </p>
    </form>
  );
}
