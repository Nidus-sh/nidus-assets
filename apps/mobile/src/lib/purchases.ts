import {
  ADDONS,
  APP_STORE_PLANS,
  APP_STORE_PRODUCTS,
  appStoreProductId,
  appStoreProductIds,
  appStoreProductPlan,
  appStoreSells,
  PLANS,
  type AddonKey,
  type AppStorePlan,
  type BillingInterval,
  type PlanKey,
} from "@itam/shared";
import * as Application from "expo-application";
import { Platform } from "react-native";
import {
  allowsWebPaymentLink,
  finishStoreTransaction,
  hasNativeStoreKit,
  loadStoreProducts,
  manageAppleSubscriptions,
  purchaseStoreProduct,
  restoreStorePurchases,
  startTransactionListener,
  type StoreProduct,
  type StoreTransaction,
  unfinishedTransactions,
} from "../../modules/nidus-native/src";

export { APP_STORE_PLANS, APP_STORE_PRODUCTS, appStoreProductId, appStoreSells, hasNativeStoreKit };
export type { AppStorePlan, BillingInterval, StoreProduct, StoreTransaction };

export function appBundleId() {
  return Application.applicationId ?? "sh.nidus.app.prod";
}

export function productIdFor(plan: AppStorePlan, interval: BillingInterval) {
  return appStoreProductId(appBundleId(), plan, interval);
}

export function planOfProduct(productId: string) {
  return appStoreProductPlan(appBundleId(), productId);
}

export function planLabel(key: string | null | undefined) {
  if (!key) return "—";
  if (key in PLANS) return PLANS[key as PlanKey].label;
  return key.charAt(0).toUpperCase() + key.slice(1);
}

export function planSummary(plan: AppStorePlan) {
  const spec = PLANS[plan];
  const assets = spec.assetCap == null ? "Unlimited assets" : `${spec.assetCap.toLocaleString()} assets`;
  const users = spec.userCap == null ? "unlimited users" : `${spec.userCap} users`;
  return `${assets}, ${users}`;
}

export function addonLabel(key: string) {
  if (key in ADDONS) return ADDONS[key as AddonKey].label;
  return key;
}

export function daysLeft(ms: number) {
  const days = Math.max(0, Math.ceil((ms - Date.now()) / 86_400_000));
  return days === 0 ? "ends today" : days === 1 ? "1 day left" : `${days} days left`;
}

export type ClaimFn = (signedTransaction: string) => Promise<{ status: "applied"; plan: string } | { status: "ignored"; message: string }>;

/**
 * Loads StoreKit 2 products and US storefront flag on iOS. On Android, web checkout
 * is always allowed while Google Play Billing products can be configured via `playBilling`.
 */
export async function loadCatalog() {
  const [webAllowed, products] = await Promise.all([
    allowsWebPaymentLink().catch(() => Platform.OS === "android"),
    Platform.OS === "ios" && hasNativeStoreKit
      ? loadStoreProducts(appStoreProductIds(appBundleId()))
      : Promise.resolve<StoreProduct[]>([]),
  ]);
  return { allowsWebPaymentLink: webAllowed, products };
}

/** The bundle id the Production backend sells through (Convex `APPSTORE_BUNDLE_ID` on prod). */
export const PRODUCTION_STORE_BUNDLE_ID = "sh.nidus.app.prod";

/**
 * Why this build can't sell plans on this backend, or null when it can. StoreKit only returns
 * products of the running app's bundle id, and Convex only accepts its own bundle id's purchases.
 */
export function storeMismatch(backendId: string) {
  const bundle = appBundleId();
  if (backendId === "production" && bundle !== PRODUCTION_STORE_BUNDLE_ID) {
    return `This build is ${bundle}, but Production sells plans through ${PRODUCTION_STORE_BUNDLE_ID}. Test purchases with a build that uses the release bundle id.`;
  }
  if (backendId !== "production" && bundle === PRODUCTION_STORE_BUNDLE_ID) {
    return `Development does not sell plans through ${PRODUCTION_STORE_BUNDLE_ID}. Switch to Production to test purchases.`;
  }
  return null;
}

/** A purchase made against a local StoreKit configuration in Xcode. Apple's server has no record of it. */
export class LocalTestPurchase extends Error {
  constructor() {
    super("StoreKit test purchase completed in Xcode. Nidus did not change your plan: Apple's server only knows Sandbox and App Store purchases.");
  }
}

/** Claims a verified StoreKit transaction with Convex, then finishes it. */
export async function claimAndFinish(tx: StoreTransaction, claim: ClaimFn) {
  if (tx.environment === "Xcode") {
    await finishStoreTransaction(tx.transactionId);
    throw new LocalTestPurchase();
  }
  const reply = await claim(tx.jws);
  if (reply.status !== "applied") {
    throw new Error(reply.message || "Nidus could not apply that purchase.");
  }
  await finishStoreTransaction(tx.transactionId);
  return reply.plan;
}

export async function buyPlan(productId: string, accountToken: string, claim: ClaimFn): Promise<"applied" | "pending" | "cancelled"> {
  const result = await purchaseStoreProduct(productId, accountToken);
  if (result.status === "pending") return "pending";
  if (result.status === "cancelled") return "cancelled";
  await claimAndFinish(result, claim);
  return "applied";
}

export async function restorePlans(claim: ClaimFn): Promise<number> {
  const entitlements = await restoreStorePurchases();
  let count = 0;
  let lastError: unknown = null;
  for (const tx of entitlements) {
    if (!planOfProduct(tx.productId) || tx.environment === "Xcode") continue;
    try {
      await claimAndFinish(tx, claim);
      count += 1;
    } catch (error) {
      lastError = error;
    }
  }
  if (count === 0 && lastError) throw lastError;
  return count;
}

export async function claimUnfinishedTransactions(claim: ClaimFn) {
  const pending = await unfinishedTransactions();
  for (const tx of pending) {
    if (!planOfProduct(tx.productId)) continue;
    await claimAndFinish(tx, claim).catch(() => undefined);
  }
}

export function listenForStoreTransactions(claim: ClaimFn) {
  return startTransactionListener((tx) => {
    if (!planOfProduct(tx.productId)) return;
    void claimAndFinish(tx, claim).catch(() => undefined);
  });
}

export { manageAppleSubscriptions };
