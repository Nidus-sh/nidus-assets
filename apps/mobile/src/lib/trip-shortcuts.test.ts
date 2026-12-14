import { describe, expect, it } from "vitest";
import { onTripShortcut, queueTripShortcut, takeTripShortcut, tripShortcutFrom } from "./trip-shortcuts";

describe("trip shortcuts", () => {
  it("parses valid Siri/Shortcuts deep-link paths and rejects others", () => {
    expect(tripShortcutFrom("nidus://shortcut/trip-start")).toBe("start");
    expect(tripShortcutFrom("nidus://shortcut/trip-stop")).toBe("addStop");
    expect(tripShortcutFrom("nidus://shortcut/trip-end")).toBe("end");
    expect(tripShortcutFrom("/shortcut/trip-start?source=siri")).toBe("start");
    expect(tripShortcutFrom("nidus://shortcut/trip-other")).toBeNull();
    expect(tripShortcutFrom("/assets/123")).toBeNull();
  });

  it("queues, notifies subscribers, consumes once, and unsubscribes cleanly", () => {
    // Drain any prior state
    takeTripShortcut();
    let hits = 0;
    const off = onTripShortcut(() => {
      hits += 1;
    });
    queueTripShortcut("start");
    expect(hits).toBe(1);
    expect(takeTripShortcut()).toBe("start");
    expect(takeTripShortcut()).toBeNull();

    off();
    queueTripShortcut("end");
    expect(hits).toBe(1);
    expect(takeTripShortcut()).toBe("end");
  });
});
