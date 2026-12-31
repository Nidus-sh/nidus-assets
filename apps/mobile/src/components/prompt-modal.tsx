import { useEffect, useState } from "react";
import { Modal, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import { useTheme } from "~/lib/theme";

export function PromptModal({
  visible,
  title,
  message,
  placeholder,
  defaultValue = "",
  confirmLabel = "Save",
  cancelLabel = "Cancel",
  destructive = false,
  onConfirm,
  onCancel,
}: {
  visible: boolean;
  title: string;
  message?: string;
  placeholder?: string;
  defaultValue?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  onConfirm: (value: string) => void;
  onCancel: () => void;
}) {
  const theme = useTheme();
  const [value, setValue] = useState(defaultValue);

  useEffect(() => {
    if (visible) setValue(defaultValue);
  }, [visible, defaultValue]);

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onCancel}>
      <KeyboardAwareScrollView
        contentContainerStyle={styles.backdrop}
        keyboardShouldPersistTaps="handled"
      >
        <Pressable style={StyleSheet.absoluteFill} onPress={onCancel} />
        <View style={[styles.dialog, { backgroundColor: theme.elevated, borderColor: theme.separator }]}>
          <Text style={[styles.title, { color: theme.text }]} accessibilityRole="header">
            {title}
          </Text>
          {message ? <Text style={[styles.message, { color: theme.secondaryText }]}>{message}</Text> : null}
          <TextInput
            value={value}
            onChangeText={setValue}
            placeholder={placeholder}
            placeholderTextColor={theme.tertiaryText}
            autoFocus
            returnKeyType="done"
            onSubmitEditing={() => onConfirm(value)}
            style={[styles.input, { color: theme.text, backgroundColor: theme.fill, borderColor: theme.separator }]}
          />
          <View style={styles.actions}>
            <Pressable accessibilityRole="button" onPress={onCancel} hitSlop={8} style={styles.button}>
              <Text style={[styles.buttonText, { color: theme.secondaryText }]}>{cancelLabel}</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              onPress={() => onConfirm(value)}
              hitSlop={8}
              style={styles.button}
            >
              <Text style={[styles.buttonText, { color: destructive ? theme.danger : theme.tint, fontWeight: "700" }]}>
                {confirmLabel}
              </Text>
            </Pressable>
          </View>
        </View>
      </KeyboardAwareScrollView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flexGrow: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: 24,
    backgroundColor: "rgba(0, 0, 0, 0.45)",
  },
  dialog: {
    width: "100%",
    maxWidth: 400,
    borderRadius: 20,
    padding: 20,
    gap: 12,
    borderWidth: StyleSheet.hairlineWidth,
  },
  title: { fontSize: 19, fontWeight: "700" },
  message: { fontSize: 14, lineHeight: 20 },
  input: {
    fontSize: 16,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderWidth: StyleSheet.hairlineWidth,
  },
  actions: { flexDirection: "row", justifyContent: "flex-end", gap: 16, paddingTop: 4 },
  button: { paddingHorizontal: 8, paddingVertical: 6 },
  buttonText: { fontSize: 16, fontWeight: "600" },
});
