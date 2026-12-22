import { vi } from "vitest";
import { formatAuditDetails, timeAgo } from "./formatters";
import { localDateInputValue, rangeDates } from "./dateRange";

describe("timeAgo", () => {
  it("handles missing timestamps", () => {
    expect(timeAgo(null)).toBe("No heartbeat");
  });

  it("formats seconds and minutes", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-22T12:00:00Z"));
    expect(timeAgo("2026-12-22T11:59:30Z")).toBe("30s ago");
    expect(timeAgo("2026-12-22T11:57:55Z")).toBe("2m 5s ago");
    vi.useRealTimers();
  });

  it("never reports negative ages for clock-skewed timestamps", () => {
    expect(timeAgo(new Date(Date.now() + 60_000).toISOString())).toBe("0s ago");
  });
});

describe("formatAuditDetails", () => {
  it.each([
    [null, "--"],
    ["plain text", "plain text"],
    [{ filename: "devices.csv", added: ["a", "b"], removed: [] }, "CSV: devices.csv (2 added, 0 removed)"],
    [{ reason: "Invalid password" }, "Reason: Invalid password"],
    [{ sensor_type: "temperature", reading_value: 41, unit: "C" }, "temperature: 41 C"],
    [{ other: 1 }, '{"other":1}'],
  ])("formatAuditDetails(%j) -> %s", (input, expected) => {
    expect(formatAuditDetails(input)).toBe(expected);
  });
});

describe("date ranges", () => {
  const now = new Date(2026, 11, 22, 15, 30); // 22 Dec 2026, local time

  it("formats dates for <input type=date> in local time", () => {
    expect(localDateInputValue(new Date(2026, 0, 5))).toBe("2026-01-05");
  });

  it.each([
    ["Last 24 hrs", "2026-12-22"],
    ["Last 7 days", "2026-12-16"],
    ["Last 30 days", "2026-11-23"],
  ])("%s starts on %s", (range, start) => {
    expect(rangeDates(range, now)).toEqual({ start, end: "2026-12-22" });
  });
});
