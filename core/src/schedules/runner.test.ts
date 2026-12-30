// Step 6's proofs (docs/port/schedules.md): 24 idle hours cost nothing; a night asleep runs a schedule once; a
// crash after a claim never runs it twice; two windows never double a run; daylight saving runs a time once;
// failures are told once, then pause it; a schedule's limit pauses it until the month turns.
import { link, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tryFileLock } from "../safety/file-lock.ts";
import type { CheckResult, CheckSpec, CheckState } from "./checks.ts";
import { fold, scheduleStore, type Action, type ScheduleDefinition, type ScheduleEvent } from "./record.ts";
import { scheduleRunner, type ModelRun, type ModelRunResult, type SaidBy, type ScheduleHost } from "./runner.ts";
import { parseTiming, type Timing } from "./timing.ts";

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "surehand-schedules-"));
});
afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

type Clock = { now: Date };

function harness(clock: Clock, options: { check?: (spec: CheckSpec, saved: CheckState) => Promise<CheckResult>; model?: (run: ModelRun) => Promise<ModelRunResult>; tell?: (text: string) => Promise<void>; timeZone?: string } = {}) {
  const told: string[] = [];
  const by: SaidBy[] = [];
  const modelRuns: ModelRun[] = [];
  let checks = 0;
  const errors: unknown[] = [];
  const host: ScheduleHost = {
    dataFolder: folder,
    tell: async (text, from) => {
      await options.tell?.(text);
      told.push(text);
      by.push(from);
    },
    askModel: async (run) => {
      modelRuns.push(run);
      return options.model ? options.model(run) : { kind: "replied", text: `${run.schedule.name}: done` };
    },
    runCheck: async (spec, saved) => {
      checks++;
      return options.check ? options.check(spec, saved) : { kind: "found", finding: null, outsideContent: null, state: null };
    },
    now: () => clock.now,
    onError: (_event, _id, error) => errors.push(error),
    ...(options.timeZone ? { timeZone: () => options.timeZone! } : {}),
  };
  const runner = scheduleRunner(host);
  return {
    runner,
    told,
    by,
    modelRuns,
    errors,
    checks: () => checks,
    async tickAt(iso: string) {
      clock.now = new Date(iso);
      await runner.tick();
      await runner.settled();
    },
  };
}

async function define(partial: { name?: string; timing: unknown; zone?: string; check?: CheckSpec; action?: Action; setUpAt: string; id?: string }, extra: ScheduleEvent[] = []): Promise<ScheduleDefinition> {
  const definition: ScheduleDefinition = {
    id: partial.id ?? "s1",
    name: partial.name ?? "Morning briefing",
    timing: parseTiming(partial.timing) as Timing,
    zone: partial.zone ?? "Europe/Lisbon",
    check: partial.check ?? { kind: "always" },
    action: partial.action ?? { kind: "ask_model", instruction: "Summarise my day" },
    monthlyLimitUsd: 1,
    setUpAt: partial.setUpAt,
  };
  await scheduleStore(folder).change(definition.id, () => ({ add: [{ type: "defined", at: partial.setUpAt, definition }, ...extra], result: null }));
  return definition;
}

const minutes = (iso: string, count: number) => new Date(new Date(iso).getTime() + count * 60_000).toISOString();

describe("an idle schedule costs nothing (the roadmap's proof for step 6)", () => {
  it("checks a page every 5 minutes for 24 hours: 288 checks, no model call, nothing told, nothing spent, the record unchanged", async () => {
    const start = "2026-11-13T00:00:00.000Z";
    await define({ timing: { kind: "every", minutes: 5 }, zone: "UTC", check: { kind: "page_changed", url: "https://example.com/" }, setUpAt: start });
    await scheduleStore(folder).recordFirstLook("s1", start, { hash: "h" }, "Saved how example.com reads now.", { kind: "page_changed", url: "https://example.com/" });
    const run = harness({ now: new Date(start) }, { check: async (_spec, saved) => ({ kind: "nothing_new", state: saved }) });
    const recordBefore = await readFile(join(folder, "schedules", "s1.jsonl"), "utf8");
    // The timer wakes at least once a minute: a tick a minute, all day.
    for (let minute = 1; minute <= 24 * 60; minute++) await run.tickAt(minutes(start, minute));
    expect(run.checks()).toBe(288);
    expect(run.modelRuns).toEqual([]);
    expect(run.told).toEqual([]);
    expect(run.errors).toEqual([]);
    expect(await readdir(folder)).not.toContain("spend");
    // Quiet checks don't grow the record: two lines every five minutes would be 200,000 a year.
    expect(await readFile(join(folder, "schedules", "s1.jsonl"), "utf8")).toBe(recordBefore);
    expect(await run.runner.store.quiet("s1")).toMatchObject({ lastQuietSlot: "2026-11-14T00:00:00.000Z" });
  }, 120_000);
});

describe("whose words they are, and whether the person chose this very hour (a notice's title and its sound)", () => {
  const tell = { kind: "tell" as const, text: "Take your pills" };
  const atHalfPastSix = { timing: { kind: "daily", times: ["06:30"] }, zone: "UTC", setUpAt: "2026-11-12T12:00:00.000Z", name: "Pills" };

  it("says so for a reminder, a brief and a check on their time, and not a few minutes later", async () => {
    await define({ ...atHalfPastSix, id: "a", action: tell });
    await define({ ...atHalfPastSix, id: "b", name: "Brief" });
    await define({ ...atHalfPastSix, id: "c", name: "Shop", check: { kind: "page_changed", url: "https://example.com/" }, action: { kind: "tell_finding" } });
    const found = async (): Promise<CheckResult> => ({ kind: "found", finding: "A new price", outsideContent: "the page example.com", state: null });
    const onTime = harness({ now: new Date() }, { check: async (spec) => (spec.kind === "always" ? { kind: "found", finding: null, outsideContent: null, state: null } : found()) });
    await onTime.tickAt("2026-11-13T06:30:20.000Z");
    await onTime.tickAt("2026-11-13T06:30:40.000Z");
    expect(onTime.by.toSorted((one, other) => one.schedule.localeCompare(other.schedule))).toEqual(["Brief", "Pills", "Shop"].map((schedule) => ({ schedule, atChosenHour: true })));
    // The computer slept until 7:10 the next day: none of them comes at the hour the person chose.
    onTime.by.length = 0;
    await onTime.tickAt("2026-11-14T07:10:00.000Z");
    await onTime.tickAt("2026-11-14T07:10:20.000Z");
    expect(onTime.by.map((each) => each.atChosenHour)).toEqual([false, false, false]);
  });

  it("never for one that comes every so many minutes, one run by hand, or a schedule's own trouble", async () => {
    await define({ timing: { kind: "every", minutes: 60 }, zone: "UTC", setUpAt: "2026-11-13T02:00:00.000Z", name: "Water", action: { kind: "tell", text: "Water the plants" } });
    const run = harness({ now: new Date() });
    await run.tickAt("2026-11-13T03:00:10.000Z");
    expect(run.by).toEqual([{ schedule: "Water", atChosenHour: false }]);
    await define({ ...atHalfPastSix, id: "by-hand", action: tell });
    await run.runner.runNow("by-hand");
    expect(run.by.at(-1)).toEqual({ schedule: "Pills", atChosenHour: false });
    await define({ ...atHalfPastSix, id: "failing", name: "Brief" });
    const failing = harness({ now: new Date() }, { model: async () => ({ kind: "failed", notice: "The AI was busy.", scheduleLimit: false }) });
    await failing.tickAt("2026-11-13T06:30:20.000Z");
    expect(failing.by).toContainEqual({ schedule: "Brief", atChosenHour: false });
    expect(failing.by.filter((each) => each.schedule === "Brief")).toHaveLength(1);
  });

  it("not once a brief's answer took over a quarter of an hour, as when it waited for a yes", async () => {
    await define({ ...atHalfPastSix, name: "Brief" });
    const clock = { now: new Date() };
    let minutes = 14;
    const run = harness(clock, { model: async () => ((clock.now = new Date(clock.now.getTime() + minutes * 60_000)), { kind: "replied", text: "Rain all day" }) });
    await run.tickAt("2026-11-13T06:30:20.000Z");
    minutes = 16;
    await run.tickAt("2026-11-14T06:30:20.000Z");
    expect(run.by.map((each) => each.atChosenHour)).toEqual([true, false]);
  });
});

