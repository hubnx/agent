// What hubnx Agent is doing, for the menu bar and for staying awake (v1-step3.md › 3b): waiting comes first, and says when
// something works beside the cards, so the computer is kept awake as for work, never let sleep mid-run on battery
// (decided 2026-11-17). Each card and tool belongs to the task it ran in (step 3's review, core 5).
import { describe, expect, it } from "vitest";
import { statusTracker } from "./status.ts";

const later = <T>() => Promise.withResolvers<T>();

describe("the status", () => {
  it("says a schedule's run works beside a conversation's waiting card, and not when the card's own turn is all there is", async () => {
    const status = statusTracker();
    const turn = status.begin("Email Ann");
    const card = later<"yes_once">();
    const waiting = turn.run(() => status.waitingOn("c1", card.promise));
    expect(status.current()).toEqual({ kind: "waiting", cards: 1, alsoWorking: false });
    const run = status.begin("Water");
    expect(status.current()).toEqual({ kind: "waiting", cards: 1, alsoWorking: true });
    run.end();
    expect(status.current()).toEqual({ kind: "waiting", cards: 1, alsoWorking: false });
    card.resolve("yes_once");
    await waiting;
    expect(status.current()).toEqual({ kind: "working", task: "Email Ann" });
    turn.end();
    expect(status.current()).toEqual({ kind: "idle" });
  });

  it("counts a turn's two cards as one task waiting, so a schedule's run beside them is still work (core 5)", async () => {
    const status = statusTracker();
    const turn = status.begin("Tidy my inbox");
    const first = later<"no">();
    const second = later<"no">();
    const both = turn.run(() => Promise.all([status.waitingOn("c1", first.promise), status.waitingOn("c2", second.promise)]));
    expect(status.current()).toEqual({ kind: "waiting", cards: 2, alsoWorking: false });
    const run = status.begin("Water");
    expect(status.current()).toEqual({ kind: "waiting", cards: 2, alsoWorking: true });
    run.end();
    first.resolve("no");
    second.resolve("no");
    await both;
    turn.end();
  });

  it("counts a tool running beside a card in the same turn as work (core 5)", async () => {
    const status = statusTracker();
    const turn = status.begin("Back up and email the report");
    const card = later<"no">();
    const command = later<void>();
    const work = turn.run(() => Promise.all([status.waitingOn("c1", card.promise), status.toolRunning(() => command.promise)]));
    expect(status.current()).toEqual({ kind: "waiting", cards: 1, alsoWorking: true });
    command.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(status.current()).toEqual({ kind: "waiting", cards: 1, alsoWorking: false });
    card.resolve("no");
    await work;
    turn.end();
  });
});
