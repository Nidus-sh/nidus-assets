import { api } from "@itam/convex/api";
import {
  buildCustomLabelSheet,
  buildZplLabels,
  code128Svg,
  DEFAULT_LABEL_TEMPLATE,
  EXTENDED_LABEL_SIZE_IDS,
  EXTENDED_LABEL_SIZES,
  labelQrSvg,
  type ExtendedLabelSizeId,
  type LabelTemplateConfig,
} from "@itam/shared";
import { Picker, RNHostView } from "@expo/ui";
import { File, Paths } from "expo-file-system";
import * as Print from "expo-print";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import * as Sharing from "expo-sharing";
import { useEffect, useMemo, useState } from "react";
import { View } from "react-native";
import { SvgXml } from "react-native-svg";
import { HeaderTextButton } from "~/components/sheet";
import { ActionRow, FormScreen, Note, Section, SectionFooter } from "~/components/ui";
import { useLive, useRun } from "~/lib/data";

/** A printable QR or Code128 label supporting DYMO, Zebra ZPL, Brother QL, and Avery sheets. */
export default function LabelSheet() {
  const { code, title, subtitle } = useLocalSearchParams<{ code: string; title?: string; subtitle?: string }>();
  const router = useRouter();
  const { run } = useRun();
  const settings = useLive(api.labelSettings.get, {});

  const template: LabelTemplateConfig = settings.data
    ? {
        defaultSizeId: settings.data.defaultSizeId,
        barcodeKind: settings.data.barcodeKind,
        showTag: settings.data.showTag,
        showName: settings.data.showName,
        showSerial: settings.data.showSerial,
        showModel: settings.data.showModel,
        showCompany: settings.data.showCompany,
        footerText: settings.data.footerText,
      }
    : DEFAULT_LABEL_TEMPLATE;
  const companyName = settings.data?.companyName ?? "";
  const [sizeId, setSizeId] = useState<ExtendedLabelSizeId>(template.defaultSizeId);

  useEffect(() => {
    if (settings.data?.defaultSizeId) {
      setSizeId(settings.data.defaultSizeId);
    }
  }, [settings.data?.defaultSizeId]);

  const effectiveTemplate = useMemo<LabelTemplateConfig>(
    () => ({ ...template, defaultSizeId: sizeId }),
    [template, sizeId],
  );
  const spec = EXTENDED_LABEL_SIZES[sizeId];
  const isZebra = spec.brand === "zebra";
  const barcodeSvg = useMemo(
    () => (effectiveTemplate.barcodeKind === "code128" ? code128Svg(code) : labelQrSvg(code)),
    [code, effectiveTemplate.barcodeKind],
  );

  const labelItem = useMemo(
    () => ({ payload: code, code, name: title ?? code, model: subtitle || undefined }),
    [code, title, subtitle],
  );

  const buildHtml = () => {
    const sheet = buildCustomLabelSheet({
      labels: [labelItem],
      sizeId,
      template: effectiveTemplate,
      companyName,
    });
    if (!sheet.ok) throw new Error(sheet.error);
    return sheet.html;
  };

  const buildZpl = () => {
    const res = buildZplLabels({
      labels: [labelItem],
      sizeId,
      template: effectiveTemplate,
      companyName,
    });
    if (!res.ok) throw new Error(res.error);
    return res.zpl;
  };

  return (
    <>
      <Stack.Screen options={{ title: "Label", headerRight: () => <HeaderTextButton label="Done" bold onPress={() => router.back()} /> }} />
      <FormScreen>
        <Section>
          <RNHostView matchContents>
            <View style={{ alignItems: "center", padding: 16, backgroundColor: "#fff", borderRadius: 12 }}>
              {barcodeSvg ? (
                <SvgXml
                  xml={barcodeSvg}
                  width={effectiveTemplate.barcodeKind === "code128" ? 240 : 180}
                  height={effectiveTemplate.barcodeKind === "code128" ? 80 : 180}
                />
              ) : null}
            </View>
          </RNHostView>
          <Picker selectedValue={sizeId} onValueChange={(value) => setSizeId(String(value) as ExtendedLabelSizeId)}>
            {EXTENDED_LABEL_SIZE_IDS.map((id) => (
              <Picker.Item key={id} label={`${EXTENDED_LABEL_SIZES[id].name} · ${EXTENDED_LABEL_SIZES[id].nominal}`} value={id} />
            ))}
          </Picker>
          <SectionFooter>
            <Note>
              {barcodeSvg
                ? `Scans as ${code} · ${effectiveTemplate.barcodeKind === "code128" ? "Code 128" : "QR"}`
                : "This code has characters a label can't hold."}
            </Note>
          </SectionFooter>
        </Section>
        {barcodeSvg ? (
          <Section>
            <ActionRow icon="print" label="Print" onPress={() => void run(() => Print.printAsync({ html: buildHtml() }), "Couldn't print")} />
            <ActionRow
              icon="share"
              label="Share as PDF"
              onPress={() =>
                void run(async () => {
                  const file = await Print.printToFileAsync({
                    html: buildHtml(),
                    width: Math.round((spec.sheet?.pageWidthIn ?? spec.widthIn) * 72),
                    height: Math.round((spec.sheet?.pageHeightIn ?? spec.heightIn) * 72),
                  });
                  await Sharing.shareAsync(file.uri, { mimeType: "application/pdf", dialogTitle: code });
                }, "Couldn't share")
              }
            />
            {isZebra ? (
              <ActionRow
                icon="download"
                label="Share Zebra ZPL file"
                onPress={() =>
                  void run(async () => {
                    const safeName = `${code.replace(/[^A-Za-z0-9._-]+/g, "-") || "label"}.zpl`;
                    const file = new File(Paths.cache, safeName);
                    if (file.exists) file.delete();
                    file.create();
                    file.write(buildZpl());
                    await Sharing.shareAsync(file.uri, { mimeType: "text/plain", dialogTitle: safeName });
                  }, "Couldn't export ZPL")
                }
              />
            ) : null}
          </Section>
        ) : null}
      </FormScreen>
    </>
  );
}
