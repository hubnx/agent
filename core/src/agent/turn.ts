// One turn of the agent: the person's message, then rounds of model call and tool calls until the model
// replies without asking for tools, the round cap is reached, or the person stops it. Every event goes to
// the session's log as it happens, and every tool call gets a result, so the log is always a conversation a
// provider accepts (docs/port/agent-loop.md).

import {
  callCost,
  ModelError,
  pictureRefusal,
  type HeldBackCall,
  type Message,
  type ModelErrorKind,
  type ModelProvider,
  type ModelRequest,
  type ProviderReplay,
  type StopReason,
  type ToolCall,
  type Usage,
  type UserPart,
  type WebSource,
} from "../models/index.ts";
import type { MailSeen } from "../safety/gate.ts";
import { currentSeries, type LogEvent, type Series } from "./session-log.ts";
import { withCredits } from "./credits.ts";
import { withSources } from "./sources.ts";
import { withoutEchoedStamp } from "./stamp.ts";

/** `ended`, for a failed call: how far it got (session-log.ts › tool_result). */
/** `mail`: a mail tool's facts about the messages it showed, from their headers (kept in the log; step 5's review, E3). */
export type ToolOutcome = { readonly output: string; readonly outcome: "succeeded" | "failed"; readonly ended?: "not_run" | "may_have_run"; readonly mail?: MailSeen };

export type AgentTool = {
  readonly spec: { readonly name: string };
  /** A tool that must not run beside others (it changes what others read); its batch runs one call at a time. */
  readonly runsAlone?: boolean;
  /** `call.id` ties a run to the approval card its describe built (two cards for one target are told apart). */
  run(input: unknown, signal: AbortSignal, call?: { readonly id: string }): Promise<ToolOutcome>;
  /** The line a reply must carry when this tool's data was used, as the data's license asks: added by code (credits.ts). */
  readonly credit?: string;
};

/** `input`: what to run instead of the AI's own input, when the person edited it or chose a draft (v1-screens.md › Step 5). */
export type ApprovalDecision = { readonly decision: "allowed"; readonly input?: unknown } | { readonly decision: "declined"; readonly reason: string };

export type TurnSettings = {
  readonly provider: ModelProvider;
  /** The session's current series: its system prompt and tools are what every call sends, unchanged. */
  readonly series: Series;
  /** The tools that can run now, by name. A call to one the series lists but that's gone gets a failed result. */
  readonly tools: readonly AgentTool[];
  /**
   * Step 3's rules decide; until then, the caller asks the person about every call. Only an explicit
   * "allowed" runs a tool. The signal ends the wait when the person presses stop.
   */
  readonly approve: (call: ToolCall, tool: AgentTool, signal: AbortSignal) => Promise<ApprovalDecision>;
  /** A round's calls asked together where they can be (one card for a batch); those it settles aren't asked again. */
  readonly approveRound?: (calls: readonly ToolCall[], signal: AbortSignal) => Promise<ReadonlyMap<string, ApprovalDecision>>;
  /** Appends to the session's log; nothing counts as done until it's recorded. */
  readonly record: (event: LogEvent) => Promise<void>;
  /** Messages the person sent while the turn ran; taken before each model call after the first. */
  readonly takeSteering: () => readonly (readonly UserPart[])[];
  readonly signal: AbortSignal;
  readonly onText?: (delta: string) => void;
  /**
   * The text streamed so far won't be the reply: its round went on to take steps, its call is tried again, or the turn
   * ended (its reply is then said as a message). A window showing the reply as it's written clears it (0.1.1).
   */
  readonly onTextWithdrawn?: () => void;
  /** A reply searched the web: its results are outside content, and its pages' addresses are seen (guard.ts). */
  readonly searched?: (sources: readonly WebSource[]) => Promise<void>;
  /** Whether a search now reads only stored copies: the conversation holds someone else's words (guard.ts); asked before each call. */
  readonly searchStoredOnly?: () => boolean;
  /** A model call failed and is tried again: text already shown from it should be withdrawn. */
  readonly onRetry?: (attempt: number, waitMs: number) => void;
  /**
   * The month's cap refused a call: true when the person let this task go on a little past it (v1-screens.md › Step
   * 3), and the same call is made again. Asked once a turn; absent where nobody watches (a schedule's run).
   */
  readonly onCapReached?: (refusal: ModelError) => Promise<boolean>;
  readonly maxRounds?: number;
  readonly maxOutputTokens?: number;
  readonly now?: () => Date;
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
};

