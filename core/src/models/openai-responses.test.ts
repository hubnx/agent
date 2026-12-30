// The streams here follow the event shapes in OpenAI's Responses API reference. None is recorded from the live
// API yet: no key on this Mac. The first live check replaces one with a recording.

import { describe, expect, it } from "vitest";
import { openAIResponsesProvider, requestBody, toWireInput, type OpenAIResponsesSettings } from "./openai-responses.ts";
import type { ModelEvent, ModelRequest } from "./types.ts";

const secretKey = "sk-proj-test-never-shown";

const request: ModelRequest = {
  model: "gpt-6.1-sol",
  system: "You are hubnx Agent.",
  messages: [{ role: "user", content: [{ type: "text", text: "Weather in Paris?" }] }],
  tools: [{ name: "get_weather", description: "Current weather", inputSchema: { type: "object", properties: { location: { type: "string" } } } }],
  maxOutputTokens: 25_000,
};

function sse(...events: { type: string; [field: string]: unknown }[]): string {
  return events.map((event, sequence_number) => `event: ${event.type}\ndata: ${JSON.stringify({ ...event, sequence_number })}\n\n`).join("");
}

const usage = { input_tokens: 12_000, input_tokens_details: { cached_tokens: 4_000, cache_write_tokens: 7_000 }, output_tokens: 23, output_tokens_details: { reasoning_tokens: 10 }, total_tokens: 12_023 };
const completed = (output: unknown[], extra: Record<string, unknown> = {}) => ({ type: "response.completed", response: { status: "completed", output, usage, ...extra } });
const reasoning = { type: "reasoning", id: "rs_1", summary: [], encrypted_content: "gAAAA-opaque" };
const call = { type: "function_call", id: "fc_1", call_id: "call_1", name: "get_weather", arguments: '{"location":"Paris, France"}', status: "completed" };
const toolTurn = [
  { type: "response.created", response: { status: "in_progress", usage: null } },
  { type: "response.output_item.added", output_index: 0, item: { type: "reasoning", id: "rs_1", summary: [] } },
  { type: "response.output_item.done", output_index: 0, item: reasoning },
  { type: "response.output_item.added", output_index: 1, item: { ...call, arguments: "", status: "in_progress" } },
  { type: "response.function_call_arguments.delta", item_id: "fc_1", output_index: 1, delta: '{"location":' },
  { type: "response.function_call_arguments.delta", item_id: "fc_1", output_index: 1, delta: '"Paris, France"}' },
  { type: "response.output_item.done", output_index: 1, item: call },
];

function fakeFetch(status: number, body: string, seen: { url?: string; init?: RequestInit } = {}): typeof fetch {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    seen.url = String(url);
    if (init) seen.init = init;
    return new Response(body, { status, headers: { "content-type": "text/event-stream" } });
  }) as typeof fetch;
}

async function events(body: string, status = 200, seen: { url?: string; init?: RequestInit } = {}, payer: OpenAIResponsesSettings["payer"] = "api_key"): Promise<ModelEvent[]> {
  const provider = openAIResponsesProvider({ displayName: "OpenAI", payer, credential: async () => secretKey, fetch: fakeFetch(status, body, seen) });
  const collected: ModelEvent[] = [];
  for await (const event of provider.stream(request)) collected.push(event);
  return collected;
}

