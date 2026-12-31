import {
  Button,
  Column,
  FieldGroup,
  Host,
  Icon,
  List,
  ListItem,
  Picker,
  type PickerItemValue,
  type PickerProps,
  Row,
  Spacer,
  Text,
  TextInput,
  type TextInputProps,
} from "@expo/ui";
import {
  Box,
  Column as ComposeColumn,
  ExposedDropdownMenu,
  ExposedDropdownMenuBox,
  LazyColumn,
  SelectableDropdownMenuItem,
  Text as ComposeText,
} from "@expo/ui/jetpack-compose";
import {
  background,
  clickable,
  clip,
  fillMaxSize,
  fillMaxWidth,
  menuAnchor,
  padding,
  scrollDismissesKeyboard as composeScrollDismissesKeyboard,
  semantics,
  Shapes,
  size as composeSize,
  weight,
} from "@expo/ui/jetpack-compose/modifiers";
import { listRowBackground, scrollDismissesKeyboard } from "@expo/ui/swift-ui/modifiers";
import {
  Children,
  cloneElement,
  type ComponentProps,
  createContext,
  Fragment,
  isValidElement,
  type ReactNode,
  useContext,
  useState,
} from "react";
import { ActivityIndicator, Platform, View } from "react-native";
import { useTheme, withAlpha } from "~/lib/theme";
import { type IconKey, icons } from "./icons";

/**
 * Screen building blocks on Expo UI's universal components: SwiftUI on iOS
 * (Form, List, Button) and Jetpack Compose (Material 3) on Android. One
 * `Host` per screen; everything inside it is native.
 */

const ios = Platform.OS === "ios";

/** A full-screen native host themed with the brand tint. */
export function Screen({ children }: { children: ReactNode }) {
  const theme = useTheme();
  return (
    <Host
      style={{ flex: 1, backgroundColor: theme.groupedBackground }}
      seedColor={theme.tint}
      colorScheme={theme.dark ? "dark" : "light"}
      useViewportSizeMeasurement
    >
      {children}
    </Host>
  );
}

/** Dragging a form down puts the keyboard away, like Settings and Mail. */
const dismissKeyboardOnScroll = [ios ? scrollDismissesKeyboard("interactively") : composeScrollDismissesKeyboard()];

type RowPosition = "only" | "leading" | "middle" | "trailing";
const AndroidRowPositionContext = createContext<RowPosition | null>(null);
const AndroidInlineRowContext = createContext(false);

function rowPosition(index: number, total: number): RowPosition {
  if (total <= 1) return "only";
  if (index === 0) return "leading";
  if (index === total - 1) return "trailing";
  return "middle";
}

function cornerRadii(position: RowPosition) {
  const full = 18;
  const small = 4;
  switch (position) {
    case "only":
      return { topStart: full, topEnd: full, bottomStart: full, bottomEnd: full };
    case "leading":
      return { topStart: full, topEnd: full, bottomStart: small, bottomEnd: small };
    case "trailing":
      return { topStart: small, topEnd: small, bottomStart: full, bottomEnd: full };
    case "middle":
      return { topStart: small, topEnd: small, bottomStart: small, bottomEnd: small };
  }
}

function AndroidFormBody({ children }: { children: ReactNode }) {
  const theme = useTheme();
  return (
    <LazyColumn
      verticalArrangement={{ spacedBy: 20 }}
      contentPadding={{ start: 16, end: 16, top: 16, bottom: 24 }}
      modifiers={[fillMaxSize(), background(theme.groupedBackground), composeScrollDismissesKeyboard()]}
    >
      {children}
    </LazyColumn>
  );
}

/** A grouped settings-style screen: SwiftUI `Form` / Material grouped list. */
export function FormScreen({ children }: { children: ReactNode }) {
  return (
    <Screen>
      {ios ? (
        <FieldGroup modifiers={dismissKeyboardOnScroll}>{children}</FieldGroup>
      ) : (
        <AndroidFormBody>{children}</AndroidFormBody>
      )}
    </Screen>
  );
}

/** A virtualized list screen with pull to refresh. */
export function ListScreen({ children, onRefresh }: { children: ReactNode; onRefresh?: () => Promise<void> }) {
  return (
    <Screen>
      <List onRefresh={onRefresh}>{children}</List>
    </Screen>
  );
}