describe("after sleep, a schedule runs once (Claude's #99394, Hermes's #59229)", () => {
  it("runs a morning briefing missed by an hour and a half once, late and saying so", async () => {
    await define({ timing: { kind: "daily", times: ["08:00"] }, setUpAt: "2026-11-12T12:00:00.000Z" });
    const run = harness({ now: new Date() });
    await run.tickAt("2026-11-13T07:00:00.000Z");
    // Asleep 07:00 to 09:30 (Lisbon is on UTC in November).
    await run.tickAt("2026-11-13T09:30:00.000Z");
    for (let minute = 1; minute <= 30; minute++) await run.tickAt(minutes("2026-11-13T09:30:00.000Z", minute));
    expect(run.modelRuns).toHaveLength(1);
    expect(run.modelRuns[0]).toMatchObject({ slot: "2026-11-13T08:00:00.000Z", dueAt: "today at 8:00 AM (Lisbon time)" });
  });

  it("doesn't run one past its window, and tells the person instead", async () => {
    await define({ timing: { kind: "daily", times: ["08:00"] }, setUpAt: "2026-11-12T12:00:00.000Z" });
    const run = harness({ now: new Date() });
    await run.tickAt("2026-11-13T10:30:00.000Z");
    await run.tickAt("2026-11-13T10:31:00.000Z");
    expect(run.modelRuns).toEqual([]);
    expect(run.told).toEqual([`Morning briefing didn't run today at 8:00 AM (Lisbon time), while hubnx Agent wasn't running (the computer was off or asleep, or hubnx Agent was closed). Say "run Morning briefing" to run it now.`]);
    // The next morning, as usual.
    await run.tickAt("2026-11-14T08:00:00.000Z");
    expect(run.modelRuns).toHaveLength(1);
  });

  it("still gives a missed reminder, marked late", async () => {
    await define({ name: "Mum", timing: { kind: "daily", times: ["09:00"] }, action: { kind: "tell", text: "Call Mum" }, setUpAt: "2026-11-12T12:00:00.000Z" });
    const run = harness({ now: new Date() });
    await run.tickAt("2026-11-13T13:00:00.000Z");
    expect(run.told).toEqual(["Call Mum\n(Due today at 9:00 AM (Lisbon time).)"]);
  });

  it("checks once after a night off, counting the missed checks without a message", async () => {
    const start = "2026-11-12T22:00:00.000Z";
    await define({ timing: { kind: "every", minutes: 5 }, check: { kind: "feed_new_items", url: "https://example.com/feed" }, setUpAt: start });
    const run = harness({ now: new Date() }, { check: async () => ({ kind: "nothing_new", state: null }) });
    await run.tickAt("2026-11-13T06:00:00.000Z");
    await run.tickAt("2026-11-13T06:01:00.000Z");
    expect(run.checks()).toBe(1);
    expect(run.told).toEqual([]);
    expect(await run.runner.store.events("s1")).toContainEqual(expect.objectContaining({ type: "missed", count: 95 }));
  });
});