export type TurnOutcome = {
  /** `empty`: the model finished with neither words nor calls (a reasoning model can spend its budget thinking). */
  readonly ended: "replied" | "empty" | "cut_off" | "refused" | "stopped" | "failed" | "round_cap";
  /** The final reply's text (empty when the turn ended without one). */
  readonly text: string;
  readonly error?: ModelError;
};

const defaultMaxRounds = 25;
// Rate limits and overloads pass with time; nothing else does. A network failure may have been billed, but
// it's counted (model_call_failed) like any other call.
const retryable: ReadonlySet<ModelErrorKind> = new Set(["rate_limited", "overloaded", "network"]);
const maxAttempts = 5;
const maxRetryWindowMs = 120_000;

/**
 * Runs one turn. `incoming` is the person's message, recorded first; or "already_in_series" when the
 * session saved it before compacting, so a crash during a summary couldn't lose it.
 */
export async function runTurn(settings: TurnSettings, incoming: readonly UserPart[] | "already_in_series"): Promise<TurnOutcome> {
  try {
    return await runRounds(settings, incoming);
  } finally {
    // However it ended, before its reply is said: the reply never shows twice, and a failure never under old words.
    settings.onTextWithdrawn?.();
  }
}

async function runRounds(settings: TurnSettings, incoming: readonly UserPart[] | "already_in_series"): Promise<TurnOutcome> {
  const now = settings.now ?? (() => new Date());
  const at = () => now().toISOString();
  const { route, systemPrompt, tools: seriesTools } = settings.series.start;
  const { model } = settings.series;
  const messages: Message[] = [...settings.series.messages];
  // The credits owed by tools that succeeded in this turn, shown under the final reply (credits.ts).
  const credits = new Set<string>();
  const record = async (event: LogEvent, message?: Message) => {
    await settings.record(event);
    if (message) messages.push(message);
    if (event.type === "tool_result" && event.outcome === "succeeded") {
      const credit = settings.tools.find((tool) => tool.spec.name === event.toolName)?.credit;
      if (credit) credits.add(credit);
    }
  };

  if (incoming !== "already_in_series") await record({ type: "user_message", at: at(), content: incoming }, { role: "user", content: incoming });

  // Pages cited by any reply in this turn, shown under the final one; searches run so far.
  const sources = new Map<string, string>();
  let searches = 0;
  const finish = (ended: TurnOutcome["ended"], text: string): TurnOutcome => ({ ended, text: withSources(withCredits(text, credits), [...sources].map(([url, title]) => ({ url, title }))) });

  const maxRounds = settings.maxRounds ?? defaultMaxRounds;
  let askedAtCap = false;
  for (let round = 1; round <= maxRounds; round++) {
    if (round > 1) {
      for (const content of settings.takeSteering()) await record({ type: "user_message", at: at(), content }, { role: "user", content });
    }

    let reply: ModelReply;
    try {
      const left = searchesPerRequest - searches;
      const webSearch = settings.provider.webSearch && left > 0 ? { maxUses: left, ...(settings.searchStoredOnly?.() ? { storedOnly: true as const } : {}) } : undefined;
      // A provider that can't cap its searches is stopped only at the hard stop, then asked again without searching.
      const result = await callModel(settings, { model, system: systemPrompt, messages, tools: seriesTools, at, ...(webSearch ? { webSearch } : {}) }, settings.provider.webSearch === "uncapped" && webSearch ? searchHardStop - searches : null);
      if (result === "search_limit") {
        searches = searchHardStop;
        const stopped: LogEvent = { type: "search_stopped", at: at(), searches: searchHardStop };
        await record(stopped, currentSeries([settings.series.start, stopped])!.messages.at(-1));
        // The cut-off call's words aren't kept, so they mustn't stay on screen before the new call's (the 2026-11-29 review).
        settings.onTextWithdrawn?.();
        reply = (await callModel(settings, { model, system: systemPrompt, messages, tools: seriesTools, at }, null)) as ModelReply;
      } else reply = result;
    } catch (error) {
      const failure = asModelError(settings.provider.displayName, error);
      if (failure.kind === "spending_cap" && failure.spendingLimit === "overall" && settings.onCapReached && !askedAtCap && !settings.signal.aborted) {
        askedAtCap = true;
        if (await settings.onCapReached(failure)) {
          // The same round again: its call was refused before anything was sent.
          round--;
          continue;
        }
      }
      const stopped = failure.kind === "cancelled";
      await record({ type: "turn_interrupted", at: at(), reason: stopped ? "stopped" : "failed", detail: failure.message });
      return { ended: stopped ? "stopped" : "failed", text: "", error: failure };
    }

    const calls = reply.calls.flatMap((entry) => (entry.kind === "run" ? [entry.call] : []));
    const heldBack = reply.calls.flatMap((entry) => (entry.kind === "held_back" ? [entry.call] : []));
    const cost = callCost(route, model, reply.usage, now());
    for (const source of reply.sources) if (!sources.has(source.url)) sources.set(source.url, source.title);
    await record(
      { type: "assistant_turn", at: at(), text: reply.text, toolCalls: calls, heldBackCalls: heldBack.map(({ id, name, rawInput }) => ({ id, name, rawInput })), replay: reply.replay, stopReason: reply.stopReason, usage: reply.usage, cost, ...(reply.sources.length > 0 ? { sources: reply.sources } : {}) },
      {
        role: "assistant",
        text: reply.text,
        toolCalls: calls,
        ...(heldBack.length > 0 ? { heldBackCalls: heldBack.map(({ id, name, rawInput }) => ({ id, name, rawInput })) } : {}),
        ...(reply.replay ? { replay: reply.replay } : {}),
      },
    );

    // Whatever the web brought in is outside content from here on, for every card that follows (guard.ts): a billed
    // search, a page opened without one, or cited pages with no count (agent finding 5).
    searches += reply.searches;
    if (reply.searches > 0 || reply.readWeb || reply.sources.length > 0) await settings.searched?.(reply.sources);

    // Calls the model made are answered even when it said it had finished: a call left without a result
    // makes every later request one the provider refuses.
    const madeCalls = reply.calls.length > 0;
    // The provider paused its own long step (Anthropic's search): the next call, with this reply in it, goes on.
    if (reply.stopReason === "paused" && !madeCalls) {
      // The next call says it again with this reply in its context: a fresh draft, not this one twice.
      settings.onTextWithdrawn?.();
      continue;
    }
    if (!madeCalls || (reply.stopReason !== "tool_calls" && reply.stopReason !== "finished")) {
      for (const entry of reply.calls) await recordResult(record, at, entry.call, heldBackOutcome(entry));
      if (reply.stopReason === "max_tokens") return finish("cut_off", reply.text);
      if (reply.stopReason === "refused") return finish("refused", reply.text);
      return finish(reply.text.trim() === "" && !madeCalls ? "empty" : "replied", reply.text);
    }

    settings.onTextWithdrawn?.();
    const stopped = await runTools(settings, reply.calls, record, at);
    if (stopped) {
      await record({ type: "turn_interrupted", at: at(), reason: "stopped", detail: "stopped while tools were running" });
      return { ended: "stopped", text: reply.text };
    }
  }

  await record({ type: "turn_interrupted", at: at(), reason: "round_cap", detail: `${maxRounds} rounds of tool calls` });
  return { ended: "round_cap", text: "" };
}

