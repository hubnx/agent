// The streams here follow the format Anthropic documents for the Messages API (event: <type>, data: <json>).
// None is recorded from the live API yet: no key on this Mac. The first live check replaces one with a recording.

import { describe, expect, it } from "vitest";
import { anthropicProvider, requestBody, toWireMessages } from "./anthropic.ts";
import { type ModelEvent, type ModelRequest } from "./types.ts";

const secretKey = "sk-ant-test-never-shown";

const request: ModelRequest = {
  model: "claude-opus-5-5",
  system: "You are hubnx Agent.",
  messages: [{ role: "user", content: [{ type: "text", text: "What's the weather in Paris?" }] }],
  tools: [{ name: "weather", description: "Today's weather", inputSchema: { type: "object", properties: { city: { type: "string" } } } }],
  maxOutputTokens: 1000,
};

function sse(...events: { type: string; [field: string]: unknown }[]): string {
  return events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("");
}

const start = (usage: Record<string, number> = { input_tokens: 10, output_tokens: 1 }) => ({ type: "message_start", message: { id: "msg_1", model: "claude-opus-5-5", usage } });
const stop = (stopReason: string, outputTokens = 25) => [
  { type: "message_delta", delta: { stop_reason: stopReason }, usage: { output_tokens: outputTokens } },
  { type: "message_stop" },
];
const textBlock = (index: number, ...pieces: string[]) => [
  { type: "content_block_start", index, content_block: { type: "text", text: "" } },
  ...pieces.map((text) => ({ type: "content_block_delta", index, delta: { type: "text_delta", text } })),
  { type: "content_block_stop", index },
];
const toolBlock = (index: number, id: string, ...pieces: string[]) => [
  { type: "content_block_start", index, content_block: { type: "tool_use", id, name: "weather", input: {} } },
  ...pieces.map((partial_json) => ({ type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json } })),
  { type: "content_block_stop", index },
];
// Current models hide their reasoning by default: the block streams no text, only its signature.
const thinkingBlock = (index: number) => [
  { type: "content_block_start", index, content_block: { type: "thinking", thinking: "" } },
  { type: "content_block_delta", index, delta: { type: "signature_delta", signature: "sig-abc" } },
  { type: "content_block_stop", index },
];

function fakeFetch(status: number, body: string, seen: { url?: string; init?: RequestInit } = {}): typeof fetch {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    seen.url = String(url);
    if (init) seen.init = init;
    return new Response(body, { status, headers: { "content-type": "text/event-stream" } });
  }) as typeof fetch;
}

async function events(body: string, status = 200, seen: { url?: string; init?: RequestInit } = {}): Promise<ModelEvent[]> {
  const collected: ModelEvent[] = [];
  for await (const event of anthropicProvider({ apiKey: secretKey, fetch: fakeFetch(status, body, seen) }).stream(request)) collected.push(event);
  return collected;
}