export const SectionHeader = FieldGroup.SectionHeader;
export const SectionFooter = FieldGroup.SectionFooter;

function extractSectionSlots(children: ReactNode) {
  let header: ReactNode = null;
  let footer: ReactNode = null;
  const rows: ReactNode[] = [];
  const walk = (node: ReactNode) => {
    Children.forEach(node, (child) => {
      if (child == null || typeof child === "boolean") return;
      if (isValidElement<{ children?: ReactNode }>(child)) {
        if (child.type === SectionHeader) {
          header = child.props.children;
          return;
        }
        if (child.type === SectionFooter) {
          footer = child.props.children;
          return;
        }
        if (child.type === Fragment) {
          walk(child.props.children);
          return;
        }
      }
      rows.push(child);
    });
  };
  walk(children);
  return { header, footer, rows };
}

function isStandaloneButton(node: ReactNode) {
  return isValidElement(node) && (node.type === PrimaryButton || node.type === Button);
}

function extractPickerOptions(children: ReactNode): { label: string; value: PickerItemValue }[] {
  const options: { label: string; value: PickerItemValue }[] = [];
  const walk = (node: ReactNode) => {
    Children.forEach(node, (child) => {
      if (child == null || typeof child === "boolean") return;
      if (isValidElement<{ label?: string; value?: PickerItemValue; children?: ReactNode }>(child)) {
        if (child.type === Fragment) {
          walk(child.props.children);
          return;
        }
        if (child.type === Picker.Item && typeof child.props.label === "string" && child.props.value !== undefined) {
          options.push({ label: child.props.label, value: child.props.value });
        }
      }
    });
  };
  walk(children);
  return options;
}

/** Full-width rounded dropdown row on Android, matching the rest of our Material grouped list. */
function AndroidPickerRow<T extends PickerItemValue>({
  selectedValue,
  onValueChange,
  enabled = true,
  accessibilityLabel,
  children,
}: PickerProps<T>) {
  const theme = useTheme();
  const position = useContext(AndroidRowPositionContext) ?? "only";
  const [expanded, setExpanded] = useState(false);
  const items = extractPickerOptions(children);
  const selectedLabel = items.find((item) => item.value === selectedValue)?.label ?? "";

  return (
    <ExposedDropdownMenuBox
      expanded={expanded}
      onExpandedChange={enabled ? setExpanded : undefined}
      modifiers={[fillMaxWidth()]}
    >
      <ListItem
        colors={{ containerColor: theme.card }}
        modifiers={[
          fillMaxWidth(),
          clip(Shapes.RoundedCorner(cornerRadii(position))),
          menuAnchor("primaryNotEditable", enabled),
          ...(accessibilityLabel ? [semantics({ contentDescription: accessibilityLabel })] : []),
        ]}
        trailing={
          <Box contentAlignment="center" modifiers={[composeSize(20, 20)]}>
            <Icon
              name={icons.chevronDown}
              size={20}
              color={enabled ? theme.secondaryText : theme.tertiaryText}
            />
          </Box>
        }
      >
        <Text
          textStyle={{ color: enabled ? theme.text : theme.tertiaryText }}
          numberOfLines={1}
        >
          {selectedLabel}
        </Text>
      </ListItem>
      <ExposedDropdownMenu
        expanded={expanded}
        onDismissRequest={() => setExpanded(false)}
        containerColor={theme.elevated}
      >
        {items.map((item) => (
          <SelectableDropdownMenuItem
            key={String(item.value)}
            selected={item.value === selectedValue}
            colors={{ containerColor: "transparent" }}
            onClick={
              enabled
                ? () => {
                    onValueChange(item.value as T);
                    setExpanded(false);
                  }
                : undefined
            }
          >
            <SelectableDropdownMenuItem.Text>
              <ComposeText color={theme.text}>{item.label}</ComposeText>
            </SelectableDropdownMenuItem.Text>
            <SelectableDropdownMenuItem.SelectedLeadingIcon>
              <Icon name={icons.check} size={20} color={theme.tint} />
            </SelectableDropdownMenuItem.SelectedLeadingIcon>
          </SelectableDropdownMenuItem>
        ))}
      </ExposedDropdownMenu>
    </ExposedDropdownMenuBox>
  );
}

