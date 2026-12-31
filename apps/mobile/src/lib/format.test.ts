import { describe, expect, it } from "vitest";
import {
  bytes,
  dayString,
  formatDay,
  formatMoney,
  formatUtcDate,
  localDayFromUtc,
  minorToInput,
  parseDay,
  parseMoneyToMinor,
  readableAction,
  relativeTime,
  utcMidnight,
  whole,
} from "./format";
import { monthRange } from "./months";

describe("format helpers", () => {
  it("formats and parses currency minor units safely", () => {
    expect(formatMoney(null)).toBe("—");
    expect(formatMoney(12345, "USD")).toContain("123.45");
    expect(formatMoney(500, "NOT_A_CURRENCY")).toBe("5.00 NOT_A_CURRENCY");
    expect(parseMoneyToMinor("$1,234.56")).toBe(123456);
    expect(parseMoneyToMinor("")).toBeNull();
    expect(minorToInput(12345)).toBe("123.45");
    expect(minorToInput(null)).toBe("");
    expect(whole(12.6)).toBe("13");
    expect(whole(undefined)).toBe("0");
  });

  it("formats relative times, byte sizes, and audit action labels", () => {
    const now = 1_700_000_000_000;
    expect(relativeTime(null, now)).toBe("—");
    expect(relativeTime(now - 5_000, now)).toBe("just now");
    expect(relativeTime(now - 5 * 60_000, now)).toMatch(/5/);
    expect(relativeTime(now - 86_400_000, now)).toMatch(/yesterday|1 day/i);

    expect(bytes(512)).toBe("512 B");
    expect(bytes(2048)).toBe("2 KB");
    expect(bytes(2 * 1024 * 1024)).toBe("2.0 MB");

    expect(readableAction("custody.assigned")).toBe("Assigned");
    expect(readableAction("admin.alert_rule_updated")).toBe("Alert rule updated");
  });

  it("round-trips calendar days between local dates and UTC-midnight timestamps", () => {
    const picked = new Date(2026, 11, 14);
    expect(dayString(picked)).toBe("2026-12-14");
    const ms = utcMidnight(picked);
    const restored = localDayFromUtc(ms);
    expect(dayString(restored)).toBe("2026-12-14");

    expect(parseDay("2026-12-14")?.getDate()).toBe(14);
    expect(parseDay("invalid")).toBeNull();
    expect(formatDay(null)).toBe("—");
    expect(formatDay("bad")).toBe("bad");
    expect(formatDay("2026-12-14")).toContain("2026");

    const range = monthRange(0);
    expect(range.from).toMatch(/^\d{4}-\d{2}-01$/);
    expect(range.to).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(range.label.length).toBeGreaterThan(0);
  });

  it("formats UTC-midnight timestamps without shifting a day in western time zones", () => {
    const utcMs = Date.UTC(2026, 11, 31);
    expect(formatUtcDate(utcMs)).toBe(formatDay("2026-12-31"));
    expect(formatUtcDate(null)).toBe("—");
    expect(formatUtcDate(undefined)).toBe("—");
    expect(formatUtcDate(0)).toBe("—");
  });
});
