import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { Stack, useRouter } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { Alert } from "react-native";
import * as Auth from "~/lib/auth";
import { useSession } from "~/lib/session";
import { ActionRow, FormScreen, InfoRow, Loading, Message, NavRow, Note, Section, SectionFooter } from "~/components/ui";
import { useLive, useMutation, useRun } from "~/lib/data";
import { formatDate, formatDateTime, readableAction, relativeTime, whole } from "~/lib/format";

/** Password, email confirmation, two-step verification, passkeys, sessions and recent sign-in activity. */
export default function SecurityScreen() {
  const router = useRouter();
  const { access, backend, sessionToken } = useSession();
  const { run } = useRun();
  const security = useLive(api.account.getMySecurity, {});
  const activity = useLive(api.account.myRecentActivity, {});
  const requestVerification = useMutation(api.emails.requestEmailVerification);
  const removePasskey = useMutation(api.account.removePasskey);
  const signOutOthers = useMutation(api.account.signOutOtherSessions);
  const [sessions, setSessions] = useState<Auth.ActiveSessionRow[] | null>(null);

  const loadSessions = useCallback(async () => {
    if (!sessionToken) return;
    try {
      const list = await Auth.listSessions(backend, sessionToken);
      list.sort((a, b) =>
        a.token === sessionToken ? -1 : b.token === sessionToken ? 1 : b.updatedAt - a.updatedAt,
      );
      setSessions(list);
    } catch {
      // Non-fatal if offline; bulk sign-out still renders below.
    }
  }, [backend, sessionToken]);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  if (security.status === "loading") return <Loading />;
  if (security.status === "error") return <Message icon="warning" title="Couldn't load" message={security.error} />;
  const s = security.data;

  return (
    <>
      <Stack.Screen options={{ title: "Security" }} />
      <FormScreen>
        <Section title="Password">
          {s.passwordUser ? (
            <InfoRow label="Set" value={s.passwordSetAt ? formatDate(s.passwordSetAt) : "—"} />
          ) : (
            <InfoRow label="You sign in with Microsoft. Your password is managed there." value="" />
          )}
          {s.passwordUser ? <NavRow icon="key" title="Change password" onPress={() => router.push("/account/password")} /> : null}
          {s.lastSignInAt ? <InfoRow label="Last sign-in" value={relativeTime(s.lastSignInAt)} /> : null}
        </Section>

        {s.passwordUser ? (
          <>
            <Section title="Email">
              <InfoRow label={s.email ?? "Email"} value={s.emailVerifiedAt ? `Confirmed ${formatDate(s.emailVerifiedAt)}` : "Not confirmed"} />
              {!s.emailVerifiedAt ? (
                <ActionRow
                  icon="mail"
                  label="Send confirmation email"
                  onPress={() =>
                    void run(async () => {
                      const result = await requestVerification({});
                      Alert.alert(result.sent ? `We sent a link to ${result.email ?? "your email"}. Open it to confirm.` : "Your email is already confirmed.");
                    })
                  }
                />
              ) : null}
              <SectionFooter>
                <Note>A confirmed email lets you reset your password and receive security notices.</Note>
              </SectionFooter>
            </Section>

            <Section title="Two-step verification">
              {s.totpEnabledAt ? (
                <>
                  <InfoRow label="Verification app" value={`On since ${formatDate(s.totpEnabledAt)}`} />
                  <InfoRow label="Recovery codes left" value={whole(s.recoveryCodesLeft)} />
                  <ActionRow label="New recovery codes" onPress={() => router.push({ pathname: "/account/code", params: { action: "regenerateRecoveryCodes" } })} />
                  <ActionRow label="Turn off" destructive onPress={() => router.push({ pathname: "/account/code", params: { action: "disableTotp" } })} />
                </>
              ) : (
                <ActionRow icon="shield" label="Set up verification app" onPress={() => router.push("/account/totp")} />
              )}
              <SectionFooter>
                <Note>Asks for a 6-digit code from an authenticator app when you sign in with your password.</Note>
              </SectionFooter>
            </Section>

            <Section title="Passkeys">
              {s.passkeys.length === 0 ? <InfoRow label="No passkeys" value="" /> : null}
              {s.passkeys.map((key) => (
                <NavRow
                  key={key.id}
                  icon="key"
                  title={key.nickname}
                  subtitle={`Added ${formatDate(key.createdAt)}${key.backedUp ? " · synced" : ""}`}
                  value={key.lastUsedAt ? `Used ${formatDate(key.lastUsedAt)}` : "Never used"}
                  onPress={() =>
                    Alert.alert(key.nickname, undefined, [
                      { text: "Rename", onPress: () => router.push({ pathname: "/account/rename-passkey", params: { id: key.id, nickname: key.nickname } }) },
                      { text: "Remove", style: "destructive", onPress: () => void run(() => removePasskey({ passkeyId: key.id as Id<"companyPasskeys"> })) },
                      { text: "Cancel", style: "cancel" },
                    ])
                  }
                />
              ))}
              <SectionFooter>
                <Note>{`Add passkeys from the web app at ${access?.company?.slug ?? "your-company"}.nidus.sh. Tap one to rename or remove it.`}</Note>
              </SectionFooter>
            </Section>
          </>
        ) : null}

        <Section title={sessions ? `Where you're signed in (${sessions.length})` : "Sessions"}>
          {(sessions ?? []).map((row) => {
            const isCurrent = row.token === sessionToken;
            const label = Auth.describeSessionAgent(row.userAgent);
            const subtitle = [
              row.updatedAt ? `Active ${relativeTime(row.updatedAt)}` : null,
              row.ipAddress,
            ]
              .filter(Boolean)
              .join(" · ");
            return (
              <NavRow
                key={row.id}
                icon="computer"
                title={label}
                subtitle={subtitle || undefined}
                value={isCurrent ? "This device" : "Sign out"}
                onPress={
                  isCurrent || !sessionToken
                    ? undefined
                    : () =>
                        Alert.alert(`Sign out ${label}?`, row.ipAddress ?? undefined, [
                          { text: "Cancel", style: "cancel" },
                          {
                            text: "Sign out",
                            style: "destructive",
                            onPress: () =>
                              void run(async () => {
                                await Auth.revokeSession(backend, sessionToken, row.token);
                                await loadSessions();
                              }),
                          },
                        ])
                }
              />
            );
          })}
          <ActionRow
            icon="signOut"
            label="Sign out other sessions"
            destructive
            onPress={() =>
              Alert.alert("Sign out everywhere else?", undefined, [
                { text: "Cancel", style: "cancel" },
                {
                  text: "Sign out other sessions",
                  style: "destructive",
                  onPress: () =>
                    void run(async () => {
                      const result = await signOutOthers({});
                      await loadSessions();
                      Alert.alert(
                        result.ended === 0 ? "You weren't signed in anywhere else." : `Signed out of ${whole(result.ended)} other session${result.ended === 1 ? "" : "s"}.`,
                      );
                    }),
                },
              ])
            }
          />
          <SectionFooter>
            <Note>Ends every other place you're signed in: browsers, other phones and computers. This device stays signed in.</Note>
          </SectionFooter>
        </Section>

        {activity.data && activity.data.length > 0 ? (
          <Section title="Recent activity">
            {activity.data.map((event) => (
              <NavRow
                key={event.id}
                title={readableAction(event.action)}
                subtitle={event.byAdmin ? "By an admin" : event.method ? event.method.charAt(0).toUpperCase() + event.method.slice(1) : undefined}
                value={formatDateTime(event.createdAt)}
              />
            ))}
          </Section>
        ) : null}
      </FormScreen>
    </>
  );
}
