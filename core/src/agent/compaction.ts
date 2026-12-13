// Squeezing a long session to fit the model's context window, without losing a rule the person gave early on.
// One summarizer call writes a structured summary; the person's own earlier words are quoted beside it; the
// recent part of the conversation is kept word for word; all of it opens a new series in the same log, so
// nothing earlier is rewritten (docs/port/agent-loop.md).

import { ModelError, type Message, type ModelEvent, type ModelProvider, type Usage } from "../models/index.ts";
import { isPersonsOwn, type LogEvent, type Series } from "./session-log.ts";

/** Compaction starts once a call's input passes this share of the window, leaving room for the reply. */
export function compactionThreshold(contextWindow: number): number {
  const reserve = Math.min(Math.max(20_000, contextWindow * 0.1), contextWindow * 0.25);
  return Math.min(contextWindow - reserve, contextWindow * 0.75);
}

/** Roughly 4 characters a token: close enough to choose what to keep, never used for money. */
export const charactersPerToken = 4;
const keepRecentTokens = 20_000;

const summarizerInstructions = `You summarize a conversation between a person and their personal agent, hubnx Agent, so the conversation can continue from your summary alone. Don't continue the conversation or answer anything in it. Write only what the conversation says; never add names, numbers or facts it doesn't contain.

Write these sections, each a short list:
## Goal
What the person is trying to get done.
## Rules and preferences
Every instruction, rule, limit or preference the person gave, however early, quoted word for word. Never drop one, never soften one.
## Progress
What has been done, with the results that matter.
## Decisions
What was decided, and why.
## Open
Questions waiting on the person, and the next steps.
## Facts
Names, numbers, addresses, file paths and other details the conversation will need again.`;

// The person's own earlier words, kept beside the summary whatever the summarizer wrote: a small model's
// summary can drop a rule or invent facts (seen 2026-11-13 with qwen2.5:3b), and an early rule is usually a
// short message. Oldest first, each clipped, within a fixed budget (OpenClaw keeps a similar floor of quotes).
const quotesBudget = 6_000;
const quoteLimit = 400;

export type CompactionPlan = {
  /** The new series' opening: the same prompt and tools, carrying the summary and the quotes. */
  readonly start: Extract<LogEvent, { type: "series_started" }>;
  /** The recent conversation, copied word for word after it; copied replies are marked as copies. */
  readonly kept: readonly LogEvent[];
  /** What the summarizer's call used, which the caller logs for the spending cap. */
  readonly usage: Usage;
};

/**
 * Writes the summary and picks the recent events to keep. The caller appends `start` and `kept` to the log
 * in one write; until it does, nothing has changed. A summarizer failure is a ModelError carrying the
 * call's usage when there was one, so the caller can count it.
 */
const handoverInstructions = `You write a short handover for a person's personal agent, hubnx Agent: the person is switching to another AI in the middle of their conversation, and the next AI starts from your handover alone. In plain text, at most 150 words: what the person and hubnx Agent were doing, what has been done, and what's left. Write only what the conversation says; never add names, numbers or facts it doesn't contain. Don't continue the conversation or answer anything in it.`;

/**
 * A handover for the next AI when the person switches (docs/decisions/v1-step2.md › How): from the whole series, by
 * the AI that had it. Throws in plain words when that AI can't write one (its limits reached, say).
 */
