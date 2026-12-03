// The person's calendar, read-only (docs/decisions/v1-step5.md › 5): from its private ICS address (Google's secret
// address, Outlook's published link, any other), or iCloud's by CalDAV with an app-specific password (decision 1:
// never asking anyone to make a calendar public). Recurring events expanded with their moved and canceled instances
// (node-ical's expansion; a raw rule expansion got both wrong in the research), shown in the person's zone. Behind
// this one module so either library can be replaced in one file.

import ical, { type ParameterValue, type VEvent } from "node-ical";
import { createDAVClient } from "tsdav";
import { calendarDayWords } from "../schedules/timing.ts";
import { calendarDay, clockWords, instantOf, wallTimeAt, type WallTime } from "../schedules/zoned.ts";

/**
 * An event as hubnx Agent reads it. `days`: an all-day event's first day and the day after its last (its own dates, never
 * through UTC: step 5's review, C1). `free`: marked free (TRANSP:TRANSPARENT), listed but never counted as busy.
 */
export type CalendarEvent = { readonly title: string; readonly start: Date; readonly end: Date; readonly allDay: boolean; readonly location: string | null; readonly days: { readonly first: string; readonly after: string } | null; readonly free: boolean };

/** The most a calendar file is read: a busy calendar is a few megabytes. */
const largestCalendar = 20 * 1024 * 1024;

const valueOf = (value: ParameterValue | undefined): string => (typeof value === "string" ? value : value && typeof value === "object" && "val" in value ? String((value as { val: unknown }).val) : "");

