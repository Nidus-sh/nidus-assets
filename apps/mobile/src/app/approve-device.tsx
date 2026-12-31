import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { Picker, Row } from "@expo/ui";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { SheetHeader } from "~/components/sheet";
import { ActionRow, ErrorNote, Field, FormScreen, InfoRow, Loading, Note, Section, SectionFooter } from "~/components/ui";
import { errorMessage, useLive, useMutation } from "~/lib/data";
import { pickCode } from "~/lib/scan-bus";

/** Approve a discovered device as a new asset, or link it to an existing asset by match or tag. */
export default function ApproveDeviceSheet() {
  const { id, bucket, externalId } = useLocalSearchParams<{ id: string; bucket: string; externalId?: string }>();
  const router = useRouter();
  const queue = useLive(api.discovery.queue, {
    bucket: (bucket ?? "new") as never,
    search: externalId?.trim() || undefined,
  });
  const categories = useLive(api.categories.list, {});
  const decide = useMutation(api.discovery.decide);
  const device = queue.data?.candidates.find((row) => row.id === id);

  const [mode, setMode] = useState<"create" | "link" | null>(null);
  const [categoryId, setCategoryId] = useState("");
  const [newTag, setNewTag] = useState("");
  const [linkTag, setLinkTag] = useState("");
  const [linkTagKey, setLinkTagKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const assetCategories = (categories.data?.categories ?? []).filter(
    (c) => (c.kind === "asset" || c.kind === "both") && !c.isArchived,
  );
  const effectiveMode = mode ?? (device?.proposedAssetId ? "link" : "create");
  const linking = effectiveMode === "link";

  useEffect(() => {
    if (!categoryId && assetCategories.length === 1) setCategoryId(assetCategories[0]!.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [categories.data]);

  if (!device) return <Loading />;

  const canConfirm = linking
    ? Boolean(linkTag.trim() || device.proposedAssetId)
    : Boolean(categoryId);

  return (
    <>
      <SheetHeader
        title="Approve device"
        confirm={linking ? "Link" : "Approve"}
        busy={busy}
        disabled={!canConfirm}
        onConfirm={() =>
          void (async () => {
            setBusy(true);
            setError(null);
            try {
              const candidateId = device.id as Id<"discoveryCandidates">;
              if (linking) {
                if (linkTag.trim()) {
                  await decide({
                    candidateId,
                    decision: "approve_link",
                    assetTag: linkTag.trim(),
                  });
                } else {
                  await decide({
                    candidateId,
                    decision: "approve_link",
                    assetId: device.proposedAssetId as Id<"assets">,
                  });
                }
              } else {
                await decide({
                  candidateId,
                  decision: "approve_create",
                  categoryId: categoryId as Id<"categories">,
                  assetTag: newTag.trim() || undefined,
                });
              }
              router.back();
              router.back();
            } catch (caught) {
              setError(errorMessage(caught));
            } finally {
              setBusy(false);
            }
          })()
        }
      />
      <FormScreen>
        <Section>
          <InfoRow label="Device" value={device.displayName} />
          {device.serialRaw ? <InfoRow label="Serial" value={device.serialRaw} /> : null}
        </Section>
        <Section>
          <Picker
            selectedValue={effectiveMode}
            onValueChange={(value) => setMode(value === "link" ? "link" : "create")}
          >
            <Picker.Item label="Create new asset" value="create" />
            <Picker.Item
              label={
                device.proposedAssetTag
                  ? `Link to existing (${device.proposedAssetTag})`
                  : "Link to existing asset"
              }
              value="link"
            />
          </Picker>
        </Section>
        {linking ? (
          <Section title="Existing asset">
            {device.proposedAssetTag && !linkTag.trim() ? (
              <InfoRow
                label="Suggested match"
                value={`${device.proposedAssetTag}${device.proposedAssetName ? ` · ${device.proposedAssetName}` : ""}`}
              />
            ) : null}
            <Row key={linkTagKey} spacing={8} alignment="center">
              <Field
                placeholder={
                  device.proposedAssetTag
                    ? "Or enter another asset tag"
                    : "Existing asset tag"
                }
                defaultValue={linkTag}
                autoCapitalize="characters"
                autoCorrect={false}
                onChangeText={setLinkTag}
              />
              <ActionRow
                icon="scan"
                label="Scan"
                onPress={() =>
                  void pickCode(router, "Scan asset tag").then((code) => {
                    if (!code) return;
                    setLinkTag(code);
                    setLinkTagKey((k) => k + 1);
                  })
                }
              />
            </Row>
            <SectionFooter>
              <Note>Link this discovered source record to an asset already in Nidus instead of creating a duplicate.</Note>
            </SectionFooter>
          </Section>
        ) : (
          <Section>
            <Picker selectedValue={categoryId} onValueChange={(value) => setCategoryId(String(value))}>
              <Picker.Item label="Category: choose…" value="" />
              {assetCategories.map((c) => (
                <Picker.Item key={c.id} label={`Category: ${c.name}`} value={c.id} />
              ))}
            </Picker>
            <Field
              placeholder="Asset tag (optional)"
              autoCapitalize="characters"
              autoCorrect={false}
              onChangeText={setNewTag}
            />
            <SectionFooter>
              <Note>Leave the tag empty to assign the next available tag automatically.</Note>
            </SectionFooter>
          </Section>
        )}
        <ErrorNote message={error} />
      </FormScreen>
    </>
  );
}