describe("anthropicProvider", () => {
  it("streams text as it arrives, then done with the counts and the turn's record", async () => {
    const body = sse(start({ input_tokens: 10, cache_read_input_tokens: 100, cache_creation_input_tokens: 20, output_tokens: 1 }), ...textBlock(0, "Hello", " there"), ...stop("end_turn"));
    expect(await events(body)).toEqual([
      { type: "text", delta: "Hello" },
      { type: "text", delta: " there" },
      {
        type: "done",
        stopReason: "finished",
        // Anthropic's input_tokens leaves out cache reads and writes; ours counts every input token.
        usage: { inputTokens: 130, outputTokens: 25, cachedInputTokens: 100, cacheWriteInputTokens: 20, reportedCostUsd: null },
        replay: { format: "anthropic-messages", content: [{ type: "text", text: "Hello there" }] },
      },
    ]);
  });

  it("assembles a tool call and keeps the reasoning block, signature included, for the next turn", async () => {
    const body = sse(start(), ...thinkingBlock(0), ...toolBlock(1, "toolu_1", '{"ci', 'ty": "Paris"}'), ...stop("tool_use"));
    const seen = await events(body);
    expect(seen.slice(0, -1)).toEqual([{ type: "tool_call", call: { id: "toolu_1", name: "weather", input: { city: "Paris" } } }]);
    expect(seen.at(-1)).toMatchObject({
      stopReason: "tool_calls",
      replay: {
        content: [
          { type: "thinking", thinking: "", signature: "sig-abc" },
          { type: "tool_use", id: "toolu_1", name: "weather", input: { city: "Paris" } },
        ],
      },
    });
  });

  it("never passes on a call from a reply cut off at its output limit, even one that parses", async () => {
    const body = sse(start(), ...toolBlock(0, "toolu_2", '{"city": "Par'), ...toolBlock(1, "toolu_3", '{"city": "Rome"}'), ...stop("max_tokens"));
    const seen = await events(body);
    expect(seen.filter((event) => event.type === "bad_tool_call").map((event) => event.id)).toEqual(["toolu_2", "toolu_3"]);
    expect(seen.some((event) => event.type === "tool_call")).toBe(false);
    // The record still needs an object for each call; the loop answers both with errors.
    expect(seen.at(-1)).toMatchObject({ stopReason: "max_tokens", replay: { content: [{ input: {} }, { input: {} }] } });
  });

  it("turns input that isn't valid JSON into a bad call", async () => {
    const seen = await events(sse(start(), ...toolBlock(0, "toolu_4", "{city: Paris}"), ...stop("tool_use")));
    expect(seen[0]).toMatchObject({ type: "bad_tool_call", id: "toolu_4", rawInput: "{city: Paris}", problem: "The tool call's input wasn't valid JSON" });
  });

  it("reports a refusal that came before any output", async () => {
    const seen = await events(sse(start(), ...stop("refusal", 0)));
    expect(seen).toEqual([expect.objectContaining({ type: "done", stopReason: "refused", replay: { format: "anthropic-messages", content: [] } })]);
  });

  it("ignores keep-alives and event types newer than our pinned version", async () => {
    const seen = await events(sse(start(), { type: "ping" }, { type: "something_new" }, ...textBlock(0, "ok"), ...stop("end_turn")));
    expect(seen.map((event) => event.type)).toEqual(["text", "done"]);
  });

  it("maps an error streamed mid-reply to a kind the person can act on", async () => {
    const body = sse(start(), ...textBlock(0, "Hal"), { type: "error", error: { type: "overloaded_error", message: "Overloaded" } });
    await expect(events(body)).rejects.toMatchObject({ kind: "overloaded", message: "Anthropic: Overloaded" });
  });

  it("fails loudly when the stream ends before the reply does", async () => {
    await expect(events(sse(start(), ...textBlock(0, "Hal")))).rejects.toMatchObject({ kind: "network" });
  });

  it("fails loudly on a change it doesn't know, since the turn's record would be wrong", async () => {
    const body = sse(start(), { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }, { type: "content_block_delta", index: 0, delta: { type: "mystery_delta" } });
    await expect(events(body)).rejects.toMatchObject({ kind: "malformed_response" });
  });

  it("fails loudly on a stop reason it doesn't handle yet, keeping the counts so the cap still sees the spend", async () => {
    const full = start({ input_tokens: 900_000, output_tokens: 1 });
    await expect(events(sse(full, ...stop("model_context_window_exceeded")))).rejects.toMatchObject({ kind: "malformed_response", usage: { inputTokens: 900_000 } });
  });

  it("keeps the counts seen so far when an error is streamed mid-reply", async () => {
    const body = sse(start({ input_tokens: 5_000, output_tokens: 1 }), ...textBlock(0, "Hal"), { type: "error", error: { type: "overloaded_error", message: "Overloaded" } });
    await expect(events(body)).rejects.toMatchObject({ kind: "overloaded", usage: { inputTokens: 5_000 } });
  });

  it("fails loudly when the reply carries no token counts", async () => {
    await expect(events(sse({ type: "message_start", message: {} }, ...stop("end_turn")))).rejects.toMatchObject({ kind: "malformed_response" });
  });

  it.each([
    [401, "auth"],
    [402, "billing"],
    [404, "bad_request"],
    [429, "rate_limited"],
    [529, "overloaded"],
  ])("maps HTTP %i to %s, without the key in the message", async (status, kind) => {
    const failure = events('{"type":"error","error":{"type":"x","message":"nope"}}', status);
    await expect(failure).rejects.toMatchObject({ kind, status });
    await expect(failure).rejects.not.toThrow(secretKey);
  });

  it("sends the key, the pinned version, the tools and the cache request", async () => {
    const seen: { url?: string; init?: RequestInit } = {};
    await events(sse(start(), ...stop("end_turn")), 200, seen);
    expect(seen.url).toBe("https://api.anthropic.com/v1/messages");
    expect(seen.init?.headers).toMatchObject({ "x-api-key": secretKey, "anthropic-version": "2026-10-21" });
    expect(JSON.parse(String(seen.init?.body))).toEqual({
      model: "claude-opus-5-5",
      max_tokens: 1000,
      stream: true,
      system: "You are hubnx Agent.",
      messages: [{ role: "user", content: [{ type: "text", text: "What's the weather in Paris?" }] }],
      tools: [{ name: "weather", description: "Today's weather", input_schema: { type: "object", properties: { city: { type: "string" } } } }],
      cache_control: { type: "ephemeral" },
    });
  });

  it("leaves out an empty system prompt and an empty tool list", () => {
    const body = requestBody({ ...request, system: "", tools: [] });
    expect(body).not.toHaveProperty("system");
    expect(body).not.toHaveProperty("tools");
  });
});

