// Wall-clock time in a named time zone, from the system's own time-zone data (Intl), with no library: Node 24
// has no Temporal yet. Two rules decide what a schedule's "8:00" means on the two days a year clocks change
// (docs/port/schedules.md): a time skipped when clocks go forward runs when the gap ends (2:30 → 3:00); a
// time that happens twice when they go back is the first one.

export type WallTime = { readonly year: number; readonly month: number; readonly day: number; readonly hour: number; readonly minute: number };

/** 1 is Monday, 7 is Sunday (ISO 8601). */
export type Weekday = 1 | 2 | 3 | 4 | 5 | 6 | 7;

const minute = 60_000;
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(zone: string): Intl.DateTimeFormat {
  let found = formatters.get(zone);
  if (!found) {
    found = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" });
    formatters.set(zone, found);
  }
  return found;
}

/** How this computer shows the time: "9:29 AM" or "09:29". */
export type ClockStyle = "12_hour" | "24_hour";

/** The style a locale shows by default: en-US's 12-hour clock, en-GB's 24-hour one. */
/** Which comes first in a date where this region writes one: "December 1" (the US) or "1 December" (most of Europe). */
export type DateOrder = "month_day" | "day_month";

/**
 * A system's locale as Intl takes it, or none (the default): Linux reports POSIX ones like "en_US.UTF-8@euro" or
 * "en-US@posix", which Intl refuses with a RangeError; one stopped hubnx Agent starting at all (step 6's Linux check).
 */
export function intlLocale(locale?: string): string | undefined {
  if (!locale) return undefined;
  const tag = locale.replace(/[.@].*$/, "").replace(/_/g, "-");
  if (tag === "" || tag === "C" || tag === "POSIX") return undefined;
  try {
    return Intl.getCanonicalLocales(tag)[0];
  } catch {
    return undefined;
  }
}

export function localeDateOrder(locale?: string): DateOrder {
  const parts = new Intl.DateTimeFormat(intlLocale(locale), { month: "long", day: "numeric", timeZone: "UTC" }).formatToParts(new Date(Date.UTC(2026, 11, 1, 12)));
  return parts.findIndex((part) => part.type === "month") < parts.findIndex((part) => part.type === "day") ? "month_day" : "day_month";
}

export function isDateOrder(value: unknown): value is DateOrder {
  return value === "month_day" || value === "day_month";
}

// Like the clock style below, set once as the process starts, from the computer's region (the app) or the locale (the
// command), so a date reads as its reader writes one (v1-step3.md › 3b: spending). "1 December" until then, so
// tests read the same on every computer.
let dateOrder: DateOrder = "day_month";

export function useDateOrder(order: DateOrder): void {
  dateOrder = order;
}

export function currentDateOrder(): DateOrder {
  return dateOrder;
}

export function localeClockStyle(locale?: string): ClockStyle {
  const cycle = new Intl.DateTimeFormat(intlLocale(locale), { hour: "numeric" }).resolvedOptions().hourCycle;
  return cycle === "h23" || cycle === "h24" ? "24_hour" : "12_hour";
}

// Process-wide, as Intl's default locale is: one person's computer per process, set once as it starts (the app
// from the system's own setting, the headless command from its locale), so every time hubnx Agent puts in words, on a
// card, a receipt, a schedule or the log, reads as the computer's clock does (v1-step2.md › Review of 2b, 5).
// 12-hour until then, so tests read the same on every computer.
let clockStyle: ClockStyle = "12_hour";

export function useClockStyle(style: ClockStyle): void {
  clockStyle = style;
}

/** A wall-clock time in words: "7:30 AM", or "07:30". */
export function clockWords(hour: number, minute: number): string {
  const minutes = String(minute).padStart(2, "0");
  if (clockStyle === "24_hour") return `${String(hour).padStart(2, "0")}:${minutes}`;
  return `${hour % 12 === 0 ? 12 : hour % 12}:${minutes} ${hour < 12 ? "AM" : "PM"}`;
}

/** An instant as the person reads it on a card or a receipt, in their time zone: "9:29 AM". */
export function clockTime(at: string, zone: string): string {
  const wall = wallTimeAt(new Date(at), zone);
  return clockWords(wall.hour, wall.minute);
}

/** True for a zone the system knows ("Europe/Lisbon"); false for anything else. */
export function isTimeZone(zone: string): boolean {
  if (zone.trim() === "") return false;
  try {
    formatter(zone);
    return true;
  } catch {
    return false;
  }
}

/** The wall-clock time at an instant, to the minute. */
export function wallTimeAt(instant: Date, zone: string): WallTime {
  const parts = Object.fromEntries(formatter(zone).formatToParts(instant).map((part) => [part.type, part.value]));
  return { year: Number(parts["year"]), month: Number(parts["month"]), day: Number(parts["day"]), hour: Number(parts["hour"]), minute: Number(parts["minute"]) };
}

