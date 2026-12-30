// The tools that set up and look after schedules from the person's chat (docs/port/schedules.md):
// - `set_schedule` sets up, changes or resumes one: always asked, as the one sentence the person approves.
// - `run_schedule` runs one now: asked after outside content, since its run acts on standing yeses.
// - `manage_schedules` lists, pauses or deletes: never asked, since none of those adds anything a schedule does.

import { parseCheck, runCheck as checkNow, type CheckResult, type CheckSpec, type CheckState } from "../schedules/checks.ts";
import { scheduleCard, scheduleSentence } from "../schedules/describe.ts";
import { scheduleListLine, scheduleManager, type ManageResult } from "../schedules/manage.ts";
import { defaultMonthlyLimitUsd, newScheduleId, readSchedulesNow, scheduleStore, type Action, type RecordState, type ScheduleDefinition, type ScheduleState } from "../schedules/record.ts";
import type { ScheduleRunner } from "../schedules/runner.ts";
import { describeWhen, nextRun, parseTiming } from "../schedules/timing.ts";
import type { SpendLedger } from "../safety/spend.ts";
import type { SafeTool } from "./guard.ts";

export const scheduleToolNames: readonly string[] = ["set_schedule", "run_schedule", "manage_schedules"];

/** Enough for anyone's week; a limit so a runaway conversation can't fill the computer with them. */
const mostActiveSchedules = 50;

type Draft = Omit<ScheduleDefinition, "id" | "setUpAt">;
type SetRequest = { readonly kind: "set"; readonly draft: Draft; readonly change: string | null } | { readonly kind: "resume"; readonly target: string };

