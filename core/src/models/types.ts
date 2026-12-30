// The model layer's one interface. Every provider (OpenAI-compatible, Anthropic, Google, and the
// subscription routes) turns a ModelRequest into the same stream of ModelEvents, so the agent loop never
// knows which company answered. Memory and persona live in plain files, never in a provider, so switching
// model loses nothing (docs/decisions/models-and-imports.md).

/** A JSON Schema object describing a tool's input, as the model sees it. */
export type JsonSchema = { readonly [key: string]: unknown };

export type ToolSpec = {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: JsonSchema;
};

/**
 * Where words that aren't the person's own came from: a file they sent, or a message they forwarded. `named` is how a
 * card names it ("the file “report.pdf”"). Their links and addresses are outside ones, as an email's are.
 */
export type WordsFrom = { readonly kind: "file" | "forwarded message"; readonly named: string };

/** A part of a message to the AI. Text with a `cameFrom` isn't the person's own; the person's own words have none. */
export type UserPart =
  | { readonly type: "text"; readonly text: string; readonly cameFrom?: WordsFrom }
  | { readonly type: "image"; readonly mediaType: string; readonly base64: string };

export type ToolCall = {
  readonly id: string;
  readonly name: string;
  /** The parsed JSON input. A call whose input wasn't valid JSON arrives as a BadToolCall instead. */
  readonly input: unknown;
};

/** A call the model asked for but that wasn't passed on (a `bad_tool_call`): recorded so its error answer has a call to answer. */
export type HeldBackCall = { readonly id: string; readonly name: string; readonly rawInput: string };

export type Message =
  | { readonly role: "user"; readonly content: readonly UserPart[] }
  | {
      readonly role: "assistant";
      readonly text: string;
      readonly toolCalls: readonly ToolCall[];
      /** Calls held back as bad; each is answered with a failed tool result, never run. */
      readonly heldBackCalls?: readonly HeldBackCall[];
      /** The provider's own record of this turn, when it gave one (the done event's `replay`). */
      readonly replay?: ProviderReplay;
    }
  | {
      readonly role: "tool";
      readonly toolCallId: string;
      readonly toolName: string;
      readonly output: string;
      readonly outcome: "succeeded" | "failed";
    };

/**
 * A turn exactly as the provider wrote it, kept so the same provider gets it back unchanged. Anthropic's
 * reasoning blocks carry a signature bound to the conversation, and OpenAI's reasoning items are encrypted
 * and must come back in their order; DeepSeek refuses a tool conversation whose reasoning isn't sent back.
 * Rebuilt from text and tool calls, the reasoning is lost. Opaque to everything but the provider that wrote
 * it; every other provider reads the turn's text and tool calls.
 */
export type ProviderReplay =
  | { readonly format: "anthropic-messages"; readonly content: readonly unknown[] }
  | { readonly format: "openai-responses"; readonly items: readonly unknown[] }
  | { readonly format: "chat-completions"; readonly reasoningContent: string };

export type ModelRequest = {
  /** The provider's own model id, such as `gpt-5.5` or `qwen2.5:3b`. */
  readonly model: string;
  readonly system: string;
  readonly messages: readonly Message[];
  readonly tools: readonly ToolSpec[];
  readonly maxOutputTokens: number;
  readonly signal?: AbortSignal;
  /**
   * The provider's own web search, offered for this call (docs/decisions/v1-step2.md › 2c), with how many searches
   * it may run; absent, none. A provider that can't cap them (a ChatGPT plan) reports each, and the turn stops it.
   * `storedOnly`: from what the search company has stored, never a page opened live. A live one is an address the AI
   * wrote reaching its site with no card, so not once the conversation holds an email's or a file's words (guard.ts).
   */
  readonly webSearch?: { readonly maxUses: number; readonly storedOnly?: true };
};

/** `paused`: the provider paused a long step of its own (Anthropic's web search, `pause_turn`); the next call goes on with it. */
/** A page a reply cites, from the provider's own web search. */
export type WebSource = { readonly url: string; readonly title: string };

export type StopReason = "finished" | "tool_calls" | "max_tokens" | "refused" | "paused";

/** One reply's token counts. Providers count differently; these mean the same for all of them. */
export type Usage = {
  /** Every input token the model read, including those read from or written to the cache. */
  readonly inputTokens: number;
  readonly outputTokens: number;
  /** Of inputTokens, those read from the provider's cache (cheaper). */
  readonly cachedInputTokens: number;
  /**
   * Of inputTokens, those written to the cache for later turns (Anthropic and OpenAI's newest models charge
   * extra for them). Null when the reply doesn't say: OpenAI's Chat Completions format has no documented field.
   */
  readonly cacheWriteInputTokens: number | null;
  /** The cost the provider itself reported (OpenRouter does); null when it reports none. */
  readonly reportedCostUsd: number | null;
  /** Web searches the provider ran in this call, each priced on its own (cost.ts); absent, none. */
  readonly webSearches?: number;
};

