// What came of each card, from the log, back to the channel that showed it (docs/decisions/v1-screens.md › Step 1):
// "Sent to Ann · 9:16 AM", "Not sent · no answer by 9:29 AM", "May have partly happened". The channel says the
// person's own answer at once; this settles what only the log knows: the action's result, or the deadline.

import type { LogEvent } from "../agent/session-log.ts";
import type { CardOutcome, Channel } from "../channels/channel.ts";

const longestWhy = 200;

export function cardOutcomes() {
  // Each card still to settle, by its tool call: where it was shown, and whether the person said yes.
  const cards = new Map<string, { readonly channels: readonly Channel[]; approved: boolean; as: "edited" | "draft" | null }>();
  // One card for a batch, under each of its items' calls: what's left to settle, and the counts so far.
  type Batch = { readonly cardId: string; readonly channels: readonly Channel[]; readonly left: Set<string>; done: number; leftOut: number; failed: number; mayHave: number; stopped: number; late: { readonly answerBy: string; readonly asleepUntil: string | null } | null; why: string | null; readonly of: number };
  const batches = new Map<string, Batch>();
  /** An item's approval or result: counted, and once none is left, the card settled with the counts (decision 6). */
  const settledInBatch = (batch: Batch, event: Extract<LogEvent, { type: "approval" | "tool_result" }>) => {
    const id = event.toolCallId;
    if (!batch.left.has(id)) return;
    if (event.type === "approval") {
      // Left out (or the whole card answered no, which the channel says itself): nothing more comes of this item.
      if (event.answer === "no" || event.answer === "no_answer_in_time" || event.answer === "refused") {
        if (event.reason === "you left it out") batch.leftOut++;
        if (event.answer === "no_answer_in_time") batch.late ??= { answerBy: event.answerBy ?? event.at, asleepUntil: event.asleepUntil ?? null };
        batch.left.delete(id);
        batches.delete(id);
      } else return;
    } else {
      if (event.outcome === "succeeded") batch.done++;
      // Stopped mid-send may still have gone out: counted as that, never as a failure (step 5's review, S9).
      else if (event.ended === "may_have_run") batch.mayHave++;
      else if (event.ended === "not_run") batch.stopped++;
      else {
        batch.failed++;
        batch.why ??= Array.from(event.output.trim()).slice(0, longestWhy).join("");
      }
      batch.left.delete(id);
      batches.delete(id);
    }
    if (batch.left.size > 0) return;
    const outcome = batchOutcome(batch, event.at);
    if (!outcome) return;
    for (const channel of batch.channels) channel.settleCard?.(batch.cardId, outcome);
  };
  return {
    /**
     * A card asked on these channels (each the person might answer on): what comes of it goes back to all of them.
     * `batch`: one card for several calls (decision 6), settled once every item has its outcome, with the counts.
     */
    asked(callId: string, channels: readonly Channel[], batch?: readonly string[]): void {
      if (batch && batch.length > 1) {
        const tracked: Batch = { cardId: callId, channels, left: new Set(batch), done: 0, leftOut: 0, failed: 0, mayHave: 0, stopped: 0, late: null, why: null, of: batch.length };
        for (const id of batch) batches.set(id, tracked);
        return;
      }
      cards.set(callId, { channels, approved: false, as: null });
    },
    /** A card that isn't a tool call's (the cap's), answered no: nothing more comes of it, so it's let go (step 3's review, telegram 11). */
    forget(callId: string): void {
      cards.delete(callId);
    },
    /** A card that isn't a tool call's (the cap's), settled by the one who asked it. */
    settle(callId: string, outcome: CardOutcome): void {
      const card = cards.get(callId);
      if (!card) return;
      cards.delete(callId);
      for (const channel of card.channels) channel.settleCard?.(callId, outcome);
    },
    /** Each event written to a session's log. */
    recorded(event: LogEvent): void {
      if (event.type !== "approval" && event.type !== "tool_result") return;
      const batch = batches.get(event.toolCallId);
      if (batch) return void settledInBatch(batch, event);
      const card = cards.get(event.toolCallId);
      if (!card) return;
      if (event.type === "approval" && (event.answer === "yes_once" || event.answer === "yes_always" || event.answer === "yes_edited" || event.answer === "draft")) card.approved = true;
      if (event.type === "approval" && (event.answer === "yes_edited" || event.answer === "draft")) card.as = event.answer === "draft" ? "draft" : "edited";
      const outcome = outcomeOf(event, card.approved, card.as);
      // A result always follows an approval, so a card waits here only until its call's result is written.
      if (event.type === "tool_result") cards.delete(event.toolCallId);
      if (!outcome) return;
      cards.delete(event.toolCallId);
      for (const channel of card.channels) channel.settleCard?.(event.toolCallId, outcome);
    },
  };
}

export type CardOutcomes = ReturnType<typeof cardOutcomes>;

/**
 * A batch's ending once every item has one. Nothing ran: the deadline, or a stop after the yes, says so (step 5's
 * review, S10); the person's own no is the channel's to say (null). Any that may have gone: never "Not sent" (S9).
 */
function batchOutcome(batch: { readonly done: number; readonly of: number; readonly leftOut: number; readonly failed: number; readonly mayHave: number; readonly stopped: number; readonly late: { readonly answerBy: string; readonly asleepUntil: string | null } | null; readonly why: string | null }, at: string): CardOutcome | null {
  if (batch.done === 0 && batch.mayHave > 0) return { kind: "may_have_run" };
  if (batch.done === 0 && batch.failed > 0) return { kind: "failed", why: batch.why ?? "none of them went" };
  if (batch.done === 0 && batch.late) return { kind: "no_answer", answerBy: batch.late.answerBy, asleepUntil: batch.late.asleepUntil };
  if (batch.done === 0 && batch.stopped > 0) return { kind: "stopped_before_running" };
  if (batch.done === 0) return null;
  return { kind: "done", at, batch: { done: batch.done, of: batch.of, leftOut: batch.leftOut, failed: batch.failed, mayHave: batch.mayHave, why: batch.why } };
}

/** Null while there's more to come, or when the channel's own words stand (the person's no, a stop before an answer). */
function outcomeOf(event: Extract<LogEvent, { type: "approval" | "tool_result" }>, approved: boolean, as: "edited" | "draft" | null): CardOutcome | null {
  if (event.type === "approval") return event.answer === "no_answer_in_time" ? { kind: "no_answer", answerBy: event.answerBy ?? event.at, asleepUntil: event.asleepUntil ?? null } : null;
  if (event.outcome === "succeeded") return { kind: "done", at: event.at, ...(as ? { as } : {}) };
  if (event.ended === "may_have_run") return { kind: "may_have_run" };
  if (event.ended === "not_run") return approved ? { kind: "stopped_before_running" } : null;
  const why = Array.from(event.output.trim());
  return { kind: "failed", why: why.length > longestWhy ? `${why.slice(0, longestWhy - 1).join("")}…` : why.join("") };
}
