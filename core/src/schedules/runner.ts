// Runs what's due: for each schedule, the latest time it should have run, once; its check first, in code;
// the model only when the check found work. Everything the person is told is plain words, said once
// (docs/port/schedules.md).
//
// One schedule runs in one place at a time: its run holds a lock the operating system releases if the
// process dies, so a run cut off by a crash is noticed by the next one, and never run again.

import { spendingMonth, spendingMonthStart } from "./zoned.ts";
import { join } from "node:path";
import { tryFileLock } from "../safety/file-lock.ts";
import { checkTimeLimitMs, runCheck as checkNow, type CheckResult, type CheckSpec, type CheckState } from "./checks.ts";
import { longestFinding, scheduleStore, type OpenRun, type PendingClaim, type ScheduleDefinition, type ScheduleEvent, type ScheduleState } from "./record.ts";
import { catchUpWindowMs, describeWhen, nextRun, runsBetween } from "./timing.ts";
import { wallTimeAt } from "./zoned.ts";

export type ModelRun = {
  readonly schedule: ScheduleDefinition;
  /** The run's time, ISO: with the schedule's id, the key of the run's own conversation. */
  readonly slot: string;
  readonly finding: string | null;
  /** Where the finding came from when it's outside content: the run's conversation counts as having read it. */
  readonly outsideContent: string | null;
  /** When a time-bound run (a briefing) is late, the time it was due, as the person reads it. */
  readonly dueAt: string | null;
  readonly signal: AbortSignal;
};

export type ModelRunResult =
  | { readonly kind: "replied"; readonly text: string }
  /** No words and no step: told in fixed words, so the run doesn't seem lost. */
  | { readonly kind: "did_nothing" }
  /** The person stopped it (the menu bar's Stop): recorded, never counted toward the pause after five failures. */
  | { readonly kind: "stopped" }
  /** `scheduleLimit`: the schedule's own monthly limit refused it, which pauses it until the month turns. */
  | { readonly kind: "failed"; readonly notice: string; readonly scheduleLimit: boolean };

/**
 * Which schedule is speaking, and whether the person chose this very hour for it: a 6:30 reminder makes its sound in
 * quiet hours too. Never for one that comes every so many minutes, or late, or that waited long for its answer.
 */
export type SaidBy = { readonly schedule: string; readonly atChosenHour: boolean };

export type ScheduleHost = {
  readonly dataFolder: string;
  /** Sends words to the person's own chat. */
  readonly tell: (text: string, by: SaidBy) => Promise<void>;
  /** Runs the model for a schedule, in a short conversation of its own (agent/schedule-runs.ts). */
  readonly askModel: (run: ModelRun) => Promise<ModelRunResult>;
  readonly runCheck?: (spec: CheckSpec, saved: CheckState, signal: AbortSignal) => Promise<CheckResult>;
  readonly now?: () => Date;
  /** Runs starting at once at most (looking, claiming), so a wake after a night off doesn't start everything together (OpenClaw's #18892). A run waiting for the model or the person doesn't count. */
  readonly startsAtOnce?: number;
  /** A run that couldn't be recorded or told: it's logged with this, never dropped silently. */
  readonly onError?: (event: "schedule_run_error", scheduleId: string, error: unknown) => void;
  /** The person's zone, read each time, where a limit's month turns: the spending record's (zoned.ts › spendingMonth). UTC when not given. */
  readonly timeZone?: () => string;
};

/** Failures in a row that pause a schedule, and how long a told failure stays told. */
const failuresBeforePause = 5;
const tellFailingAgainAfterMs = 24 * 60 * 60_000;
const soonMs = 60 * 60_000;
/** A run begins on time within the first, and is still told at the hour the person chose within the second. */
const onTimeMs = 2 * 60_000;
const toldOnTimeMs = 15 * 60_000;

