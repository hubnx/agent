import { describe, expect, it } from "vitest";
import { openAICompatibleProvider, requestBody, type OpenAICompatibleSettings } from "./openai-compatible.ts";
import { ModelError, type ModelEvent, type ModelRequest } from "./types.ts";

const secretKey = "sk-test-never-shown";

const request: ModelRequest = {
  model: "test-model",
  system: "You are hubnx Agent.",
  messages: [
    { role: "user", content: [{ type: "text", text: "What's the weather in Paris?" }] },
    { role: "assistant", text: "", toolCalls: [{ id: "call_1", name: "weather", input: { city: "Paris" } }] },
    { role: "tool", toolCallId: "call_1", toolName: "weather", output: "No connection", outcome: "failed" },
  ],
  tools: [{ name: "weather", description: "Today's weather", inputSchema: { type: "object", properties: { city: { type: "string" } } } }],
  maxOutputTokens: 1000,
};

/** A reply streamed the way OpenAI's Chat Completions documents it: one JSON chunk per event, then [DONE]. */
function sse(...chunks: unknown[]): string {
  return [...chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`), "data: [DONE]\n\n"].join("");
}

function fakeFetch(status: number, body: string, seen: { url?: string; init?: RequestInit } = {}): typeof fetch {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    seen.url = String(url);
    if (init) seen.init = init;
    return new Response(body, { status, headers: { "content-type": "text/event-stream" } });
  }) as typeof fetch;
}

function settings(fetchImplementation: typeof fetch, overrides: Partial<OpenAICompatibleSettings> = {}): OpenAICompatibleSettings {
  return { displayName: "Test", baseUrl: "https://example.test/v1", apiKey: secretKey, fetch: fetchImplementation, ...overrides };
}

async function events(provider: ReturnType<typeof openAICompatibleProvider>): Promise<ModelEvent[]> {
  const seen: ModelEvent[] = [];
  for await (const event of provider.stream(request)) seen.push(event);
  return seen;
}

const usageChunk = { choices: [], usage: { prompt_tokens: 120, completion_tokens: 30, prompt_tokens_details: { cached_tokens: 100 } } };

describe("openAICompatibleProvider", () => {
  it("streams text as it arrives, then done with the token counts", async () => {
    const body = sse(
      { choices: [{ delta: { content: "Hello" } }] },
      { choices: [{ delta: { content: " there" }, finish_reason: "stop" }] },
      usageChunk,
    );
    expect(await events(openAICompatibleProvider(settings(fakeFetch(200, body))))).toEqual([
      { type: "text", delta: "Hello" },
      { type: "text", delta: " there" },
      { type: "done", stopReason: "finished", usage: { inputTokens: 120, outputTokens: 30, cachedInputTokens: 100, cacheWriteInputTokens: null, reportedCostUsd: null } },
    ]);
  });

  it("assembles a tool call whose input arrives in pieces", async () => {
    const body = sse(
      { choices: [{ delta: { tool_calls: [{ index: 0, id: "call_9", function: { name: "weather", arguments: '{"ci' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'ty":"Paris"}' } }] }, finish_reason: "tool_calls" }] },
      usageChunk,
    );
    const seen = await events(openAICompatibleProvider(settings(fakeFetch(200, body))));
    expect(seen[0]).toEqual({ type: "tool_call", call: { id: "call_9", name: "weather", input: { city: "Paris" } } });
    expect(seen[1]).toMatchObject({ type: "done", stopReason: "tool_calls" });
  });

  it("reports a tool call with broken JSON input as bad, never as a call to run", async () => {
    const body = sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: "c", function: { name: "weather", arguments: "{city: Paris" } }] }, finish_reason: "tool_calls" }] }, usageChunk);
    const seen = await events(openAICompatibleProvider(settings(fakeFetch(200, body))));
    expect(seen[0]).toMatchObject({ type: "bad_tool_call", name: "weather", rawInput: "{city: Paris" });
  });

  it("never passes on a tool call from a reply cut off at its output limit, even one that parses", async () => {
    const body = sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: "c", function: { name: "weather", arguments: '{"city":"Paris"}' } }] }, finish_reason: "length" }] }, usageChunk);
    const seen = await events(openAICompatibleProvider(settings(fakeFetch(200, body))));
    expect(seen.map((event) => event.type)).toEqual(["bad_tool_call", "done"]);
    expect(seen.at(-1)).toMatchObject({ stopReason: "max_tokens" });
  });

  it("counts a reply with tool calls as tool_calls even when the runner says stop", async () => {
    const body = sse(
      { choices: [{ delta: { tool_calls: [{ index: 0, id: "c", function: { name: "weather", arguments: "{}" } }] }, finish_reason: "stop" }] },
      usageChunk,
    );
    const seen = await events(openAICompatibleProvider(settings(fakeFetch(200, body))));
    expect(seen.at(-1)).toMatchObject({ type: "done", stopReason: "tool_calls" });
  });

  it("treats a stream that stops with no finish reason as broken off, keeping the counts it saw", async () => {
    const body = sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: "c", function: { name: "weather", arguments: '{"city":"Paris"}' } }] } }] }, usageChunk);
    await expect(events(openAICompatibleProvider(settings(fakeFetch(200, body))))).rejects.toMatchObject({ kind: "network", usage: { inputTokens: 120 } });
  });

  it("refuses two tool calls under one index rather than merging them", async () => {
    const body = sse(
      { choices: [{ delta: { tool_calls: [{ index: 0, id: "a", function: { name: "list_inbox", arguments: "" } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, id: "b", function: { name: "send_email", arguments: '{"to":"x"}' } }] }, finish_reason: "tool_calls" }] },
      usageChunk,
    );
    await expect(events(openAICompatibleProvider(settings(fakeFetch(200, body))))).rejects.toMatchObject({ kind: "malformed_response" });
  });

  it("fails loudly when the reply says it made tool calls but sends none", async () => {
    const body = sse({ choices: [{ delta: {}, finish_reason: "tool_calls" }] }, usageChunk);
    await expect(events(openAICompatibleProvider(settings(fakeFetch(200, body))))).rejects.toMatchObject({ kind: "malformed_response", usage: { inputTokens: 120 } });
  });

  it("counts whatever the total holds beyond the input as output, in case reasoning sits outside completion_tokens", async () => {
    const body = sse({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] }, { choices: [], usage: { prompt_tokens: 47, completion_tokens: 1, total_tokens: 259 } });
    const seen = await events(openAICompatibleProvider(settings(fakeFetch(200, body))));
    expect(seen.at(-1)).toMatchObject({ usage: { inputTokens: 47, outputTokens: 212 } });
  });

  it("keeps DeepSeek's reasoning in the turn's record and sends it back, as a tool conversation requires", async () => {
    const body = sse(
      { choices: [{ delta: { reasoning_content: "The user wants " } }] },
      { choices: [{ delta: { reasoning_content: "the weather." } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "weather", arguments: '{"city":"Paris"}' } }] }, finish_reason: "tool_calls" }] },
      usageChunk,
    );
    const done = (await events(openAICompatibleProvider(settings(fakeFetch(200, body))))).at(-1);
    expect(done).toMatchObject({ replay: { format: "chat-completions", reasoningContent: "The user wants the weather." } });
    const sent = requestBody(settings(fakeFetch(200, "")), {
      ...request,
      messages: [{ role: "assistant", text: "", toolCalls: [{ id: "c1", name: "weather", input: { city: "Paris" } }], replay: { format: "chat-completions", reasoningContent: "The user wants the weather." } }],
    });
    expect((sent.messages as unknown[])[1]).toMatchObject({ role: "assistant", reasoning_content: "The user wants the weather." });
  });

  it("leaves out an assistant turn with neither words nor calls, which strict servers refuse", () => {
    const sent = requestBody(settings(fakeFetch(200, "")), { ...request, messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }, { role: "assistant", text: "", toolCalls: [] }] });
    expect((sent.messages as { role: string }[]).map((message) => message.role)).toEqual(["system", "user"]);
  });

  it("sends a held-back call too, so its error answer has a call to answer", () => {
    const sent = requestBody(settings(fakeFetch(200, "")), {
      ...request,
      messages: [{ role: "assistant", text: "", toolCalls: [], heldBackCalls: [{ id: "bad1", name: "weather", rawInput: "{city: Paris" }] }],
    });
    expect((sent.messages as unknown[])[1]).toMatchObject({ tool_calls: [{ id: "bad1", function: { name: "weather", arguments: "{}" } }] });
  });

  it("passes on the cost OpenRouter reports", async () => {
    const body = sse({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] }, { choices: [], usage: { prompt_tokens: 1, completion_tokens: 1, cost: 0.0012 } });
    const seen = await events(openAICompatibleProvider(settings(fakeFetch(200, body))));
    expect(seen.at(-1)).toMatchObject({ usage: { reportedCostUsd: 0.0012 } });
  });

  it("takes the thinking as the reply when a model leaves its words empty (Qwen 3.5 on Ollama, ollama#18916)", async () => {
    const left = sse({ choices: [{ delta: { content: "", reasoning: "It's 4" }, finish_reason: null }] }, { choices: [{ delta: { content: "", reasoning: "." }, finish_reason: "stop" }] }, usageChunk);
    const seen = await events(openAICompatibleProvider({ ...settings(fakeFetch(200, left)), answerFromThinking: true }));
    expect(seen.filter((event) => event.type === "text")).toEqual([{ type: "text", delta: "It's 4." }]);
    // Thinking beside words stays the model's own.
    const both = sse({ choices: [{ delta: { content: "4", reasoning: "Adding up" }, finish_reason: "stop" }] }, usageChunk);
    expect((await events(openAICompatibleProvider(settings(fakeFetch(200, both))))).filter((event) => event.type === "text")).toEqual([{ type: "text", delta: "4" }]);
  });

  it("fails loudly when a reply carries no token counts, so no spending goes uncounted", async () => {
    const body = sse({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] });
    await expect(events(openAICompatibleProvider(settings(fakeFetch(200, body))))).rejects.toMatchObject({ kind: "malformed_response" });
  });

  it.each([
    [401, "auth"],
    [403, "auth"],
    [429, "rate_limited"],
    [500, "overloaded"],
    [529, "overloaded"],
    [400, "bad_request"],
  ])("maps HTTP %i to %s, keeping the provider's words and never the key", async (status, kind) => {
    const failure = events(openAICompatibleProvider(settings(fakeFetch(status, '{"error":{"message":"Invalid model"}}'))));
    await expect(failure).rejects.toBeInstanceOf(ModelError);
    const error = (await failure.catch((caught: unknown) => caught)) as ModelError;
    expect(error.kind).toBe(kind);
    expect(error.status).toBe(status);
    expect(error.message).toContain("Invalid model");
    expect(error.message).not.toContain(secretKey);
  });

  it("reports a cancelled request as cancelled, not as a network failure", async () => {
    const controller = new AbortController();
    controller.abort();
    const refusing = (async () => {
      throw new DOMException("aborted", "AbortError");
    }) as typeof fetch;
    const stream = openAICompatibleProvider(settings(refusing)).stream({ ...request, signal: controller.signal });
    await expect((async () => { for await (const _ of stream) { /* drain */ } })()).rejects.toMatchObject({ kind: "cancelled" });
  });

  it("sends the key, the tools, the token limit and the usage request", async () => {
    const seen: { url?: string; init?: RequestInit } = {};
    await events(openAICompatibleProvider(settings(fakeFetch(200, sse({ choices: [{ delta: {}, finish_reason: "stop" }] }, usageChunk), seen))));
    expect(seen.url).toBe("https://example.test/v1/chat/completions");
    expect((seen.init?.headers as Record<string, string>).authorization).toBe(`Bearer ${secretKey}`);
    const body = JSON.parse(String(seen.init?.body));
    expect(body).toMatchObject({ model: "test-model", stream: true, stream_options: { include_usage: true }, max_tokens: 1000 });
    expect(body.tools[0]).toEqual({ type: "function", function: { name: "weather", description: "Today's weather", parameters: request.tools[0]!.inputSchema } });
  });

  it("sends no authorization header to a local runner without a key", async () => {
    const seen: { url?: string; init?: RequestInit } = {};
    const noKey = settings(fakeFetch(200, sse({ choices: [{ delta: {}, finish_reason: "stop" }] }, usageChunk), seen));
    const { apiKey: _, ...local } = noKey;
    await events(openAICompatibleProvider(local));
    expect(seen.init?.headers as Record<string, string>).not.toHaveProperty("authorization");
  });
});

describe("requestBody", () => {
  const body = requestBody(settings(fakeFetch(200, "")), request) as { messages: Record<string, unknown>[] } & Record<string, unknown>;

  it("puts the system prompt first and sends a text-only turn as a plain string", () => {
    expect(body.messages[0]).toEqual({ role: "system", content: "You are hubnx Agent." });
    expect(body.messages[1]).toEqual({ role: "user", content: "What's the weather in Paris?" });
  });

  it("replays an assistant's tool call with its input as a JSON string", () => {
    expect(body.messages[2]).toEqual({
      role: "assistant",
      content: null,
      tool_calls: [{ id: "call_1", type: "function", function: { name: "weather", arguments: '{"city":"Paris"}' } }],
    });
  });

  it("says in words that a tool failed, since the format has no failure flag", () => {
    expect(body.messages[3]).toEqual({ role: "tool", tool_call_id: "call_1", content: "The tool failed: No connection" });
  });

  it("sends an image as a data URL", () => {
    const withImage = requestBody(settings(fakeFetch(200, "")), {
      ...request,
      messages: [{ role: "user", content: [{ type: "text", text: "What is this?" }, { type: "image", mediaType: "image/png", base64: "AAAA" }] }],
    }) as { messages: { content: unknown }[] };
    expect(withImage.messages[1]!.content).toEqual([
      { type: "text", text: "What is this?" },
      { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } },
    ]);
  });
});

// OpenRouter's web search server tool (docs/decisions/v1-step2.md › 2c), from its server-tool docs' shapes.
describe("web search through OpenRouter", () => {
  const searching = { ...request, webSearch: { maxUses: 6 } };

  it("offers its server tool, capped by max_tool_calls, only where the service has it", () => {
    const body = requestBody({ ...settings(fakeFetch(200, "")), webSearch: true }, searching);
    expect(body["tools"]).toContainEqual({ type: "openrouter:web_search" });
    expect(body["max_tool_calls"]).toBe(6);
    expect(JSON.stringify(requestBody(settings(fakeFetch(200, "")), searching))).not.toContain("openrouter:web_search");
  });

  it("searches by words alone, with Exa, where only stored copies may be read", () => {
    const body = requestBody({ ...settings(fakeFetch(200, "")), webSearch: true }, { ...request, webSearch: { maxUses: 6, storedOnly: true } });
    expect(body["tools"]).toContainEqual({ type: "openrouter:web_search", parameters: { engine: "exa" } });
  });

  it("reports the searches it ran and the pages the reply cites", async () => {
    const body = sse(
      { choices: [{ delta: { content: "Trains run hourly.", annotations: [{ type: "url_citation", url_citation: { url: "https://cp.pt/en", title: "CP", start_index: 0, end_index: 6 } }] }, finish_reason: "stop" }] },
      { choices: [], usage: { prompt_tokens: 100, completion_tokens: 10, cost: 0.012, server_tool_use_details: { web_search_requests: 2 } } },
    );
    const seen = await events(openAICompatibleProvider({ ...settings(fakeFetch(200, body)), webSearch: true }));
    expect(seen.filter((event) => event.type === "web_search")).toHaveLength(2);
    expect(seen.filter((event) => event.type === "source")).toEqual([{ type: "source", url: "https://cp.pt/en", title: "CP" }]);
    expect(seen.at(-1)).toMatchObject({ type: "done", usage: { webSearches: 2, reportedCostUsd: 0.012 } });
  });
});
