// LM Studio found as Ollama is (roadmap › Now and next 6): its AIs listed from its native API, or from the
// OpenAI-compatible list of an older LM Studio; the chosen one loaded with the context hubnx Agent sets, never a
// model the person loaded with less taken from them.
import { describe, expect, it } from "vitest";
import { contextWindowOf } from "./context-windows.ts";
import { lmStudioContextTooSmall, lmStudioModels, usableLmStudioModels, withLmStudioContext } from "./lm-studio.ts";
import { slowReplySecondsUnplaced } from "./local-speed.ts";
import { ModelError, type ModelEvent, type ModelProvider } from "./types.ts";

type Asked = { readonly url: string; readonly method: string; readonly body: unknown };

/** A stand-in LM Studio: each address answers what's given, anything else is a 404; every request is kept. */
function lmStudio(routes: Readonly<Record<string, unknown>>) {
  const asked: Asked[] = [];
  const send = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    asked.push({ url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : null });
    const key = `${init?.method ?? "GET"} ${url}`;
    if (!(key in routes)) return new Response("not found", { status: 404 });
    return new Response(JSON.stringify(routes[key]), { status: 200 });
  }) as typeof fetch;
  return { send, asked };
}

const native = (models: unknown[]) => ({ "GET http://127.0.0.1:1234/api/v1/models": { models } });
const qwen = { type: "llm", key: "qwen/qwen3-8b", display_name: "Qwen3 8B", max_context_length: 131_072, capabilities: { trained_for_tool_use: true }, loaded_instances: [] };

describe("LM Studio's AIs", () => {
  it("lists its language models by name, saying which can use tools and the context each is loaded with", async () => {
    const { send } = lmStudio(
      native([
        qwen,
        { type: "llm", key: "google/gemma-4-26b-a4b", display_name: "Gemma 4 26B A4B", max_context_length: 262_144, capabilities: { trained_for_tool_use: false, vision: true }, loaded_instances: [{ id: "google/gemma-4-26b-a4b", config: { context_length: 8_192 } }, { id: "google/gemma-4-26b-a4b:2", config: { context_length: 40_000 } }] },
        { type: "embedding", key: "nomic/nomic-embed-text-v1.5", display_name: "Nomic Embed", max_context_length: 2_048, loaded_instances: [] },
        { type: "llm", key: "tiny/tiny-2k", display_name: "Tiny", max_context_length: 2_048, capabilities: { trained_for_tool_use: true }, loaded_instances: [] },
      ]),
    );
    expect(await lmStudioModels({ fetch: send })).toEqual([
      { model: "qwen/qwen3-8b", name: "Qwen3 8B", toolUse: true, vision: null, loadedContext: null },
      { model: "google/gemma-4-26b-a4b", name: "Gemma 4 26B A4B", toolUse: false, vision: true, loadedContext: 40_000 },
    ]);
  });

  it("reads an older LM Studio's OpenAI-compatible list, leaving out embedding models by their name", async () => {
    const { send } = lmStudio({ "GET http://127.0.0.1:1234/v1/models": { data: [{ id: "lmstudio-community/qwen2.5-7b-instruct" }, { id: "text-embedding-nomic-embed-text-v1.5" }] } });
    expect(await lmStudioModels({ fetch: send })).toEqual([{ model: "lmstudio-community/qwen2.5-7b-instruct", name: "qwen2.5-7b-instruct", toolUse: null, vision: null, loadedContext: null }]);
  });

  it("is null when nothing answers on its address, or it refuses (its API token is on)", async () => {
    expect(await lmStudioModels({ fetch: lmStudio({}).send })).toBeNull();
    const refusing = (async () => new Response("unauthorized", { status: 401 })) as unknown as typeof fetch;
    expect(await lmStudioModels({ fetch: refusing })).toBeNull();
    const closed = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    expect(await lmStudioModels({ fetch: closed })).toBeNull();
  });

  it("gives up on a server that doesn't answer within a second, so the chooser never waits on it", async () => {
    const started = Date.now();
    const hanging = ((_input: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("timed out"))))) as typeof fetch;
    expect(await lmStudioModels({ fetch: hanging })).toBeNull();
    expect(Date.now() - started).toBeLessThan(3_000);
  });
});

describe("the AIs offered from LM Studio's", () => {
  it("leaves out those LM Studio says can't use tools, counting them, and puts loaded ones first", () => {
    const listed = [
      { model: "a", name: "A", toolUse: null, vision: null, loadedContext: null },
      { model: "b", name: "B", toolUse: false, vision: null, loadedContext: 32_768 },
      { model: "c", name: "C", toolUse: true, vision: null, loadedContext: 32_768 },
      { model: "d", name: "D", toolUse: true, vision: null, loadedContext: null },
    ];
    expect(usableLmStudioModels(listed)).toEqual({ usable: [listed[2], listed[0], listed[3]], withoutTools: 1 });
  });
});

