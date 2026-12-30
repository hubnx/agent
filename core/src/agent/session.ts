// A session: one person's (or one group's) conversation, kept in its log. One turn runs at a time; a message
// that arrives during a turn joins it at its next round, and any left over start the next turn. Before a
// turn, the log is made whole (a crash-cut line trimmed, calls a crash left unanswered answered), the
// person's message is saved, and a session close to its model's context window is compacted
// (docs/port/agent-loop.md).

import { readFile, truncate } from "node:fs/promises";
import { callCost, contextWindowOf, ModelError, type ModelProvider, type ModelRoute, type UserPart } from "../models/index.ts";
import type { GrantStore } from "../safety/grants.ts";
import { charactersPerToken, compactionThreshold, planCompaction, writeHandover } from "./compaction.ts";
import { failureWords } from "./activity.ts";
import { failureNotice } from "./failure-notice.ts";
import { memoryForPrompt, memorySection, readMemory, type MemoryFileName } from "../memory/files.ts";
import { guardTurn, outsideContentRead, type AskPerson, type SafeTool } from "./guard.ts";
import { memoryToolName, memoryTools } from "./memory-tools.ts";
import { appendEvent, appendEvents, currentSeries, originalCallId, readLog, sessionLogPath, type LogEvent, type Series } from "./session-log.ts";
import { receiptLines, type ReceiptLine } from "./receipt.ts";
import { stampedWith } from "./stamp.ts";
import { runTurn, type ToolOutcome, type TurnOutcome, type TurnSettings } from "./turn.ts";

export type SessionOptions = {
  readonly dataFolder: string;
  /** `main` for the person's own chats on every channel; a group's own key for each group. */
  readonly sessionKey: string;
  readonly provider: ModelProvider;
  readonly route: ModelRoute;
  readonly model: string;
  /** Built once, when a series starts, then fixed until the next one. */
  readonly buildSystemPrompt: () => Promise<string>;
  /** Every tool declares its effect; the gate asks the person where the effect calls for it (docs/port/asks-first.md). */
  readonly tools: readonly SafeTool[];
  readonly askPerson: AskPerson;
  /** How long a question waits for the person: 15 minutes by default; a schedule's run, which nobody watches, waits longer. */
  readonly answerTimeoutMs?: number;
  /** The person's standing yeses ("Always send to Ann"). */
  readonly grants: GrantStore;
  /** The person's time zone, for the time line each message carries. */
  readonly timeZone: string;
  /** A schedule's run, named on its cards as where the step came from; otherwise the person's conversation. */
  readonly origin?: { readonly kind: "schedule"; readonly name: string };
  /** Each event as it's written to the log: the running hubnx Agent settles a card from its outcome. */
  readonly onRecorded?: (event: LogEvent) => void;
  /**
   * What the AI before this one wrote about the conversation when the person switched AIs: a new conversation starts
   * from it, as a compacted one starts from its summary, labeled as that AI's (docs/decisions/v1-step2.md › How).
   */
  readonly handover?: { readonly text: string; readonly from: string; readonly outsideContent: string | null };
  /** The reason the person gave with a no to a card, once (the channels' `noReason`). */
  readonly noReason?: (callId: string) => string | null;
  readonly onText?: TurnSettings["onText"];
  readonly onTextWithdrawn?: TurnSettings["onTextWithdrawn"];
  readonly onRetry?: TurnSettings["onRetry"];
  /**
   * The month's cap refused a call in the person's conversation: asks them whether this task may go on a little past
   * it. What they answered is logged here; `lapse`, when they said yes, ends the allowance once the turn ends.
   */
  readonly onCapReached?: (refusal: ModelError, signal: AbortSignal) => Promise<CapAnswer | null>;
  /** What the AI's next step could cost, for a card to say when it's a large share of what's left (guard.ts). */
  readonly spendingNote?: () => Promise<string | null>;
  readonly maxRounds?: number;
  /** The model's window in tokens, where the person sets it: a local runner's is whatever it was started with. */
  readonly contextWindow?: number;
  /** "loaded" for the person's own chats; "not_loaded" for a group's, which never sees the person's memory. */
  readonly memory: "loaded" | "not_loaded";
  readonly now?: () => Date;
};

