import { afterEach, describe, expect, it } from "vitest";
import { calendarDate, calendarDayWords, catchUpWindowMs, describeTiming, describeWhen, nextRun, nextRunsWords, parseTiming, runsBetween, type Timing } from "./timing.ts";
import { calendarDay, clockTime, clockWords, instantOf, intlLocale, isTimeZone, localeClockStyle, localeDateOrder, spendingMonth, spendingMonthStart, useClockStyle, useComputerZone, useDateOrder, wallTimeAt } from "./zoned.ts";

const at = (iso: string) => new Date(iso);
const setUp = at("2026-01-01T00:00:00Z");

describe("wall time in a zone, on the days clocks change (docs/port/schedules.md › 6)", () => {
  it("runs a time skipped when clocks go forward when the gap ends", () => {
    // Lisbon: 01:00 → 02:00 on 29 March; New York: 02:00 → 03:00 on 8 March; Lord Howe moves half an hour.
    expect(instantOf({ year: 2026, month: 3, day: 29, hour: 1, minute: 30 }, "Europe/Lisbon").toISOString()).toBe("2026-03-29T01:00:00.000Z");
    expect(wallTimeAt(instantOf({ year: 2026, month: 3, day: 8, hour: 2, minute: 30 }, "America/New_York"), "America/New_York")).toMatchObject({ hour: 3, minute: 0 });
    expect(wallTimeAt(instantOf({ year: 2026, month: 10, day: 4, hour: 2, minute: 15 }, "Australia/Lord_Howe"), "Australia/Lord_Howe")).toMatchObject({ hour: 2, minute: 30 });
  });

  it("runs a time that happens twice when clocks go back the first time", () => {
    expect(instantOf({ year: 2026, month: 10, day: 25, hour: 1, minute: 30 }, "Europe/Lisbon").toISOString()).toBe("2026-10-25T00:30:00.000Z");
    expect(instantOf({ year: 2026, month: 11, day: 1, hour: 1, minute: 30 }, "America/New_York").toISOString()).toBe("2026-11-01T05:30:00.000Z");
  });

  it("knows the system's zones and nothing else", () => {
    expect(isTimeZone("Europe/Lisbon")).toBe(true);
    expect(isTimeZone("Mars/Olympus")).toBe(false);
    expect(isTimeZone("")).toBe(false);
  });
});

describe("nextRun", () => {
  const daily = (times: string[], weekdays = [1, 2, 3, 4, 5, 6, 7]) => parseTiming({ kind: "daily", times, weekdays }) as Timing;

  it("runs a daily time once on the day clocks go forward and once on the day they go back", () => {
    const timing = daily(["01:30"]);
    const runs = (from: string, to: string) => {
      const found: string[] = [];
      for (let next = nextRun(timing, "Europe/Lisbon", setUp, at(from)); next && next <= at(to); next = nextRun(timing, "Europe/Lisbon", setUp, next)) found.push(next.toISOString());
      return found;
    };
    expect(runs("2026-03-28T12:00:00Z", "2026-03-30T12:00:00Z")).toEqual(["2026-03-29T01:00:00.000Z", "2026-03-30T00:30:00.000Z"]);
    expect(runs("2026-10-24T12:00:00Z", "2026-10-26T12:00:00Z")).toEqual(["2026-10-25T00:30:00.000Z", "2026-10-26T01:30:00.000Z"]);
  });

  it("keeps the schedule's own zone: 08:00 in Tokyo is 23:00 UTC the day before", () => {
    expect(nextRun(daily(["08:00"]), "Asia/Tokyo", setUp, at("2026-11-13T12:00:00Z"))!.toISOString()).toBe("2026-11-13T23:00:00.000Z");
  });

  it("skips days not chosen: weekdays only", () => {
    // Friday 13 November 2026, after 08:00 in Lisbon: next is Monday.
    expect(nextRun(daily(["08:00"], [1, 2, 3, 4, 5]), "Europe/Lisbon", setUp, at("2026-11-13T09:00:00Z"))!.toISOString()).toBe("2026-11-16T08:00:00.000Z");
  });

  it("runs on the month's last day when the chosen day is past its end", () => {
    const monthly = parseTiming({ kind: "monthly", day: 31, time: "09:00" }) as Timing;
    expect(nextRun(monthly, "UTC", setUp, at("2027-02-01T00:00:00Z"))!.toISOString()).toBe("2027-02-28T09:00:00.000Z");
    expect(nextRun(monthly, "UTC", setUp, at("2028-02-01T00:00:00Z"))!.toISOString()).toBe("2028-02-29T09:00:00.000Z");
  });

  it("runs a one-time schedule once, then never", () => {
    const once = parseTiming({ kind: "once", date: "2026-12-01", time: "09:00" }) as Timing;
    const first = nextRun(once, "Europe/Lisbon", setUp, at("2026-11-13T00:00:00Z"))!;
    expect(first.toISOString()).toBe("2026-12-01T09:00:00.000Z");
    expect(nextRun(once, "Europe/Lisbon", setUp, first)).toBeNull();
  });

  it("measures 'every' from when it was set up, and counts a week asleep without stepping through it", () => {
    const every = parseTiming({ kind: "every", minutes: 5 }) as Timing;
    const from = at("2026-11-13T10:02:00Z");
    expect(nextRun(every, "UTC", from, at("2026-11-13T10:03:00Z"))!.toISOString()).toBe("2026-11-13T10:07:00.000Z");
    expect(runsBetween(every, "UTC", from, at("2026-11-13T10:07:00Z"), at("2026-11-20T10:07:00Z"))).toEqual({ count: 2016, latest: at("2026-11-20T10:07:00Z") });
  });
});