/** A call in the order the model asked: to be run, or held back as bad (never run, answered with an error). */
type ReplyCall = { readonly kind: "run"; readonly call: ToolCall } | { readonly kind: "held_back"; readonly call: HeldBackCall & { readonly problem: string } };

type ModelReply = {
  readonly text: string;
  readonly calls: readonly ReplyCall[];
  readonly stopReason: StopReason;
  readonly usage: Usage;
  readonly replay: ProviderReplay | null;
  readonly searches: number;
  readonly readWeb: boolean;
  readonly sources: readonly WebSource[];
};

/**
 * Web searches one request is offered (docs/decisions/v1-step2.md › 2c): capped by the request where the provider
 * allows; on a ChatGPT plan, which doesn't, a reply that crosses them finishes and keeps what it found, then searching
 * isn't offered again in the request. Only a reply that runs on to the hard stop is cut off, as a runaway, and hubnx Agent
 * says so (step 2's review, agent findings 2, 3 and 6). "Search more" is a new request with as many again.
 */
export const searchesPerRequest = 10;
const searchHardStop = 20;

function heldBackOutcome(entry: ReplyCall): ToolOutcome {
  if (entry.kind === "held_back") return { output: `Not run: ${entry.call.problem}. Ask again with complete, valid input if it's still needed.`, outcome: "failed", ended: "not_run" };
  return { output: "Not run: the reply ended before it could be.", outcome: "failed", ended: "not_run" };
}

