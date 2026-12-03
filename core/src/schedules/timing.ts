// When a schedule runs: four kinds of timing, kept as structured data in the person's time zone. No cron
// expression is shown or accepted: its day-of-month and day-of-week combine with OR, so "the 15th, if a
// Monday" fires five or six times a month (OpenClaw's own docs; docs/port/schedules.md).

import { addDays, clockWords, currentDateOrder, daysInMonth, instantOf, wallTimeAt, weekdayOf, zoneNote, type Weekday } from "./zoned.ts";

/** "08:00": a wall-clock time, 24-hour. */
export type ClockTime = `${number}:${number}`;

export type Timing =
  | { readonly kind: "once"; readonly date: string; readonly time: ClockTime }
  | { readonly kind: "daily"; readonly times: readonly ClockTime[]; readonly weekdays: readonly Weekday[] }
  /** Measured from when the schedule was set up, not from the clock: "every 2 hours" is every 120 minutes. */
  | { readonly kind: "every"; readonly minutes: number }
  /** A day past the month's end (the 31st in April) is its last day. */
  | { readonly kind: "monthly"; readonly day: number; readonly time: ClockTime };

/** Checks more often than this would spend a feed's goodwill and the person's computer for nothing. */
export const shortestEveryMinutes = 5;
const longestEveryMinutes = 7 * 24 * 60;
const minuteMs = 60_000;

/** The timing the model or the person gave, or what's wrong with it, in words the model can act on. */
export function parseTiming(input: unknown): Timing | string {
  const given = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
  const time = (value: unknown): ClockTime | null => {
    const match = typeof value === "string" ? /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(value.trim()) : null;
    return match ? (`${match[1]!.padStart(2, "0")}:${match[2]}` as ClockTime) : null;
  };
  switch (given["kind"]) {
    case "once": {
      const date = typeof given["date"] === "string" && /^\d{4}-\d{2}-\d{2}$/.test(given["date"]) ? given["date"] : null;
      const at = time(given["time"]);
      if (date === null || at === null) return "A one-time schedule needs a date (YYYY-MM-DD) and a time (HH:MM).";
      const [year, month, day] = date.split("-").map(Number) as [number, number, number];
      if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return `${date} isn't a date.`;
      return { kind: "once", date, time: at };
    }
    case "daily": {
      const times = Array.isArray(given["times"]) ? given["times"].map(time) : [];
      if (times.length === 0 || times.length > 24 || times.some((at) => at === null)) return "A daily schedule needs from one to 24 times (HH:MM).";
      const weekdays = given["weekdays"] === undefined ? [1, 2, 3, 4, 5, 6, 7] : given["weekdays"];
      if (!Array.isArray(weekdays) || weekdays.length === 0 || weekdays.some((day) => !Number.isInteger(day) || day < 1 || day > 7)) return "Weekdays are numbers from 1 (Monday) to 7 (Sunday).";
      return { kind: "daily", times: [...new Set(times as ClockTime[])].sort(), weekdays: [...new Set(weekdays as Weekday[])].sort() };
    }
    case "every": {
      const minutes = given["minutes"];
      if (typeof minutes !== "number" || !Number.isInteger(minutes) || minutes < shortestEveryMinutes || minutes > longestEveryMinutes) return `"every" takes whole minutes, from ${shortestEveryMinutes} to ${longestEveryMinutes} (a week).`;
      return { kind: "every", minutes };
    }
    case "monthly": {
      const day = given["day"];
      const at = time(given["time"]);
      if (typeof day !== "number" || !Number.isInteger(day) || day < 1 || day > 31 || at === null) return "A monthly schedule needs a day (1–31) and a time (HH:MM).";
      return { kind: "monthly", day, time: at };
    }
    default:
      return 'The timing\'s kind is "once", "daily", "every" or "monthly".';
  }
}

function clock(time: ClockTime): { hour: number; minute: number } {
  const [hour, minute] = time.split(":").map(Number) as [number, number];
  return { hour, minute };
}

/**
 * The first time the schedule runs strictly after `after`, or null when it never will again (a one-time
 * schedule that's past). `setUpAt` anchors "every N minutes".
 */
