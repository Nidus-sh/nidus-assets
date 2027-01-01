import { useEffect, useState } from "react";
import { Platform, useWindowDimensions } from "react-native";
import { addSizeClassListener, horizontalSizeClass, refreshSizeClass, type SizeClass } from "../../modules/nidus-native/src";

/** Width fallbacks when iOS has no size class to report (Android, older builds). */
const WIDE_WIDTH = Platform.OS === "android" ? 600 : 768;

/**
 * Whether the window gets the wide layout (sidebar, side-by-side list and record) or tabs.
 * iOS follows the window's horizontal size class, like the Swift app: the iPhone Duo unfolded
 * is regular at 466 pt, an iPad in a narrow Split View is compact. Android uses Material's
 * 600 dp medium-width breakpoint. Never the device idiom.
 */
export function useWideLayout() {
  const { width, height } = useWindowDimensions();
  const [sizeClass, setSizeClass] = useState<SizeClass>(() => horizontalSizeClass());

  useEffect(() => {
    const subscription = addSizeClassListener(setSizeClass);
    return () => subscription?.remove();
  }, []);

  // A size class change always comes with a window size change. A fold can also move the app
  // to a new scene the watcher was not attached to, so re-read it live.
  useEffect(() => {
    let current = true;
    void refreshSizeClass().then((value) => {
      if (current) setSizeClass(value);
    });
    return () => {
      current = false;
    };
  }, [width]);

  if (Platform.OS === "ios" && sizeClass !== "unknown") return sizeClass === "regular";
  if (Platform.OS === "android") return width >= WIDE_WIDTH && Math.min(width, height) >= 480;
  return width >= WIDE_WIDTH;
}
