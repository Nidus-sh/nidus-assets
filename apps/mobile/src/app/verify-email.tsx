import { api } from "@itam/convex/api";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { SheetHeader } from "~/components/sheet";
import { ActionRow, FormScreen, Loading, Note, Section, SectionFooter } from "~/components/ui";
import { errorMessage, useMutation } from "~/lib/data";

export default function VerifyEmailSheet() {
  const { token } = useLocalSearchParams<{ token?: string }>();
  const router = useRouter();
  const verify = useMutation(api.emails.verifyEmail);
  const [state, setState] = useState<"running" | "ok" | "invalid">("running");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!token?.trim()) {
      setState("invalid");
      return;
    }
    verify({ token: token.trim() })
      .then((res) => setState(res.ok ? "ok" : "invalid"))
      .catch((caught: unknown) => {
        setError(errorMessage(caught));
        setState("invalid");
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  return (
    <>
      <SheetHeader title="Confirm email" cancelLabel="Done" />
      {state === "running" ? (
        <Loading />
      ) : (
        <FormScreen>
          <Section title={state === "ok" ? "Email confirmed" : "Link expired or invalid"}>
            <SectionFooter>
              <Note tone={state === "ok" ? "secondary" : "danger"}>
                {state === "ok"
                  ? "Your work email is confirmed. You can now use self-service password resets and receive security notices."
                  : error ?? "This confirmation link has expired or was already used. Send a fresh link from Account → Security."}
              </Note>
            </SectionFooter>
            <ActionRow label="Close" onPress={() => router.back()} />
          </Section>
        </FormScreen>
      )}
    </>
  );
}
