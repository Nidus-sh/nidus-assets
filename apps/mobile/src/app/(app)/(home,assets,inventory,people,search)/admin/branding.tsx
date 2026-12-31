import { api } from "@itam/convex/api";
import { checkFaviconFile } from "@itam/shared";
import { RNHostView, Switch } from "@expo/ui";
import * as DocumentPicker from "expo-document-picker";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import * as ImagePicker from "expo-image-picker";
import { Stack } from "expo-router";
import { useEffect, useState } from "react";
import { Alert, Pressable, ScrollView, Text, View } from "react-native";
import { BrandMark } from "~/components/header";
import { ActionRow, ErrorNote, Field, FormScreen, Note, RouteError, Section, SectionFooter } from "~/components/ui";
import { errorMessage, useMutation } from "~/lib/data";
import { uploadToSignedUrl } from "~/lib/files";
import { useSession } from "~/lib/session";
import { ACCENT_PRESETS, foregroundOn, NIDUS_ACCENT, NIDUS_PRIMARY, parseHex, PRIMARY_PRESETS, toHex, useTheme } from "~/lib/theme";

export { RouteError as ErrorBoundary };

const normalize = (hex: string | null | undefined) => {
  const rgb = parseHex(hex);
  return rgb ? toHex(rgb) : null;
};