describe("toWireMessages", () => {
  const replayed = [
    { type: "thinking", thinking: "", signature: "sig-1" },
    { type: "tool_use", id: "toolu_a", name: "weather", input: { city: "Paris" } },
    { type: "tool_use", id: "toolu_b", name: "weather", input: { city: "Rome" } },
  ];

  it("sends Anthropic's own record of a turn back unchanged, and one turn's tool results in one message", () => {
    expect(
      toWireMessages([
        { role: "user", content: [{ type: "text", text: "Paris and Rome?" }] },
        { role: "assistant", text: "", toolCalls: [], replay: { format: "anthropic-messages", content: replayed } },
        { role: "tool", toolCallId: "toolu_a", toolName: "weather", output: "Sunny", outcome: "succeeded" },
        { role: "tool", toolCallId: "toolu_b", toolName: "weather", output: "No connection", outcome: "failed" },
      ]),
    ).toEqual([
      { role: "user", content: [{ type: "text", text: "Paris and Rome?" }] },
      { role: "assistant", content: replayed },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "toolu_a", content: "Sunny" },
          { type: "tool_result", tool_use_id: "toolu_b", content: "No connection", is_error: true },
        ],
      },
    ]);
  });

  it("puts tool results first in their message, before words the person sent in between", () => {
    expect(
      toWireMessages([
        { role: "assistant", text: "", toolCalls: [{ id: "toolu_a", name: "weather", input: {} }] },
        { role: "user", content: [{ type: "text", text: "Also check Rome" }] },
        { role: "tool", toolCallId: "toolu_a", toolName: "weather", output: "Sunny", outcome: "succeeded" },
      ])[1],
    ).toEqual({ role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_a", content: "Sunny" }, { type: "text", text: "Also check Rome" }] });
  });

  it("sends a held-back call from another provider's turn with an empty input, so its error answer has a call", () => {
    expect(toWireMessages([{ role: "assistant", text: "", toolCalls: [], heldBackCalls: [{ id: "c9", name: "weather", rawInput: "{bad" }] }])).toEqual([
      { role: "assistant", content: [{ type: "tool_use", id: "c9", name: "weather", input: {} }] },
    ]);
  });

  it("rebuilds a turn another provider wrote from its text and calls", () => {
    expect(
      toWireMessages([{ role: "assistant", text: "Checking.", toolCalls: [{ id: "call_1", name: "weather", input: { city: "Oslo" } }] }]),
    ).toEqual([
      { role: "assistant", content: [{ type: "text", text: "Checking." }, { type: "tool_use", id: "call_1", name: "weather", input: { city: "Oslo" } }] },
    ]);
  });

  it("skips empty turns, which the API refuses, and sends images as base64", () => {
    expect(
      toWireMessages([
        { role: "user", content: [{ type: "text", text: "Look" }, { type: "image", mediaType: "image/png", base64: "iVBOR" }] },
        { role: "assistant", text: "", toolCalls: [], replay: { format: "anthropic-messages", content: [] } },
        { role: "user", content: [{ type: "text", text: "" }, { type: "text", text: "Well?" }] },
      ]),
    ).toEqual([
      {
        role: "user",
        content: [
          { type: "text", text: "Look" },
          { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBOR" } },
          { type: "text", text: "Well?" },
        ],
      },
    ]);
  });
});

// Web search through Anthropic's own tool (docs/decisions/v1-step2.md › 2c), from its web search tool's documented stream.
describe("web search on the Messages API", () => {
  it("offers the server tool with a cap on the searches", () => {
    expect(requestBody({ ...request, webSearch: { maxUses: 4 } })["tools"]).toContainEqual({ type: "web_search_20250305", name: "web_search", max_uses: 4 });
    expect(JSON.stringify(requestBody(request))).not.toContain("web_search");
  });

  it("reports the search, the pages its text cites and the searches billed, and keeps the search whole for the next call", async () => {
    const results = { type: "web_search_tool_result", tool_use_id: "srvtoolu_1", content: [{ type: "web_search_result", url: "https://cp.pt/en", title: "CP", encrypted_content: "opaque" }] };
    const seen = await events(
      sse(
        start(),
        { type: "content_block_start", index: 0, content_block: { type: "server_tool_use", id: "srvtoolu_1", name: "web_search", input: {} } },
        { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"query":"porto trains"}' } },
        { type: "content_block_stop", index: 0 },
        { type: "content_block_start", index: 1, content_block: results },
        { type: "content_block_stop", index: 1 },
        { type: "content_block_start", index: 2, content_block: { type: "text", text: "", citations: [] } },
        { type: "content_block_delta", index: 2, delta: { type: "citations_delta", citation: { type: "web_search_result_location", url: "https://cp.pt/en", title: "CP", cited_text: "Trains run hourly", encrypted_index: "x" } } },
        { type: "content_block_delta", index: 2, delta: { type: "text_delta", text: "Trains run hourly." } },
        { type: "content_block_stop", index: 2 },
        { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 30, server_tool_use: { web_search_requests: 1 } } },
        { type: "message_stop" },
      ),
    );
    expect(seen.filter((event) => event.type === "web_search")).toHaveLength(1);
    expect(seen.filter((event) => event.type === "source")).toEqual([{ type: "source", url: "https://cp.pt/en", title: "CP" }]);
    const done = seen.at(-1) as Extract<ModelEvent, { type: "done" }>;
    expect(done.usage.webSearches).toBe(1);
    expect(done.replay).toMatchObject({ content: [{ type: "server_tool_use", input: { query: "porto trains" } }, results, { type: "text", text: "Trains run hourly." }] });
  });

  it("says a paused reply is paused, for the next call to go on with it", async () => {
    const seen = await events(sse(start(), ...textBlock(0, "Looking"), ...stop("pause_turn")));
    expect(seen.at(-1)).toMatchObject({ type: "done", stopReason: "paused" });
  });
});

