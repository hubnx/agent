// A turn's receipt (docs/decisions/v1-app.md › 8): what hubnx Agent did, built from the log, never from the model's
// words. The top complaint about every agent is "it said it did the job, and didn't", so each action the turn tried
// is listed as done, not done (and why), failed, or "may have run" when it started and its result is unknown. Calls
// that only look (agent's tools' `onlyLooks`) are left off; a turn with none to list has no receipt.

import { couldNotWords, pastWords } from "../safety/gate.ts";
import type { SafeTool } from "./guard.ts";
import { originalCallId, type LogEvent } from "./session-log.ts";
import { clockTime } from "../schedules/zoned.ts";
import { searchesPerRequest } from "./turn.ts";

/**
 * One action, short and in the past tense, in the card's settled words (docs/decisions/v1-screens.md › Step 1): "Sent
 * an email to cy@example.com" at "9:16 AM"; "Not set up: the schedule “Water”" because "you said no".
 */
export type ReceiptLine = {
  readonly kind: "done" | "not_done" | "failed" | "may_have_run";
  readonly what: string;
  /** When it happened, as the person reads it. */
  readonly when: string;
  /** Why it wasn't done, or how it failed, in plain words; null when done. */
  readonly why: string | null;
};

const longestWhy = 200;

/**
 * An action as the log knows it: a receipt's line, with the call it was, how the person answered its card (null: no
 * card was asked), whether it can be undone (null: its tool doesn't say), and `unfinished` for one with no result yet:
 * under way when its turn still runs, else cut off (a receipt's "may have partly happened").
 */
export type ActionOutcome = Omit<ReceiptLine, "kind"> & {
  readonly kind: ReceiptLine["kind"] | "unfinished";
  readonly callId: string | null;
  readonly answer: Extract<LogEvent, { type: "approval" }>["answer"] | null;
  readonly undoable: boolean | null;
};

export function receiptLines(events: readonly LogEvent[], tools: readonly SafeTool[], timeZone: string): ReceiptLine[] {
  // A turn's receipt is written once it has ended, so a call with no result was cut off.
  return actionOutcomes(events, tools, timeZone).map(({ kind, what, when, why }) => (kind === "unfinished" ? { kind: "may_have_run", what: `May have partly happened: ${what}`, when, why: "check before trying again" } : { kind, what, when, why }));
}

