import { Stack, useRouter } from "expo-router";
import { Pressable, Text } from "react-native";
import { useTheme } from "~/lib/theme";

/** Cancel / Save style text buttons for a sheet's header. */
export function HeaderTextButton({
  label,
  onPress,
  bold,
  disabled,
  destructive,
}: {
  label: string;
  onPress: () => void;
  bold?: boolean;
  disabled?: boolean;
  destructive?: boolean;
}) {
  const theme = useTheme();
  return (
    <Pressable accessibilityRole="button" disabled={disabled} hitSlop={10} onPress={onPress}>
      <Text
        style={{
          fontSize: 17,
          fontWeight: bold ? "600" : "400",
          color: disabled ? theme.tertiaryText : destructive ? theme.danger : theme.tint,
          paddingHorizontal: 4,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

/** A sheet's title with Cancel on the left and its confirm action on the right. */
export function SheetHeader({
  title,
  confirm,
  onConfirm,
  onCancel,
  disabled,
  busy,
  cancelLabel = "Cancel",
}: {
  title: string;
  confirm?: string;
  onConfirm?: () => void;
  onCancel?: () => void;
  disabled?: boolean;
  busy?: boolean;
  cancelLabel?: string;
}) {
  const router = useRouter();
  return (
    <Stack.Screen
      options={{
        title,
        headerLeft: () => <HeaderTextButton label={cancelLabel} onPress={() => (onCancel ? onCancel() : router.back())} />,
        headerRight: confirm
          ? () => (
              <HeaderTextButton label={busy ? `${confirm}…` : confirm} bold disabled={disabled || busy} onPress={() => onConfirm?.()} />
            )
          : undefined,
      }}
    />
  );
}
