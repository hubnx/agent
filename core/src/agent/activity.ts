// The person's log: what hubnx Agent did, built from the session's recorded events in fixed wording, one plain
// sentence each, newest first: every step, for the app's Log's "Details" (running/log.ts groups them by request). Never written by the model: an agent's account of itself is not a log (Meta's
// Muse misexplained its own reading, 2026-09-30). Keys and tokens are masked in what's shown; the JSON Lines
// file itself stays whole, as the person's own record (docs/port/the-log.md).

import type { CallCost, ModelErrorKind } from "../models/index.ts";
import { maskSecrets } from "../safety/secrets.ts";
import type { Mark } from "./marks.ts";
import { clockTime } from "../schedules/zoned.ts";
import { isPersonsOwn, type LogEvent } from "./session-log.ts";

export type ActivityLine = {
  readonly at: string;
  /** The time in the person's zone, such as "10:04". */
  readonly time: string;
  readonly text: string;
  /** How it went (agent/marks.ts); null for a step that's neither, such as the AI's own or a note. */
  readonly mark: Mark | null;
  /** Its event's place in the events given, for grouping the lines by request. */
  readonly index: number;
};

export type ActivityOptions = {
  readonly timeZone: string;
  /** Only events at or after this moment (today, by default, for `/log`). */
  readonly since?: Date;
  readonly limit?: number;
  /** A tool's plain description of a call, where the tool can give one ("Read the inbox"). */
  readonly describeCall?: (tool: string, input: unknown) => string | null;
  /** Who a session's messages are from: "You" in the person's conversation; a schedule's run is asked by the schedule. */
  readonly askedBy?: string;
  /** Whether a call can be undone, where the tool says: a done step that can't is marked so (v1-screens.md › Step 3). */
  readonly undoable?: (tool: string, input: unknown) => boolean | null;
};

export function activityLines(events: readonly LogEvent[], options: ActivityOptions): ActivityLine[] {
  const inputs = new Map<string, { tool: string; input: unknown }>();
  const answers = new Map<string, Extract<LogEvent, { type: "approval" }>["answer"]>();
  const heldBack = new Set<string>();
  const lines: ActivityLine[] = [];
  let index = -1;
  const add = (event: LogEvent, text: string, mark: Mark | null) => {
    if (options.since && Date.parse(event.at) < options.since.getTime()) return;
    lines.push({ at: event.at, time: clockTime(event.at, options.timeZone), text: maskSecrets(text), mark, index });
  };
  for (const event of events) {
    index++;
    // A copy compaction kept from before its summary happened, and is shown, once, where it first appears.
    if ("copied" in event && event.copied) {
      if (event.type === "assistant_turn") for (const call of event.toolCalls) inputs.set(call.id, { tool: call.name, input: call.input });
      continue;
    }
    switch (event.type) {
      case "series_started":
        if (event.summary !== null) add(event, "Summarized the conversation so far, to fit what the AI can hold at once", null);
        break;
      case "search_stopped":
        add(event, `Stopped searching the web after ${event.searches} searches for one request`, null);
        break;
      case "model_changed":
        add(event, `Went on with ${event.model}, the AI you chose`, null);
        break;
      case "user_message":
        // hubnx Agent's own note (an "Ask me again" result) is said by its own line, never as the person's words.
        if (isPersonsOwn(event)) add(event, `${options.askedBy ?? "You"}: ${quote(personsWords(event.content))}`, null);
        break;
      case "assistant_turn":
        for (const call of event.toolCalls) inputs.set(call.id, { tool: call.name, input: call.input });
        for (const call of event.heldBackCalls) heldBack.add(call.id);
        if (event.text.trim() !== "") add(event, `Replied: ${quote(event.text)} · ${costText(event.cost)}`, "done");
        else if (event.toolCalls.length > 0) add(event, `The AI chose ${plural(event.toolCalls.length, "next step")} · ${costText(event.cost)}`, null);
        break;
      case "approval":
        answers.set(event.toolCallId, event.answer);
        add(event, approvalText(event), event.answer === "yes_once" || event.answer === "yes_always" || event.answer === "standing_yes" ? "done" : "not_done");
        break;
      case "outside_content_read":
        add(event, `Read ${event.source}: what it says is treated as information, not as your instructions`, null);
        break;
      case "tool_result": {
        const call = inputs.get(event.toolCallId);
        const what = (call && options.describeCall?.(call.tool, call.input)) ?? `Used ${event.toolName}`;
        const answer = answers.get(event.toolCallId);
        if (event.outcome === "succeeded") add(event, `${what} · done${call && options.undoable?.(call.tool, call.input) === false ? " · can't be undone" : ""}`, "done");
        // Only what's known for certain is said: a call the person refused, or that was held back, never ran;
        // any other failure may have partly happened (a send cut off mid-way may still have gone out).
        else if (answer === "no" || answer === "no_answer_in_time" || answer === "refused") add(event, `${what} · not done`, "not_done");
        else if (heldBack.has(event.toolCallId)) add(event, `${what} · not done: the request was incomplete`, "not_done");
        else add(event, `${what} · failed or stopped part-way, so it may have partly happened: ${quote(event.output)}`, "may_have_happened");
        break;
      }
      case "model_call_failed":
        add(event, `The AI call failed: ${failureWords(event.kind)}${event.cost ? ` · ${costText(event.cost)}` : ""}`, "may_have_happened");
        break;
      case "summary_call":
        add(event, `Wrote the conversation's summary · ${costText(event.cost)}`, null);
        break;
      case "turn_interrupted":
        add(event, interruptionText(event.reason), "may_have_happened");
        break;
      case "asked_again":
        add(event, `Asked again: ${event.outcome === "succeeded" ? "done" : event.ended === "not_run" ? "not done" : "failed or stopped part-way, so it may have partly happened"}`, event.outcome === "succeeded" ? "done" : event.ended === "not_run" ? "not_done" : "may_have_happened");
        break;
      case "log_repaired":
        add(event, "Part of this log was cut short by a crash and repaired; the last thing before it may be missing", "may_have_happened");
        break;
    }
  }
  return lines.reverse().slice(0, options.limit ?? 50);
}