describe("the chosen AI, loaded at the context hubnx Agent sets", () => {
  const usage = { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0, cacheWriteInputTokens: 0, reportedCostUsd: null };
  function counted() {
    const calls: string[] = [];
    const inner: ModelProvider = {
      displayName: "LM Studio",
      async *stream(request): AsyncIterable<ModelEvent> {
        calls.push(request.model);
        yield { type: "text", delta: "ok" };
        yield { type: "done", stopReason: "finished", usage };
      },
    };
    return { inner, calls };
  }
  const ask = (provider: ModelProvider, model = "qwen/qwen3-8b") => (async () => {
    for await (const _event of provider.stream({ model, system: "", messages: [], tools: [], maxOutputTokens: 100 })) void _event;
  })();

  it("loads one that isn't loaded with hubnx Agent's context before its first call, once", async () => {
    const { send, asked } = lmStudio({ ...native([qwen]), "POST http://127.0.0.1:1234/api/v1/models/load": { type: "llm", instance_id: "qwen/qwen3-8b", status: "loaded" } });
    const { inner, calls } = counted();
    const provider = withLmStudioContext(inner, { fetch: send });
    await ask(provider);
    await ask(provider);
    expect(asked.filter((each) => each.method === "POST")).toEqual([{ url: "http://127.0.0.1:1234/api/v1/models/load", method: "POST", body: { model: "qwen/qwen3-8b", context_length: 32_768 } }]);
    expect(calls).toEqual(["qwen/qwen3-8b", "qwen/qwen3-8b"]);
  });

  it("leaves one loaded with enough room as it is", async () => {
    const { send, asked } = lmStudio(native([{ ...qwen, loaded_instances: [{ id: "qwen/qwen3-8b", config: { context_length: 65_536 } }] }]));
    const { inner, calls } = counted();
    await ask(withLmStudioContext(inner, { fetch: send }));
    expect(asked.some((each) => each.method === "POST")).toBe(false);
    expect(calls).toHaveLength(1);
  });

  it("never reloads one the person loaded with too little room, and says how to fix it in LM Studio", async () => {
    const { send, asked } = lmStudio(native([{ ...qwen, loaded_instances: [{ id: "qwen/qwen3-8b", config: { context_length: 4_096 } }] }]));
    const { inner, calls } = counted();
    const failure = await ask(withLmStudioContext(inner, { fetch: send })).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ModelError);
    expect(failure).toMatchObject({ kind: "needs_setup", message: `LM Studio: ${lmStudioContextTooSmall("Qwen3 8B", 4_096, 32_768)}` });
    expect(lmStudioContextTooSmall("Qwen3 8B", 4_096, 32_768)).toBe("LM Studio has Qwen3 8B loaded with room for 4,096 tokens, and hubnx Agent needs 32,768. In LM Studio, eject it and hubnx Agent loads it with enough, or load it yourself with a context length of 32,768 or more.");
    expect(asked.some((each) => each.method === "POST")).toBe(false);
    expect(calls).toEqual([]);
  });

  it("asks again on the next call after a load fails, since LM Studio may have room by then", async () => {
    let loads = 0;
    const send = (async (input: string | URL | Request, init?: RequestInit) => {
      if (init?.method === "POST") return new Response("{}", { status: ++loads === 1 ? 500 : 200 });
      return new Response(JSON.stringify({ models: [qwen] }), { status: 200 });
    }) as typeof fetch;
    const { inner, calls } = counted();
    const provider = withLmStudioContext(inner, { fetch: send });
    expect(await ask(provider).catch((error: unknown) => (error as ModelError).kind)).toBe("needs_setup");
    await ask(provider);
    expect(loads).toBe(2);
    expect(calls).toEqual(["qwen/qwen3-8b"]);
  });

  it("calls an older LM Studio, or one not answering its list, as it is: the call says what's wrong", async () => {
    const { inner, calls } = counted();
    await ask(withLmStudioContext(inner, { fetch: lmStudio({ "GET http://127.0.0.1:1234/v1/models": { data: [{ id: "qwen/qwen3-8b" }] } }).send }));
    await ask(withLmStudioContext(inner, { fetch: lmStudio({}).send }));
    expect(calls).toHaveLength(2);
  });

  it("is compacted for the context it's loaded with, as Ollama's is", () => {
    expect(contextWindowOf("lmstudio", "qwen/qwen3-8b")).toEqual({ tokens: 32_768, known: true });
  });
});

describe("LM Studio's speed", () => {
  const sample = (seconds: number, tokensPerSecond: number | null) => ({ seconds, tokensPerSecond, place: null });
  it("is slow only from its own replies: 20 seconds or more, under 10 words a second", () => {
    expect(slowReplySecondsUnplaced({ "qwen/qwen3-8b": { samples: [sample(40, 4), sample(44, 5), sample(42, 4)] } }, "qwen/qwen3-8b")).toBe(42);
    expect(slowReplySecondsUnplaced({ "qwen/qwen3-8b": { samples: [sample(40, 25)] } }, "qwen/qwen3-8b")).toBeNull();
    expect(slowReplySecondsUnplaced({ "qwen/qwen3-8b": { samples: [sample(8, 3)] } }, "qwen/qwen3-8b")).toBeNull();
    expect(slowReplySecondsUnplaced({ "qwen3.5:9b": { samples: [sample(90, 2)] } }, "qwen/qwen3-8b")).toBeNull();
  });
});