/** Each action the events tried, in order, then their web searches in one line; calls that only look are left off. */
export function actionOutcomes(events: readonly LogEvent[], tools: readonly SafeTool[], timeZone: string): ActionOutcome[] {
  const byName = new Map(tools.map((tool) => [tool.spec.name, tool]));
  const approvals = new Map<string, Extract<LogEvent, { type: "approval" }>>();
  const results = new Map<string, Extract<LogEvent, { type: "tool_result" }>>();
  for (const event of events) {
    // A card asked again (`<call>~<n>`) answers for its call, the latest answer winning, and what came of it is the
    // call's result (step 3's review, core 4).
    if (event.type === "approval") approvals.set(originalCallId(event.toolCallId), event);
    if (event.type === "tool_result" && !event.copied) results.set(event.toolCallId, event);
    if (event.type === "asked_again") results.set(event.toolCallId, { type: "tool_result", at: event.at, toolCallId: event.toolCallId, toolName: "", output: event.output, outcome: event.outcome, ...(event.ended ? { ended: event.ended } : {}) });
  }
  const lines: ActionOutcome[] = [];
  // The AI's own slips (a request its tool couldn't make sense of) are left off once a later call of that tool got
  // through; one it never got right is said once, in the app's words, never the tool's message to the AI (the live
  // turn in step 3's review: v1-step3.md › Step 3's fresh review).
  const calls = events.flatMap((event) => (event.type === "assistant_turn" && !event.copied ? event.toolCalls : []));
  const slipped = (id: string) => approvals.get(id)?.invalidRequest === true;
  const gotThrough = new Set(calls.filter((call) => !slipped(call.id)).map((call) => call.name));
  const saidCouldNot = new Set<string>();
  for (const event of events) {
    if (event.type !== "assistant_turn" || event.copied) continue;
    for (const call of event.toolCalls) {
      const tool = byName.get(call.name);
      if (onlyLooks(tool, call.input)) continue;
      if (slipped(call.id)) {
        if (gotThrough.has(call.name) || saidCouldNot.has(call.name)) continue;
        saidCouldNot.add(call.name);
        lines.push({ kind: "failed", what: couldNotWords(tool?.safety.effect ?? "sends"), when: clockTime(approvals.get(call.id)!.at, timeZone), why: null, callId: call.id, answer: "refused", undoable: null });
        continue;
      }
      const approval = approvals.get(call.id);
      const result = results.get(call.id);
      const words = wordsOf(tool, call);
      // A send the person chose to keep as a draft says so, and one they edited says that too (v1-screens.md › Step 5).
      const { object, notDone, undoable } = words;
      const done = approval?.answer === "draft" ? "Saved as a draft:" : approval?.answer === "yes_edited" ? `${words.done} (edited)` : words.done;
      const when = clockTime(result?.at ?? approval?.at ?? event.at, timeZone);
      const line = (kind: ActionOutcome["kind"], why: string | null) => {
        const what = kind === "done" ? `${done} ${object}` : kind === "not_done" ? `${notDone}: ${object}` : kind === "failed" ? `Failed: ${object}` : kind === "may_have_run" ? `May have partly happened: ${object}` : object;
        lines.push({ kind, what, when, why: why === null ? null : shortened(why), callId: call.id, answer: approval?.answer ?? null, undoable });
      };
      if (approval?.answer === "no") line("not_done", approval.reason ?? "you said no");
      else if (approval?.answer === "no_answer_in_time") line("not_done", approval.asleepUntil ? `your computer was asleep until ${clockTime(approval.asleepUntil, timeZone)}` : approval.answerBy ? `no answer by ${clockTime(approval.answerBy, timeZone)}` : "no answer in time");
      else if (approval?.answer === "refused") line("not_done", approval.reason ?? "hubnx Agent's rules don't allow it");
      else if (!result) line("unfinished", null);
      else if (result.ended === "may_have_run") line("may_have_run", "check before trying again");
      else if (result.outcome === "succeeded") line("done", null);
      else if (result.ended === "not_run") line("not_done", result.output.replace(/^Not run: /, ""));
      else line("failed", result.output.replace(/^The tool failed: /, ""));
    }
  }
  // The request's web searches, in one line: each is priced, and they're the turn's outside content (v1-step2.md › 2c).
  const searched = events.filter((event): event is Extract<LogEvent, { type: "assistant_turn" }> => event.type === "assistant_turn" && !event.copied && (event.usage.webSearches ?? 0) > 0);
  const searches = searched.reduce((sum, event) => sum + (event.usage.webSearches ?? 0), 0);
  // At the most one request is offered, the person is told how to go on (agent finding 6).
  const counted = searches === 1 ? "Searched the web once" : `Searched the web ${searches} times`;
  if (searches > 0) lines.push({ kind: "done", what: searches >= searchesPerRequest ? `${counted}, the most for one request: say “search more” to go on` : counted, when: clockTime(searched.at(-1)!.at, timeZone), why: null, callId: null, answer: null, undoable: null });
  return lines;
}

function onlyLooks(tool: SafeTool | undefined, input: unknown): boolean {
  try {
    return tool?.safety.onlyLooks?.(input) === true;
  } catch {
    return false;
  }
}

/** What the call acted on and its past words, from its tool, as its card had them. */
function wordsOf(tool: SafeTool | undefined, call: { readonly id: string; readonly name: string; readonly input: unknown }): { readonly object: string; readonly done: string; readonly notDone: string; readonly undoable: boolean | null } {
  const fallback = { object: `the tool ${call.name}`, done: "Used", notDone: "Not used", undoable: null };
  if (!tool) return fallback;
  try {
    const description = tool.safety.describe(call.input, { addressesSeen: new Set(), callId: call.id });
    return { object: description.object ?? description.summary, ...pastWords(tool.safety.effect, description), undoable: description.undoable };
  } catch {
    return fallback;
  }
}

function shortened(text: string): string {
  const characters = Array.from(text.trim());
  return characters.length > longestWhy ? `${characters.slice(0, longestWhy - 1).join("")}…` : characters.join("");
}