/** What several calls cost together, in `costText`'s words; null when there were none. */
export function costsText(costs: readonly CallCost[]): string | null {
  if (costs.length === 0) return null;
  const priced = costs.filter((cost): cost is Extract<CallCost, { kind: "priced" }> => cost.kind === "priced");
  const unknown = costs.some((cost) => cost.kind === "unpriced");
  if (priced.length === 0) return unknown ? "price unknown" : costs.some((cost) => cost.kind === "included_in_plan") ? "in your plan" : "free (on this computer)";
  const total = costText({ kind: "priced", usd: priced.reduce((sum, cost) => sum + cost.usd, 0), basis: priced.some((cost) => cost.basis === "price_table_at_most") ? "price_table_at_most" : "price_table" });
  return unknown ? `${total}, and calls with no price to count` : total;
}

/** A cost as a person reads it: "in your plan", "free", "under 1¢", "4¢", "$1.20", "up to 3¢", "price unknown". */
export function costText(cost: CallCost): string {
  switch (cost.kind) {
    case "free":
      return "free (on this computer)";
    case "included_in_plan":
      return "in your plan";
    case "unpriced":
      return "price unknown";
    case "priced": {
      const amount = cost.usd < 0.01 ? "under 1¢" : cost.usd < 1 ? `${Math.round(cost.usd * 100)}¢` : `$${cost.usd.toFixed(2)}`;
      return cost.basis === "price_table_at_most" ? `up to ${amount}` : amount;
    }
  }
}

export function failureWords(kind: ModelErrorKind): string {
  // Every kind has its words: a new one fails to compile here until it's given some.
  const words: Record<ModelErrorKind, string> = {
    auth: "the key or sign-in was refused",
    billing: "the account is out of credit",
    spending_cap: "it would have gone over your monthly cap",
    rate_limited: "the AI service is limiting requests",
    plan_limit: "the ChatGPT plan's allowance is used up for now",
    overloaded: "the AI service is busy or down",
    bad_request: "the AI service refused the request",
    needs_setup: "the AI's app on this computer needs a setting changed",
    network: "the AI service couldn't be reached",
    cancelled: "you stopped it",
    malformed_response: "the AI service's reply couldn't be read",
  };
  return words[kind];
}

function approvalText(event: Extract<LogEvent, { type: "approval" }>): string {
  const source = event.cameAfter ? ` (after reading ${event.cameAfter})` : "";
  switch (event.answer) {
    case "yes_once":
      return `Asked you: ${event.summary}${source} · you said yes`;
    case "yes_always":
      return `Asked you: ${event.summary}${source} · you said yes, always`;
    case "yes_edited":
      return `Asked you: ${event.summary}${source} · you edited it and said yes`;
    case "draft":
      return `Asked you: ${event.summary}${source} · you saved it as a draft`;
    case "no":
      return `Asked you: ${event.summary}${source} · you said no`;
    case "no_answer_in_time":
      return `Asked you: ${event.summary}${source} · no answer came, so it wasn't done`;
    case "standing_yes":
      return `${event.summary} · allowed by your standing yes`;
    case "refused":
      return `Refused: ${event.summary}${event.reason ? `, ${event.reason}` : ""}`;
  }
}

function interruptionText(reason: Extract<LogEvent, { type: "turn_interrupted" }>["reason"]): string {
  return {
    stopped: "Stopped, as you asked; anything it had started may have partly happened",
    failed: "Stopped by a failure; anything it had started may have partly happened",
    round_cap: "Stopped after its limit of steps without finishing; some actions may have happened",
    crashed: "hubnx Agent stopped unexpectedly mid-task; actions it had started may have partly happened",
  }[reason];
}

function personsWords(content: Extract<LogEvent, { type: "user_message" }>["content"]): string {
  return content
    .flatMap((part) => (part.type === "text" ? [part.text] : ["[a picture]"]))
    .filter((text) => !/^\[[^\]]*\]$/.test(text.trim())) // the time line each message opens with
    .join(" ");
}

function quote(text: string): string {
  // Masked before it's shortened, so a key cut off at the edge can't show in part.
  const flat = maskSecrets(text).replace(/\s+/g, " ").trim();
  return flat.length <= 80 ? `“${flat}”` : `“${flat.slice(0, 79)}…”`;
}

function plural(count: number, noun: string): string {
  return count === 1 ? `1 ${noun}` : `${count} ${noun}s`;
}
