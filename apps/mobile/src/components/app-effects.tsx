import NetInfo from "@react-native-community/netinfo";
import { api } from "@itam/convex/api";
import { useConvex } from "convex/react";
import { useRouter } from "expo-router";
import { useEffect, useRef } from "react";
import { syncDrafts } from "~/lib/drafts";
import { useOpenLink } from "~/lib/links";
import { listenForPushTaps, registerPushDevice } from "~/lib/push";
import { claimUnfinishedTransactions, listenForStoreTransactions } from "~/lib/purchases";
import { linkTarget, routes } from "~/lib/routes";
import { useSession } from "~/lib/session";
import { listenForTripButtons } from "~/lib/trip-activity";
import { onTripShortcut, takeTripShortcut } from "~/lib/trip-shortcuts";
import { restore, trips, useTrips } from "~/lib/trips";
import { Alert, AppState } from "react-native";

/**
 * Signed-in background work: GPS trip wiring, offline drafts sync, push
 * registration and tap routing, and StoreKit transaction claiming.
 */
export function AppEffects() {
  const convex = useConvex();
  const router = useRouter();
  const openLink = useOpenLink();
  const { can, has, draftAccount, access, isDemo, pushToken, modules } = useSession();
  const trip = useTrips();
  const opened = useRef(false);

  // Trips name places from this company's locations, and pick up where they left off.
  useEffect(() => {
    trips.setPlaceLoader(has("mileage") ? () => convex.query(api.mileage.places, {}).then((r) => r.places) : null);
    void restore();
    const subscription = listenForTripButtons((action) => void trips.perform(action));
    return () => subscription.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [access?.user?.id, has("mileage")]);

  // Siri / Shortcuts / Action button: start, add a stop to or end a trip.
  useEffect(() => {
    if (access?.status !== "allowed") return;
    const handle = () => {
      const action = takeTripShortcut();
      if (!action) return;
      if (!has("mileage")) {
        Alert.alert("Mileage is off", "Ask an admin to turn on Mileage to track trips.");
        return;
      }
      const unit = modules?.distanceUnit === "km" ? "km" : "mi";
      if (action === "start") void trips.start(unit);
      else void trips.perform(action);
    };
    handle();
    return onTripShortcut(handle);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [access?.status, has("mileage"), modules?.distanceUnit]);

  // A trip that just ended opens its form to save.
  useEffect(() => {
    if (trip.phase === "stopped" && !trip.formOpen && !opened.current && has("mileage")) {
      opened.current = true;
      router.push("/trip-form");
    }
    if (trip.phase !== "stopped") opened.current = false;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trip.phase, trip.formOpen]);

  // Offline trips and time go out when the connection comes back (and at sign-in).
  useEffect(() => {
    if (!draftAccount) return;
    void syncDrafts(convex, draftAccount);
    return NetInfo.addEventListener((state) => {
      if (state.isConnected && state.isInternetReachable !== false) void syncDrafts(convex, draftAccount);
    });
  }, [convex, draftAccount]);

  // Register this device for APNs / FCM push notifications and route notification taps.
  useEffect(() => {
    if (access?.status !== "allowed" || isDemo) return;
    void registerPushDevice(convex, pushToken);
    // Re-check when returning from OS Settings in case the person just enabled notifications.
    const appStateSub = AppState.addEventListener("change", (state) => {
      if (state === "active" && !pushToken.current) void registerPushDevice(convex, pushToken);
    });
    const tapUnsub = listenForPushTaps((tap) => {
      const target = linkTarget(tap.href);
      if (target) openLink(target);
      else router.push(routes.inbox);
    });
    return () => {
      appStateSub.remove();
      tapUnsub();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [convex, access?.user?.id, access?.status, isDemo]);

  // Claim any unfinished or out-of-band StoreKit 2 transactions for admins.
  useEffect(() => {
    if (access?.status !== "allowed" || !can("admin.access") || isDemo) return;
    const claim = (signedTransaction: string) => convex.action(api.appStore.claim, { signedTransaction });
    void claimUnfinishedTransactions(claim);
    const sub = listenForStoreTransactions(claim);
    return () => sub?.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [convex, access?.user?.id, access?.status, isDemo]);

  return null;
}
