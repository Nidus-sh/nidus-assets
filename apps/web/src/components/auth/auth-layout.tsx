import { useCspNonce } from "~/lib/csp-nonce";
import { useEffect, type CSSProperties, type ReactNode } from "react";
import { CheckCircle2, KeyRound, ShieldCheck } from "lucide-react";
import { CompanyLogo } from "~/components/company-logo";
import { applyStoredTheme, forceLightScript } from "~/components/theme-toggle";
import { KIT_FONTS } from "~/lib/kit-head";
import { cn } from "~/lib/utils";

/*
 * The doorway pages (sign-in, password links, invites, operator sign-in, receipts by link):
 * the form on the left on the app's own components, and on wide screens a panel on the right
 * in the marketing site's look (ink ground, amber, Host Grotesk). A company host shows the
 * company's own logo and colour there instead. Light only, like the marketing site: the
 * visitor's app theme comes back when they reach the app.
 */

function useLightOnly() {
  useEffect(() => {
    const html = document.documentElement;
    html.classList.remove("dark");
    html.style.colorScheme = "light";
    return () => applyStoredTheme();
  }, []);
}

export type AuthAside = ReactNode | "nidus" | "operator" | false;

export function AuthLayout({
  children,
  aside = "nidus",
  footer,
  className,
  style,
  homeHref = "/",
  wide = false,
}: {
  children: ReactNode;
  aside?: AuthAside;
  /** Extra links for the footer line, after Privacy, Terms and Help. */
  footer?: ReactNode;
  className?: string;
  style?: CSSProperties;
  homeHref?: string;
  /** A wider column for pages that show a document (a receipt), with no side panel. */
  wide?: boolean;
}) {
  useLightOnly();
  const nonce = useCspNonce();
  const panel = aside === "nidus" ? <NidusAside /> : aside === "operator" ? <OperatorAside /> : aside;
  const year = new Date().getFullYear();
  return (
    <div
      className={cn("auth-layout grid min-h-dvh bg-background text-foreground", panel && !wide && "lg:grid-cols-2", className)}
      style={style}
    >
      <script nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: forceLightScript }} />
      <link rel="stylesheet" href={KIT_FONTS} precedence="default" />
      <div className="flex min-w-0 flex-col px-5 py-5 sm:px-8">
        <header className="flex items-center justify-between gap-3">
          <a href={homeHref} className="flex items-center gap-2 rounded-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
            <img src="/favicon.svg" alt="" width={28} height={28} className="size-7" />
            <span className="auth-display text-lg">Nidus</span>
          </a>
        </header>
        <main className="flex flex-1 items-center justify-center py-10">
          <div className={cn("w-full", wide ? "max-w-2xl" : "max-w-sm")}>{children}</div>
        </main>
        <footer className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
          <span>&copy; {year} Nidus</span>
          <a className="hover:text-foreground" href="/privacy">
            Privacy
          </a>
          <a className="hover:text-foreground" href="/terms">
            Terms
          </a>
          <a className="hover:text-foreground" href="/help">
            Help
          </a>
          {footer}
        </footer>
      </div>
      {panel && !wide ? (
        <aside className="hidden p-3 lg:block" aria-hidden="true">
          {panel}
        </aside>
      ) : null}
    </div>
  );
}

/** The heading block every doorway page starts with. */
export function AuthHeading({ kicker, title, children, icon }: { kicker?: string; title: string; children?: ReactNode; icon?: ReactNode }) {
  return (
    <div className="mb-8 flex flex-col gap-3">
      {icon}
      {kicker ? (
        <p className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
          <span className="size-1.5 rounded-full bg-primary" aria-hidden />
          {kicker}
        </p>
      ) : null}
      <h1 className="auth-display text-3xl text-balance sm:text-4xl">{title}</h1>
      {children ? <div className="text-sm leading-6 text-muted-foreground">{children}</div> : null}
    </div>
  );
}

function Panel({ children, className, style }: { children: ReactNode; className?: string; style?: CSSProperties }) {
  return (
    <div
      className={cn("relative flex h-full min-h-[560px] flex-col justify-between overflow-hidden rounded-2xl p-10 xl:p-14", className)}
      style={style}
    >
      {children}
    </div>
  );
}

