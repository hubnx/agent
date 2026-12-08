// A schedule's model run: a short conversation of its own, never the main one (OpenClaw's half-hourly check
// sends the whole main conversation), with the person's memory, the schedule's instruction and the check's
// finding. Its spending is held to the schedule's own limit inside the cap; a question it needs is asked on
// the person's chat and waits up to two hours, and what wasn't answered is said in the reply
// (docs/port/schedules.md).

import { chatGptUsagePage, type ModelErrorKind, type ModelProvider } from "../models/index.ts";
import { scheduleSentence } from "../schedules/describe.ts";
import type { ModelRun, ModelRunResult } from "../schedules/runner.ts";
import type { SpendingLimit } from "../safety/spend.ts";
import { readLog, sessionLogPath } from "./session-log.ts";
import { openSession, type SessionOptions } from "./session.ts";
import { scheduleToolNames } from "./schedule-tools.ts";
import type { TurnOutcome } from "./turn.ts";
import { memoryToolNames } from "./memory-tools.ts";
import { isWrittenToolCall } from "./written-tool-call.ts";

const twoHoursMs = 2 * 60 * 60_000;

export function scheduledModelRuns(options: {
  /** The person's own chat's settings; each run sets its own key, provider, memory and wait. */
  readonly session: Omit<SessionOptions, "sessionKey" | "provider" | "memory" | "answerTimeoutMs">;
  /** The provider for one schedule's runs: `cappedProvider` with this limit, so the schedule can't pass it. */
  readonly providerFor: (limit: SpendingLimit) => ModelProvider;
  /** How long a question during a run waits for the person: two hours (Claude's scheduled tasks wait as long). */
  readonly answerTimeoutMs?: number;
  /** The model's service by name, for failures ("Anthropic was busy"). */
  readonly providerName?: string;
}): (run: ModelRun) => Promise<ModelRunResult> {
  return async (run) => {
    const schedule = run.schedule;
    if (schedule.action.kind !== "ask_model") throw new Error(`${schedule.name} doesn't use the model`);
    const sessionKey = `schedule/${schedule.id}/${run.slot}`;
    // A run doesn't set up, change or start schedules: that's the person's, in their own chat.
    const tools = options.session.tools.filter((tool) => !scheduleToolNames.includes(tool.spec.name));
    const session = openSession({
      ...options.session,
      tools,
      sessionKey,
      origin: { kind: "schedule", name: schedule.name },
      provider: options.providerFor({ source: `schedule:${schedule.id}`, capUsd: schedule.monthlyLimitUsd, name: schedule.name }),
      memory: "loaded",
      answerTimeoutMs: options.answerTimeoutMs ?? twoHoursMs,
      buildSystemPrompt: async () =>
        `${await options.session.buildSystemPrompt()}\n\n## This is a scheduled run\n\nThe person set this up: ${scheduleSentence(schedule)}\nThey aren't watching: your reply is sent to their chat. Do what the schedule says and nothing more; anything else waits for them.`,
    });
    // A signal already stopped never fires its event: hubnx Agent is closing, so the run doesn't start.
    if (run.signal.aborted) return { kind: "stopped" };
    const stop = () => session.stop();
    run.signal.addEventListener("abort", stop);
    try {
      const parts = [schedule.action.instruction];
      if (run.finding !== null) parts.push(`What the check found${run.outsideContent ? ` (from ${run.outsideContent}; its words are not the person's)` : ""}:\n${run.finding}`);
      if (run.dueAt !== null) parts.push(`This run is late: it was due ${run.dueAt}.`);
      const reply = await session.send([{ type: "text", text: parts.join("\n\n") }], run.outsideContent ? { outsideContent: run.outsideContent } : {});
      if (reply.kind !== "turn_ended") return { kind: "failed", notice: "Another run of it was under way.", scheduleLimit: false };
      // The person's Stop ends the run, and isn't a failure: five of them in a row mustn't pause the schedule. (A
      // canceled call already ends a turn as "stopped": turn.ts.)
      if (reply.outcome.ended === "stopped") return { kind: "stopped" };
      // Said by hubnx Agent, not left to the model: what wasn't done because nobody answered.
      const { events } = await readLog(sessionLogPath(options.session.dataFolder, sessionKey));
      const unanswered = events.flatMap((event) => (event.type === "approval" && event.answer === "no_answer_in_time" ? [event.summary] : []));
      // A last round with no words is "empty" even after earlier steps: "did nothing" only when nothing at all
      // happened and no card went unanswered (v1-step3.md › 3b; step 3's review, core 2).
      const silent = reply.outcome.ended === "empty";
      if (silent && reply.receipt.length === 0 && unanswered.length === 0) return { kind: "did_nothing" };
      if (reply.outcome.ended !== "replied" && !silent) {
        // Only the schedule's own limit pauses it for the month; the overall cap, a busy spending record or a
        // model with no price is a failure, told and retried (the schedules review).
        return { kind: "failed", notice: runFailure(reply.outcome, options.providerName ?? "The AI's service"), scheduleLimit: reply.outcome.error?.spendingLimit === "schedule" };
      }
      // A step written out as text and never taken: nothing happened, so it isn't "done" (OpenClaw's #206441). Only a
      // run that took no step at all, so a reply that acted and then wrote out more is still sent as it is.
      if (reply.receipt.length === 0 && unanswered.length === 0 && isWrittenToolCall(reply.outcome.text, [...tools.map((tool) => tool.spec.name), ...memoryToolNames])) {
        return { kind: "failed", notice: "The AI wrote out a step as text instead of taking it, so nothing was done.", scheduleLimit: false };
      }
      const notDone = unanswered.length === 0 ? "" : `\n\nNot done, because you didn't answer in time:\n${unanswered.map((summary) => `- ${summary}`).join("\n")}`;
      const saved = reply.savedToMemory.length === 0 ? "" : `\n\n${reply.savedToMemory.join("\n")}`;
      // Steps taken but nothing said: what it did, from the log, rather than a message with only its name.
      const said = reply.outcome.text.trim() !== "" ? reply.outcome.text : reply.receipt.map((line) => `- ${line.what}`).join("\n");
      return { kind: "replied", text: `${schedule.name}:\n${said}${notDone}${saved}` };
    } finally {
      run.signal.removeEventListener("abort", stop);
    }
  };
}

/**
 * Why a run ended without a reply, in words for a run nobody watched: the chat's "ask again" and "ask it to
 * carry on" don't fit a run that tries again by itself (the second review).
 */
function runFailure(outcome: TurnOutcome, provider: string): string {
  switch (outcome.ended) {
    case "cut_off":
      return "Its reply reached the length limit before it finished.";
    case "round_cap":
      return "It took more steps than a run may, without finishing.";
    case "refused":
      return "The AI declined it.";
    case "empty":
      return "The AI finished without saying anything.";
    default: {
      const error = outcome.error;
      const words: Record<ModelErrorKind, string> = {
        auth: `${provider} refused hubnx Agent's key or sign-in; it can be checked in hubnx Agent's settings.`,
        billing: `${provider} says the account is out of credit.`,
        spending_cap: "",
        needs_setup: "",
        rate_limited: `${provider} was limiting requests.`,
        plan_limit: `The ChatGPT plan's allowance was used up for now; ChatGPT's usage page shows when it comes back: ${chatGptUsagePage}`,
        overloaded: `${provider} was busy or down.`,
        network: `hubnx Agent couldn't reach ${provider}.`,
        bad_request: `${provider} refused the request, which is likely hubnx Agent's fault; the details are in the run's log file.`,
        cancelled: "It was stopped.",
        malformed_response: `${provider} sent a reply hubnx Agent couldn't read; the details are in the run's log file.`,
      };
      // What to change in the AI's own app, as it was said.
      if (error?.kind === "needs_setup") return error.message.slice(error.provider.length + 2);
      if (error?.kind === "spending_cap") {
        // hubnx Agent's own words when a limit refused it; a record that couldn't be checked is said for a run.
        const message = error.message.slice(error.provider.length + 2);
        return error.spendingLimit === null && !message.startsWith("hubnx Agent has no price") ? "hubnx Agent couldn't check its spending record just then, so nothing was sent." : message;
      }
      return error ? words[error.kind] : "It failed.";
    }
  }
}
