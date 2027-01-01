import { api } from "@itam/convex/api";
import { Column, ListItem, Picker, RNHostView, Text } from "@expo/ui";
import { Stack } from "expo-router";
import { useEffect, useState } from "react";
import { Alert, Linking, Platform, Pressable, Text as RNText, View } from "react-native";
import { ActionRow, ErrorNote, FormScreen, InfoRow, Loading, Message, NavRow, Note, Section, SectionFooter } from "~/components/ui";
import { errorMessage, useAction, useLive, useMutation } from "~/lib/data";
import { formatDate, formatMoney, whole } from "~/lib/format";
import {
  addonLabel,
  APP_STORE_PLANS,
  appStoreSells,
  type AppStorePlan,
  type BillingInterval,
  buyPlan,
  daysLeft,
  loadCatalog,
  manageAppleSubscriptions,
  planLabel,
  planOfProduct,
  planSummary,
  productIdFor,
  restorePlans,
  type StoreProduct,
  LocalTestPurchase,
  storeMismatch,
} from "~/lib/purchases";
import { useSession } from "~/lib/session";
import { useTheme } from "~/lib/theme";

/**
 * Account → Plan & billing (#100), for owners and admins.
 * - On iOS: App Store (StoreKit 2) is default; US storefront also gets "Pay on the web".
 *   Includes Guideline 3.1.2 auto-renewal disclosure and EULA/Privacy/Terms links.
 * - On Android: Stripe web checkout (and Play Billing when configured).
 * - One payer at a time: a Stripe-billed company manages its plan on the web.
 */
