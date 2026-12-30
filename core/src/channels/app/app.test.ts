// The app's window as a channel (docs/decisions/v1-app.md › 6): its thread survives a restart, a card is answered
// once with one of its own buttons, a withdrawn or expired card says so, and a typed "yes" is never an approval.
import { appendFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AskedCard } from "../../agent/guard.ts";
import type { IncomingMessage } from "../channel.ts";
import { appChannel, type WindowEvent } from "./channel.ts";

let folder: string;
// The files folder, beside the data folder as the app keeps them.
let files: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "surehand-app-channel-"));
  files = `${folder}-files`;
});
afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
  await rm(files, { recursive: true, force: true });
});

const card: AskedCard = { tool: "send_email", summary: "Send an email to Ann", object: "an email to Ann", facts: [], content: "Lunch at one?", recipient: "ann@example.com", costUsd: null, undoable: false, cameAfter: null, yes: "Send", no: "Don't send", done: "Sent", notDone: "Not sent", offerAlways: "Always send to Ann", callId: "call-1", answerBy: "2026-11-14T17:29:00Z", timeZone: "America/Los_Angeles", source: { kind: "person", at: "2026-11-14T17:14:00Z", words: "email Ann about lunch" } };

function opened(answer: (message: IncomingMessage) => Promise<"answered" | "kept_for_restart"> = async () => "answered") {
  // Entries only: the reply's draft is tested beside the conversation (running.test.ts).
  const events: Extract<WindowEvent, { type: "entry" }>[] = [];
  const problems: string[] = [];
  const received: IncomingMessage[] = [];
  const channel = appChannel({
    dataFolder: folder,
    attachments: { toolsFolder: files, timeZone: "UTC" },
    onMessage: async (message) => {
      received.push(message);
      return answer(message);
    },
    onEvent: (event) => {
      if (event.type === "entry") events.push(event);
    },
    onProblem: (text) => problems.push(text),
  });
  return { channel, events, problems, received };
}

