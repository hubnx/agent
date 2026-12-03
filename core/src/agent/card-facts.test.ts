// The card's facts and its deadline (docs/decisions/v1-screens.md › Step 1): where the step came from (the person's own
// words, or the schedule), the deadline as a clock time, and a deadline that holds by the clock, so a computer that
// slept through it ends the card as no, never runs a stale yes.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fileGrantStore, type GrantStore } from "../safety/grants.ts";
import { guardTurn, type AskedCard, type SafeTool } from "./guard.ts";
import type { LogEvent } from "./session-log.ts";
import { stampedWith } from "./stamp.ts";

let folder: string;
let grants: GrantStore;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "surehand-card-facts-"));
  grants = fileGrantStore(join(folder, "grants.json"));
});
afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

const sendEmail: SafeTool = {
  spec: { name: "send_email", description: "Sends an e-mail", inputSchema: { type: "object" } },
  safety: { effect: "sends", describe: (input) => ({ summary: `Send an e-mail to ${(input as { to: string }).to}`, content: "Hi", recipient: (input as { to: string }).to, undoable: false }) },
  run: async () => ({ output: "sent", outcome: "succeeded" }),
};
const toAnn = { id: "call-7", name: "send_email", input: { to: "ann@example.com" } };
const signal = new AbortController().signal;
const asked = new Date("2026-11-14T17:14:00Z");
const message: LogEvent = { type: "user_message", at: asked.toISOString(), content: stampedWith([{ type: "text", text: "Email Ann that lunch is at one" }], asked, "America/Los_Angeles") };

describe("a card's facts", () => {
  it("quotes the person's own words and time, gives its deadline as a time, and names its call", async () => {
    const cards: AskedCard[] = [];
    const now = () => new Date("2026-11-14T17:15:00Z");
    const { approve } = guardTurn({ carriedOver: null, record: async () => undefined, tools: [sendEmail], events: [message], grants, timeZone: "America/Los_Angeles", now, askPerson: async (card) => (cards.push(card), "no") });
    await approve(toAnn, sendEmail, signal);
    expect(cards[0]).toMatchObject({ callId: "call-7", answerBy: "2026-11-14T17:30:00.000Z", timeZone: "America/Los_Angeles", source: { kind: "person", at: asked.toISOString(), words: "Email Ann that lunch is at one" }, done: "Sent", notDone: "Not sent" });
  });

  it("names the schedule on a scheduled run's card, and nothing after outside content (its warning line says what was read)", async () => {
    const cards: AskedCard[] = [];
    const schedule = guardTurn({ carriedOver: null, record: async () => undefined, tools: [sendEmail], events: [message], grants, origin: { kind: "schedule", name: "Weekly lunch" }, askPerson: async (card) => (cards.push(card), "no") });
    await schedule.approve(toAnn, sendEmail, signal);
    expect(cards[0]?.source).toEqual({ kind: "schedule", name: "Weekly lunch" });

    const read: LogEvent = { type: "outside_content_read", at: asked.toISOString(), tool: "read_mail", source: "an e-mail from stranger@example.net" };
    const after = guardTurn({ carriedOver: null, record: async () => undefined, tools: [sendEmail], events: [message, read], grants, askPerson: async (card) => (cards.push(card), "no") });
    await after.approve(toAnn, sendEmail, signal);
    expect(cards[1]).toMatchObject({ source: null, cameAfter: "an e-mail from stranger@example.net", offerAlways: null });
  });
});

describe("a card's deadline", () => {
  it("ends as no when the computer slept through it, says when it woke, and never takes the yes given after", async () => {
    const recorded: LogEvent[] = [];
    let jump = 0;
    const now = () => new Date(Date.now() + jump);
    let pressYes = () => undefined as void;
    const { approve } = guardTurn({
      carriedOver: null,
      record: async (event) => void recorded.push(event),
      tools: [sendEmail],
      events: [message],
      grants,
      answerTimeoutMs: 2_000,
      now,
      askPerson: () => new Promise((resolve) => (pressYes = () => resolve("yes_once"))),
    });
    const decision = approve(toAnn, sendEmail, signal);
    // The computer sleeps for a minute: the clock jumps past the deadline, and the person presses yes on waking.
    await new Promise((resolve) => setTimeout(resolve, 100));
    jump = 60_000;
    pressYes();
    expect(await decision).toEqual({ decision: "declined", reason: "no answer came in time: the computer was asleep past the deadline" });
    expect(recorded.at(-1)).toMatchObject({ type: "approval", answer: "no_answer_in_time", answerBy: expect.any(String), asleepUntil: expect.any(String) });
  });

  it("ends as no answer by its time when nobody answered, the computer awake", async () => {
    const recorded: LogEvent[] = [];
    const { approve } = guardTurn({ carriedOver: null, record: async (event) => void recorded.push(event), tools: [sendEmail], events: [message], grants, answerTimeoutMs: 40, askPerson: () => new Promise(() => undefined) });
    expect(await approve(toAnn, sendEmail, signal)).toEqual({ decision: "declined", reason: "no answer came in time" });
    const approval = recorded.at(-1);
    expect(approval).toMatchObject({ type: "approval", answer: "no_answer_in_time", answerBy: expect.any(String) });
    expect(approval && "asleepUntil" in approval).toBe(false);
  });

  it("still fails loudly when the channel couldn't show the card", async () => {
    const { approve } = guardTurn({ carriedOver: null, record: async () => undefined, tools: [sendEmail], events: [message], grants, askPerson: async () => Promise.reject(new Error("Telegram isn't paired")) });
    await expect(approve(toAnn, sendEmail, signal)).rejects.toThrow("Telegram isn't paired");
  });
});
