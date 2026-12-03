// When an update restarts hubnx Agent (docs/decisions/v1-step6.md › Decided 1): never over work; on the person's word, or
// for a security fix once by itself in their quiet hours; the dot after 7 days.
import { describe, expect, it } from "vitest";
import { opensBehind, overdue, restartHours, restartNow } from "./update-rules.ts";

const base = { ready: { version: "0.2.0", security: false }, askedWhenDone: false, idle: true, cardsWaiting: 0, now: new Date("2026-11-19T11:00:00Z"), timeZone: "America/Los_Angeles", quietHours: { from: 22, until: 7 }, restartedFor: null, untouchedSeconds: 3_600 };
const night = new Date("2026-11-19T11:00:00Z"); // 3:00 AM in Los Angeles
const day = new Date("2026-11-19T20:00:00Z"); // noon

describe("restarting into an update", () => {
  it("never restarts by itself for an ordinary update, and on the person's word only once nothing runs and no card waits", () => {
    expect(restartNow({ ...base, now: night })).toBeNull();
    expect(restartNow({ ...base, askedWhenDone: true, idle: false })).toBeNull();
    expect(restartNow({ ...base, askedWhenDone: true, cardsWaiting: 1 })).toBeNull();
    expect(restartNow({ ...base, askedWhenDone: true })).toBe("asked");
  });

  it("restarts for a security fix once, in quiet hours, when nothing runs and no card waits", () => {
    const security = { ...base, ready: { version: "0.2.1", security: true } };
    expect(restartNow({ ...security, now: day })).toBeNull();
    expect(restartNow({ ...security, now: night, idle: false })).toBeNull();
    expect(restartNow({ ...security, now: night, cardsWaiting: 1 })).toBeNull();
    expect(restartNow({ ...security, now: night })).toBe("security");
    expect(restartNow({ ...security, now: night, restartedFor: "0.2.1" })).toBeNull();
  });

  it("never restarts for a security fix while someone is at the computer, even in quiet hours (step 6's review, A14)", () => {
    expect(restartNow({ ...base, ready: { version: "0.2.1", security: true }, now: night, untouchedSeconds: 120 })).toBeNull();
  });

  it("uses 1 to 5 AM where the person has no quiet hours", () => {
    expect(restartHours({ from: 9, until: 9 })).toEqual({ from: 1, until: 5 });
    expect(restartHours({ from: 22, until: 7 })).toEqual({ from: 22, until: 7 });
  });

  it("puts the dot on an update left waiting 7 days, and on a security fix after 2 (A9)", () => {
    expect(overdue("2026-11-12T11:00:00Z", new Date("2026-11-19T10:59:00Z"), "ordinary")).toBe(false);
    expect(overdue("2026-11-12T11:00:00Z", new Date("2026-11-19T11:00:00Z"), "ordinary")).toBe(true);
    expect(overdue("2026-11-17T11:00:00Z", new Date("2026-11-19T11:00:00Z"), "security")).toBe(true);
    expect(overdue(null, new Date(), "security")).toBe(false);
  });
});

describe("opening after a restart from behind", () => {
  const restart = { version: "0.3.0", front: false, at: "2026-11-19T11:00:00.000Z" };
  it("opens without its window only as the updater's own relaunch, never when the person opens it later (step 6's Windows proof)", () => {
    expect(opensBehind(restart, "0.3.0", new Date("2026-11-19T11:00:40Z"))).toBe(true);
    expect(opensBehind(restart, "0.3.0", new Date("2026-11-19T11:05:00Z"))).toBe(false);
    expect(opensBehind({ ...restart, front: true }, "0.3.0", new Date("2026-11-19T11:00:40Z"))).toBe(false);
    expect(opensBehind(restart, "0.2.0", new Date("2026-11-19T11:00:40Z"))).toBe(false); // the install didn't take
    expect(opensBehind(null, "0.3.0", new Date("2026-11-19T11:00:40Z"))).toBe(false);
  });
});