export default function AdminBrandingScreen() {
  const { access } = useSession();
  const theme = useTheme();
  const company = access?.company;
  const updateBranding = useMutation(api.tenants.updateBranding);
  const generateLogoUploadUrl = useMutation(api.tenants.generateLogoUploadUrl);
  const setLogo = useMutation(api.tenants.setLogo);
  const removeLogo = useMutation(api.tenants.removeLogo);
  const setLogoBackground = useMutation(api.tenants.setLogoBackground);
  const setFavicon = useMutation(api.tenants.setFavicon);
  const removeFavicon = useMutation(api.tenants.removeFavicon);
  const setFaviconOptions = useMutation(api.tenants.setFaviconOptions);

  const [name, setName] = useState(company?.name ?? "");
  const [brandName, setBrandName] = useState(company?.brandName ?? "");
  const [primary, setPrimary] = useState(normalize(company?.primaryColor) ?? NIDUS_PRIMARY);
  const [accent, setAccent] = useState(normalize(company?.accentColor) ?? NIDUS_ACCENT);
  const [formKey, setFormKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!company || name) return;
    setName(company.name);
    setBrandName(company.brandName);
    setPrimary(normalize(company.primaryColor) ?? NIDUS_PRIMARY);
    setAccent(normalize(company.accentColor) ?? NIDUS_ACCENT);
    setFormKey((k) => k + 1);
  }, [company, name]);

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

  async function pickLogo() {
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) {
      setError("Turn on Photos for Nidus in Settings.");
      return;
    }
    const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], quality: 1 });
    if (result.canceled) return;
    const picked = result.assets[0];
    await act(async () => {
      const ctx = ImageManipulator.manipulate(picked.uri);
      const longest = Math.max(picked.width ?? 0, picked.height ?? 0);
      if (longest > 512) {
        ctx.resize((picked.width ?? 0) >= (picked.height ?? 0) ? { width: 512 } : { height: 512 });
      }
      const rendered = await ctx.renderAsync();
      const saved = await rendered.saveAsync({ format: SaveFormat.PNG });
      const uploadUrl = await generateLogoUploadUrl({});
      const storageId = await uploadToSignedUrl(uploadUrl, saved.uri, "image/png");
      await setLogo({ storageId });
    }, "Logo saved.");
  }

  async function pickFavicon() {
    const picked = await DocumentPicker.getDocumentAsync({
      type: ["image/png", "image/svg+xml", "image/x-icon", "image/vnd.microsoft.icon"],
      copyToCacheDirectory: true,
    });
    if (picked.canceled || !picked.assets[0]) return;
    const file = picked.assets[0];
    const checked = checkFaviconFile({
      name: file.name,
      contentType: file.mimeType,
      size: file.size ?? 0,
    });
    if (!checked.ok) {
      setError(checked.message);
      return;
    }
    await act(async () => {
      const uploadUrl = await generateLogoUploadUrl({});
      const storageId = await uploadToSignedUrl(uploadUrl, file.uri, checked.contentType);
      const res = await setFavicon({ storageId });
      if (!res.ok) throw new Error(res.message);
    }, "Favicon saved.");
  }

  const swatches = (hexes: string[], selected: string, pick: (hex: string) => void) => (
    <RNHostView matchContents>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 10, paddingVertical: 4 }}>
        {hexes.map((hex) => (
          <Pressable
            key={hex}
            accessibilityRole="button"
            accessibilityLabel={`Color ${hex}`}
            accessibilityState={{ selected: hex === selected }}
            onPress={() => {
              pick(hex);
              setFormKey((k) => k + 1);
            }}
            style={{
              width: 34,
              height: 34,
              borderRadius: 17,
              backgroundColor: hex,
              alignItems: "center",
              justifyContent: "center",
              borderWidth: 1,
              borderColor: theme.separator,
            }}
          >
            {hex === selected ? <Text style={{ color: toHex(foregroundOn(parseHex(hex)!)), fontWeight: "700" }}>✓</Text> : null}
          </Pressable>
        ))}
      </ScrollView>
    </RNHostView>
  );

  return (
    <>
      <Stack.Screen options={{ title: "Branding" }} />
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
          <RNHostView matchContents>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 4 }}>
              <BrandMark size={52} />
              <View style={{ flex: 1 }}>
                <Text style={{ color: theme.text, fontSize: 17, fontWeight: "600" }}>{brandName || "Brand name"}</Text>
                <Text style={{ color: theme.secondaryText, fontSize: 13 }}>{`${company?.slug ?? ""}.nidus.sh`}</Text>
              </View>
            </View>
          </RNHostView>
        </Section>

        <Section title="Names">
          <Field key={`name-${formKey}`} label="Company name" defaultValue={name} onChangeText={setName} />
          <Field key={`brand-${formKey}`} label="Brand name" defaultValue={brandName} onChangeText={setBrandName} />
        </Section>

        <Section title="Primary color">
          {swatches(PRIMARY_PRESETS, primary, setPrimary)}
          <Field
            key={`primary-${formKey}`}
            label="Hex"
            defaultValue={primary}
            autoCapitalize="none"
            autoCorrect={false}
            onChangeText={(text) => {
              const parsed = normalize(text);
              if (parsed) setPrimary(parsed);
            }}
          />
        </Section>

        <Section title="Accent color">
          {swatches(ACCENT_PRESETS, accent, setAccent)}
          <Field
            key={`accent-${formKey}`}
            label="Hex"
            defaultValue={accent}
            autoCapitalize="none"
            autoCorrect={false}
            onChangeText={(text) => {
              const parsed = normalize(text);
              if (parsed) setAccent(parsed);
            }}
          />
          <ActionRow
            label={busy ? "Saving…" : "Save branding"}
            disabled={busy || !name.trim() || !brandName.trim()}
            onPress={() =>
              void act(
                () =>
                  updateBranding({
                    name: name.trim(),
                    brandName: brandName.trim(),
                    primaryColor: primary,
                    accentColor: accent,
                  }),
                "Branding saved. People who chose their own colors keep them.",
              )
            }
          />
          <SectionFooter>
            <Note>The company default for everyone. Each person can still pick their own under Account → My colors.</Note>
          </SectionFooter>
        </Section>

        <Section title="Logo">
          <ActionRow
            icon="photo"
            label={company?.logoUrl ? "Replace logo" : "Upload logo"}
            disabled={busy}
            onPress={() => void pickLogo()}
          />
          {company?.logoUrl ? (
            <>
              <ActionRow
                label="Logo background"
                disabled={busy}
                onPress={() =>
                  Alert.alert("Logo background", "Choose the fill behind the logo tile.", [
                    { text: "None", onPress: () => void act(() => setLogoBackground({ color: null }), "Saved.") },
                    { text: "White", onPress: () => void act(() => setLogoBackground({ color: "#ffffff" }), "Saved.") },
                    { text: "Primary color", onPress: () => void act(() => setLogoBackground({ color: primary }), "Saved.") },
                    { text: "Cancel", style: "cancel" },
                  ])
                }
              />
              <ActionRow
                label="Remove logo"
                destructive
                disabled={busy}
                onPress={() => void act(() => removeLogo({}), "Logo removed.")}
              />
            </>
          ) : null}
        </Section>

        <Section title="Browser tab icon (favicon)">
          <ActionRow
            icon="upload"
            label={company?.faviconUrl ? "Replace favicon (PNG, SVG, or ICO)" : "Upload favicon (PNG, SVG, or ICO)"}
            disabled={busy}
            onPress={() => void pickFavicon()}
          />
          <Switch
            label="Use company logo when no favicon is uploaded"
            value={company?.faviconUseLogo !== false}
            onValueChange={(useLogo) =>
              void act(
                () =>
                  setFaviconOptions({
                    backgroundColor: company?.faviconBackgroundColor ?? null,
                    useLogo,
                  }),
                "Favicon preference saved.",
              )
            }
          />
          <ActionRow
            label="Favicon background"
            disabled={busy}
            onPress={() =>
              Alert.alert("Favicon background", "Choose the background fill behind the browser tab icon.", [
                {
                  text: "Transparent",
                  onPress: () =>
                    void act(
                      () => setFaviconOptions({ backgroundColor: null, useLogo: company?.faviconUseLogo !== false }),
                      "Saved.",
                    ),
                },
                {
                  text: "White",
                  onPress: () =>
                    void act(
                      () => setFaviconOptions({ backgroundColor: "#ffffff", useLogo: company?.faviconUseLogo !== false }),
                      "Saved.",
                    ),
                },
                {
                  text: "Primary color",
                  onPress: () =>
                    void act(
                      () => setFaviconOptions({ backgroundColor: primary, useLogo: company?.faviconUseLogo !== false }),
                      "Saved.",
                    ),
                },
                { text: "Cancel", style: "cancel" },
              ])
            }
          />
          {company?.faviconUrl ? (
            <ActionRow
              label="Remove uploaded favicon"
              destructive
              disabled={busy}
              onPress={() => void act(() => removeFavicon({}), "Favicon removed.")}
            />
          ) : null}
          <SectionFooter>
            <Note>PNG, SVG, or ICO up to 256 KB. Shown on web browser tabs and bookmarks.</Note>
          </SectionFooter>
        </Section>
      </FormScreen>
    </>
  );
}