/** Anything a provider throws is counted and reported as a model failure: an unexpected shape is still a failed call. */
function asModelError(provider: string, error: unknown): ModelError {
  return error instanceof ModelError ? error : new ModelError({ kind: "malformed_response", provider, message: `The reply couldn't be read: ${error instanceof Error ? error.message : String(error)}`, cause: error });
}

async function callModel(
  settings: TurnSettings,
  request: { model: string; system: string; messages: readonly Message[]; tools: Series["start"]["tools"]; at: () => string; webSearch?: ModelRequest["webSearch"] },
  // A provider that can't cap its searches is stopped at this many, as they stream.
  stopAtSearches: number | null,
): Promise<ModelReply | "search_limit"> {
  const now = settings.now ?? (() => new Date());
  const sleep = settings.sleep ?? sleepFor;
  const started = Date.now();
  for (let attempt = 1; ; attempt++) {
    try {
      let text = "";
      const calls: ReplyCall[] = [];
      let searched = 0;
      let readWeb = false;
      const sources: WebSource[] = [];
      const searchStop = new AbortController();
      for await (const event of settings.provider.stream({
        model: request.model,
        system: request.system,
        messages: request.messages,
        tools: request.tools,
        maxOutputTokens: settings.maxOutputTokens ?? 16_000,
        signal: AbortSignal.any([settings.signal, searchStop.signal]),
        ...(request.webSearch ? { webSearch: request.webSearch } : {}),
      })) {
        switch (event.type) {
          case "text":
            text += event.delta;
            settings.onText?.(event.delta);
            break;
          case "tool_call":
            calls.push({ kind: "run", call: event.call });
            break;
          case "bad_tool_call":
            calls.push({ kind: "held_back", call: { id: event.id, name: event.name, rawInput: event.rawInput, problem: event.problem } });
            break;
          case "web_search":
            searched++;
            if (stopAtSearches !== null && searched >= stopAtSearches) {
              searchStop.abort();
              return "search_limit";
            }
            break;
          case "web_read":
            readWeb = true;
            break;
          case "source":
            sources.push({ url: event.url, title: event.title });
            break;
          case "done":
            return { text: withoutEchoedStamp(text), calls, stopReason: event.stopReason, usage: event.usage, replay: event.replay ?? null, searches: Math.max(searched, event.usage.webSearches ?? 0), readWeb, sources };
        }
      }
      throw new ModelError({ kind: "malformed_response", provider: settings.provider.displayName, message: "The reply ended without finishing" });
    } catch (thrown) {
      const error = asModelError(settings.provider.displayName, thrown);
      // Every failed call is logged: what it used counts toward the spending cap.
      await settings.record({
        type: "model_call_failed",
        at: request.at(),
        kind: error.kind,
        message: error.message,
        usage: error.usage,
        cost: error.usage ? callCost(settings.series.start.route, request.model, error.usage, now()) : null,
        ...(pictureRefusal(error, request.messages) ? { refusedPictures: true as const } : {}),
      });
      // The provider's own wait wins when it gave one; past the retry window, the person is told instead.
      const waitMs = Math.max(Math.min(1_000 * 2 ** (attempt - 1), 30_000), error.retryAfterMs ?? 0);
      const canRetry = retryable.has(error.kind) && attempt < maxAttempts && Date.now() - started + waitMs <= maxRetryWindowMs && !settings.signal.aborted;
      if (!canRetry) throw error;
      settings.onRetry?.(attempt, waitMs);
      settings.onTextWithdrawn?.();
      try {
        await sleep(waitMs, settings.signal);
      } catch {
        throw new ModelError({ kind: "cancelled", provider: settings.provider.displayName, message: "Stopped while waiting to retry" });
      }
    }
  }
}

