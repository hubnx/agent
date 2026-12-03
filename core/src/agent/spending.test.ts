// Spending in the person's conversation (docs/decisions/v1-screens.md › Step 3): at the month's cap the person may let
// the task under way finish, up to $1 more, once a task, lapsing when it ends; their answer is in the log; and a card
// says what the AI's next step could cost when that's a large share of what's left.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ModelError, type ModelEvent, type ModelProvider, type ModelRequest, type Usage } from "../models/index.ts";
import { cappedProvider, fileGrantStore, fileSpendLedger, taskAllowance, type SpendLedger } from "../safety/index.ts";
import type { AskedCard, SafeTool } from "./guard.ts";
import { openSession, type CapAnswer } from "./session.ts";
import { readLog, sessionLogPath } from "./session-log.ts";

let folder: string;
let ledger: SpendLedger;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "surehand-spending-"));
  ledger = fileSpendLedger(folder);
});
afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

const now = () => new Date("2026-11-17T10:00:00.000Z");
const usage: Usage = { inputTokens: 1_000, outputTokens: 100, cachedInputTokens: 0, cacheWriteInputTokens: 0, reportedCostUsd: null };
// Claude Haiku 5.5's worst case for 16,000 output tokens is about $0.008 (prices.ts).
const request: ModelRequest = { model: "claude-haiku-5-5", system: "s", messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }], tools: [], maxOutputTokens: 16_000 };
const replying: ModelProvider = {
  displayName: "Scripted",
  async *stream() {
    yield { type: "text", delta: "Done." };
    yield { type: "done", stopReason: "finished", usage };
  },
};

async function drain(provider: ModelProvider, req = request): Promise<ModelEvent[]> {
  const seen: ModelEvent[] = [];
  for await (const event of provider.stream(req)) seen.push(event);
  return seen;
}

describe("the task allowance at the cap", () => {
  it("lets the task go on up to $1 past what was spent, says when that's used up, and holds the cap again once it lapses", async () => {
    const allowance = taskAllowance(() => "2026-11");
    const provider = cappedProvider(replying, { route: "anthropic", capUsd: 0.005, ledger, now, allowance });
    await expect(drain(provider)).rejects.toMatchObject({ kind: "spending_cap", spendingLimit: "overall" });
    allowance.grant(0.005, await ledger.spentInMonth(now()));
    await drain(provider);
    // A worst case past the $1 allowed: said as the task's allowance, never asked about again.
    await expect(drain(provider, { ...request, maxOutputTokens: 3_000_000 })).rejects.toMatchObject({ kind: "spending_cap", spendingLimit: "task_allowance", message: expect.stringContaining("past the $1 more you allowed for this task over your monthly cap of $0.01") });
    allowance.lapse();
    await expect(drain(provider)).rejects.toMatchObject({ kind: "spending_cap", spendingLimit: "overall" });
  });
});

describe("the task allowance after step 3's review (core 1 and 16)", () => {
  it("gives $1 past the cap even with money left below it, says when $1 couldn't cover a step, and ends with the month", () => {
    let month = "2026-11";
    const allowance = taskAllowance(() => month);
    // $18 of $20 spent, a step that could cost $2.50: $1 more gives $21, enough.
    expect(allowance.wouldCover(20, 18, 2.5)).toBe(true);
    allowance.grant(20, 18);
    expect(allowance.capFor(20)).toBe(21);
    // A step that alone could cost $1.50 at $19.95 spent can't fit in $1 more: no card offered for it.
    expect(allowance.wouldCover(20, 19.95, 1.5)).toBe(false);
    // The month turns: the allowance was this month's.
    month = "2026-12";
    expect(allowance.allowed()).toBe(false);
    expect(allowance.capFor(20)).toBe(20);
  });

  it("asks nothing and logs nothing when the cap's card isn't offered or the turn is stopped (core 1 and 8)", async () => {
    const allowance = taskAllowance(() => "2026-11");
    const conversation = openSession({
      dataFolder: folder,
      sessionKey: "main-1",
      route: "anthropic",
      model: "claude-haiku-5-5",
      provider: cappedProvider(replying, { route: "anthropic", capUsd: 0.005, ledger, now, allowance }),
      buildSystemPrompt: async () => "You are hubnx Agent.",
      tools: [],
      askPerson: async () => "no",
      grants: fileGrantStore(join(folder, "grants.json")),
      timeZone: "UTC",
      memory: "not_loaded",
      onCapReached: async () => null,
      now,
    });
    const reply = await conversation.send([{ type: "text", text: "Hi" }]);
    expect(reply).toMatchObject({ kind: "turn_ended", outcome: { ended: "failed", error: { kind: "spending_cap" } } });
    const { events } = await readLog(sessionLogPath(folder, "main-1"));
    expect(events.some((event) => event.type === "approval")).toBe(false);
  });
});