export default function PlanBillingScreen() {
  const { access, backend } = useSession();
  const theme = useTheme();
  const billing = useLive(api.billing.mine, {});
  const purchaseToken = useMutation(api.appStore.purchaseToken);
  const claimApple = useAction(api.appStore.claim);
  const chooseStripePlan = useAction(api.stripe.choosePlan);
  const stripePortal = useAction(api.stripe.portal);

  const [interval, setInterval] = useState<BillingInterval>("month");
  const [products, setProducts] = useState<StoreProduct[]>([]);
  const [productsLoaded, setProductsLoaded] = useState(false);
  const [productError, setProductError] = useState<string | null>(null);
  const [allowsWebPaymentLink, setAllowsWebPaymentLink] = useState(Platform.OS === "android");
  const [working, setWorking] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function refreshCatalog() {
    setProductError(null);
    try {
      const cat = await loadCatalog();
      setAllowsWebPaymentLink(cat.allowsWebPaymentLink);
      setProducts(cat.products);
      setProductsLoaded(true);
      if (Platform.OS === "ios" && cat.products.length === 0) {
        setProductError(
          storeMismatch(backend.id) ??
            (__DEV__
              ? `The App Store returned no products for ${productIdFor("starter", "month").replace(/\.starter\.month$/, ".*")}. Check them in App Store Connect, or sign in to a Sandbox account in Settings → Developer.`
              : "Plans are not available in the App Store right now."),
        );
      }
    } catch {
      setProductsLoaded(true);
      setProductError("Could not load plans from the App Store. Check your connection and try again.");
    }
  }

  useEffect(() => {
    void refreshCatalog();
  }, []);

  const appleProductId = billing.data?.payment.apple?.productId ?? null;
  const loadedInterval = billing.data?.interval ?? null;
  const loadedSource = billing.data?.payment.source ?? null;
  useEffect(() => {
    if (working) return;
    if (appleProductId) {
      const matched = planOfProduct(appleProductId);
      if (matched) setInterval(matched.interval);
    } else if (loadedInterval && loadedSource) {
      setInterval(loadedInterval);
    }
  }, [appleProductId, loadedInterval, loadedSource, working]);

  if (billing.status === "loading") {
    return (
      <>
        <Stack.Screen options={{ title: "Plan & billing" }} />
        <Loading />
      </>
    );
  }
  if (billing.status === "error") {
    return (
      <>
        <Stack.Screen options={{ title: "Plan & billing" }} />
        <Message icon="warning" title="Couldn't load billing" message={billing.error} />
      </>
    );
  }

  const data = billing.data;
  const billedByApple = data.payment.source === "apple";
  const billedByGoogle = data.payment.source === "google";
  const billedByStripe = data.payment.source === "stripe";
  const enterprise = data.plan === "enterprise" && data.status !== "canceled";
  const webHost = `${access?.company?.slug ?? "your-company"}.nidus.sh`;
  const webBillingUrl = backend.id === "production" ? `https://${webHost}/admin/billing` : null;
  const playSubscriptionsUrl =
    Platform.OS === "android"
      ? "https://play.google.com/store/account/subscriptions?package=sh.nidus.app"
      : "https://play.google.com/store/account/subscriptions";

  const statusText = (() => {
    if (data.legacy) return "Early access";
    switch (data.status) {
      case "trialing":
        return data.trialEndsAt ? `Trial, ${daysLeft(data.trialEndsAt)}` : "Trial";
      case "active":
        return "Active";
      case "past_due":
        return "Payment due";
      case "canceled":
        return "Canceled (Free limits)";
      default:
        return null;
    }
  })();

  const payerText = billedByApple ? "App Store" : billedByGoogle ? "Google Play" : billedByStripe ? "Stripe (web)" : null;

  const overageExplanation = (() => {
    if (data.legacy || enterprise) return null;
    if (data.overage?.billed) {
      const rate = formatMoney(data.overage.perAssetMinor);
      const unit = data.overage.interval === "year" ? "year" : "month";
      return `Extra assets beyond your plan are billed at ${rate} per asset per ${unit}, based on the peak count each period. Nothing stops working.`;
    }
    if (data.assets && (data.assets.level === "grace" || data.assets.level === "over")) {
      return "Asset work keeps going even past the included count. Upgrade when you are ready.";
    }
    return null;
  })();

  async function buy(product: StoreProduct, plan: AppStorePlan) {
    if (working) return;
    setWorking(product.id);
    setError(null);
    setMessage(null);
    try {
      const { token } = await purchaseToken({});
      const outcome = await buyPlan(product.id, token, (signedTransaction) => claimApple({ signedTransaction }));
      if (outcome === "applied") {
        setMessage(`You're on ${planLabel(plan)}. Thanks!`);
      } else if (outcome === "pending") {
        setMessage("The purchase is waiting for approval. Your plan changes as soon as the App Store confirms it.");
      }
    } catch (caught) {
      if (caught instanceof LocalTestPurchase) setMessage(caught.message);
      else setError(errorMessage(caught));
    } finally {
      setWorking(null);
    }
  }

  async function restore() {
    if (working) return;
    setWorking("restore");
    setError(null);
    setMessage(null);
    try {
      const count = await restorePlans((signedTransaction) => claimApple({ signedTransaction }));
      setMessage(count === 0 ? "No App Store plan to restore on this Apple account." : "Restored your App Store plan.");
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setWorking(null);
    }
  }

  async function payOnWeb(plan: AppStorePlan) {
    if (working) return;
    setWorking(`web-${plan}`);
    setError(null);
    setMessage(null);
    try {
      const result = await chooseStripePlan({ plan, interval, addons: [] });
      if (result.kind === "checkout" && result.url) {
        await Linking.openURL(result.url);
      } else {
        setMessage(`Switched to ${planLabel(plan)}.`);
      }
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setWorking(null);
    }
  }

  function confirmWebCheckout(plan: AppStorePlan) {
    if (Platform.OS === "ios") {
      Alert.alert(
        "Pay on the web?",
        "You're leaving the app to pay Nidus on the web, through Stripe. Apple is not responsible for the privacy or security of purchases made on the web.",
        [
          { text: "Cancel", style: "cancel" },
          { text: "Continue to nidus.sh", onPress: () => void payOnWeb(plan) },
        ],
      );
    } else {
      void payOnWeb(plan);
    }
  }

  async function openStripePortal() {
    if (working) return;
    setWorking("portal");
    setError(null);
    try {
      const res = await stripePortal({});
      if (res.url) await Linking.openURL(res.url);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setWorking(null);
    }
  }

  function usageRow(title: string, count: number | null, cap: number | null, warn: boolean) {
    const label = count == null ? "—" : cap != null ? `${whole(count)} of ${whole(cap)}` : `${whole(count)}, no limit`;
    const ratio = count != null && cap != null && cap > 0 ? Math.min(1, count / cap) : null;
    return (
      <RNHostView key={title} matchContents>
        <View style={{ paddingVertical: 6, gap: 6 }}>
          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
            <RNText style={{ color: theme.text, fontSize: 16 }}>{title}</RNText>
            <RNText style={{ color: warn ? theme.warning : theme.secondaryText, fontSize: 15, fontVariant: ["tabular-nums"] }}>{label}</RNText>
          </View>
          {ratio !== null ? (
            <View style={{ height: 5, borderRadius: 3, backgroundColor: theme.separator, overflow: "hidden" }}>
              <View style={{ height: 5, width: `${Math.round(ratio * 100)}%`, backgroundColor: warn ? theme.warning : theme.tint }} />
            </View>
          ) : null}
        </View>
      </RNHostView>
    );
  }

  const currentAppleProduct = billedByApple ? data.payment.apple?.productId : null;

  return (
    <>
      <Stack.Screen options={{ title: "Plan & billing" }} />
      <FormScreen>
        {/* Notices */}
        {data.status === "past_due" ? (
          <Section>
            <NavRow
              icon="warning"
              iconColor={theme.danger}
              title={
                billedByApple
                  ? "Your last App Store renewal did not go through. Everything keeps working while Apple retries; update the payment method in the Apple account that bought the plan."
                  : billedByGoogle
                    ? "Your last Google Play renewal did not go through. Everything keeps working while Google Play retries; update the payment method in Google Play."
                    : "Your last payment did not go through. Everything keeps working while Stripe retries; update your card to keep your plan."
              }
            />
          </Section>
        ) : null}

        {data.assets && (data.assets.level === "grace" || data.assets.level === "over") && data.assetCap != null ? (
          <Section>
            {data.overage?.billed ? (
              <NavRow
                icon="addCircle"
                title={`You have ${whole(data.assets.count)} assets and ${planLabel(data.plan)} includes ${whole(data.assetCap)}. The highest count over that this period is ${whole(data.overage.peak)}, at ${formatMoney(data.overage.perAssetMinor)} each (${formatMoney(data.overage.estimateMinor)} so far), added to your next invoice. Nothing stops working.`}
              />
            ) : (
              <>
                <NavRow
                  icon="warning"
                  iconColor={theme.warning}
                  title={
                    data.assets.level === "grace"
                      ? `You have ${whole(data.assets.count)} assets on a ${whole(data.assetCap)} limit. You can go up to ${whole(data.assets.graceLimit ?? data.assetCap)} until ${data.assets.graceEndsAt ? formatDate(data.assets.graceEndsAt) : "the end of the allowance"}. Nothing stops working.`
                      : `You have ${whole(data.assets.count)} assets on a ${whole(data.assetCap)} limit. Asset work carries on; upgrade to keep within your plan.`
                  }
                />
                {data.overage?.reason === "apple" ? (
                  <SectionFooter>
                    <Note>App Store plans are not billed per extra asset. Choose a bigger plan below, or pay on the web to pay per extra asset.</Note>
                  </SectionFooter>
                ) : billedByGoogle ? (
                  <SectionFooter>
                    <Note>Google Play plans are not billed per extra asset. Choose a bigger plan on Google Play, or pay on the web to pay per extra asset.</Note>
                  </SectionFooter>
                ) : null}
              </>
            )}
          </Section>
        ) : null}

        {data.status === "trialing" && data.trialEndsAt ? (
          <Section>
            <NavRow
              icon="sparkles"
              title={`${planLabel(data.plan)} trial, ${daysLeft(data.trialEndsAt)}. After ${formatDate(data.trialEndsAt)} this company moves to Free limits unless you choose a plan. Nothing is deleted.`}
            />
          </Section>
        ) : null}

        {data.payment.cancelAtPeriodEnd && data.currentPeriodEnd ? (
          <Section>
            <NavRow
              icon="calendar"
              title={`Your subscription ends on ${formatDate(data.currentPeriodEnd)}. After that this company moves to the Free plan's limits. Nothing is deleted.`}
            />
          </Section>
        ) : null}

        {message ? (
          <Section>
            <NavRow icon="checkCircle" iconColor={theme.success} title={message} />
          </Section>
        ) : null}
        <ErrorNote message={error} />

        {/* Plan summary */}
        <Section title="Plan">
          <InfoRow label="Plan" value={planLabel(data.effectivePlan ?? data.plan)} />
          {statusText ? <InfoRow label="Status" value={statusText} /> : null}
          {!data.legacy && data.interval && data.status !== "trialing" ? (
            <InfoRow label="Billing" value={data.interval === "year" ? "Yearly" : "Monthly"} />
          ) : null}
          {payerText ? <InfoRow label="Paid through" value={payerText} /> : null}
          {data.currentPeriodEnd && (data.status === "active" || data.status === "past_due") ? (
            <InfoRow label={data.payment.cancelAtPeriodEnd ? "Ends" : "Renews"} value={formatDate(data.currentPeriodEnd)} />
          ) : null}
          {data.activeGrants.map((grant) => (
            <InfoRow
              key={grant.id}
              label={grant.label}
              value={grant.endsAt ? `Granted until ${formatDate(grant.endsAt)}` : "Granted by Nidus"}
            />
          ))}
        </Section>

        {/* Usage */}
        <Section title="Usage">
          {usageRow("Assets", data.assetCount, data.assetCap, !data.overage?.billed && (data.assets?.level === "grace" || data.assets?.level === "over"))}
          {usageRow("Users", data.userCount, data.userCap, !data.canInvite)}
          {overageExplanation ? (
            <SectionFooter>
              <Note>{overageExplanation}</Note>
            </SectionFooter>
          ) : null}
        </Section>

        {/* Add-ons */}
        <Section title="Add-ons">
          {data.addons.length === 0 ? (
            <ListItem>
              <Text textStyle={{ color: theme.secondaryText }}>No add-ons</Text>
            </ListItem>
          ) : null}
          {data.addons.map((addon) => (
            <NavRow key={addon} icon="checkCircle" iconColor={theme.success} title={addonLabel(addon)} />
          ))}
          {data.effectivePlan === "business" || data.effectivePlan === "enterprise" ? (
            <SectionFooter>
              <Note>Your plan includes every add-on.</Note>
            </SectionFooter>
          ) : !data.legacy ? (
            <SectionFooter>
              <Note>{`Business includes every add-on. On Starter and Team, add-ons are bought on the web at ${webHost}.`}</Note>
            </SectionFooter>
          ) : null}
        </Section>

        {/* Payment section */}
        {data.legacy ? (
          <Section>
            <SectionFooter>
              <Note>This company is on early access terms. Contact Nidus to move it onto a plan.</Note>
            </SectionFooter>
          </Section>
        ) : enterprise ? (
          <Section>
            <SectionFooter>
              <Note>Enterprise terms are set by contract. Contact Nidus to change them.</Note>
            </SectionFooter>
          </Section>
        ) : billedByGoogle ? (
          <Section title="Billed through Google Play">
            <ActionRow
              icon="settings"
              label="Manage Google Play subscription"
              onPress={() => void Linking.openURL(playSubscriptionsUrl)}
            />
            <SectionFooter>
              <Note>This company pays through Google Play, so web and App Store checkout are off. Cancel there first to pay another way.</Note>
            </SectionFooter>
          </Section>
        ) : billedByStripe ? (
          <Section title="Billed through Stripe">
            {allowsWebPaymentLink ? (
              <>
                {data.payment.canManage && data.payment.available ? (
                  <ActionRow
                    icon="card"
                    label={working === "portal" ? "Opening billing…" : "Manage billing"}
                    disabled={working !== null}
                    onPress={() => void openStripePortal()}
                  />
                ) : null}
                {webBillingUrl ? (
                  <NavRow
                    icon="link"
                    title="Change plan or add-ons"
                    onPress={() => void Linking.openURL(webBillingUrl)}
                  />
                ) : null}
              </>
            ) : (
              <ListItem>
                <Text textStyle={{ color: theme.secondaryText }}>{`Change the plan, add-ons or card on the web at ${webHost}.`}</Text>
              </ListItem>
            )}
            <SectionFooter>
              <Note>This company pays on the web, so in-app purchase is off. Cancel there first to pay through the App Store instead.</Note>
            </SectionFooter>
          </Section>
        ) : (
          <>
            {/* App Store plans on iOS */}
            {Platform.OS === "ios" && (data.payment.appStoreAvailable || billedByApple) ? (
              <>
                <Section title={billedByApple ? "Change plan" : "Choose a plan"}>
                  <Picker selectedValue={interval} onValueChange={(v) => setInterval(v === "year" ? "year" : "month")}>
                    <Picker.Item label="Monthly" value="month" />
                    <Picker.Item label="Yearly" value="year" />
                  </Picker>
                  {!data.payment.appStoreAvailable ? (
                    <ListItem>
                      <Text textStyle={{ color: theme.secondaryText }}>Plan changes in the app are paused. Manage subscription still works.</Text>
                    </ListItem>
                  ) : productError ? (
                    <>
                      <NavRow icon="warning" iconColor={theme.warning} title={productError} />
                      <ActionRow label="Try again" onPress={() => void refreshCatalog()} />
                    </>
                  ) : !productsLoaded ? (
                    <ListItem>
                      <Text textStyle={{ color: theme.secondaryText }}>Loading plans…</Text>
                    </ListItem>
                  ) : (
                    APP_STORE_PLANS.map((plan) => {
                      const pid = productIdFor(plan, interval);
                      const product = products.find((p) => p.id === pid);
                      if (product) {
                        const isCurrent = product.id === currentAppleProduct;
                        return (
                          <ListItem
                            key={plan}
                            onPress={isCurrent || working !== null ? undefined : () => void buy(product, plan)}
                            supportingText={
                              <Column spacing={2}>
                                <Text textStyle={{ fontSize: 12, color: theme.secondaryText }}>{planSummary(plan)}</Text>
                                <Text textStyle={{ fontSize: 14, color: theme.text }}>
                                  {`${product.displayPrice} / ${interval === "year" ? "year" : "month"}`}
                                </Text>
                              </Column>
                            }
                            trailing={
                              <Text textStyle={{ color: isCurrent ? theme.secondaryText : theme.tint, fontWeight: "600" }}>
                                {isCurrent ? "Current" : working === product.id ? "Working…" : billedByApple ? "Switch" : "Subscribe"}
                              </Text>
                            }
                          >
                            <Text textStyle={{ color: theme.text, fontWeight: "600" }}>{planLabel(plan)}</Text>
                          </ListItem>
                        );
                      }
                      if (!appStoreSells(plan, interval)) {
                        return (
                          <ListItem key={plan}>
                            <Text textStyle={{ color: theme.secondaryText, fontSize: 14 }}>
                              {`${planLabel(plan)} yearly is on the web, at ${webHost}.`}
                            </Text>
                          </ListItem>
                        );
                      }
                      return null;
                    })
                  )}
                  <SectionFooter>
                    <Note>
                      {`${billedByApple ? "Billed to the Apple account that bought it. Changes apply through the App Store; an upgrade starts now, a downgrade at the next renewal." : "Starter yearly is ten months for twelve."} Nidus plans are auto-renewing subscriptions, monthly or yearly as shown, at the price shown. Payment is charged to your Apple account when you confirm the purchase. The subscription renews automatically at the same price unless it is canceled at least 24 hours before the end of the current period, and your account is charged for the renewal within 24 hours before the period ends. Manage or cancel it in your Apple account settings.`}
                    </Note>
                  </SectionFooter>
                </Section>

                <Section>
                  <RNHostView matchContents>
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 16, paddingVertical: 4 }}>
                      <Pressable onPress={() => void Linking.openURL("https://www.apple.com/legal/internet-services/itunes/dev/stdeula/")}>
                        <RNText style={{ color: theme.tint, fontSize: 13, fontWeight: "500" }}>Terms of Use (EULA)</RNText>
                      </Pressable>
                      <Pressable onPress={() => void Linking.openURL("https://nidus.sh/privacy")}>
                        <RNText style={{ color: theme.tint, fontSize: 13, fontWeight: "500" }}>Privacy Policy</RNText>
                      </Pressable>
                      <Pressable onPress={() => void Linking.openURL("https://nidus.sh/terms")}>
                        <RNText style={{ color: theme.tint, fontSize: 13, fontWeight: "500" }}>Nidus Terms</RNText>
                      </Pressable>
                    </View>
                  </RNHostView>
                </Section>

                <Section>
                  {billedByApple ? (
                    <ActionRow
                      icon="settings"
                      label="Manage subscription"
                      onPress={() =>
                        void manageAppleSubscriptions().catch(() =>
                          void Linking.openURL("https://apps.apple.com/account/subscriptions"),
                        )
                      }
                    />
                  ) : null}
                  <ActionRow
                    icon="refresh"
                    label={working === "restore" ? "Restoring…" : "Restore purchases"}
                    disabled={working !== null}
                    onPress={() => void restore()}
                  />
                </Section>
              </>
            ) : null}

            {/* Pay on the web (US App Store storefront or Android) */}
            {!billedByApple && data.payment.available ? (
              <Section title="Pay on the web">
                {allowsWebPaymentLink ? (
                  <>
                    {Platform.OS === "android" ? (
                      <Picker selectedValue={interval} onValueChange={(v) => setInterval(v === "year" ? "year" : "month")}>
                        <Picker.Item label="Monthly" value="month" />
                        <Picker.Item label="Yearly" value="year" />
                      </Picker>
                    ) : null}
                    {APP_STORE_PLANS.map((plan) => (
                      <NavRow
                        key={plan}
                        icon="link"
                        title={`${planLabel(plan)} on the web`}
                        value={working === `web-${plan}` ? "Opening…" : undefined}
                        onPress={working !== null ? undefined : () => confirmWebCheckout(plan)}
                      />
                    ))}
                  </>
                ) : (
                  <ListItem>
                    <Text textStyle={{ color: theme.secondaryText }}>
                      {data.payment.appStoreAvailable
                        ? `You can also choose a plan and add-ons on the web at ${webHost}.`
                        : `Choose a plan and add-ons on the web at ${webHost}.`}
                    </Text>
                  </ListItem>
                )}
                {allowsWebPaymentLink ? (
                  <SectionFooter>
                    <Note>Opens Stripe Checkout in your browser, billed by card at the web price, with add-ons for Starter and Team.</Note>
                  </SectionFooter>
                ) : null}
              </Section>
            ) : null}
          </>
        )}
      </FormScreen>
    </>
  );
}