/** A date-only value's own calendar date: node-ical makes it midnight in this computer's zone, so its local parts. */
const ownDate = (at: Date) => `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;

/**
 * A calendar file's events between `from` and `to`, each repeat as its own, moved ones moved and canceled ones out, in
 * the person's `zone`: a floating time is theirs (C8), and a date excluded from a timed repeat is matched on their own
 * day (C9). `declinedBy`: the person's own addresses, whose declined invitations are left out (C10).
 */
export function eventsFromIcs(text: string, from: Date, to: Date, zone: string, declinedBy: readonly string[] = []): CalendarEvent[] {
  const parsed = ical.sync.parseICS(text);
  const events: CalendarEvent[] = [];
  const own = new Set(declinedBy.map((address) => address.toLowerCase()));
  for (const component of Object.values(parsed)) {
    if (!component || (component as { type?: string }).type !== "VEVENT") continue;
    const event = component as VEvent;
    if (event.status === "CANCELLED" || declined(event, own)) continue;
    const excluded = exclusions(event);
    let instances: ReturnType<typeof ical.expandRecurringEvent>;
    try {
      // Excluded dates are matched here, not by node-ical: it matches a date-only one against each instance's UTC date,
      // so an evening repeat in the Americas lost the evening before (step 5's review, C9).
      instances = ical.expandRecurringEvent(event, { from, to, expandOngoing: true, maxIterations: 5_000, excludeExdates: false });
    } catch {
      // A rule too long to walk: left out rather than guessed at.
      continue;
    }
    for (const instance of instances) {
      if (instance.event.status === "CANCELLED" || declined(instance.event, own)) continue;
      const start = inZone(new Date(instance.start), zone, instance.isFullDay);
      const end = inZone(new Date(instance.end), zone, instance.isFullDay);
      if (excluded.instants.has(instance.start.getTime())) continue;
      // A day excluded: an all-day instance's own date, a timed one's day in its own zone (the person's when it has none).
      const ownZone = (instance.start as { tz?: string }).tz;
      if (excluded.days.has(instance.isFullDay ? ownDate(instance.start) : calendarDay(start, ownZone && knownZone(ownZone) && !/^(Etc\/)?UTC$/i.test(ownZone) ? ownZone : zone))) continue;
      const days = instance.isFullDay ? { first: ownDate(new Date(instance.start)), after: ownDate(new Date(instance.end)) > ownDate(new Date(instance.start)) ? ownDate(new Date(instance.end)) : dayAfter(ownDate(new Date(instance.start))) } : null;
      events.push({ title: shortened(valueOf(instance.summary) || "(no title)", 200), start, end, allDay: instance.isFullDay, location: shortened(valueOf(instance.event.location), 120) || null, days, free: String((instance.event as { transparency?: unknown }).transparency ?? "").toUpperCase() === "TRANSPARENT" });
    }
  }
  return events.sort((a, b) => a.start.getTime() - b.start.getTime() || a.title.localeCompare(b.title));
}

/** A repeat's excluded dates: whole days (a date-only EXDATE) and exact instants. */
function exclusions(event: VEvent): { readonly days: ReadonlySet<string>; readonly instants: ReadonlySet<number> } {
  const days = new Set<string>();
  const instants = new Set<number>();
  for (const at of new Set(Object.values((event as { exdate?: Record<string, unknown> }).exdate ?? {}))) {
    if (!(at instanceof Date)) continue;
    if ((at as { dateOnly?: boolean }).dateOnly) days.add(ownDate(at));
    else instants.add(at.getTime());
  }
  return { days, instants };
}

/** A zone name this computer knows (node-ical keeps an unknown TZID's name but reads its times as this computer's). */
function knownZone(name: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

/** A floating time (no zone of its own, or one nobody knows) as the person's wall clock, never this computer's (C8). */
function inZone(at: Date & { tz?: string }, zone: string, allDay: boolean): Date {
  if (allDay || (at.tz && knownZone(at.tz))) return at;
  return instantOf({ year: at.getFullYear(), month: at.getMonth() + 1, day: at.getDate(), hour: at.getHours(), minute: at.getMinutes() }, zone);
}

/** An invitation one of the person's own addresses declined. */
function declined(event: VEvent, own: ReadonlySet<string>): boolean {
  if (own.size === 0) return false;
  const attendees = (event as { attendee?: unknown }).attendee;
  const list = Array.isArray(attendees) ? attendees : attendees ? [attendees] : [];
  return list.some((attendee) => {
    const value = attendee as { val?: string; params?: { PARTSTAT?: string } };
    return typeof value.val === "string" && own.has(value.val.replace(/^mailto:/i, "").toLowerCase()) && value.params?.PARTSTAT?.toUpperCase() === "DECLINED";
  });
}

function shortened(text: string, most: number): string {
  const characters = Array.from(text.replace(/\s+/g, " ").trim());
  return characters.length > most ? `${characters.slice(0, most - 1).join("")}…` : characters.join("");
}

function dayAfter(day: string): string {
  const [year, month, date] = day.split("-").map(Number) as [number, number, number];
  const next = new Date(Date.UTC(year, month - 1, date + 1));
  return next.toISOString().slice(0, 10);
}

/**
 * An ICS address as fetched: webcal as https; plain http only to this computer and only in a check run (its stand-in;
 * check-run.ts strips SUREHAND_CHECK from a packaged core: C7).
 */
export function icsAddress(given: string): URL | string {
  let url: URL;
  try {
    url = new URL(given.trim().replace(/^webcals?:\/\//i, "https://"));
  } catch {
    return "That isn't a calendar address: copy the whole address, starting with https:// or webcal://.";
  }
  if (url.protocol === "https:") return url;
  if (url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost") && process.env["SUREHAND_CHECK"] === "1") return url;
  return "Calendar addresses start with https:// or webcal://.";
}

/** A fetch failure in words the person can act on (C11). */
function reachProblem(error: unknown): string {
  const cause = (error as { cause?: { code?: string } })?.cause?.code ?? "";
  const text = `${cause} ${error instanceof Error ? `${error.name} ${error.message}` : String(error)}`;
  if (/TimeoutError|timed? ?out|aborted due to timeout/i.test(text)) return "The calendar took too long to answer: try again in a moment.";
  if (/ENOTFOUND|EAI_AGAIN/.test(text)) return "hubnx Agent couldn't find that calendar's server: check the address, and that you're online.";
  if (/CERT|SSL|TLS|self.signed/i.test(text)) return "The calendar's server didn't prove who it is (its certificate failed), so hubnx Agent didn't read it.";
  if (/AbortError/.test(text)) return "Stopped before the calendar was read.";
  return "hubnx Agent couldn't reach the calendar: check you're online, then try again.";
}

/**
 * Reads a calendar file from its address: every redirect checked as the address was (never to plain http or a
 * stranger's scheme: C7), never more than the limit read (counted as it comes: C6), refusals in words.
 */
export async function fetchIcs(given: string, signal?: AbortSignal): Promise<string> {
  let url = icsAddress(given);
  if (typeof url === "string") throw new Error(url);
  const stop = signal ? AbortSignal.any([signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000);
  let response: Response | null = null;
  for (let hop = 0; hop < 5; hop++) {
    response = await fetch(url, { headers: { accept: "text/calendar, text/plain;q=0.5" }, redirect: "manual", signal: stop }).catch((error: unknown) => {
      throw new Error(reachProblem(error));
    });
    if (response.status < 300 || response.status >= 400) break;
    const next = icsAddress(new URL(response.headers.get("location") ?? "", url).toString());
    if (typeof next === "string") throw new Error("The calendar's address sent hubnx Agent somewhere it won't go: copy the address again.");
    url = next;
    response = null;
  }
  if (!response) throw new Error("The calendar's address kept sending hubnx Agent elsewhere: copy the address again.");
  if (response.status === 401 || response.status === 403 || response.status === 404) throw new Error("The calendar refused that address: it may have been reset, or copied only in part. Copy it again.");
  if (!response.ok) throw new Error(`The calendar's server answered ${response.status}: try again later.`);
  let text = "";
  const reader = response.body?.getReader();
  const decoder = new TextDecoder();
  try {
    for (;;) {
      const { done, value } = reader ? await reader.read() : { done: true, value: undefined };
      if (done) break;
      text += decoder.decode(value, { stream: true });
      if (text.length > largestCalendar) {
        await reader?.cancel();
        throw new Error("That calendar is too large to read here.");
      }
    }
  } catch (error) {
    if (error instanceof Error && error.message === "That calendar is too large to read here.") throw error;
    throw new Error(reachProblem(error));
  }
  if (!/BEGIN:VCALENDAR/i.test(text)) throw new Error("That address doesn't give a calendar: check it's the ICS (iCal) address, not the page's.");
  return text;
}

