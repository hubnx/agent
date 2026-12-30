// The provider for Anthropic's Messages API (Claude models, paid with the person's own API key). Plain
// fetch, like the other providers, rather than Anthropic's library: that library reads a streamed tool input
// leniently, and a malformed one can come back silently shortened instead of failing
// (docs/port/models.md). hubnx Agent must never run a half-written call.
//
// The API version is pinned in the header below, so the wire format changes only when we move it.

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
  type Usage,
} from "./types.ts";

const apiVersion = "2026-10-21";
const replayFormat = "anthropic-messages";

/**
 * Claude's reasoning goes back signed, bound to the instructions, tools and messages it was written after. The search's
 * limit is part of its tool and counts down within a request (turn.ts), so after a search newer models refuse the next
 * call, and every one after it. Such a call is sent again with the setting the refusal itself names, and the conversation
 * goes on without the reasoning that no longer fits (platform.claude.com › Preserved thinking, read 2026-12-29).
 */
const boundElsewhere = "bound to a different conversation";
const droppingUnfit = {
  headers: { "anthropic-beta": "thinking-binding-controls-2026-08-01" },
  body: { thinking: { type: "adaptive", block_binding: { prefix_mismatch_behavior: "drop_block" } } },
};

export type AnthropicSettings = {
  readonly apiKey: string;
  /** Anthropic's API unless a test or a compatible endpoint says otherwise. */
  readonly baseUrl?: string;
  /** Injected by tests; the global fetch otherwise. */
  readonly fetch?: typeof fetch;
};

export function anthropicProvider(settings: AnthropicSettings): ModelProvider {
  const displayName = "Anthropic";
  // The models that refused reasoning once. Anthropic keeps no memory of the setting, so it goes with every later call.
  const refused = new Set<string>();
  return {
    displayName,
    webSearch: "capped",
    async *stream(request: ModelRequest): AsyncGenerator<ModelEvent> {
      const send = (controls?: typeof droppingUnfit, secondOfCall = false) =>
        postForStream({
          provider: displayName,
          url: `${settings.baseUrl ?? "https://api.anthropic.com"}/v1/messages`,
          headers: { "x-api-key": settings.apiKey, "anthropic-version": apiVersion, ...controls?.headers },
          body: { ...requestBody(request), ...controls?.body },
          signal: request.signal,
          fetch: settings.fetch ?? fetch,
          // "529 - overloaded_error: The API is temporarily overloaded" (Anthropic's errors page, read 2026-12-30).
          tooBusy: { status: 529, field: "type", word: "overloaded_error" },
          secondOfCall,
        });
      // Read once: another call refused meanwhile changes the set.
      const controls = refused.has(request.model) ? droppingUnfit : undefined;
      const body = await send(controls).catch((error: unknown) => {
        if (controls || !(error instanceof ModelError) || error.kind !== "bad_request" || !error.message.includes(boundElsewhere)) throw error;
        refused.add(request.model);
        return send(droppingUnfit, true);
      });
      yield* readMessageStream(displayName, body, request.signal);
    },
  };
}

export function requestBody(request: ModelRequest): Record<string, unknown> {
  return {
    model: request.model,
    max_tokens: request.maxOutputTokens,
    stream: true,
    ...(request.system !== "" ? { system: request.system } : {}),
    messages: toWireMessages(request.messages),
    // No `eager_input_streaming`: it streams a tool's input before the API has checked it, which saves time
    // only for showing the input as it's typed. The approval gate needs the whole input anyway.
    ...(request.tools.length > 0 || request.webSearch
      ? {
          tools: [
            ...request.tools.map((tool) => ({ name: tool.name, description: tool.description, input_schema: tool.inputSchema })),
            // Anthropic's own search, stable and on every current model; `max_uses` caps the searches in this call.
            ...(request.webSearch ? [{ type: "web_search_20250305", name: "web_search", max_uses: request.webSearch.maxUses }] : []),
          ],
        }
      : {}),
    // Caches the conversation up to its last block, so the next turn reads it back at a tenth of the price.
    // Thinking is left at each model's default (adaptive on current models), and so is effort.
    cache_control: { type: "ephemeral" },
  };
}

type WireMessage = { role: "user" | "assistant"; content: unknown[] };

/**
 * Our messages in the Messages API's shape. Results of one turn's tool calls go back in one user message:
 * split across several, Claude learns to stop making calls in parallel. Built the same way from the same
 * history every time, so earlier turns never change, which keeps reasoning blocks valid and the cache warm.
 */