export function scheduleRunner(host: ScheduleHost) {
  const zone = host.timeZone ?? (() => "UTC");
  // Months compare as text ("2026-11" < "2026-12"): a time zone moved back across a month's turn never ends a limit's
  // pause early (step 3's review, core 11).
  const monthOf = (at: Date) => spendingMonth(at, zone());
  const store = scheduleStore(host.dataFolder);
  const now = host.now ?? (() => new Date());
  const startsAtOnce = host.startsAtOnce ?? 2;
  const running = new Map<string, Promise<void>>();
  let starting = 0;
  const stopping = new AbortController();
  // When this process was awake and ticking, as stretches of time: a time missed inside one was missed because
  // earlier runs were still going, not because the computer slept (the second review: the tick before this one
  // says nothing about a schedule that waited behind others).
  const awake: { from: number; to: number }[] = [];
  // Runs told in this process: while a full disk keeps the record from closing one, it isn't told again every minute.
  const toldHere = new Set<string>();
  const runLock = (id: string) => join(host.dataFolder, "locks", `schedule-${encodeURIComponent(id)}.lock`);

  /** Whether what's told now is at the hour the person chose, within so long of its time (SaidBy). */
  const atChosenHour = (definition: ScheduleDefinition, slot: string, withinMs: number) => definition.timing.kind !== "every" && Math.abs(now().getTime() - Date.parse(slot)) <= withinMs;

  async function tellAndRecord({ id, name }: ScheduleDefinition, about: Extract<ScheduleEvent, { type: "told" }>["about"], text: string): Promise<void> {
    try {
      await host.tell(text, { schedule: name, atChosenHour: false });
      await store.change(id, () => ({ add: [{ type: "told", at: now().toISOString(), about, text }], result: null }));
    } catch (error) {
      host.onError?.("schedule_run_error", id, error);
    }
  }

  /**
   * A run another process left open: told of, then closed in the record. Stopped between the two (the channels can still
   * be starting), or taken by no channel, it stays open and is told at the next tick or start: better twice than never.
   */
  async function endInterrupted(id: string, openRun: OpenRun, definition: ScheduleDefinition, at: Date): Promise<void> {
    const { action, name } = definition;
    const when = describeWhen(new Date(openRun.slot), definition.zone, at);
    // A reminder, or what a watch found (as much as the record keeps), is said again. A run of the AI isn't made again.
    const words = action.kind === "tell" ? action.text : action.kind === "tell_finding" && openRun.finding ? `${name}: ${openRun.finding}${openRun.finding.length >= longestFinding ? "…" : ""}` : null;
    const text = words === null ? `${name} was interrupted ${when} because hubnx Agent stopped. It isn't run again, since part of it may already have happened.` : `${words}\n(Due ${when}, just as hubnx Agent stopped: it may have come already.)`;
    const told: ScheduleEvent[] = [];
    if (!toldHere.has(openRun.runId)) {
      await host.tell(text, { schedule: name, atChosenHour: words !== null && atChosenHour(definition, openRun.slot, onTimeMs) });
      told.push({ type: "told", at: now().toISOString(), about: "interrupted", text });
      toldHere.add(openRun.runId);
    }
    await store.change(id, () => ({ add: [{ type: "run_ended", at: now().toISOString(), runId: openRun.runId, outcome: "interrupted", detail: "hubnx Agent stopped while it was running." }, ...told], result: null }));
  }

  /** Why a time passed without its run, in the person's words. */
  function missedBecause(slot: Date): string {
    const at = slot.getTime();
    return awake.some((stretch) => stretch.from <= at && at <= stretch.to) ? "while earlier runs were still going" : "while hubnx Agent wasn't running (the computer was off or asleep, or hubnx Agent was closed)";
  }

  function noteAwake(at: Date): void {
    const last = awake.at(-1);
    // The timer wakes at least once a minute: a longer gap means the computer slept or hubnx Agent was closed.
    if (last && at.getTime() - last.to <= 3 * 60_000) last.to = at.getTime();
    else awake.push({ from: at.getTime(), to: at.getTime() });
    if (awake.length > 1_000) awake.shift();
  }

  /** What's due for one schedule: the run's time, and what was missed before it. */
  function due(state: ScheduleState, at: Date) {
    const definition = state.definition;
    const setUpAt = new Date(definition.setUpAt);
    // From the later of its last run and its setting up: a changed schedule's earlier times aren't missed
    // runs (OpenClaw's #91944).
    const after = new Date(Math.max(setUpAt.getTime(), new Date(state.lastSlot ?? 0).getTime()));
    const between = runsBetween(definition.timing, definition.zone, setUpAt, after, at);
    if (between.latest === null) return null;
    return { slot: between.latest, count: between.count, firstMissed: nextRun(definition.timing, definition.zone, setUpAt, after)! };
  }

  async function run(id: string, forced: Date | null): Promise<void> {
    let started = true;
    starting++;
    const doneStarting = () => {
      if (started) starting--;
      started = false;
    };
    try {
      const held = await tryFileLock(runLock(id), async () => {
        try {
          await runHeld(id, forced, doneStarting);
        } finally {
          doneStarting();
        }
      });
      if (!held.held && forced) {
        const state = await store.state(id);
        if (state) await tellAndRecord(state.definition, "ran", `${state.definition.name} is already running in another hubnx Agent window.`);
      }
    } finally {
      doneStarting();
    }
  }

  async function runHeld(id: string, forced: Date | null, doneStarting: () => void): Promise<void> {
    const at = now();
    // This process holds the run lock, so a run still open in the record belongs to a process that's gone:
    // one that crashed, or was closed mid-run.
    const left = await store.state(id);
    if (left?.openRun) {
      // Telling it waits for the channels, which holds no other schedule back.
      doneStarting();
      await endInterrupted(id, left.openRun, left.openRun.of ?? left.definition, at);
    }
    let state = await store.state(id);
    if (!state) return;
    if (state.status === "paused" && state.pausedBy === "limit" && state.pausedMonth !== null && state.pausedMonth < monthOf(at)) {
      // From the month's first moment, so a run due since then (a briefing at 08:00 on the 1st) still happens.
      const monthStart = spendingMonthStart(at, zone()).toISOString();
      await store.change(id, () => ({ add: [{ type: "resumed", at: at.toISOString(), from: monthStart }], result: null }));
      await tellAndRecord(state.definition, "works_again", `${state.definition.name} runs again: a new month's limit has started.`);
      state = (await store.state(id))!;
    }
    if (state.status !== "active") return;
    const definition = state.definition;

    // A claim a crash left half-written never started: it's finished now, acting on what was found then.
    if (state.pending) {
      const pending = await store.claimPending(id);
      if (pending) await actAndEnd(state, pending, { dueAt: null, onTime: false }, doneStarting);
      return;
    }

    let slot: Date;
    let dueAt: string | null = null;
    let onTime = false;
    const timeBound = definition.check.kind === "always";
    if (forced) {
      slot = forced;
    } else {
      const found = due(state, at);
      if (!found) return;
      slot = found.slot;
      const late = at.getTime() - slot.getTime();
      // A check looks at the world as it is now, so a late one is as good as one on time, and its missed
      // checks are only counted. A time-bound run (a reminder, a briefing) is late, and past its window it
      // isn't run (docs/port/schedules.md › 5); a reminder is still given, marked late.
      const pastWindow = timeBound && late > catchUpWindowMs(definition.timing);
      const skipsLatest = pastWindow && definition.action.kind !== "tell";
      const missedCount = found.count === null ? null : found.count - 1 + (skipsLatest ? 1 : 0);
      if (missedCount === null || missedCount > 0) {
        // Up to just before the run that will happen, or up to it when it won't.
        const to = skipsLatest ? slot : new Date(slot.getTime() - 1);
        await store.change(id, () => ({ add: [{ type: "missed", at: at.toISOString(), count: missedCount, from: found.firstMissed.toISOString(), to: to.toISOString() }], result: null }));
        if (timeBound) {
          const what = missedCount === 1 ? `didn't run ${describeWhen(found.firstMissed, definition.zone, at)}` : `didn't run ${missedCount === null ? "many" : missedCount} times, since ${describeWhen(found.firstMissed, definition.zone, at)}`;
          await tellAndRecord(definition, "missed", `${definition.name} ${what}, ${missedBecause(found.firstMissed)}.${skipsLatest ? ` Say "run ${definition.name}" to run it now.` : ""}`);
        }
      }
      if (skipsLatest) return;
      onTime = late <= onTimeMs;
      if (timeBound && !onTime) dueAt = describeWhen(slot, definition.zone, at);
    }

    let result: CheckResult;
    try {
      result = await (host.runCheck ?? checkNow)(definition.check, state.checkState, stopping.signal);
    } catch (error) {
      // Cut off by closing: not a failure, and not handled, so the next start looks again.
      if (stopping.signal.aborted) return;
      const cause = causeOf(error, definition.check);
      await store.change(id, () => ({ add: [{ type: "check_failed", at: now().toISOString(), slot: slot.toISOString(), cause }], result: null }));
      if (forced) await tellAndRecord(definition, "failing", `${definition.name} didn't work: ${cause}`);
      else await afterFailure(id, cause);
      return;
    }
    if (result.kind === "nothing_new") {
      if (state.failuresInRow > 0) {
        await store.change(id, () => ({ add: [{ type: "check_ok", at: now().toISOString(), slot: slot.toISOString() }], result: null }));
        if (state.failingToldAt !== null) await tellAndRecord(definition, "works_again", `${definition.name} works again.`);
      }
      const today = wallTimeAt(at, definition.zone);
      await store.recordQuiet(id, slot.toISOString(), `${today.year}-${String(today.month).padStart(2, "0")}-${String(today.day).padStart(2, "0")}`, result.state, definition.check);
      if (forced) await tellAndRecord(definition, "ran", `Checked ${definition.name}: nothing new.`);
      return;
    }
    if (result.kind === "first_look") {
      await store.recordFirstLook(id, slot.toISOString(), result.state, result.summary, definition.check);
      if (forced) await tellAndRecord(definition, "ran", `Checked ${definition.name}: ${result.summary}`);
      return;
    }

    // Claimed before acting: from here this time is used, whatever happens.
    const runId = await store.claim(id, { slot: slot.toISOString(), finding: result.finding, outsideContent: result.outsideContent, checkState: result.state, ranCheck: definition.check });
    if (runId === null) {
      if (forced) await tellAndRecord(definition, "ran", `${definition.name} has just run; its result is on its way.`);
      return;
    }
    await actAndEnd(state, { runId, slot: slot.toISOString(), finding: result.finding, outsideContent: result.outsideContent }, { dueAt, onTime }, doneStarting);
  }

  async function actAndEnd(state: ScheduleState, claim: PendingClaim, when: { readonly dueAt: string | null; readonly onTime: boolean }, doneStarting: () => void): Promise<void> {
    const definition = state.definition;
    const id = definition.id;
    const wasFailing = state.failingToldAt !== null;
    // Acting can wait a long time (a model run, a question to the person): it no longer holds others back.
    doneStarting();
    // Closing began while it was being claimed: nothing is done, and the open claim is told at the next start.
    if (stopping.signal.aborted) return;
    const ended = await act(definition, claim, when);
    // Closed mid-run: the claim stays open, so the next start tells the person it was interrupted.
    if (stopping.signal.aborted && ended.outcome !== "done") return;
    toldHere.add(claim.runId);
    await store.change(id, () => ({ add: [{ type: "run_ended", at: now().toISOString(), runId: claim.runId, outcome: ended.outcome, detail: ended.detail }], result: null }));
    if (ended.outcome === "limit") {
      await store.change(id, () => ({ add: [{ type: "paused", at: now().toISOString(), by: "limit", month: monthOf(now()) }], result: null }));
      await tellAndRecord(definition, "paused", `${ended.detail} ${definition.name} is paused until next month, or until its limit is raised.`);
    } else if (ended.outcome === "failed") {
      await afterFailure(id, ended.detail ?? "It failed.");
    } else if (ended.outcome === "done" && wasFailing) {
      await tellAndRecord(definition, "works_again", `${definition.name} works again.`);
    }
  }

  async function act(definition: ScheduleDefinition, claim: PendingClaim, { dueAt, onTime }: { readonly dueAt: string | null; readonly onTime: boolean }): Promise<{ outcome: "done" | "failed" | "limit" | "stopped"; detail: string | null }> {
    const late = dueAt ? `\n(Due ${dueAt}.)` : "";
    // Asked as it's told: a brief can wait hours for its answer, or for a yes.
    const by = (): SaidBy => ({ schedule: definition.name, atChosenHour: onTime && atChosenHour(definition, claim.slot, toldOnTimeMs) });
    try {
      switch (definition.action.kind) {
        case "tell":
          await host.tell(`${definition.action.text}${late}`, by());
          return { outcome: "done", detail: null };
        case "tell_finding":
          await host.tell(`${definition.name}: ${claim.finding ?? ""}`, by());
          return { outcome: "done", detail: null };
        case "ask_model": {
          const answer = await host.askModel({ schedule: definition, slot: claim.slot, finding: claim.finding, outsideContent: claim.outsideContent, dueAt, signal: stopping.signal });
          if (answer.kind === "failed") return { outcome: answer.scheduleLimit ? "limit" : "failed", detail: answer.notice };
          if (answer.kind === "stopped") return { outcome: "stopped", detail: null };
          if (answer.kind === "did_nothing") {
            await host.tell(`${definition.name} ran and did nothing.`, by());
            return { outcome: "done", detail: "did nothing" };
          }
          await host.tell(answer.text, by());
          return { outcome: "done", detail: null };
        }
      }
    } catch (error) {
      host.onError?.("schedule_run_error", definition.id, error);
      return { outcome: "failed", detail: "hubnx Agent couldn't finish it or send you the result." };
    }
  }

  /** A failure is told at once when the next try is over an hour away, otherwise from the second in a row; once a day at most. */
  async function afterFailure(id: string, cause: string): Promise<void> {
    const state = await store.state(id);
    if (!state || state.status !== "active") return;
    const definition = state.definition;
    const at = now();
    if (state.failuresInRow >= failuresBeforePause) {
      await store.change(id, () => ({ add: [{ type: "paused", at: at.toISOString(), by: "failures" }], result: null }));
      await tellAndRecord(definition, "paused", `Paused ${definition.name} after ${failuresBeforePause} failures in a row: ${cause} Say "resume ${definition.name}" to start it again.`);
      return;
    }
    const next = nextRun(definition.timing, definition.zone, new Date(definition.setUpAt), at);
    const soon = next !== null && next.getTime() - at.getTime() <= soonMs;
    const toldRecently = state.failingToldAt !== null && at.getTime() - new Date(state.failingToldAt).getTime() < tellFailingAgainAfterMs;
    if ((state.failuresInRow >= 2 || !soon) && !toldRecently) {
      await tellAndRecord(definition, "failing", `${definition.name} didn't work: ${cause}${next ? ` It tries again ${describeWhen(next, definition.zone, at)}.` : ""}`);
    }
  }

  function launch(id: string, forced: Date | null): Promise<void> {
    const started: Promise<void> = run(id, forced)
      .catch((error: unknown) => host.onError?.("schedule_run_error", id, error))
      .finally(() => {
        // Only its own entry: a later launch's must stay, so closing waits for it.
        if (running.get(id) === started) running.delete(id);
      });
    running.set(id, started);
    return started;
  }

  /** Whether one schedule should start now; a record that can't be read is told once and skipped. */
  async function shouldStart(id: string, at: Date): Promise<boolean> {
    const state = await store.state(id);
    if (!state) {
      // Told once for each version of the file, by whichever window sees it first.
      if (await store.tellUnreadable(id)) {
        await host.tell(`One of your schedules can't be read (its file, schedules/${id}.jsonl, may have been edited or damaged), so it isn't running. Your other schedules are fine.`, { schedule: "Your schedules", atChosenHour: false }).catch((error: unknown) => host.onError?.("schedule_run_error", id, error));
      }
      return false;
    }
    if (state.status === "deleted") return false;
    const limitMonthOver = state.status === "paused" && state.pausedBy === "limit" && state.pausedMonth !== null && state.pausedMonth < monthOf(at);
    if (state.status === "paused" && !limitMonthOver) return false;
    return state.openRun !== null || state.pending !== null || limitMonthOver || due(state, at) !== null;
  }

  function runNow(id: string): Promise<void> {
    const under = running.get(id);
    return under ? under.then(() => runNow(id)) : launch(id, now());
  }

  return {
    store,
    /**
     * Starts the due runs not already under way, a few at a time, without waiting for them to finish. Returns
     * true when it stopped at the start limit with more to start, so the timer comes back in a second, not a minute.
     */
    async tick(): Promise<boolean> {
      if (stopping.signal.aborted) return false;
      const at = now();
      noteAwake(at);
      for (const id of await store.ids()) {
        if (starting >= startsAtOnce) return true;
        if (running.has(id)) continue;
        // One schedule's trouble never stops the others.
        try {
          // Checked again after the wait: a "run now" may have started it meanwhile.
          if ((await shouldStart(id, at)) && !running.has(id)) void launch(id, null);
        } catch (error) {
          host.onError?.("schedule_run_error", id, error);
        }
      }
      return false;
    },
    /**
     * Runs one schedule now, as the person asked, whatever its time; its later times are unchanged. Always tells
     * the outcome: a run already under way here is waited for, then this one runs.
     */
    runNow,
    /** Waits for the runs under way. */
    async settled(): Promise<void> {
      while (running.size > 0) await Promise.all(running.values());
    },
    /** The soonest time any schedule is due, for the timer. */
    async nextDue(): Promise<Date | null> {
      let soonest: Date | null = null;
      const at = now();
      for (const id of await store.ids()) {
        const state = await store.state(id).catch(() => null);
        if (!state || state.status !== "active") continue;
        const after = new Date(Math.max(at.getTime(), new Date(state.lastSlot ?? 0).getTime(), new Date(state.definition.setUpAt).getTime()));
        const next = nextRun(state.definition.timing, state.definition.zone, new Date(state.definition.setUpAt), after);
        if (next && (soonest === null || next < soonest)) soonest = next;
      }
      return soonest;
    },
    /** Stops the runs under way (a check's fetch, a model run) and waits for them. */
    async stop(): Promise<void> {
      stopping.abort();
      await Promise.allSettled(running.values());
    },
  };
}

