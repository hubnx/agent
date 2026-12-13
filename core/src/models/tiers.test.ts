// Which AI from the company (docs/decisions/v1-step2.md › 2d): plain tiers, each a priced model, a key starting on
// Balanced, schedules on the lowest cost, and a reminder's estimate rounded the dear way.
import { describe, expect, it } from "vitest";
import { keyedChoices, lowestCostModel, startingTier } from "./choices.ts";
import { callCost, reminderCostUsd } from "./cost.ts";
import { chatGPTPlanModels } from "./chatgpt-models.ts";
import { openRouterCatalog } from "./openrouter.ts";
import { priceOn } from "./prices.ts";
import { scheduleModelOf } from "../running/settings.ts";

const today = new Date("2026-11-17T12:00:00Z");

describe("which AI from the company", () => {
  it("names a priced model for every tier a company offers (OpenRouter's at its maker's price)", () => {
    for (const choice of keyedChoices) {
      for (const tier of choice.tiers) {
        expect(priceOn(choice.route, tier.model, "2026-11-17"), `${choice.route} ${tier.model}`).toBeDefined();
      }
    }
  });

  it("starts a key on Balanced, or the cheaper one where a company sells two; schedules on the lowest cost", () => {
    const company = (route: string) => keyedChoices.find((each) => each.route === route)!;
    expect(startingTier(company("anthropic")).model).toBe("claude-sonnet-5-5");
    expect(startingTier(company("xai")).model).toBe("grok-4.3");
    expect(lowestCostModel("anthropic")).toBe("claude-haiku-5-5");
    expect(lowestCostModel("ollama")).toBeNull();
    expect(scheduleModelOf({ route: "anthropic", model: "claude-sonnet-5-5", scheduleModel: null })).toBe("claude-haiku-5-5");
    expect(scheduleModelOf({ route: "anthropic", model: "claude-sonnet-5-5", scheduleModel: "claude-opus-5-5" })).toBe("claude-opus-5-5");
    // No choice to make on a ChatGPT plan or this computer: schedules use the conversation's own.
    expect(scheduleModelOf({ route: "ollama", model: "qwen3.5:9b", scheduleModel: null })).toBe("qwen3.5:9b");
  });

  it("estimates a reminder from the app's own measured turn, dearer than its plain token count", () => {
    const sonnet = reminderCostUsd("anthropic", "claude-sonnet-5-5", today)!;
    // Plain: 2,700 written at $2.50, 150 more, 2,700 read at $0.10, 350 out at $10, per million tokens.
    const plain = (2_700 * 2.5 + 150 * 2.5 + 2_700 * 0.1 + 350 * 10) / 1_000_000;
    expect(sonnet).toBeGreaterThan(plain);
    expect(sonnet).toBeCloseTo(plain * 1.3, 6);
    expect(reminderCostUsd("anthropic", "not-a-model", today)).toBeNull();
    // OpenRouter passes on the maker's price, and adds its fee on credits.
    expect(reminderCostUsd("openrouter", "openai/gpt-6.2-sol", today)).toBeCloseTo(reminderCostUsd("openai", "gpt-6.2-sol", today)! * 1.055, 9);
    expect(reminderCostUsd("openrouter", "some/model", today, { input: 2, output: 10, cacheRead: 2, cacheWrite: 2 })).toBeGreaterThan(0);
  });
});

describe("OpenRouter's catalog", () => {
  it("reads each model's price per million tokens, and leaves out what it can't price", async () => {
    const body = { data: [{ id: "openai/gpt-6.2-sol", name: "OpenAI: GPT-6.2 Sol", pricing: { prompt: "0.000002", completion: "0.00001" }, supported_parameters: ["tools"], architecture: { input_modalities: ["text", "image"] } }, { id: "nameless", pricing: { prompt: "0" } }] };
    const catalog = await openRouterCatalog({ fetch: (async () => new Response(JSON.stringify(body))) as typeof fetch });
    expect(catalog).toEqual([{ id: "openai/gpt-6.2-sol", name: "OpenAI: GPT-6.2 Sol", prices: { input: 2, output: 10, cacheRead: 2, cacheWrite: 2 }, tools: true, images: true }]);
    expect(await openRouterCatalog({ fetch: (async () => Promise.reject(new Error("offline"))) as typeof fetch })).toBeNull();
  });
});

describe("a ChatGPT plan's own models", () => {
  it("are the account's catalog, those meant for display, in the server's order, read with the sign-in's token", async () => {
    let sentWith = "";
    const body = { models: [{ slug: "gpt-6.2-sol", display_name: "GPT-6.2 Sol", visibility: "list" }, { slug: "internal-x", visibility: "hide" }, { slug: "gpt-6-luna", display_name: "GPT-6 Luna", visibility: "list" }] };
    const fetcher = (async (_url: string, init?: RequestInit) => {
      sentWith = new Headers(init?.headers).get("authorization") ?? "";
      return new Response(JSON.stringify(body));
    }) as typeof fetch;
    expect(await chatGPTPlanModels("at-1", { fetch: fetcher })).toEqual([{ model: "gpt-6.2-sol", name: "GPT-6.2 Sol" }, { model: "gpt-6-luna", name: "GPT-6 Luna" }]);
    expect(sentWith).toBe("Bearer at-1");
    expect(await chatGPTPlanModels("at-1", { fetch: (async () => new Response("{}", { status: 401 })) as typeof fetch })).toBeNull();
  });
});

describe("a search's cost", () => {
  it("is added to the call's tokens where the route bills searches apart, and nowhere else", () => {
    const base = { inputTokens: 1_000, outputTokens: 100, cachedInputTokens: 0, cacheWriteInputTokens: 0, reportedCostUsd: null };
    const plain = callCost("anthropic", "claude-haiku-5-5", base, today);
    const searched = callCost("anthropic", "claude-haiku-5-5", { ...base, webSearches: 3 }, today);
    expect(plain.kind === "priced" && searched.kind === "priced" && searched.usd - plain.usd).toBeCloseTo(0.03, 9);
    // OpenRouter's reported cost already holds its searches; a plan's are in the plan.
    expect(callCost("openrouter", "openai/gpt-6.2-sol", { ...base, webSearches: 3, reportedCostUsd: 0.05 }, today)).toEqual({ kind: "priced", usd: 0.05, basis: "reported_by_provider" });
    expect(callCost("chatgpt", "gpt-6.2-sol", { ...base, webSearches: 3 }, today)).toEqual({ kind: "included_in_plan" });
  });
});
