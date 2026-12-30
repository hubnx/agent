// A session's history as a JSON Lines file: one event per line, only ever appended. A person can read it
// and back it up, and nothing in it is rewritten, which keeps Claude's reasoning valid and every provider's
// cache warm (docs/port/agent-loop.md). Squeezing a long session to fit starts a new series in the same
// file; earlier lines stay as they were.

import { mkdir, open, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { CallCost, HeldBackCall, Message, ModelErrorKind, ModelRoute, ProviderReplay, StopReason, ToolCall, ToolSpec, Usage, UserPart, WebSource } from "../models/index.ts";
import type { MailSeen } from "../safety/gate.ts";

export type LogEvent =
  /**
   * Starts a series: the system prompt and tools are fixed for every turn until the next series. The first
   * line of every log, and the first after a compaction, whose summary opens the new series.
   */
  | {
      readonly type: "series_started";
      readonly at: string;
      readonly route: ModelRoute;
      readonly model: string;
      readonly systemPrompt: string;
      readonly tools: readonly ToolSpec[];
      /** A compacted series' summary, labeled as the model's; null for a session's first series. */
      readonly summary: string | null;
      /**
       * The person's own earlier words, quoted oldest first: kept in a field of their own, so a summarizer
       * that copies them can never pass its own words off as theirs.
       */
      readonly quotes: readonly string[];
      /**
       * The latest outside content the conversation had read before this series began (a web page, an
       * e-mail), carried through compaction so approval cards keep naming it.
       */
      readonly outsideContentRead: string | null;
      /** Which version of each memory file the system prompt holds; null for a conversation without memory. */
      readonly memoryVersions: Readonly<Record<string, string>> | null;
    }
  /** A memory file changed mid-conversation (by the person or the memory tool): its new text, appended. */
  | { readonly type: "memory_changed"; readonly at: string; readonly file: string; readonly text: string; readonly hash: string }
  /**
   * The person chose another model from the same company (docs/decisions/v1-step2.md › 2d): the conversation goes on
   * with it, its earlier turns' provider-only reasoning left behind, since that belongs to the model that wrote it.
   */
  | { readonly type: "model_changed"; readonly at: string; readonly model: string }
  /**
   * A provider that can't cap its searches ran past the hard stop, and its reply was cut off and not kept
   * (agent/turn.ts): recorded after the last whole step, never between a call and its result.
   */
  | { readonly type: "search_stopped"; readonly at: string; readonly searches: number }
  /** `copied`: a copy compaction kept from before its summary; it happened once, where it first appears. */
  /** `fromSurehand`: hubnx Agent's own note to the AI (an "Ask me again" result), never a request of the person's. */
  | { readonly type: "user_message"; readonly at: string; readonly content: readonly UserPart[]; readonly copied?: true; readonly fromSurehand?: true }
  /**
   * What came of a card asked again (`askedAs`: its `<call>~<n>`), against the call it was for: the Log and receipts
   * say the step as it ended, not as its first card did (step 3's review, core 4). The model reads it as the note
   * that follows.
   */
  | { readonly type: "asked_again"; readonly at: string; readonly toolCallId: string; readonly askedAs: string; readonly outcome: "succeeded" | "failed"; readonly ended?: "not_run" | "may_have_run"; readonly output: string }
  | {
      readonly type: "assistant_turn";
      readonly at: string;
      readonly text: string;
      readonly toolCalls: readonly ToolCall[];
      readonly heldBackCalls: readonly HeldBackCall[];
      readonly replay: ProviderReplay | null;
      readonly stopReason: StopReason;
      readonly usage: Usage;
      readonly cost: CallCost;
      /** The pages the reply cites from its web searches, shown under it as links. */
      readonly sources?: readonly WebSource[];
      /** A copy compaction kept from before its summary: its usage and cost were counted when it first happened. */
      readonly copied?: true;
    }
  | {
      readonly type: "tool_result";
      readonly at: string;
      readonly toolCallId: string;
      readonly toolName: string;
      readonly output: string;
      readonly outcome: "succeeded" | "failed";
      /**
       * For a failed call, how far it got, as a fact for receipts and cards (never read from the output's words):
       * `not_run` never started; `may_have_run` started, and was cut off (stopped, closed, crashed) with its result
       * unknown. Absent: it ran and failed, or it succeeded.
       */
      readonly ended?: "not_run" | "may_have_run";
      /** A mail tool's result: who sent each message it showed, and the addresses and links in them. */
      readonly mail?: MailSeen;
      readonly copied?: true;
    }
  /**
   * Outside content (a web page, an e-mail, someone else's message) reached the conversation: written when it
   * happens, so the warning it raises never depends on the tool that read it still being there (the second
   * review, 2026-11-13).
   */
  | { readonly type: "outside_content_read"; readonly at: string; readonly tool: string; readonly source: string }
  /**
   * A tool call the gate judged: asked about (and the person's answer), run on a standing yes, or refused.
   * The person's log shows every one; the model never sees these (docs/port/the-log.md).
   */
  | {
      readonly type: "approval";
      /** A refusal of a request the tool couldn't make sense of: the AI's slip, kept out of receipts once it got it right. */
      readonly invalidRequest?: true;
      readonly at: string;
      readonly toolCallId: string;
      readonly tool: string;
      readonly summary: string;
      /** The outside content read before the request, as its card showed it. */
      readonly cameAfter: string | null;
      readonly answer: "yes_once" | "yes_always" | "yes_edited" | "draft" | "no" | "no_answer_in_time" | "standing_yes" | "refused";
      /** For an edited yes: the text the person changed it to, which is what ran. */
      readonly edited?: string;
      readonly reason: string | null;
      /** For no answer in time: when its card was due, and, when the computer slept through that, when it woke. */
      readonly answerBy?: string;
      readonly asleepUntil?: string;
    }
  /** A model call that failed; kept for the spending cap when the provider said what it used. */
  | {
      readonly type: "model_call_failed";
      readonly at: string;
      readonly kind: ModelErrorKind;
      readonly message: string;
      readonly usage: Usage | null;
      readonly cost: CallCost | null;
      /**
       * The service refused the request over a picture in it (an AI only tried, not known to see pictures): the
       * pictures are left out of the conversation from here, so the next message isn't refused for the same one.
       */
      readonly refusedPictures?: true;
    }
  /** A last line a crash cut short, removed before the next turn. Its text is kept here: if it was a billed reply, its cost is in it. */
  | { readonly type: "log_repaired"; readonly at: string; readonly droppedText: string }
  /** The summarizer's call when a session was compacted: no part of the conversation, but counted for the cap. */
  | { readonly type: "summary_call"; readonly at: string; readonly usage: Usage; readonly cost: CallCost }
  /** A turn that ended before its work did: the next turn is told, so it checks before repeating anything. */
  | { readonly type: "turn_interrupted"; readonly at: string; readonly reason: "stopped" | "failed" | "round_cap" | "crashed"; readonly detail: string; readonly copied?: true };

/** Where a person's sessions live: one file per session key, under their own data folder. */
export function sessionLogPath(dataFolder: string, sessionKey: string): string {
  // Keys hold channel and chat ids; anything outside a plain file-name alphabet is escaped, never dropped,
  // so two keys can't map to one file.
  const fileName = [...sessionKey].map((character) => (/[A-Za-z0-9._-]/.test(character) ? character : `%${character.codePointAt(0)!.toString(16).padStart(2, "0")}`)).join("");
  return join(dataFolder, "sessions", `${fileName}.jsonl`);
}

/** Appends one event and waits until it's on disk, so the person's message is saved before anything acts on it. */
export async function appendEvent(path: string, event: LogEvent): Promise<void> {
  await appendEvents(path, [event]);
}

/** Appends several events in one write, so a crash can't leave half of a group (a compaction's copies) behind. */
export async function appendEvents(path: string, events: readonly LogEvent[]): Promise<void> {
  if (events.length === 0) return;
  await mkdir(dirname(path), { recursive: true });
  const file = await open(path, "a", 0o600);
  try {
    // appendFile writes all of it or fails; a short write would glue the next line onto this one.
    await file.appendFile(events.map((event) => `${JSON.stringify(event)}\n`).join(""));
    await file.sync();
  } finally {
    await file.close();
  }
}

export type LoadedLog = {
  readonly events: readonly LogEvent[];
  /** A last line cut short, as a crash mid-write leaves it: set aside, and reported rather than hidden. */
  readonly unreadableLastLine: string | null;
};

export async function readLog(path: string): Promise<LoadedLog> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { events: [], unreadableLastLine: null };
    throw error;
  }
  const lines = text.split("\n");
  const last = lines.pop();
  // A file always ends in a newline; text after the last one is a line whose write never finished.
  const unfinished = last !== undefined && last !== "" ? last : null;
  const events = lines.map((line, index) => {
    try {
      return JSON.parse(line) as LogEvent;
    } catch {
      throw new Error(`Session log ${path}: line ${index + 1} isn't readable; the log was changed outside hubnx Agent`);
    }
  });
  return { events, unreadableLastLine: unfinished };
}

