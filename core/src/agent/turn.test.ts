import { describe, expect, it } from "vitest";
import { ModelError, type ModelEvent, type ModelProvider, type ModelRequest, type ToolCall, type Usage } from "../models/index.ts";
import { currentSeries, type LogEvent, type Series } from "./session-log.ts";
import { runTurn, type AgentTool, type ApprovalDecision, type TurnSettings } from "./turn.ts";

const usage: Usage = { inputTokens: 100, outputTokens: 10, cachedInputTokens: 0, cacheWriteInputTokens: 0, reportedCostUsd: null };
const done = (stopReason: Extract<ModelEvent, { type: "done" }>["stopReason"]): ModelEvent => ({ type: "done", stopReason, usage });
const call = (id: string, name = "lookup", input: unknown = { q: id }): ModelEvent => ({ type: "tool_call", call: { id, name, input } });

/** A stand-in model: each call plays the next script, or throws it if it's an error. */
function scriptedModel(...script: (ModelEvent[] | ModelError)[]) {
  const requests: Omit<ModelRequest, "signal">[] = [];
  const provider: ModelProvider = {
    displayName: "Scripted",
    async *stream(request) {
      const { signal: _signal, ...copyable } = request;
      requests.push(structuredClone(copyable));
      const next = script.shift();
      if (!next) throw new Error("the script ran out");
      if (next instanceof ModelError) throw next;
      for (const event of next) yield event;
    },
  };
  return { provider, requests };
}

const series: Series = currentSeries([
  { type: "series_started", at: "2026-11-13T09:00:00.000Z", route: "anthropic", model: "claude-opus-5-5", systemPrompt: "You are hubnx Agent.", tools: [{ name: "lookup", description: "Looks up", inputSchema: { type: "object" } }], summary: null, quotes: [], outsideContentRead: null, memoryVersions: null },
])!;

function tool(name: string, run: AgentTool["run"], options: { runsAlone?: boolean } = {}): AgentTool {
  return { spec: { name }, run, ...options };
}

function settings(provider: ModelProvider, overrides: Partial<TurnSettings> = {}) {
  const log: LogEvent[] = [];
  const base: TurnSettings = {
    provider,
    series,
    tools: [tool("lookup", async (input) => ({ output: `found ${JSON.stringify(input)}`, outcome: "succeeded" }))],
    approve: async () => ({ decision: "allowed" }),
    record: async (event) => void log.push(event),
    takeSteering: () => [],
    signal: new AbortController().signal,
    now: () => new Date("2026-11-13T10:00:00.000Z"),
    sleep: async () => undefined,
    ...overrides,
  };
  return { settings: base, log };
}

const ask = [{ type: "text" as const, text: "Find it" }];

