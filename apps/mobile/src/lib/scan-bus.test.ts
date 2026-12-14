import { describe, expect, it } from "vitest";
import {
  deliverMultiCode,
  deliverPickedCode,
  endMultiScan,
  isPicking,
  pickCode,
  startMultiScan,
} from "./scan-bus";

function fakeRouter() {
  const pushed: unknown[] = [];
  return {
    pushed,
    router: {
      push: (target: unknown) => {
        pushed.push(target);
      },
    } as never,
  };
}

describe("scan-bus", () => {
  it("resolves picked codes and cancels an abandoned pick when a new pick begins", async () => {
    const { router, pushed } = fakeRouter();
    expect(isPicking()).toBe(false);
    expect(deliverPickedCode("ORPHAN")).toBe(false);

    const first = pickCode(router, "Scan serial");
    expect(isPicking()).toBe(true);
    expect(pushed[0]).toEqual({ pathname: "/scan", params: { mode: "pick", title: "Scan serial" } });

    const second = pickCode(router, "Scan tag");
    expect(await first).toBeNull();
    expect(deliverPickedCode("LAP-100")).toBe(true);
    expect(await second).toBe("LAP-100");
    expect(isPicking()).toBe(false);
  });

  it("streams multi-scan codes until ended", () => {
    const { router, pushed } = fakeRouter();
    const seen: string[] = [];
    startMultiScan(
      router,
      (code) => {
        seen.push(code);
        return `Counted ${code}`;
      },
      "Count room",
    );
    expect(pushed[0]).toEqual({ pathname: "/scan", params: { mode: "multi", title: "Count room" } });
    expect(deliverMultiCode("LT-1001")).toBe("Counted LT-1001");
    expect(deliverMultiCode("LT-1002")).toBe("Counted LT-1002");
    expect(seen).toEqual(["LT-1001", "LT-1002"]);

    endMultiScan();
    expect(deliverMultiCode("LT-1003")).toBeNull();
  });
});