describe("openAIResponsesProvider", () => {
  it("streams text, then done with counts in hubnx Agent's meaning", async () => {
    const message = { type: "message", role: "assistant", content: [{ type: "output_text", text: "Hello there" }] };
    const body = sse(
      { type: "response.output_text.delta", output_index: 0, delta: "Hello" },
      { type: "response.output_text.delta", output_index: 0, delta: " there" },
      { type: "response.output_item.done", output_index: 0, item: message },
      completed([message]),
    );
    expect(await events(body)).toEqual([
      { type: "text", delta: "Hello" },
      { type: "text", delta: " there" },
      {
        type: "done",
        stopReason: "finished",
        // OpenAI's input_tokens already holds the cached and written tokens.
        usage: { inputTokens: 12_000, outputTokens: 23, cachedInputTokens: 4_000, cacheWriteInputTokens: 7_000, reportedCostUsd: null },
        replay: { format: "openai-responses", items: [message] },
      },
    ]);
  });

  it("assembles a tool call and keeps the encrypted reasoning, in order, for the next turn", async () => {
    const seen = await events(sse(...toolTurn, completed([reasoning, call])));
    expect(seen[0]).toEqual({ type: "tool_call", call: { id: "call_1", name: "get_weather", input: { location: "Paris, France" } } });
    expect(seen[1]).toMatchObject({ type: "done", stopReason: "tool_calls", replay: { items: [reasoning, call] } });
  });

  it("never passes on a call from a reply cut off at its output limit, and still records it to be answered", async () => {
    const cut = [
      { type: "response.output_item.added", output_index: 0, item: { type: "function_call", id: "fc_2", call_id: "call_2", name: "get_weather", arguments: "" } },
      { type: "response.function_call_arguments.delta", item_id: "fc_2", output_index: 0, delta: '{"loca' },
      { type: "response.incomplete", response: { status: "incomplete", incomplete_details: { reason: "max_output_tokens" }, usage } },
    ];
    const seen = await events(sse(...cut));
    expect(seen[0]).toMatchObject({ type: "bad_tool_call", id: "call_2", rawInput: '{"loca' });
    expect(seen[1]).toMatchObject({ stopReason: "max_tokens", replay: { items: [{ type: "function_call", call_id: "call_2", arguments: '{"loca' }] } });
  });

  it("reports a refusal, with its words shown", async () => {
    const refusal = { type: "message", role: "assistant", content: [{ type: "refusal", refusal: "I can't help with that." }] };
    const seen = await events(sse({ type: "response.refusal.delta", output_index: 0, delta: "I can't help with that." }, { type: "response.output_item.done", output_index: 0, item: refusal }, completed([refusal])));
    expect(seen.map((event) => event.type)).toEqual(["text", "done"]);
    expect(seen[1]).toMatchObject({ stopReason: "refused" });
  });

  it.each([
    ["insufficient_quota", "billing"],
    ["rate_limit_exceeded", "rate_limited"],
    ["subscription_sharing_usage_limit_exceeded", "plan_limit"],
    ["server_error", "overloaded"],
  ])("maps a reply that failed with %s to %s", async (code, kind) => {
    const failed = { type: "response.failed", response: { status: "failed", error: { code, message: "nope" }, usage: null } };
    await expect(events(sse(failed))).rejects.toMatchObject({ kind });
  });

  it("keeps the counts of a billed reply that failed or stopped for a reason it doesn't handle", async () => {
    const failed = { type: "response.failed", response: { status: "failed", error: { code: "server_error", message: "nope" }, usage } };
    await expect(events(sse(failed))).rejects.toMatchObject({ kind: "overloaded", usage: { inputTokens: 12_000 } });
    const odd = { type: "response.incomplete", response: { status: "incomplete", incomplete_details: { reason: "max_messages" }, usage } };
    await expect(events(sse(odd))).rejects.toMatchObject({ kind: "malformed_response", usage: { inputTokens: 12_000 } });
  });

  it("maps an error event mid-reply", async () => {
    await expect(events(sse({ type: "response.output_text.delta", output_index: 0, delta: "Hal" }, { type: "error", code: "server_is_overloaded", message: "Busy" }))).rejects.toMatchObject({ kind: "overloaded" });
  });

  it("fails loudly when the stream ends before the reply does, or without token counts", async () => {
    await expect(events(sse(...toolTurn))).rejects.toMatchObject({ kind: "network" });
    await expect(events(sse(completed([], { usage: null })))).rejects.toMatchObject({ kind: "malformed_response" });
  });

  it("tells running out of credit from a rate limit, though both come as HTTP 429, without the key in the message", async () => {
    const outOfCredit = events('{"error":{"type":"insufficient_quota","code":"credit_balance_exhausted","message":"You exceeded your current quota"}}', 429);
    await expect(outOfCredit).rejects.toMatchObject({ kind: "billing", status: 429 });
    await expect(outOfCredit).rejects.not.toThrow(secretKey);
    await expect(events('{"error":{"type":"rate_limit_error","code":"rate_limit_exceeded","message":"Slow down"}}', 429)).rejects.toMatchObject({ kind: "rate_limited" });
    // A ChatGPT plan's used-up allowance comes as a 429 too: never retried as a rate limit (0.1.1).
    await expect(events('{"error":{"code":"subscription_sharing_usage_limit_exceeded","message":"Usage limit reached"}}', 429)).rejects.toMatchObject({ kind: "plan_limit", status: 429 });
    await expect(events('{"detail":"Unauthorized"}', 401)).rejects.toMatchObject({ kind: "auth" });
  });

  it("sends the key as a bearer token, stores nothing on OpenAI's side, and limits the output", async () => {
    const seen: { url?: string; init?: RequestInit } = {};
    await events(sse(completed([])), 200, seen);
    expect(seen.url).toBe("https://api.openai.com/v1/responses");
    expect(seen.init?.headers).toMatchObject({ authorization: `Bearer ${secretKey}` });
    expect(JSON.parse(String(seen.init?.body))).toEqual({
      model: "gpt-6.1-sol",
      instructions: "You are hubnx Agent.",
      input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "Weather in Paris?" }] }],
      tools: [{ type: "function", name: "get_weather", description: "Current weather", parameters: { type: "object", properties: { location: { type: "string" } } }, strict: false }],
      max_output_tokens: 25_000,
      store: false,
      stream: true,
    });
  });

  it("on a ChatGPT plan, puts the tools in a namespace and sends no output limit, as the preview requires", () => {
    const body = requestBody("chatgpt_plan", request);
    expect(body).not.toHaveProperty("max_output_tokens");
    expect(body.tools).toEqual([{ type: "namespace", name: "surehand", description: "hubnx Agent's tools", tools: [expect.objectContaining({ name: "get_weather" })] }]);
  });
});

