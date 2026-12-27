import { Column, ListItem, Row, Text } from "@expo/ui";
import { ASSET_STATUS_LABELS, type AssetStatus } from "@itam/shared";
import { statusColor, useTheme } from "~/lib/theme";
import { Pill, selectedRowModifiers, useAndroidRowProps } from "./ui";

/** One asset in a list: name and status, tag and category, who or where holds it. */
export function AssetRow({
  asset,
  onPress,
  selected,
}: {
  asset: {
    name: string;
    assetTag: string;
    status: string;
    categoryName?: string | null;
    assigneeName?: string | null;
    locationName?: string | null;
    scheduledCheckout?: { assigneeName: string; startDay: string } | null;
    isArchived?: boolean;
  };
  onPress?: () => void;
  /** Highlighted: shown beside the list (wide layout). */
  selected?: boolean;
}) {
  const theme = useTheme();
  const androidRow = useAndroidRowProps(onPress, selected);
  const detail = [asset.assetTag, asset.categoryName, asset.isArchived ? "Archived" : null].filter(Boolean).join(" · ");
  const holder =
    asset.assigneeName ??
    (asset.scheduledCheckout ? `Held for ${asset.scheduledCheckout.assigneeName}` : null) ??
    asset.locationName;
  return (
    <ListItem
      onPress={androidRow ? undefined : onPress}
      colors={androidRow?.colors}
      modifiers={androidRow ? androidRow.modifiers : selectedRowModifiers(selected, theme.tint)}
      trailing={<Pill label={ASSET_STATUS_LABELS[asset.status as AssetStatus] ?? asset.status} color={statusColor(theme, asset.status)} />}
      supportingText={
        <Column spacing={2}>
          <Text textStyle={{ color: theme.secondaryText, fontSize: 13 }} numberOfLines={1}>
            {detail}
          </Text>
          {holder ? (
            <Text textStyle={{ color: theme.secondaryText, fontSize: 13 }} numberOfLines={1}>
              {holder}
            </Text>
          ) : null}
        </Column>
      }
    >
      <Row>
        <Text textStyle={{ color: theme.text, fontWeight: "500" }} numberOfLines={1}>
          {asset.name}
        </Text>
      </Row>
    </ListItem>
  );
}
(AssetRow as { __selfStyledRow?: boolean }).__selfStyledRow = true;