export function toWireMessages(messages: readonly Message[]): WireMessage[] {
  const wire: WireMessage[] = [];
  const append = (role: WireMessage["role"], content: unknown[]) => {
    if (content.length === 0) return; // the API refuses an empty turn
    const last = wire.at(-1);
    if (last?.role !== role) {
      wire.push({ role, content });
      return;
    }
    last.content.push(...content);
    // Tool results must open their user message; a person's words that came in between go after them.
    const isResult = (block: unknown) => (block as { type?: string }).type === "tool_result";
    last.content = [...last.content.filter(isResult), ...last.content.filter((block) => !isResult(block))];
  };
  for (const message of messages) {
    switch (message.role) {
      case "user":
        append(
          "user",
          message.content.flatMap((part): unknown[] => {
            if (part.type === "image") return [{ type: "image", source: { type: "base64", media_type: part.mediaType, data: part.base64 } }];
            return part.text === "" ? [] : [{ type: "text", text: part.text }];
          }),
        );
        break;
      case "assistant":
        // Anthropic's own record of the turn goes back exactly as it came, reasoning blocks and all; a turn
        // another provider wrote is rebuilt from its text and calls.
        append(
          "assistant",
          message.replay?.format === replayFormat
            ? [...message.replay.content]
            : [
                ...(message.text === "" ? [] : [{ type: "text", text: message.text }]),
                ...message.toolCalls.map((call) => ({ type: "tool_use", id: call.id, name: call.name, input: call.input })),
                // A held-back call goes too, with an empty input, so its error answer has a call to answer.
                ...(message.heldBackCalls ?? []).map((call) => ({ type: "tool_use", id: call.id, name: call.name, input: {} })),
              ],
        );
        break;
      case "tool":
        append("user", [
          { type: "tool_result", tool_use_id: message.toolCallId, content: message.output, ...(message.outcome === "failed" ? { is_error: true } : {}) },
        ]);
        break;
    }
  }
  return wire;
}

/** A content block as the API sent it, filled in by its streamed changes; sent back as is. */
type Block = { type: string; [field: string]: unknown };

/** Turns the streamed events into ModelEvents: text as it arrives, tool calls and the turn's record at the end. */
export async function* readMessageStream(provider: string, body: ReadableStream<Uint8Array>, signal?: AbortSignal): AsyncGenerator<ModelEvent> {
  const blocks = new Map<number, Block>();
  const toolInputs = new Map<number, string>();
  let wireStopReason: string | null = null;
  let usage: WireUsage = {};
  let finished = false;
  // Whatever the reply had used so far, for an error after it started: a billed reply still counts.
  const usedSoFar = () => (typeof usage.input_tokens === "number" ? toUsage(usage) : null);

  try {
    for await (const { data } of readJsonEvents(provider, body, signal)) {
      const event = data as StreamEvent;
      switch (event.type) {
        case "message_start":
          usage = { ...usage, ...definedFields(event.message.usage) };
          break;
        case "content_block_start":
          blocks.set(event.index, { ...event.content_block });
          if (event.content_block.type === "tool_use" || event.content_block.type === "server_tool_use") toolInputs.set(event.index, "");
          // A search Anthropic runs itself: its results come back as a block of their own, for the reply to cite.
          if (event.content_block.type === "server_tool_use" && event.content_block.name === "web_search") yield { type: "web_search" };
          break;
        case "content_block_delta": {
          const block = blocks.get(event.index);
          if (!block) throw new ModelError({ kind: "malformed_response", provider, message: `A change arrived for block ${event.index}, which never started` });
          const delta = event.delta;
          switch (delta.type) {
            case "text_delta":
              block.text = `${stringField(block.text)}${delta.text}`;
              yield { type: "text", delta: delta.text };
              break;
            case "input_json_delta":
              toolInputs.set(event.index, `${toolInputs.get(event.index) ?? ""}${delta.partial_json}`);
              break;
            case "thinking_delta":
              block.thinking = `${stringField(block.thinking)}${delta.thinking}`;
              break;
            case "signature_delta":
              block.signature = `${stringField(block.signature)}${delta.signature}`;
              break;
            case "citations_delta":
              block.citations = [...(Array.isArray(block.citations) ? block.citations : []), delta.citation];
              break;
            default:
              // An unknown change would leave the turn's record wrong, and a wrong record is refused later.
              throw new ModelError({ kind: "malformed_response", provider, message: `An unknown kind of streamed change: ${(delta as { type: string }).type}` });
          }
          break;
        }
        case "message_delta":
          if (event.delta.stop_reason) wireStopReason = event.delta.stop_reason;
          // Counts here are running totals for the whole reply, so they replace the ones from message_start.
          usage = { ...usage, ...definedFields(event.usage) };
          break;
        case "message_stop":
          finished = true;
          break;
        case "error":
          throw new ModelError({ kind: errorKindForType(event.error.type), provider, message: event.error.message ?? "The service reported an error mid-reply" });
        default:
          break; // `ping` keep-alives, and event types added after our pinned version
      }
    }

    if (!finished) throw new ModelError({ kind: "network", provider, message: "The reply stream ended before the reply did" });
  } catch (error) {
    throw error instanceof ModelError ? error.withUsage(usedSoFar()) : error;
  }
  let stopReason: StopReason;
  try {
    stopReason = toStopReason(provider, wireStopReason);
  } catch (error) {
    throw error instanceof ModelError ? error.withUsage(usedSoFar()) : error;
  }
  if (typeof usage.input_tokens !== "number") {
    // Missing counts would let spending go uncounted, so it's an error, never a silent zero.
    throw new ModelError({ kind: "malformed_response", provider, message: "The reply carried no token counts" });
  }

  const ordered = [...blocks.entries()].sort(([a], [b]) => a - b);
  for (const [index, block] of ordered) {
    // A search's own input is kept whole in the record: Anthropic needs it back with its results.
    if (block.type === "server_tool_use") block.input = parsedOr(toolInputs.get(index), {});
    if (block.type !== "tool_use") continue;
    const settled = settleToolCall({ id: stringField(block.id), name: stringField(block.name), rawInput: toolInputs.get(index) ?? "" }, stopReason);
    // The record needs an object either way; a call that wasn't passed on is answered with an error.
    block.input = settled.type === "tool_call" ? settled.call.input : {};
    yield settled;
  }
  for (const source of citedPages(ordered.map(([, block]) => block))) yield { type: "source", ...source };
  yield { type: "done", stopReason, usage: toUsage(usage), replay: { format: replayFormat, content: ordered.map(([, block]) => block) } };
}

