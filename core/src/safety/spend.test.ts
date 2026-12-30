import { appendFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { currentSeries } from "../agent/session-log.ts";
import { runTurn } from "../agent/turn.ts";
import { anthropicProvider, ModelError, type ModelEvent, type ModelProvider, type ModelRequest, type Usage } from "../models/index.ts";
import { cappedProvider, fileSpendLedger, type SpendLedger } from "./spend.ts";

let folder: string;
let ledger: SpendLedger;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "surehand-spend-"));
  ledger = fileSpendLedger(folder);
});
afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

const now = () => new Date("2026-11-13T10:00:00.000Z");
// Claude Haiku 5.5: $0.10 input, $0.50 output per million tokens (prices.ts).
const usage = (outputTokens: number): Usage => ({ inputTokens: 1_000, outputTokens, cachedInputTokens: 0, cacheWriteInputTokens: 0, reportedCostUsd: null });
const request: ModelRequest = { model: "claude-haiku-5-5", system: "s", messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }], tools: [], maxOutputTokens: 16_000 };

function model(events: () => ModelEvent[] | ModelError) {
  let calls = 0;
  const provider: ModelProvider = {
    displayName: "Scripted",
    async *stream() {
      calls++;
      const next = events();
      if (next instanceof ModelError) throw next;
      for (const event of next) yield event;
    },
  };
  return { provider, calls: () => calls };
}

async function drain(provider: ModelProvider, req = request): Promise<ModelEvent[]> {
  const seen: ModelEvent[] = [];
  for await (const event of provider.stream(req)) seen.push(event);
  return seen;
}