export function scheduleTools(options: {
  readonly dataFolder: string;
  /** The person's time zone: a new schedule keeps it; a changed one keeps its own. */
  readonly timeZone: string;
  /** The running schedules, for "run now". */
  readonly runner?: ScheduleRunner;
  /** For each schedule's spending this month, in the list. */
  readonly ledger?: SpendLedger;
  readonly runCheck?: (spec: CheckSpec, saved: CheckState, signal: AbortSignal) => Promise<CheckResult>;
  readonly now?: () => Date;
}): SafeTool[] {
  const now = options.now ?? (() => new Date());
  const store = options.runner?.store ?? scheduleStore(options.dataFolder);
  // When each set-up card was shown, by its tool call: an "every N minutes" schedule keeps that phase, so the card's
  // next runs are the real ones however long the person took to say yes (step 3's review, core 13). The newest few.
  const shownAt = new Map<string, Date>();
  const manager = scheduleManager({ store, ...(options.runner ? { runner: options.runner } : {}), ...(options.ledger ? { ledger: options.ledger } : {}), ...(options.runCheck ? { runCheck: options.runCheck } : {}), now });
  const outcomeOf = (result: ManageResult, extra = "") => ({ output: `${result.text}${result.done ? extra : ""}`, outcome: result.done ? ("succeeded" as const) : ("failed" as const) });

  async function named(target: string): Promise<{ id: string; state: ScheduleState } | null> {
    const wanted = target.trim().toLowerCase();
    for (const id of await store.ids()) {
      const state = await store.state(id);
      if (state && state.status !== "deleted" && (id === target.trim() || state.definition.name.toLowerCase() === wanted)) return { id, state };
    }
    return null;
  }

  /** The same lookup, at once, for an approval card (built the moment the model asks). */
  function namedNow(target: string): RecordState | null {
    const wanted = target.trim().toLowerCase();
    return readSchedulesNow(options.dataFolder).find(({ id, state }) => state.status !== "deleted" && (id === target.trim() || state.definition.name.toLowerCase() === wanted))?.state ?? null;
  }

  /** The request, with a change keeping the schedule's own time zone. */
  function request(input: unknown): SetRequest | string {
    const parsed = parseSet(input, options.timeZone);
    if (typeof parsed === "string" || parsed.kind === "resume" || parsed.change === null) return parsed;
    const existing = namedNow(parsed.change);
    return existing ? { ...parsed, draft: { ...parsed.draft, zone: existing.definition.zone } } : parsed;
  }

  const set: SafeTool = {
    spec: {
      name: "set_schedule",
      description: [
        "Set up, change or resume a schedule that runs later without the person watching. The person is always asked, with the schedule in one sentence.",
        "A schedule is a time, a check and an action. The check runs as code and the model is used only when the check finds something, so prefer a check over asking the model every time.",
        'timing: {kind:"once", date:"YYYY-MM-DD", time:"HH:MM"} | {kind:"daily", times:["HH:MM"], weekdays:[1..7] (1 is Monday; leave out for every day)} | {kind:"every", minutes:5 or more} | {kind:"monthly", day:1-31, time:"HH:MM"}; in the person\'s time zone.',
        'check: {kind:"always"} (the time alone: a reminder, a briefing) | {kind:"page_changed", url} | {kind:"feed_new_items", url}.',
        'action: {kind:"tell", text} (fixed words, no model: for reminders) | {kind:"tell_finding"} (what the check found, no model) | {kind:"ask_model", instruction}.',
        "change: the name of a schedule to change (give the whole schedule as it should be); resume: the name of a paused one to start again.",
      ].join(" "),
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", description: "Short, the person's words: 'Morning briefing'" },
          timing: { type: "object" },
          check: { type: "object" },
          action: { type: "object" },
          monthly_limit_usd: { type: "number", description: `For ask_model; $${defaultMonthlyLimitUsd} unless the person says otherwise` },
          change: { type: "string" },
          resume: { type: "string" },
        },
      },
    },
    safety: {
      effect: "schedules",
      describe: (input, context) => {
        shownAt.set(context.callId, now());
        for (const old of [...shownAt.keys()].slice(0, Math.max(0, shownAt.size - 50))) shownAt.delete(old);
        const asked = request(input);
        // Refused by the gate with this reason, before the person is asked about a request that can't run.
        if (typeof asked === "string") throw new Error(asked);
        if (asked.kind === "resume") {
          const existing = namedNow(asked.target);
          return existing ? { ...scheduleCard(`Start “${existing.definition.name}” again`, existing.definition, { now: now(), setUpAt: new Date(existing.definition.setUpAt) }), done: "Started again", notDone: "Not started", undoable: true } : { summary: `Start the schedule “${asked.target}” again`, object: `the schedule “${asked.target}”`, done: "Started again", notDone: "Not started", undoable: true };
        }
        // The card's title quotes the words the schedule says or does, in full (said once): its box is only for a watched
        // address that hands something over (scheduleCard).
        const stillPaused = asked.change !== null && namedNow(asked.change)?.pausedBy === "person" ? ["It stays paused until you resume it"] : [];
        // Set up or changed now, so it runs from now.
        const card = scheduleCard(asked.change ? `Change “${asked.change}” to` : "Set up a schedule", asked.draft, { now: now(), setUpAt: now() });
        return { ...card, facts: [...card.facts, ...stillPaused], ...(asked.change ? { object: `the schedule “${asked.change}”`, done: "Changed", notDone: "Not changed" } : {}), undoable: true };
      },
    },
    async run(input, signal, call) {
      const asked = request(input);
      if (typeof asked === "string") return { output: asked, outcome: "failed" };
      const at = now();
      const shown = call ? shownAt.get(call.id) : undefined;
      if (call) shownAt.delete(call.id);
      if (asked.kind === "resume") {
        const found = await named(asked.target);
        if (!found) return { output: `There's no schedule called “${asked.target}”.`, outcome: "failed" };
        return outcomeOf(await manager.resume(found.id));
      }
      const existing = asked.change === null ? null : await named(asked.change);
      if (asked.change !== null && !existing) return { output: `There's no schedule called “${asked.change}”.`, outcome: "failed" };
      const clash = await named(asked.draft.name);
      if (clash && clash.id !== existing?.id) return { output: `A schedule called “${asked.draft.name}” already exists; pick another name or change that one.`, outcome: "failed" };
      if (!existing) {
        let active = 0;
        for (const id of await store.ids()) if ((await store.state(id))?.status === "active") active++;
        if (active >= mostActiveSchedules) return { output: `There are already ${mostActiveSchedules} schedules running; pause or delete one first.`, outcome: "failed" };
      }
      const definition: ScheduleDefinition = { ...asked.draft, id: existing?.id ?? newScheduleId(), setUpAt: inPhase(asked.draft.timing, shown, at).toISOString() };
      const defined = { type: "defined" as const, at: at.toISOString(), definition };
      const sameCheck = existing !== null && JSON.stringify(existing.state.definition.check) === JSON.stringify(definition.check);
      let looked = "";
      if (definition.check.kind !== "always" && !sameCheck) {
        // A page or feed is looked at now, as the test the person sees: a check that can't work isn't set up.
        let first: CheckResult;
        try {
          first = await (options.runCheck ?? checkNow)(definition.check, null, signal);
        } catch (error) {
          return { output: `The check didn't work just now (${error instanceof Error ? error.message : "it failed"}), so nothing was set up.`, outcome: "failed" };
        }
        if (first.kind === "first_look") {
          await store.recordFirstLook(definition.id, at.toISOString(), first.state, first.summary, definition.check, [defined]);
          looked = ` Checked now: ${first.summary}`;
        } else {
          await store.change(definition.id, () => ({ add: [defined], result: null }));
        }
      } else {
        await store.change(definition.id, () => ({ add: [defined], result: null }));
      }
      const paused = existing?.state.status === "paused" && existing.state.pausedBy === "person";
      return { output: `${existing ? "Changed" : "Set up"}: ${scheduleSentence(definition)}${looked}${paused ? ` It stays paused; say "resume ${definition.name}" to start it.` : nextText(definition, at)}`, outcome: "succeeded" };
    },
  };

  const runNow: SafeTool = {
    spec: {
      name: "run_schedule",
      description: "Run one of the person's schedules now, by its name, as it was set up. Its result comes to the person as a message.",
      inputSchema: { type: "object", properties: { schedule: { type: "string" } }, required: ["schedule"] },
    },
    safety: {
      effect: "runs_schedules",
      describe: (input) => {
        const target = targetOf(input);
        const existing = namedNow(target);
        return existing ? { ...scheduleCard(`Run “${existing.definition.name}” now`, existing.definition), undoable: false } : { summary: `Run the schedule “${target}” now`, object: `the schedule “${target}”`, undoable: false };
      },
    },
    async run(input) {
      const target = targetOf(input);
      const found = target.trim() === "" ? null : await named(target);
      if (!found) return { output: target.trim() === "" ? "Say which schedule, by its name." : `There's no schedule called “${target}”.`, outcome: "failed" };
      return outcomeOf(await manager.runNow(found.id));
    },
  };

  const manage: SafeTool = {
    spec: {
      name: "manage_schedules",
      description: "List the person's schedules, or pause or delete one by its name. Pausing and deleting only make a schedule do less; resuming one is set_schedule's, running one now is run_schedule's.",
      inputSchema: { type: "object", properties: { action: { type: "string", enum: ["list", "pause", "delete"] }, schedule: { type: "string" } }, required: ["action"] },
    },
    safety: {
      effect: "reads",
      describe: (input) => {
        const action = (input as { action?: unknown } | null)?.action;
        const words = action === "pause" ? { done: "Paused", notDone: "Not paused" } : action === "delete" ? { done: "Deleted", notDone: "Not deleted" } : {};
        return { summary: manageSummary(input), object: `the schedule “${targetOf(input)}”`, ...words, undoable: true };
      },
      onlyLooks: (input) => (input as { action?: unknown } | null)?.action === "list",
    },
    async run(input) {
      const given = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
      const action = given["action"];
      if (action === "list") {
        const views = await manager.list();
        return { output: views.length === 0 ? "No schedules yet." : views.map(scheduleListLine).join("\n"), outcome: "succeeded" };
      }
      if (action !== "pause" && action !== "delete") return { output: `Unknown action ${JSON.stringify(action)}: use list, pause or delete.`, outcome: "failed" };
      const target = targetOf(input);
      const found = target.trim() === "" ? null : await named(target);
      if (!found) return { output: target.trim() === "" ? "Say which schedule, by its name." : `There's no schedule called “${target}”.`, outcome: "failed" };
      const name = found.state.definition.name;
      return action === "pause" ? outcomeOf(await manager.pause(found.id), ` Say "resume ${name}" to start it again.`) : outcomeOf(await manager.remove(found.id));
    },
  };

  return [set, runNow, manage];
}