/** Runs one round's calls and records their results in the order the model asked. Returns true if stopped. */
async function runTools(
  settings: TurnSettings,
  calls: readonly ReplyCall[],
  record: (event: LogEvent, message?: Message) => Promise<void>,
  at: () => string,
): Promise<boolean> {
  const byName = new Map(settings.tools.map((tool) => [tool.spec.name, tool]));
  // A call whose id an earlier one in this step already has is never run: answers and decisions are kept by id, so
  // a card's yes to one would run both (step 5's review, S17).
  const seenIds = new Set<string>();
  const repeated = new Set(calls.filter((entry) => (seenIds.has(entry.call.id) ? true : (seenIds.add(entry.call.id), false))));
  // Never throws: whatever goes wrong becomes this call's failed result, so no call is left unanswered and
  // no sibling keeps running unseen.
  // Several sends one step asked at once: one card, before any runs (v1-screens.md › Step 5).
  const runnable = calls.flatMap((entry) => (entry.kind === "run" && !repeated.has(entry) && byName.has(entry.call.name) ? [entry.call] : []));
  const batched: ReadonlyMap<string, ApprovalDecision> = settings.approveRound && runnable.length > 1 && !settings.signal.aborted ? await settings.approveRound(runnable, settings.signal).catch(() => new Map()) : new Map();
  const one = async (entry: ReplyCall): Promise<ToolOutcome> => {
    if (entry.kind === "held_back") return heldBackOutcome(entry);
    if (repeated.has(entry)) return { output: "Not run: another call in this step had the same id, so the two couldn't be told apart. Ask again with this call alone.", outcome: "failed", ended: "not_run" };
    const { call } = entry;
    if (settings.signal.aborted) return stoppedBeforeRunning;
    const tool = byName.get(call.name);
    if (!tool) return { output: `No tool named ${call.name} is available now.`, outcome: "failed", ended: "not_run" };
    let approval: ApprovalDecision | "stopped";
    try {
      approval = batched.get(call.id) ?? (await untilStopped(settings.approve(call, tool, settings.signal), settings.signal));
    } catch (error) {
      return { output: `Not run: approval couldn't be asked (${error instanceof Error ? error.message : String(error)}).`, outcome: "failed", ended: "not_run" };
    }
    if (approval === "stopped" || settings.signal.aborted) return stoppedBeforeRunning;
    // Only an explicit yes runs a tool; any other answer, however malformed, is a no.
    if (approval?.decision !== "allowed") {
      // Not always the person's no: a gate rule or a limit refuses too, and the reason says which.
      const reason = approval?.decision === "declined" && typeof approval.reason === "string" ? approval.reason : "no clear yes was given";
      return { output: `Not run: ${reason}`, outcome: "failed", ended: "not_run" };
    }
    try {
      // Raced against the stop: a tool that hangs (a page that stalls) can't hold the turn, and the person's stop
      // always ends it (the tools review, 2026-11-13).
      const outcome = await untilStopped(tool.run(approval.input ?? call.input, settings.signal, { id: call.id }), settings.signal);
      return outcome === "stopped" ? stoppedWhileRunning : outcome;
    } catch (error) {
      if (settings.signal.aborted) return stoppedWhileRunning;
      return { output: `The tool failed: ${error instanceof Error ? error.message : String(error)}`, outcome: "failed" };
    }
  };

  const runsAlone = calls.some((entry) => entry.kind === "run" && byName.get(entry.call.name)?.runsAlone);
  if (runsAlone) {
    for (const entry of calls) await recordResult(record, at, entry.call, await one(entry));
  } else {
    // Run together, recorded in the order asked once all have settled, so the log reads the same every time.
    const outcomes = await Promise.all(calls.map(one));
    for (const [index, entry] of calls.entries()) await recordResult(record, at, entry.call, outcomes[index]!);
  }
  return settings.signal.aborted;
}

const stoppedWhileRunning: ToolOutcome = { output: "Stopped by the person before it finished. It may be half-done: check before repeating it.", outcome: "failed", ended: "may_have_run" };
const stoppedBeforeRunning: ToolOutcome = { output: "Not run: the person stopped the turn first.", outcome: "failed", ended: "not_run" };

/** Resolves with the promise's value, or "stopped" as soon as the signal fires. */
function untilStopped<T>(promise: Promise<T>, signal: AbortSignal): Promise<T | "stopped"> {
  if (signal.aborted) return Promise.resolve("stopped");
  return new Promise((resolve, reject) => {
    const onAbort = () => resolve("stopped");
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

async function recordResult(record: (event: LogEvent, message?: Message) => Promise<void>, at: () => string, call: { id: string; name: string }, outcome: ToolOutcome): Promise<void> {
  await record(
    { type: "tool_result", at: at(), toolCallId: call.id, toolName: call.name, output: outcome.output, outcome: outcome.outcome, ...(outcome.ended ? { ended: outcome.ended } : {}), ...(outcome.mail ? { mail: outcome.mail } : {}) },
    { role: "tool", toolCallId: call.id, toolName: call.name, output: outcome.output, outcome: outcome.outcome },
  );
}

function sleepFor(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(signal.reason);
    }, { once: true });
  });
}
