import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "~/lib/utils";

/**
 * One group of settings: its title and a line about it above, then the
 * controls. `card` puts the controls in a single card; `flush` makes that card
 * a list of `SettingsRow`s divided by hairlines (no padding, no inner borders),
 * so settings never sit in a card inside a card.
 */
export function SettingsSection({
  title,
  description,
  actions,
  card = false,
  flush = false,
  className,
  children,
  ...rest
}: {
  title: ReactNode;
  description?: ReactNode;
  /** Buttons beside the title (Add, Save…). */
  actions?: ReactNode;
  card?: boolean;
  flush?: boolean;
  children: ReactNode;
} & Omit<HTMLAttributes<HTMLElement>, "title">) {
  return (
    <section className={cn("flex min-w-0 scroll-mt-6 flex-col gap-3", className)} {...rest}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="text-base font-semibold tracking-tight">{title}</h2>
          {description ? <div className="max-w-2xl text-sm text-muted-foreground [&_p+p]:mt-1">{description}</div> : null}
        </div>
        {actions ? <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div> : null}
      </div>
      {card || flush ? (
        <div
          className={cn(
            "min-w-0 rounded-xl border bg-card text-card-foreground",
            flush ? "flex flex-col divide-y overflow-hidden" : "flex flex-col gap-4 p-5",
          )}
        >
          {children}
        </div>
      ) : (
        <div className="flex min-w-0 flex-col gap-4">{children}</div>
      )}
    </section>
  );
}

/**
 * Footer row for submit/reset buttons inside a `SettingsSection` card or
 * `FieldGroup` so buttons stay naturally sized instead of stretching full width.
 */
export function SettingsActions({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("flex flex-wrap items-center gap-2 pt-1", className)} {...props} />;
}

/**
 * One setting in a `flush` section: what it is on the left, its control
 * (usually a Switch) on the right, and anything extra under it.
 */
export function SettingsRow({
  title,
  description,
  control,
  htmlFor,
  children,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  control?: ReactNode;
  /** The control's id, so clicking the title toggles it. */
  htmlFor?: string;
  children?: ReactNode;
  className?: string;
}) {
  const Title = htmlFor ? "label" : "div";
  return (
    <div className={cn("flex flex-col gap-2 px-5 py-4", className)}>
      <div className="flex items-start justify-between gap-6">
        <div className="flex min-w-0 flex-col gap-0.5">
          <Title {...(htmlFor ? { htmlFor } : {})} className="text-sm font-medium leading-snug">
            {title}
          </Title>
          {description ? <div className="text-sm text-muted-foreground">{description}</div> : null}
        </div>
        {control ? <div className="flex shrink-0 items-center pt-0.5">{control}</div> : null}
      </div>
      {children}
    </div>
  );
}
