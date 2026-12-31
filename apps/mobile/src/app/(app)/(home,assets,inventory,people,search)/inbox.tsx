import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { Picker } from "@expo/ui";
import { Stack } from "expo-router";
import { useState } from "react";
import { Alert, Platform, View } from "react-native";
import { HeaderButton } from "~/components/header";
import { toolbarIcons } from "~/components/toolbar";
import { FormScreen, LoadMore, NavRow, Section } from "~/components/ui";
import { useLivePage, useMutation, useRun } from "~/lib/data";
import { relativeTime } from "~/lib/format";
import { linkTarget } from "~/lib/routes";
import { useTheme } from "~/lib/theme";
import { useOpenLink } from "~/lib/links";
import { ScreenOptions, useListColumn, useListRouter } from "~/lib/wide";

export { RouteError as ErrorBoundary } from "~/components/ui";

export default function InboxScreen() {
  const router = useListRouter();
  const theme = useTheme();
  const openLink = useOpenLink();
  const { run } = useRun();
  const inColumn = Boolean(useListColumn());
  const [view, setView] = useState<"all" | "unread">("all");
  const { results, status, loadMore } = useLivePage(api.notifications.inbox, { view }, { initialNumItems: 30 });
  const markRead = useMutation(api.notifications.markRead);
  const markUnread = useMutation(api.notifications.markUnread);
  const markAllRead = useMutation(api.notifications.markAllRead);
  const dismiss = useMutation(api.notifications.dismiss);
  const restore = useMutation(api.notifications.restore);

  const open = (row: (typeof results)[number]) => {
    const target = linkTarget(row.href);
    if (target) openLink(target);
    if (!row.isRead) void markRead({ notificationId: row.id as Id<"notifications"> });
  };
  const actions = (row: (typeof results)[number]) =>
    Alert.alert(row.title, row.body, [
      ...(linkTarget(row.href) ? [{ text: "Open", onPress: () => open(row) }] : []),
      {
        text: row.isRead ? "Mark unread" : "Mark read",
        onPress: () =>
          void run(() =>
            row.isRead
              ? markUnread({ notificationId: row.id as Id<"notifications"> })
              : markRead({ notificationId: row.id as Id<"notifications"> }),
          ),
      },
      {
        text: "Dismiss",
        style: "destructive",
        onPress: () =>
          void run(async () => {
            await dismiss({ notificationId: row.id as Id<"notifications"> });
            Alert.alert("Dismissed", row.title, [
              { text: "Undo", onPress: () => void run(() => restore({ notificationId: row.id as Id<"notifications"> })) },
              { text: "OK", style: "cancel" },
            ]);
          }),
      },
      { text: "Cancel", style: "cancel" },
    ]);

  const markAllBatches = () =>
    void run(async () => {
      for (let step = 0; step < 25; step += 1) {
        const res = await markAllRead({});
        if (!res.remaining) break;
      }
    });

  return (
    <>
      <ScreenOptions
        options={{ title: "Inbox", headerLargeTitle: false }}
        columnRight={() => (
          <View style={{ flexDirection: "row", gap: Platform.OS === "ios" ? 16 : 20 }}>
            <HeaderButton icon="settings" label="Notification settings" onPress={() => router.push("/notification-settings")} />
            <HeaderButton icon="check" label="Mark all read" onPress={markAllBatches} />
          </View>
        )}
      />
      {!inColumn ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Button icon={toolbarIcons.settings()} accessibilityLabel="Notification settings" onPress={() => router.push("/notification-settings")} />
          <Stack.Toolbar.Button icon={toolbarIcons.check()} accessibilityLabel="Mark all read" onPress={markAllBatches} />
        </Stack.Toolbar>
      ) : null}
      <FormScreen>
        <Section>
          <Picker selectedValue={view} onValueChange={(value) => setView(value as "all" | "unread")}>
            <Picker.Item label="All alerts" value="all" />
            <Picker.Item label="Unread only" value="unread" />
          </Picker>
        </Section>
        <Section>
          {results.map((row) => (
            <NavRow
              key={row.id}
              icon={row.severity === "urgent" ? "warning" : row.isRead ? "inbox" : "bell"}
              iconColor={row.severity === "urgent" ? theme.danger : row.isRead ? theme.secondaryText : theme.highlight}
              title={row.title}
              subtitle={`${row.body}\n${relativeTime(row.createdAt)}`}
              onPress={() => actions(row)}
            />
          ))}
          {status === "Exhausted" && results.length === 0 ? <NavRow title={view === "unread" ? "All caught up" : "No alerts"} /> : null}
          <LoadMore status={status} onLoad={() => loadMore(30)} />
        </Section>
      </FormScreen>
    </>
  );
}