export type ScheduleRunner = ReturnType<typeof scheduleRunner>;

/** A failed check in plain words, never a code. */
function causeOf(error: unknown, check: CheckSpec): string {
  const host = check.kind === "always" ? null : new URL(check.url).host.replace(/^www\./, "");
  const name = (error as { name?: unknown } | null)?.name;
  if (name === "TimeoutError") return `the check took longer than ${checkTimeLimitMs / 1000} seconds.`;
  if (name === "AbortError") return "it was stopped.";
  if (error instanceof TypeError && host) return `hubnx Agent couldn't reach ${host}.`;
  return error instanceof Error && error.message ? `${error.message.replace(/\.$/, "")}.` : "the check failed.";
}

/** The timer: wakes for the next due run, and at least once a minute, since timers miss a sleep or a clock change (OpenClaw's reason, kept). */
export function startSchedules(host: ScheduleHost): { readonly runner: ScheduleRunner; stop(): Promise<void> } {
  const runner = scheduleRunner(host);
  const now = host.now ?? (() => new Date());
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const loop = async () => {
    let more = false;
    try {
      more = await runner.tick();
    } catch (error) {
      host.onError?.("schedule_run_error", "*", error);
    }
    if (stopped) return;
    const next = more ? null : await runner.nextDue().catch(() => null);
    const wait = more ? 1_000 : next === null ? 60_000 : Math.min(Math.max(next.getTime() - now().getTime(), 1_000), 60_000);
    timer = setTimeout(() => void loop(), wait);
  };
  void loop();
  return {
    runner,
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await runner.stop();
    },
  };
}