export function nextRun(timing: Timing, zone: string, setUpAt: Date, after: Date): Date | null {
  switch (timing.kind) {
    case "once": {
      const [year, month, day] = timing.date.split("-").map(Number) as [number, number, number];
      const at = instantOf({ year, month, day, ...clock(timing.time) }, zone);
      return at > after ? at : null;
    }
    case "every": {
      const period = timing.minutes * minuteMs;
      const since = after.getTime() - setUpAt.getTime();
      return new Date(setUpAt.getTime() + (since < 0 ? 0 : Math.floor(since / period) + 1) * period);
    }
    case "daily": {
      // From the day before (a run at 23:30 local can be after `after` in UTC terms) to eight days on.
      const start = addDays(wallTimeAt(after, zone), -1);
      for (let offset = 0; offset <= 9; offset++) {
        const day = addDays(start, offset);
        if (!timing.weekdays.includes(weekdayOf(day))) continue;
        for (const time of timing.times) {
          const at = instantOf({ ...day, ...clock(time) }, zone);
          if (at > after) return at;
        }
      }
      return null;
    }
    case "monthly": {
      const start = wallTimeAt(after, zone);
      for (let offset = -1; offset <= 13; offset++) {
        const month0 = start.month - 1 + offset;
        const year = start.year + Math.floor(month0 / 12);
        const month = (((month0 % 12) + 12) % 12) + 1;
        const at = instantOf({ year, month, day: Math.min(timing.day, daysInMonth(year, month)), ...clock(timing.time) }, zone);
        if (at > after) return at;
      }
      return null;
    }
  }
}

/** Days stepped through at most; a longer gap's runs aren't counted ("many"), only its latest found. */
const longestGapDays = 35;

/** The runs due in (`after`, `upTo`]: how many (null for "many", past 35 days), and the latest. */
export function runsBetween(timing: Timing, zone: string, setUpAt: Date, after: Date, upTo: Date): { readonly count: number | null; readonly latest: Date | null } {
  if (timing.kind === "every") {
    // Counted, not stepped: a week asleep is 2,016 five-minute runs.
    const period = timing.minutes * minuteMs;
    const index = (at: Date) => Math.floor((at.getTime() - setUpAt.getTime()) / period);
    const first = Math.max(index(after) + 1, 0);
    const last = index(upTo);
    return last < first ? { count: 0, latest: null } : { count: last - first + 1, latest: new Date(setUpAt.getTime() + last * period) };
  }
  if (timing.kind === "once" || timing.kind === "monthly") {
    // At most one a month: stepped through exactly, a century at most.
    let count = 0;
    let latest: Date | null = null;
    for (let at = nextRun(timing, zone, setUpAt, after); at !== null && at <= upTo && count < 1_200; at = nextRun(timing, zone, setUpAt, at)) {
      count++;
      latest = at;
    }
    return { count, latest };
  }
  // A daily schedule is stepped through at most 35 days (24 times a day is 840 steps), so a long gap can't stop
  // the count early and leave a later time looking unrun (the schedules review); a longer gap's count is "many".
  const earliest = new Date(upTo.getTime() - longestGapDays * 86_400_000);
  const from = after > earliest ? after : earliest;
  let count = 0;
  let latest: Date | null = null;
  for (let at = nextRun(timing, zone, setUpAt, from); at !== null && at <= upTo; at = nextRun(timing, zone, setUpAt, at)) {
    count++;
    latest = at;
  }
  return { count: from === after ? count : null, latest };
}

/**
 * How late a run may still happen after the computer wakes: half its period, from 2 minutes to 2 hours (as
 * Hermes Agent's). A morning briefing at 8:00 still runs at 9:30; at 10:30 the person is told it was missed.
 */
export function catchUpWindowMs(timing: Timing): number {
  const period = timing.kind === "every" ? timing.minutes * minuteMs : timing.kind === "daily" ? (24 * 60 * minuteMs) / timing.times.length : Number.POSITIVE_INFINITY;
  return Math.min(Math.max(period / 2, 2 * minuteMs), 120 * minuteMs);
}

