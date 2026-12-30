// A schedule as one sentence: what the person approves when it's set up, and what they see when they list
// their schedules. Everything it may do is in it (docs/port/schedules.md › 4).

import { linkWords } from "../web/fetch.ts";
import { describeCheck } from "./checks.ts";
import type { ScheduleDefinition } from "./record.ts";
import { describeTiming, nextRunsWords } from "./timing.ts";

export function scheduleSentence(schedule: Omit<ScheduleDefinition, "id" | "setUpAt">): string {
  return `${schedule.name}: ${scheduleWhat(schedule)}`;
}

/** The sentence without its name, for a screen that shows the name as its heading. */
export function scheduleWhat(schedule: Omit<ScheduleDefinition, "id" | "setUpAt">): string {
  const doing =
    schedule.action.kind === "tell"
      ? `tell you “${schedule.action.text}”`
      : schedule.action.kind === "tell_finding"
        ? "tell you what it found"
        : `do this: “${schedule.action.instruction}”`;
  const check = describeCheck(schedule.check);
  const [cost, runs] = scheduleFacts(schedule);
  return `${describeTiming(schedule.timing, schedule.zone)}, ${check ? `${check} ` : ""}${sentenceEnd(doing)} ${cost}. ${runs}.`;
}

/** A full stop after words that don't end a sentence already: “…my notes.” takes none after it. */
export function sentenceEnd(text: string): string {
  return /[.!?…]”?$/.test(text) ? text : `${text}.`;
}

/**
 * A schedule's card (docs/decisions/v1-screens.md › Step 1): its title is the verb and what it does; the rest are facts.
 * `runsFrom`, for a card that sets one up, changes or resumes it: its next three runs come first (Step 3), so the
 * person sees exactly when it will act.
 */
export function scheduleCard(lead: string, schedule: Omit<ScheduleDefinition, "id" | "setUpAt">, runsFrom?: { readonly now: Date; readonly setUpAt: Date }): { readonly summary: string; readonly object: string; readonly content?: string; readonly facts: readonly string[] } {
  const what = schedule.action.kind === "tell" ? `“${schedule.action.text}”` : schedule.action.kind === "tell_finding" ? "tell you what it finds" : `“${schedule.action.instruction}”`;
  const check = describeCheck(schedule.check);
  const next = runsFrom ? nextRunsWords(schedule.timing, schedule.zone, runsFrom.setUpAt, runsFrom.now) : undefined;
  const runs = next === undefined ? [] : [next === null ? "It won't run: that time has passed" : `Next: ${next}`];
  // The title names the page without what follows its "?", which every check hands over: said as a link's card says it,
  // cut to a line, with the whole address in the card's box.
  const watched = schedule.check.kind === "always" ? null : schedule.check.url;
  const goesTo = watched === null ? "" : linkWords(watched);
  const handsOver = watched !== null && goesTo.includes(" · sends ");
  return { summary: `${lead}: ${what}, ${describeTiming(schedule.timing, schedule.zone)}${check ? `, ${check}` : ""}`, object: `the schedule “${schedule.name}”`, ...(handsOver ? { content: watched } : {}), facts: [...(handsOver ? [goesTo] : []), ...runs, ...scheduleFacts(schedule)] };
}

/** What it costs and when it runs, in the person's words ("the AI", never "the model"). */
function scheduleFacts(schedule: Omit<ScheduleDefinition, "id" | "setUpAt">): readonly [string, string] {
  return [schedule.action.kind === "ask_model" ? `Up to $${schedule.monthlyLimitUsd.toFixed(2)} a month: it uses the AI` : "No cost: it doesn't use the AI", "Runs while this computer is on and awake"];
}