describe("cappedProvider", () => {
  it("lets a call under the cap through and records what it really cost", async () => {
    const inner = model(() => [{ type: "done", stopReason: "finished", usage: usage(2_000) }]);
    await drain(cappedProvider(inner.provider, { route: "anthropic", capUsd: 1, ledger, now }));
    // 1,000 × $0.10 + 2,000 × $0.50, per million.
    expect(await ledger.spentInMonth(now())).toBeCloseTo(0.0011, 10);
  });

  it("refuses a call whose worst case would pass the cap, before sending anything", async () => {
    const inner = model(() => [{ type: "done", stopReason: "finished", usage: usage(10) }]);
    // The worst case is 16,000 output tokens: $0.008 and a little input.
    await expect(drain(cappedProvider(inner.provider, { route: "anthropic", capUsd: 0.005, ledger, now }))).rejects.toMatchObject({ kind: "spending_cap" });
    expect(inner.calls()).toBe(0);
  });

  it("refuses a model it has no price for: never a guess", async () => {
    const inner = model(() => [{ type: "done", stopReason: "finished", usage: usage(10) }]);
    await expect(drain(cappedProvider(inner.provider, { route: "anthropic", capUsd: 100, ledger, now }), { ...request, model: "claude-unknown" })).rejects.toMatchObject({ kind: "spending_cap", message: expect.stringContaining("no price") });
  });

  it("doesn't count a plan's allowance or a runner on this computer", async () => {
    const inner = model(() => [{ type: "done", stopReason: "finished", usage: usage(10) }]);
    await drain(cappedProvider(inner.provider, { route: "ollama", capUsd: 0, ledger, now }), { ...request, model: "qwen2.5:3b" });
    await drain(cappedProvider(inner.provider, { route: "chatgpt", capUsd: 0, ledger, now }), { ...request, model: "gpt-6.1-sol" });
    expect(await ledger.spentInMonth(now())).toBe(0);
  });

  it("counts a failed call that said nothing of its use at its worst case, since it may have been billed", async () => {
    const inner = model(() => new ModelError({ kind: "network", provider: "Scripted", message: "broke off" }));
    await expect(drain(cappedProvider(inner.provider, { route: "anthropic", capUsd: 1, ledger, now }))).rejects.toMatchObject({ kind: "network" });
    expect(await ledger.spentInMonth(now())).toBeGreaterThan(0.008);
  });

  it("counts nothing for tries the service never got: a brief on a computer that wakes without its network keeps its limit", async () => {
    const noNetwork = anthropicProvider({ apiKey: "a stand-in", fetch: (async () => {
      throw new TypeError("fetch failed", { cause: Object.assign(new Error("getaddrinfo ENOTFOUND api.anthropic.com"), { code: "ENOTFOUND", syscall: "getaddrinfo" }) });
    }) as typeof fetch });
    const limit = { source: "schedule:brief", capUsd: 0.02, name: "Morning brief" };
    // Each try's worst case is over $0.008: three would have used the limit up.
    for (let tries = 0; tries < 10; tries++) await expect(drain(cappedProvider(noNetwork, { route: "anthropic", capUsd: 0.02, ledger, now, limit }))).rejects.toMatchObject({ kind: "network" });
    expect(await ledger.spentInMonth(now())).toBeCloseTo(0, 10);
    expect(await ledger.spentBy(limit.source, now())).toBeCloseTo(0, 10);
    expect(await ledger.summary(now())).toEqual({ today: expect.closeTo(0, 10), month: expect.closeTo(0, 10) });
    const back = model(() => [{ type: "done", stopReason: "finished", usage: usage(2_000) }]);
    await drain(cappedProvider(back.provider, { route: "anthropic", capUsd: 0.02, ledger, now, limit }));
    expect(await ledger.spentBy(limit.source, now())).toBeCloseTo(0.0011, 10);
  });

  it("warns once at half the cap and once at four fifths", async () => {
    const warnings: number[] = [];
    const inner = model(() => [{ type: "done", stopReason: "finished", usage: usage(10_000) }]);
    const capped = cappedProvider(inner.provider, { route: "anthropic", capUsd: 0.03, ledger, now, onWarning: (share) => warnings.push(share) });
    for (let i = 0; i < 5; i++) await drain(capped).catch(() => undefined);
    expect(warnings).toEqual([0.5, 0.8]);
  });

  it("keeps the month's spending across restarts", async () => {
    const inner = model(() => [{ type: "done", stopReason: "finished", usage: usage(2_000) }]);
    await drain(cappedProvider(inner.provider, { route: "anthropic", capUsd: 1, ledger, now }));
    expect(await fileSpendLedger(folder).spentInMonth(now())).toBeCloseTo(0.0011, 10);
  });

  it("shares one month's total between processes: a second ledger on the folder sees the first's spending", async () => {
    const inner = model(() => [{ type: "done", stopReason: "finished", usage: usage(2_000) }]);
    await drain(cappedProvider(inner.provider, { route: "anthropic", capUsd: 1, ledger, now }));
    const otherProcess = fileSpendLedger(folder);
    expect(await otherProcess.spentInMonth(now())).toBeCloseTo(0.0011, 10);
    await drain(cappedProvider(inner.provider, { route: "anthropic", capUsd: 1, ledger: otherProcess, now }));
    expect(await ledger.spentInMonth(now())).toBeCloseTo(0.0022, 10);
  });

  it("loses no cost when calls finish at the same time", async () => {
    const inner = model(() => [{ type: "done", stopReason: "finished", usage: usage(2_000) }]);
    await Promise.all(Array.from({ length: 6 }, () => drain(cappedProvider(inner.provider, { route: "anthropic", capUsd: 1, ledger: fileSpendLedger(folder), now }))));
    expect(await fileSpendLedger(folder).spentInMonth(now())).toBeCloseTo(6 * 0.0011, 10);
  });

  it("counts a call in flight at its worst case for everyone, so a process that dies mid-call can't hide it", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const slow: ModelProvider = {
      displayName: "Slow",
      async *stream() {
        await held;
        yield { type: "done", stopReason: "finished", usage: usage(2_000) };
      },
    };
    const running = drain(cappedProvider(slow, { route: "anthropic", capUsd: 1, ledger, now }));
    // Waited for, not timed: under background priority the reservation's write can take longer than any fixed pause.
    let inFlight = 0;
    for (let tries = 0; tries < 100 && inFlight <= 0.008; tries++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      inFlight = await fileSpendLedger(folder).spentInMonth(now());
    }
    expect(inFlight).toBeGreaterThan(0.008);
    release();
    await running;
    expect(await fileSpendLedger(folder).spentInMonth(now())).toBeCloseTo(0.0011, 10);
  });

  it("keeps the reserve when the real cost can't be written, without dropping the reply already paid for", async () => {
    const failingSettle: SpendLedger = { ...ledger, settle: async () => { throw new Error("disk full"); } };
    const errors: unknown[] = [];
    const inner = model(() => [{ type: "text", delta: "Hi" }, { type: "done", stopReason: "finished", usage: usage(10) }]);
    const seen = await drain(cappedProvider(inner.provider, { route: "anthropic", capUsd: 1, ledger: failingSettle, now, onLedgerError: (error) => errors.push(error) }));
    expect(seen.map((event) => event.type)).toEqual(["text", "done"]);
    expect(errors).toHaveLength(1);
    expect(await ledger.spentInMonth(now())).toBeGreaterThan(0.008);
  });

  it("refuses rather than passes when the record holds something that isn't a number (the second review)", async () => {
    await mkdir(join(folder, "spend"), { recursive: true });
    await appendFile(join(folder, "spend", "2026-11.jsonl"), '{"kind":"reserve","note":"no amount"}\n{"kind":"reserve","usd":50}\n');
    const inner = model(() => [{ type: "done", stopReason: "finished", usage: usage(10) }]);
    await expect(drain(cappedProvider(inner.provider, { route: "anthropic", capUsd: 10, ledger: fileSpendLedger(folder), now }))).rejects.toMatchObject({ kind: "spending_cap" });
    await expect(drain(cappedProvider(inner.provider, { route: "anthropic", capUsd: Number.NaN, ledger: fileSpendLedger(join(folder, "other")), now }))).rejects.toMatchObject({ kind: "spending_cap" });
  });

  it("refuses in plain words when the spending record can't be checked, sending nothing", async () => {
    const stuck: SpendLedger = { ...ledger, reserve: async () => { throw new Error("Another hubnx Agent window has held the lock for over 30 s"); } };
    const inner = model(() => [{ type: "done", stopReason: "finished", usage: usage(10) }]);
    await expect(drain(cappedProvider(inner.provider, { route: "anthropic", capUsd: 1, ledger: stuck, now }))).rejects.toMatchObject({ kind: "spending_cap", message: expect.stringContaining("nothing was sent") });
    expect(inner.calls()).toBe(0);
  });

  it("seals a line a crash cut short, so it can't spoil the next one", async () => {
    await mkdir(join(folder, "spend"), { recursive: true });
    await appendFile(join(folder, "spend", "2026-11.jsonl"), '{"kind":"reserve","usd":0.5');
    const inner = model(() => [{ type: "done", stopReason: "finished", usage: usage(2_000) }]);
    await drain(cappedProvider(inner.provider, { route: "anthropic", capUsd: 1, ledger: fileSpendLedger(folder), now }));
    expect(await fileSpendLedger(folder).spentInMonth(now())).toBeCloseTo(0.0011, 10);
    expect((await readFile(join(folder, "spend", "2026-11.jsonl"), "utf8")).split("\n")[0]).toBe('{"kind":"reserve","usd":0.5');
  });

  it("reserves generously for Chinese text, which runs near a token a character or more", async () => {
    const inner = model(() => [{ type: "done", stopReason: "finished", usage: usage(10) }]);
    const chinese = { ...request, maxOutputTokens: 16, messages: [{ role: "user" as const, content: [{ type: "text" as const, text: "会".repeat(26_000) }] }] };
    // 26,000 characters at 1.5 tokens each and $0.10 a million is about $0.0039; at 3 characters a token it would be $0.0009.
    await expect(drain(cappedProvider(inner.provider, { route: "anthropic", capUsd: 0.003, ledger, now }), chinese)).rejects.toMatchObject({ kind: "spending_cap" });
  });

  it("counts a reply that broke off part-way at its worst case, whatever counts it carried (the third review)", async () => {
    // Anthropic's counts on a mid-reply error come from the reply's start: input, and 1 output token.
    const partial = new ModelError({ kind: "overloaded", provider: "Scripted", message: "broke off", usage: usage(1) });
    const inner: ModelProvider = {
      displayName: "Scripted",
      async *stream() {
        yield { type: "text", delta: "x".repeat(60_000) };
        throw partial;
      },
    };
    await expect(drain(cappedProvider(inner, { route: "anthropic", capUsd: 1, ledger, now }))).rejects.toMatchObject({ kind: "overloaded" });
    // The worst case (16,000 output tokens at $0.50 a million is $0.008) stands, not the start's $0.0001.
    expect(await ledger.spentInMonth(now())).toBeGreaterThan(0.008);
  });

  it("keeps the worst case when a reported cost is negative or not a number", async () => {
    for (const reportedCostUsd of [-0.9, Number.NaN]) {
      const ledgerFor = fileSpendLedger(join(folder, String(reportedCostUsd)));
      const inner = model(() => [{ type: "done", stopReason: "finished", usage: { ...usage(10), reportedCostUsd } }]);
      await drain(cappedProvider(inner.provider, { route: "anthropic", capUsd: 1, ledger: ledgerFor, now }));
      expect(await ledgerFor.spentInMonth(now())).toBeGreaterThan(0.008);
    }
  });

  it("counts a call on the day it started in /cost's today, though it settles after midnight", async () => {
    const reservation = await ledger.reserve({ route: "anthropic", model: "claude-haiku-5-5", usd: 0.5, capUsd: 1, provider: "Scripted", now: new Date("2026-11-13T23:59:59.000Z") });
    await ledger.settle(reservation, { usd: 0.01, basis: "price_table" }, new Date("2026-11-14T00:00:01.000Z"));
    expect((await ledger.summary(new Date("2026-11-14T12:00:00.000Z"))).today).toBe(0);
    expect((await ledger.summary(new Date("2026-11-13T12:00:00.000Z"))).today).toBeCloseTo(0.01, 10);
  });

  it("sums today and this month for /cost", async () => {
    const inner = model(() => [{ type: "done", stopReason: "finished", usage: usage(2_000) }]);
    await drain(cappedProvider(inner.provider, { route: "anthropic", capUsd: 1, ledger, now: () => new Date("2026-11-12T10:00:00.000Z") }));
    await drain(cappedProvider(inner.provider, { route: "anthropic", capUsd: 1, ledger, now }));
    const { today, month } = await ledger.summary(now());
    expect(today).toBeCloseTo(0.0011, 10);
    expect(month).toBeCloseTo(0.0022, 10);
  });

  it("stops a turn stuck calling a tool before it passes the cap (the roadmap's proof for step 3)", async () => {
    // Every reply asks for one more tool call, and costs about $0.005.
    let id = 0;
    const looping = model(() => [{ type: "tool_call", call: { id: `c${++id}`, name: "lookup", input: {} } }, { type: "done", stopReason: "tool_calls", usage: usage(10_000) }]);
    const series = currentSeries([{ type: "series_started", at: "t", route: "anthropic", model: "claude-haiku-5-5", systemPrompt: "s", tools: [], summary: null, quotes: [], outsideContentRead: null, memoryVersions: null }])!;
    const outcome = await runTurn(
      {
        provider: cappedProvider(looping.provider, { route: "anthropic", capUsd: 0.02, ledger, now }),
        series,
        tools: [{ spec: { name: "lookup" }, run: async () => ({ output: "more", outcome: "succeeded" }) }],
        approve: async () => ({ decision: "allowed" }),
        record: async () => undefined,
        takeSteering: () => [],
        signal: new AbortController().signal,
        now,
      },
      [{ type: "text", text: "Go" }],
    );
    expect(outcome).toMatchObject({ ended: "failed", error: { kind: "spending_cap" } });
    expect(looping.calls()).toBeLessThan(25);
    expect(await ledger.spentInMonth(now())).toBeLessThanOrEqual(0.02);
  });
});