function targetOf(input: unknown): string {
  const schedule = (input as { schedule?: unknown } | null)?.schedule;
  return typeof schedule === "string" ? schedule : "";
}

function nextText(definition: ScheduleDefinition, at: Date): string {
  const next = nextRun(definition.timing, definition.zone, new Date(definition.setUpAt), at);
  return next ? ` Next: ${describeWhen(next, definition.zone, at)}.` : " It won't run: that time has passed.";
}

function manageSummary(input: unknown): string {
  const action = (input as { action?: unknown } | null)?.action;
  const target = targetOf(input);
  return action === "list" ? "List your schedules" : action === "pause" ? `Pause the schedule “${target}”` : action === "delete" ? `Delete the schedule “${target}”` : "Look after your schedules";
}

/** The model's request, or what's wrong with it, in words it can act on. */
function parseSet(input: unknown, zone: string): SetRequest | string {
  const given = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
  const text = (name: string) => (typeof given[name] === "string" && (given[name] as string).trim() !== "" ? (given[name] as string).trim() : null);
  const resume = text("resume");
  if (resume !== null) return { kind: "resume", target: resume };
  const name = text("name");
  if (name === null || name.length > 60) return "A schedule needs a short name (up to 60 characters), in the person's words.";
  const timing = parseTiming(given["timing"]);
  if (typeof timing === "string") return timing;
  const check = parseCheck(given["check"]);
  if (typeof check === "string") return check;
  const action = parseAction(given["action"], check);
  if (typeof action === "string") return action;
  const limit = given["monthly_limit_usd"] ?? defaultMonthlyLimitUsd;
  if (typeof limit !== "number" || !Number.isFinite(limit) || limit < 0 || limit > 1_000) return "monthly_limit_usd is an amount in dollars, from 0 to 1,000.";
  return { kind: "set", draft: { name, timing, zone, check, action, monthlyLimitUsd: limit }, change: text("change") };
}