describe("runTurn", () => {
  it("saves the person's message first, then the reply, with its cost", async () => {
    const { provider } = scriptedModel([{ type: "text", delta: "Hello" }, done("finished")]);
    const { settings: turn, log } = settings(provider);
    const shown: string[] = [];
    expect(await runTurn({ ...turn, onText: (delta) => shown.push(delta) }, ask)).toEqual({ ended: "replied", text: "Hello" });
    expect(log.map((event) => event.type)).toEqual(["user_message", "assistant_turn"]);
    expect(log[1]).toMatchObject({ cost: { kind: "priced" } });
    expect(shown).toEqual(["Hello"]);
  });

  it("runs an approved tool, records its result, and gives it to the next model call", async () => {
    const { provider, requests } = scriptedModel([call("c1"), done("tool_calls")], [{ type: "text", delta: "It's there" }, done("finished")]);
    const { settings: turn, log } = settings(provider);
    expect(await runTurn(turn, ask)).toMatchObject({ ended: "replied", text: "It's there" });
    expect(log.map((event) => event.type)).toEqual(["user_message", "assistant_turn", "tool_result", "assistant_turn"]);
    expect(requests[1]!.messages.at(-1)).toEqual({ role: "tool", toolCallId: "c1", toolName: "lookup", output: 'found {"q":"c1"}', outcome: "succeeded" });
  });

  it("sends the series' fixed prompt and tools on every call, whatever the tools look like now", async () => {
    const { provider, requests } = scriptedModel([call("c1"), done("tool_calls")], [done("finished")]);
    await runTurn(settings(provider).settings, ask);
    for (const request of requests) {
      expect(request.system).toBe("You are hubnx Agent.");
      expect(request.tools).toEqual(series.start.tools);
    }
  });

  it("never runs a call the person declined, and tells the model why", async () => {
    let ran = false;
    const { provider } = scriptedModel([call("c1"), done("tool_calls")], [done("finished")]);
    const { settings: turn, log } = settings(provider, {
      tools: [tool("lookup", async () => ((ran = true), { output: "", outcome: "succeeded" }))],
      approve: async (): Promise<ApprovalDecision> => ({ decision: "declined", reason: "not now" }),
    });
    await runTurn(turn, ask);
    expect(ran).toBe(false);
    expect(log[2]).toMatchObject({ type: "tool_result", outcome: "failed", output: "Not run: not now" });
  });

  it("never runs a second call with an id an earlier one in the step has, so one yes can't run both (step 5's review, S17)", async () => {
    const ran: unknown[] = [];
    const { provider } = scriptedModel([call("c1", "lookup", { q: "first" }), call("c1", "lookup", { q: "second" }), done("tool_calls")], [done("finished")]);
    const { settings: turn, log } = settings(provider, {
      tools: [tool("lookup", async (input) => (ran.push(input), { output: "ok", outcome: "succeeded" }))],
      approveRound: async (calls) => new Map(calls.map((each) => [each.id, { decision: "allowed" } as ApprovalDecision])),
    });
    await runTurn(turn, ask);
    expect(ran).toEqual([{ q: "first" }]);
    expect(log.filter((event) => event.type === "tool_result").map((event) => (event as { output: string }).output)).toEqual(["ok", "Not run: another call in this step had the same id, so the two couldn't be told apart. Ask again with this call alone."]);
  });

  it("answers a held-back call with a failed result and never runs it", async () => {
    let ran = false;
    const { provider } = scriptedModel([{ type: "bad_tool_call", id: "b1", name: "lookup", rawInput: "{q:", problem: "The tool call's input wasn't valid JSON" }, done("tool_calls")], [done("finished")]);
    const { settings: turn, log } = settings(provider, { tools: [tool("lookup", async () => ((ran = true), { output: "", outcome: "succeeded" }))] });
    await runTurn(turn, ask);
    expect(ran).toBe(false);
    expect(log[1]).toMatchObject({ type: "assistant_turn", heldBackCalls: [{ id: "b1" }] });
    expect(log[2]).toMatchObject({ type: "tool_result", toolCallId: "b1", outcome: "failed" });
  });

  it("ends a reply cut off at its limit after answering its held-back calls", async () => {
    const { provider } = scriptedModel([{ type: "bad_tool_call", id: "b1", name: "lookup", rawInput: '{"q":"x"}', problem: "cut off" }, done("max_tokens")]);
    const { settings: turn, log } = settings(provider);
    expect(await runTurn(turn, ask)).toMatchObject({ ended: "cut_off" });
    expect(log.at(-1)).toMatchObject({ type: "tool_result", toolCallId: "b1" });
  });

  it("runs calls together and records their results in the order asked, however they finish", async () => {
    const finished: string[] = [];
    const slowFirst = tool("lookup", async (input) => {
      const { q } = input as { q: string };
      await new Promise((resolve) => setTimeout(resolve, q === "c1" ? 30 : 1));
      finished.push(q);
      return { output: q, outcome: "succeeded" };
    });
    const { provider } = scriptedModel([call("c1"), call("c2"), done("tool_calls")], [done("finished")]);
    const { settings: turn, log } = settings(provider, { tools: [slowFirst] });
    await runTurn(turn, ask);
    expect(finished).toEqual(["c2", "c1"]);
    expect(log.filter((event) => event.type === "tool_result").map((event) => (event as { toolCallId: string }).toolCallId)).toEqual(["c1", "c2"]);
  });

  it("runs a batch one call at a time when a tool in it must run alone", async () => {
    let running = 0;
    let most = 0;
    const counted = (name: string, runsAlone: boolean) =>
      tool(name, async () => {
        most = Math.max(most, ++running);
        await new Promise((resolve) => setTimeout(resolve, 5));
        running--;
        return { output: "ok", outcome: "succeeded" };
      }, { runsAlone });
    const { provider } = scriptedModel([call("c1", "lookup"), call("c2", "write"), done("tool_calls")], [done("finished")]);
    await runTurn(settings(provider, { tools: [counted("lookup", false), counted("write", true)] }).settings, ask);
    expect(most).toBe(1);
  });

  it("stops at the round cap and records that it did", async () => {
    const rounds = Array.from({ length: 3 }, (_, index) => [call(`c${index}`), done("tool_calls")]);
    const { provider } = scriptedModel(...rounds);
    const { settings: turn, log } = settings(provider, { maxRounds: 3 });
    expect(await runTurn(turn, ask)).toMatchObject({ ended: "round_cap" });
    expect(log.at(-1)).toMatchObject({ type: "turn_interrupted", reason: "round_cap" });
  });

  it("is stopped even by a tool that ignores the stop and never returns (the tools review: a stalled page)", async () => {
    const stop = new AbortController();
    const hanging = tool("lookup", () => new Promise(() => undefined));
    const { provider } = scriptedModel([call("c1"), done("tool_calls")]);
    const { settings: turn, log } = settings(provider, { tools: [hanging], signal: stop.signal });
    const running = runTurn(turn, ask);
    setTimeout(() => stop.abort(), 5);
    expect(await running).toMatchObject({ ended: "stopped" });
    expect(log.at(-1)).toMatchObject({ type: "turn_interrupted", reason: "stopped" });
  });

  it("when stopped mid-tool, records the call as half-done and the turn as stopped", async () => {
    const stop = new AbortController();
    const waiting = tool("lookup", (_input, signal) => new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")))));
    const { provider } = scriptedModel([call("c1"), done("tool_calls")]);
    const { settings: turn, log } = settings(provider, { tools: [waiting], signal: stop.signal });
    const running = runTurn(turn, ask);
    setTimeout(() => stop.abort(), 5);
    expect(await running).toMatchObject({ ended: "stopped" });
    expect(log.at(-2)).toMatchObject({ type: "tool_result", outcome: "failed", output: expect.stringContaining("half-done") });
    expect(log.at(-1)).toMatchObject({ type: "turn_interrupted", reason: "stopped" });
  });

  it("retries an overloaded model, logging the failed call's usage for the cap", async () => {
    const overloaded = new ModelError({ kind: "overloaded", provider: "Scripted", message: "busy", usage });
    const { provider } = scriptedModel(overloaded, [{ type: "text", delta: "ok" }, done("finished")]);
    const retries: number[] = [];
    const { settings: turn, log } = settings(provider, { onRetry: (attempt) => retries.push(attempt) });
    expect(await runTurn(turn, ask)).toMatchObject({ ended: "replied" });
    expect(retries).toEqual([1]);
    expect(log[1]).toMatchObject({ type: "model_call_failed", kind: "overloaded", usage, cost: { kind: "priced" } });
  });

  it("never retries a ChatGPT plan's used-up allowance: it comes back in hours, not seconds (0.1.1)", async () => {
    const { provider, requests } = scriptedModel(new ModelError({ kind: "plan_limit", provider: "Scripted", message: "subscription_sharing_usage_limit_exceeded" }), [{ type: "text", delta: "never asked" }, done("finished")]);
    const { settings: turn } = settings(provider);
    expect(await runTurn(turn, ask)).toMatchObject({ ended: "failed", error: { kind: "plan_limit" } });
    expect(requests).toHaveLength(1);
  });

  it("never retries an account out of credit", async () => {
    const { provider } = scriptedModel(new ModelError({ kind: "billing", provider: "Scripted", message: "no credit" }));
    const { settings: turn, log } = settings(provider);
    expect(await runTurn(turn, ask)).toMatchObject({ ended: "failed", error: { kind: "billing" } });
    expect(log.map((event) => event.type)).toEqual(["user_message", "model_call_failed", "turn_interrupted"]);
  });

  it("takes a message the person sent mid-turn before the next model call", async () => {
    const { provider, requests } = scriptedModel([call("c1"), done("tool_calls")], [done("finished")]);
    const queued = [[{ type: "text" as const, text: "Also check Rome" }]];
    await runTurn(settings(provider, { takeSteering: () => queued.splice(0) }).settings, ask);
    expect(requests[1]!.messages.at(-1)).toEqual({ role: "user", content: [{ type: "text", text: "Also check Rome" }] });
  });

  it("runs a tool only on an explicit yes: a malformed or missing answer is a no", async () => {
    for (const answer of [{ decision: "denied" }, {}, undefined]) {
      let ran = false;
      const { provider } = scriptedModel([call("c1"), done("tool_calls")], [done("finished")]);
      const { settings: turn, log } = settings(provider, {
        tools: [tool("lookup", async () => ((ran = true), { output: "", outcome: "succeeded" }))],
        approve: async () => answer as unknown as ApprovalDecision,
      });
      await runTurn(turn, ask);
      expect(ran).toBe(false);
      expect(log[2]).toMatchObject({ type: "tool_result", outcome: "failed" });
    }
  });

  it("answers every call when asking for approval fails, and still runs the ones approved", async () => {
    const ran: string[] = [];
    const { provider } = scriptedModel([call("c1"), call("c2"), done("tool_calls")], [{ type: "text", delta: "Done" }, done("finished")]);
    const { settings: turn, log } = settings(provider, {
      tools: [tool("lookup", async (input) => (ran.push((input as { q: string }).q), { output: "ok", outcome: "succeeded" }))],
      approve: async (pending) => {
        if (pending.id === "c1") throw new Error("the approval channel closed");
        return { decision: "allowed" };
      },
    });
    expect(await runTurn(turn, ask)).toMatchObject({ ended: "replied" });
    expect(ran).toEqual(["c2"]);
    expect(log.filter((event) => event.type === "tool_result").map((event) => [(event as { toolCallId: string }).toolCallId, (event as { outcome: string }).outcome])).toEqual([["c1", "failed"], ["c2", "succeeded"]]);
  });

  it("ends a pending approval when the person presses stop, without running the tool", async () => {
    const stop = new AbortController();
    let ran = false;
    const { provider } = scriptedModel([call("c1"), done("tool_calls")]);
    const { settings: turn, log } = settings(provider, {
      tools: [tool("lookup", async () => ((ran = true), { output: "", outcome: "succeeded" }))],
      approve: () => new Promise(() => undefined), // nobody answers
      signal: stop.signal,
    });
    const running = runTurn(turn, ask);
    setTimeout(() => stop.abort(), 5);
    expect(await running).toMatchObject({ ended: "stopped" });
    expect(ran).toBe(false);
    expect(log.at(-2)).toMatchObject({ type: "tool_result", toolCallId: "c1", outcome: "failed" });
  });

  it("records results in the order the model asked, held-back calls included", async () => {
    const { provider } = scriptedModel([call("c1"), { type: "bad_tool_call", id: "b2", name: "lookup", rawInput: "{", problem: "bad" }, call("c3"), done("tool_calls")], [done("finished")]);
    const { settings: turn, log } = settings(provider);
    await runTurn(turn, ask);
    expect(log.filter((event) => event.type === "tool_result").map((event) => (event as { toolCallId: string }).toolCallId)).toEqual(["c1", "b2", "c3"]);
  });

  it("runs the calls of a reply that says it finished but made calls, rather than leaving them unanswered", async () => {
    const { provider } = scriptedModel([call("c1"), done("finished")], [done("finished")]);
    const { settings: turn, log } = settings(provider);
    await runTurn(turn, ask);
    expect(log[2]).toMatchObject({ type: "tool_result", toolCallId: "c1", outcome: "succeeded" });
  });

  it("reports a reply with neither words nor calls as empty", async () => {
    const { provider } = scriptedModel([done("finished")]);
    expect(await runTurn(settings(provider).settings, ask)).toMatchObject({ ended: "empty" });
  });

  it("logs and reports an unexpected failure inside a provider like any failed call", async () => {
    const broken: ModelProvider = {
      displayName: "Broken",
      // eslint-disable-next-line require-yield
      async *stream() {
        throw new TypeError("Cannot read properties of undefined (reading 'delta')");
      },
    };
    const { settings: turn, log } = settings(broken);
    expect(await runTurn(turn, ask)).toMatchObject({ ended: "failed", error: { kind: "malformed_response" } });
    expect(log.map((event) => event.type)).toEqual(["user_message", "model_call_failed", "turn_interrupted"]);
  });

  it("waits at least as long as the provider asked before retrying", async () => {
    const waits: number[] = [];
    const limited = new ModelError({ kind: "rate_limited", provider: "Scripted", message: "slow down", retryAfterMs: 7_000 });
    const { provider } = scriptedModel(limited, [done("finished")]);
    await runTurn(settings(provider, { sleep: async (ms) => void waits.push(ms) }).settings, ask);
    expect(waits).toEqual([7_000]);
  });

  it("answers a call to a tool that's no longer available instead of crashing", async () => {
    const { provider } = scriptedModel([call("c1", "gone"), done("tool_calls")], [done("finished")]);
    const { settings: turn, log } = settings(provider);
    await runTurn(turn, ask);
    expect(log[2]).toMatchObject({ type: "tool_result", outcome: "failed", output: "No tool named gone is available now." });
  });

  it("withdraws streamed text that won't be the reply: before its round's steps, before a retry, and at the turn's end (0.1.1)", async () => {
    const overloaded = new ModelError({ kind: "overloaded", provider: "Scripted", message: "busy", usage });
    const { provider } = scriptedModel([{ type: "text", delta: "Let me look." }, call("c1"), done("tool_calls")], overloaded, [{ type: "text", delta: "Found it." }, done("finished")]);
    const heard: string[] = [];
    const { settings: turn } = settings(provider, { tools: [tool("lookup", async () => ({ output: "x", outcome: "succeeded" }))], onText: (delta) => heard.push(delta), onTextWithdrawn: () => heard.push("<withdrawn>"), onRetry: () => heard.push("<retry>") });
    expect(await runTurn(turn, ask)).toMatchObject({ ended: "replied", text: "Found it." });
    expect(heard).toEqual(["Let me look.", "<withdrawn>", "<retry>", "<withdrawn>", "Found it.", "<withdrawn>"]);
  });

  it("withdraws it when the turn fails, so a failure is never shown under half a reply", async () => {
    const { provider } = scriptedModel(new ModelError({ kind: "auth", provider: "Scripted", message: "bad key" }));
    const heard: string[] = [];
    const { settings: turn } = settings(provider, { onTextWithdrawn: () => heard.push("<withdrawn>") });
    expect(await runTurn(turn, ask)).toMatchObject({ ended: "failed" });
    expect(heard).toEqual(["<withdrawn>"]);
  });
});

describe("currentSeries", () => {
  it("rebuilds the conversation from the log, telling the model about an interrupted turn", () => {
    const toolCall: ToolCall = { id: "c1", name: "lookup", input: {} };
    const rebuilt = currentSeries([
      series.start,
      { type: "user_message", at: "t", content: ask },
      { type: "assistant_turn", at: "t", text: "", toolCalls: [toolCall], heldBackCalls: [], replay: null, stopReason: "tool_calls", usage, cost: { kind: "unpriced" } },
      { type: "model_call_failed", at: "t", kind: "overloaded", message: "busy", usage: null, cost: null },
      { type: "tool_result", at: "t", toolCallId: "c1", toolName: "lookup", output: "Stopped", outcome: "failed" },
      { type: "turn_interrupted", at: "t", reason: "stopped", detail: "stopped while tools were running" },
    ])!;
    expect(rebuilt.messages.map((message) => message.role)).toEqual(["user", "assistant", "tool", "user"]);
    expect(rebuilt.messages.at(-1)).toMatchObject({ content: [{ text: expect.stringMatching(/^\[hubnx Agent\] The previous turn was stopped by the person.*check before repeating/) }] });
  });

  it("opens a compacted series with its summary as a user message", () => {
    const rebuilt = currentSeries([series.start, { type: "user_message", at: "t", content: ask }, { ...series.start, summary: "They want Paris weather daily." }])!;
    expect(rebuilt.messages).toEqual([{ role: "user", content: [{ type: "text", text: "[hubnx Agent] The conversation before this point was summarized:\n\nThey want Paris weather daily." }] }]);
  });
});