describe("the person's conversation at the cap", () => {
  const session = (onCapReached: (refusal: ModelError, signal: AbortSignal) => Promise<CapAnswer>, allowance = taskAllowance(() => "2026-11"), extra: { tools?: SafeTool[]; provider?: ModelProvider; askPerson?: (card: AskedCard) => Promise<"yes_once" | "no">; spendingNote?: () => Promise<string | null> } = {}) =>
    openSession({
      dataFolder: folder,
      sessionKey: "main-1",
      route: "anthropic",
      model: "claude-haiku-5-5",
      provider: cappedProvider(extra.provider ?? replying, { route: "anthropic", capUsd: 0.005, ledger, now, allowance }),
      buildSystemPrompt: async () => "You are hubnx Agent.",
      tools: extra.tools ?? [],
      askPerson: async (card) => (extra.askPerson ? extra.askPerson(card) : "no"),
      grants: fileGrantStore(join(folder, "grants.json")),
      timeZone: "UTC",
      memory: "not_loaded",
      onCapReached,
      ...(extra.spendingNote ? { spendingNote: extra.spendingNote } : {}),
      now,
    });

  it("asks once; on yes the refused call is made again and the task finishes, the answer is logged, and the allowance lapses with the turn", async () => {
    const allowance = taskAllowance(() => "2026-11");
    let asked = 0;
    const conversation = session(async () => {
      asked++;
      allowance.grant(0.005, await ledger.spentInMonth(now()));
      return { callId: "cap-1", summary: "Your monthly cap of $0.01 is reached", answer: "yes_once", lapse: () => allowance.lapse() };
    }, allowance);
    const reply = await conversation.send([{ type: "text", text: "Email Ann" }]);
    expect(reply).toMatchObject({ kind: "turn_ended", outcome: { ended: "replied", text: "Done." } });
    expect(asked).toBe(1);
    expect(allowance.allowed()).toBe(false);
    const { events } = await readLog(sessionLogPath(folder, "main-1"));
    expect(events).toContainEqual(expect.objectContaining({ type: "approval", toolCallId: "cap-1", tool: "spending_cap", answer: "yes_once" }));
  });

  it("stops at the cap on no, as before, and doesn't ask twice in a turn", async () => {
    let asked = 0;
    const conversation = session(async () => {
      asked++;
      return { callId: "cap-1", summary: "Your monthly cap of $0.01 is reached", answer: "no", lapse: null };
    });
    const reply = await conversation.send([{ type: "text", text: "Email Ann" }]);
    expect(reply).toMatchObject({ kind: "turn_ended", outcome: { ended: "failed", error: { kind: "spending_cap" } } });
    expect(asked).toBe(1);
  });

  it("puts what the next step could cost on a card, when the running hubnx Agent says it's worth saying", async () => {
    const send: SafeTool = { spec: { name: "send_email", description: "", inputSchema: { type: "object" } }, safety: { effect: "sends", describe: () => ({ summary: "Send an email to ann@example.com", recipient: "ann@example.com", undoable: false }) }, run: async () => ({ output: "sent", outcome: "succeeded" }) };
    let round = 0;
    const calling: ModelProvider = {
      displayName: "Scripted",
      async *stream() {
        round++;
        if (round === 1) yield { type: "tool_call", call: { id: "c1", name: "send_email", input: {} } };
        else yield { type: "text", delta: "Sent." };
        yield { type: "done", stopReason: round === 1 ? "tool_calls" : "finished", usage };
      },
    };
    const cards: AskedCard[] = [];
    const allowance = taskAllowance(() => "2026-11");
    allowance.grant(0, 0);
    const conversation = session(async () => ({ callId: "cap-1", summary: "", answer: "no", lapse: null }), allowance, {
      tools: [send],
      provider: calling,
      askPerson: async (card) => (cards.push(card), "yes_once"),
      spendingNote: async () => "The AI's next step could cost up to 40¢, of the $1.00 left this month",
    });
    await conversation.send([{ type: "text", text: "Email Ann" }]);
    expect(cards[0]?.facts).toContain("The AI's next step could cost up to 40¢, of the $1.00 left this month");
  });
});
