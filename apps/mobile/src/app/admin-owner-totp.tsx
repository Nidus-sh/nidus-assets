import { api } from "@itam/convex/api";
import { otpauthQrSvg } from "@itam/shared";
import { RNHostView } from "@expo/ui";
import * as Clipboard from "expo-clipboard";
import { useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { Alert, Linking, View } from "react-native";
import { SvgXml } from "react-native-svg";
import { SheetHeader } from "~/components/sheet";
import { ActionRow, ErrorNote, Field, FormScreen, InfoRow, Loading, Note, Section, SectionFooter } from "~/components/ui";
import * as Auth from "~/lib/auth";
import { errorMessage, useMutation } from "~/lib/data";
import { useSession } from "~/lib/session";

export default function AdminOwnerTotpSheet() {
  const router = useRouter();
  const { backend, sessionToken, access } = useSession();
  const begin = useMutation(api.ownerRecovery.beginTotpEnrollment);

  const [start, setStart] = useState<{ secret: string; otpauthUrl: string } | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    begin({})
      .then(setStart)
      .catch((caught: unknown) => setError(errorMessage(caught)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function confirm() {
    if (!sessionToken) return;
    setBusy(true);
    setError(null);
    try {
      await Auth.authPost(backend, "owner-recovery/confirm-totp", sessionToken, { code: code.trim() }, access?.company?.slug);
      Alert.alert("Verification app", "Owner recovery verification app enrolled.");
      router.back();
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  if (!start && !error) {
    return (
      <>
        <SheetHeader title="Verification app" />
        <Loading />
      </>
    );
  }

  return (
    <>
      <SheetHeader
        title="Verification app"
        confirm="Turn on"
        busy={busy}
        disabled={code.trim().length < 6 || !start}
        onConfirm={() => void confirm()}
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
