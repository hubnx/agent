// Step 5c's calendar (docs/decisions/v1-step5.md › 5): repeats with moved and canceled instances, Outlook's Windows
// zone names, all-day events, the day in the person's zone and clock.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { eventsFromIcs, eventsWords, fetchIcs, icsAddress } from "./read.ts";

/** A calendar as Google or Outlook gives one: a weekly standup (one week canceled, one moved), a Windows-zoned call, a holiday. */
export const sampleCalendar = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "PRODID:-//hubnx Agent//Test//EN",
  "BEGIN:VEVENT",
  "UID:standup@example.com",
  "DTSTAMP:20261101T000000Z",
  "DTSTART;TZID=America/Los_Angeles:20261102T090000",
  "DTEND;TZID=America/Los_Angeles:20261102T093000",
  "RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR",
  "EXDATE;TZID=America/Los_Angeles:20261119T090000",
  "SUMMARY:Standup",
  "LOCATION:Room 4",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:standup@example.com",
  "DTSTAMP:20261101T000000Z",
  "RECURRENCE-ID;TZID=America/Los_Angeles:20261118T090000",
  "DTSTART;TZID=America/Los_Angeles:20261118T110000",
  "DTEND;TZID=America/Los_Angeles:20261118T113000",
  "SUMMARY:Standup (moved)",
  "LOCATION:Room 4",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:call@example.com",
  "DTSTAMP:20261101T000000Z",
  "DTSTART;TZID=Eastern Standard Time:20261117T150000",
  "DTEND;TZID=Eastern Standard Time:20261117T160000",
  "SUMMARY:Call with Jo",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:holiday@example.com",
  "DTSTAMP:20261101T000000Z",
  "DTSTART;VALUE=DATE:20261126",
  "DTEND;VALUE=DATE:20261127",
  "SUMMARY:Thanksgiving",
  "END:VEVENT",
  "END:VCALENDAR",
  "",
].join("\r\n");

const zone = "America/Los_Angeles";

describe("the calendar, read", () => {
  it("expands a weekly repeat with its moved instance moved and its cancelled one gone", () => {
    const events = eventsFromIcs(sampleCalendar, new Date("2026-11-17T08:00:00Z"), new Date("2026-11-20T08:00:00Z"), zone);
    expect(events.map((event) => [event.title, event.start.toISOString()])).toEqual([
      ["Standup", "2026-11-17T17:00:00.000Z"],
      ["Call with Jo", "2026-11-17T20:00:00.000Z"],
      ["Standup (moved)", "2026-11-18T19:00:00.000Z"],
    ]);
  });

  it("says a day in the person's zone and clock, all-day first, with when they're free", () => {
    const now = new Date("2026-11-17T15:00:00Z");
    const events = eventsFromIcs(sampleCalendar, new Date("2026-11-17T08:00:00Z"), new Date("2026-11-28T08:00:00Z"), zone);
    expect(eventsWords(events, ["2026-11-17"], zone, now)).toBe("- 9:00 AM–9:30 AM Standup · Room 4\n- 12:00 PM–1:00 PM Call with Jo\nFree after 1:00 PM.");
    // A Thursday: the weekday standup too, after the all-day one.
    expect(eventsWords(events, ["2026-11-26"], zone, now)).toBe("- All day: Thanksgiving\n- 9:00 AM–9:30 AM Standup · Room 4\nFree after 9:30 AM.");
    expect(eventsWords([], ["2026-11-17"], zone, now)).toBe("Nothing on your calendar today.");
    expect(eventsWords(events, ["2026-11-17", "2026-11-18"], zone, now).split("\n")[0]).toBe("Today:");
  });

  it("takes https and webcal addresses, never plain http beyond this computer, and to this computer only in a check run (step 5's review, C7)", () => {
    expect(String(icsAddress("webcal://p01-calendars.icloud.com/x.ics"))).toBe("https://p01-calendars.icloud.com/x.ics");
    expect(icsAddress("http://evil.example/cal.ics")).toBe("Calendar addresses start with https:// or webcal://.");
    expect(icsAddress("http://127.0.0.1:9/cal.ics")).toBe("Calendar addresses start with https:// or webcal://.");
    vi.stubEnv("SUREHAND_CHECK", "1");
    expect(String(icsAddress("http://127.0.0.1:9/cal.ics"))).toBe("http://127.0.0.1:9/cal.ics");
  });
});

