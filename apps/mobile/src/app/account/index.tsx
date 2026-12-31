import AsyncStorage from "@react-native-async-storage/async-storage";
import { api } from "@itam/convex/api";
import { Switch } from "@expo/ui";
import * as Application from "expo-application";
import { Stack, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { Alert, Linking } from "react-native";
import { HeaderTextButton } from "~/components/sheet";
import { ActionRow, Field, FormScreen, InfoRow, NavRow, Note, Section, SectionFooter } from "~/components/ui";
import { errorMessage, useMutation } from "~/lib/data";
import { unsentDraftCount } from "~/lib/drafts";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";
import { USE_COMPANY_LOCATIONS_KEY, useTrips } from "~/lib/trips";

export default function AccountScreen() {
  const session = useSession();
  const { access, can, has, isDemo, backend } = session;
  const router = useRouter();
  const updateName = useMutation(api.profile.updateMyDisplayName);
  const savedName = access?.user?.displayName ?? "";
  const [displayName, setDisplayName] = useState(savedName);
  const [message, setMessage] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const trip = useTrips();
  const [useCompanyLocations, setUseCompanyLocations] = useState(true);

  useEffect(() => {
    void AsyncStorage.getItem(USE_COMPANY_LOCATIONS_KEY).then((value) => setUseCompanyLocations(value !== "false"));
  }, []);

  async function saveName() {
    setSaving(true);
    try {
      await updateName({ displayName: displayName.trim() || null });
      setMessage("Saved.");
    } catch (error) {
      setMessage(errorMessage(error));
    } finally {
      setSaving(false);
    }
  }

  const changed = displayName !== savedName;

  return (
    <>
      <Stack.Screen
        options={{
          title: "Account",
          headerRight: () =>
            changed ? (
              <HeaderTextButton label={saving ? "Saving…" : "Save"} bold disabled={saving} onPress={() => void saveName()} />
            ) : (
              <HeaderTextButton label="Done" bold onPress={() => router.dismiss()} />
            ),
        }}
      />
      <FormScreen>
        {access ? (
          <>
            <Section title="You">
              <Field placeholder="Display name" defaultValue={savedName} onChangeText={setDisplayName} autoComplete="name" />
              <InfoRow label="Email" value={access.user?.email ?? "—"} />
              {message ? (
                <SectionFooter>
                  <Note>{message}</Note>
                </SectionFooter>
              ) : null}
            </Section>
            <Section>
              <NavRow
                icon="palette"
                title="My colors"
                subtitle={access.appearance ? "Your own colors" : "Following company colors"}
                onPress={() => router.push("/account/colors")}
              />
            </Section>
            {can("admin.access") && !isDemo ? (
              <Section>
                <NavRow icon="card" title="Plan & billing" onPress={() => router.push("/account/billing")} />
              </Section>
            ) : null}
            <Section>
              <NavRow icon="bell" title="Notifications" onPress={() => router.push("/account/notifications")} />
              <NavRow icon="shield" title="Security" onPress={() => router.push("/account/security")} />
            </Section>
            {has("mileage") ? (
              <Section title="GPS trips">
                <Switch
                  label="Use company locations"
                  value={useCompanyLocations}
                  onValueChange={(on) => {
                    setUseCompanyLocations(on);
                    void AsyncStorage.setItem(USE_COMPANY_LOCATIONS_KEY, on ? "true" : "false");
                  }}
                />
                <SectionFooter>
                  <Note>
                    {useCompanyLocations
                      ? "When a GPS trip starts, stops or ends within about 200 feet of a company location, the trip uses that location and its address. Elsewhere it uses the address where you are."
                      : "GPS trips always use the exact address where you start, stop and end."}
                  </Note>
                </SectionFooter>
              </Section>
            ) : null}
            {access.company ? (
              <Section title="Company">
                <InfoRow label="Name" value={access.company.brandName} />
                <InfoRow label="Address" value={`${access.company.slug}.nidus.sh`} />
              </Section>
            ) : null}
            <Section title="Roles">
              {access.roles.length === 0 ? <InfoRow label="No roles yet" value="" /> : null}
              {access.roles.map((role) => (
                <InfoRow key={role.key} label={role.name ?? role.key} value="" />
              ))}
            </Section>
          </>
        ) : null}
        <Section>
          <NavRow
            icon="download"
            title="Get apps"
            onPress={() => {
              router.dismiss();
              router.push(routes.getApps);
            }}
          />
          <NavRow
            icon="bug"
            title="Bug reports"
            onPress={() => {
              router.dismiss();
              router.push(routes.bugReports);
            }}
          />
          <NavRow icon="help" title="Help & docs" onPress={() => void Linking.openURL("https://nidus.sh/doc")} />
          <SectionFooter>
            <Note>Desktop and mobile downloads, bug reports, and documentation on nidus.sh.</Note>
          </SectionFooter>
        </Section>
        <Section>
          {backend.id !== "production" ? <InfoRow label="Backend" value={`${backend.label} · ${backend.deployment}`} /> : null}
          <InfoRow label="Version" value={`${Application.nativeApplicationVersion ?? "?"} (${Application.nativeBuildVersion ?? "?"})`} />
          {backend.id !== "production" ? (
            <SectionFooter>
              <Note>Development data. Nothing here is production.</Note>
            </SectionFooter>
          ) : null}
        </Section>
        <Section>
          <ActionRow
            label={signingOut ? "Signing out…" : isDemo ? "Exit demo" : "Sign out"}
            destructive
            disabled={signingOut}
            onPress={() => {
              const leave = () => {
                setSigningOut(true);
                void session.signOut().finally(() => setSigningOut(false));
              };
              // Sign-out deletes this person's unsent entries and tracked trip from the device, so say so first.
              void (async () => {
                const unsent = session.draftAccount ? await unsentDraftCount(session.draftAccount) : 0;
                const tripOpen = trip.active || trip.phase === "stopped";
                if (!unsent && !tripOpen) return leave();
                const parts = [
                  unsent ? `${unsent} ${unsent === 1 ? "entry" : "entries"} not sent yet` : null,
                  tripOpen ? "a tracked trip that is not saved" : null,
                ].filter(Boolean);
                Alert.alert("Delete unsent work?", `This device has ${parts.join(" and ")}. Signing out deletes ${unsent + (tripOpen ? 1 : 0) === 1 ? "it" : "them"}.`, [
                  { text: "Cancel", style: "cancel" },
                  { text: "Sign out", style: "destructive", onPress: leave },
                ]);
              })();
            }}
          />
        </Section>
      </FormScreen>
    </>
  );
}
