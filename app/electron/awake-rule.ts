// When hubnx Agent keeps the computer from idling into sleep (docs/decisions/v1-step3.md › 3b), as a rule apart from
// Electron so it can be tested: working always; the person's switch always; a card waiting on the person for its
// whole wait when plugged in, but on battery only its first 15 minutes (decided 2026-11-17). A schedule's
// card can wait two hours at night; if the computer sleeps it still ends safely ("your computer was asleep", with
// "Ask me again"), so draining a laptop for it isn't worth it.

import type { Status } from "@surehand/core/running";

/** What the core's status means for staying awake: work beside a waiting card is work (v1-step3.md › 3b). */
export function awakeStatusOf(status: Status): AwakeState["status"] {
  return status.kind === "waiting" && status.alsoWorking ? "working" : status.kind;
}

/** How long a waiting card holds the computer awake on battery. */
export const waitingOnBatteryMs = 15 * 60_000;

export type AwakeState = {
  readonly status: "idle" | "working" | "waiting";
  /** When the current wait began, for a card waiting. */
  readonly waitingSinceMs: number | null;
  readonly nowMs: number;
  readonly onBattery: boolean;
  readonly forSchedules: boolean;
};

export function wantsAwake(state: AwakeState): boolean {
  if (state.forSchedules || state.status === "working") return true;
  if (state.status !== "waiting") return false;
  return !state.onBattery || state.waitingSinceMs === null || state.nowMs - state.waitingSinceMs < waitingOnBatteryMs;
}

/** When the answer changes by itself (a wait on battery running out), so it's asked again then; null when it won't. */
export function nextChangeMs(state: AwakeState): number | null {
  if (state.status !== "waiting" || !state.onBattery || state.forSchedules || state.waitingSinceMs === null) return null;
  const at = state.waitingSinceMs + waitingOnBatteryMs;
  return at > state.nowMs ? at : null;
}
