// The provider for OpenAI's Responses API, for both ways of paying OpenAI: an API key, and a ChatGPT plan
// through Sign in with ChatGPT, which works only through this API. Stateless: `store: false`, the whole
// conversation sent each turn, so nothing of the person's is kept on OpenAI's side by our request. Facts
// behind it: OpenAI's developer pages.

import { postForStream, readJsonEvents } from "./http.ts";
import { settleToolCall } from "./tool-calls.ts";
import {
  ModelError,
  type Message,
  type ModelErrorKind,
  type ModelEvent,
  type ModelProvider,
  type ModelRequest,
  type StopReason,
  type ToolSpec,
  type Usage,
} from "./types.ts";

const replayFormat = "openai-responses";
/** Sign in with ChatGPT takes functions only inside a namespace; ours is one namespace for all of hubnx Agent's tools. */
const planNamespace = "surehand";

export type OpenAIResponsesSettings = {
  readonly displayName: string;
  /** Who pays: an API key's account, or the person's ChatGPT plan. The plan's preview refuses some fields. */
  readonly payer: "api_key" | "chatgpt_plan";
  /** The bearer credential: the API key, or the sign-in's access token, which its caller keeps fresh. */
  readonly credential: () => Promise<string>;
  readonly baseUrl?: string;
  /** Injected by tests; the global fetch otherwise. */
  readonly fetch?: typeof fetch;
};

export function openAIResponsesProvider(settings: OpenAIResponsesSettings): ModelProvider {
  return {
    displayName: settings.displayName,
    // A plan's preview refuses `max_tool_calls`, so its searches can't be capped by the request.
    webSearch: settings.payer === "chatgpt_plan" ? "uncapped" : "capped",
    async *stream(request: ModelRequest): AsyncGenerator<ModelEvent> {
      const answer = async function* (asked: ModelRequest, secondOfCall = false) {
        const body = await postForStream({
          provider: settings.displayName,
          url: `${settings.baseUrl ?? "https://api.openai.com/v1"}/responses`,
          headers: { authorization: `Bearer ${await settings.credential()}` },
          body: requestBody(settings.payer, asked),
          signal: asked.signal,
          fetch: settings.fetch ?? fetch,
          errorKindFromBody,
          // "the requested model does not have enough capacity to process your request" (OpenAI's error codes, read 2026-12-30).
          tooBusy: { status: 503, field: "code", word: "server_is_overloaded" },
          secondOfCall,
        });
        yield* readResponseStream(settings.displayName, body, asked.signal);
      };
      let begun = false;
      try {
        for await (const event of answer(request)) {
          begun = true;
          yield event;
        }
        return;
      } catch (error) {
        // OpenAI's own Codex sends the option for stored copies on a ChatGPT sign-in too (openai/codex,
        // core/src/tools/hosted_spec.rs), but OpenAI's pages for other apps on a plan don't name it (both read 2026-12-29):
        // a request refused with it is asked again without searching, never with pages opened live.
        if (begun || !request.webSearch?.storedOnly || !(error instanceof ModelError) || error.kind !== "bad_request" || error.usage) throw error;
      }
      const { webSearch: _refused, ...withoutSearch } = request;
      yield* answer(withoutSearch, true);
    },
  };
}

export function requestBody(payer: OpenAIResponsesSettings["payer"], request: ModelRequest): Record<string, unknown> {
  const functions = request.tools.map(toWireFunction);
  const ours = functions.length === 0 ? [] : payer === "chatgpt_plan" ? [{ type: "namespace", name: planNamespace, description: "hubnx Agent's tools", tools: functions }] : functions;
  // OpenAI's hosted search beside our tools; `max_tool_calls` counts only built-in tools, so it caps the searches.
  // Its search also opens pages (`open_page`), at an address the model writes; without access to the live web it reads
  // OpenAI's own copies (developers.openai.com/api/docs/guides/tools-web-search › Live internet access).
  const tools = request.webSearch ? [...ours, { type: "web_search", ...(request.webSearch.storedOnly ? { external_web_access: false } : {}) }] : ours;
  return {
    model: request.model,
    ...(request.system !== "" ? { instructions: request.system } : {}),
    input: toWireInput(payer, request.messages),
    ...(tools.length === 0 ? {} : { tools }),
    ...(request.webSearch && payer === "api_key" ? { max_tool_calls: request.webSearch.maxUses } : {}),
    // The plan's preview refuses an output limit; its own limits apply instead.
    ...(payer === "api_key" ? { max_output_tokens: request.maxOutputTokens } : {}),
    store: false,
    stream: true,
  };
}

function toWireFunction(tool: ToolSpec): Record<string, unknown> {
  // Not strict: strict mode needs every schema closed and fully required, which tools from MCP servers aren't.
  return { type: "function", name: tool.name, description: tool.description, parameters: tool.inputSchema, strict: false };
}

