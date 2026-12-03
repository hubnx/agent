// Looking after schedules (docs/decisions/v1-step3.md › 3b), as the Schedules sheet and the chat both do it: each said
// the same way; pause, resume and delete as the person's own actions; "Check only" makes no AI call, takes no action,
// and keeps nothing it saw, so the next real run still finds it.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CheckResult, CheckSpec, CheckState } from "./checks.ts";
import { scheduleListLine, scheduleManager } from "./manage.ts";
import { scheduleStore, type ScheduleDefinition } from "./record.ts";
import type { ScheduleRunner } from "./runner.ts";
import { parseTiming, type Timing } from "./timing.ts";

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "surehand-manage-"));
});
afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

const now = new Date("2026-11-17T09:00:00.000Z");
const page: CheckSpec = { kind: "page_changed", url: "https://example.com/price" };

async function define(id: string, name: string, check: CheckSpec = { kind: "always" }): Promise<void> {
  const definition: ScheduleDefinition = { id, name, timing: parseTiming({ kind: "daily", times: ["17:00"] }) as Timing, zone: "Europe/Lisbon", check, action: { kind: "tell", text: name }, monthlyLimitUsd: 1, setUpAt: "2026-11-16T12:00:00.000Z" };
  await scheduleStore(folder).change(id, () => ({ add: [{ type: "defined", at: definition.setUpAt, definition }], result: null }));
}

describe("looking after schedules", () => {
  it("lists each schedule in the words the chat uses too, and pauses, resumes and deletes it, keeping its record", async () => {
    await define("water", "Water the plants");
    const store = scheduleStore(folder);
    const manager = scheduleManager({ store, now: () => now });
    const [water] = await manager.list();
    expect(water).toMatchObject({ id: "water", name: "Water the plants", pausedBy: null, status: "Next: today at 5:00 PM (Lisbon time).", lastRun: null, hasCheck: false });
    expect(scheduleListLine(water!)).toBe("- Water the plants: every day at 5:00 PM (Lisbon time), tell you “Water the plants”. No cost: it doesn't use the AI. Runs while this computer is on and awake. Next: today at 5:00 PM (Lisbon time).");

    expect(await manager.pause("water")).toEqual({ done: true, text: "Paused Water the plants." });
    expect((await manager.list())[0]).toMatchObject({ pausedBy: "person", status: "Paused by you." });
    expect(await manager.resume("water")).toEqual({ done: true, text: "Resumed Water the plants. Next: today at 5:00 PM (Lisbon time)." });
    expect(await manager.resume("water")).toEqual({ done: false, text: "Water the plants isn't paused." });

    expect((await manager.remove("water")).done).toBe(true);
    expect(await manager.list()).toEqual([]);
    expect((await store.events("water")).map((event) => event.type)).toEqual(["defined", "paused", "resumed", "deleted"]);
    expect(await manager.pause("water")).toEqual({ done: false, text: "That schedule doesn't exist any more." });
  });

  it("runs one now only where schedules run, and only when it isn't paused", async () => {
    await define("water", "Water the plants");
    const ran: string[] = [];
    const runner = { runNow: async (id: string) => void ran.push(id) } as unknown as ScheduleRunner;
    const manager = scheduleManager({ store: scheduleStore(folder), now: () => now, runner });
    expect(await manager.runNow("water")).toEqual({ done: true, text: "Running Water the plants now; its result comes as a message." });
    expect(ran).toEqual(["water"]);
    await manager.pause("water");
    expect((await manager.runNow("water")).done).toBe(false);
    expect((await scheduleManager({ store: scheduleStore(folder), now: () => now }).runNow("water")).text).toContain("aren't running");
  });

  it("Check only says what the check would find, and keeps nothing, so the next run still finds it", async () => {
    await define("price", "Price watch", page);
    const looked: CheckState[] = [];
    const runCheck = async (_spec: CheckSpec, saved: CheckState): Promise<CheckResult> => {
      looked.push(saved);
      return { kind: "found", finding: "The price dropped to $40", outsideContent: "example.com", state: { kind: "page", hash: "new" } as unknown as CheckState };
    };
    const store = scheduleStore(folder);
    const manager = scheduleManager({ store, now: () => now, runCheck });
    expect(await manager.checkOnly("price", new AbortController().signal)).toEqual({ done: true, text: "It would find: The price dropped to $40" });
    expect(await manager.checkOnly("price", new AbortController().signal)).toEqual({ done: true, text: "It would find: The price dropped to $40" });
    // Both looked from the same saved state: the first one's finding wasn't kept.
    expect(looked).toEqual([null, null]);
    expect((await store.state("price"))?.checkState).toBeNull();
    expect((await store.events("price")).map((event) => event.type)).toEqual(["defined"]);

    const failing = scheduleManager({ store, now: () => now, runCheck: async () => Promise.reject(new Error("the page couldn't be reached")) });
    expect(await failing.checkOnly("price", new AbortController().signal)).toEqual({ done: false, text: "The check didn't work: the page couldn't be reached." });
    await define("water", "Water the plants");
    expect((await manager.checkOnly("water", new AbortController().signal)).done).toBe(false);
  });
});
