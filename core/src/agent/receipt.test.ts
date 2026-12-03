// A turn's receipt (docs/decisions/v1-app.md › 8): built from the log, never the model's words; what only looked is
// left off; each other call is done, not done (and why), failed, or "may have run"; the cost said by who paid.
import { describe, expect, it } from "vitest";
import type { Usage } from "../models/index.ts";
import { receiptFor } from "../running/receipt.ts";
import type { SpendLedger } from "../safety/index.ts";
import type { SafeTool } from "./guard.ts";
import { receiptLines } from "./receipt.ts";
import type { LogEvent } from "./session-log.ts";

const usage: Usage = { inputTokens: 10, outputTokens: 10, cachedInputTokens: 0, cacheWriteInputTokens: 0, reportedCostUsd: null };
const tools: SafeTool[] = [
  { spec: { name: "read_file", description: "", inputSchema: { type: "object" } }, safety: { effect: "reads", describe: (input) => ({ summary: `Read ${(input as { what: string }).what}`, undoable: true }), onlyLooks: () => true }, run: async () => ({ output: "", outcome: "succeeded" }) },
  { spec: { name: "write_file", description: "", inputSchema: { type: "object" } }, safety: { effect: "reads", describe: (input) => ({ summary: `Write ${(input as { what: string }).what}`, object: (input as { what: string }).what, done: "Wrote", notDone: "Not written", undoable: true }) }, run: async () => ({ output: "", outcome: "succeeded" }) },
  { spec: { name: "send_email", description: "", inputSchema: { type: "object" } }, safety: { effect: "sends", describe: (input) => ({ summary: `Send an email to ${(input as { what: string }).what}`, object: `an email to ${(input as { what: string }).what}`, undoable: false }) }, run: async () => ({ output: "", outcome: "succeeded" }) },
];
const at = "2026-11-14T17:16:00Z";
const turn = (...calls: [string, string, string][]): LogEvent => ({
  type: "assistant_turn",
  at,
  text: "",
  toolCalls: calls.map(([id, name, what]) => ({ id, name, input: { what } })),
  heldBackCalls: [],
  replay: null,
  stopReason: "tool_calls",
  usage,
  cost: { kind: "priced", usd: 0.03, basis: "price_table" },
});
const result = (toolCallId: string, outcome: "succeeded" | "failed", output = "", ended?: "not_run" | "may_have_run"): LogEvent => ({ type: "tool_result", at, toolCallId, toolName: "x", output, outcome, ...(ended ? { ended } : {}) });
const approval = (toolCallId: string, answer: Extract<LogEvent, { type: "approval" }>["answer"], extra: Partial<Extract<LogEvent, { type: "approval" }>> = {}): LogEvent => ({ type: "approval", at, toolCallId, tool: "send_email", summary: `Send an e-mail (${toolCallId})`, cameAfter: null, answer, reason: null, ...extra });

describe("a turn's receipt", () => {
  it("leaves off what only looked, so a turn that only read has none", () => {
    expect(receiptLines([turn(["r1", "read_file", "notes.txt"]), result("r1", "succeeded", "the notes")], tools, "UTC")).toEqual([]);
  });

  it("lists each action from the log: done, not done and why, failed, may have run", () => {
    const lines = receiptLines(
      [
        turn(["w1", "write_file", "plan.txt"], ["s1", "send_email", "Ann"], ["s2", "send_email", "Bo"], ["s3", "send_email", "Cy"], ["w2", "write_file", "big.txt"], ["w3", "write_file", "log.txt"]),
        approval("s1", "yes_once"),
        approval("s2", "no"),
        approval("s3", "no_answer_in_time", { answerBy: "2026-11-14T17:29:00Z", asleepUntil: "2026-11-14T17:40:00Z" }),
        result("w1", "succeeded", "Wrote plan.txt"),
        result("s1", "succeeded", "sent"),
        result("s2", "failed", "Not run: the person said no", "not_run"),
        result("s3", "failed", "Not run: no answer came in time", "not_run"),
        result("w2", "failed", "The tool failed: the disk is full"),
        result("w3", "failed", "Stopped by the person before it finished.", "may_have_run"),
      ],
      tools,
      "America/Los_Angeles",
    );
    expect(lines.map((line) => [line.kind, line.what, line.when, line.why])).toEqual([
      ["done", "Wrote plan.txt", "9:16 AM", null],
      ["done", "Sent an email to Ann", "9:16 AM", null],
      ["not_done", "Not sent: an email to Bo", "9:16 AM", "you said no"],
      ["not_done", "Not sent: an email to Cy", "9:16 AM", "your computer was asleep until 9:40 AM"],
      ["failed", "Failed: big.txt", "9:16 AM", "the disk is full"],
      ["may_have_run", "May have partly happened: log.txt", "9:16 AM", "check before trying again"],
    ]);
  });

  it("names the cost by who paid", async () => {
    const reply = { receipt: [{ kind: "done" as const, what: "Wrote plan.txt", when: "9:16 AM", why: null }], cost: { usd: 0.034, unpriced: false } };
    const ledger = { spentInMonth: async () => 4.1 } as unknown as SpendLedger;
    const spending = (route: "openai" | "ollama" | "chatgpt") => ({ route, capUsd: 20, ledger, now: new Date(at) });
    const turnEnded = reply as unknown as Parameters<typeof receiptFor>[0];
    expect((await receiptFor(turnEnded, spending("openai")))?.cost).toBe("$0.03 · $4.10 of your $20 this month");
    expect((await receiptFor(turnEnded, spending("ollama")))?.cost).toBe("Ran on this computer · $0");
    expect((await receiptFor(turnEnded, spending("chatgpt")))?.cost).toBe("Used your ChatGPT plan · $0 extra");
    expect(await receiptFor({ ...turnEnded, receipt: [] }, spending("openai"))).toBeNull();
  });

  it("leaves off the AI's own slips once it got the request right, and says one it never did in plain words (step 3's review)", () => {
    const slip = (id: string): LogEvent => ({ type: "approval", at, toolCallId: id, tool: "send_email", summary: "Use the tool send_email", cameAfter: null, answer: "refused", reason: "The action's kind is “tell”", invalidRequest: true });
    const righted = receiptLines([turn(["s1", "send_email", "Ann"]), slip("s1"), result("s1", "failed", "Not run: The action's kind is “tell”", "not_run"), turn(["s2", "send_email", "Ann"]), result("s2", "succeeded")], tools, "UTC");
    expect(righted.map((line) => `${line.kind}: ${line.what}`)).toEqual(["done: Sent an email to Ann"]);
    const never = receiptLines([turn(["s1", "send_email", "Ann"]), slip("s1"), result("s1", "failed", "Not run: …", "not_run"), turn(["s2", "send_email", "Ann"]), slip("s2"), result("s2", "failed", "Not run: …", "not_run")], tools, "UTC");
    expect(never.map((line) => `${line.kind}: ${line.what} · ${line.why}`)).toEqual(["failed: Couldn't send it · null"]);
  });
});

