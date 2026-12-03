// Staying awake (docs/decisions/v1-screens.md › Step 3, v1-step3.md › 3b): while hubnx Agent works the computer doesn't
// idle into sleep, with no switch; with the person's "Keep this computer awake for schedules" on, it stays up while
// hubnx Agent is open; a card waiting on battery holds it for 15 minutes at most (awake-rule.ts). One power-save blocker,
// the kind that keeps the system up and lets the display sleep: a closed lid or Sleep still sleeps the computer, and
// an app can't wake a sleeping Mac without an administrator's `pmset`.
import { powerMonitor, powerSaveBlocker } from "electron";
import { nextChangeMs, wantsAwake, type AwakeState } from "./awake-rule.ts";

export function stayAwake() {
  let held: number | null = null;
  let status: AwakeState["status"] = "idle";
  let waitingSinceMs: number | null = null;
  let forSchedules = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const apply = () => {
    const state: AwakeState = { status, waitingSinceMs, nowMs: Date.now(), onBattery: powerMonitor.isOnBatteryPower(), forSchedules };
    const wanted = wantsAwake(state);
    if (wanted && held === null) held = powerSaveBlocker.start("prevent-app-suspension");
    if (!wanted && held !== null) {
      powerSaveBlocker.stop(held);
      held = null;
    }
    if (timer) clearTimeout(timer);
    const next = nextChangeMs(state);
    timer = next === null ? null : setTimeout(apply, next - state.nowMs + 1_000);
  };
  // Plugged in or unplugged mid-wait: the rule is asked again.
  powerMonitor.on("on-battery", apply);
  powerMonitor.on("on-ac", apply);

  return {
    /** What the core says it's doing: working, waiting on the person, or nothing. */
    status(next: AwakeState["status"]): void {
      if (next === "waiting" && status !== "waiting") waitingSinceMs = Date.now();
      if (next !== "waiting") waitingSinceMs = null;
      status = next;
      apply();
    },
    /** The person's switch. */
    forSchedules(on: boolean): void {
      forSchedules = on;
      apply();
    },
  };
}
