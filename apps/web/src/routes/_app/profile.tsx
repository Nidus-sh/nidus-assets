import { api } from "@itam/convex/api";
import { useMyAccess } from "~/components/access-gate";
import { createFileRoute, useNavigate, useRouterState } from "@tanstack/react-router";
import { useQuery } from "convex/react";
import {
  ActivitySection,
  PasskeysSection,
  PasswordSection,
  ProfileSection,
  SessionsSection,
  SettingsSection,
  TwoStepSection,
} from "~/components/account-settings";
import { DashboardCardsEditor } from "~/components/dashboard-cards-editor";
import { MyColorsForm } from "~/components/my-colors-form";
import { NotificationPreferences } from "~/components/notification-preferences";
import { Page, PageHeader } from "~/components/page-kit";
import { SettingsSection as FlushSettingsSection } from "~/components/settings-section";
import { Skeleton } from "~/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { useMyColors } from "~/lib/my-colors";

export const Route = createFileRoute("/_app/profile")({
  head: () => ({ meta: [{ title: "Profile · Nidus" }] }),
  component: ProfilePage,
});

type ProfileTab = "profile" | "colors" | "dashboard" | "notifications" | "security" | "sessions";

/** The tab lives in the URL hash so links like /profile#dashboard open it. Section ids map to their tab. */
const HASH_TO_TAB: Record<string, ProfileTab> = {
  profile: "profile",
  colors: "colors",
  dashboard: "dashboard",
  notifications: "notifications",
  digest: "notifications",
  security: "security",
  password: "security",
  "two-step": "security",
  passkeys: "security",
  sessions: "sessions",
  activity: "sessions",
};

function ProfilePage() {
  const access = useMyAccess();
  const security = useQuery(api.account.getMySecurity, {});
  const myColors = useMyColors();
  const navigate = useNavigate();
  const hash = useRouterState({ select: (state) => state.location.hash });

  if (!access?.user || security === undefined) {
    return (
      <Page>
        <PageHeader title="Profile" />
        <Skeleton className="h-40 w-full" />
      </Page>
    );
  }

  const requested = HASH_TO_TAB[hash] ?? "profile";
  const tab: ProfileTab = requested === "colors" && !myColors ? "profile" : requested;

  return (
    <Page className="max-w-5xl">
      <PageHeader title="Profile" description="Your name, colors, dashboard, alerts, how you sign in, and where you're signed in." />
      <Tabs
        value={tab}
        onValueChange={(value) => void navigate({ to: "/profile", hash: value, replace: true })}
        className="gap-6"
      >
        <TabsList className="w-full justify-start overflow-x-auto overflow-y-hidden [scrollbar-width:none] sm:w-auto">
          <TabsTrigger value="profile">Profile</TabsTrigger>
          {myColors ? <TabsTrigger value="colors">Colors</TabsTrigger> : null}
          <TabsTrigger value="dashboard">Dashboard</TabsTrigger>
          <TabsTrigger value="notifications">Notifications</TabsTrigger>
          <TabsTrigger value="security">Security</TabsTrigger>
          <TabsTrigger value="sessions">Sessions</TabsTrigger>
        </TabsList>

        <TabsContent value="profile">
          <ProfileSection
            displayName={access.user.displayName}
            email={security.email ?? access.user.email}
            roles={access.roles.map((role) => role.name)}
            companyName={access.company?.name ?? null}
            customName={access.user.customName}
            directoryDisplayName={access.user.directoryDisplayName}
          />
        </TabsContent>

        {myColors ? (
          <TabsContent value="colors">
            <SettingsSection
              id="colors"
              title="My colors"
              description="Only you see these colors, on every device you sign in on. Without your own colors you get the company branding. The app previews your changes until you save or leave this tab."
            >
              <MyColorsForm {...myColors} />
            </SettingsSection>
          </TabsContent>
        ) : null}

        <TabsContent value="dashboard">
          <FlushSettingsSection
            id="dashboard"
            flush
            title="Dashboard"
            description={<>Choose which sections appear on your dashboard. Saved for you in {access.company?.name ?? "this company"}.</>}
          >
            <DashboardCardsEditor />
          </FlushSettingsSection>
        </TabsContent>

        <TabsContent value="notifications">
          <NotificationPreferences />
        </TabsContent>

        <TabsContent value="security" className="flex flex-col gap-8">
          {security.passwordUser ? (
            <>
              <PasswordSection email={security.email} passwordSetAt={security.passwordSetAt} emailVerifiedAt={security.emailVerifiedAt} />
              <TwoStepSection enabledAt={security.totpEnabledAt} recoveryCodesLeft={security.recoveryCodesLeft} />
              <PasskeysSection passkeys={security.passkeys} />
            </>
          ) : (
            <SettingsSection title="Sign-in and security" description="Password, two-step verification, and passkeys.">
              <p className="text-sm">
                {access.company?.ssoAddonEnabled
                  ? "Your company signs in with Microsoft. Change your password and verification methods in your Microsoft account."
                  : "Your account does not sign in with a Nidus password, so there is nothing to manage here. Ask a company admin to set a password for you if you need one."}
              </p>
            </SettingsSection>
          )}
        </TabsContent>

        <TabsContent value="sessions" className="flex flex-col gap-8">
          <SessionsSection />
          <ActivitySection />
        </TabsContent>
      </Tabs>
    </Page>
  );
}