/** Cross-platform single-select row: native Picker on iOS, full-width Material menu row on Android. */
export function SelectPicker<T extends PickerItemValue>(props: PickerProps<T>) {
  return ios ? <Picker {...props} /> : <AndroidPickerRow {...props} />;
}
(SelectPicker as { __selfStyledRow?: boolean }).__selfStyledRow = true;

function isSelfStyledRow(node: ReactNode) {
  if (!isValidElement(node)) return false;
  if (node.type === NavRow || node.type === InfoRow || node.type === ActionRow || node.type === SelectPicker) return true;
  const fn = node.type as { __selfStyledRow?: boolean; name?: string; displayName?: string };
  return Boolean(fn.__selfStyledRow || fn.name === "AssetRow" || fn.displayName === "AssetRow");
}

function AndroidSection({ children, title, hidden }: ComponentProps<typeof FieldGroup.Section>) {
  const theme = useTheme();
  if (hidden) return null;
  const { header, footer, rows } = extractSectionSlots(children);

  // Split rows into standalone buttons (no card wrapper) and grouped card runs so corner radii match cleanly.
  const groups: ({ kind: "button"; node: ReactNode } | { kind: "cards"; nodes: ReactNode[] })[] = [];
  for (const row of rows) {
    if (isStandaloneButton(row)) {
      groups.push({ kind: "button", node: row });
    } else {
      const prev = groups[groups.length - 1];
      if (prev && prev.kind === "cards") prev.nodes.push(row);
      else groups.push({ kind: "cards", nodes: [row] });
    }
  }

  return (
    <ComposeColumn verticalArrangement={{ spacedBy: 8 }} modifiers={[fillMaxWidth()]}>
      {header ? (
        <ComposeColumn modifiers={[fillMaxWidth(), padding(4, 0, 4, 4)]}>{header}</ComposeColumn>
      ) : title ? (
        <ComposeColumn modifiers={[fillMaxWidth(), padding(12, 0, 12, 2)]}>
          <ComposeText color={theme.secondaryText} style={{ typography: "titleSmall" }}>
            {title}
          </ComposeText>
        </ComposeColumn>
      ) : null}
      {groups.map((group, groupIndex) =>
        group.kind === "button" ? (
          <ComposeColumn key={groupIndex} modifiers={[fillMaxWidth()]}>
            {group.node}
          </ComposeColumn>
        ) : (
          <ComposeColumn key={groupIndex} verticalArrangement={{ spacedBy: 2 }} modifiers={[fillMaxWidth()]}>
            {group.nodes.map((child, index) => {
              const pos = rowPosition(index, group.nodes.length);
              if (isValidElement<ComponentProps<typeof ListItem>>(child) && child.type === ListItem) {
                const { onPress, modifiers, colors: itemColors } = child.props;
                return cloneElement(child, {
                  key: index,
                  onPress: undefined,
                  colors: { containerColor: theme.card, ...itemColors },
                  modifiers: [
                    fillMaxWidth(),
                    clip(Shapes.RoundedCorner(cornerRadii(pos))),
                    ...(onPress ? [clickable(onPress)] : []),
                    ...(modifiers ?? []),
                  ],
                });
              }
              if (isValidElement<PickerProps<PickerItemValue>>(child) && child.type === Picker) {
                return (
                  <AndroidRowPositionContext.Provider key={index} value={pos}>
                    <AndroidPickerRow {...child.props} />
                  </AndroidRowPositionContext.Provider>
                );
              }
              if (isSelfStyledRow(child)) {
                return (
                  <AndroidRowPositionContext.Provider key={index} value={pos}>
                    {child}
                  </AndroidRowPositionContext.Provider>
                );
              }
              const isHorizontalRow = isValidElement(child) && child.type === Row;
              return (
                <ComposeColumn
                  key={index}
                  modifiers={[
                    fillMaxWidth(),
                    clip(Shapes.RoundedCorner(cornerRadii(pos))),
                    background(theme.card),
                    padding(16, 6, 16, 6),
                  ]}
                >
                  {isHorizontalRow ? (
                    <AndroidInlineRowContext.Provider value={true}>{child}</AndroidInlineRowContext.Provider>
                  ) : (
                    child
                  )}
                </ComposeColumn>
              );
            })}
          </ComposeColumn>
        ),
      )}
      {footer ? <ComposeColumn modifiers={[fillMaxWidth(), padding(12, 2, 12, 0)]}>{footer}</ComposeColumn> : null}
    </ComposeColumn>
  );
}

