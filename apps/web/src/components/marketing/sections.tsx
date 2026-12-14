import { Link } from "@tanstack/react-router";
import { useSignupCta } from "~/lib/signup-cta";
import { ArrowRight, Check, ChevronRight } from "lucide-react";
import type { ComponentType, ReactNode } from "react";
import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";
import { breadcrumbTrail, TAGLINE } from "~/lib/seo";

export function Eyebrow({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <p className={cn("font-mono text-xs font-medium tracking-[0.18em] text-primary uppercase", className)}>{children}</p>
  );
}

export function TaglinePill({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-2 rounded-full border border-primary/25 bg-primary/10 px-3 py-1 font-mono text-[11px] font-medium tracking-[0.16em] text-primary uppercase",
        className,
      )}
    >
      <span aria-hidden className="size-1.5 rounded-full bg-primary" />
      {TAGLINE}
    </span>
  );
}

/** Visual breadcrumb that mirrors the BreadcrumbList JSON-LD. */
export function Breadcrumbs({ path }: { path: string }) {
  const trail = breadcrumbTrail(path);
  return (
    <nav aria-label="Breadcrumb" className="text-sm text-muted-foreground">
      <ol className="flex flex-wrap items-center gap-1">
        {trail.map((page, index) => {
          const last = index === trail.length - 1;
          return (
            <li key={page.path} className="flex items-center gap-1">
              {last ? (
                <span aria-current="page" className="text-foreground">
                  {page.name}
                </span>
              ) : (
                <>
                  <Link to={page.path} className="hover:text-foreground">
                    {page.name}
                  </Link>
                  <ChevronRight aria-hidden className="size-3.5" />
                </>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

export function PageHero({
  path,
  eyebrow,
  title,
  lead,
  children,
  aside,
}: {
  path: string;
  eyebrow: string;
  title: ReactNode;
  lead: ReactNode;
  children?: ReactNode;
  aside?: ReactNode;
}) {
  return (
    <section className="relative">
      <div
        className={cn(
          "relative mx-auto grid max-w-6xl gap-10 px-4 pt-10 pb-14 sm:px-6 lg:pt-16 lg:pb-20",
          aside ? "lg:grid-cols-[1.05fr_0.95fr] lg:items-center" : "",
        )}
      >
        <div>
          <Breadcrumbs path={path} />
          <Eyebrow className="mt-8">{eyebrow}</Eyebrow>
          <h1 className="mt-4 max-w-3xl text-4xl font-semibold tracking-tight text-balance sm:text-5xl lg:leading-[1.08]">
            {title}
          </h1>
          <p className="mt-5 max-w-2xl text-lg leading-8 text-muted-foreground">{lead}</p>
          {children ? <div className="mt-8 flex flex-col gap-3 sm:flex-row">{children}</div> : null}
        </div>
        {aside ? <div>{aside}</div> : null}
      </div>
    </section>
  );
}

export function Section({
  id,
  eyebrow,
  title,
  lead,
  children,
  className,
  muted,
}: {
  id?: string;
  eyebrow?: string;
  title: ReactNode;
  lead?: ReactNode;
  children?: ReactNode;
  className?: string;
  muted?: boolean;
}) {
  const body = (
    <div className={cn("mx-auto max-w-6xl px-4 sm:px-6", muted ? "py-14 sm:px-8 lg:py-20" : "py-16 lg:py-24")}>
      <div className="max-w-2xl">
        {eyebrow ? <Eyebrow>{eyebrow}</Eyebrow> : null}
        <h2 className="mt-3 text-3xl font-semibold tracking-tight text-balance sm:text-4xl">{title}</h2>
        {lead ? <p className="mt-4 text-lg leading-8 text-muted-foreground">{lead}</p> : null}
      </div>
      {children ? <div className="mt-12">{children}</div> : null}
    </div>
  );
  if (muted) {
    // A floating panel, the same shape as the app's cards and sidebar.
    return (
      <section id={id} className={cn("scroll-mt-24 px-3 sm:px-4", className)}>
        <div className="mx-auto max-w-6xl rounded-3xl border bg-muted/40">{body}</div>
      </section>
    );
  }
  return (
    <section id={id} className={cn("scroll-mt-24", className)}>
      {body}
    </section>
  );
}

export type IconType = ComponentType<{ className?: string; "aria-hidden"?: boolean }>;

export function FeatureCard({
  icon: Icon,
  title,
  children,
  to,
  linkLabel,
}: {
  icon: IconType;
  title: string;
  children: ReactNode;
  to?: string;
  linkLabel?: string;
}) {
  return (
    <div className="group relative flex flex-col rounded-xl border bg-card p-6 transition-colors hover:border-primary/40 hover:bg-accent/30">
      <span className="inline-flex size-9 items-center justify-center rounded-lg bg-primary/10 text-primary ring-1 ring-primary/15">
        <Icon className="size-5" aria-hidden />
      </span>
      <h3 className="mt-4 text-base font-semibold tracking-tight">{title}</h3>
      <div className="mt-2 flex-1 text-sm leading-6 text-muted-foreground">{children}</div>
      {to ? (
        <Link
          to={to}
          className="mt-5 inline-flex items-center gap-1 text-sm font-medium text-primary after:absolute after:inset-0 after:rounded-xl focus-visible:outline-none"
        >
          {linkLabel ?? "Learn more"}
          <span className="sr-only"> about {title}</span>
          <ArrowRight aria-hidden className="size-4 transition-transform group-hover:translate-x-0.5" />
        </Link>
      ) : null}
    </div>
  );
}

export function CheckList({ items, className }: { items: ReactNode[]; className?: string }) {
  return (
    <ul className={cn("grid gap-3", className)}>
      {items.map((item, index) => (
        <li key={index} className="flex gap-3 text-sm leading-6">
          <span className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-primary/15 text-primary">
            <Check aria-hidden className="size-3.5" />
          </span>
          <span className="text-muted-foreground [&_strong]:font-medium [&_strong]:text-foreground">{item}</span>
        </li>
      ))}
    </ul>
  );
}

/** Two-column explainer: copy on one side, a visual on the other. */
export function Split({
  eyebrow,
  title,
  children,
  visual,
  reverse,
}: {
  eyebrow?: string;
  title: string;
  children: ReactNode;
  visual: ReactNode;
  reverse?: boolean;
}) {
  return (
    <div className="grid items-center gap-10 lg:grid-cols-2 lg:gap-16">
      <div className={reverse ? "lg:order-2" : ""}>
        {eyebrow ? <Eyebrow>{eyebrow}</Eyebrow> : null}
        <h3 className="mt-3 text-2xl font-semibold tracking-tight text-balance">{title}</h3>
        <div className="mt-4 text-base leading-7 text-muted-foreground">{children}</div>
      </div>
      <div className={reverse ? "lg:order-1" : ""}>{visual}</div>
    </div>
  );
}

export function CtaBand({
  title = "Bring Nidus to your IT team",
  body,
}: {
  title?: string;
  body?: string;
}) {
  const cta = useSignupCta();
  const text =
    body ??
    (cta.open
      ? "Start your company on its own subdomain in a few minutes: 14 days of Business, no card needed."
      : "Company signup is by invitation while we onboard early teams. Tell us about your environment and we will set up your company subdomain.");
  return (
    <section className="px-3 py-16 sm:px-4 lg:py-24">
      <div className="relative mx-auto max-w-6xl overflow-hidden rounded-3xl bg-zinc-900 px-6 py-12 text-white sm:px-12 sm:py-16">
        <div className="relative flex flex-col gap-8 md:flex-row md:items-center md:justify-between">
          <div className="max-w-xl">
            <p className="font-mono text-xs tracking-[0.18em] text-[#fbbf24] uppercase">{TAGLINE}</p>
            <h2 className="mt-3 text-3xl font-semibold tracking-tight text-balance">{title}</h2>
            <p className="mt-3 text-base leading-7 text-white/75">{text}</p>
          </div>
          <div className="flex flex-col gap-3 sm:flex-row">
            <Button asChild size="lg" className="bg-[#fbbf24] text-[#18181b] hover:bg-[#fcd34d]">
              <Link to={cta.to}>
                {cta.label} <ArrowRight aria-hidden />
              </Link>
            </Button>
            <Button
              asChild
              size="lg"
              variant="outline"
              className="border-white/25 bg-transparent text-white hover:bg-white/10 hover:text-white dark:bg-transparent"
            >
              <Link to="/demo">Try the live demo</Link>
            </Button>
          </div>
        </div>
      </div>
    </section>
  );
}

export function Faq({ items }: { items: { q: string; a: ReactNode }[] }) {
  return (
    <div className="divide-y rounded-xl border bg-card">
      {items.map((item) => (
        <details key={item.q} className="group px-5 py-4 sm:px-6">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-4 rounded-md font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
            <h3 className="text-base font-medium">{item.q}</h3>
            <span aria-hidden className="text-xl leading-none text-muted-foreground transition-transform group-open:rotate-45">
              +
            </span>
          </summary>
          <div className="pt-3 text-sm leading-6 text-muted-foreground">{item.a}</div>
        </details>
      ))}
    </div>
  );
}

/** FAQPage JSON-LD for plain-text answers. */
export function faqJsonLd(items: { q: string; a: string }[]) {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: items.map((item) => ({
      "@type": "Question",
      name: item.q,
      acceptedAnswer: { "@type": "Answer", text: item.a },
    })),
  };
}