export async function writeHandover(options: { readonly provider: ModelProvider; readonly series: Series; readonly events: readonly LogEvent[]; readonly signal: AbortSignal; readonly inputBudgetTokens: number }): Promise<{ readonly text: string; readonly usage: Usage }> {
  const provider = options.provider.displayName;
  const transcript = fitToBudget(renderForSummary(conversationOf(options.events)), options.inputBudgetTokens * charactersPerToken);
  let text = "";
  let done: Extract<ModelEvent, { type: "done" }> | null = null;
  try {
    for await (const event of options.provider.stream({
      model: options.series.model,
      system: handoverInstructions,
      messages: [{ role: "user", content: [{ type: "text", text: `${previousSummary(options.series)}The conversation:\n\n${transcript}` }] }],
      tools: [],
      maxOutputTokens: 1_000,
      signal: options.signal,
    })) {
      if (event.type === "text") text += event.delta;
      if (event.type === "done") done = event;
    }
  } catch (error) {
    throw error instanceof ModelError ? error : new ModelError({ kind: "malformed_response", provider, message: `The handover failed: ${String(error)}`, cause: error });
  }
  if (done === null || done.stopReason !== "finished" || text.trim() === "") throw new ModelError({ kind: "malformed_response", provider, message: "The handover came back unfinished", ...(done ? { usage: done.usage } : {}) });
  return { text: text.trim(), usage: done.usage };
}

export async function planCompaction(options: {
  readonly provider: ModelProvider;
  readonly series: Series;
  /** The events of the current series, after its `series_started`. */
  readonly events: readonly LogEvent[];
  readonly at: string;
  readonly signal: AbortSignal;
  /** How much of the model's window the summarizer's input may take. */
  readonly inputBudgetTokens: number;
}): Promise<CompactionPlan> {
  const provider = options.provider.displayName;
  const keepFrom = recentStart(options.events);
  const summarized = conversationOf(options.events.slice(0, keepFrom));
  const transcript = fitToBudget(renderForSummary(summarized), options.inputBudgetTokens * charactersPerToken);
  let summary = "";
  let done: Extract<ModelEvent, { type: "done" }> | null = null;
  try {
    for await (const event of options.provider.stream({
      model: options.series.model,
      system: summarizerInstructions,
      messages: [{ role: "user", content: [{ type: "text", text: `${previousSummary(options.series)}The conversation:\n\n${transcript}` }] }],
      tools: [],
      maxOutputTokens: 4_000,
      signal: options.signal,
    })) {
      if (event.type === "text") summary += event.delta;
      if (event.type === "done") done = event;
    }
  } catch (error) {
    throw error instanceof ModelError ? error : new ModelError({ kind: "malformed_response", provider, message: `The summary failed: ${String(error)}`, cause: error });
  }
  if (done === null) throw new ModelError({ kind: "malformed_response", provider, message: "The summary's reply ended without finishing" });
  // A refused, cut-off or empty summary would silently drop everything before the kept part.
  if (done.stopReason !== "finished" || summary.trim() === "") {
    throw new ModelError({ kind: "malformed_response", provider, message: `The summary came back ${summary.trim() === "" ? "empty" : done.stopReason}; the session was left as it was`, usage: done.usage });
  }
  return {
    start: {
      ...options.series.start,
      // The model now, not the one the series began on: a model chosen since goes on after the compaction.
      model: options.series.model,
      at: options.at,
      // Labeled as the model's, since a summary can be wrong; the quotes are the person's own words.
      summary: `Summary written by ${options.series.model}; where it disagrees with the person's own words quoted after it, their words are right.\n\n${summary.trim()}`,
      // Only the person's own messages: a note of hubnx Agent's must never become a quote that outranks the summary.
      quotes: quotesFrom(options.series.start.quotes, conversationOf(options.events.slice(0, keepFrom).filter((event) => event.type !== "user_message" || isPersonsOwn(event)))),
    },
    // Only the conversation is copied: failed calls and summaries were counted where they happened.
    kept: options.events.slice(keepFrom).flatMap((event): LogEvent[] => {
      switch (event.type) {
        // Marked as copies, so the person's log shows each action once, where it happened.
        case "user_message":
        case "tool_result":
        case "turn_interrupted":
          return [{ ...event, copied: true }];
        case "assistant_turn":
          // As text and calls: Anthropic refuses reasoning blocks re-sent after a summary.
          return [{ ...event, replay: null, copied: true }];
        default:
          return [];
      }
    }),
    usage: done.usage,
  };
}