export function weekdayOf(wall: Pick<WallTime, "year" | "month" | "day">): Weekday {
  const sundayFirst = new Date(Date.UTC(wall.year, wall.month - 1, wall.day)).getUTCDay();
  return (sundayFirst === 0 ? 7 : sundayFirst) as Weekday;
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** A wall time `days` later on the calendar, the clock time unchanged. */
export function addDays(wall: WallTime, days: number): WallTime {
  const date = new Date(Date.UTC(wall.year, wall.month - 1, wall.day + days));
  return { ...wall, year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() };
}

/** The zone's offset from UTC at an instant, in milliseconds (Lisbon in summer: +3,600,000). */
function offsetAt(instant: number, zone: string): number {
  const wall = wallTimeAt(new Date(instant), zone);
  const seconds = new Date(instant).getUTCSeconds() * 1000 + new Date(instant).getUTCMilliseconds();
  return Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute) + seconds - instant;
}

function sameMinute(a: WallTime, b: WallTime): boolean {
  return a.year === b.year && a.month === b.month && a.day === b.day && a.hour === b.hour && a.minute === b.minute;
}

/** The instant a wall time happens in a zone, by the two rules above. */
export function instantOf(wall: WallTime, zone: string): Date {
  const asUtc = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute);
  // A day either side holds the offsets before and after any change near this time (zones change at most
  // once in two days).
  const before = offsetAt(asUtc - 86_400_000, zone);
  const after = offsetAt(asUtc + 86_400_000, zone);
  const matches = [...new Set([before, after])].map((offset) => asUtc - offset).filter((instant) => sameMinute(wallTimeAt(new Date(instant), zone), wall));
  if (matches.length > 0) return new Date(Math.min(...matches));
  // Skipped: the clocks jumped over this time. The change happened between the two readings; found to the
  // minute, it's when the gap ends.
  let low = asUtc - Math.max(before, after);
  let high = asUtc - Math.min(before, after);
  while (high - low > minute) {
    const middle = low + Math.floor((high - low) / 2 / minute) * minute;
    if (offsetAt(middle, zone) === before) low = middle;
    else high = middle;
  }
  return new Date(high);
}

// The computer's own zone now, given by the app and the headless command (running/system-zone.ts): a time in it needs
// no "(Lisbon time)". Unknown until then, so the zone is always said and tests read the same on every computer.
let computerZone: () => string | null = () => null;

export function useComputerZone(read: () => string | null): void {
  computerZone = read;
}

/**
 * " (Lisbon time)", unless `zone` is the computer's own now: there a time alone is plain, and the zone shows exactly
 * when it matters, as after a trip, since a schedule keeps its own (v1-step3.md › 3b: what follows).
 */
export function zoneNote(zone: string): string {
  const own = computerZone();
  return own !== null && canonicalZone(own) === canonicalZone(zone) ? "" : ` (${placeOf(zone)} time)`;
}

/** One name per zone: the system may say Asia/Calcutta where Intl says Asia/Kolkata. */
function canonicalZone(zone: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: zone }).resolvedOptions().timeZone;
  } catch {
    return zone;
  }
}

/**
 * The month spending counts in, "2026-11", turning at midnight in the person's zone: the spending record and a
 * schedule's monthly limit both use it, so a schedule paused for its limit wakes when its money comes back.
 */
export function spendingMonth(at: Date, zone: string): string {
  const wall = wallTimeAt(at, zone);
  return `${wall.year}-${String(wall.month).padStart(2, "0")}`;
}

/** When that month began, or (`next`) when the one after it begins, as an instant. */
export function spendingMonthStart(at: Date, zone: string, which: "this" | "next" = "this"): Date {
  const wall = wallTimeAt(at, zone);
  const month = which === "this" ? wall.month : wall.month + 1;
  return instantOf({ year: month > 12 ? wall.year + 1 : wall.year, month: month > 12 ? 1 : month, day: 1, hour: 0, minute: 0 }, zone);
}

/** The person's calendar day, "2026-11-17", in their zone. */
export function calendarDay(at: Date, zone: string): string {
  const wall = wallTimeAt(at, zone);
  return `${wall.year}-${String(wall.month).padStart(2, "0")}-${String(wall.day).padStart(2, "0")}`;
}

/** "Lisbon" for Europe/Lisbon, "New York" for America/New_York, the zone itself for "UTC". */
export function placeOf(zone: string): string {
  return (zone.split("/").at(-1) ?? zone).replaceAll("_", " ");
}
