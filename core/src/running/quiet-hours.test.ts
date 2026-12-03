// Quiet hours as a setting (docs/decisions/v1-app.md › 6): across midnight by default, within one day if set so,
// never quiet when both ends are the same hour, always in the person's own time zone.
import { describe, expect, it } from "vitest";
import { isQuietHour } from "./quiet-hours.ts";
import { isQuietHours } from "./settings.ts";

const at = (iso: string) => new Date(iso);

describe("quiet hours", () => {
  it("are quiet across midnight by default, in the person's time zone", () => {
    const night = { from: 22, until: 7 };
    expect(isQuietHour(at("2026-11-14T06:30:00Z"), "UTC", night)).toBe(true);
    expect(isQuietHour(at("2026-11-14T07:00:00Z"), "UTC", night)).toBe(false);
    expect(isQuietHour(at("2026-11-14T22:00:00Z"), "UTC", night)).toBe(true);
    // 06:30 in Lisbon is 07:30 in Berlin.
    expect(isQuietHour(at("2026-11-14T06:30:00Z"), "Europe/Berlin", night)).toBe(false);
  });

  it("can sit within one day, and are never quiet with both ends the same hour", () => {
    expect(isQuietHour(at("2026-11-14T13:30:00Z"), "UTC", { from: 13, until: 15 })).toBe(true);
    expect(isQuietHour(at("2026-11-14T15:00:00Z"), "UTC", { from: 13, until: 15 })).toBe(false);
    expect(isQuietHour(at("2026-11-14T03:00:00Z"), "UTC", { from: 8, until: 8 })).toBe(false);
  });

  it("are only whole hours of a day", () => {
    expect(isQuietHours({ from: 22, until: 7 })).toBe(true);
    expect(isQuietHours({ from: 24, until: 7 })).toBe(false);
    expect(isQuietHours({ from: 22.5, until: 7 })).toBe(false);
    expect(isQuietHours(null)).toBe(false);
  });
});