describe("a run is never repeated", () => {
  it("tells of a run a crash cut off, and doesn't run it again (OpenClaw's #42640)", async () => {
    await define({ timing: { kind: "daily", times: ["08:00"] }, setUpAt: "2026-11-12T12:00:00.000Z" }, [
      // A process claimed 08:00 and died before the run ended.
      { type: "run_claimed", at: "2026-11-13T08:00:01.000Z", runId: "dead", slot: "2026-11-13T08:00:00.000Z", finding: null, outsideContent: null },
    ]);
    const run = harness({ now: new Date() });
    await run.tickAt("2026-11-13T08:05:00.000Z");
    expect(run.modelRuns).toEqual([]);
    expect(run.told).toEqual(["Morning briefing was interrupted today at 8:00 AM (Lisbon time) because hubnx Agent stopped. It isn't run again, since part of it may already have happened."]);
    await run.tickAt("2026-11-13T08:06:00.000Z");
    expect(run.told).toHaveLength(1);
    await run.tickAt("2026-11-14T08:00:00.000Z");
    expect(run.modelRuns).toHaveLength(1);
  });

  it("but says a reminder and a watch's find again, which the crash may have kept from the person", async () => {
    const claimed = (runId: string, finding: string | null): ScheduleEvent[] => [{ type: "run_claimed", at: "2026-11-13T08:00:01.000Z", runId, slot: "2026-11-13T08:00:00.000Z", finding, outsideContent: null }];
    const once = { timing: { kind: "once", date: "2026-11-13", time: "08:00" }, zone: "UTC", setUpAt: "2026-11-12T12:00:00.000Z" };
    await define({ ...once, id: "a", name: "Pills", action: { kind: "tell", text: "Take the white one" } }, claimed("dead-a", null));
    await define({ ...once, id: "b", timing: { kind: "every", minutes: 60 }, name: "Shop", check: { kind: "page_changed", url: "https://example.com/" }, action: { kind: "tell_finding" } }, claimed("dead-b", "A lamp"));
    const run = harness({ now: new Date() }, { check: async (_spec, saved) => ({ kind: "nothing_new", state: saved }) });
    await run.tickAt("2026-11-13T08:01:00.000Z");
    const due = "\n(Due today at 8:00 AM (UTC time), just as hubnx Agent stopped: it may have come already.)";
    expect(run.told.toSorted()).toEqual([`Shop: A lamp${due}`, `Take the white one${due}`]);
    expect(run.by).toContainEqual({ schedule: "Pills", atChosenHour: true });
    expect(run.by).toContainEqual({ schedule: "Shop", atChosenHour: false });
    await run.tickAt("2026-11-13T08:02:00.000Z");
    expect(run.told).toHaveLength(2);
  });

  const lamp = "Shop: A lamp\n(Due today at 8:00 AM (UTC time), just as hubnx Agent stopped: it may have come already.)";
  const watch = { id: "shop", name: "Shop", timing: { kind: "every", minutes: 60 }, zone: "UTC", check: { kind: "page_changed", url: "https://example.com/" }, action: { kind: "tell_finding" }, setUpAt: "2026-11-12T12:00:00.000Z" } as const;
  const found = { runId: "dead", slot: "2026-11-13T08:00:00.000Z", finding: "A lamp", outsideContent: "the page example.com" } as const;
  const claimed: ScheduleEvent = { type: "run_claimed", at: "2026-11-13T08:00:01.000Z", ...found };

  it("and at the start after that, when closing comes again while the channels still start", async () => {
    await define(watch, [claimed]);
    const channels = Promise.withResolvers<void>();
    channels.promise.catch(() => undefined);
    const closing = harness({ now: new Date("2026-11-13T08:01:00.000Z") }, { tell: () => channels.promise });
    await closing.runner.tick();
    const stopped = closing.runner.stop();
    channels.reject(new Error("it was closed while starting"));
    await stopped;
    expect(closing.told).toEqual([]);
    const next = harness({ now: new Date() }, { check: async (_spec, saved) => ({ kind: "nothing_new", state: saved }) });
    await next.tickAt("2026-11-13T08:02:00.000Z");
    expect(next.told).toEqual([lamp]);
  });

  it("and a minute later when no channel took it, saying where what it found was cut", async () => {
    await define(watch, [{ ...claimed, finding: "x".repeat(6_000) }]);
    let reached = false;
    const run = harness({ now: new Date() }, { tell: async () => void (reached || (await Promise.reject(new Error("No channel took the message")))), check: async (_spec, saved) => ({ kind: "nothing_new", state: saved }) });
    await run.tickAt("2026-11-13T08:01:00.000Z");
    expect([run.told, run.errors.length]).toEqual([[], 1]);
    reached = true;
    await run.tickAt("2026-11-13T08:02:00.000Z");
    expect(run.told).toEqual([expect.stringMatching(/^Shop: x{6000}…\n\(Due today at 8:00 AM/)]);
  });

  it("and holds no other schedule back while it waits to be told", async () => {
    for (const id of ["a", "b"]) await define({ ...watch, id }, [{ ...claimed, runId: id }]);
    await define({ id: "c", name: "Pills", timing: { kind: "daily", times: ["08:01"] }, zone: "UTC", action: { kind: "tell", text: "Take the white one" }, setUpAt: watch.setUpAt });
    const channels = Promise.withResolvers<void>();
    const run = harness({ now: new Date("2026-11-13T08:01:00.000Z") }, { tell: (text) => (text.startsWith("Shop") ? channels.promise : Promise.resolve()), check: async (spec, saved) => (spec.kind === "always" ? { kind: "found", finding: null, outsideContent: null, state: null } : { kind: "nothing_new", state: saved }) });
    for (let tries = 0; tries < 300 && run.told.length === 0; tries++) {
      await run.runner.tick();
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(run.told).toEqual(["Take the white one"]);
    channels.resolve();
    await run.runner.settled();
    expect(run.told).toEqual(["Take the white one", lamp, lamp]);
  });

  it("once a start, and never what this one told, while the record can't be written", async () => {
    await define(watch, [claimed]);
    await define({ id: "pills", name: "Pills", timing: { kind: "daily", times: ["08:01"] }, zone: "UTC", action: { kind: "tell", text: "Take the white one" }, setUpAt: watch.setUpAt });
    const run = harness({ now: new Date() });
    vi.spyOn(run.runner.store, "change").mockRejectedValue(new Error("ENOSPC"));
    await run.tickAt("2026-11-13T08:01:00.000Z");
    await run.tickAt("2026-11-13T08:02:00.000Z");
    expect(run.told.toSorted()).toEqual([lamp, "Take the white one"]);
    expect(run.errors).toHaveLength(4);
  });

  it("with what it found from the status, where 0.3.0 moved the record to the archive in the middle of it", async () => {
    const definition = await define(watch, [claimed]);
    const { runId, slot } = found;
    const state = { definition, status: "active", pausedBy: null, pausedMonth: null, lastSlot: slot, openRun: { runId, slot }, lastClaimRunId: runId, failuresInRow: 0, lastCause: null, failingToldAt: null, lastEnded: null };
    await writeFile(join(folder, "schedules", "shop.jsonl"), `${JSON.stringify({ type: "snapshot", at: slot, state })}\n`);
    await writeFile(join(folder, "schedules", "shop.status.json"), JSON.stringify({ checkOf: "any", check: { hash: "2" }, checkSlot: slot, pending: found }));
    const run = harness({ now: new Date() }, { check: async (_spec, saved) => ({ kind: "nothing_new", state: saved }) });
    await run.tickAt("2026-11-13T08:01:00.000Z");
    expect(run.told).toEqual([lamp]);
  });

  it("as the schedule was when it ran, not as it was changed since", async () => {
    await define(watch, [claimed]);
    await define({ ...watch, check: { kind: "always" }, timing: { kind: "daily", times: ["20:00"] }, action: { kind: "tell", text: "Call the shop" }, setUpAt: "2026-11-13T08:00:30.000Z" });
    const run = harness({ now: new Date() });
    await run.tickAt("2026-11-13T08:01:00.000Z");
    expect(run.told).toEqual([lamp]);
    await run.tickAt("2026-11-13T20:00:00.000Z");
    expect(run.told.at(-1)).toBe("Call the shop");
  });

  it("runs once when two hubnx Agent windows tick at the same moment", async () => {
    await define({ timing: { kind: "daily", times: ["08:00"] }, setUpAt: "2026-11-12T12:00:00.000Z" });
    const clock = { now: new Date("2026-11-13T08:00:00.000Z") };
    const slow = async (): Promise<ModelRunResult> => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      return { kind: "replied", text: "done" };
    };
    const one = harness(clock, { model: slow });
    const two = harness(clock, { model: slow });
    await Promise.all([one.runner.tick(), two.runner.tick()]);
    await Promise.all([one.runner.settled(), two.runner.settled()]);
    await Promise.all([one.runner.tick(), two.runner.tick()]);
    await Promise.all([one.runner.settled(), two.runner.settled()]);
    expect(one.modelRuns.length + two.modelRuns.length).toBe(1);
  });

  it("doesn't count an edited schedule's earlier times as missed (OpenClaw's #91944)", async () => {
    await define({ timing: { kind: "daily", times: ["08:00"] }, setUpAt: "2026-11-10T12:00:00.000Z" });
    // Off for three days, then the person changes it to 09:00 at 07:00.
    await define({ timing: { kind: "daily", times: ["09:00"] }, setUpAt: "2026-11-13T07:00:00.000Z" });
    const run = harness({ now: new Date() });
    await run.tickAt("2026-11-13T07:01:00.000Z");
    expect(run.told).toEqual([]);
    expect(run.modelRuns).toEqual([]);
    await run.tickAt("2026-11-13T09:00:00.000Z");
    expect(run.modelRuns).toHaveLength(1);
  });
});

describe("daylight saving", () => {
  it.each([
    ["clocks go forward", "2026-03-28T23:00:00.000Z", "2026-03-29T01:00:00.000Z"],
    ["clocks go back", "2026-10-24T23:00:00.000Z", "2026-10-25T00:30:00.000Z"],
  ])("runs a 01:30 reminder in Lisbon once when %s", async (_name, from, expected) => {
    await define({ name: "Pill", timing: { kind: "daily", times: ["01:30"] }, action: { kind: "tell", text: "Take the pill" }, setUpAt: "2026-01-01T00:00:00.000Z" }, [
      { type: "missed", at: from, count: 0, from, to: from },
    ]);
    const told: { at: string; text: string }[] = [];
    const clock = { now: new Date(from) };
    const run = harness(clock);
    for (let minute = 1; minute <= 4 * 60; minute++) {
      await run.tickAt(minutes(from, minute));
      while (run.told.length > told.length) told.push({ at: clock.now.toISOString(), text: run.told[told.length]! });
    }
    expect(told).toEqual([{ at: expected, text: "Take the pill" }]);
    // It walks through a night minute by minute: under a full run in parallel, longer than Vitest's 5 s.
  }, 20_000);
});

describe("failures are told once, in plain words, then pause the schedule", () => {
  const failing = async (): Promise<CheckResult> => {
    throw new TypeError("fetch failed");
  };

  it("tells a five-minute check's failure from the second in a row, once, and pauses it after five", async () => {
    const start = "2026-11-13T10:00:00.000Z";
    await define({ name: "Price watch", timing: { kind: "every", minutes: 5 }, zone: "UTC", check: { kind: "page_changed", url: "https://www.example.com/item" }, setUpAt: start });
    const run = harness({ now: new Date() }, { check: failing });
    for (let step = 1; step <= 6; step++) await run.tickAt(minutes(start, step * 5));
    expect(run.told).toEqual([
      "Price watch didn't work: hubnx Agent couldn't reach example.com. It tries again today at 10:15 AM (UTC time).",
      'Paused Price watch after 5 failures in a row: hubnx Agent couldn\'t reach example.com. Say "resume Price watch" to start it again.',
    ]);
    expect(run.checks()).toBe(5);
  });

  it("says it works again once a told failure clears", async () => {
    const start = "2026-11-13T10:00:00.000Z";
    let fail = true;
    await define({ name: "Price watch", timing: { kind: "every", minutes: 5 }, zone: "UTC", check: { kind: "page_changed", url: "https://example.com/item" }, setUpAt: start });
    const run = harness({ now: new Date() }, { check: async (spec, saved) => (fail ? failing() : { kind: "nothing_new", state: saved }) });
    await run.tickAt(minutes(start, 5));
    await run.tickAt(minutes(start, 10));
    fail = false;
    await run.tickAt(minutes(start, 15));
    await run.tickAt(minutes(start, 20));
    expect(run.told).toEqual(["Price watch didn't work: hubnx Agent couldn't reach example.com. It tries again today at 10:15 AM (UTC time).", "Price watch works again."]);
  });

  it("tells a daily run's first failure at once, since the next try is a day away", async () => {
    await define({ timing: { kind: "daily", times: ["08:00"] }, setUpAt: "2026-11-12T12:00:00.000Z" });
    const run = harness({ now: new Date() }, { model: async () => ({ kind: "failed", notice: "Anthropic is busy or down right now. Ask again in a few minutes.", scheduleLimit: false }) });
    await run.tickAt("2026-11-13T08:00:00.000Z");
    expect(run.told).toEqual(["Morning briefing didn't work: Anthropic is busy or down right now. Ask again in a few minutes. It tries again tomorrow at 8:00 AM (Lisbon time)."]);
  });

  it("says a run that did nothing in fixed words, as a done run, never a failure (v1-step3.md › 3b)", async () => {
    await define({ timing: { kind: "daily", times: ["08:00"] }, setUpAt: "2026-11-12T12:00:00.000Z" });
    const run = harness({ now: new Date() }, { model: async () => ({ kind: "did_nothing" }) });
    await run.tickAt("2026-11-13T08:00:00.000Z");
    await run.tickAt("2026-11-14T08:00:00.000Z");
    expect(run.told).toEqual(["Morning briefing ran and did nothing.", "Morning briefing ran and did nothing."]);
    const state = await scheduleStore(folder).state("s1");
    expect(state).toMatchObject({ status: "active", failuresInRow: 0, lastEnded: { outcome: "done", detail: "did nothing" } });
  });

  it("doesn't count the person's Stop as a failure: six Stops in a row tell nothing and never pause it (roadmap › Debt, 0.1.1)", async () => {
    const start = "2026-11-13T10:00:00.000Z";
    await define({ name: "Price watch", timing: { kind: "every", minutes: 5 }, zone: "UTC", setUpAt: start });
    const run = harness({ now: new Date() }, { model: async () => ({ kind: "stopped" }) });
    for (let step = 1; step <= 6; step++) await run.tickAt(minutes(start, step * 5));
    expect(run.modelRuns).toHaveLength(6);
    expect(run.told).toEqual([]);
    const state = await scheduleStore(folder).state("s1");
    expect(state).toMatchObject({ status: "active", failuresInRow: 0, lastEnded: { outcome: "stopped", detail: null } });
  });

  it("neither breaks nor ends a run of failures with a Stop, and doesn't say it works again after one", async () => {
    const start = "2026-11-13T10:00:00.000Z";
    const answers: ModelRunResult[] = [
      { kind: "failed", notice: "Anthropic was busy or down.", scheduleLimit: false },
      { kind: "failed", notice: "Anthropic was busy or down.", scheduleLimit: false },
      { kind: "stopped" },
    ];
    await define({ name: "Price watch", timing: { kind: "every", minutes: 5 }, zone: "UTC", setUpAt: start });
    const run = harness({ now: new Date() }, { model: async () => answers.shift() ?? { kind: "replied", text: "done" } });
    for (let step = 1; step <= 3; step++) await run.tickAt(minutes(start, step * 5));
    expect(run.told).toEqual(["Price watch didn't work: Anthropic was busy or down. It tries again today at 10:15 AM (UTC time)."]);
    expect(await scheduleStore(folder).state("s1")).toMatchObject({ failuresInRow: 2 });
    await run.tickAt(minutes(start, 20));
    expect(run.told.slice(1)).toEqual(["done", "Price watch works again."]);
  });
});

describe("a schedule's own limit", () => {
  it("waits for the month to turn where the person is, as the spending record does: never a month late", async () => {
    // In Los Angeles, UTC's December begins at 4 PM on 30 November: the spending record is still in November there.
    await define({ timing: { kind: "daily", times: ["08:00"] }, zone: "America/Los_Angeles", setUpAt: "2026-11-20T12:00:00.000Z" });
    let overLimit = true;
    const run = harness({ now: new Date() }, { timeZone: "America/Los_Angeles", model: async () => (overLimit ? { kind: "failed", notice: "Morning briefing could spend up to $0.0400 on this run, which would go over its monthly limit of $1.00 ($0.98 spent).", scheduleLimit: true } : { kind: "replied", text: "done" }) });
    await run.tickAt("2026-11-30T16:00:00.000Z"); // 8:00 AM on 30 November in Los Angeles
    expect((await scheduleStore(folder).state("s1"))?.pausedMonth).toBe("2026-11");
    overLimit = false;
    await run.tickAt("2026-12-01T02:00:00.000Z"); // still 30 November there: stays paused
    expect((await scheduleStore(folder).state("s1"))?.status).toBe("paused");
    await run.tickAt("2026-12-01T16:00:00.000Z"); // 8:00 AM on 1 December there: a new month's limit
    expect((await scheduleStore(folder).state("s1"))?.status).toBe("active");
    expect(run.told.at(-2)).toBe("Morning briefing runs again: a new month's limit has started.");
  });

  it("pauses it until the month turns, then it runs again", async () => {
    await define({ timing: { kind: "daily", times: ["08:00"] }, setUpAt: "2026-11-29T12:00:00.000Z" });
    let overLimit = true;
    const run = harness(
      { now: new Date() },
      { model: async () => (overLimit ? { kind: "failed", notice: "Morning briefing could spend up to $0.0400 on this run, which would go over its monthly limit of $1.00 ($0.98 spent).", scheduleLimit: true } : { kind: "replied", text: "done" }) },
    );
    await run.tickAt("2026-11-30T08:00:00.000Z");
    expect(run.told).toEqual(["Morning briefing could spend up to $0.0400 on this run, which would go over its monthly limit of $1.00 ($0.98 spent). Morning briefing is paused until next month, or until its limit is raised."]);
    overLimit = false;
    await run.tickAt("2026-11-30T23:59:00.000Z");
    expect(run.modelRuns).toHaveLength(1);
    await run.tickAt("2026-12-01T00:00:00.000Z");
    expect(run.told.at(-1)).toBe("Morning briefing runs again: a new month's limit has started.");
    await run.tickAt("2026-12-01T08:00:00.000Z");
    expect(run.modelRuns).toHaveLength(2);
  });
});

// The schedules review (2026-11-13): each test names the finding it guards.
describe("the runner after the schedules review", () => {
  const until = async (condition: () => boolean) => {
    for (let wait = 0; wait < 200 && !condition(); wait++) await new Promise((resolve) => setTimeout(resolve, 10));
  };

  it("gives a reminder on time while two runs wait for the person, and says why a run was missed (finding 5)", async () => {
    await define({ id: "a", name: "Digest A", timing: { kind: "daily", times: ["13:00"] }, zone: "UTC", setUpAt: "2026-11-13T12:00:00.000Z" });
    await define({ id: "b", name: "Digest B", timing: { kind: "daily", times: ["13:00"] }, zone: "UTC", setUpAt: "2026-11-13T12:00:00.000Z" });
    await define({ id: "c", name: "Pills", timing: { kind: "daily", times: ["14:00"] }, zone: "UTC", action: { kind: "tell", text: "Take your pills" }, setUpAt: "2026-11-13T12:00:00.000Z" });
    let release = () => undefined as void;
    const waiting = new Promise<void>((resolve) => (release = resolve));
    const clock = { now: new Date("2026-11-13T13:00:00.000Z") };
    const run = harness(clock, { model: async () => (await waiting, { kind: "replied", text: "digest" }) });
    await run.runner.tick();
    await until(() => run.modelRuns.length === 2);
    clock.now = new Date("2026-11-13T14:00:00.000Z");
    await run.runner.tick();
    await until(() => run.told.length > 0);
    expect(run.told).toEqual(["Take your pills"]);
    release();
    await run.runner.settled();
  });

  it("blames a missed hourly run on its own long run, not on the computer (finding 5)", async () => {
    await define({ name: "Hourly", timing: { kind: "every", minutes: 60 }, zone: "UTC", setUpAt: "2026-11-13T09:00:00.000Z" });
    let release = () => undefined as void;
    const waiting = new Promise<void>((resolve) => (release = resolve));
    const clock = { now: new Date("2026-11-13T10:00:00.000Z") };
    const run = harness(clock, { model: async () => (await waiting, { kind: "replied", text: "done" }) });
    await run.runner.tick();
    for (let minute = 1; minute <= 100; minute++) {
      clock.now = new Date(new Date("2026-11-13T10:00:00.000Z").getTime() + minute * 60_000);
      await run.runner.tick();
    }
    release();
    await run.runner.settled();
    await run.tickAt("2026-11-13T11:41:00.000Z");
    expect(run.told).toContain('Hourly didn\'t run today at 11:00 AM (UTC time), while earlier runs were still going. Say "run Hourly" to run it now.');
  });

  it("keeps running the other schedules when one record can't be read, and says so once (finding 6)", async () => {
    await define({ id: "bad", timing: { kind: "daily", times: ["08:00"] }, setUpAt: "2026-11-12T12:00:00.000Z" });
    const path = join(folder, "schedules", "bad.jsonl");
    await writeFile(path, (await readFile(path, "utf8")).replace('"zone":"Europe/Lisbon"', '"zone":"Lisbon"') + "null\n");
    await define({ id: "good", name: "Pills", timing: { kind: "daily", times: ["08:00"] }, action: { kind: "tell", text: "Take your pills" }, setUpAt: "2026-11-12T12:00:00.000Z" });
    const run = harness({ now: new Date() });
    await run.tickAt("2026-11-13T08:00:00.000Z");
    await run.tickAt("2026-11-13T08:01:00.000Z");
    expect(run.told).toEqual(["One of your schedules can't be read (its file, schedules/bad.jsonl, may have been edited or damaged), so it isn't running. Your other schedules are fine.", "Take your pills"]);
  });

  it("doesn't call a week's pause 'missed' when the person resumes it (finding 7)", async () => {
    await define({ timing: { kind: "daily", times: ["08:00"] }, setUpAt: "2026-11-01T12:00:00.000Z" }, [
      { type: "paused", at: "2026-11-03T12:00:00.000Z", by: "person" },
      { type: "resumed", at: "2026-11-10T12:00:00.000Z" },
    ]);
    const run = harness({ now: new Date() });
    await run.tickAt("2026-11-10T12:01:00.000Z");
    expect(run.told).toEqual([]);
    expect(run.modelRuns).toEqual([]);
    await run.tickAt("2026-11-11T08:00:00.000Z");
    expect(run.modelRuns).toHaveLength(1);
  });

  it("always says what a run asked for now did: nothing new, or already running elsewhere (finding 8)", async () => {
    await define({ name: "Price watch", timing: { kind: "every", minutes: 60 }, zone: "UTC", check: { kind: "page_changed", url: "https://example.com/item" }, action: { kind: "tell_finding" }, setUpAt: "2026-11-13T09:00:00.000Z" });
    const clock = { now: new Date("2026-11-13T09:30:00.000Z") };
    const run = harness(clock, { check: async (_spec, saved) => ({ kind: "nothing_new", state: saved }) });
    await run.runner.runNow("s1");
    expect(run.told).toEqual(["Checked Price watch: nothing new."]);
    await tryFileLock(join(folder, "locks", "schedule-s1.lock"), () => run.runner.runNow("s1"));
    expect(run.told.at(-1)).toBe("Price watch is already running in another hubnx Agent window.");
  });

  it("tells a model run cut off by closing hubnx Agent on the next start, and doesn't count a stopped check as a failure (finding 9)", async () => {
    await define({ timing: { kind: "daily", times: ["08:00"] }, zone: "UTC", setUpAt: "2026-11-12T12:00:00.000Z" });
    await define({ id: "watch", name: "Price watch", timing: { kind: "every", minutes: 60 }, zone: "UTC", check: { kind: "page_changed", url: "https://example.com/item" }, setUpAt: "2026-11-13T07:00:00.000Z" });
    const clock = { now: new Date("2026-11-13T08:00:00.000Z") };
    // A signal stopped before the work began ends it at once: a check that started after the stop (late, under load)
    // otherwise waited for an abort that had already happened, and the runner's stop waited on it for ever.
    const hangUntilStopped = (signal: AbortSignal) =>
      new Promise<never>((_resolve, reject) => {
        const stop = () => reject(Object.assign(new Error("stopped"), { name: "AbortError" }));
        if (signal.aborted) stop();
        else signal.addEventListener("abort", stop, { once: true });
      });
    let stopSignal: AbortSignal | null = null;
    const closing = harness(clock, {
      model: async (run) => {
        await hangUntilStopped(run.signal).catch(() => undefined);
        return { kind: "failed", notice: "Stopped, as you asked.", scheduleLimit: false };
      },
      check: async (spec) => {
        if (spec.kind === "always") return { kind: "found", finding: null, outsideContent: null, state: null };
        await new Promise((resolve) => setTimeout(resolve, 0));
        return hangUntilStopped(stopSignal!);
      },
    });
    const watching = new AbortController();
    stopSignal = watching.signal;
    await closing.runner.tick();
    await until(() => closing.modelRuns.length === 1 && closing.checks() === 2);
    watching.abort();
    await closing.runner.stop();
    expect(closing.told).toEqual([]);
    expect(await closing.runner.store.events("watch")).not.toContainEqual(expect.objectContaining({ type: "check_failed" }));
    const next = harness({ now: new Date() }, { check: async (_spec, saved) => ({ kind: "nothing_new", state: saved }) });
    await next.tickAt("2026-11-13T08:10:00.000Z");
    expect(next.told).toEqual(["Morning briefing was interrupted today at 8:00 AM (UTC time) because hubnx Agent stopped. It isn't run again, since part of it may already have happened."]);
  }, 30_000);

  it("treats a busy spending record as a failure, not a reason to pause for the month (finding 3)", async () => {
    await define({ timing: { kind: "daily", times: ["08:00"] }, zone: "UTC", setUpAt: "2026-11-12T12:00:00.000Z" });
    let busy = true;
    const run = harness({ now: new Date() }, { model: async () => (busy ? { kind: "failed", notice: "hubnx Agent couldn't check your spending record just now, so nothing was sent. Ask again in a moment.", scheduleLimit: false } : { kind: "replied", text: "done" }) });
    await run.tickAt("2026-11-13T08:00:00.000Z");
    expect(run.told[0]).toContain("didn't work: hubnx Agent couldn't check your spending record");
    busy = false;
    await run.tickAt("2026-11-14T08:00:00.000Z");
    expect(run.modelRuns).toHaveLength(2);
    expect(run.told.at(-1)).toBe("Morning briefing works again.");
  });

  it("finishes a claim a crash left half-written, once (finding 11)", async () => {
    await define({ name: "News", timing: { kind: "every", minutes: 60 }, zone: "UTC", check: { kind: "feed_new_items", url: "https://example.com/feed" }, action: { kind: "tell_finding" }, setUpAt: "2026-11-13T07:00:00.000Z" });
    // The status was written (the check's new state, the claim pending); the crash came before the record's line.
    const { checkKey } = await import("./record.ts");
    await writeFile(
      join(folder, "schedules", "s1.status.json"),
      JSON.stringify({ lastQuietSlot: null, day: null, quietChecks: 0, checkOf: checkKey({ kind: "feed_new_items", url: "https://example.com/feed" }), check: { seen: ["a"] }, checkSlot: "2026-11-13T08:00:00.000Z", pending: { runId: "half", slot: "2026-11-13T08:00:00.000Z", finding: "1 new item in example.com/feed:\n- Rates cut", outsideContent: "the feed example.com/feed" } }),
    );
    const run = harness({ now: new Date() }, { check: async (_spec, saved) => ({ kind: "nothing_new", state: saved }) });
    await run.tickAt("2026-11-13T08:05:00.000Z");
    await run.tickAt("2026-11-13T08:06:00.000Z");
    expect(run.told).toEqual(["News: 1 new item in example.com/feed:\n- Rates cut"]);
    expect(run.checks()).toBe(0);
  });

  it("keeps the record small however often a page changes: it moves to the archive past 1 MB (finding 11)", async () => {
    const start = "2026-11-13T00:00:00.000Z";
    await define({ name: "Busy page", timing: { kind: "every", minutes: 5 }, zone: "UTC", check: { kind: "page_changed", url: "https://example.com/" }, action: { kind: "tell_finding" }, setUpAt: start });
    let version = 0;
    const run = harness({ now: new Date() }, { check: async () => ({ kind: "found", finding: `changed ${++version} ${"x".repeat(6_000)}`, outsideContent: "the page example.com", state: { hash: String(version) } }) });
    for (let step = 1; step <= 200; step++) await run.tickAt(minutes(start, step * 5));
    expect(run.told).toHaveLength(200);
    const size = (await stat(join(folder, "schedules", "s1.jsonl"))).size;
    expect(size).toBeLessThan(1_100_000);
    expect((await readdir(join(folder, "schedules", "archive"))).length).toBeGreaterThan(0);
    expect(await run.runner.store.state("s1")).toMatchObject({ status: "active", lastSlot: minutes(start, 1000), checkState: { hash: "200" } });
  }, 60_000);

  it("runs a check-based model run late without calling it late, since what it found is current (finding 13)", async () => {
    await define({ name: "News", timing: { kind: "daily", times: ["08:00"] }, zone: "UTC", check: { kind: "feed_new_items", url: "https://example.com/feed" }, setUpAt: "2026-11-12T12:00:00.000Z" });
    const run = harness({ now: new Date() }, { check: async () => ({ kind: "found", finding: "1 new item", outsideContent: "the feed example.com/feed", state: { seen: ["a"] } }) });
    await run.tickAt("2026-11-13T20:00:00.000Z");
    expect(run.modelRuns).toEqual([expect.objectContaining({ dueAt: null, finding: "1 new item" })]);
    expect(run.told).toEqual(["News: done"]);
  });
});

// The second review (2026-11-13): each test names the finding it guards.
describe("the runner after the second review", () => {
  const until = async (condition: () => boolean) => {
    for (let wait = 0; wait < 300 && !condition(); wait++) await new Promise((resolve) => setTimeout(resolve, 10));
  };

  it("keeps the schedule when a crash falls in the middle of archiving its record (finding 1)", async () => {
    await define({ name: "Pills", timing: { kind: "daily", times: ["08:00"] }, zone: "UTC", action: { kind: "tell", text: "Take your pills" }, setUpAt: "2026-11-12T12:00:00.000Z" });
    // What a crash leaves: the record linked into the archive, the new snapshot not yet moved into place.
    await mkdir(join(folder, "schedules", "archive"), { recursive: true });
    await link(join(folder, "schedules", "s1.jsonl"), join(folder, "schedules", "archive", "s1-crash.jsonl"));
    await writeFile(join(folder, "schedules", "s1.jsonl.123.abc.tmp"), "{}\n");
    const run = harness({ now: new Date() });
    await run.tickAt("2026-11-13T08:00:00.000Z");
    expect(run.told).toEqual(["Take your pills"]);
  });

  it("doesn't call the model once closing has begun, and tells the cut-off run at the next start (finding 2)", async () => {
    await define({ timing: { kind: "daily", times: ["08:00"] }, zone: "UTC", setUpAt: "2026-11-12T12:00:00.000Z" });
    const clock = { now: new Date("2026-11-13T08:00:00.000Z") };
    let release = () => undefined as void;
    const checking = new Promise<void>((resolve) => (release = resolve));
    const closing = harness(clock, { check: async () => (await checking, { kind: "found", finding: null, outsideContent: null, state: null }) });
    await closing.runner.tick();
    await until(() => closing.checks() === 1);
    const stopped = closing.runner.stop();
    release();
    await stopped;
    expect(closing.modelRuns).toEqual([]);
    const next = harness({ now: new Date() });
    await next.tickAt("2026-11-13T08:05:00.000Z");
    expect(next.told[0]).toContain("was interrupted today at 8:00 AM");
    expect(next.modelRuns).toEqual([]);
  });

  it("doesn't save what an old check saw under a check changed while it ran (finding 3)", async () => {
    await define({ name: "Price watch", timing: { kind: "every", minutes: 60 }, zone: "UTC", check: { kind: "page_changed", url: "https://example.com/x" }, setUpAt: "2026-11-13T07:00:00.000Z" });
    let release = () => undefined as void;
    const looking = new Promise<void>((resolve) => (release = resolve));
    const run = harness({ now: new Date("2026-11-13T08:00:00.000Z") }, { check: async (_spec, saved) => (await looking, { kind: "nothing_new", state: saved ?? { hash: "x-page" } }) });
    await run.runner.tick();
    await until(() => run.checks() === 1);
    await define({ name: "Price watch", timing: { kind: "every", minutes: 60 }, zone: "UTC", check: { kind: "page_changed", url: "https://example.com/y" }, setUpAt: "2026-11-13T08:00:30.000Z" });
    release();
    await run.runner.settled();
    expect(await run.runner.store.state("s1")).toMatchObject({ checkState: null, definition: { check: { url: "https://example.com/y" } } });
  });

  it("still gives a one-time reminder missed by more than 35 days, without 'many times' (finding 4)", async () => {
    await define({ name: "Passport", timing: { kind: "once", date: "2026-10-01", time: "09:00" }, zone: "UTC", action: { kind: "tell", text: "Renew your passport" }, setUpAt: "2026-09-01T12:00:00.000Z" });
    const run = harness({ now: new Date() });
    await run.tickAt("2026-11-13T08:00:00.000Z");
    expect(run.told).toEqual(["Renew your passport\n(Due 1 October at 9:00 AM (UTC time).)"]);
  });

  it("runs a briefing due on the morning the month turns, after a pause for its limit (finding 5)", async () => {
    await define({ timing: { kind: "daily", times: ["08:00"] }, zone: "UTC", setUpAt: "2026-11-29T12:00:00.000Z" }, [{ type: "paused", at: "2026-11-30T08:00:05.000Z", by: "limit", month: "2026-11" }]);
    const run = harness({ now: new Date() });
    await run.tickAt("2026-12-01T08:30:00.000Z");
    await run.tickAt("2026-12-01T08:31:00.000Z");
    expect(run.told[0]).toBe("Morning briefing runs again: a new month's limit has started.");
    expect(run.modelRuns).toEqual([expect.objectContaining({ slot: "2026-12-01T08:00:00.000Z" })]);
  });

  it("finishes a half-written claim after a pause and resume, instead of dropping it (finding 6)", async () => {
    await define({ name: "News", timing: { kind: "every", minutes: 60 }, zone: "UTC", check: { kind: "feed_new_items", url: "https://example.com/feed" }, action: { kind: "tell_finding" }, setUpAt: "2026-11-13T07:00:00.000Z" }, [
      { type: "paused", at: "2026-11-13T08:01:00.000Z", by: "person" },
      { type: "resumed", at: "2026-11-13T08:02:00.000Z" },
    ]);
    const { checkKey } = await import("./record.ts");
    await writeFile(
      join(folder, "schedules", "s1.status.json"),
      JSON.stringify({ checkOf: checkKey({ kind: "feed_new_items", url: "https://example.com/feed" }), check: { seen: ["a"] }, checkSlot: "2026-11-13T08:00:00.000Z", pending: { runId: "half", slot: "2026-11-13T08:00:00.000Z", finding: "1 new item:\n- Rates cut", outsideContent: "the feed example.com/feed" } }),
    );
    const run = harness({ now: new Date() }, { check: async (_spec, saved) => ({ kind: "nothing_new", state: saved }) });
    await run.tickAt("2026-11-13T08:03:00.000Z");
    await run.tickAt("2026-11-13T08:04:00.000Z");
    expect(run.told).toEqual(["News: 1 new item:\n- Rates cut"]);
  });

  it("says what 'run now' found even when a timed run was already under way (finding 7)", async () => {
    await define({ name: "Price watch", timing: { kind: "every", minutes: 60 }, zone: "UTC", check: { kind: "page_changed", url: "https://example.com/item" }, action: { kind: "tell_finding" }, setUpAt: "2026-11-13T07:00:00.000Z" });
    let release = () => undefined as void;
    const looking = new Promise<void>((resolve) => (release = resolve));
    const clock = { now: new Date("2026-11-13T08:00:00.000Z") };
    const run = harness(clock, { check: async (_spec, saved) => (await looking, { kind: "nothing_new", state: saved }) });
    await run.runner.tick();
    await until(() => run.checks() === 1);
    clock.now = new Date("2026-11-13T08:00:30.000Z");
    const asked = run.runner.runNow("s1");
    release();
    await asked;
    expect(run.told).toEqual(["Checked Price watch: nothing new."]);
  });

  it("doesn't count runs cut off by closing toward the pause after five failures (finding 8)", async () => {
    const definition = await define({ timing: { kind: "daily", times: ["08:00"] }, zone: "UTC", setUpAt: "2026-11-01T12:00:00.000Z" });
    const ended = (day: number, outcome: "interrupted" | "failed"): ScheduleEvent[] => [
      { type: "run_claimed", at: `2026-11-0${day}T08:00:01.000Z`, runId: `r${day}`, slot: `2026-11-0${day}T08:00:00.000Z`, finding: null, outsideContent: null },
      { type: "run_ended", at: `2026-11-0${day}T08:01:00.000Z`, runId: `r${day}`, outcome, detail: outcome === "failed" ? "It failed." : "hubnx Agent stopped while it was running." },
    ];
    const events: ScheduleEvent[] = [{ type: "defined", at: definition.setUpAt, definition }, ...ended(2, "interrupted"), ...ended(3, "interrupted"), ...ended(4, "interrupted"), ...ended(5, "interrupted"), ...ended(6, "failed")];
    expect(fold(events)).toMatchObject({ failuresInRow: 1, status: "active" });
  });

  it("says a run was missed while hubnx Agent wasn't running, even when it waited behind others to start (finding 9)", async () => {
    for (const id of ["a", "b"]) await define({ id, name: `Hourly ${id}`, timing: { kind: "every", minutes: 60 }, zone: "UTC", setUpAt: "2026-11-13T05:00:00.000Z" });
    const clock = { now: new Date("2026-11-13T09:00:00.000Z") };
    const run = scheduleRunnerWith(clock, 1);
    await run.runner.tick();
    await run.runner.settled();
    clock.now = new Date("2026-11-13T09:00:02.000Z");
    await run.runner.tick();
    await run.runner.settled();
    expect(run.told.filter((text) => text.includes("didn't run"))).toEqual([
      expect.stringContaining("Hourly a didn't run 3 times, since today at 6:00 AM (UTC time), while hubnx Agent wasn't running"),
      expect.stringContaining("Hourly b didn't run 3 times, since today at 6:00 AM (UTC time), while hubnx Agent wasn't running"),
    ]);
  });

  it("keeps every run it starts tracked, so closing waits for each (finding 11)", async () => {
    await define({ timing: { kind: "daily", times: ["08:00"] }, zone: "UTC", setUpAt: "2026-11-12T12:00:00.000Z" });
    let inFlight = 0;
    const run = harness({ now: new Date("2026-11-13T08:00:00.000Z") }, {
      model: async () => {
        inFlight++;
        await new Promise((resolve) => setTimeout(resolve, 100));
        inFlight--;
        return { kind: "replied", text: "done" };
      },
    });
    await Promise.all([run.runner.tick(), run.runner.runNow("s1")]);
    await run.runner.settled();
    expect(inFlight).toBe(0);
  });

  it("tells about an unreadable record once, across restarts, and again only if the file changes (finding 12)", async () => {
    await writeFile(join(folder, "schedules-placeholder"), "");
    await mkdir(join(folder, "schedules"), { recursive: true });
    await writeFile(join(folder, "schedules", "bad.jsonl"), "not json\n");
    for (let start = 0; start < 3; start++) await harness({ now: new Date() }).tickAt("2026-11-13T08:00:00.000Z").then(() => undefined);
    const first = harness({ now: new Date() });
    await first.tickAt("2026-11-13T08:01:00.000Z");
    expect(first.told).toEqual([]);
    await writeFile(join(folder, "schedules", "bad.jsonl"), "still not json\n");
    await first.tickAt("2026-11-13T08:02:00.000Z");
    expect(first.told).toEqual([expect.stringContaining("schedules/bad.jsonl")]);
  });

  it("comes back in a second, not a minute, when it stopped at the start limit (finding 12)", async () => {
    for (const id of ["a", "b", "c"]) await define({ id, name: id, timing: { kind: "daily", times: ["08:00"] }, zone: "UTC", setUpAt: "2026-11-12T12:00:00.000Z" });
    const run = scheduleRunnerWith({ now: new Date("2026-11-13T08:00:00.000Z") }, 2);
    expect(await run.runner.tick()).toBe(true);
    await run.runner.settled();
    expect(await run.runner.tick()).toBe(false);
    await run.runner.settled();
  });
});

function scheduleRunnerWith(clock: Clock, startsAtOnce: number) {
  const told: string[] = [];
  const runner = scheduleRunner({ dataFolder: folder, tell: async (text) => void told.push(text), askModel: async () => ({ kind: "replied", text: "done" }), runCheck: async () => ({ kind: "found", finding: null, outsideContent: null, state: null }), now: () => clock.now, startsAtOnce });
  return { runner, told };
}
