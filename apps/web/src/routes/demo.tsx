import { DEMO_COMPANY_SLUG, signInCallbackUrl } from "@itam/shared";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowRight, Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { track } from "~/lib/analytics";
import { authClient } from "~/lib/auth-client";
import { apexFromEnv } from "~/lib/company-host";

export const Route = createFileRoute("/demo")({
  head: () => ({
    meta: [
      { title: "Try the demo · Nidus Assets" },
      { name: "robots", content: "noindex, nofollow" },
      {
        name: "description",
        content: "Open a working Nidus company with sample assets, stock, people and history. No account needed.",
      },
    ],
  }),
  component: DemoPage,
});

type State =
  | { kind: "checking" }
  | { kind: "signed_in" }
  | { kind: "launching" }
  | { kind: "error"; message: string };

async function responseMessage(response: Response) {
  const payload = (await response.json().catch(() => null)) as { message?: unknown } | null;
  return typeof payload?.message === "string" && payload.message ? payload.message : "The demo could not open. Try again in a minute.";
}

/**
 * Signs the visitor in as the shared demo user (Convex `demo.ts`) and sends
 * them to the demo company. Someone already signed in is asked first, since
 * the demo session replaces theirs.
 */
function DemoPage() {
  const [state, setState] = useState<State>({ kind: "checking" });
  const started = useRef(false);

  async function launch() {
    setState({ kind: "launching" });
    try {
      const response = await fetch("/api/auth/demo/sign-in", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json", "x-itam-company": DEMO_COMPANY_SLUG },
        body: "{}",
      });
      if (!response.ok) {
        setState({ kind: "error", message: await responseMessage(response) });
        return;
      }
      track("sign_in_succeeded", { method: "demo" });
      // On localhost and preview workers the session belongs to this origin,
      // so stay on the same origin under `/demo/dashboard` instead of leaving for another host.
      const sameOriginPath =
        ["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname) ||
        window.location.hostname.endsWith(".workers.dev");
      window.location.assign(
        sameOriginPath
          ? `/${DEMO_COMPANY_SLUG}/dashboard`
          : signInCallbackUrl({ slug: DEMO_COMPANY_SLUG, apexDomain: apexFromEnv(), pageUrl: window.location.href, returnTo: "/" }),
      );
    } catch {
      setState({ kind: "error", message: "The demo could not open. Check your connection and try again." });
    }
  }

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void authClient
      .getSession()
      .catch(() => null)
      .then((current) => {
        if (current?.data?.session) setState({ kind: "signed_in" });
        else void launch();
      });
  }, []);

  return (
    <main className="flex min-h-screen bg-background">
      <div className="mx-auto flex w-full max-w-xl flex-1 flex-col justify-center px-4 py-16 sm:px-6">
        <p className="font-mono text-xs tracking-[0.18em] text-primary uppercase">Live demo</p>
        <h1 className="mt-3 text-3xl font-semibold tracking-tight text-balance">Acme Demo, a working Nidus company.</h1>
        <p className="mt-4 text-sm leading-6 text-muted-foreground">
          Sample assets, stock, people, tickets and history. You are signed in as a Manager, so you can try everything except the
          Admin pages. Everyone shares this demo, and it starts over every night.
        </p>
        <div className="mt-8">
          {state.kind === "checking" || state.kind === "launching" ? (
            <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
              <Loader2 className="size-4 animate-spin" aria-hidden /> Opening the demo…
            </p>
          ) : null}
          {state.kind === "signed_in" ? (
            <div className="space-y-4">
              <Alert>
                <AlertTitle>You are already signed in</AlertTitle>
                <AlertDescription>Opening the demo signs you out of your current company on this browser.</AlertDescription>
              </Alert>
              <div className="flex flex-col gap-3 sm:flex-row">
                <Button size="lg" onClick={() => void launch()}>
                  Open the demo <ArrowRight aria-hidden />
                </Button>
                <Button asChild size="lg" variant="outline">
                  <Link to="/">Back</Link>
                </Button>
              </div>
            </div>
          ) : null}
          {state.kind === "error" ? (
            <div className="space-y-4">
              <Alert variant="destructive">
                <AlertTitle>The demo did not open</AlertTitle>
                <AlertDescription>{state.message}</AlertDescription>
              </Alert>
              <Button size="lg" onClick={() => void launch()}>
                Try again
              </Button>
            </div>
          ) : null}
        </div>
      </div>
    </main>
  );
}