describe("toWireInput", () => {
  it("sends OpenAI's own record of a turn back unchanged, and a failed result in words", () => {
    expect(
      toWireInput("api_key", [
        { role: "assistant", text: "", toolCalls: [], replay: { format: "openai-responses", items: [reasoning, call] } },
        { role: "tool", toolCallId: "call_1", toolName: "get_weather", output: "No connection", outcome: "failed" },
      ]),
    ).toEqual([reasoning, call, { type: "function_call_output", call_id: "call_1", output: "The tool failed: No connection" }]);
  });

  it("rebuilds a turn another provider wrote, naming the namespace on a ChatGPT plan", () => {
    expect(
      toWireInput("chatgpt_plan", [
        { role: "user", content: [{ type: "image", mediaType: "image/png", base64: "iVBOR" }] },
        { role: "assistant", text: "Checking.", toolCalls: [{ id: "toolu_1", name: "get_weather", input: { location: "Oslo" } }] },
        { role: "tool", toolCallId: "toolu_1", toolName: "get_weather", output: "Snow", outcome: "succeeded" },
      ]),
    ).toEqual([
      { type: "message", role: "user", content: [{ type: "input_image", image_url: "data:image/png;base64,iVBOR" }] },
      { type: "message", role: "assistant", content: [{ type: "output_text", text: "Checking." }] },
      { type: "function_call", call_id: "toolu_1", name: "get_weather", arguments: '{"location":"Oslo"}', namespace: "surehand" },
      { type: "function_call_output", call_id: "toolu_1", output: "Snow", namespace: "surehand" },
    ]);
  });

  it("sends a held-back call from another provider's turn, so its error answer has a call", () => {
    expect(toWireInput("api_key", [{ role: "assistant", text: "", toolCalls: [], heldBackCalls: [{ id: "c9", name: "get_weather", rawInput: "{bad" }] }])).toEqual([
      { type: "function_call", call_id: "c9", name: "get_weather", arguments: "{bad" },
    ]);
  });
});