/** The pages the reply's text cites (`web_search_result_location`), each once, in the order cited. */
function citedPages(blocks: readonly Block[]): { url: string; title: string }[] {
  const seen = new Map<string, string>();
  for (const block of blocks) {
    for (const citation of (Array.isArray(block.citations) ? block.citations : []) as { type?: string; url?: unknown; title?: unknown }[]) {
      if (citation.type === "web_search_result_location" && typeof citation.url === "string" && !seen.has(citation.url)) seen.set(citation.url, typeof citation.title === "string" && citation.title !== "" ? citation.title : citation.url);
    }
  }
  return [...seen].map(([url, title]) => ({ url, title }));
}

function parsedOr(text: string | undefined, fallback: Record<string, unknown>): unknown {
  try {
    return text ? JSON.parse(text) : fallback;
  } catch {
    return fallback;
  }
}

function toStopReason(provider: string, wire: string | null): StopReason {
  switch (wire) {
    case "end_turn":
    case "stop_sequence":
      return "finished";
    case "tool_use":
      return "tool_calls";
    case "max_tokens":
      return "max_tokens";
    case "refusal":
      return "refused";
    case "pause_turn":
      // Its own search paused a long reply; sending the reply back goes on with it (Anthropic's server tools guide).
      return "paused";
    default:
      // The context-full stop is handled with the memory files (roadmap step 5). Until then, loud rather than guessed.
      throw new ModelError({ kind: "malformed_response", provider, message: `The reply stopped for a reason hubnx Agent doesn't handle yet: ${wire ?? "none given"}` });
  }
}

function errorKindForType(type: string | undefined): ModelErrorKind {
  switch (type) {
    case "authentication_error":
    case "permission_error":
      return "auth";
    case "billing_error":
      return "billing";
    case "rate_limit_error":
      return "rate_limited";
    case "api_error":
    case "overloaded_error":
      return "overloaded";
    default:
      return "bad_request";
  }
}

function toUsage(wire: WireUsage): Usage {
  // Anthropic's input_tokens counts only the input that was neither read from nor written to the cache.
  const cacheRead = wire.cache_read_input_tokens ?? 0;
  const cacheWrite = wire.cache_creation_input_tokens ?? 0;
  return {
    inputTokens: (wire.input_tokens ?? 0) + cacheRead + cacheWrite,
    outputTokens: wire.output_tokens ?? 0,
    cachedInputTokens: cacheRead,
    cacheWriteInputTokens: cacheWrite,
    reportedCostUsd: null,
    ...(wire.server_tool_use?.web_search_requests ? { webSearches: wire.server_tool_use.web_search_requests } : {}),
  };
}

function definedFields(wire: WireUsage | undefined): WireUsage {
  // Counts, and the server tools' own counts (a search's), kept; a null or missing field never replaces a count.
  return Object.fromEntries(Object.entries(wire ?? {}).filter(([key, value]) => typeof value === "number" || (key === "server_tool_use" && typeof value === "object" && value !== null))) as WireUsage;
}

function stringField(value: unknown): string {
  return typeof value === "string" ? value : "";
}

type WireUsage = {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  /** Searches Anthropic ran itself, each billed apart from the tokens. */
  server_tool_use?: { web_search_requests?: number };
};

type StreamEvent =
  | { type: "message_start"; message: { usage?: WireUsage } }
  | { type: "content_block_start"; index: number; content_block: Block }
  | {
      type: "content_block_delta";
      index: number;
      delta:
        | { type: "text_delta"; text: string }
        | { type: "input_json_delta"; partial_json: string }
        | { type: "thinking_delta"; thinking: string }
        | { type: "signature_delta"; signature: string }
        | { type: "citations_delta"; citation: unknown };
    }
  | { type: "content_block_stop"; index: number }
  | { type: "message_delta"; delta: { stop_reason?: string | null }; usage?: WireUsage }
  | { type: "message_stop" }
  | { type: "ping" }
  | { type: "error"; error: { type?: string; message?: string } };