export const Section = ios ? FieldGroup.Section : AndroidSection;

export function Glyph({ name, color, size = 20 }: { name: IconKey; color?: string; size?: number }) {
  const theme = useTheme();
  return <Icon name={icons[name]} size={size} color={color ?? theme.tint} />;
}

/** The brand-tinted background of a list row whose record is shown beside the list. */
export function selectedRowModifiers(selected: boolean | undefined, tint: string) {
  if (!selected || !ios) return undefined;
  return [listRowBackground(`${tint}38`)];
}

export function useAndroidRowProps(onPress?: () => void, selected?: boolean) {
  const position = useContext(AndroidRowPositionContext);
  const theme = useTheme();
  if (ios || !position) return null;
  return {
    colors: {
      containerColor: selected ? withAlpha(theme.tint, theme.dark ? 0.3 : 0.16) : theme.card,
    },
    modifiers: [
      fillMaxWidth(),
      clip(Shapes.RoundedCorner(cornerRadii(position))),
      ...(onPress ? [clickable(onPress)] : []),
    ],
  };
}

/** A tappable row that opens something. */
export function NavRow({
  icon,
  iconColor,
  title,
  subtitle,
  value,
  onPress,
  destructive,
  selected,
}: {
  icon?: IconKey;
  iconColor?: string;
  title: string;
  subtitle?: string;
  value?: string;
  onPress?: () => void;
  destructive?: boolean;
  /** Highlighted: its record is shown beside the list (wide layout). */
  selected?: boolean;
}) {
  const theme = useTheme();
  const androidRow = useAndroidRowProps(onPress, selected);
  const trailing =
    value || (onPress && ios) ? (
      <Row spacing={6} alignment="center">
        {value ? (
          <Text textStyle={{ color: theme.secondaryText }} numberOfLines={1}>
            {value}
          </Text>
        ) : null}
        {onPress && ios ? <Icon name={icons.chevronRight} size={13} color={theme.tertiaryText} /> : null}
      </Row>
    ) : undefined;
  return (
    <ListItem
      onPress={androidRow ? undefined : onPress}
      colors={androidRow?.colors}
      modifiers={androidRow ? androidRow.modifiers : selectedRowModifiers(selected, theme.tint)}
      leading={
        icon ? (
          ios ? (
            <Icon name={icons[icon]} size={20} color={iconColor ?? theme.tint} style={{ width: 28 }} />
          ) : (
            <Box contentAlignment="center" modifiers={[composeSize(28, 20)]}>
              <Icon name={icons[icon]} size={20} color={iconColor ?? theme.tint} />
            </Box>
          )
        ) : undefined
      }
      trailing={trailing}
      supportingText={subtitle}
    >
      <Text textStyle={{ color: destructive ? theme.danger : theme.text }} numberOfLines={2}>
        {title}
      </Text>
    </ListItem>
  );
}

/** A label with its value, like SwiftUI's `LabeledContent`. */
export function InfoRow({ label, value, onPress }: { label: string; value?: string | null; onPress?: () => void }) {
  const theme = useTheme();
  const androidRow = useAndroidRowProps(onPress);
  const displayValue = value?.trim() ? value : "—";
  // Material 3 ListItem gives trailingContent its full intrinsic width first, squeezing long values into narrow labels.
  const stackValue = !ios && displayValue.length > 22;
  return (
    <ListItem
      onPress={androidRow ? undefined : onPress}
      colors={androidRow?.colors}
      modifiers={androidRow?.modifiers}
      supportingText={
        stackValue ? (
          <Text textStyle={{ color: onPress ? theme.tint : theme.secondaryText }} numberOfLines={3}>
            {displayValue}
          </Text>
        ) : undefined
      }
      trailing={
        stackValue ? undefined : (
          <Text textStyle={{ color: onPress ? theme.tint : theme.secondaryText, textAlign: "right" }} numberOfLines={2}>
            {displayValue}
          </Text>
        )
      }
    >
      <Text textStyle={{ color: theme.text }}>{label}</Text>
    </ListItem>
  );
}