/**
 * The person's answer at the cap, as logged: the card's id and words, and the end of the allowance when they said yes.
 * Null when no card was asked (its step alone needs more than the $1 could give) or the turn was stopped: nothing to log.
 */
export type CapAnswer = { readonly callId: string; readonly summary: string; readonly answer: "yes_once" | "no" | "no_answer_in_time"; readonly lapse: (() => void) | null };

/** What the AI before writes for the next when the person switches, and the outside content it was written from. */
export type Handover = { readonly text: string; readonly outsideContent: string | null };

export type SessionReply =
  /** The message went into the turn already running. */
  | { readonly kind: "joined_running_turn" }
  | {
      readonly kind: "turn_ended";
      readonly outcome: TurnOutcome;
      /** What to tell the person when the turn didn't do what they asked, in plain words; null when it replied. */
      readonly notice: string | null;
      /** True when the session was compacted before this turn. */
      readonly compacted: boolean;
      /** Why compaction was needed but failed; the turn ran on the full history. */
      readonly compactionFailed: string | null;
      /** True when a line a crash cut short was removed from the log first (its text stays in the log, never in a reply). */
      readonly logRepaired: boolean;
      /** Calls a crash left unanswered, now answered as interrupted. */
      readonly answeredAfterCrash: number;
      /** What this turn saved to or removed from memory, to show the person ("Saved to MEMORY.md: …"). */
      readonly savedToMemory: readonly string[];
      /** Memory files past their size: the person is asked to tidy them. */
      readonly memoryFull: readonly MemoryFileName[];
      /** What the turn did, from the log (agent/receipt.ts): empty when it only looked. */
      readonly receipt: readonly ReceiptLine[];
      /** The turn's model calls: dollars spent where priced, and whether any call had no price to count. */
      readonly cost: { readonly usd: number; readonly unpriced: boolean };
    };

/**
 * What came of asking again about a card that got no answer (docs/decisions/v1-screens.md › Step 1): `busy` while a
 * turn runs; `not_found` when the call isn't a card in this conversation that went unanswered; otherwise the new
 * card's call and what came of it.
 */
export type AskedAgain =
  | { readonly kind: "busy" }
  | { readonly kind: "not_found" }
  /** Asked again already, and answered: asking once more could do it twice. */
  | { readonly kind: "already_answered" }
  | { readonly kind: "asked"; readonly callId: string; readonly at: string; readonly result: ToolOutcome };

const longestNotedResult = 300;

/** One per log file, shared by every session object opened on it, so two can never run turns at once. */
type SharedState = { running: AbortController | null; steering: (readonly UserPart[])[] };
const sharedStates = new Map<string, SharedState>();

