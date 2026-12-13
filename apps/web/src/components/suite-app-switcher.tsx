import { api } from "@itam/convex/api";
import { SUITE_APP_DETAILS, SUITE_APP_KEYS, type SuiteAppKey } from "@itam/shared";
import { useQuery } from "convex/react";
import { LayoutGrid } from "lucide-react";
import { Button } from "~/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "~/components/ui/dropdown-menu";
import { cn } from "~/lib/utils";

const CURRENT_APP: SuiteAppKey = "assets";

const SHORT_LABELS: Record<SuiteAppKey, string> = {
  assets: "Assets",
  pdf: "Folio",
};

function appUrl(key: SuiteAppKey): string {
  if (key === "pdf") {
    const override = import.meta.env.VITE_NIDUS_PDF_URL as string | undefined;
    if (override) return override;
    if (typeof window !== "undefined" && (window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1")) {
      return "http://localhost:43124";
    }
  }
  return SUITE_APP_DETAILS[key].url;
}

function AppLogo({ appKey }: { appKey: SuiteAppKey }) {
  if (appKey === "pdf") {
    return (
      <span className="flex size-11 items-center justify-center rounded-xl bg-gradient-to-br from-rose-500 to-red-600 text-white shadow-sm ring-1 ring-black/10">
        <svg viewBox="0 0 24 24" className="size-6" fill="none" aria-hidden="true">
          <path
            d="M7 3.75h6.5L18.25 8.5v11.75A1.75 1.75 0 0 1 16.5 22h-9.5a1.75 1.75 0 0 1-1.75-1.75V5.5A1.75 1.75 0 0 1 7 3.75Z"
            fill="currentColor"
            fillOpacity="0.2"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinejoin="round"
          />
          <path d="M13.5 3.75V8.5h4.75" stroke="currentColor" strokeWidth="1.75" strokeLinejoin="round" />
          <path d="M8.75 13.5h6.5M8.75 16.75h4.25" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
        </svg>
      </span>
    );
  }
  return (
    <span className="flex size-11 items-center justify-center rounded-xl bg-gradient-to-br from-amber-400 to-orange-500 text-zinc-950 shadow-sm ring-1 ring-black/10">
      <svg viewBox="0 0 24 24" className="size-6" fill="none" aria-hidden="true">
        <path
          d="M12 3.25 4.25 7.5v9L12 20.75l7.75-4.25v-9L12 3.25Z"
          fill="currentColor"
          fillOpacity="0.18"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinejoin="round"
        />
        <path
          d="M4.25 7.5 12 11.75l7.75-4.25M12 11.75v9"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
}

export function SuiteAppSwitcher({ className }: { className?: string }) {
  const mine = useQuery(api.suiteApps.mine, {});
  const enabled = new Set<SuiteAppKey>(mine?.apps ?? ["assets"]);
  const isLocal =
    typeof window !== "undefined" &&
    (window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1");

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className={cn("size-8 shrink-0", className)}
          aria-label="Switch Nidus app"
          title="Nidus apps"
        >
          <LayoutGrid className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        sideOffset={8}
        className="w-72 rounded-2xl p-3 shadow-xl"
      >
        <div className="mb-2 flex items-center justify-between px-1">
          <span className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
            Nidus
          </span>
        </div>
        <div className="grid grid-cols-3 gap-1.5">
          {SUITE_APP_KEYS.map((key) => {
            const app = SUITE_APP_DETAILS[key];
            const isCurrent = key === CURRENT_APP;
            const isComingSoon = Boolean(app.comingSoon);
            const isAvailable = isCurrent || (!isComingSoon && (enabled.has(key) || isLocal));
            const tileClasses = cn(
              "group relative flex flex-col items-center gap-1.5 rounded-xl px-2 py-2.5 text-center transition",
              isCurrent
                ? "bg-accent/80 text-foreground ring-1 ring-border"
                : isAvailable
                  ? "text-foreground hover:bg-accent"
                  : "cursor-not-allowed opacity-45",
            );

            if (isCurrent) {
              return (
                <div key={key} aria-current="page" title={`${app.name} (current)`} className={tileClasses}>
                  <AppLogo appKey={key} />
                  <span className="w-full truncate text-xs font-medium">{SHORT_LABELS[key]}</span>
                </div>
              );
            }

            if (!isAvailable) {
              return (
                <div
                  key={key}
                  aria-disabled="true"
                  title={isComingSoon ? `${app.name} — Coming soon` : `${app.name} — not enabled for this company`}
                  className={tileClasses}
                >
                  <AppLogo appKey={key} />
                  <span className="w-full truncate text-xs font-medium">{SHORT_LABELS[key]}</span>
                  {isComingSoon ? (
                    <span className="text-[10px] font-semibold leading-none text-muted-foreground">Soon</span>
                  ) : null}
                </div>
              );
            }

            return (
              <a key={key} href={appUrl(key)} title={app.description} className={tileClasses}>
                <AppLogo appKey={key} />
                <span className="w-full truncate text-xs font-medium">{SHORT_LABELS[key]}</span>
              </a>
            );
          })}
        </div>
        <div className="mt-2.5 border-t pt-2.5">
          <a
            href={
              (import.meta.env.VITE_NIDUS_PLATFORM_URL as string | undefined) ??
              (isLocal ? "http://localhost:43125/launchpad" : "https://nidus.sh/launchpad")
            }
            className="flex w-full items-center justify-center rounded-lg bg-muted px-2.5 py-1.5 text-xs font-medium text-foreground transition hover:bg-accent"
          >
            Open Launchpad →
          </a>
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
