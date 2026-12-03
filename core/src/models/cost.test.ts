import { describe, expect, it } from "vitest";
import { callCost, costFromPrice } from "./cost.ts";
import { modelPrices, type ModelPrice } from "./prices.ts";
import type { Usage } from "./types.ts";

const usage = (fields: Partial<Usage>): Usage => ({
  inputTokens: 0,
  outputTokens: 0,
  cachedInputTokens: 0,
  cacheWriteInputTokens: 0,
  reportedCostUsd: null,
  ...fields,
});

const day = (date: string) => new Date(`${date}T12:00:00Z`);

// Round numbers, not a real model's: the arithmetic is what's tested here.
const price: ModelPrice = {
  input: 4,
  output: 20,
  cacheRead: 0.4,
  cacheWrite: 5,
  longContext: { aboveInputTokens: 200_000, input: 8, output: 30, cacheRead: 0.8, cacheWrite: 10 },
  source: "https://example.test/pricing",
  checked: "2026-11-13",
};

describe("costFromPrice", () => {
  it("prices plain input, cache reads, cache writes and output each at their own rate", () => {
    // 1,000 plain + 10,000 read + 2,000 written = 13,000 input; 500 output.
    const cost = costFromPrice(price, usage({ inputTokens: 13_000, cachedInputTokens: 10_000, cacheWriteInputTokens: 2_000, outputTokens: 500 }));
    expect(cost).toBeCloseTo((1_000 * 4 + 10_000 * 0.4 + 2_000 * 5 + 500 * 20) / 1_000_000, 12);
  });

  it("charges the long-context rate on the whole call once its input passes the threshold", () => {
    expect(costFromPrice(price, usage({ inputTokens: 200_000, outputTokens: 1_000 }))).toBeCloseTo((200_000 * 4 + 1_000 * 20) / 1_000_000, 12);
    expect(costFromPrice(price, usage({ inputTokens: 200_001, outputTokens: 1_000 }))).toBeCloseTo((200_001 * 8 + 1_000 * 30) / 1_000_000, 12);
  });

  it("prices uncached input at the cache-write rate when the reply didn't say what it wrote", () => {
    expect(costFromPrice(price, usage({ inputTokens: 1_000, cacheWriteInputTokens: null }))).toBeCloseTo((1_000 * 5) / 1_000_000, 12);
  });
});

describe("callCost", () => {
  it("prices a call from the table: Claude Opus 5.5, checked by hand against Anthropic's page", () => {
    // $4 input, $0.20 cache read, $5 cache write, $20 output per million.
    const cost = callCost("anthropic", "claude-opus-5-5", usage({ inputTokens: 13_000, cachedInputTokens: 10_000, cacheWriteInputTokens: 2_000, outputTokens: 500 }), day("2026-11-13"));
    expect(cost).toEqual({ kind: "priced", usd: expect.closeTo(0.004 + 0.002 + 0.01 + 0.01, 12), basis: "price_table" });
  });

  it("says a price is an upper bound when cache writes cost extra and went unreported", () => {
    expect(callCost("openai", "gpt-6.1-sol", usage({ inputTokens: 1_000, cacheWriteInputTokens: null }), day("2026-11-13"))).toMatchObject({ basis: "price_table_at_most" });
    // gpt-4.1's cache writes cost nothing, so not knowing them changes nothing.
    expect(callCost("openai", "gpt-4.1", usage({ inputTokens: 1_000, cacheWriteInputTokens: null }), day("2026-11-13"))).toMatchObject({ basis: "price_table" });
  });

  it("stops pricing a promotional rate the day after it ends, when no later price is known", () => {
    const call = usage({ inputTokens: 1_000, outputTokens: 100 });
    expect(callCost("openai", "gpt-5.6-sol", call, day("2026-11-30"))).toMatchObject({ kind: "priced" });
    expect(callCost("openai", "gpt-5.6-sol", call, day("2026-12-01"))).toEqual({ kind: "unpriced" });
  });

  it("counts a ChatGPT plan's call as included in the plan, not as money", () => {
    expect(callCost("chatgpt", "gpt-6.1-sol", usage({ inputTokens: 5_000, outputTokens: 100 }), day("2026-11-13"))).toEqual({ kind: "included_in_plan" });
  });

  it("counts a runner on this computer as free, whatever the model", () => {
    expect(callCost("ollama", "qwen2.5:3b", usage({ inputTokens: 5_000, outputTokens: 100 }), day("2026-11-13"))).toEqual({ kind: "free" });
  });

  it("takes the provider's own figure when it reports one", () => {
    expect(callCost("openrouter", "any/model", usage({ inputTokens: 10, reportedCostUsd: 0.0012 }), day("2026-11-13"))).toEqual({ kind: "priced", usd: 0.0012, basis: "reported_by_provider" });
  });

  it("prices cache writes at the input rate on models that charge nothing extra for them, never at $0", () => {
    // gpt-5.5: $5 input; 2,000 plain + 8,000 written = 10,000 input.
    const cost = callCost("openai", "gpt-5.5", usage({ inputTokens: 10_000, cacheWriteInputTokens: 8_000 }), day("2026-11-13"));
    expect(cost).toEqual({ kind: "priced", usd: expect.closeTo(0.05, 12), basis: "price_table" });
  });

  it("calls a model named like an object's own property unpriced, not a crash", () => {
    for (const model of ["constructor", "toString", "__proto__"]) expect(callCost("openai", model, usage({ inputTokens: 1 }), day("2026-11-13"))).toEqual({ kind: "unpriced" });
  });

  it("never prices a model it has no price for as $0", () => {
    expect(callCost("anthropic", "claude-from-the-future", usage({ inputTokens: 10, outputTokens: 10 }), day("2026-11-13"))).toEqual({ kind: "unpriced" });
  });
});

describe("the price table", () => {
  it("gives every price a source, a date it was read, and sane figures", () => {
    for (const [route, list] of Object.entries(modelPrices)) {
      for (const [model, prices] of Object.entries(list ?? {})) {
        for (const entry of prices) {
          const where = `${route} ${model}`;
          expect(entry.source, where).toMatch(/^https:\/\//);
          expect(entry.checked, where).toMatch(/^\d{4}-\d{2}-\d{2}$/);
          for (const rates of [entry, ...(entry.longContext ? [entry.longContext] : [])]) {
            expect(rates.output, where).toBeGreaterThan(0);
            expect(rates.cacheRead, where).toBeLessThanOrEqual(rates.input);
            // Written tokens are input too: never cheaper than it.
            expect(rates.cacheWrite, where).toBeGreaterThanOrEqual(rates.input);
          }
        }
      }
    }
  });
});
