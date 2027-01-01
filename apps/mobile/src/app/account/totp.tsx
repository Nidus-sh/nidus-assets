import { api } from "@itam/convex/api";
import { otpauthQrSvg } from "@itam/shared";
import { RNHostView } from "@expo/ui";
import * as Clipboard from "expo-clipboard";
import { Stack, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { Linking, View } from "react-native";
import { SvgXml } from "react-native-svg";
import { RecoveryCodes } from "~/components/recovery-codes";
import { HeaderTextButton } from "~/components/sheet";
import { ActionRow, ErrorNote, Field, FormScreen, InfoRow, Loading, Note, Section, SectionFooter } from "~/components/ui";
import { errorMessage, useMutation } from "~/lib/data";

/** Turn on a verification app: add the key, confirm a code, save the recovery codes. */
export default function TotpEnrollScreen() {
  const router = useRouter();
  const begin = useMutation(api.account.beginTotpEnrollment);
  const confirm = useMutation(api.account.confirmTotpEnrollment);
  const [start, setStart] = useState<{ secret: string; otpauthUrl: string } | null>(null);
  const [code, setCode] = useState("");
  const [codes, setCodes] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    begin({})
      .then(setStart)
      .catch((caught: unknown) => setError(errorMessage(caught)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const result = await confirm({ code: code.trim() });
      if (result.status !== "ok") {
        throw new Error(result.status === "locked" ? "Too many tries. Wait a few minutes." : "That code didn't match. Try the newest code.");
      }
      setCodes(result.recoveryCodes);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  if (codes) {
    return (
      <>
        <Stack.Screen options={{ title: "Verification app", headerRight: () => <HeaderTextButton label="Done" bold onPress={() => router.back()} /> }} />
        <FormScreen>
          <RecoveryCodes codes={codes} />
        </FormScreen>
      </>
    );
  }
  if (!start && !error) return <Loading />;
  return (
    <>
      <Stack.Screen
        options={{
          title: "Verification app",
          headerRight: () => <HeaderTextButton label={busy ? "Turning on…" : "Turn on"} bold disabled={busy || code.trim().length < 6} onPress={() => void submit()} />,
        }}
      />
      <FormScreen>
        {start ? (
          <Section>
            {(() => {
              const qr = otpauthQrSvg(start.otpauthUrl);
              return qr ? (
                <RNHostView matchContents>
                  <View style={{ alignItems: "center", padding: 16, backgroundColor: "#fff", borderRadius: 12 }}>
                    <SvgXml xml={qr} width={196} height={196} />
                  </View>
                </RNHostView>
              ) : null;
            })()}
            <ActionRow icon="key" label="Add to authenticator on this phone" onPress={() => void Linking.openURL(start.otpauthUrl)} />
            <InfoRow label="Setup key" value={start.secret} />
            <ActionRow label="Copy key" onPress={() => void Clipboard.setStringAsync(start.secret)} />
            <SectionFooter>
              <Note>Add Nidus to your authenticator app, then enter the 6-digit code it shows.</Note>
            </SectionFooter>
          </Section>
        ) : null}
        <Section>
          <Field placeholder="6-digit code" keyboardType="number-pad" autoComplete="one-time-code" onChangeText={setCode} />
        </Section>
        <ErrorNote message={error} />
      </FormScreen>
    </>
  );
}