// The refusal and the setting that answers it, as Anthropic documents them (Preserved thinking › Fix "bound to a
// different conversation", read 2026-12-29).
describe("a conversation whose tools, instructions or earlier messages had changed", () => {
  const refusal = (message: string) => JSON.stringify({ type: "error", error: { type: "invalid_request_error", message } });
  const bound = refusal("messages.1.content.0: Invalid `signature` in `thinking` block. The block is bound to a different conversation. Remove the block, or set `thinking.block_binding.prefix_mismatch_behavior` to \"drop_block\".");
  const answered = sse(start(), ...textBlock(0, "Here it is."), ...stop("end_turn"));
  const dropping = { type: "adaptive", block_binding: { prefix_mismatch_behavior: "drop_block" } };

  /** Answers each call in turn, the last answer for all that follow, and keeps what each was sent. */
  function answering(...answers: readonly (readonly [status: number, body: string])[]) {
    const calls: { readonly headers: Headers; readonly body: Record<string, unknown> }[] = [];
    const provider = anthropicProvider({
      apiKey: secretKey,
      fetch: (async (_url: string | URL | Request, init?: RequestInit) => {
        const [status, body] = answers[Math.min(calls.length, answers.length - 1)]!;
        calls.push({ headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) as Record<string, unknown> });
        return new Response(body, { status });
      }) as typeof fetch,
    });
    const ask = async (model = request.model) => {
      let text = "";
      for await (const event of provider.stream({ ...request, model })) if (event.type === "text") text += event.delta;
      return text;
    };
    return { calls, ask };
  }

  it("is sent again without the reasoning that no longer fits, and so is every later call of that model", async () => {
    const { calls, ask } = answering([400, bound], [200, answered]);
    expect(await ask()).toBe("Here it is.");
    expect(await ask()).toBe("Here it is.");
    expect(await ask("claude-haiku-5-5")).toBe("Here it is.");
    expect(calls.map((call) => call.headers.get("anthropic-beta"))).toEqual([null, "thinking-binding-controls-2026-08-01", "thinking-binding-controls-2026-08-01", null]);
    expect(calls.map((call) => call.body["thinking"])).toEqual([undefined, dropping, dropping, undefined]);
    expect(calls.map((call) => call.headers.get("x-api-key"))).toEqual([secretKey, secretKey, secretKey, secretKey]);
    // Nothing else of the request changes.
    const { thinking: _thinking, ...rest } = calls[1]!.body;
    expect(rest).toEqual(calls[0]!.body);
  });

  it("sends each of two calls refused at once again, once", async () => {
    const { calls, ask } = answering([400, bound], [400, bound], [200, answered]);
    expect(await Promise.all([ask(), ask()])).toEqual(["Here it is.", "Here it is."]);
    expect(calls.map((call) => call.body["thinking"])).toEqual([undefined, undefined, dropping, dropping]);
  });

  it("cost nothing when Anthropic itself says it's too busy, and only in its own words", async () => {
    const overloaded = JSON.stringify({ type: "error", error: { type: "overloaded_error", message: "Overloaded" }, request_id: "req_1" });
    await expect(answering([529, overloaded]).ask()).rejects.toMatchObject({ kind: "overloaded", unbilled: true });
    for (const other of [[529, "Site is overloaded"], [503, overloaded], [529, refusal("Overloaded")]] as const) {
      await expect(answering(other).ask()).rejects.toMatchObject({ kind: "overloaded", unbilled: false });
    }
  });

  it("is never called free once it was sent twice: what the first request cost isn't known", async () => {
    const tooMany = [429, refusal("Too many requests")] as const;
    await expect(answering(tooMany).ask()).rejects.toMatchObject({ kind: "rate_limited", unbilled: true });
    await expect(answering([400, bound], tooMany).ask()).rejects.toMatchObject({ kind: "rate_limited", unbilled: false });
  });

  it("is told as it is when it's refused again, and no other refusal is sent twice", async () => {
    const again = answering([400, bound]);
    await expect(again.ask()).rejects.toMatchObject({ kind: "bad_request", status: 400 });
    expect(again.calls).toHaveLength(2);
    const other = answering([400, refusal("messages.1.content.0: Invalid `signature` in `thinking` block")]);
    await expect(other.ask()).rejects.toMatchObject({ kind: "bad_request", status: 400 });
    expect(other.calls).toHaveLength(1);
  });
});
