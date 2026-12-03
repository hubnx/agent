// Step 2's fresh review, the models-and-money findings (v1-step2.md › The review, done), each test named
// after the finding it guards.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cappedProvider, fileSpendLedger, type SpendLedger } from "../safety/spend.ts";
import { contextWindowOf } from "./context-windows.ts";
import { withOllamaContext } from "./ollama.ts";
import { openAICompatibleProvider } from "./openai-compatible.ts";
import { priceOn } from "./prices.ts";
import type { ModelEvent, ModelProvider, ModelRequest } from "./types.ts";

let folder: string;
let ledger: SpendLedger;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "surehand-step2-models-"));
  ledger = fileSpendLedger(folder);
});
afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

const now = () => new Date("2026-11-17T10:00:00.000Z");
const ok: ModelEvent[] = [{ type: "text", delta: "ok" }, { type: "done", stopReason: "finished", usage: { inputTokens: 100, outputTokens: 10, cachedInputTokens: 0, cacheWriteInputTokens: 0, reportedCostUsd: 0.001 } }];
const answering: ModelProvider = { displayName: "Scripted", webSearch: "capped", async *stream() { yield* ok; } };
const drain = async (provider: ModelProvider, request: ModelRequest) => {
  for await (const _ of provider.stream(request));
};
const request = (model: string, searches = 0): ModelRequest => ({ model, system: "s", messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }], tools: [], maxOutputTokens: 1_000, ...(searches > 0 ? { webSearch: { maxUses: searches } } : {}) });

describe("step 2's review: models and money", () => {
  it("finding 1: OpenRouter's searches count in the cap's worst case, never at $0", async () => {
    // Ten searches at the dearer reading are $0.20 before their results' tokens: a 15¢ cap can't hold them.
    await expect(drain(cappedProvider(answering, { route: "openrouter", capUsd: 0.15, ledger, now }), request("openai/gpt-6.2-sol", 10))).rejects.toMatchObject({ kind: "spending_cap" });
    await drain(cappedProvider(answering, { route: "openrouter", capUsd: 0.15, ledger, now }), request("openai/gpt-6.2-sol"));
  });

  it("finding 2: the worst case holds the tokens each search's results bring in, on a paid route too", async () => {
    // Fable 5.2's input is $8 a million: ten searches' results, up to 100,000 tokens, are 80¢ beyond the 10¢ of the searches.
    await expect(drain(cappedProvider(answering, { route: "anthropic", capUsd: 0.5, ledger, now }), request("claude-fable-5-2", 10))).rejects.toMatchObject({ kind: "spending_cap" });
  });

  it("finding 3: a model OpenRouter's own tiers don't name has no price of OpenRouter's, whatever Groq calls its models", () => {
    expect(priceOn("openrouter", "openai/gpt-oss-120b", "2026-11-17")).toBeUndefined();
    expect(priceOn("openrouter", "openai/gpt-6.2-sol", "2026-11-17")).toBeDefined();
  });

  it("finding 5: compaction fits the context hubnx Agent sets for a model on this computer, not a guess of 128K", () => {
    expect(contextWindowOf("ollama", "qwen3.5:4b")).toEqual({ tokens: 32_768, known: true });
    expect(contextWindowOf("ollama", "qwen3.5:9b").tokens).toBe(65_536);
  });

  it("finding 8: a model's thinking stands in for an empty reply only on a runner on this computer", async () => {
    const body = `data: ${JSON.stringify({ choices: [{ delta: { content: "", reasoning: "Private steps." }, finish_reason: "stop" }] })}\n\ndata: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 5, completion_tokens: 5 } })}\n\ndata: [DONE]\n\n`;
    const read = async (answerFromThinking: boolean) => {
      const seen: ModelEvent[] = [];
      const provider = openAICompatibleProvider({ displayName: "Somewhere", baseUrl: "https://example.test/v1", answerFromThinking, fetch: (async () => new Response(body, { headers: { "content-type": "text/event-stream" } })) as typeof fetch });
      for await (const event of provider.stream(request("m"))) seen.push(event);
      return seen.filter((event) => event.type === "text");
    };
    expect(await read(false)).toEqual([]);
    expect(await read(true)).toEqual([{ type: "text", delta: "Private steps." }]);
  });

  it("finding 9: Ollama's copy of a model is made again once it's gone, and making it honours Stop", async () => {
    let creates = 0;
    let gone = true;
    const fetcher = (async (_url: string, init?: RequestInit) => {
      if (init?.signal?.aborted) throw new Error("aborted");
      creates++;
      return new Response(JSON.stringify({ status: "success" }));
    }) as typeof fetch;
    const inner: ModelProvider = {
      displayName: "Ollama",
      async *stream() {
        if (gone) {
          gone = false;
          throw new Error("model 'surehand-qwen3.5-4b-32k' not found");
        }
        yield* ok;
      },
    };
    const provider = withOllamaContext(inner, { fetch: fetcher });
    await expect(drain(provider, request("qwen3.5:4b"))).rejects.toThrow("not found");
    await drain(provider, request("qwen3.5:4b"));
    expect(creates).toBe(2);
    const stopped = new AbortController();
    stopped.abort();
    await expect(drain(withOllamaContext(inner, { fetch: fetcher }), { ...request("qwen3.5:9b"), signal: stopped.signal })).rejects.toThrow("Ollama didn't answer");
  });
});