describe("parseTiming refuses what it can't run, saying why", () => {
  it.each([
    [{ kind: "every", minutes: 1 }, "from 5"],
    [{ kind: "daily", times: ["25:00"] }, "HH:MM"],
    [{ kind: "daily", times: ["08:00"], weekdays: [0] }, "1 (Monday)"],
    [{ kind: "once", date: "2026-02-30", time: "09:00" }, "isn't a date"],
    [{ kind: "cron", expression: "0 9 15 * 1" }, '"once", "daily"'],
  ])("%j", (input, reason) => {
    expect(parseTiming(input)).toContain(reason);
  });
});

describe("plain words", () => {
  it("says when, in the person's place", () => {
    expect(describeTiming(parseTiming({ kind: "daily", times: ["08:00"], weekdays: [1, 2, 3, 4, 5] }) as Timing, "Europe/Lisbon")).toBe("every weekday at 8:00 AM (Lisbon time)");
    expect(describeTiming(parseTiming({ kind: "every", minutes: 120 }) as Timing, "UTC")).toBe("every 2 hours");
    expect(describeTiming(parseTiming({ kind: "monthly", day: 31, time: "9:00" }) as Timing, "America/New_York")).toBe("on the 31st of every month (or its last day) at 9:00 AM (New York time)");
    const now = at("2026-11-13T12:00:00Z"); // a Friday
    expect(describeWhen(at("2026-11-14T08:00:00Z"), "Europe/Lisbon", now)).toBe("tomorrow at 8:00 AM (Lisbon time)");
    expect(describeWhen(at("2026-11-17T08:00:00Z"), "Europe/Lisbon", now)).toBe("Tuesday at 8:00 AM (Lisbon time)");
    expect(describeWhen(at("2027-01-05T08:00:00Z"), "Europe/Lisbon", now)).toBe("5 January 2027 at 8:00 AM (Lisbon time)");
  });

  it("gives a briefing two hours to run late, a five-minute check two and a half minutes", () => {
    expect(catchUpWindowMs(parseTiming({ kind: "daily", times: ["08:00"] }) as Timing)).toBe(2 * 60 * 60_000);
    expect(catchUpWindowMs(parseTiming({ kind: "every", minutes: 5 }) as Timing)).toBe(150_000);
  });
});

describe("long gaps (the schedules review)", () => {
  it("finds the latest time of a schedule with many times a day after two months off, without counting each", () => {
    const times = Array.from({ length: 24 }, (_, hour) => `${String(hour).padStart(2, "0")}:00`);
    const timing = parseTiming({ kind: "daily", times }) as Timing;
    const result = runsBetween(timing, "UTC", setUp, at("2026-01-01T00:00:00Z"), at("2026-03-02T10:30:00Z"));
    expect(result).toEqual({ count: null, latest: at("2026-03-02T10:00:00Z") });
    expect(parseTiming({ kind: "daily", times: [...times, "23:30"] })).toContain("from one to 24 times");
  });

  it("counts monthly and one-time runs exactly, however long the gap (the second review)", () => {
    const monthly = parseTiming({ kind: "monthly", day: 1, time: "09:00" }) as Timing;
    expect(runsBetween(monthly, "UTC", setUp, at("2026-01-02T00:00:00Z"), at("2026-02-15T00:00:00Z"))).toEqual({ count: 1, latest: at("2026-02-01T09:00:00Z") });
    expect(runsBetween(monthly, "UTC", setUp, at("2026-01-02T00:00:00Z"), at("2026-05-15T00:00:00Z"))).toEqual({ count: 4, latest: at("2026-05-01T09:00:00Z") });
    const once = parseTiming({ kind: "once", date: "2026-10-01", time: "09:00" }) as Timing;
    expect(runsBetween(once, "UTC", setUp, at("2026-09-01T00:00:00Z"), at("2026-11-13T00:00:00Z"))).toEqual({ count: 1, latest: at("2026-10-01T09:00:00Z") });
  });
});

