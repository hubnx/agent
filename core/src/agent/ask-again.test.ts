// "Ask me again" on a card that got no answer (docs/decisions/v1-screens.md › Step 1): the very call the card showed,
// frozen, asked again with a fresh card and a fresh deadline, run on a yes, and the model told in hubnx Agent's words;
// never asked once more after it was answered, since that could do it twice.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ModelEvent, ModelProvider, Usage } from "../models/index.ts";
import { fileGrantStore } from "../safety/grants.ts";
import type { AskedCard, PersonAnswer, SafeTool } from "./guard.ts";
import { readLog, sessionLogPath } from "./session-log.ts";
import { openSession } from "./session.ts";

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "surehand-ask-again-"));
  sent.length = 0;
});
afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

const usage: Usage = { inputTokens: 10, outputTokens: 10, cachedInputTokens: 0, cacheWriteInputTokens: 0, reportedCostUsd: null };
/** A model that asks to send the e-mail, then says nobody answered; each test gets its own. */
function scripted(): ModelProvider {
  const script: ModelEvent[][] = [
    [{ type: "tool_call", call: { id: "c1", name: "send_email", input: { to: "ann@example.com", body: "Lunch at one?" } } }, { type: "done", stopReason: "tool_calls", usage }],
    [{ type: "text", delta: "Nobody answered, so I didn't send it." }, { type: "done", stopReason: "finished", usage }],
  ];
  return {
    displayName: "Scripted",
    async *stream() {
      for (const event of script.shift() ?? [{ type: "text", delta: "ok" }, { type: "done", stopReason: "finished", usage }]) yield event as ModelEvent;
    },
  };
}
const sent: unknown[] = [];
const sendEmail: SafeTool = {
  spec: { name: "send_email", description: "Sends an e-mail", inputSchema: { type: "object" } },
  safety: { effect: "sends", describe: (input) => ({ summary: `Send an e-mail to ${(input as { to: string }).to}`, content: (input as { body: string }).body, recipient: (input as { to: string }).to, undoable: false }) },
  run: async (input) => (sent.push(input), { output: "Sent.", outcome: "succeeded" }),
};

describe("asking again about a card that got no answer", () => {
  it("asks the same call afresh, runs it on a yes, tells the model, and won't ask once more", async () => {
    const cards: AskedCard[] = [];
    let answer: (card: AskedCard) => Promise<PersonAnswer> = () => new Promise(() => undefined);
    const session = openSession({ dataFolder: folder, sessionKey: "main", provider: scripted(), route: "ollama", model: "m", buildSystemPrompt: async () => "You are hubnx Agent.", tools: [sendEmail], askPerson: (card) => (cards.push(card), answer(card)), grants: fileGrantStore(join(folder, "grants.json")), timeZone: "UTC", memory: "not_loaded", answerTimeoutMs: 50 });
    await session.send([{ type: "text", text: "Email Ann about lunch" }]);
    expect(sent).toEqual([]);

    answer = async () => "yes_once";
    const asked = await session.askAgain("c1");
    expect(asked).toMatchObject({ kind: "asked", callId: "c1~1", result: { outcome: "succeeded" } });
    expect(cards.map((card) => card.callId)).toEqual(["c1", "c1~1"]);
    expect(Date.parse(cards[1]!.answerBy)).toBeGreaterThan(Date.parse(cards[0]!.answerBy));
    expect(cards[1]).toMatchObject({ content: "Lunch at one?", recipient: "ann@example.com" });
    expect(sent).toEqual([{ to: "ann@example.com", body: "Lunch at one?" }]);
    const { events } = await readLog(sessionLogPath(folder, "main"));
    const note = events.findLast((event) => event.type === "user_message");
    expect(JSON.stringify(note)).toContain("asked to be asked again about “Send an e-mail to ann@example.com”");
    expect(JSON.stringify(note)).toContain("They said yes, and it was done: Sent.");

    expect(await session.askAgain("c1")).toEqual({ kind: "already_answered" });
    expect(await session.askAgain("c1~1")).toEqual({ kind: "already_answered" });
    expect(await session.askAgain("nothing-like-it")).toEqual({ kind: "not_found" });
    expect(sent).toHaveLength(1);
  });

  it("runs what the person chose on the second card, as on a first: their edited text, or a draft (step 5's review, S1)", async () => {
    const editable: SafeTool = { ...sendEmail, safety: { ...sendEmail.safety, editable: "body", draftInput: (input) => ({ ...(input as object), draft: true }) } };
    const ask = async (sessionKey: string, chosen: PersonAnswer) => {
      let answer: () => Promise<PersonAnswer> = () => new Promise(() => undefined);
      const session = openSession({ dataFolder: folder, sessionKey, provider: scripted(), route: "ollama", model: "m", buildSystemPrompt: async () => "You are hubnx Agent.", tools: [editable], askPerson: () => answer(), grants: fileGrantStore(join(folder, "grants.json")), timeZone: "UTC", memory: "not_loaded", answerTimeoutMs: 50 });
      await session.send([{ type: "text", text: "Email Ann about lunch" }]);
      answer = async () => chosen;
      return session.askAgain("c1");
    };
    expect(await ask("edited", { kind: "yes_edited", content: "Lunch at two?" })).toMatchObject({ kind: "asked", result: { outcome: "succeeded" } });
    expect(await ask("draft", "draft")).toMatchObject({ kind: "asked", result: { outcome: "succeeded" } });
    expect(sent).toEqual([{ to: "ann@example.com", body: "Lunch at two?" }, { to: "ann@example.com", body: "Lunch at one?", draft: true }]);
  });

  it("asks once more after a second ask also went unanswered, and waits while a turn runs", async () => {
    const cards: AskedCard[] = [];
    const session = openSession({ dataFolder: folder, sessionKey: "main", provider: scripted(), route: "ollama", model: "m", buildSystemPrompt: async () => "You are hubnx Agent.", tools: [sendEmail], askPerson: (card) => (cards.push(card), new Promise(() => undefined)), grants: fileGrantStore(join(folder, "grants.json")), timeZone: "UTC", memory: "not_loaded", answerTimeoutMs: 50 });
    const turn = session.send([{ type: "text", text: "Email Ann about lunch" }]);
    expect(await session.askAgain("c1")).toEqual({ kind: "busy" });
    await turn;
    expect(await session.askAgain("c1")).toMatchObject({ kind: "asked", callId: "c1~1", result: { ended: "not_run" } });
    expect(await session.askAgain("c1~1")).toMatchObject({ kind: "asked", callId: "c1~2" });
    expect(sent).toEqual([]);
  });
});