// OpenRouter under the cap, and web search's cost in it (docs/decisions/v1-step2.md › 2c, 2d).
describe("the cap with OpenRouter and web search", () => {
  const reply = (extra: Partial<Usage> = {}): ModelEvent[] => [{ type: "text", delta: "ok" }, { type: "done", stopReason: "finished", usage: { ...usage(10), ...extra } }];

  it("lets OpenRouter's named models through at their maker's price, which v0's cap refused as unpriced", async () => {
    const inner = model(() => reply({ reportedCostUsd: 0.002 }));
    await drain(cappedProvider(inner.provider, { route: "openrouter", capUsd: 5, ledger, now }), { ...request, model: "openai/gpt-6.2-sol" });
    expect(inner.calls()).toBe(1);
    expect(await ledger.spentInMonth(now())).toBeCloseTo(0.002, 6);
    // A model from its catalog: priced by the catalog's price kept with the setting, or refused without one.
    const catalogModel = { ...request, model: "meta/muse-ember" };
    await expect(drain(cappedProvider(inner.provider, { route: "openrouter", capUsd: 5, ledger, now }), catalogModel)).rejects.toMatchObject({ kind: "spending_cap" });
    await drain(cappedProvider(inner.provider, { route: "openrouter", capUsd: 5, ledger, now, catalogPrice: { model: "meta/muse-ember", prices: { input: 0.1, output: 0.5, cacheRead: 0.1, cacheWrite: 0.1 } } }), catalogModel);
    expect(inner.calls()).toBe(2);
  });

  it("passes on what the provider can search, and counts every search a call may run in its worst case", async () => {
    const searching: ModelProvider = { ...model(() => reply()).provider, webSearch: "capped" };
    expect(cappedProvider(searching, { route: "anthropic", capUsd: 5, ledger, now }).webSearch).toBe("capped");
    // Haiku's tokens alone fit a 9¢ cap; ten searches at a cent each don't.
    await expect(drain(cappedProvider(searching, { route: "anthropic", capUsd: 0.09, ledger, now }), { ...request, webSearch: { maxUses: 10 } })).rejects.toMatchObject({ kind: "spending_cap" });
    await drain(cappedProvider(searching, { route: "anthropic", capUsd: 0.09, ledger, now }), request);
  });

  it("counts the month where the person is: in Tokyo, a call at 00:30 on 1 December is December's (the debt row \"The cap counts UTC months\")", async () => {
    const tokyo = fileSpendLedger(folder, { timeZone: () => "Asia/Tokyo" });
    const at = () => new Date("2026-11-30T15:30:00.000Z");
    const inner = model(() => [{ type: "done", stopReason: "finished", usage: usage(2_000) }]);
    await drain(cappedProvider(inner.provider, { route: "anthropic", capUsd: 1, ledger: tokyo, now: at }));
    expect(await tokyo.spentInMonth(at())).toBeGreaterThan(0);
    expect(await tokyo.spentInMonth(new Date("2026-11-30T14:00:00.000Z"))).toBe(0);
    expect((await tokyo.summary(at())).today).toBeGreaterThan(0);
  });
});