/** A text field row. Uncontrolled: pass `defaultValue` and read `onChangeText`. */
export function Field(props: TextInputProps & { label?: string }) {
  const theme = useTheme();
  const inInlineRow = useContext(AndroidInlineRowContext);
  const { label, modifiers, style, ...input } = props;
  if (!ios) {
    const fieldModifiers = [...(inInlineRow && !label ? [weight(1)] : [fillMaxWidth()]), ...(modifiers ?? [])];
    const androidInput = (
      <TextInput
        placeholderTextColor={theme.tertiaryText}
        textStyle={{ color: theme.text, fontSize: 17 }}
        style={{ paddingVertical: label ? 4 : 10, paddingHorizontal: inInlineRow ? 4 : 0, ...style }}
        {...input}
        modifiers={fieldModifiers}
        placeholder={input.placeholder ?? label}
        accessibilityLabel={input.accessibilityLabel ?? label}
      />
    );
    if (!label) return androidInput;
    return (
      <ComposeColumn modifiers={[...(inInlineRow ? [weight(1)] : [fillMaxWidth()]), padding(0, 4, 0, 4)]}>
        <ComposeText color={theme.secondaryText} style={{ typography: "labelMedium" }}>
          {label}
        </ComposeText>
        {androidInput}
      </ComposeColumn>
    );
  }
  const field = (
    <TextInput
      placeholderTextColor={theme.tertiaryText}
      textStyle={{ color: theme.text, fontSize: 17 }}
      style={style}
      {...input}
      modifiers={modifiers}
      placeholder={input.placeholder ?? label}
      accessibilityLabel={input.accessibilityLabel ?? label}
    />
  );
  if (!label) return field;
  return (
    <Row spacing={12} alignment="center">
      <Text textStyle={{ color: theme.text }}>{label}</Text>
      <Spacer />
      {field}
    </Row>
  );
}

export function PrimaryButton({ label, onPress, disabled }: { label: string; onPress: () => void; disabled?: boolean }) {
  return (
    <Button
      label={label}
      onPress={onPress}
      disabled={disabled}
      variant="filled"
      style={{ width: "100%" }}
      modifiers={ios ? undefined : [fillMaxWidth()]}
    />
  );
}

export function ActionRow({
  label,
  onPress,
  destructive,
  disabled,
  icon,
}: {
  label: string;
  onPress: () => void;
  destructive?: boolean;
  disabled?: boolean;
  icon?: IconKey;
}) {
  const theme = useTheme();
  const inInlineRow = useContext(AndroidInlineRowContext);
  const androidRow = useAndroidRowProps(disabled ? undefined : onPress);
  if (!ios && inInlineRow) {
    const tintColor = disabled ? theme.tertiaryText : destructive ? theme.danger : theme.tint;
    return (
      <Row
        spacing={6}
        alignment="center"
        onPress={disabled ? undefined : onPress}
        disabled={disabled}
        style={{ paddingHorizontal: label ? 10 : 6, paddingVertical: 8 }}
      >
        {icon ? <Icon name={icons[icon]} size={20} color={tintColor} /> : null}
        {label ? <Text textStyle={{ color: tintColor, fontWeight: "600" }}>{label}</Text> : null}
      </Row>
    );
  }
  return (
    <ListItem
      onPress={androidRow ? undefined : disabled ? undefined : onPress}
      colors={androidRow?.colors}
      modifiers={androidRow?.modifiers}
      leading={
        icon ? (
          ios ? (
            <Icon name={icons[icon]} size={20} color={destructive ? theme.danger : theme.tint} style={{ width: 28 }} />
          ) : (
            <Box contentAlignment="center" modifiers={[composeSize(28, 20)]}>
              <Icon name={icons[icon]} size={20} color={destructive ? theme.danger : theme.tint} />
            </Box>
          )
        ) : undefined
      }
    >
      <Text textStyle={{ color: disabled ? theme.tertiaryText : destructive ? theme.danger : theme.tint }}>{label}</Text>
    </ListItem>
  );
}