describe("the app channel", () => {
  it("passes the person's words on and keeps the thread for the next window", async () => {
    const first = opened(async () => {
      await first.channel.tell("Hello! I'm **hubnx Agent**.");
      return "answered";
    });
    await first.channel.say("  Hi there  ");
    await first.channel.say("   ");
    expect(first.received.map((message) => message.content)).toEqual([[{ type: "text", text: "Hi there" }]]);
    await first.channel.stop();

    const again = opened();
    expect((await again.channel.thread()).map((entry) => entry.kind === "message" && `${entry.by}: ${entry.text}`)).toEqual(["person: Hi there", "surehand: Hello! I'm **hubnx Agent**."]);
  });

  it("tells the window a schedule's card from any other, without the tool's inner name", async () => {
    const { channel, events } = opened();
    void channel.askPerson({ ...card, tool: "set_schedule", summary: "Set up a schedule" }, new AbortController().signal);
    void channel.askPerson(card, new AbortController().signal);
    const shown = events.flatMap(({ entry }) => (entry.kind === "card" ? [entry.card] : []));
    expect(shown.map((each) => [each.summary, each.setsSchedule, "tool" in each])).toEqual([["Set up a schedule", true, false], ["Send an email to Ann", undefined, false]]);
    await channel.stop();
  });

  it("answers a card once, with one of its own buttons, and shows how it ended", async () => {
    const { channel, events } = opened();
    const asked = channel.askPerson(card, new AbortController().signal);
    const shown = events.find((event) => event.entry.kind === "card")!.entry;
    expect(shown).toMatchObject({ kind: "card", ended: null, card: { summary: "Send an email to Ann", yes: "Send", answerBy: "2026-11-14T17:29:00Z", source: { kind: "person", words: "email Ann about lunch" } } });
    expect("tool" in (shown.kind === "card" ? shown.card : {})).toBe(false);
    expect(channel.answer("not-a-card", "yes_once")).toBe(false);
    expect(channel.answer(shown.id, "yes_always")).toBe(true);
    expect(channel.answer(shown.id, "no")).toBe(false);
    expect(await asked).toBe("yes_always");
    expect(events.at(-1)?.entry).toMatchObject({ id: shown.id, ended: { kind: "running", always: true } });
    // What came of it, once the log says: the card settles again, in place.
    channel.settleCard("call-1", { kind: "done", at: "2026-11-14T17:16:00Z" });
    expect(events.at(-1)?.entry).toMatchObject({ id: shown.id, ended: { kind: "done" } });
    await channel.stop();
    expect((await opened().channel.thread()).find((entry) => entry.id === shown.id)).toMatchObject({ ended: { kind: "done", at: "2026-11-14T17:16:00Z" } });
  });

  it("keeps the reason given with a no for the guard, once, and ignores one sent with a yes (roadmap › Now and next 6.3)", async () => {
    const first = opened();
    const askedNo = first.channel.askPerson({ ...card, offerReason: true }, new AbortController().signal);
    const shownNo = first.events.find((event) => event.entry.kind === "card")!.entry;
    expect(first.channel.answer(shownNo.id, "no", "  wrong\naddress, use her work one  ")).toBe(true);
    expect(await askedNo).toBe("no");
    expect(first.channel.noReason(card.callId)).toBe("wrong address, use her work one");
    expect(first.channel.noReason(card.callId)).toBeNull();
    await first.channel.stop();

    const second = opened();
    const askedYes = second.channel.askPerson({ ...card, offerReason: true }, new AbortController().signal);
    const shownYes = second.events.find((event) => event.entry.kind === "card")!.entry;
    expect(second.channel.answer(shownYes.id, "yes_once", "this isn't a no")).toBe(true);
    expect(await askedYes).toBe("yes_once");
    expect(second.channel.noReason(card.callId)).toBeNull();
    await second.channel.stop();
  });

  it("lets a reason go with its own card only: one nobody took is dropped when a card is asked for the same call, and one is kept only where it's offered (the cards review, 4)", async () => {
    const { channel, events } = opened();
    const asked = channel.askPerson({ ...card, offerReason: true }, new AbortController().signal);
    channel.answer(events.find((event) => event.entry.kind === "card")!.entry.id, "no", "left behind");
    expect(await asked).toBe("no");
    // The guard never took it (a deadline reached it first, say). A new card for this call starts with none.
    const again = channel.askPerson({ ...card, offerReason: true }, new AbortController().signal);
    expect(channel.noReason(card.callId)).toBeNull();
    channel.answer(events.filter((event) => event.entry.kind === "card" && event.entry.ended === null).at(-1)!.entry.id, "no");
    await again;
    // A card that offers none (the spending cap's) keeps no reason a window sends with its no.
    const capped = channel.askPerson({ ...card, callId: "cap-1" }, new AbortController().signal);
    channel.answer(events.filter((event) => event.entry.kind === "card" && event.entry.ended === null).at(-1)!.entry.id, "no", "too expensive this month");
    await capped;
    expect(channel.noReason("cap-1")).toBeNull();
    await channel.stop();
  });

  it("keeps a reason to one line of 300 characters, and none for an empty or non-text one", async () => {
    for (const [given, kept] of [["x".repeat(500), `${"x".repeat(299)}…`], ["   ", null], [42, null]] as const) {
      const { channel, events } = opened();
      const asked = channel.askPerson({ ...card, offerReason: true }, new AbortController().signal);
      const shown = events.find((event) => event.entry.kind === "card")!.entry;
      channel.answer(shown.id, "no", given);
      expect(await asked).toBe("no");
      expect(channel.noReason(card.callId)).toBe(kept);
      await channel.stop();
    }
  });

  it("ends a card its turn withdrew, and one hubnx Agent closed on, as no, said as such", async () => {
    const { channel, events } = opened();
    const turn = new AbortController();
    const withdrawn = channel.askPerson(card, turn.signal);
    turn.abort();
    expect(await withdrawn).toBe("no");
    expect(events.at(-1)?.entry).toMatchObject({ ended: { kind: "withdrawn" } });
    // Withdrawn by its deadline, the log then says so; hubnx Agent closing later leaves it as it is.
    channel.settleCard("call-1", { kind: "no_answer", answerBy: "2026-11-14T17:29:00Z", asleepUntil: null });
    expect(events.at(-1)?.entry).toMatchObject({ ended: { kind: "no_answer" } });

    // Closing begins, then closing stops the card's turn: the card says hubnx Agent closed, not "stopped" (finding 9).
    const turnTwo = new AbortController();
    const closing = channel.askPerson(card, turnTwo.signal);
    expect(events.at(-1)?.entry).toMatchObject({ kind: "card", ended: null });
    channel.closing();
    turnTwo.abort();
    expect(await closing).toBe("no");
    expect(events.at(-1)?.entry).toMatchObject({ ended: { kind: "closed" } });
    await channel.stop();
    await expect(channel.askPerson(card, new AbortController().signal)).rejects.toThrow("closing");
  });

  it("shows a card a crash left unanswered as ended, never as waiting", async () => {
    const before = opened();
    void before.channel.askPerson(card, new AbortController().signal);
    // Reading waits for every write asked for so far: the card is in the file.
    expect((await before.channel.thread()).at(-1)).toMatchObject({ kind: "card", ended: null });
    // No stop: the process died with the card waiting.
    expect((await opened().channel.thread()).at(-1)).toMatchObject({ kind: "card", ended: { kind: "closed" } });
  });

  it("never takes a typed yes for an approval: the card waits on (the conversation says to use the buttons: running.test.ts)", async () => {
    const { channel, events } = opened();
    const asked = channel.askPerson(card, new AbortController().signal);
    await channel.say("yes");
    expect(events.find((event) => event.entry.kind === "card")?.entry).toMatchObject({ ended: null });
    await channel.stop();
    expect(await asked).toBe("no");
  });

  it("refuses an answer that isn't one of a card's choices, never taking it as the person's no (step 1's review, finding 8)", async () => {
    const { channel, events } = opened();
    void channel.askPerson(card, new AbortController().signal);
    const shown = events.find((event) => event.entry.kind === "card")!.entry;
    expect(channel.answer(shown.id, "withdrawn" as never)).toBe(false);
    expect(events.at(-1)?.entry).toMatchObject({ id: shown.id, ended: null });
    await channel.stop();
  });

  it("says a message that came in while hubnx Agent was closing wasn't answered", async () => {
    const { channel, events } = opened(async () => "kept_for_restart");
    await channel.say("One more thing");
    expect(events.at(-1)?.entry).toMatchObject({ by: "surehand", text: expect.stringContaining("send it again") });
  });

  it("never shows a card asked while the thread is read as cut off by a close (step 1's review, finding 7)", async () => {
    for (let run = 0; run < 10; run++) {
      const { channel } = opened();
      await channel.tell(`Hello ${run}`);
      const reading = channel.thread();
      void channel.askPerson({ ...card, callId: `call-${run}` }, new AbortController().signal);
      expect((await reading).some((entry) => entry.kind === "card" && entry.card.callId === `call-${run}` && entry.ended?.kind === "closed")).toBe(false);
      await channel.stop();
    }
  });

  it("shows what was said on another channel, named", async () => {
    const { channel } = opened();
    await channel.show({ by: "person", text: "From my phone", via: "Telegram" });
    expect(await channel.thread()).toEqual([expect.objectContaining({ by: "person", text: "From my phone", via: "Telegram" })]);
  });

  it("skips a line a crash cut short, and keeps what's said after it", async () => {
    const { channel } = opened();
    await channel.tell("Whole");
    await appendFile(join(folder, "app", "thread.jsonl"), '{"kind":"message","id":"x","at":"2026-11-14T00:00:00Z","by":"surehand","te');
    const restarted = opened().channel;
    await restarted.start();
    await restarted.tell("After the restart");
    expect((await restarted.thread()).map((entry) => entry.kind === "message" && entry.text)).toEqual(["Whole", "After the restart"]);
  });
});