// Web search through OpenAI's own tool (docs/decisions/v1-step2.md › 2c), from its web search guide's shapes.
describe("web search on the Responses API", () => {
  it("offers the hosted tool, capped on an API key and uncapped on a plan, which refuses a cap", () => {
    const searching = { ...request, webSearch: { maxUses: 7 } };
    expect(requestBody("api_key", searching)).toMatchObject({ max_tool_calls: 7, tools: expect.arrayContaining([{ type: "web_search" }]) });
    const plan = requestBody("chatgpt_plan", searching);
    expect(plan["tools"]).toContainEqual({ type: "web_search" });
    expect(plan).not.toHaveProperty("max_tool_calls");
    expect(requestBody("api_key", request)).not.toHaveProperty("max_tool_calls");
    expect(openAIResponsesProvider({ displayName: "ChatGPT plan", payer: "chatgpt_plan", credential: async () => "t" }).webSearch).toBe("uncapped");
  });

  it("opens no page live where only stored copies may be read", () => {
    const stored = { ...request, webSearch: { maxUses: 7, storedOnly: true as const } };
    for (const payer of ["api_key", "chatgpt_plan"] as const) expect(requestBody(payer, stored)["tools"]).toContainEqual({ type: "web_search", external_web_access: false });
  });

  it("asks again without searching when stored copies alone are refused, and only then", async () => {
    const answered = sse({ type: "response.output_text.delta", output_index: 0, delta: "ok" }, completed([{ type: "message", role: "assistant", content: [{ type: "output_text", text: "ok" }] }]));
    const asked = async (webSearch: NonNullable<ModelRequest["webSearch"]>, statuses: number[]) => {
      const bodies: string[] = [];
      const fake = (async (_url: string | URL | Request, init?: RequestInit) => {
        bodies.push(String(init?.body));
        const status = statuses.shift()!;
        // -200: taken, then refused in the stream.
        if (status === -200) return new Response(sse({ type: "error", code: "invalid_request_error", message: "Unknown parameter: 'tools[1].external_web_access'." }), { status: 200 });
        return new Response(status === 200 ? answered : JSON.stringify({ error: { message: "Unknown parameter: 'tools[1].external_web_access'.", type: "invalid_request_error" } }), { status });
      }) as typeof fetch;
      const provider = openAIResponsesProvider({ displayName: "ChatGPT plan", payer: "chatgpt_plan", credential: async () => secretKey, fetch: fake });
      const seen: ModelEvent[] = [];
      const failed = await (async () => {
        for await (const event of provider.stream({ ...request, webSearch })) seen.push(event);
        return null;
      })().catch((error: unknown) => error);
      return { bodies, seen, failed };
    };
    const refused = await asked({ maxUses: 7, storedOnly: true }, [400, 200]);
    expect(refused.failed).toBeNull();
    expect(refused.seen).toContainEqual({ type: "text", delta: "ok" });
    expect(refused.bodies.map((body) => body.includes("web_search"))).toEqual([true, false]);
    const refusedLater = await asked({ maxUses: 7, storedOnly: true }, [-200, 200]);
    expect(refusedLater.failed).toBeNull();
    expect(refusedLater.bodies.map((body) => body.includes("web_search"))).toEqual([true, false]);
    expect((await asked({ maxUses: 7, storedOnly: true }, [400, 400])).failed).toMatchObject({ kind: "bad_request" });
    const live = await asked({ maxUses: 7 }, [400]);
    expect(live.failed).toMatchObject({ kind: "bad_request" });
    expect(live.bodies).toHaveLength(1);
    expect((await asked({ maxUses: 7, storedOnly: true }, [401])).bodies).toHaveLength(1);
  });

  it("calls a call free when OpenAI itself says it's too busy, and only in its own words", async () => {
    const failing = (status: number, error: unknown) => events(typeof error === "string" ? error : JSON.stringify({ error }), status).catch((failed: unknown) => failed);
    expect(await failing(503, { message: "The model is overloaded.", type: "service_unavailable_error", code: "server_is_overloaded" })).toMatchObject({ kind: "overloaded", unbilled: true });
    for (const other of [{ message: "upstream reset before headers" }, { status: "UNAVAILABLE", message: "upstream reset before headers" }, { type: "overloaded_error" }, "upstream connect error"]) {
      expect(await failing(503, other)).toMatchObject({ kind: "overloaded", unbilled: false });
    }
  });

  it("never calls a call free once it was sent twice: what the first request cost isn't known", async () => {
    const asked = async (statuses: number[]) => {
      let requests = 0;
      const fake = (async () => {
        requests++;
        const status = statuses.shift()!;
        // -200: taken, then failed in the stream, when a model may have run.
        if (status === -200) return new Response(sse({ type: "error", code: "a_code_nobody_knows", message: "It went wrong." }), { status: 200 });
        return new Response(JSON.stringify({ error: { message: "No.", type: "invalid_request_error" } }), { status });
      }) as typeof fetch;
      const provider = openAIResponsesProvider({ displayName: "OpenAI", payer: "api_key", credential: async () => secretKey, fetch: fake });
      const failed = await (async () => {
        for await (const _event of provider.stream({ ...request, webSearch: { maxUses: 7, storedOnly: true } })) void _event;
        return null;
      })().catch((error: unknown) => error);
      return { requests, failed };
    };
    expect(await asked([429])).toMatchObject({ requests: 1, failed: { kind: "rate_limited", unbilled: true } });
    expect(await asked([400, 429])).toMatchObject({ requests: 2, failed: { kind: "rate_limited", unbilled: false } });
    expect(await asked([-200, 429])).toMatchObject({ requests: 2, failed: { kind: "rate_limited", unbilled: false } });
  });

  it("reports each search as it runs, the pages the reply cites, and the searches in its usage", async () => {
    const search = (id: string, action: string) => ({ type: "web_search_call", id, status: "completed", action: { type: action, query: "porto trains" } });
    const message = { type: "message", role: "assistant", content: [{ type: "output_text", text: "Trains run hourly.", annotations: [{ type: "url_citation", url: "https://cp.pt/en", title: "CP", start_index: 0, end_index: 6 }, { type: "url_citation", url: "https://cp.pt/en", title: "CP", start_index: 7, end_index: 12 }] }] };
    const seen = await events(
      sse(
        { type: "response.output_item.done", output_index: 0, item: search("ws_1", "search") },
        { type: "response.output_item.done", output_index: 1, item: search("ws_2", "open_page") },
        { type: "response.output_item.done", output_index: 2, item: search("ws_3", "search") },
        { type: "response.output_text.delta", output_index: 3, delta: "Trains run hourly." },
        { type: "response.output_item.done", output_index: 3, item: message },
        completed([message]),
      ),
    );
    expect(seen.filter((event) => event.type === "web_search")).toHaveLength(2);
    expect(seen.filter((event) => event.type === "source")).toEqual([{ type: "source", url: "https://cp.pt/en", title: "CP" }]);
    expect(seen.at(-1)).toMatchObject({ type: "done", usage: { webSearches: 2 } });
  });
});