/** The current series: its fixed prompt and tools, and its history as messages for the next model call. */
export type Series = {
  readonly start: Extract<LogEvent, { type: "series_started" }>;
  /** The model its next call goes to: the start's, or the last one chosen since (`model_changed`). */
  readonly model: string;
  readonly messages: readonly Message[];
};

/**
 * Whether an event is the person's own message (a copy compaction kept included), never hubnx Agent's own note to the
 * AI (an "Ask me again" result), which may carry a tool's output. The one rule for addresses the person gave, the
 * card's "You asked …", the summary's quotes and the Log (2026-11-29 review: a note's link counted as the person's).
 */
export function isPersonsOwn(event: LogEvent): event is Extract<LogEvent, { type: "user_message" }> {
  return event.type === "user_message" && event.fromSurehand !== true;
}

/** A card asked again has its own approval id, `<call>~<n>`, for the same original call. */
export function originalCallId(approvalId: string): string {
  return approvalId.replace(/~\d+$/, "");
}

export function currentSeries(events: readonly LogEvent[]): Series | null {
  const startIndex = events.findLastIndex((event) => event.type === "series_started");
  if (startIndex === -1) return null;
  const start = events[startIndex] as Extract<LogEvent, { type: "series_started" }>;
  let model = start.model;
  let messages: Message[] = [];
  // A compacted series opens with its summary, as a user message: some servers refuse a conversation that
  // starts with an assistant turn (OpenClaw #38962).
  if (start.summary !== null) messages.push(userNote(`The conversation before this point was summarized:\n\n${start.summary}${quotesSection(start.quotes)}`));
  for (const event of events.slice(startIndex + 1)) {
    switch (event.type) {
      case "user_message":
        messages.push({ role: "user", content: event.content });
        break;
      case "assistant_turn":
        messages.push({
          role: "assistant",
          text: event.text,
          toolCalls: event.toolCalls,
          ...(event.heldBackCalls.length > 0 ? { heldBackCalls: event.heldBackCalls } : {}),
          ...(event.replay ? { replay: event.replay } : {}),
        });
        break;
      case "tool_result":
        messages.push({ role: "tool", toolCallId: event.toolCallId, toolName: event.toolName, output: event.output, outcome: event.outcome });
        break;
      case "turn_interrupted":
        messages.push(userNote(interruptionNote(event)));
        break;
      case "memory_changed":
        messages.push(userNote(`${event.file} changed; this version replaces the earlier one:\n\n${event.text.trim() || "(now empty)"}`));
        break;
      case "search_stopped":
        messages.push(userNote(`Searching ran past ${event.searches} searches for this request and was stopped; nothing from that reply was kept. Answer from what you know, say what you couldn't check, and tell the person they can say "search more" to try again.`));
        break;
      case "model_changed":
        model = event.model;
        // Anthropic's signed thinking and OpenAI's encrypted reasoning are the old model's alone.
        messages = messages.map((message) => (message.role === "assistant" && message.replay ? withoutReplay(message) : message));
        break;
      case "model_call_failed":
        // Failed calls are for the spending cap, not the model; except that a refused picture is never sent again.
        if (event.refusedPictures) messages = messages.map(withoutPictures);
        break;
      default:
        break;
    }
  }
  return { start, model, messages };
}