/** Our messages as Responses input items, oldest first. Built the same way every turn, so earlier items never change. */
export function toWireInput(payer: OpenAIResponsesSettings["payer"], messages: readonly Message[]): unknown[] {
  const namespace = payer === "chatgpt_plan" ? { namespace: planNamespace } : {};
  return messages.flatMap((message): unknown[] => {
    switch (message.role) {
      case "user":
        return [
          {
            type: "message",
            role: "user",
            content: message.content.map((part) =>
              part.type === "text"
                ? { type: "input_text", text: part.text }
                : { type: "input_image", image_url: `data:${part.mediaType};base64,${part.base64}` },
            ),
          },
        ];
      case "assistant":
        // OpenAI's own record of the turn goes back exactly as it came, encrypted reasoning and all, in order.
        if (message.replay?.format === replayFormat) return [...message.replay.items];
        return [
          ...(message.text === "" ? [] : [{ type: "message", role: "assistant", content: [{ type: "output_text", text: message.text }] }]),
          ...message.toolCalls.map((call) => ({ type: "function_call", call_id: call.id, name: call.name, arguments: JSON.stringify(call.input), ...namespace })),
          // A held-back call goes too, so its error answer has a call to answer.
          ...(message.heldBackCalls ?? []).map((call) => ({ type: "function_call", call_id: call.id, name: call.name, arguments: call.rawInput, ...namespace })),
        ];
      case "tool":
        // A function result has no failure flag, so a failure says so in words.
        return [
          {
            type: "function_call_output",
            call_id: message.toolCallId,
            output: message.outcome === "failed" ? `The tool failed: ${message.output}` : message.output,
            ...namespace,
          },
        ];
    }
  });
}

type StreamedCall = { callId: string; name: string; arguments: string };

/** Turns the streamed events into ModelEvents: text as it arrives, tool calls and the turn's record at the end. */
export async function* readResponseStream(provider: string, body: ReadableStream<Uint8Array>, signal?: AbortSignal): AsyncGenerator<ModelEvent> {
  const finishedItems = new Map<number, WireItem>();
  let searches = 0;
  const calls = new Map<number, StreamedCall>();
  let final: WireResponse | null = null;
  let terminal: "completed" | "incomplete" | "failed" | null = null;

  for await (const { data } of readJsonEvents(provider, body, signal)) {
    const event = data as StreamEvent;
    switch (event.type) {
      case "response.output_text.delta":
      case "response.refusal.delta":
        // A refusal's words are shown too: they say why.
        yield { type: "text", delta: event.delta };
        break;
      case "response.output_item.added":
        if (event.item.type === "function_call") {
          calls.set(event.output_index, { callId: String(event.item.call_id ?? ""), name: String(event.item.name ?? ""), arguments: "" });
        }
        break;
      case "response.function_call_arguments.delta": {
        const call = calls.get(event.output_index);
        if (call) call.arguments += event.delta;
        break;
      }
      case "response.output_item.done":
        // The finished item is the one to keep: the copy in `.added` may lack its encrypted reasoning.
        finishedItems.set(event.output_index, event.item);
        // Only a search is billed as one; opening a page or finding in it isn't (OpenAI's pricing).
        if (event.item.type === "web_search_call") {
          if (((event.item.action as { type?: string } | undefined)?.type ?? "search") === "search") {
            searches++;
            yield { type: "web_search" };
          } else yield { type: "web_read" };
        }
        if (event.item.type === "message") for (const source of citationsIn(event.item)) yield { type: "source", ...source };
        if (event.item.type === "function_call") {
          calls.set(event.output_index, { callId: String(event.item.call_id ?? ""), name: String(event.item.name ?? ""), arguments: String(event.item.arguments ?? "") });
        }
        break;
      case "response.completed":
        terminal = "completed";
        final = event.response;
        break;
      case "response.incomplete":
        terminal = "incomplete";
        final = event.response;
        break;
      case "response.failed":
        terminal = "failed";
        final = event.response;
        break;
      case "error":
        throw new ModelError({ kind: errorKindForCode(event.code), provider, message: event.message ?? event.code ?? "The service reported an error mid-reply" });
      default:
        break; // created, in_progress, reasoning summaries, and event types added later
    }
  }

  if (terminal === null || final === null) throw new ModelError({ kind: "network", provider, message: "The reply stream ended before the reply did" });
  // A billed reply that fails still counts toward the cap, when it says what it used.
  const used = final.usage ? toUsage(final.usage) : null;
  if (terminal === "failed") {
    throw new ModelError({ kind: errorKindForCode(final.error?.code), provider, message: final.error?.message ?? final.error?.code ?? "The reply failed", usage: used });
  }
  let stopReason: StopReason;
  try {
    stopReason = toStopReason(provider, terminal, final, [...finishedItems.values()], calls.size);
  } catch (error) {
    throw error instanceof ModelError ? error.withUsage(used) : error;
  }
  if (!final.usage) throw new ModelError({ kind: "malformed_response", provider, message: "The reply carried no token counts" });

  // A call cut off before its item finished still goes in the record, so the loop's error answer has a call to answer.
  const indexes = [...new Set([...finishedItems.keys(), ...calls.keys()])].sort((a, b) => a - b);
  const items = indexes.map((index) => {
    const call = calls.get(index);
    return finishedItems.get(index) ?? { type: "function_call", call_id: call?.callId, name: call?.name, arguments: call?.arguments };
  });
  for (const index of indexes) {
    const call = calls.get(index);
    if (call) yield settleToolCall({ id: call.callId, name: call.name, rawInput: call.arguments }, stopReason);
  }
  yield { type: "done", stopReason, usage: { ...toUsage(final.usage), ...(searches > 0 ? { webSearches: searches } : {}) }, replay: { format: replayFormat, items } };
}

