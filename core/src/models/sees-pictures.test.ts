// Whether the chosen AI can read a picture, found out before a message with one is sent (docs/decisions/0.3-features.md
// › 1), against stand-ins for each service's own answer: no test reaches a real service.
import { describe, expect, it } from "vitest";
import { cannotSeePicturesWords, pictureRefusal, seesPictures } from "./sees-pictures.ts";
import { ModelError, type Message } from "./types.ts";

type Asked = { readonly url: string; readonly method: string; readonly body: unknown };

/** A stand-in for the services: each address answers what's given, anything else is a 404; every request is kept. */
function services(routes: Readonly<Record<string, unknown>>) {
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

const nowhere = services({});
const ollamaShow = (capabilities?: unknown) => ({ "POST http://127.0.0.1:11434/api/show": capabilities === undefined ? { details: {} } : { capabilities } });
const openRouterList = (models: object[]) => ({ "GET https://openrouter.ai/api/v1/models": { data: models } });
const priced = { pricing: { prompt: "0.000001", completion: "0.000002" } };

describe("the services that read pictures on every model they offer", () => {
  it.each(["chatgpt", "openai"] as const)("%s: yes, including GPT-6 and later, without asking anyone", async (route) => {
    for (const model of ["gpt-6", "gpt-6.2-sol", "gpt-6-luna", "gpt-5.5"]) expect(await seesPictures(route, model, { fetch: nowhere.send })).toBe("yes");
    expect(nowhere.asked).toEqual([]);
  });

  it("Anthropic: yes, without asking anyone", async () => {
    expect(await seesPictures("anthropic", "claude-opus-5-5", { fetch: nowhere.send })).toBe("yes");
    expect(nowhere.asked).toEqual([]);
  });
});

describe("OpenRouter's models", () => {
  const list = openRouterList([
    { id: "openai/gpt-6.2-sol", name: "GPT-6.2 Sol", ...priced, architecture: { input_modalities: ["text", "image", "file"] } },
    { id: "deepseek/deepseek-v4", name: "DeepSeek V4", ...priced, architecture: { input_modalities: ["text"] } },
    { id: "some/no-architecture", name: "No architecture", ...priced },
  ]);

  it("see pictures when the catalog lists image input for the model, and don't when it lists text only", async () => {
    const { send } = services(list);
    expect(await seesPictures("openrouter", "openai/gpt-6.2-sol", { fetch: send })).toBe("yes");
    expect(await seesPictures("openrouter", "deepseek/deepseek-v4", { fetch: send })).toBe("no");
  });

  it("are tried when the catalog doesn't have the model, doesn't say, or can't be reached", async () => {
    const { send } = services(list);
    expect(await seesPictures("openrouter", "some/unlisted", { fetch: send })).toBe("unknown");
    expect(await seesPictures("openrouter", "some/no-architecture", { fetch: send })).toBe("unknown");
    expect(await seesPictures("openrouter", "openai/gpt-6.2-sol", { fetch: services({}).send })).toBe("unknown");
  });
});

describe("Ollama's models", () => {
  it("see pictures when /api/show lists vision among the model's capabilities", async () => {
    const { send, asked } = services(ollamaShow(["completion", "vision", "tools"]));
    expect(await seesPictures("ollama", "qwen3.5:9b", { fetch: send })).toBe("yes");
    expect(asked).toEqual([{ url: "http://127.0.0.1:11434/api/show", method: "POST", body: { model: "qwen3.5:9b" } }]);
  });

  it("don't when it lists capabilities without vision", async () => {
    expect(await seesPictures("ollama", "qwen3.5:4b", { fetch: services(ollamaShow(["completion", "tools"])).send })).toBe("no");
  });

  it("are tried when Ollama is too old to list capabilities, doesn't know the model, or isn't running", async () => {
    expect(await seesPictures("ollama", "m", { fetch: services(ollamaShow()).send })).toBe("unknown");
    expect(await seesPictures("ollama", "m", { fetch: services({}).send })).toBe("unknown");
    expect(await seesPictures("ollama", "m", { fetch: (async () => Promise.reject(new Error("ECONNREFUSED"))) as typeof fetch })).toBe("unknown");
  });
});

describe("LM Studio's models", () => {
  const model = (key: string, capabilities: object) => ({ type: "llm", key, display_name: key, max_context_length: 131_072, capabilities, loaded_instances: [] });
  const list = { "GET http://127.0.0.1:1234/api/v1/models": { models: [model("google/gemma-4", { vision: true, trained_for_tool_use: true }), model("qwen/qwen3-8b", { vision: false, trained_for_tool_use: true }), model("older/says-nothing", {})] } };

  it("see pictures when its model list says vision, and don't when it says not", async () => {
    const { send } = services(list);
    expect(await seesPictures("lmstudio", "google/gemma-4", { fetch: send })).toBe("yes");
    expect(await seesPictures("lmstudio", "qwen/qwen3-8b", { fetch: send })).toBe("no");
  });

  it("are tried when the list doesn't say, doesn't have the model, or LM Studio isn't running", async () => {
    const { send } = services(list);
    expect(await seesPictures("lmstudio", "older/says-nothing", { fetch: send })).toBe("unknown");
    expect(await seesPictures("lmstudio", "not/there", { fetch: send })).toBe("unknown");
    expect(await seesPictures("lmstudio", "google/gemma-4", { fetch: services({}).send })).toBe("unknown");
  });
});

describe("any other service", () => {
  it("is tried, never asked: a refusal is what tells", async () => {
    for (const route of ["xai", "deepseek", "mistral", "groq"] as const) expect(await seesPictures(route, "some-model", { fetch: nowhere.send })).toBe("unknown");
    expect(nowhere.asked).toEqual([]);
  });
});

describe("a call refused over a picture", () => {
  const picture: Message = { role: "user", content: [{ type: "text", text: "What is this?" }, { type: "image", mediaType: "image/png", base64: "AAAA" }] };
  const words: Message = { role: "user", content: [{ type: "text", text: "Hello" }] };
  const refused = (kind: ConstructorParameters<typeof ModelError>[0]["kind"]) => new ModelError({ kind, provider: "DeepSeek", message: "unknown variant `image_url`" });

  it("is a request the service called wrong, whose newest message carried a picture", () => {
    expect(pictureRefusal(refused("bad_request"), [words, picture])).toBe(true);
  });

  it("is not any other failure with a picture in it, a request without one, or a call past its first round", () => {
    expect(pictureRefusal(refused("auth"), [picture])).toBe(false);
    expect(pictureRefusal(refused("bad_request"), [picture, words])).toBe(false);
    const toolResult: Message = { role: "tool", toolCallId: "c1", toolName: "read_file", output: "x", outcome: "succeeded" };
    expect(pictureRefusal(refused("bad_request"), [picture, toolResult])).toBe(false);
  });

  it("is told in the person's words", () => {
    expect(cannotSeePicturesWords).toBe("This AI can't see pictures. Choose one that can in Settings, or describe it.");
  });
});
