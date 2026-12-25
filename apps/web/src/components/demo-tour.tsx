import { useNavigate } from "@tanstack/react-router";
import { ArrowLeft, ArrowRight, ChevronDown, ChevronUp, Lightbulb, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "~/components/ui/button";
import { marketingHomeUrl } from "~/lib/company-host";
import {
  demoTourIndex,
  demoTourSteps,
  readDemoTourState,
  writeDemoTourState,
  type DemoTourStep,
} from "~/lib/demo-tour";

export type DemoTour = {
  steps: DemoTourStep[];
  /** The step shown, or null while the tour is closed. */
  step: DemoTourStep | null;
  index: number;
  start: () => void;
  close: () => void;
  goTo: (index: number) => void;
};

/**
 * The demo's guided walkthrough. Starts closed on first visit so primary
 * dashboard cards and mobile content are never covered on arrival; visitors
 * start it from "Take the tour" in the demo banner, and active progress is
 * remembered across reloads until closed.
 */
export function useDemoTour(isDemo: boolean, visiblePaths: readonly string[]): DemoTour {
  const navigate = useNavigate();
  // Keyed on the joined paths so a new array with the same pages keeps the steps.
  const pathsKey = visiblePaths.join("|");
  const steps = useMemo(() => demoTourSteps(pathsKey.split("|")), [pathsKey]);
  const [index, setIndex] = useState<number | null>(null);

  useEffect(() => {
    if (!isDemo) return;
    const saved = readDemoTourState();
    if (saved?.status !== "active") return;
    setIndex(demoTourIndex(steps, saved.stepId));
  }, [isDemo, steps]);

  const goTo = useCallback(
    (next: number) => {
      const step = steps[Math.max(0, Math.min(next, steps.length - 1))];
      setIndex(steps.indexOf(step));
      writeDemoTourState({ status: "active", stepId: step.id });
      void navigate({ to: step.path });
    },
    [steps, navigate],
  );

  const close = useCallback(() => {
    setIndex(null);
    writeDemoTourState({ status: "closed" });
  }, []);

  return {
    steps,
    step: isDemo && index !== null ? (steps[index] ?? null) : null,
    index: index ?? 0,
    start: () => goTo(0),
    close,
    goTo,
  };
}

function onStepPage(pathname: string, path: string) {
  return pathname === path || pathname.startsWith(`${path}/`);
}

/**
 * A docked walkthrough card rendered inline above page content so it never
 * overlaps KPI cards, alert badges, tables, or the mobile bottom tab bar.
 */
export function DemoTourCard({ tour, pathname }: { tour: DemoTour; pathname: string }) {
  const [collapsed, setCollapsed] = useState(false);
  const { step, index, steps } = tour;
  if (!step) return null;
  const first = index === 0;
  const last = index === steps.length - 1;
  const away = !onStepPage(pathname, step.path);
  const counter = `${index + 1} of ${steps.length}`;
  const progress = Math.round(((index + 1) / steps.length) * 100);

  return (
    <section
      aria-label="Demo tour"
      className="mb-4 overflow-hidden rounded-xl border border-primary/25 bg-card text-card-foreground shadow-sm animate-in fade-in slide-in-from-top-1 duration-150"
    >
      <div aria-hidden className="h-1 w-full bg-muted">
        <div className="h-full bg-primary transition-[width] duration-200" style={{ width: `${progress}%` }} />
      </div>
      <div className="px-4 py-3">
        <header className="flex items-center gap-2">
          <span className="font-mono text-[11px] tracking-[0.18em] text-primary uppercase">Tour · {counter}</span>
          {collapsed ? <span className="min-w-0 flex-1 truncate text-sm font-medium">{step.title}</span> : null}
          <div className="ml-auto flex shrink-0 items-center gap-1">
            {collapsed && !last ? (
              <Button size="sm" onClick={() => tour.goTo(index + 1)}>
                Next <ArrowRight aria-hidden />
              </Button>
            ) : null}
            <Button
              size="icon"
              variant="ghost"
              className="size-8"
              aria-label={collapsed ? "Show tour" : "Shrink tour"}
              aria-expanded={!collapsed}
              onClick={() => setCollapsed((value) => !value)}
            >
              {collapsed ? <ChevronDown aria-hidden /> : <ChevronUp aria-hidden />}
            </Button>
            <Button size="icon" variant="ghost" className="size-8" aria-label="Close tour" onClick={tour.close}>
              <X aria-hidden />
            </Button>
          </div>
        </header>

        {collapsed ? null : (
          <div className="mt-2 flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
            <div className="min-w-0 flex-1 space-y-2">
              <div>
                <h2 className="text-base font-semibold">{step.title}</h2>
                <p className="mt-0.5 text-sm text-muted-foreground">{step.body}</p>
              </div>
              {step.tryIt ? (
                <p className="flex items-start gap-2 rounded-md bg-muted px-3 py-2 text-sm">
                  <Lightbulb className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
                  <span>{step.tryIt}</span>
                </p>
              ) : null}
              {away ? (
                <button
                  type="button"
                  className="text-sm font-medium text-primary underline-offset-4 hover:underline"
                  onClick={() => tour.goTo(index)}
                >
                  Back to {step.page}
                </button>
              ) : null}
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2 md:pl-4">
              {first ? null : (
                <Button size="sm" variant="ghost" onClick={() => tour.goTo(index - 1)}>
                  <ArrowLeft aria-hidden /> Back
                </Button>
              )}
              {last ? (
                <>
                  <Button size="sm" variant="outline" onClick={tour.close}>
                    Finish
                  </Button>
                  <Button size="sm" asChild>
                    <a href={`${marketingHomeUrl().replace(/\/$/, "")}/start`}>Start a free trial</a>
                  </Button>
                </>
              ) : (
                <Button size="sm" onClick={() => tour.goTo(index + 1)}>
                  {first ? "Start the tour" : "Next"} <ArrowRight aria-hidden />
                </Button>
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