/** Small explanatory text under a form section. */
export function Note({ children, tone }: { children: string; tone?: "danger" | "secondary" }) {
  const theme = useTheme();
  return (
    <Text textStyle={{ color: tone === "danger" ? theme.danger : theme.secondaryText, fontSize: 13 }}>{children}</Text>
  );
}

/** Loading spinner for a screen whose first query has not answered yet. */
export function Loading() {
  const theme = useTheme();
  return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: theme.groupedBackground }}>
      <ActivityIndicator color={theme.tint} />
    </View>
  );
}

/** Empty, error or "not allowed" state, centered on the screen. */
export function Message({
  icon = "info",
  title,
  message,
  actionLabel,
  onAction,
}: {
  icon?: IconKey;
  title: string;
  message?: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  const theme = useTheme();
  return (
    <Screen>
      <Column alignment="center" spacing={12} style={{ padding: 32 }}>
        <Spacer />
        <Icon name={icons[icon]} size={44} color={theme.secondaryText} />
        <Text textStyle={{ fontSize: 20, fontWeight: "600", color: theme.text, textAlign: "center" }}>{title}</Text>
        {message ? (
          <Text textStyle={{ color: theme.secondaryText, textAlign: "center" }}>{message}</Text>
        ) : null}
        {actionLabel && onAction ? <Button label={actionLabel} onPress={onAction} variant="outlined" /> : null}
        <Spacer />
      </Column>
    </Screen>
  );
}

/** An empty list's message, drawn inside its section so it never covers the controls above it. */
export function EmptyState({ icon = "info", title, message }: { icon?: IconKey; title: string; message?: string }) {
  const theme = useTheme();
  return (
    <Column alignment="center" spacing={8} style={{ paddingVertical: 24, paddingHorizontal: 16 }}>
      <Icon name={icons[icon]} size={36} color={theme.secondaryText} />
      <Text textStyle={{ fontSize: 17, fontWeight: "600", color: theme.text, textAlign: "center" }}>{title}</Text>
      {message ? <Text textStyle={{ color: theme.secondaryText, textAlign: "center" }}>{message}</Text> : null}
    </Column>
  );
}

/** A colored capsule label (asset status, receipt state…). */
export function Pill({ label, color }: { label: string; color: string }) {
  return (
    <Text
      textStyle={{ color, fontSize: 12, fontWeight: "600" }}
      style={{ paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, backgroundColor: withAlpha(color, 0.15) }}
    >
      {label}
    </Text>
  );
}

/** Route-level error boundary: export it from a route file (`export { RouteError as ErrorBoundary }`). */
export function RouteError({ error, retry }: { error: Error; retry: () => Promise<void> }) {
  const { errorMessage } = require("~/lib/data") as typeof import("~/lib/data");
  return (
    <Message
      icon="warning"
      title="Couldn't load"
      message={errorMessage(error)}
      actionLabel="Try again"
      onAction={() => void retry()}
    />
  );
}

/** Loads the next page when it scrolls into view or is tapped (put it after a paginated list's rows). */
export function LoadMore({ status, onLoad }: { status: string; onLoad: () => void }) {
  const theme = useTheme();
  if (status === "Exhausted") return null;
  const canLoad = status === "CanLoadMore";
  return (
    <Row onAppear={canLoad ? onLoad : undefined} onPress={canLoad ? onLoad : undefined} style={{ paddingVertical: 8 }}>
      <Spacer />
      <Text textStyle={{ color: canLoad ? theme.tint : theme.secondaryText, fontSize: 13, fontWeight: canLoad ? "600" : "400" }}>
        {canLoad ? "Load more" : "Loading…"}
      </Text>
      <Spacer />
    </Row>
  );
}

/** A failed save, shown as red text at the bottom of a form. */
export function ErrorNote({ message }: { message: string | null | undefined }) {
  if (!message) return null;
  return (
    <Section>
      <SectionFooter>
        <Note tone="danger">{message}</Note>
      </SectionFooter>
    </Section>
  );
}