/** Nidus's own panel: ink ground, the tagline, and two pieces of the app. */
function NidusAside() {
  return (
    <Panel className="bg-[#18181b] text-[#fafaf9]">
      <div className="max-w-md">
        <p className="flex items-center gap-2 text-xs font-medium text-[#9b9b9c]">
          <span className="size-1.5 rounded-full bg-[#f59e0b]" />
          Built by IT, for IT
        </p>
        <p className="auth-display mt-4 text-4xl leading-[1.05] text-balance xl:text-5xl">Every device, spare and handoff in one place.</p>
      </div>
      <div className="relative my-10 flex flex-col gap-3 text-[#18181b]">
        <div className="w-[min(100%,400px)] rounded-xl bg-white p-5 shadow-[0_24px_48px_rgba(0,0,0,.35)]">
          <div className="flex items-center justify-between">
            <span className="font-mono text-sm font-medium">LAP-1042</span>
            <span className="rounded-full border border-[#16a34a]/40 px-2 py-0.5 text-[11px] font-medium text-[#15803d]">Signed</span>
          </div>
          <p className="mt-1 text-sm text-[#55555a]">MacBook Pro 14 · handed to Inés Varga</p>
          <div className="mt-4 flex items-center gap-2 text-xs text-[#55555a]">
            <CheckCircle2 className="size-4 text-[#16a34a]" />
            Receipt signed 09:42, hash verified
          </div>
        </div>
        <div className="ml-auto w-[min(100%,340px)] rounded-xl bg-white p-5 shadow-[0_24px_48px_rgba(0,0,0,.35)] xl:-mt-2 xl:mr-6">
          <p className="text-xs font-medium text-[#6b6b74]">Count · Austin IT cage</p>
          <div className="mt-3 flex items-end justify-between">
            <span className="auth-display text-3xl">412</span>
            <span className="rounded-full bg-[#ffab01] px-2.5 py-1 text-[11px] font-semibold">0 discrepancies</span>
          </div>
        </div>
      </div>
      <ul className="flex flex-wrap gap-x-6 gap-y-2 text-sm text-[#c4c4c6]">
        <li className="flex items-center gap-2">
          <ShieldCheck className="size-4 text-[#f59e0b]" /> Microsoft Entra SSO
        </li>
        <li className="flex items-center gap-2">
          <KeyRound className="size-4 text-[#f59e0b]" /> Passkeys and two-step
        </li>
      </ul>
    </Panel>
  );
}

/** The operator console's panel: the same ink, saying plainly what this sign-in is for. */
function OperatorAside() {
  return (
    <Panel className="bg-[#18181b] text-[#fafaf9]">
      <div className="max-w-md">
        <p className="flex items-center gap-2 text-xs font-medium text-[#9b9b9c]">
          <span className="size-1.5 rounded-full bg-[#f59e0b]" />
          Platform operators
        </p>
        <p className="auth-display mt-4 text-4xl leading-[1.05] text-balance xl:text-5xl">The console that runs Nidus.</p>
      </div>
      <ul className="my-10 grid max-w-md gap-px overflow-hidden rounded-xl bg-white/10 text-sm">
        {[
          ["Companies", "Provision, plans and grants"],
          ["Errors", "UI error codes from every browser"],
          ["Bug reports", "With screenshots and recent codes"],
          ["Operators", "Invites, passkeys and two-step"],
        ].map(([name, text]) => (
          <li key={name} className="flex items-center justify-between gap-4 bg-[#202023] px-5 py-4">
            <span className="font-medium">{name}</span>
            <span className="text-right text-[#9b9b9c]">{text}</span>
          </li>
        ))}
      </ul>
      <p className="max-w-md text-sm text-[#c4c4c6]">Operator accounts are separate from company accounts and never get a company's admin access.</p>
    </Panel>
  );
}

/** A company host's panel: the company's own colour and logo. */
export function CompanyAside({
  name,
  logoUrl,
  logoBackgroundColor,
  address,
}: {
  name: string;
  logoUrl?: string | null;
  logoBackgroundColor?: string | null;
  address: string;
}) {
  return (
    <Panel className="bg-sidebar text-sidebar-foreground">
      <div aria-hidden className="absolute -top-24 -right-24 size-96 rounded-full bg-white/10" />
      <div aria-hidden className="absolute -bottom-32 -left-16 size-80 rounded-full bg-black/10" />
      <div className="relative">
        <CompanyLogo
          className="size-20 rounded-2xl shadow-lg"
          logoUrl={logoUrl ?? undefined}
          backgroundColor={logoBackgroundColor ?? undefined}
          fallback={name.slice(0, 2).toUpperCase()}
        />
      </div>
      <div className="relative">
        <p className="auth-display text-4xl leading-[1.05] text-balance xl:text-5xl">{name}</p>
        <p className="mt-3 font-mono text-sm opacity-80">{address}</p>
      </div>
    </Panel>
  );
}