const dayNames = ["", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;
const monthNames = ["", "January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"] as const;

/** A schedule's "08:00" as the computer's clock shows it: "8:00 AM", or "08:00". */
function timeWords(time: ClockTime): string {
  const [hour, minute] = time.split(":").map(Number) as [number, number];
  return clockWords(hour, minute);
}

/** The timing in plain words: "every weekday at 8:00 AM (Lisbon time)". */
export function describeTiming(timing: Timing, zone: string): string {
  const where = zoneNote(zone);
  switch (timing.kind) {
    case "once": {
      const [year, month, day] = timing.date.split("-").map(Number) as [number, number, number];
      return `on ${dateWords(day, month, year)} at ${timeWords(timing.time)}${where}`;
    }
    case "every":
      return timing.minutes % 60 === 0 ? `every ${timing.minutes === 60 ? "hour" : `${timing.minutes / 60} hours`}` : `every ${timing.minutes} minutes`;
    case "daily": {
      const days = timing.weekdays.join() === "1,2,3,4,5,6,7" ? "every day" : timing.weekdays.join() === "1,2,3,4,5" ? "every weekday" : timing.weekdays.join() === "6,7" ? "every weekend day" : `every ${listed(timing.weekdays.map((day) => dayNames[day]))}`;
      return `${days} at ${listed(timing.times.map(timeWords))}${where}`;
    }
    case "monthly":
      return `on the ${ordinal(timing.day)} of every month${timing.day > 28 ? " (or its last day)" : ""} at ${timeWords(timing.time)}${where}`;
  }
}

/** A date as the person reads it, the way a run's is said: "1 December" or "December 1", its year when not this one's. */
export function calendarDate(at: Date, zone: string, now: Date = at): string {
  const wall = wallTimeAt(at, zone);
  return dateWords(wall.day, wall.month, wall.year === wallTimeAt(now, zone).year ? null : wall.year);
}

/** A calendar day, "2026-11-16", as a heading: "Monday, 16 November" or "Monday, November 16"; its year when not `today`'s. */
export function calendarDayWords(day: string, today: string): string {
  const [year, month, date] = day.split("-").map(Number) as [number, number, number];
  const weekday = dayNames[((new Date(Date.UTC(year, month - 1, date)).getUTCDay() + 6) % 7) + 1];
  return `${weekday}, ${dateWords(date, month, today.startsWith(String(year)) ? null : year)}`;
}

/** The one place a date is put in words, in the order the computer's region writes it (zoned.ts › useDateOrder). */
function dateWords(day: number, month: number, year: number | null): string {
  const name = monthNames[month];
  if (currentDateOrder() === "month_day") return `${name} ${day}${year === null ? "" : `, ${year}`}`;
  return `${day} ${name}${year === null ? "" : ` ${year}`}`;
}

/** When a run is, as the person reads it: "today at 6:00 PM", "tomorrow at 8:00 AM", "Friday at 8:00 AM", "1 December at 9:00 AM". */
export function describeWhen(at: Date, zone: string, now: Date): string {
  const { day, time } = dayAndTime(at, zone, now);
  return `${day} at ${time}${zoneNote(zone)}`;
}

/**
 * A schedule's next runs after `now`, at most `count`, as one phrase, each day said once: "today at 6:00 PM, 7:00 PM
 * and 8:00 PM (Lisbon time)"; null when it won't run again (a one-time schedule whose time has passed).
 */
export function nextRunsWords(timing: Timing, zone: string, setUpAt: Date, now: Date, count = 3): string | null {
  const runs: { readonly day: string; readonly time: string }[] = [];
  for (let after = now; runs.length < count; ) {
    const next = nextRun(timing, zone, setUpAt, after);
    if (!next) break;
    runs.push(dayAndTime(next, zone, now));
    after = new Date(next.getTime() + 1);
  }
  if (runs.length === 0) return null;
  return `${listed(runs.map((run, index) => (index > 0 && run.day === runs[index - 1]!.day ? run.time : `${run.day} at ${run.time}`)))}${zoneNote(zone)}`;
}

function dayAndTime(at: Date, zone: string, now: Date): { readonly day: string; readonly time: string } {
  const wall = wallTimeAt(at, zone);
  const today = wallTimeAt(now, zone);
  const days = Math.round((Date.UTC(wall.year, wall.month - 1, wall.day) - Date.UTC(today.year, today.month - 1, today.day)) / 86_400_000);
  const day = days === 0 ? "today" : days === 1 ? "tomorrow" : days > 1 && days < 7 ? dayNames[weekdayOf(wall)] : dateWords(wall.day, wall.month, wall.year === today.year ? null : wall.year);
  return { day, time: clockWords(wall.hour, wall.minute) };
}

function listed(items: readonly string[]): string {
  return items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

function ordinal(day: number): string {
  const suffix = day % 10 === 1 && day !== 11 ? "st" : day % 10 === 2 && day !== 12 ? "nd" : day % 10 === 3 && day !== 13 ? "rd" : "th";
  return `${day}${suffix}`;
}
