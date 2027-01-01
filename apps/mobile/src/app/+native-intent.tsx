import { systemLinkPath } from "~/lib/routes";
import { isSsoCallbackPath } from "~/lib/safety";
import { queueTripShortcut, tripShortcutFrom } from "~/lib/trip-shortcuts";

/** System links that are actions or web/Universal Link paths (Siri/Shortcuts trip actions, Microsoft sign-in return, web record URLs). */
export function redirectSystemPath({ path }: { path: string; initial: boolean }) {
  if (isSsoCallbackPath(path)) return "/sign-in";
  const shortcut = tripShortcutFrom(path);
  if (shortcut) {
    queueTripShortcut(shortcut);
    return "/mileage";
  }
  return systemLinkPath(path) ?? path;
}
