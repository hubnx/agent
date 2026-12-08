// Looking after the person's schedules, in one place for the chat's tools (agent/schedule-tools.ts) and the app's
// Schedules sheet (docs/decisions/v1-step3.md › 3b): each schedule said the same way in both, and pause, resume,
// delete, run now and check only done the same way. The chat's set_schedule asks a card before resuming; the sheet's
// buttons don't, since there the person is the one acting.

import type { SpendLedger } from "../safety/spend.ts";
import { runCheck as checkNow, type CheckResult, type CheckSpec, type CheckState } from "./checks.ts";
import { scheduleWhat } from "./describe.ts";
import type { PausedBy, ScheduleState, ScheduleStore } from "./record.ts";
import type { ScheduleRunner } from "./runner.ts";
import { describeWhen, nextRun } from "./timing.ts";

/** A schedule as the person reads it, in fixed words. */
export type ScheduleView = {
  readonly id: string;
  readonly name: string;
  /** When, what it checks, what it does, what it costs: its sentence without its name (describe.ts). */
  readonly what: string;
  readonly zone: string;
  /** Null while it runs at its times. */
  readonly pausedBy: PausedBy | null;
  /** "Next: today at 5:00 PM.", "Paused by you.", "Paused after failures: …". */
  readonly status: string;
  /** "Last run today at 9:00 AM: done." */
  readonly lastRun: string | null;
  /** "Checked 3 times today, nothing new." */
  readonly quietToday: string | null;
  /** "$0.12 of $5.00 spent this month.", for one that uses the AI. */
  readonly spending: string | null;
  /** It has a page or feed to look at, so "Check only" means something. */
  readonly hasCheck: boolean;
};

/** What came of the person's action, in words for them: `done` false when it couldn't be done. */
export type ManageResult = { readonly done: boolean; readonly text: string };