/** iCloud's calendars by CalDAV, read-only, with the person's Apple Account and an app-specific password. */
export async function caldavEvents(account: { readonly user: string; readonly password: string; readonly serverUrl?: string }, from: Date, to: Date, zone: string, signal?: AbortSignal): Promise<CalendarEvent[]> {
  // A timeout and the turn's stop, so a hanging server never holds Settings or a turn (C13).
  const stop = signal ? AbortSignal.any([signal, AbortSignal.timeout(45_000)]) : AbortSignal.timeout(45_000);
  const abandoned = new Promise<never>((_, reject) => stop.addEventListener("abort", () => reject(new Error(signal?.aborted ? "Stopped before the calendar was read." : "iCloud took too long to answer: try again in a moment.")), { once: true }));
  const work = (async () => {
    let client: Awaited<ReturnType<typeof createDAVClient>>;
    try {
      client = await createDAVClient({ serverUrl: account.serverUrl ?? "https://caldav.icloud.com", credentials: { username: account.user, password: account.password }, authMethod: "Basic", defaultAccountType: "caldav" });
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      // A wrong email and a wrong password look the same to iCloud: both said (C11).
      throw new Error(/401|unauthor/i.test(text) ? "iCloud didn't accept that Apple Account email and app-specific password." : "hubnx Agent couldn't reach iCloud's calendars: check you're online, then try again.");
    }
    const events: CalendarEvent[] = [];
    try {
      for (const calendar of await client.fetchCalendars()) {
        if (calendar.components && !calendar.components.includes("VEVENT")) continue;
        const objects = await client.fetchCalendarObjects({ calendar, timeRange: { start: from.toISOString(), end: to.toISOString() } });
        for (const object of objects) if (typeof object.data === "string") events.push(...eventsFromIcs(object.data, from, to, zone, [account.user]));
      }
    } catch {
      throw new Error("iCloud's calendars couldn't be read just now: try again in a while.");
    }
    return events.sort((a, b) => a.start.getTime() - b.start.getTime());
  })();
  return Promise.race([work, abandoned]);
}

/**
 * Events as the person reads them, in their zone and clock: each day's heading when there's more than one, all-day
 * ones first, "9:00 AM–9:30 AM Standup · Room 4", and "Free after 3:00 PM" for a day with something on.
 */
export function eventsWords(events: readonly CalendarEvent[], days: readonly string[], zone: string, now: Date): string {
  const today = calendarDay(now, zone);
  const out: string[] = [];
  for (const day of days) {
    // A timed event shows on every day it overlaps (a red-eye, a conference: C2); an all-day one on its own dates (C1).
    const dayStart = instantOf(wallOf(day), zone);
    const dayEnd = instantOf(wallOf(dayAfter(day)), zone);
    const onDay = events.filter((event) => (event.days ? event.days.first <= day && day < event.days.after : event.start < dayEnd && event.end > dayStart));
    if (days.length > 1) out.push(`${day === today ? "Today" : calendarDayWords(day, today)}:`);
    if (onDay.length === 0) {
      out.push(day === today ? "Nothing on your calendar today." : "Nothing on.");
      continue;
    }
    const time = (at: Date) => {
      const wall = wallTimeAt(at, zone);
      return clockWords(wall.hour, wall.minute);
    };
    const freeMark = (event: CalendarEvent) => (event.free ? " (marked free)" : "");
    for (const event of onDay.filter((each) => each.allDay)) out.push(`- All day: ${event.title}${event.location ? ` · ${event.location}` : ""}${freeMark(event)}`);
    const timed = onDay.filter((each) => !each.allDay);
    // At most 40 a day: a feed of a few-minute repeat can't fill the AI's reading (C5).
    for (const event of timed.slice(0, 40)) {
      const from = event.start < dayStart ? "earlier" : time(event.start);
      const until = event.end > dayEnd ? `${time(event.end)} the next day` : time(event.end);
      out.push(`- ${from}–${until} ${event.title}${event.location ? ` · ${event.location}` : ""}${freeMark(event)}`);
    }
    if (timed.length > 40) out.push(`- and ${timed.length - 40} more`);
    const busy = timed.filter((each) => !each.free);
    const lastEnd = busy.reduce<Date | null>((latest, event) => (latest === null || event.end > latest ? event.end : latest), null);
    // Free after the last busy one, when it ends that day; one running past midnight says so instead.
    if (lastEnd && lastEnd <= dayEnd) out.push(`Free after ${time(lastEnd)}.`);
    else if (lastEnd) out.push("Busy past midnight.");
  }
  return out.join("\n");
}

function wallOf(day: string): WallTime {
  const [year, month, date] = day.split("-").map(Number) as [number, number, number];
  return { year, month, day: date, hour: 0, minute: 0 };
}