export type ModelEvent =
  | { readonly type: "text"; readonly delta: string }
  | { readonly type: "tool_call"; readonly call: ToolCall }
  /** A tool call whose input the model got wrong; the loop answers it with an error, never runs it. */
  | {
      readonly type: "bad_tool_call";
      readonly id: string;
      readonly name: string;
      readonly rawInput: string;
      readonly problem: string;
    }
  /** A web search the provider ran, as it happens: the turn counts them where the request can't cap them. */
  | { readonly type: "web_search" }
  /** The provider read the web for the reply without a billed search (OpenAI's `open_page`): outside content too. */
  | { readonly type: "web_read" }
  /** A page the reply drew on, from the provider's own citations: shown as a link under the reply. */
  | ({ readonly type: "source" } & WebSource)
  | { readonly type: "done"; readonly stopReason: StopReason; readonly usage: Usage; readonly replay?: ProviderReplay };

export interface ModelProvider {
  /** Shown to the person in the log and in errors, such as "OpenRouter". */
  readonly displayName: string;
  /** Its own web search: "capped" where a request can limit the searches, "uncapped" where it can't; absent, none. */
  readonly webSearch?: "capped" | "uncapped";
  stream(request: ModelRequest): AsyncIterable<ModelEvent>;
}

export type ModelErrorKind =
  | "auth" // the key or sign-in was refused
  | "billing" // the account is out of credit or its payment failed
  | "spending_cap" // hubnx Agent's own monthly cap would be passed; nothing was sent
  | "rate_limited"
  // A ChatGPT plan's allowance is used up for now (Plus: a five-hour window shared by every app): never retried, and
  // never a guessed time, only ChatGPT's usage page, as OpenAI's guidelines ask (developers.openai.com/siwc).
  | "plan_limit"
  | "overloaded" // the provider is down or busy; worth retrying later
  | "bad_request" // our request was wrong; retrying won't help
  | "needs_setup" // the AI's own app on this computer needs a setting changed (LM Studio's context); its message says how
  | "network"
  | "cancelled"
  | "malformed_response"; // the provider answered something we couldn't read

/** Every model failure is one of these, so the loop can tell the person what happened and what to do. */
export class ModelError extends Error {
  readonly kind: ModelErrorKind;
  readonly provider: string;
  readonly status: number | null;
  /**
   * What the failed reply had used when it failed, if the provider said: a billed reply that ends in an
   * error still counts toward the spending cap. Null when nothing was reported; the cap then assumes the worst.
   */
  readonly usage: Usage | null;
  /** How long the provider asked us to wait before trying again (its `Retry-After`), when it said. */
  readonly retryAfterMs: number | null;
  /**
   * For a `spending_cap` refusal, which limit refused: the person's monthly cap, or one schedule's own limit.
   * Null when the cap couldn't be checked at all (a busy record, a model with no price): a passing problem or
   * a setting, never a reason to pause a schedule for the month (the schedules review, 2026-11-13).
   */
  /** Which limit refused it: the month's cap, a schedule's own, or the extra a task was allowed past the cap. */
  readonly spendingLimit: "overall" | "schedule" | "task_allowance" | null;
  /** For a refusal at a limit: what the refused call could have cost, and what had been spent (step 3's review, core 1). */
  readonly refusedUsd: { readonly worstCase: number; readonly spent: number } | null;
  /**
   * The service can't have charged for the call: it never got the request, or refused it before any model ran (http.ts). The
   * spending cap counts nothing for it; any other failure that says nothing of its use counts at its worst case.
   */
  readonly unbilled: boolean;

  constructor(options: { kind: ModelErrorKind; provider: string; message: string; status?: number; usage?: Usage | null; retryAfterMs?: number | null; spendingLimit?: "overall" | "schedule" | "task_allowance"; refusedUsd?: { readonly worstCase: number; readonly spent: number }; unbilled?: boolean; cause?: unknown }) {
    super(`${options.provider}: ${options.message}`, { cause: options.cause });
    this.name = "ModelError";
    this.kind = options.kind;
    this.provider = options.provider;
    this.status = options.status ?? null;
    this.usage = options.usage ?? null;
    this.retryAfterMs = options.retryAfterMs ?? null;
    this.spendingLimit = options.spendingLimit ?? null;
    this.refusedUsd = options.refusedUsd ?? null;
    this.unbilled = options.unbilled ?? false;
  }

  /** The same failure, carrying the usage seen before it. */
  withUsage(usage: Usage | null): ModelError {
    if (usage === null || this.usage !== null) return this;
    const copy = new ModelError({ kind: this.kind, provider: this.provider, message: this.message.slice(this.provider.length + 2), usage, retryAfterMs: this.retryAfterMs, ...(this.spendingLimit ? { spendingLimit: this.spendingLimit } : {}), cause: this.cause });
    Object.defineProperty(copy, "status", { value: this.status });
    return copy;
  }
}
