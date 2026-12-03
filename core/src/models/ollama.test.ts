// Ollama on this computer (ollama.ts), and the local model chosen by memory (choices.ts), with stand-in answers.
import { describe, expect, it } from "vitest";
import { contextTokensFor, downloadMinutes, firstLocalModel, localModelFor, localModelsFitting } from "./choices.ts";
import { contextModelName, ollamaModels, pullOllamaModel, withOllamaContext } from "./ollama.ts";
import type { ModelProvider, ModelRequest } from "./types.ts";

const answering = (status: number, body: string): typeof fetch => (async () => new Response(body, { status })) as typeof fetch;
const lines = (...events: object[]) => events.map((event) => JSON.stringify(event)).join("\n") + "\n";

describe("Ollama on this computer", () => {
  it("lists its models, or says it isn't running", async () => {
    expect(await ollamaModels({ fetch: answering(200, JSON.stringify({ models: [{ name: "qwen2.5:7b" }] })) })).toEqual(["qwen2.5:7b"]);
    expect(await ollamaModels({ fetch: (async () => Promise.reject(new Error("ECONNREFUSED"))) as typeof fetch })).toBeNull();
  });

  it("downloads a model with its progress, and says why when it can't", async () => {
    const progress: [number, number][] = [];
    await pullOllamaModel("qwen2.5:3b", (completed, total) => progress.push([completed, total]), { fetch: answering(200, lines({ status: "pulling manifest" }, { status: "downloading", completed: 10, total: 100 }, { status: "downloading", completed: 100, total: 100 }, { status: "success" })) });
    expect(progress).toEqual([[10, 100], [100, 100]]);
    await expect(pullOllamaModel("nope", () => undefined, { fetch: answering(200, lines({ error: "file does not exist" })) })).rejects.toThrow("Ollama couldn't download nope: file does not exist");
    await expect(pullOllamaModel("qwen2.5:3b", () => undefined, { fetch: answering(200, lines({ status: "downloading", completed: 1, total: 100 })) })).rejects.toThrow("stopped before it finished");
  });
});

describe("the local model for this computer (fix 4 of 2b's review)", () => {
  it("is the strongest its memory runs well, chosen on tool-call evidence, never Qwen 2.5 (its 3B isn't for commercial use)", () => {
    const gb = 1024 ** 3;
    expect([8, 16, 24, 32, 64, 4].map((memory) => localModelFor(memory * gb, false).model)).toEqual(["qwen3.5:4b", "qwen3.5:9b", "qwen3.5:9b", "qwen3.8:27b", "qwen3.8:27b-q8_0", "qwen3.5:4b"]);
    expect(localModelFor(64 * gb, true).model).toBe("qwen3.8:27b-mxfp8");
    // A 16 GB Mac reports a little under 16.
    expect(localModelFor(15.5 * gb, false).model).toBe("qwen3.5:9b");
  });

  it("starts the first run on the quickest good tier, never a long download before the first reply", () => {
    const gb = 1024 ** 3;
    expect([8, 16, 32, 96].map((memory) => firstLocalModel(memory * gb, false).model)).toEqual(["qwen3.5:4b", "qwen3.5:9b", "qwen3.5:9b", "qwen3.5:9b"]);
    expect(localModelsFitting(32 * gb, false).map((each) => each.model)).toEqual(["qwen3.5:4b", "qwen3.5:9b", "qwen3.8:27b"]);
    expect(localModelsFitting(4 * gb, false).map((each) => each.model)).toEqual(["qwen3.5:4b"]);
  });

  it("says the download for this computer's build, and its time honestly", () => {
    const gb = 1024 ** 3;
    expect(localModelFor(8 * gb, true).downloadGb).toBe(4.0);
    expect(localModelFor(8 * gb, false).downloadGb).toBe(3.3);
    expect(downloadMinutes(4.7)).toBe(13);
  });
});

describe("the context hubnx Agent sets (Ollama's own default is 4K below 24 GB of video memory)", () => {
  const scripted = (): ModelProvider & { requests: ModelRequest[] } => {
    const requests: ModelRequest[] = [];
    return {
      displayName: "Ollama",
      requests,
      async *stream(request) {
        requests.push(request);
        yield { type: "done", stopReason: "finished", usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0, cacheWriteInputTokens: 0, reportedCostUsd: null } };
      },
    };
  };
  const request = (model: string): ModelRequest => ({ model, system: "", messages: [], tools: [], maxOutputTokens: 100 });
  const drain = async (stream: AsyncIterable<unknown>) => {
    for await (const _ of stream);
  };

  it("calls a copy of the model with its tier's context, made once", async () => {
    const created: unknown[] = [];
    const fetcher = (async (_url: string, init?: RequestInit) => {
      created.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ status: "success" }), { status: 200 });
    }) as typeof fetch;
    const inner = scripted();
    const provider = withOllamaContext(inner, { fetch: fetcher });
    await drain(provider.stream(request("qwen3.5:9b")));
    await drain(provider.stream(request("qwen3.5:9b")));
    expect(created).toEqual([{ model: "surehand-qwen3.5-9b-64k", from: "qwen3.5:9b", parameters: { num_ctx: 65_536 }, stream: false }]);
    expect(inner.requests.map((each) => each.model)).toEqual(["surehand-qwen3.5-9b-64k", "surehand-qwen3.5-9b-64k"]);
    expect([contextTokensFor("qwen3.5:4b"), contextTokensFor("qwen3.5:9b:latest"), contextTokensFor("someone-elses:7b")]).toEqual([32_768, 65_536, 32_768]);
    expect(contextModelName("library/odd:Tag", 32_768)).toBe("surehand-library-odd-tag-32k");
  });

  it("says why when Ollama can't make it, and tries again on the next call (Ollama started after hubnx Agent)", async () => {
    let up = false;
    const fetcher = (async () => (up ? new Response(JSON.stringify({ status: "success" }), { status: 200 }) : Promise.reject(new Error("ECONNREFUSED")))) as typeof fetch;
    const inner = scripted();
    const provider = withOllamaContext(inner, { fetch: fetcher });
    await expect(drain(provider.stream(request("qwen3.5:4b")))).rejects.toThrow("Ollama didn't answer");
    up = true;
    await drain(provider.stream(request("qwen3.5:4b")));
    expect(inner.requests.map((each) => each.model)).toEqual(["surehand-qwen3.5-4b-32k"]);
    const refusing = withOllamaContext(scripted(), { fetch: answering(404, JSON.stringify({ error: "model 'nope' not found" })) });
    await expect(drain(refusing.stream(request("nope")))).rejects.toThrow("Ollama couldn't prepare nope: model 'nope' not found");
  });
});