/** A calendar file of these events (each a list of VEVENT lines). */
const calendarOf = (...events: (readonly string[])[]) => ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//hubnx Agent//Test//EN", ...events.flatMap((lines, index) => ["BEGIN:VEVENT", `UID:e${index}@example.com`, "DTSTAMP:20261101T000000Z", ...lines, "END:VEVENT"]), "END:VCALENDAR", ""].join("\r\n");
const week = [new Date("2026-11-16T00:00:00Z"), new Date("2026-11-24T00:00:00Z")] as const;
const now = new Date("2026-11-17T15:00:00Z");

describe("the calendar, read right (step 5's review)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("C1: an all-day event is on its own date, even on a computer east of UTC", () => {
    const before = process.env["TZ"];
    process.env["TZ"] = "Asia/Tokyo";
    try {
      const events = eventsFromIcs(calendarOf(["DTSTART;VALUE=DATE:20261119", "DTEND;VALUE=DATE:20261120", "SUMMARY:Holiday"]), ...week, "Asia/Tokyo");
      expect(events[0]?.days).toEqual({ first: "2026-11-19", after: "2026-11-20" });
      expect(eventsWords(events, ["2026-11-19"], "Asia/Tokyo", now)).toBe("- All day: Holiday");
      // The 18th is today in Tokyo at this "now": the holiday is not on it.
      expect(eventsWords(events, ["2026-11-18"], "Asia/Tokyo", now)).toBe("Nothing on your calendar today.");
    } finally {
      if (before === undefined) delete process.env["TZ"];
      else process.env["TZ"] = before;
    }
  });

  it("C2: an event past midnight is on both days, and the first isn't 'free after' its start", () => {
    const events = eventsFromIcs(calendarOf(["DTSTART;TZID=America/Los_Angeles:20261118T220000", "DTEND;TZID=America/Los_Angeles:20261119T020000", "SUMMARY:Red-eye"]), ...week, zone);
    expect(eventsWords(events, ["2026-11-18"], zone, now)).toBe("- 10:00 PM–2:00 AM the next day Red-eye\nBusy past midnight.");
    expect(eventsWords(events, ["2026-11-19"], zone, now)).toBe("- earlier–2:00 AM Red-eye\nFree after 2:00 AM.");
  });

  it("C5: a day of many events shows 40 and says how many more", () => {
    // Fifty five-minute pings from 9 AM in Los Angeles (17:00 UTC), one every five minutes.
    const at = (index: number) => `20261118T${String(17 + Math.floor((index * 5) / 60)).padStart(2, "0")}${String((index * 5) % 60).padStart(2, "0")}00Z`;
    const many = Array.from({ length: 50 }, (_, index) => [`DTSTART:${at(index)}`, "DURATION:PT5M", `SUMMARY:Ping ${index}`]);
    const events = eventsFromIcs(calendarOf(...many), ...week, zone);
    const words = eventsWords(events, ["2026-11-18"], zone, now).split("\n");
    expect(words.filter((line) => line.startsWith("- ") && line.includes("Ping"))).toHaveLength(40);
    expect(words).toContain("- and 10 more");
  });

  it("C8: a floating time (and a zone nobody knows) is the person's wall clock, not this computer's", () => {
    const events = eventsFromIcs(calendarOf(["DTSTART:20261118T090000", "DTEND:20261118T093000", "SUMMARY:Dentist"], ["DTSTART;TZID=Nowhere/Special:20261118T110000", "DTEND;TZID=Nowhere/Special:20261118T113000", "SUMMARY:Odd zone"]), ...week, "Asia/Tokyo");
    expect(eventsWords(events, ["2026-11-18"], "Asia/Tokyo", now)).toBe("- 9:00 AM–9:30 AM Dentist\n- 11:00 AM–11:30 AM Odd zone\nFree after 11:30 AM.");
  });

  it("C9: a date-only exclusion takes out that evening's class, not the one the evening before", () => {
    const events = eventsFromIcs(calendarOf(["DTSTART;TZID=America/Los_Angeles:20261116T200000", "DTEND;TZID=America/Los_Angeles:20261116T210000", "RRULE:FREQ=DAILY;COUNT=5", "EXDATE;VALUE=DATE:20261117", "EXDATE;TZID=America/Los_Angeles:20261119T200000", "SUMMARY:Class"]), ...week, zone);
    expect(events.map((event) => event.start.toISOString())).toEqual(["2026-11-17T04:00:00.000Z", "2026-11-19T04:00:00.000Z", "2026-11-21T04:00:00.000Z"]);
  });

  it("C10: an event marked free and an invitation the person declined don't make them busy", () => {
    const events = eventsFromIcs(calendarOf(
      ["DTSTART;TZID=America/Los_Angeles:20261118T090000", "DTEND;TZID=America/Los_Angeles:20261118T100000", "SUMMARY:Standup"],
      ["DTSTART;TZID=America/Los_Angeles:20261118T150000", "DTEND;TZID=America/Los_Angeles:20261118T170000", "TRANSP:TRANSPARENT", "SUMMARY:Focus time"],
      ["DTSTART;TZID=America/Los_Angeles:20261118T180000", "DTEND;TZID=America/Los_Angeles:20261118T190000", "ATTENDEE;PARTSTAT=DECLINED:mailto:Sam@Example.com", "SUMMARY:Drinks"],
    ), ...week, zone, ["sam@example.com"]);
    expect(eventsWords(events, ["2026-11-18"], zone, now)).toBe("- 9:00 AM–10:00 AM Standup\n- 3:00 PM–5:00 PM Focus time (marked free)\nFree after 10:00 AM.");
  });
});