function parseAction(input: unknown, check: CheckSpec): Action | string {
  const given = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
  const words = (name: string) => (typeof given[name] === "string" && (given[name] as string).trim() !== "" ? (given[name] as string).trim() : null);
  switch (given["kind"]) {
    case "tell": {
      const text = words("text");
      return text === null ? "A tell action needs its words (text)." : { kind: "tell", text };
    }
    case "tell_finding":
      return check.kind === "always" ? "tell_finding needs a check that finds something (a page or a feed)." : { kind: "tell_finding" };
    case "ask_model": {
      const instruction = words("instruction");
      return instruction === null ? "An ask_model action needs its instruction." : { kind: "ask_model", instruction };
    }
    default:
      return 'The action\'s kind is "tell", "tell_finding" or "ask_model".';
  }
}

/**
 * An "every N minutes" schedule set up on the card's phase: its latest run time at or before now, counted from when
 * the card was shown, so the times the card listed are the ones it runs at (core 13). Other timings run by the clock.
 */
function inPhase(timing: ScheduleDefinition["timing"], shown: Date | undefined, at: Date): Date {
  if (timing.kind !== "every" || !shown || shown > at) return at;
  const period = timing.minutes * 60_000;
  return new Date(shown.getTime() + Math.floor((at.getTime() - shown.getTime()) / period) * period);
}