// v1-step2.md › Review of 2b, 5: every time in words reads as the computer's clock does, 12- or 24-hour.
describe("times as the computer's clock shows them", () => {
  afterEach(() => useClockStyle("12_hour"));

  it("says 12-hour times with AM and PM, noon and midnight included", () => {
    expect([clockWords(0, 5), clockWords(9, 30), clockWords(12, 0), clockWords(23, 59)]).toEqual(["12:05 AM", "9:30 AM", "12:00 PM", "11:59 PM"]);
    expect(clockTime("2026-11-14T17:29:00.000Z", "America/Los_Angeles")).toBe("9:29 AM");
  });

  it("says 24-hour times on a 24-hour computer, in schedules, cards and receipts alike", () => {
    useClockStyle("24_hour");
    expect([clockWords(0, 5), clockWords(9, 30), clockWords(23, 59)]).toEqual(["00:05", "09:30", "23:59"]);
    expect(clockTime("2026-11-14T17:29:00.000Z", "America/Los_Angeles")).toBe("09:29");
    expect(describeTiming(parseTiming({ kind: "daily", times: ["08:00", "18:30"], weekdays: [1, 2, 3, 4, 5] }) as Timing, "Europe/Lisbon")).toBe("every weekday at 08:00 and 18:30 (Lisbon time)");
    expect(describeWhen(at("2026-11-14T08:00:00Z"), "Europe/Lisbon", at("2026-11-13T12:00:00Z"))).toBe("tomorrow at 08:00 (Lisbon time)");
  });

  it("knows each locale's own clock, for the headless command", () => {
    expect(localeClockStyle("en-US")).toBe("12_hour");
    expect(localeClockStyle("en-GB")).toBe("24_hour");
    expect(localeClockStyle("de-DE")).toBe("24_hour");
  });
});

describe("a schedule's next runs, for its setup card (v1-screens.md › Step 3)", () => {
  const now = new Date("2026-11-17T16:30:00.000Z"); // Tuesday 4:30 PM in Lisbon
  it("says each day once, then the zone", () => {
    expect(nextRunsWords(parseTiming({ kind: "every", minutes: 60 }) as Timing, "Europe/Lisbon", now, now)).toMatch(/^today at \d{1,2}:30 PM, \d{1,2}:30 PM and \d{1,2}:30 PM \(Lisbon time\)$/);
    expect(nextRunsWords(parseTiming({ kind: "daily", times: ["09:00"] }) as Timing, "Europe/Lisbon", now, now)).toBe("tomorrow at 9:00 AM, Thursday at 9:00 AM and Friday at 9:00 AM (Lisbon time)");
  });
  it("gives a one-time schedule its one run, and none once its time has passed", () => {
    expect(nextRunsWords(parseTiming({ kind: "once", date: "2026-11-18", time: "10:00" }) as Timing, "Europe/Lisbon", now, now)).toBe("tomorrow at 10:00 AM (Lisbon time)");
    expect(nextRunsWords(parseTiming({ kind: "once", date: "2026-11-16", time: "10:00" }) as Timing, "Europe/Lisbon", now, now)).toBeNull();
  });
});

