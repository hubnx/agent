// What came of each card goes back to the channel that showed it, from the log (docs/decisions/v1-screens.md › Step 1).
import { describe, expect, it } from "vitest";
import type { LogEvent } from "../agent/session-log.ts";
import { cardOutcomeWords, type CardOutcome, type Channel } from "../channels/channel.ts";
import { cardOutcomes } from "./card-outcomes.ts";

const at = "2026-11-14T17:16:00Z";
function channel() {
  const settled: [string, CardOutcome][] = [];
  return { settled, channel: { settleCard: (callId: string, outcome: CardOutcome) => void settled.push([callId, outcome]) } as unknown as Channel };
}
const approval = (toolCallId: string, answer: Extract<LogEvent, { type: "approval" }>["answer"], extra: object = {}): LogEvent => ({ type: "approval", at, toolCallId, tool: "send_email", summary: "Send", cameAfter: null, answer, reason: null, ...extra });
const result = (toolCallId: string, outcome: "succeeded" | "failed", ended?: "not_run" | "may_have_run", output = "x"): LogEvent => ({ type: "tool_result", at, toolCallId, toolName: "send_email", output, outcome, ...(ended ? { ended } : {}) });

describe("card outcomes", () => {
  it("settles a yes with the action's result, on the channel that asked", () => {
    const window = channel();
    const phone = channel();
    const cards = cardOutcomes();
    cards.asked("a", [window.channel]);
    cards.asked("b", [phone.channel]);
    cards.asked("c", [window.channel]);
    for (const event of [approval("a", "yes_once"), result("a", "succeeded"), approval("b", "yes_always"), result("b", "failed", undefined, "The tool failed: refused"), approval("c", "yes_once"), result("c", "failed", "may_have_run")]) cards.recorded(event);
    expect(window.settled).toEqual([["a", { kind: "done", at }], ["c", { kind: "may_have_run" }]]);
    expect(phone.settled).toEqual([["b", { kind: "failed", why: "The tool failed: refused" }]]);
  });

  it("settles a deadline from the log, and leaves the person's own no and a stop before an answer to the channel", () => {
    const window = channel();
    const cards = cardOutcomes();
    for (const id of ["late", "no", "stopped", "yes-then-stop"]) cards.asked(id, [window.channel]);
    cards.recorded(approval("late", "no_answer_in_time", { answerBy: "2026-11-14T17:29:00Z", asleepUntil: "2026-11-14T17:40:00Z" }));
    cards.recorded(result("late", "failed", "not_run"));
    cards.recorded(approval("no", "no"));
    cards.recorded(result("no", "failed", "not_run"));
    cards.recorded(result("stopped", "failed", "not_run"));
    cards.recorded(approval("yes-then-stop", "yes_once"));
    cards.recorded(result("yes-then-stop", "failed", "not_run"));
    expect(window.settled).toEqual([
      ["late", { kind: "no_answer", answerBy: "2026-11-14T17:29:00Z", asleepUntil: "2026-11-14T17:40:00Z" }],
      ["yes-then-stop", { kind: "stopped_before_running" }],
    ]);
  });
});

