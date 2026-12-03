// When hubnx Agent keeps the computer awake (v1-step3.md › 3b): working always, the person's switch always, a waiting card
// for its whole wait plugged in but only its first 15 minutes on battery (decided 2026-11-17).
import { describe, expect, it } from "vitest";
import { awakeStatusOf, nextChangeMs, waitingOnBatteryMs, wantsAwake, type AwakeState } from "./awake-rule.ts";

const at = 1_000_000;
const state = (changes: Partial<AwakeState>): AwakeState => ({ status: "idle", waitingSinceMs: null, nowMs: at, onBattery: false, forSchedules: false, ...changes });

describe("staying awake", () => {
  it("holds while working, plugged in or not, and never while idle unless the switch is on", () => {
    expect(wantsAwake(state({ status: "working", onBattery: true }))).toBe(true);
    expect(wantsAwake(state({ status: "idle" }))).toBe(false);
    expect(wantsAwake(state({ status: "idle", forSchedules: true, onBattery: true }))).toBe(true);
  });

  it("holds a waiting card's whole wait plugged in, but only its first 15 minutes on battery, then says when that ends", () => {
    const waiting = { status: "waiting" as const, waitingSinceMs: at };
    expect(wantsAwake(state({ ...waiting, nowMs: at + 2 * 60 * 60_000 }))).toBe(true);
    expect(wantsAwake(state({ ...waiting, onBattery: true, nowMs: at + 14 * 60_000 }))).toBe(true);
    expect(wantsAwake(state({ ...waiting, onBattery: true, nowMs: at + waitingOnBatteryMs }))).toBe(false);
    expect(nextChangeMs(state({ ...waiting, onBattery: true, nowMs: at + 60_000 }))).toBe(at + waitingOnBatteryMs);
    expect(nextChangeMs(state({ ...waiting, onBattery: false }))).toBeNull();
  });

  it("holds as for work when a schedule's run works beside a conversation's waiting card: on battery, past 15 minutes, still held", () => {
    const status = awakeStatusOf({ kind: "waiting", cards: 1, alsoWorking: true });
    expect(status).toBe("working");
    expect(wantsAwake(state({ status, waitingSinceMs: at, onBattery: true, nowMs: at + 2 * waitingOnBatteryMs }))).toBe(true);
    expect(awakeStatusOf({ kind: "waiting", cards: 1, alsoWorking: false })).toBe("waiting");
  });
});
