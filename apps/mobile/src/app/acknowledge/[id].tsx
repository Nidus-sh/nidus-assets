import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { RNHostView } from "@expo/ui";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { View } from "react-native";
import { HeaderTextButton } from "~/components/sheet";
import { type Point, SignaturePad, strokesJson } from "~/components/signature-pad";
import { ActionRow, Field, FormScreen, InfoRow, Note, Section, SectionFooter } from "~/components/ui";
import { useMutation, useRun } from "~/lib/data";
import { useSession } from "~/lib/session";

/** Sign (or decline) for equipment assigned to you. */
export default function AcknowledgeSheet() {
  const { id, name, tag } = useLocalSearchParams<{ id: string; name?: string; tag?: string }>();
  const router = useRouter();
  const { access } = useSession();
  const [signer, setSigner] = useState(access?.user?.displayName ?? "");
  const [strokes, setStrokes] = useState<Point[][]>([]);
  const [padKey, setPadKey] = useState(0);
  const sign = useMutation(api.custody.signAcknowledgment);
  const decline = useMutation(api.custody.declineAcknowledgment);
  const { busy, run } = useRun();
  const acknowledgmentId = id as Id<"acknowledgments">;

  return (
    <>
      <Stack.Screen
        options={{
          title: "Acknowledge",
          headerLeft: () => <HeaderTextButton label="Cancel" onPress={() => router.back()} />,
          headerRight: () => (
            <HeaderTextButton
              label="Sign"
              bold
              disabled={busy || !signer.trim()}
              onPress={() =>
                void run(async () => {
                  await sign({
                    acknowledgmentId,
                    signerName: signer.trim(),
                    strokesJson: strokesJson(strokes),
                  });
                  router.back();
                })
              }
            />
          ),
        }}
      />
      <FormScreen>
        <Section>
          <InfoRow label="Asset" value={name} />
          <InfoRow label="Tag" value={tag} />
          <SectionFooter>
            <Note>By signing you confirm you received this equipment and will look after it under your company's policy.</Note>
          </SectionFooter>
        </Section>
        <Section title="Your signature">
          <Field placeholder="Full name" defaultValue={signer} onChangeText={setSigner} autoComplete="name" />
          <RNHostView matchContents>
            <View style={{ paddingVertical: 8 }}>
              <SignaturePad key={padKey} strokes={strokes} onChange={setStrokes} />
            </View>
          </RNHostView>
          {strokes.length > 0 ? (
            <ActionRow
              label="Clear signature"
              onPress={() => {
                setStrokes([]);
                setPadKey((k) => k + 1);
              }}
            />
          ) : null}
          <SectionFooter>
            <Note>Your typed name is your signature; drawing one is optional.</Note>
          </SectionFooter>
        </Section>
        <Section>
          <ActionRow
            label="Decline"
            destructive
            disabled={busy}
            onPress={() =>
              void run(async () => {
                await decline({ acknowledgmentId });
                router.back();
              })
            }
          />
        </Section>
      </FormScreen>
    </>
  );
}