describe("the calendar's address, fetched (step 5's review)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  async function serve(answer: (url: string, reply: import("node:http").ServerResponse) => void) {
    const server = createServer((request, reply) => answer(request.url ?? "/", reply));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => new Promise((resolve) => server.close(resolve)) };
  }

  it("C7: each redirect is checked as the address was: never on to plain http elsewhere", async () => {
    vi.stubEnv("SUREHAND_CHECK", "1");
    const server = await serve((url, reply) => (url === "/moved" ? reply.writeHead(302, { location: "/cal.ics" }).end() : url === "/away" ? reply.writeHead(302, { location: "http://evil.example/cal.ics" }).end() : reply.writeHead(200).end(sampleCalendar)));
    try {
      expect(await fetchIcs(`${server.url}/moved`)).toBe(sampleCalendar);
      await expect(fetchIcs(`${server.url}/away`)).rejects.toThrow("The calendar's address sent hubnx Agent somewhere it won't go: copy the address again.");
    } finally {
      await server.close();
    }
  });

  it("C6: a calendar past the limit stops being read as it comes, not after it's all in memory", async () => {
    vi.stubEnv("SUREHAND_CHECK", "1");
    let sent = 0;
    const server = await serve((_url, reply) => {
      reply.writeHead(200, { "content-type": "text/calendar" });
      const chunk = "X".repeat(1024 * 1024);
      const more = () => {
        while (sent < 64 && reply.write(chunk)) sent++;
        if (sent < 64) reply.once("drain", () => ((sent++), more()));
        else reply.end();
      };
      more();
    });
    try {
      await expect(fetchIcs(`${server.url}/huge.ics`)).rejects.toThrow("That calendar is too large to read here.");
      expect(sent).toBeLessThan(64);
    } finally {
      await server.close();
    }
  });

  it("C11: a server that can't be reached is said in words with what to do", async () => {
    vi.stubEnv("SUREHAND_CHECK", "1");
    await expect(fetchIcs("http://127.0.0.1:1/cal.ics")).rejects.toThrow("hubnx Agent couldn't reach the calendar: check you're online, then try again.");
  });
});

describe("iCloud's calendars by CalDAV, on a stand-in server (decision 1)", () => {
  it("signs in with the app-specific password and reads the events in the window asked for", async () => {
    const { standInCaldav } = await import("./stand-in.ts");
    const { caldavEvents } = await import("./read.ts");
    const server = await standInCaldav({ user: "sam@icloud.com", password: "abcd-efgh-ijkl-mnop", calendars: [sampleCalendar] });
    try {
      const events = await caldavEvents({ user: "sam@icloud.com", password: "abcd-efgh-ijkl-mnop", serverUrl: server.url }, new Date("2026-11-17T08:00:00Z"), new Date("2026-11-18T08:00:00Z"), zone);
      expect(events.map((event) => event.title)).toEqual(["Standup", "Call with Jo"]);
      await expect(caldavEvents({ user: "sam@icloud.com", password: "wrong", serverUrl: server.url }, new Date(), new Date(), zone)).rejects.toThrow("iCloud didn't accept that Apple Account email and app-specific password.");
    } finally {
      await server.close();
    }
  });
});

describe("iCloud that never answers (step 5's review, C13)", () => {
  it("lets go when the turn is stopped, instead of holding it", async () => {
    const { caldavEvents } = await import("./read.ts");
    const server = createServer(() => undefined);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 200);
    try {
      await expect(caldavEvents({ user: "sam@icloud.com", password: "abcd-efgh-ijkl-mnop", serverUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }, new Date(), new Date(), zone, stop.signal)).rejects.toThrow("Stopped before the calendar was read.");
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
