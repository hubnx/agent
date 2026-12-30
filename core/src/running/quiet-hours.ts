// When a phone shouldn't buzz: by default from 22:00 to 07:00 in the person's time zone, a schedule's messages and
// cards reach Telegram on time but silently (docs/decisions/v1-app.md › 6). A check
// can fire at any hour, and a 3 a.m. buzz is how people turn the phone side off for good. The hours are a setting. A
// reminder set for a time inside them still makes its sound then (start.ts › tellEveryone).

import { wallTimeAt } from "../schedules/zoned.ts";
import type { QuietHours } from "./settings.ts";

export function isQuietHour(at: Date, timeZone: string, hours: QuietHours): boolean {
  const { hour } = wallTimeAt(at, timeZone);
  // Across midnight (22 to 7) or within one day (13 to 15); the same hour twice means never quiet.
  return hours.from > hours.until ? hour >= hours.from || hour < hours.until : hour >= hours.from && hour < hours.until;
}