describe("a schedule's zone, said only when it isn't the computer's (v1-step3.md › 3b: what follows)", () => {
  afterEach(() => useComputerZone(() => null));
  const now = new Date("2026-11-17T16:30:00.000Z");
  const daily = parseTiming({ kind: "daily", times: ["09:00"] }) as Timing;
  it("leaves it out in the computer's own zone, even by another name, and says it once the computer is elsewhere", () => {
    useComputerZone(() => "Europe/Lisbon");
    expect(describeTiming(daily, "Europe/Lisbon")).toBe("every day at 9:00 AM");
    expect(describeWhen(new Date("2026-11-18T09:00:00.000Z"), "Europe/Lisbon", now)).toBe("tomorrow at 9:00 AM");
    useComputerZone(() => "Asia/Calcutta");
    expect(describeTiming(daily, "Asia/Kolkata")).toBe("every day at 9:00 AM");
    // Traveled: the schedule keeps its zone, and now says it.
    useComputerZone(() => "America/New_York");
    expect(describeTiming(daily, "Europe/Lisbon")).toBe("every day at 9:00 AM (Lisbon time)");
    expect(nextRunsWords(daily, "Europe/Lisbon", now, now)).toBe("tomorrow at 9:00 AM, Thursday at 9:00 AM and Friday at 9:00 AM (Lisbon time)");
  });
});

describe("the spending month, turning at midnight where the person is (the debt row \"The cap counts UTC months\")", () => {
  it("turns in Tokyo before UTC, and in Los Angeles after it", () => {
    const tokyoNewYear = new Date("2026-11-30T15:30:00.000Z"); // 00:30 on 1 December in Tokyo
    expect(spendingMonth(tokyoNewYear, "Asia/Tokyo")).toBe("2026-12");
    expect(spendingMonth(tokyoNewYear, "UTC")).toBe("2026-11");
    expect(spendingMonth(new Date("2026-12-01T02:00:00.000Z"), "America/Los_Angeles")).toBe("2026-11");
    expect(calendarDay(tokyoNewYear, "Asia/Tokyo")).toBe("2026-12-01");
  });
  it("knows when this month began and the next begins, across a year's end", () => {
    expect(spendingMonthStart(new Date("2026-11-17T12:00:00.000Z"), "Asia/Tokyo").toISOString()).toBe("2026-10-31T15:00:00.000Z");
    expect(spendingMonthStart(new Date("2026-12-17T12:00:00.000Z"), "America/Los_Angeles", "next").toISOString()).toBe("2027-01-01T08:00:00.000Z");
  });
});

describe("dates in the order the computer's region writes them (v1-step3.md › 3b: spending)", () => {
  afterEach(() => useDateOrder("day_month"));
  it("reads the order from a region", () => {
    expect(localeDateOrder("en-US")).toBe("month_day");
    expect(localeDateOrder("en-GB")).toBe("day_month");
    expect(localeDateOrder("pt-PT")).toBe("day_month");
  });
  it("writes every date the one way: a run's, a reset's, a log day's, a one-time schedule's", () => {
    const later = new Date("2026-12-01T09:00:00.000Z");
    const now = new Date("2026-11-17T12:00:00.000Z");
    useDateOrder("month_day");
    expect(calendarDate(later, "UTC")).toBe("December 1");
    expect(calendarDate(new Date("2027-01-04T09:00:00.000Z"), "UTC", now)).toBe("January 4, 2027");
    expect(describeWhen(later, "UTC", now)).toBe("December 1 at 9:00 AM (UTC time)");
    expect(calendarDayWords("2026-11-16", "2026-11-17")).toBe("Monday, November 16");
    expect(describeTiming(parseTiming({ kind: "once", date: "2026-12-24", time: "18:00" }) as Timing, "UTC")).toBe("on December 24, 2026 at 6:00 PM (UTC time)");
    useDateOrder("day_month");
    expect(calendarDate(later, "UTC")).toBe("1 December");
    expect(calendarDayWords("2026-11-16", "2026-11-17")).toBe("Monday, 16 November");
    expect(calendarDayWords("2025-12-31", "2026-01-02")).toBe("Wednesday, 31 December 2025");
  });
});

describe("a system's locale as Intl takes it (step 6's Linux check)", () => {
  it("reads POSIX locales, and falls back to the default for one it can't, never throwing", () => {
    expect(intlLocale("en_GB.UTF-8")).toBe("en-GB");
    expect(intlLocale("de_DE@euro")).toBe("de-DE");
    expect(intlLocale("C.UTF-8")).toBeUndefined();
    expect(intlLocale("en-US@posix")).toBe("en-US");
    expect(intlLocale("not a locale!")).toBeUndefined();
    expect(localeClockStyle("en-US@posix")).toBe("12_hour");
    expect(localeClockStyle("en_GB.UTF-8")).toBe("24_hour");
  });
});