function withoutPictures(message: Message): Message {
  if (message.role !== "user" || !message.content.some((part) => part.type === "image")) return message;
  return { ...message, content: message.content.map((part): UserPart => (part.type === "image" ? { type: "text", text: "[A picture was here: the AI couldn't see it.]" } : part)) };
}

function withoutReplay(message: Extract<Message, { role: "assistant" }>): Message {
  const { replay: _old, ...kept } = message;
  return kept;
}

export const quotesHeading = "## The person's own words, earlier (quoted, oldest first)";

function quotesSection(quotes: readonly string[]): string {
  return quotes.length === 0 ? "" : `\n\n${quotesHeading}\n${quotes.map((quote) => `- ${quote}`).join("\n")}`;
}

/** Words from hubnx Agent itself, not the person, marked so the model can tell them apart. */
export function userNote(text: string): Message {
  return { role: "user", content: [{ type: "text", text: `[hubnx Agent] ${text}` }] };
}

function interruptionNote(event: Extract<LogEvent, { type: "turn_interrupted" }>): string {
  const how = { stopped: "was stopped by the person", round_cap: "reached its limit of steps", failed: "failed", crashed: "was cut off when hubnx Agent stopped unexpectedly" }[event.reason];
  return `The previous turn ${how} before it finished (${event.detail}). Work it started may be half-done: check before repeating any action.`;
}