/**
 * Where the kept part begins: a message from the person, so no tool result is kept without its call. The
 * latest request is always kept word for word; the first exchange is always summarized, so a compaction
 * always frees something (a session whose size is mostly its tool list would otherwise "compact" every turn
 * and keep everything).
 */
function recentStart(events: readonly LogEvent[]): number {
  const userMessages = events.flatMap((event, index) => (event.type === "user_message" ? [index] : []));
  const candidates = userMessages.slice(1);
  if (candidates.length === 0) throw new ModelError({ kind: "bad_request", provider: "hubnx Agent", message: "Nothing before the latest request to summarize; the request itself is too long for the model" });
  let start = candidates.at(-1)!;
  for (const index of [...candidates].reverse()) {
    if (JSON.stringify(events.slice(index)).length > keepRecentTokens * charactersPerToken) break;
    start = index;
  }
  return start;
}

/** The messages a stretch of the series' events make, for the summarizer. */
function conversationOf(events: readonly LogEvent[]): Message[] {
  const messages: Message[] = [];
  for (const event of events) {
    if (event.type === "user_message") messages.push({ role: "user", content: event.content });
    else if (event.type === "assistant_turn") messages.push({ role: "assistant", text: event.text, toolCalls: event.toolCalls });
    else if (event.type === "tool_result") messages.push({ role: "tool", toolCallId: event.toolCallId, toolName: event.toolName, output: event.output, outcome: event.outcome });
  }
  return messages;
}

function previousSummary(series: Series): string {
  return series.start.summary === null ? "" : `Keep everything in this earlier summary, updated by what follows:\n\n${series.start.summary}\n\n`;
}

/** Earlier quotes first, then the newly summarized messages, within the budget. */
function quotesFrom(earlier: readonly string[], summarized: readonly Message[]): string[] {
  const fresh = summarized.flatMap((message) => {
    if (message.role !== "user") return [];
    // A file's words and a forwarded message's aren't the person's: a link in one quoted here would become theirs.
    const text = message.content.flatMap((part) => (part.type === "text" && part.cameFrom === undefined ? [part.text] : [])).join(" ");
    // The time line each message opens with isn't the person's words.
    const words = text.replace(/^\[[^\]]*\]\s*/, "").replace(/\s+/g, " ").trim();
    return words === "" ? [] : [clip(words, quoteLimit)];
  });
  const kept: string[] = [];
  let used = 0;
  for (const quote of [...earlier, ...fresh]) {
    if (used + quote.length > quotesBudget) break;
    kept.push(quote);
    used += quote.length;
  }
  return kept;
}

/** The conversation as plain text for the summarizer. */
export function renderForSummary(messages: readonly Message[]): string {
  return messages
    .map((message) => {
      switch (message.role) {
        case "user":
          // The person's words are clipped only when very long (a pasted document): rules are short.
          return `PERSON: ${clip(message.content.map((part) => (part.type === "text" ? part.text : "[an image]")).join("\n"), 4_000)}`;
        case "assistant":
          return [
            message.text ? `SUREHAND: ${clip(message.text, 2_000)}` : "",
            ...message.toolCalls.map((call) => `SUREHAND called ${call.name} with ${clip(JSON.stringify(call.input), 500)}`),
          ]
            .filter(Boolean)
            .join("\n");
        case "tool":
          return `RESULT of ${message.toolName}${message.outcome === "failed" ? " (failed)" : ""}: ${clip(message.output, 1_000)}`;
      }
    })
    .filter(Boolean)
    .join("\n\n");
}

/** Keeps the start and the end when the transcript is too long for the summarizer: the oldest rules and the latest state. */
function fitToBudget(transcript: string, maxCharacters: number): string {
  if (transcript.length <= maxCharacters) return transcript;
  const half = Math.floor(maxCharacters / 2);
  return `${transcript.slice(0, half)}\n\n[… ${transcript.length - 2 * half} characters of the middle left out …]\n\n${transcript.slice(-half)}`;
}

function clip(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit)} [… ${text.length - limit} more characters]`;
}