export function openSession(options: SessionOptions) {
  const path = sessionLogPath(options.dataFolder, options.sessionKey);
  const now = options.now ?? (() => new Date());
  const at = () => now().toISOString();
  const record = async (event: LogEvent) => {
    await appendEvent(path, event);
    options.onRecorded?.(event);
  };
  const shared = sharedStates.get(path) ?? { running: null, steering: [] };
  sharedStates.set(path, shared);
  // The memory tools are part of a private chat's tools from its first turn, so its tool list never changes.
  const tools: readonly SafeTool[] = options.memory === "loaded" ? [...options.tools, ...memoryTools({ dataFolder: options.dataFolder, timeZone: options.timeZone, now })] : options.tools;

  /** Makes the log whole, saves the message, compacts if needed: everything a turn needs before it runs. */
  async function prepare(content: readonly UserPart[], signal: AbortSignal, outsideContent: string | null) {
    const repairedLine = await trimUnfinishedLine();
    let { events } = await readLog(path);
    const existing = currentSeries(events);
    // One conversation, one kind: a group opened on a private chat's log would show the group the person's
    // memory in its fixed system prompt, and a private chat opened on a group's log would lack the memory tools.
    if (existing && (existing.start.memoryVersions !== null) !== (options.memory === "loaded")) {
      throw new Error(`${path} was started ${existing.start.memoryVersions === null ? "without" : "with"} the person's memory; open it the same way`);
    }
    // Another model from the same company: the conversation goes on with it (v1-step2.md › 2d).
    if (existing && existing.start.route === options.route && existing.model !== options.model) {
      await record({ type: "model_changed", at: at(), model: options.model });
      ({ events } = await readLog(path));
    }
    // Tools added or taken away since the conversation began (a mailbox or calendar connected, or disconnected): the
    // conversation goes on in a new series with the tools and instructions hubnx Agent has now, copied over as a
    // compaction copies it, so the same chat can use them (step 5's review, C3).
    const sameTools = (start: Extract<LogEvent, { type: "series_started" }>) => start.tools.map((tool) => tool.name).sort().join() === tools.map((tool) => tool.spec.name).sort().join();
    if (existing && !sameTools(existing.start)) {
      const memory = options.memory === "loaded" ? await readMemory(options.dataFolder) : null;
      const section = memory ? memorySection(memory) : "";
      const seriesEvents = events.slice(events.findLastIndex((event) => event.type === "series_started") + 1);
      await record({
        ...existing.start,
        at: at(),
        model: existing.model,
        systemPrompt: section === "" ? await options.buildSystemPrompt() : `${await options.buildSystemPrompt()}\n\n${section}`,
        tools: tools.map((tool) => tool.spec),
        outsideContentRead: outsideContentRead(seriesEvents) ?? existing.start.outsideContentRead,
        memoryVersions: memory ? Object.fromEntries(memory.map((file) => [file.name, file.hash])) : null,
      });
      for (const event of seriesEvents) {
        if (event.type === "user_message" || event.type === "tool_result" || event.type === "turn_interrupted") await record({ ...event, copied: true });
        // As text and calls: provider-only reasoning isn't re-sent into a new series.
        if (event.type === "assistant_turn") await record({ ...event, replay: null, copied: true });
      }
      ({ events } = await readLog(path));
    }
    if (!existing) {
      const memory = options.memory === "loaded" ? await readMemory(options.dataFolder) : null;
      const section = memory ? memorySection(memory) : "";
      const start: LogEvent = {
        type: "series_started",
        at: at(),
        route: options.route,
        model: options.model,
        systemPrompt: section === "" ? await options.buildSystemPrompt() : `${await options.buildSystemPrompt()}\n\n${section}`,
        tools: tools.map((tool) => tool.spec),
        summary: options.handover ? `Handover written by ${options.handover.from}, the AI before this one, when the person switched; where it disagrees with the person's own words, their words are right.\n\n${options.handover.text}` : null,
        quotes: [],
        // A handover is written from what the conversation before read: its outside content comes with it (step 2's
        // review, agent finding 1), so a page's words carried over still can't pass for the person's.
        outsideContentRead: options.handover?.outsideContent ?? null,
        memoryVersions: memory ? Object.fromEntries(memory.map((file) => [file.name, file.hash])) : null,
      };
      await record(start);
      events = [start];
    }
    const answeredAfterCrash = await answerUnansweredCalls(events);
    // Saved before any summary call, so a crash while compacting can't lose it.
    await record({ type: "user_message", at: at(), content });
    // A message that carries outside content (a schedule check's finding from a page) marks the conversation
    // as having read it, as a tool that reads one would.
    if (outsideContent !== null) await record({ type: "outside_content_read", at: at(), tool: "a schedule's check", source: outsideContent });
    ({ events } = await readLog(path));
    const series = currentSeries(events)!;
    const compaction = await compactIfNeeded(series, events, signal);
    return { compacted: compaction.series !== null, compactionFailed: compaction.failed, logRepaired: repairedLine !== null, answeredAfterCrash };
  }

  /** Trims a last line a crash cut short, to the byte after the last complete line, and notes it. */
  async function trimUnfinishedLine(): Promise<string | null> {
    let bytes: Buffer;
    try {
      bytes = await readFile(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    const end = bytes.lastIndexOf(0x0a) + 1;
    if (end === bytes.length) return null;
    // Cut by bytes, not by the decoded text: a character split mid-way decodes to a different length.
    const dropped = bytes.subarray(end).toString("utf8");
    await truncate(path, end);
    await record({ type: "log_repaired", at: at(), droppedText: dropped });
    return dropped;
  }

  /** A call with no result (hubnx Agent closed or crashed mid-tool) makes every later request one providers refuse. */
  async function answerUnansweredCalls(events: readonly LogEvent[]): Promise<number> {
    const startIndex = events.findLastIndex((event) => event.type === "series_started");
    const pending = new Map<string, string>();
    for (const event of events.slice(startIndex + 1)) {
      if (event.type === "assistant_turn") for (const call of [...event.toolCalls, ...event.heldBackCalls]) pending.set(call.id, call.name);
      if (event.type === "tool_result") pending.delete(event.toolCallId);
    }
    if (pending.size === 0) return 0;
    await appendEvents(path, [
      ...[...pending].map(([toolCallId, toolName]): LogEvent => ({
        type: "tool_result",
        at: at(),
        toolCallId,
        toolName,
        output: "hubnx Agent stopped before this finished (it was closed or crashed). It may be half-done: check before repeating it.",
        outcome: "failed",
        ended: "may_have_run",
      })),
      { type: "turn_interrupted", at: at(), reason: "crashed", detail: `${pending.size} tool calls were left unfinished` },
    ]);
    return pending.size;
  }

  async function compactIfNeeded(series: Series, events: readonly LogEvent[], signal: AbortSignal): Promise<{ series: Series | null; failed: string | null }> {
    const window = options.contextWindow ?? contextWindowOf(series.start.route, series.model).tokens;
    const seriesEvents = events.slice(events.findLastIndex((event) => event.type === "series_started") + 1);
    // The last call's own count, or the conversation's size when that's larger: one big tool result can push
    // the next call past the window, and a call that failed for it reports no count at all.
    const lastCall = [...seriesEvents].reverse().find((event) => event.type === "assistant_turn" && !event.copied);
    const reported = lastCall?.type === "assistant_turn" ? lastCall.usage.inputTokens : 0;
    const estimated = JSON.stringify([series.start.systemPrompt, series.start.tools, series.messages]).length / charactersPerToken;
    if (Math.max(reported, estimated) <= compactionThreshold(window)) return { series: null, failed: null };
    try {
      const plan = await planCompaction({ provider: options.provider, series, events: seriesEvents, at: at(), signal, inputBudgetTokens: window * 0.5 });
      await record({ type: "summary_call", at: at(), usage: plan.usage, cost: callCost(series.start.route, series.model, plan.usage, now()) });
      // The summary carries what was read forward, so the series does too: its cards keep naming the source.
      const start = { ...plan.start, outsideContentRead: outsideContentRead(seriesEvents) ?? series.start.outsideContentRead };
      // The new series and its kept part in one write: a crash can't leave a series without its latest request.
      await appendEvents(path, [start, ...plan.kept]);
      return { series: currentSeries([start, ...plan.kept]), failed: null };
    } catch (error) {
      // A failed summary leaves the session as it was; the person is told, and it's tried again next turn.
      const failure = error instanceof ModelError ? error : new ModelError({ kind: "malformed_response", provider: options.provider.displayName, message: String(error) });
      await record({ type: "model_call_failed", at: at(), kind: failure.kind, message: failure.message, usage: failure.usage, cost: failure.usage ? callCost(series.start.route, series.model, failure.usage, now()) : null });
      // The person is told in plain words; the provider's own text stays in the log's failed-call line.
      return { series: null, failed: `The conversation couldn't be summarized: ${failureWords(failure.kind)}. It's tried again with the next message.` };
    }
  }

  /**
   * Appends each memory file that changed since the conversation last saw it, the person's edits included,
   * so the next model call reads the latest version without the fixed system prompt changing. Returns the
   * files past their size.
   */
  async function noteMemoryChanges(): Promise<MemoryFileName[]> {
    if (options.memory !== "loaded") return [];
    const { events } = await readLog(path);
    const startIndex = events.findLastIndex((event) => event.type === "series_started");
    const start = events[startIndex];
    if (start?.type !== "series_started" || start.memoryVersions === null) return [];
    const seen: Record<string, string> = { ...start.memoryVersions };
    for (const event of events.slice(startIndex + 1)) if (event.type === "memory_changed") seen[event.file] = event.hash;
    const files = await readMemory(options.dataFolder);
    const changed = files.filter((file) => seen[file.name] !== file.hash);
    await appendEvents(path, changed.map((file): LogEvent => ({ type: "memory_changed", at: at(), file: file.name, text: memoryForPrompt(file), hash: file.hash })));
    return files.filter((file) => file.share > 1).map((file) => file.name);
  }

  /** The message as the model sees it: the person's time first, since the system prompt can't change. */
  function stamped(content: readonly UserPart[]): readonly UserPart[] {
    return stampedWith(content, now(), options.timeZone);
  }

  /** The gate for this conversation as its log stands: built fresh each time, so outside content read earlier counts. */
  function guardFrom(events: readonly LogEvent[], series: Series) {
    return guardTurn({
      timeZone: options.timeZone,
      ...(options.origin ? { origin: options.origin } : {}),
      tools,
      events: events.slice(events.findLastIndex((event) => event.type === "series_started") + 1),
      history: events,
      carriedOver: series.start.outsideContentRead,
      grants: options.grants,
      askPerson: options.askPerson,
      record,
      ...(options.answerTimeoutMs ? { answerTimeoutMs: options.answerTimeoutMs } : {}),
      ...(options.spendingNote ? { spendingNote: options.spendingNote } : {}),
      ...(options.noReason ? { noReason: options.noReason } : {}),
      now,
    });
  }

  return {
    /**
     * A handover for the next AI, written now by this one, from the whole conversation; the last summary when this AI
     * can't (its limits reached), or nothing when there's nothing to hand over.
     */
    async handover(): Promise<Handover | null> {
      if (shared.running) return null;
      const { events } = await readLog(path);
      const series = currentSeries(events);
      if (!series) return null;
      const seriesEvents = events.slice(events.findLastIndex((event) => event.type === "series_started") + 1);
      const outsideContent = outsideContentRead(seriesEvents) ?? series.start.outsideContentRead;
      const handed = (text: string | null): Handover | null => (text === null ? null : { text, outsideContent });
      if (!seriesEvents.some((event) => event.type === "user_message")) return handed(series.start.summary);
      try {
        const window = options.contextWindow ?? contextWindowOf(series.start.route, series.model).tokens;
        const written = await writeHandover({ provider: options.provider, series, events: seriesEvents, signal: AbortSignal.timeout(90_000), inputBudgetTokens: window * 0.5 });
        await record({ type: "summary_call", at: at(), usage: written.usage, cost: callCost(series.start.route, series.model, written.usage, now()) });
        return handed(written.text);
      } catch {
        return handed(series.start.summary);
      }
    },

    /**
     * Asks again about a card that got no answer: the very call it showed, frozen, through the gate as it judges now
     * (a fresh card, a fresh deadline), then run on a yes. It happens outside a model turn, so the model is told in
     * hubnx Agent's words what came of it: a call it never made in this form can't go into the log as a tool's result
     * (providers refuse a result without its call).
     */
    async askAgain(callId: string): Promise<AskedAgain> {
      if (shared.running) return { kind: "busy" };
      const controller = new AbortController();
      shared.running = controller;
      try {
        await trimUnfinishedLine();
        const { events } = await readLog(path);
        const series = currentSeries(events);
        // A card asked again is `<call>~<n>`: every ask of one call, the first included, by the call it showed.
        const first = originalCallId(callId);
        const asks = events.filter((event): event is Extract<LogEvent, { type: "approval" }> => event.type === "approval" && (event.toolCallId === first || event.toolCallId.startsWith(`${first}~`)));
        const call = events.flatMap((event) => (event.type === "assistant_turn" ? event.toolCalls : [])).find((each) => each.id === first);
        const tool = call && tools.find((each) => each.spec.name === call.name);
        const latest = asks.at(-1);
        if (!series || !call || !tool || !latest) return { kind: "not_found" };
        // Only while its latest ask went unanswered: once answered, asking again could do it twice.
        if (latest.answer !== "no_answer_in_time") return { kind: "already_answered" };
        const unanswered = latest;
        const again = { ...call, id: `${first}~${asks.length}` };
        const guard = guardFrom(events, series);
        const decision = await guard.approve(again, tool, controller.signal);
        let result: ToolOutcome;
        if (decision.decision !== "allowed") result = { output: `Not run: ${decision.reason}`, outcome: "failed", ended: "not_run" };
        else {
          const wrapped = guard.tools.find((each) => each.spec.name === call.name)!;
          try {
            // What the person chose runs, as on a first card: a draft, or their edited text (step 5's review, S1).
            result = await wrapped.run(decision.input ?? again.input, controller.signal, { id: again.id });
          } catch (error) {
            result = controller.signal.aborted ? { output: "Stopped before it finished.", outcome: "failed", ended: "may_have_run" } : { output: `The tool failed: ${error instanceof Error ? error.message : String(error)}`, outcome: "failed" };
          }
        }
        const output = Array.from(result.output.trim());
        const shown = output.length > longestNotedResult ? `${output.slice(0, longestNotedResult - 1).join("")}…` : output.join("");
        const what = result.outcome === "succeeded" ? `They said yes, and it was done: ${shown}` : result.ended === "not_run" ? `It wasn't done: ${shown.replace(/^Not run: /, "")}` : `They said yes, and it ${result.ended === "may_have_run" ? "may have partly happened" : "failed"}: ${shown}`;
        const at = now().toISOString();
        await record({ type: "asked_again", at, toolCallId: first, askedAs: again.id, outcome: result.outcome, ...(result.ended ? { ended: result.ended } : {}), output: result.output });
        await record({ type: "user_message", at, fromSurehand: true, content: stamped([{ type: "text", text: `[hubnx Agent: the person asked to be asked again about “${unanswered.summary}”, which had gone unanswered. ${what}]` }]) });
        return { kind: "asked", callId: again.id, at, result };
      } finally {
        shared.running = null;
      }
    },

    /** `outsideContent` names where the message's words came from when they aren't the person's own. */
    async send(content: readonly UserPart[], sending: { readonly outsideContent?: string } = {}): Promise<SessionReply> {
      if (shared.running) {
        // The running turn's gate was set up without it, so outside words can't join it.
        if (sending.outsideContent !== undefined) throw new Error("A message carrying outside content can't join a running turn");
        shared.steering.push(stamped(content));
        return { kind: "joined_running_turn" };
      }
      const controller = new AbortController();
      shared.running = controller;
      try {
        const prepared = await prepare(stamped(content), controller.signal, sending.outsideContent ?? null);
        let incoming: readonly UserPart[] | "already_in_series" = "already_in_series";
        // Every pass's saves, so a save made before a steering message is still listed in the reply.
        const savedToMemory: string[] = [];
        const receipt: ReceiptLine[] = [];
        const cost = { usd: 0, unpriced: false };
        while (true) {
          const memoryFull = await noteMemoryChanges();
          const { events } = await readLog(path);
          const series = currentSeries(events)!;
          const guard = guardFrom(events, series);
          // Messages that start this pass (sent while the last reply was being written) aren't in the log yet:
          // their addresses count as seen from the start (the tools review).
          if (incoming !== "already_in_series") guard.notePersonWords(incoming);
          const before = events.length;
          // A task allowed past the cap keeps that allowance until this turn ends, however it ends.
          let lapse: (() => void) | null = null;
          const onCapReached = options.onCapReached;
          const atCap = onCapReached
            ? async (refusal: ModelError): Promise<boolean> => {
                const asked = await onCapReached(refusal, controller.signal);
                if (asked === null) return false;
                // Held before the answer is logged, so a log that can't be written never leaves the allowance on (core 6).
                lapse = asked.lapse;
                await record({ type: "approval", at: now().toISOString(), toolCallId: asked.callId, tool: "spending_cap", summary: asked.summary, cameAfter: null, answer: asked.answer, reason: null });
                return asked.lapse !== null;
              }
            : null;
          const outcome = await runTurn(
            {
              provider: options.provider,
              series,
              tools: guard.tools,
              approve: guard.approve,
              approveRound: guard.approveRound,
              record: guard.record,
              // Taken mid-turn: their addresses count as seen at once.
              takeSteering: () => {
                const taken = shared.steering.splice(0);
                for (const content of taken) guard.notePersonWords(content);
                return taken;
              },
              signal: controller.signal,
              searched: guard.noteSearched,
              searchStoredOnly: guard.searchStoredOnly,
              ...(options.onText ? { onText: options.onText } : {}),
              ...(options.onTextWithdrawn ? { onTextWithdrawn: options.onTextWithdrawn } : {}),
              ...(options.onRetry ? { onRetry: options.onRetry } : {}),
              ...(options.maxRounds ? { maxRounds: options.maxRounds } : {}),
              ...(atCap ? { onCapReached: atCap } : {}),
              now,
            },
            incoming,
          ).finally(() => (lapse as (() => void) | null)?.());
          const turnEvents = (await readLog(path)).events.slice(before);
          const notice = failureNotice(outcome, turnEvents, options.provider.displayName);
          savedToMemory.push(...savedIn(turnEvents));
          receipt.push(...receiptLines(turnEvents, tools, options.timeZone));
          for (const event of turnEvents) {
            const spent = event.type === "assistant_turn" && !event.copied ? event.cost : event.type === "model_call_failed" || event.type === "summary_call" ? event.cost : null;
            if (spent?.kind === "priced") cost.usd += spent.usd;
            if (spent?.kind === "unpriced") cost.unpriced = true;
          }
          const ended = { kind: "turn_ended" as const, outcome, notice, compacted: prepared.compacted, compactionFailed: prepared.compactionFailed, logRepaired: prepared.logRepaired, answeredAfterCrash: prepared.answeredAfterCrash, savedToMemory: [...savedToMemory], memoryFull, receipt: [...receipt], cost: { ...cost } };
          if (shared.steering.length === 0) return ended;
          if (outcome.ended === "stopped") {
            // Stopping ends the work, not the person's words: messages sent meanwhile are kept for the next turn.
            await appendEvents(path, shared.steering.splice(0).map((queued): LogEvent => ({ type: "user_message", at: at(), content: queued })));
            return ended;
          }
          // Messages the turn ended before taking start one more turn, together.
          incoming = shared.steering.splice(0).flat();
        }
      } finally {
        shared.running = null;
      }
    },

    /** Stops the running turn: a pending approval ends, running tools are told to stop, the turn is recorded as stopped. */
    stop(): void {
      shared.running?.abort();
    },
  };
}

/** The memory tool's successful changes in a turn's events, as the person reads them. */
function savedIn(events: readonly LogEvent[]): string[] {
  const memoryCalls = new Set(events.flatMap((event) => (event.type === "assistant_turn" ? event.toolCalls.filter((call) => call.name === memoryToolName).map((call) => call.id) : [])));
  return events.flatMap((event) => (event.type === "tool_result" && event.outcome === "succeeded" && memoryCalls.has(event.toolCallId) ? [event.output.replace(/: done\.$/, "")] : []));
}
