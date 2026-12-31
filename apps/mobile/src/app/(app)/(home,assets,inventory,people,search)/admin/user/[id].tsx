import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { ROLE_DETAILS, ROLE_KEYS, type RoleKey } from "@itam/shared";
import { Picker } from "@expo/ui";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { Alert, Platform } from "react-native";
import { ActionRow, ErrorNote, Field, FormScreen, InfoRow, Loading, Message, Note, RouteError, Section, SectionFooter } from "~/components/ui";
import { errorMessage, useLive, useMutation } from "~/lib/data";

export { RouteError as ErrorBoundary };

export default function AdminUserDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const userId = id as Id<"users">;
  const router = useRouter();
  const detail = useLive(api.companyUsers.getUser, { userId });
  const catalog = useLive(api.authz.listRoleCatalog, {});
  const setUserName = useMutation(api.companyUsers.setUserDisplayName);
  const setUserRole = useMutation(api.companyUsers.setUserRole);
  const resetPassword = useMutation(api.companyUsers.resetUserPassword);
  const sendResetLink = useMutation(api.passwordReset.sendCompanyResetLink);

  const [name, setName] = useState("");
  const [nameKey, setNameKey] = useState(0);
  const [tempPassword, setTempPassword] = useState("");
  const [showPasswordField, setShowPasswordField] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadedName = detail.data?.user.displayName;
  useEffect(() => {
    if (loadedName !== undefined) {
      setName(loadedName);
      setNameKey((k) => k + 1);
    }
  }, [loadedName]);

  async function act(fn: () => Promise<unknown>, ok: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await fn();
      setNotice(ok);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  if (detail.status === "loading") {
    return (
      <>
        <Stack.Screen options={{ title: "User", headerLargeTitle: false }} />
        <Loading />
      </>
    );
  }
  if (detail.status === "error") {
    return (
      <>
        <Stack.Screen options={{ title: "User", headerLargeTitle: false }} />
        <Message icon="warning" title="Couldn't load user" message={detail.error} />
      </>
    );
  }

  const user = detail.data.user;
  const manual = user.roles.find((r) => r.source === "manual")?.key;
  const currentRole = manual ?? user.roles[0]?.key ?? "";
  const roles = catalog.data ?? [];
  const currentRoleInfo = roles.find((r) => r.key === currentRole);

  return (
    <>
      <Stack.Screen options={{ title: user.displayName, headerLargeTitle: false }} />
      <FormScreen>
        {notice ? (
          <Section>
            <SectionFooter>
              <Note>{notice}</Note>
            </SectionFooter>
          </Section>
        ) : null}
        <ErrorNote message={error} />

        <Section>
          <Field
            key={nameKey}
            label="Display name"
            defaultValue={name}
            onChangeText={setName}
            returnKeyType="done"
            onSubmitEditing={() => void act(() => setUserName({ userId, displayName: name.trim() || null }), "Name saved.")}
          />
          {name.trim() !== user.displayName ? (
            <ActionRow
              label="Save display name"
              disabled={busy}
              onPress={() => void act(() => setUserName({ userId, displayName: name.trim() || null }), "Name saved.")}
            />
          ) : null}
          {user.customName && user.directoryDisplayName ? (
            <ActionRow
              label={`Use directory name (${user.directoryDisplayName})`}
              disabled={busy}
              onPress={() => void act(() => setUserName({ userId, displayName: null }), "Name reset.")}
            />
          ) : null}
          <InfoRow label="Email" value={user.email ?? "—"} />
          <InfoRow label="Status" value={user.accountEnabled ? user.lifecycle.charAt(0).toUpperCase() + user.lifecycle.slice(1) : "Disabled"} />
          {user.isOwner ? <InfoRow label="Owner" value="Yes" /> : null}
        </Section>

        <Section title="Role">
          <Picker
            selectedValue={currentRole}
            onValueChange={(value) => {
              const next = String(value);
              if (!next || next === currentRole) return;
              void act(() => setUserRole({ userId, roleKey: next as RoleKey }), "Role saved.");
            }}
          >
            {!currentRole ? <Picker.Item label="None" value="" /> : null}
            {ROLE_KEYS.map((key) => (
              <Picker.Item key={key} label={ROLE_DETAILS[key].name} value={key} />
            ))}
          </Picker>
          {user.roles
            .filter((r) => r.source !== "manual")
            .map((r, i) => (
              <InfoRow key={`${r.key}-${r.source}-${i}`} label={r.key.charAt(0).toUpperCase() + r.key.slice(1)} value={`From ${r.source}`} />
            ))}
          {currentRoleInfo ? (
            <SectionFooter>
              <Note>{currentRoleInfo.description}</Note>
            </SectionFooter>
          ) : null}
        </Section>

        <Section title="Works in">
          {user.locationScope.length === 0 ? <InfoRow label="Locations" value="Every location" /> : null}
          {user.locationScope.map((loc) => (
            <InfoRow key={loc.id} label={loc.path} value="" />
          ))}
          <ActionRow
            label="Change locations"
            onPress={() =>
              router.push({
                pathname: "/admin-user-scope",
                params: { userId, selected: user.locationScope.map((loc) => loc.id).join(",") },
              })
            }
          />
          <SectionFooter>
            <Note>Limit this person to some locations and everything inside them.</Note>
          </SectionFooter>
        </Section>

        {(user.hasPassword || (detail.data.passwordEnabled && Boolean(user.email))) ? (
          <Section title="Password">
            {detail.data.emailReady && user.email ? (
              <ActionRow
                label={!user.hasPassword || user.invitePending ? "Send password invite link" : "Send reset link"}
                disabled={busy}
                onPress={() =>
                  void (async () => {
                    setBusy(true);
                    setError(null);
                    setNotice(null);
                    try {
                      const res = await sendResetLink({ userId });
                      setNotice(res.kind === "invite" ? `Invite sent to ${res.email}.` : `Reset link sent to ${res.email}.`);
                    } catch (caught) {
                      setError(errorMessage(caught));
                    } finally {
                      setBusy(false);
                    }
                  })()
                }
              />
            ) : null}
            {!showPasswordField ? (
              <ActionRow
                label={user.hasPassword ? "Set temporary password" : "Set initial password"}
                disabled={busy}
                onPress={() => {
                  if (Platform.OS === "ios" && typeof Alert.prompt === "function") {
                    Alert.prompt(
                      user.hasPassword ? "Temporary password" : "Initial password",
                      "At least 12 characters. They change it at next sign-in.",
                      [
                        { text: "Cancel", style: "cancel" },
                        {
                          text: "Set",
                          onPress: (value?: string) => {
                            if (!value || value.length < 12) {
                              setError("Password must be at least 12 characters.");
                              return;
                            }
                            void act(
                              () => resetPassword({ userId, password: value }),
                              "Temporary password set. They change it at next sign-in.",
                            );
                          },
                        },
                      ],
                      "secure-text",
                    );
                  } else {
                    setTempPassword("");
                    setShowPasswordField(true);
                  }
                }}
              />
            ) : (
              <>
                <Field
                  label="Temporary password"
                  placeholder="At least 12 characters"
                  secureTextEntry
                  onChangeText={setTempPassword}
                />
                <ActionRow
                  label="Save temporary password"
                  disabled={busy || tempPassword.length < 12}
                  onPress={() =>
                    void act(async () => {
                      await resetPassword({ userId, password: tempPassword });
                      setTempPassword("");
                      setShowPasswordField(false);
                    }, "Temporary password set. They change it at next sign-in.")
                  }
                />
                <ActionRow label="Cancel" onPress={() => setShowPasswordField(false)} />
              </>
            )}
          </Section>
        ) : null}
      </FormScreen>
    </>
  );
}