/** The pages a message cites: its `url_citation` annotations (OpenAI's web search guide), each once. */
function citationsIn(item: WireItem): { url: string; title: string }[] {
  const seen = new Map<string, string>();
  for (const part of Array.isArray(item.content) ? item.content : []) {
    for (const note of ((part as { annotations?: unknown }).annotations as { type?: string; url?: unknown; title?: unknown }[] | undefined) ?? []) {
      if (note.type === "url_citation" && typeof note.url === "string" && !seen.has(note.url)) seen.set(note.url, typeof note.title === "string" && note.title !== "" ? note.title : note.url);
    }
  }
  return [...seen].map(([url, title]) => ({ url, title }));
}

function toStopReason(provider: string, terminal: "completed" | "incomplete", final: WireResponse, items: WireItem[], callCount: number): StopReason {
  if (terminal === "incomplete") {
    const reason = final.incomplete_details?.reason;
    if (reason === "max_output_tokens") return "max_tokens";
    if (reason === "content_filter") return "refused";
    throw new ModelError({ kind: "malformed_response", provider, message: `The reply stopped for a reason hubnx Agent doesn't handle yet: ${reason ?? "none given"}` });
  }
  const refused = items.some((item) => item.type === "message" && Array.isArray(item.content) && item.content.some((part) => (part as { type?: string }).type === "refusal"));
  if (refused) return "refused";
  return callCount > 0 ? "tool_calls" : "finished";
}

function toUsage(wire: WireUsage): Usage {
  // OpenAI's input_tokens already includes the tokens read from and written to the cache.
  const written = wire.input_tokens_details?.cache_write_tokens;
  return {
    inputTokens: wire.input_tokens ?? 0,
    outputTokens: wire.output_tokens ?? 0,
    cachedInputTokens: wire.input_tokens_details?.cached_tokens ?? 0,
    cacheWriteInputTokens: typeof written === "number" ? written : null,
    reportedCostUsd: null,
  };
}

const billingCodes = new Set(["insufficient_quota", "credit_balance_exhausted", "organization_spend_limit_exceeded", "project_spend_limit_exceeded", "organization_usage_limit_exceeded"]);

function errorKindForCode(code: string | null | undefined): ModelErrorKind {
  if (code && billingCodes.has(code)) return "billing";
  switch (code) {
    case "rate_limit_exceeded":
    case "rate_limit_error":
    case "slow_down":
      return "rate_limited";
    // The plan's allowance for now: it comes back with time (hours, not minutes), or the person raises it in ChatGPT.
    case "subscription_sharing_usage_limit_exceeded":
      return "plan_limit";
    case "server_error":
    case "server_is_overloaded":
    case "service_unavailable_error":
      return "overloaded";
    case "invalid_api_key":
      return "auth";
    default:
      return "bad_request";
  }
}

/**
 * OpenAI sends running out of credit, and a ChatGPT plan's used-up allowance, as a 429, the same status as a rate
 * limit; only the body tells them apart.
 */
function errorKindFromBody(body: string): ModelErrorKind | undefined {
  try {
    const parsed = JSON.parse(body) as { error?: { code?: string; type?: string } };
    for (const code of [parsed.error?.code, parsed.error?.type]) {
      if (code && billingCodes.has(code)) return "billing";
      if (code === "subscription_sharing_usage_limit_exceeded") return errorKindForCode(code);
    }
  } catch {
    // Not JSON (the plan route can answer `{"detail": …}` or plain text): the status decides.
  }
  return undefined;
}

type WireItem = { type: string; [field: string]: unknown };

type WireUsage = {
  input_tokens?: number;
  input_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number };
  output_tokens?: number;
};

type WireResponse = {
  status?: string;
  usage?: WireUsage | null;
  incomplete_details?: { reason?: string } | null;
  error?: { code?: string; message?: string } | null;
};

type StreamEvent =
  | { type: "response.output_text.delta" | "response.refusal.delta"; delta: string }
  | { type: "response.output_item.added" | "response.output_item.done"; output_index: number; item: WireItem }
  | { type: "response.function_call_arguments.delta"; output_index: number; delta: string }
  | { type: "response.completed" | "response.incomplete" | "response.failed"; response: WireResponse }
  | { type: "error"; code?: string; message?: string }
  | { type: "response.created" | "response.in_progress" };