describe("one card for a batch, settled with its counts (v1-step5.md › decision 6)", () => {
  it("says how many went, how many were left out, and why one didn't go", () => {
    const settled: { id: string; outcome: CardOutcome }[] = [];
    const channel = { settleCard: (id: string, outcome: CardOutcome) => settled.push({ id, outcome }) } as unknown as Channel;
    const cards = cardOutcomes();
    cards.asked("s1", [channel], ["s1", "s2", "s3"]);
    const at = "2026-11-17T23:52:00Z";
    const approval = (id: string, answer: "yes_once" | "no", reason: string | null = null) => ({ type: "approval" as const, at, toolCallId: id, tool: "send_email", summary: "Send", cameAfter: null, answer, reason });
    cards.recorded(approval("s1", "yes_once"));
    cards.recorded(approval("s2", "no", "you left it out"));
    cards.recorded(approval("s3", "yes_once"));
    cards.recorded({ type: "tool_result", at, toolCallId: "s1", toolName: "send_email", output: "Sent.", outcome: "succeeded" });
    expect(settled).toEqual([]);
    cards.recorded({ type: "tool_result", at, toolCallId: "s3", toolName: "send_email", output: "The email wasn't sent: mailbox full", outcome: "failed" });
    expect(settled).toEqual([{ id: "s1", outcome: { kind: "done", at, batch: { done: 1, of: 3, leftOut: 1, failed: 1, mayHave: 0, why: "The email wasn't sent: mailbox full" } } }]);
    expect(cardOutcomeWords({ yes: "Send 3 emails", done: "Sent", notDone: "Not sent", recipient: null, timeZone: "UTC" }, settled[0]!.outcome)).toBe("Sent 1 of 3 · 11:52 PM · you left 1 out · 1 didn't go: The email wasn't sent: mailbox full");
    expect(cardOutcomeWords({ yes: "Send 3 emails", done: "Sent", notDone: "Not sent", recipient: null, timeZone: "UTC" }, { kind: "done", at, batch: { done: 3, of: 3, leftOut: 0, failed: 0, mayHave: 0, why: null } })).toBe("Sent 3 · 11:52 PM");
  });

  const batchOf = (...ids: string[]) => {
    const settled: { id: string; outcome: CardOutcome }[] = [];
    const channel = { settleCard: (id: string, outcome: CardOutcome) => settled.push({ id, outcome }) } as unknown as Channel;
    const cards = cardOutcomes();
    cards.asked(ids[0]!, [channel], ids);
    return { cards, settled };
  };
  const at = "2026-11-17T23:52:00Z";
  const words = (outcome: CardOutcome) => cardOutcomeWords({ yes: "Send 2 emails", done: "Sent", notDone: "Not sent", recipient: null, timeZone: "UTC" }, outcome);
  const approval = (id: string, answer: "yes_once" | "no_answer_in_time", extra: object = {}) => ({ type: "approval" as const, at, toolCallId: id, tool: "send_email", summary: "Send", cameAfter: null, answer, reason: null, ...extra });
  const result = (id: string, outcome: "succeeded" | "failed", ended?: "not_run" | "may_have_run") => ({ type: "tool_result" as const, at, toolCallId: id, toolName: "send_email", output: ended === "may_have_run" ? "Stopped by the person while it ran" : "x", outcome, ...(ended ? { ended } : {}) });

  it("never says 'Not sent' over items stopped mid-send, which may have gone (step 5's review, S9)", () => {
    const none = batchOf("a", "b");
    for (const id of ["a", "b"]) none.cards.recorded(approval(id, "yes_once"));
    for (const id of ["a", "b"]) none.cards.recorded(result(id, "failed", "may_have_run"));
    expect(none.settled).toEqual([{ id: "a", outcome: { kind: "may_have_run" } }]);
    const some = batchOf("a", "b");
    for (const id of ["a", "b"]) some.cards.recorded(approval(id, "yes_once"));
    some.cards.recorded(result("a", "succeeded"));
    some.cards.recorded(result("b", "failed", "may_have_run"));
    expect(words(some.settled[0]!.outcome)).toBe("Sent 1 of 2 · 11:52 PM · 1 may have gone: check before trying again");
  });

  it("settles a batch nobody answered in time, or stopped after the yes before any ran, in its own words (step 5's review, S10)", () => {
    const late = batchOf("a", "b");
    for (const id of ["a", "b"]) late.cards.recorded(approval(id, "no_answer_in_time", { answerBy: "2026-11-17T17:29:00Z" }));
    expect(late.settled).toEqual([{ id: "a", outcome: { kind: "no_answer", answerBy: "2026-11-17T17:29:00Z", asleepUntil: null } }]);
    expect(words(late.settled[0]!.outcome)).toBe("Not sent · no answer by 5:29 PM");
    const stopped = batchOf("a", "b");
    for (const id of ["a", "b"]) stopped.cards.recorded(approval(id, "yes_once"));
    for (const id of ["a", "b"]) stopped.cards.recorded(result(id, "failed", "not_run"));
    expect(stopped.settled).toEqual([{ id: "a", outcome: { kind: "stopped_before_running" } }]);
  });
});