export function scheduleManager(options: {
  readonly store: ScheduleStore;
  /** The running schedules, for "run now"; absent where schedules don't run (the headless command's setup). */
  readonly runner?: ScheduleRunner;
  readonly ledger?: SpendLedger;
  readonly runCheck?: (spec: CheckSpec, saved: CheckState, signal: AbortSignal) => Promise<CheckResult>;
  readonly now?: () => Date;
}) {
  const now = options.now ?? (() => new Date());
  const { store } = options;

  /** A schedule that still exists, or why the action can't happen. */
  async function existing(id: string): Promise<ScheduleState | ManageResult> {
    const state = await store.state(id);
    return state && state.status !== "deleted" ? state : { done: false, text: "That schedule doesn't exist any more." };
  }

  async function view(id: string, state: ScheduleState, at: Date): Promise<ScheduleView> {
    const definition = state.definition;
    const quiet = await store.quiet(id);
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: definition.zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
    const ended = state.lastEnded;
    return {
      id,
      name: definition.name,
      what: scheduleWhat(definition),
      zone: definition.zone,
      pausedBy: state.status === "paused" ? (state.pausedBy ?? "person") : null,
      status:
        state.status === "active"
          ? `Next: ${nextWhen(state, at)}.`
          : state.pausedBy === "failures"
            ? `Paused after failures: ${state.lastCause ?? "it kept failing."}`
            : state.pausedBy === "limit"
              ? "Paused until next month: it reached its limit."
              : "Paused by you.",
      lastRun: ended ? `Last run ${describeWhen(new Date(ended.at), definition.zone, at)}: ${ended.outcome === "done" ? (ended.detail ?? "done") : ended.outcome === "stopped" ? "you stopped it" : `${ended.outcome}${ended.detail ? `, ${ended.detail}` : ""}`}.` : null,
      quietToday: quiet.day === today && quiet.quietChecks > 0 ? `Checked ${quiet.quietChecks === 1 ? "once" : `${quiet.quietChecks} times`} today, nothing new.` : null,
      spending: options.ledger && definition.action.kind === "ask_model" ? `$${(await options.ledger.spentBy(`schedule:${id}`, at)).toFixed(2)} of $${definition.monthlyLimitUsd.toFixed(2)} spent this month.` : null,
      hasCheck: definition.check.kind !== "always",
    };
  }

  return {
    /** Every schedule not deleted, in the order they were set up. */
    async list(): Promise<ScheduleView[]> {
      const at = now();
      const views: ScheduleView[] = [];
      for (const id of await store.ids()) {
        const state = await store.state(id);
        if (state && state.status !== "deleted") views.push(await view(id, state, at));
      }
      return views;
    },

    /** Stops it running at its times until it's resumed: it does less, so it's never asked. */
    async pause(id: string): Promise<ManageResult> {
      const state = await existing(id);
      if ("done" in state) return state;
      const name = state.definition.name;
      if (state.status === "paused") return { done: true, text: `${name} is already paused.` };
      await store.change(id, () => ({ add: [{ type: "paused", at: now().toISOString(), by: "person" }], result: null }));
      return { done: true, text: `Paused ${name}.` };
    },

    /** Runs it at its times again; the times it was paused aren't counted as missed. */
    async resume(id: string): Promise<ManageResult> {
      const state = await existing(id);
      if ("done" in state) return state;
      const name = state.definition.name;
      if (state.status !== "paused") return { done: false, text: `${name} isn't paused.` };
      const at = now();
      await store.change(id, () => ({ add: [{ type: "resumed", at: at.toISOString() }], result: null }));
      return { done: true, text: `Resumed ${name}.${nextText(state, at)}` };
    },

    /** Gone from the list and never runs again; its record stays in hubnx Agent's folder, for the person's log. */
    async remove(id: string): Promise<ManageResult> {
      const state = await existing(id);
      if ("done" in state) return state;
      await store.change(id, () => ({ add: [{ type: "deleted", at: now().toISOString() }], result: null }));
      return { done: true, text: `Deleted ${state.definition.name}. Its record stays in hubnx Agent's folder, for your log.` };
    },

    /** Runs it once now, as it was set up; its result comes to the person as a message. */
    async runNow(id: string): Promise<ManageResult> {
      const state = await existing(id);
      if ("done" in state) return state;
      const name = state.definition.name;
      if (!options.runner) return { done: false, text: "Schedules aren't running in this hubnx Agent window, so it can't run now." };
      if (state.status !== "active") return { done: false, text: `${name} is paused; resume it first.` };
      void options.runner.runNow(id);
      return { done: true, text: `Running ${name} now; its result comes as a message.` };
    },

    /**
     * Its check, once, now: what it would find. No AI call and no action, and what it saw isn't kept, so its next run
     * still finds what this one did.
     */
    async checkOnly(id: string, signal: AbortSignal): Promise<ManageResult> {
      const state = await existing(id);
      if ("done" in state) return state;
      const check = state.definition.check;
      if (check.kind === "always") return { done: false, text: `${state.definition.name} has nothing to check: it runs at its times.` };
      let result: CheckResult;
      try {
        result = await (options.runCheck ?? checkNow)(check, state.checkState, signal);
      } catch (error) {
        return { done: false, text: `The check didn't work: ${error instanceof Error ? error.message : "it failed"}.` };
      }
      switch (result.kind) {
        case "nothing_new":
          return { done: true, text: "Nothing new since it last looked." };
        case "first_look":
          return { done: true, text: `It hasn't looked before. There now: ${result.summary}` };
        case "found":
          return { done: true, text: `It would find: ${result.finding ?? "something new"}` };
      }
    },
  };
}

export type ScheduleManager = ReturnType<typeof scheduleManager>;

/** The schedule as one line of the chat's list: its sentence, then what's true of it now. */
export function scheduleListLine(view: ScheduleView): string {
  return `- ${[`${view.name}: ${view.what}`, view.status, view.lastRun, view.quietToday, view.spending].filter((part) => part !== null).join(" ")}`;
}

function nextWhen(state: ScheduleState, at: Date): string {
  const definition = state.definition;
  const after = new Date(Math.max(at.getTime(), new Date(state.lastSlot ?? 0).getTime()));
  const next = nextRun(definition.timing, definition.zone, new Date(definition.setUpAt), after);
  return next ? describeWhen(next, definition.zone, at) : "never again (it was a one-time schedule)";
}

function nextText(state: ScheduleState, at: Date): string {
  const definition = state.definition;
  const next = nextRun(definition.timing, definition.zone, new Date(definition.setUpAt), at);
  return next ? ` Next: ${describeWhen(next, definition.zone, at)}.` : " It won't run: that time has passed.";
}
