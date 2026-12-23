import { api } from "@itam/convex/api";
import { readConvexError, type Permission } from "@itam/shared";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { useAction, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import {
  ArrowUp,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Maximize2,
  RotateCcw,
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
import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { Tooltip, TooltipContent, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";

export type AskAnswer = FunctionReturnType<typeof api.ask.ask>;
export type AskStatus = FunctionReturnType<typeof api.askData.status>;

export type ChatMessage =
  | { id: string; role: "user"; text: string }
  | { id: string; role: "assistant"; answer: AskAnswer }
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
  clear: () => void;
};

const AskNidusContext = createContext<AskNidusContextValue | null>(null);

const THINKING_LINES = [
  "Digging through your records…",
  "Checking the shelves…",
  "Tallying every match…",
  "Scanning permitted inventory…",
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
  const pathname = useRouterState({ select: (state) => state.location.pathname });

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

  // Close the floating popover automatically when navigating to the full /ask page.
  useEffect(() => {
    if (pathname === "/ask") setOpen(false);
  }, [pathname]);

  // Global keyboard shortcut: Cmd/Ctrl + J toggles Ask Nidus popover; Escape closes it.
  useEffect(() => {
    if (!status?.enabled) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() === "j" && (event.metaKey || event.ctrlKey) && !event.altKey) {
        if (pathname === "/ask") return;
        event.preventDefault();
        setOpen((v) => !v);
      } else if (event.key === "Escape" && open) {
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [status?.enabled, pathname, open]);

  const send = useCallback(
    async (raw: string) => {
      const question = raw.trim();
      if (!question || busyRef.current || !status?.enabled) return;

      // Build sanitized multi-turn history (user questions + structured plans only — zero DB records).
      const history: Array<{ question: string; plan: string }> = [];
      const current = messagesRef.current;
      for (let i = 0; i < current.length - 1; i++) {
        const u = current[i];
        const a = current[i + 1];
        if (u?.role === "user" && a?.role === "assistant" && "answer" in a && a.answer.plan) {
          history.push({ question: u.text, plan: a.answer.plan });
        }
      }

      const userMsg: ChatMessage = { id: `u-${Date.now()}-${Math.random()}`, role: "user", text: question };
      setMessages((prev) => [...prev, userMsg]);
      setBusy(true);

      try {
        const answer = await askAction({
          question,
          version: status.version,
          ...(history.length ? { history: history.slice(-6) } : {}),
        });
        setMessages((prev) => [...prev, { id: `a-${Date.now()}-${Math.random()}`, role: "assistant", answer }]);
      } catch (e) {
        const error = readConvexError(e, "I couldn't answer that just now. Try rephrasing or asking again.");
        setMessages((prev) => [...prev, { id: `e-${Date.now()}-${Math.random()}`, role: "assistant", error }]);
      } finally {
        setBusy(false);
      }
    },
    [askAction, status?.enabled, status?.version],
  );

  const clear = useCallback(() => {
    setMessages([]);
  }, []);

  const toggle = useCallback(() => {
    setOpen((v) => !v);
  }, []);

  const value = useMemo<AskNidusContextValue>(
    () => ({ allowed, status, open, setOpen, toggle, messages, busy, send, clear }),
    [allowed, status, open, toggle, messages, busy, send, clear],
  );

  return (
    <AskNidusContext.Provider value={value}>
      {children}
      {status?.enabled && pathname !== "/ask" ? <AskNidusFloatingPopover /> : null}
    </AskNidusContext.Provider>
  );
}

export function useAskNidus() {
  return useContext(AskNidusContext);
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

function AskNidusFloatingPopover() {
  const ctx = useAskNidus();
  const navigate = useNavigate();
  const [thinkingIdx, setThinkingIdx] = useState(0);

  useEffect(() => {
    if (!ctx?.busy) return;
    setThinkingIdx(Math.floor(Math.random() * THINKING_LINES.length));
    const timer = window.setInterval(() => setThinkingIdx((i) => (i + 1) % THINKING_LINES.length), 2400);
    return () => window.clearInterval(timer);
  }, [ctx?.busy]);

  if (!ctx || !ctx.status?.enabled) return null;
  const { open, setOpen, toggle, messages, busy, clear, status } = ctx;
  const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
  const shortcut = isMac ? "⌘J" : "Ctrl+J";

  return (
    <>
      {open ? (
        <section
          role="dialog"
          aria-label="GUS chat"
          className={cn(
            "fixed z-50 flex flex-col overflow-hidden rounded-2xl border bg-background shadow-2xl ring-1 ring-black/5 dark:ring-white/10",
            "right-5 bottom-20 h-[min(640px,calc(100dvh-7rem))] w-[min(430px,calc(100vw-2.5rem))]",
            "max-md:inset-x-3 max-md:right-3 max-md:bottom-[calc(4.75rem+env(safe-area-inset-bottom))] max-md:h-[min(72dvh,560px)] max-md:w-auto",
            "animate-in fade-in-0 zoom-in-95 slide-in-from-bottom-2 duration-150",
          )}
        >
          <header className="flex shrink-0 items-center justify-between gap-2 border-b bg-card/80 px-3.5 py-2.5 backdrop-blur">
            <div className="flex min-w-0 items-center gap-2.5">
              <NidusAvatar size="md" />
              <div className="min-w-0 leading-tight">
                <p className="truncate text-sm font-semibold">GUS</p>
                <p className="truncate text-[11px] text-muted-foreground">
                  {busy ? THINKING_LINES[thinkingIdx] : "IT sidekick · Read-only"}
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
                    aria-label="Open full page"
                    onClick={() => {
                      setOpen(false);
                      void navigate({ to: "/ask" });
                    }}
                  >
                    <Maximize2 className="size-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Open full page</TooltipContent>
              </Tooltip>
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
            onNavigateRecord={() => {
              if (window.innerWidth < 768) setOpen(false);
            }}
          />

          <AskComposer
            compact
            provider={status.provider}
            placeholder={messages.length ? "Ask a follow-up…" : (status.examples[0] ?? "Ask GUS anything…")}
            busy={busy}
            autoFocus
            onSend={(q) => void ctx.send(q)}
          />
        </section>
      ) : null}

      <div className="fixed right-5 bottom-5 z-40 max-md:right-4 max-md:bottom-[calc(4.75rem+env(safe-area-inset-bottom))]">
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label={open ? "Close GUS" : "Ask GUS"}
              aria-expanded={open}
              onClick={toggle}
              className={cn(
                "group relative flex items-center gap-2 rounded-full bg-primary px-4 py-2.5 text-sm font-medium text-primary-foreground shadow-lg ring-1 ring-black/10 transition-all hover:brightness-110 active:scale-95 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                "max-md:size-12 max-md:justify-center max-md:p-0",
              )}
            >
              {open ? <X className="size-4.5" /> : <Sparkles className="size-4.5" />}
              <span className="max-md:hidden">{open ? "Close" : "Ask GUS"}</span>
              {!open && messages.length > 0 ? (
                <span
                  aria-hidden
                  className="absolute -top-0.5 -right-0.5 size-2.5 rounded-full bg-emerald-400 ring-2 ring-background"
                />
              ) : null}
            </button>
          </TooltipTrigger>
          <TooltipContent side="left">
            {open ? "Close GUS" : `Ask GUS (${shortcut})`}
          </TooltipContent>
        </Tooltip>
      </div>
    </>
  );
}

export function AskChatThread({
  compact = false,
  status,
  messages,
  busy,
  thinkingLine = "Checking your records…",
  onSend,
  onNavigateRecord,
}: {
  compact?: boolean;
  status: AskStatus;
  messages: readonly ChatMessage[];
  busy: boolean;
  thinkingLine?: string;
  onSend: (question: string) => void;
  onNavigateRecord?: () => void;
}) {
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages.length, busy]);

  const capabilitiesText = formatCapabilities(status.capabilities);

  return (
    <div
      aria-live="polite"
      className={cn(
        "flex-1 overflow-y-auto scroll-smooth",
        compact ? "space-y-3.5 px-3.5 py-3.5" : "space-y-5 px-5 py-5",
      )}
    >
      {/* Nidus greeting bubble */}
      <div className="flex items-start gap-2.5">
        <NidusAvatar />
        <div className="min-w-0 max-w-[88%] space-y-2.5">
          <div className="rounded-2xl rounded-tl-sm border bg-card px-3.5 py-2.5 text-sm leading-relaxed shadow-2xs">
            <p>
              Hey! I&apos;m <span className="font-semibold">GUS</span>, your read-only IT sidekick. Ask me about{" "}
              {capabilitiesText} — partial names, typos, and follow-ups all work.
            </p>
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
              <div className="max-w-[82%] break-words rounded-2xl rounded-br-sm bg-primary px-3.5 py-2 text-sm leading-relaxed text-primary-foreground shadow-2xs">
                {msg.text}
              </div>
            </div>
          );
        }

        if ("error" in msg) {
          return (
            <div key={msg.id} className="flex items-start gap-2.5">
              <NidusAvatar />
              <div className="min-w-0 max-w-[88%] rounded-2xl rounded-tl-sm border border-destructive/30 bg-destructive/5 px-3.5 py-2.5 text-sm leading-relaxed text-foreground">
                <p>{msg.error}</p>
              </div>
            </div>
          );
        }

        const a = msg.answer;
        return (
          <div key={msg.id} className="flex items-start gap-2.5">
            <NidusAvatar />
            <div className="min-w-0 flex-1 max-w-[92%] space-y-2.5">
              <div className="space-y-3 rounded-2xl rounded-tl-sm border bg-card px-3.5 py-2.5 text-sm shadow-2xs">
                <p className="leading-relaxed">{a.reply}</p>
                {a.kind === "results" ? (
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
                      className="rounded-full border bg-background px-3 py-1 text-left text-xs text-muted-foreground transition-colors hover:border-brand hover:bg-muted hover:text-foreground"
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

function RecordLink({
  row,
  onNavigate,
}: {
  row: AskAnswer["rows"][number];
  onNavigate?: () => void;
}) {
  const className = "font-medium text-brand underline-offset-4 hover:underline";
  if (row.kind === "asset") {
    return (
      <Link to="/assets/$assetId" params={{ assetId: row.id }} className={className} onClick={onNavigate}>
        {row.title}
      </Link>
    );
  }
  if (row.kind === "stock") {
    return (
      <Link to="/inventory/$itemId" params={{ itemId: row.id }} className={className} onClick={onNavigate}>
        {row.title}
      </Link>
    );
  }
  if (row.kind === "license") {
    return (
      <Link to="/licenses/$licenseId" params={{ licenseId: row.id }} className={className} onClick={onNavigate}>
        {row.title}
      </Link>
    );
  }
  if (row.kind === "project") {
    return (
      <Link to="/projects/$projectId" params={{ projectId: row.id }} className={className} onClick={onNavigate}>
        {row.title}
      </Link>
    );
  }
  return (
    <Link to="/contracts/$contractId" params={{ contractId: row.id }} className={className} onClick={onNavigate}>
      {row.title}
    </Link>
  );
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
  const largest = a.groups[0]?.count ?? 1;
  const filterChips = a.filters ? a.filters.split(" · ").filter(Boolean) : [];
  const compactLimit = 5;
  const visibleRows = compact && !expanded ? a.rows.slice(0, compactLimit) : a.rows;

  return (
    <div className="space-y-2.5 border-t pt-2.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="inline-flex items-center gap-1 rounded-md bg-muted px-2 py-0.5 text-xs font-medium tabular-nums">
          <span>{a.count.toLocaleString()}</span>
          <span className="text-muted-foreground">{a.heading}</span>
        </span>
        {filterChips.map((chip) => (
          <span key={chip} className="rounded-md border bg-background px-2 py-0.5 text-[11px] text-muted-foreground">
            {chip}
          </span>
        ))}
      </div>

      {a.groups.length > 0 ? (
        <ul aria-label="Counts by group" className="space-y-1.5 rounded-lg border bg-background/60 p-2.5">
          {a.groups.map((g) => (
            <li key={g.label} className="grid grid-cols-[minmax(4.5rem,1fr)_1.6fr_auto] items-center gap-2 text-xs">
              <span className="truncate" title={g.label}>
                {g.label}
              </span>
              <div aria-hidden className="h-1.5 rounded-full bg-muted">
                <div className="h-full rounded-full bg-brand" style={{ width: `${(100 * g.count) / largest}%` }} />
              </div>
              <span className="text-right tabular-nums text-muted-foreground">{g.count.toLocaleString()}</span>
            </li>
          ))}
        </ul>
      ) : null}

      {a.rows.length > 0 ? (
        compact ? (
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
                    Show all {a.rows.length} matches <ChevronDown className="size-3.5" />
                  </>
                )}
              </button>
            ) : null}
          </div>
        ) : (
          <div className="overflow-hidden rounded-lg border bg-background">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Record</TableHead>
                  <TableHead>Details</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {a.rows.map((row, i) => (
                  <TableRow key={row.id + i}>
                    <TableCell className="whitespace-normal">
                      <div className="flex items-center gap-1">
                        <RecordLink row={row} onNavigate={onNavigateRecord} />
                        <ExternalLink className="size-3 shrink-0 text-muted-foreground/60" aria-hidden />
                      </div>
                      {row.date ? <span className="text-xs text-muted-foreground tabular-nums">{row.date}</span> : null}
                    </TableCell>
                    <TableCell className="whitespace-normal text-xs">
                      {row.detail}
                      {row.cost ? <p className="text-muted-foreground tabular-nums">{row.cost}</p> : null}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )
      ) : null}

      {a.notes.length > 0 ? (
        <div className="space-y-0.5 text-[11px] text-muted-foreground">
          {a.notes.map((n) => (
            <p key={n}>{n}</p>
          ))}
        </div>
      ) : null}

      {a.count > a.rows.length ? (
        <p className="text-[11px] text-muted-foreground">
          Showing the first {a.rows.length} matches. Totals include all {a.count.toLocaleString()}.
        </p>
      ) : null}
    </div>
  );
}

export function AskComposer({
  compact = false,
  provider,
  placeholder,
  busy,
  autoFocus = false,
  onSend,
}: {
  compact?: boolean;
  provider: string;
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
          maxLength={600}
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
        {provider} reads your question · Matching records stay in Nidus
      </p>
    </form>
  );
}
