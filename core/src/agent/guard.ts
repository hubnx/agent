// Connects the gate to a turn: the approval function the loop calls before every tool call, and the tools
// wrapped so that reading outside content is noticed. Outside content already in the conversation is read
// from the log and from what the series carried over through compaction, so it needs no state of its own
// (docs/port/asks-first.md). Every judgment is recorded for the person's log (docs/port/the-log.md).

import type { ToolCall, ToolSpec, UserPart, WebSource } from "../models/index.ts";
import { addressesInText } from "../email/address.ts";
import { addressesIn, normalAddress } from "../web/fetch.ts";
import { decide, type ApprovalCard, type DescribeContext, type Grant, type MailSeen, type Origin, type Provenance, type ToolSafety } from "../safety/gate.ts";
import type { GrantStore } from "../safety/grants.ts";
import { isPersonsOwn, type LogEvent } from "./session-log.ts";
import { personText } from "./stamp.ts";
import type { AgentTool, ApprovalDecision, ToolOutcome, TurnSettings } from "./turn.ts";

/** The person's answer, from a button: a typed "yes" is never one (the channel only turns buttons into these). */
/**
 * The person's answer to a card. Beside yes, always and no, a send card in the window takes two more
 * (v1-screens.md › Step 5): the text the person edited, which is what runs ("Send edited version"), and "draft",
 * the same message saved to Drafts instead.
 */
export type PersonAnswer = "yes_once" | "yes_always" | "no" | "draft" | { readonly kind: "yes_edited"; readonly content: string } | { readonly kind: "chosen"; readonly callIds: readonly string[] };

/** Whether an answer lets the step run (as asked, edited, or as a draft). */
export function isYes(answer: PersonAnswer): boolean {
  return answer !== "no";
}

/** Where the step a card asks about came from, as the card says it (docs/decisions/v1-screens.md › Step 1). */
export type CardSource = { readonly kind: "person"; readonly at: string; readonly words: string } | { readonly kind: "schedule"; readonly name: string };

/** A card as it's asked: the gate's card, and the turn's facts around it. */
export type AskedCard = ApprovalCard & {
  /**
   * One card for several sends one step asked at once (v1-screens.md › Step 5): each item as its own card would show
   * it, ticked; the answer is all of them, the ticked ones (`chosen`), or none.
   */
  readonly batch?: readonly { readonly callId: string; readonly summary: string; readonly lead: string | null; readonly content: string | null; readonly facts: readonly string[] }[];
  /** A send card in the window: its text can be edited before it runs, and it can be saved as a draft instead. */
  readonly editable?: boolean;
  readonly offerDraft?: boolean;
  /** The tool call it's for: its outcome settles the card once it has run. */
  readonly callId: string;
  /** No answer by then is a no: a clock time on the card, never a countdown. */
  readonly answerBy: string;
  /** For saying the card's times as the person reads them. */
  readonly timeZone: string;
  /** Null when outside content was read first: the card's `cameAfter` line says so instead. */
  readonly source: CardSource | null;
  /** The setting the card is about, linked from it where a channel can open it (the cap's card: Settings at the limit). */
  readonly changeSetting?: "monthly_cap";
  /** A card that got no answer can be asked again: only the person's conversation's (a schedule's run or the cap's card can't be; step 3's review, telegram 9). */
  readonly askAgain?: boolean;
  /** "No, because…" is offered: only on a card whose no is read with its reason (the gate's; not the cap's, whose no ends the task and tells the AI nothing). */
  readonly offerReason?: boolean;
};

/** Shows the card to the person on their channel and waits for a button; the signal ends the wait when the turn is stopped. */
export type AskPerson = (card: AskedCard, signal: AbortSignal) => Promise<PersonAnswer>;

/** The longest stretch of the person's words a card quotes. */
const quotedCharacters = 280;

/** A tool with its effect declared: the only kind a session runs. */
export type SafeTool = AgentTool & { readonly spec: ToolSpec; readonly safety: ToolSafety };

const defaultAnswerTimeoutMs = 15 * 60_000;

export function guardTurn(options: {
  readonly tools: readonly SafeTool[];
  /** The current series' events, after its `series_started`. */
  readonly events: readonly LogEvent[];
  /** The whole conversation, compactions included: who sent what is read from all of it (step 5's review, S6). */
  readonly history?: readonly LogEvent[];
  /** The outside content the series carried over from before its last compaction. */
  readonly carriedOver: string | null;
  readonly grants: GrantStore;
  readonly askPerson: AskPerson;
  /** Appends to the session's log: each judgment, for the person's log. */
  readonly record: (event: LogEvent) => Promise<void>;
  readonly answerTimeoutMs?: number;
  /** The person's own words a compaction carried over (its quotes): addresses in them count as seen. */
  readonly carriedWords?: readonly string[];
  /** The person's time zone, for the card's times; UTC when not given. */
  readonly timeZone?: string;
  /** A schedule's run, named on its cards; otherwise the person's own conversation, quoted on them. */
  readonly origin?: { readonly kind: "schedule"; readonly name: string };
  /** What the AI's next step could cost, when that's worth saying on a card (v1-screens.md › Step 3); null when not. */
  readonly spendingNote?: () => Promise<string | null>;
  /** The reason the person gave with a no to the card for this call ("No, because…"), once; null when none. Taken after every ask, whatever its outcome. */
  readonly noReason?: (callId: string) => string | null;
  readonly now?: () => Date;
}): { readonly tools: readonly AgentTool[]; readonly approve: TurnSettings["approve"]; readonly approveRound: NonNullable<TurnSettings["approveRound"]>; readonly notePersonWords: (content: readonly UserPart[]) => void; readonly noteSearched: (sources: readonly WebSource[]) => Promise<void> } {
  const now = options.now ?? (() => new Date());
  const byName = new Map(options.tools.map((tool) => [tool.spec.name, tool]));
  let cameAfter = outsideContentRead(options.events) ?? options.carriedOver;
  // Addresses the conversation has shown: the person's messages (a file's or a forwarded message's words included, which
  // a card then asks about) and pages read (tools that provide addresses), never the model's own words or anything
  // that can repeat them, so a made-up address carrying data out
  // (`?q=<private data>`) is refused (docs/port/tools.md › 5).
  const addressesSeen = new Set<string>((options.carriedWords ?? []).flatMap(addressesIn));
  const noteText = (text: string) => {
    for (const address of addressesIn(text)) addressesSeen.add(address);
  };
  // What an email, a file or a forwarded message showed and the person never gave, with where each came from
  // (v1-step5.md › decision 2; 0.3 review, finding 2): a link from one opens only on a card, even one appearing word for
  // word; a send to an address from one says so. An email is read from the messages' own headers (a mail tool's `mail`
  // facts), never from the words of its output, which the email's sender writes (step 5's review, E3 and E4); a file's
  // or a forwarded message's words are marked by the channel that took them (`UserPart.cameFrom`).
  const personLinks = new Set<string>((options.carriedWords ?? []).flatMap(addressesIn));
  const personEmails = new Set<string>((options.carriedWords ?? []).flatMap(addressesInText));
  const outsideAddresses = new Map<string, Origin>();
  const outsideLinks = new Map<string, Origin>();
  const outsideLinkPaths = new Map<string, Origin>();
  const mailMessages = new Map<string, { readonly sender: string; readonly subject: string }>();
  const noteOutsideLink = (url: string, origin: Origin) => {
    const normal = normalAddress(url);
    if (!normal || personLinks.has(normal)) return;
    if (!outsideLinks.has(normal)) outsideLinks.set(normal, origin);
    const path = linkPath(normal);
    if (path && !outsideLinkPaths.has(path)) outsideLinkPaths.set(path, origin);
  };
  const noteOutsideWords = (origin: Origin, shown: { readonly addresses: readonly string[]; readonly links: readonly string[] }) => {
    for (const address of shown.addresses) if (!personEmails.has(address) && !outsideAddresses.has(address)) outsideAddresses.set(address, origin);
    for (const link of shown.links) noteOutsideLink(link, origin);
  };
  const noteMail = (seen: MailSeen) => {
    for (const message of seen.messages) {
      if (message.messageId) mailMessages.set(message.messageId, { sender: message.sender, subject: message.subject });
      noteOutsideWords({ kind: "email", named: message.sender }, message);
    }
  };
  const provenance: Provenance = {
    addressOrigin: (address) => outsideAddresses.get(address.trim().toLowerCase()) ?? null,
    linkOrigin: (url) => {
      const normal = normalAddress(url);
      if (!normal || personLinks.has(normal)) return null;
      return outsideLinks.get(normal) ?? outsideLinkPaths.get(linkPath(normal) ?? "") ?? null;
    },
    message: (messageId) => mailMessages.get(messageId.trim()) ?? null,
  };
  /**
   * A page opened from a link in an email, a file or a forwarded message hands its own links on as from there, so each
   * needs its own card too: one yes never opens a whole page of addresses (step 5's review, E5).
   */
  const outsidePageOrigin = (input: unknown): Origin | null => {
    let text: string;
    try {
      text = JSON.stringify(input) ?? "";
    } catch {
      return null;
    }
    for (const url of addressesIn(text)) {
      const origin = provenance.linkOrigin(url);
      if (origin !== null) return origin.named.startsWith("a page ") ? origin : { kind: origin.kind, named: `a page ${origin.named} ${origin.kind === "email" ? "sent" : "linked to"}` };
    }
    return null;
  };
  const noteResult = (safety: ToolSafety | undefined, input: unknown, result: { readonly output: string; readonly mail?: MailSeen }, trustMail: boolean) => {
    if (result.mail && (trustMail || safety?.mailContent)) noteMail(result.mail);
    const pageOrigin = safety?.providesAddresses ? outsidePageOrigin(input) : null;
    if (pageOrigin !== null) for (const url of addressesIn(result.output)) noteOutsideLink(url, pageOrigin);
  };
  /** One address, as the web fetch tool compares them (fragment off, host lowercased): unusable ones are left out. */
  const noteAddress = (url: string) => {
    const normal = normalAddress(url);
    if (normal) addressesSeen.add(normal);
  };
  /**
   * The person's own links and addresses are theirs, wherever they appeared before. A file's or a forwarded message's
   * are outside ones, as an email's are: they never become the person's, and don't take an email's card away.
   */
  const notePersonAddresses = (content: readonly UserPart[]) => {
    for (const part of content) {
      if (part.type !== "text") continue;
      if (part.cameFrom) {
        noteOutsideWords(part.cameFrom, { addresses: addressesInText(part.text), links: addressesIn(part.text) });
        continue;
      }
      for (const url of addressesIn(part.text)) {
        const normal = normalAddress(url) ?? url;
        personLinks.add(normal);
        outsideLinks.delete(normal);
      }
      for (const address of addressesInText(part.text)) {
        personEmails.add(address);
        outsideAddresses.delete(address);
      }
    }
  };
  // The person's latest words, which a card quotes as where its step came from.
  let lastWords: { readonly at: string; readonly words: string } | null = null;
  /** The person's words in this series: their addresses count as seen, and the latest are what a card quotes. */
  const noteWordsSeen = (content: readonly UserPart[], at: string) => {
    for (const part of content) if (part.type === "text") noteText(part.text);
    const words = personText(content);
    if (words !== "") lastWords = { at, words: Array.from(words).length > quotedCharacters ? `${Array.from(words).slice(0, quotedCharacters - 1).join("")}…` : words };
  };
  const notePersonWords = (content: readonly UserPart[], at = now().toISOString()) => {
    noteWordsSeen(content, at);
    notePersonAddresses(content);
  };
  const source = (): CardSource | null => (options.origin ?? (lastWords ? { kind: "person", ...lastWords } : null));
  // Who sent what, from the whole conversation in order (an address the person gives later is theirs from then on).
  const callInputs = new Map<string, unknown>();
  for (const event of options.history ?? options.events) {
    if (isPersonsOwn(event)) notePersonAddresses(event.content);
    if (event.type === "assistant_turn") for (const call of event.toolCalls) callInputs.set(call.id, call.input);
    // Facts in the log were written by a mail tool when it ran, so they hold even if that tool is gone now.
    if (event.type === "tool_result") noteResult(byName.get(event.toolName)?.safety, callInputs.get(event.toolCallId), event, true);
  }
  for (const event of options.events) {
    if (isPersonsOwn(event)) noteWordsSeen(event.content, event.at);
    if (event.type === "tool_result" && byName.get(event.toolName)?.safety.providesAddresses) noteText(event.output);
    // Pages a search cited earlier in the conversation stay openable (agent finding 8).
    if (event.type === "assistant_turn") for (const source of event.sources ?? []) noteAddress(source.url);
  }
  const callsThisTurn = new Map<string, number>();

  const tools = options.tools.map(
    (tool): AgentTool => ({
      ...tool,
      async run(input, signal, call) {
        // Noticed whatever the outcome: a failed read's error, or a thrown one, still carries the page's
        // words to the model (step 3's review, 2026-11-13).
        const note = async (outcome?: ToolOutcome) => {
          if (!tool.safety.bringsOutsideContent) return;
          // One email read is named by who sent it and its subject, so the card says which to doubt (step 5's review, E12).
          const one = tool.safety.mailContent && outcome?.mail?.messages.length === 1 ? outcome.mail.messages[0]! : null;
          cameAfter = one ? `an email from ${one.sender} (“${shortened(one.subject, 80)}”)` : describeSource(tool.safety, input);
          await options.record({ type: "outside_content_read", at: now().toISOString(), tool: tool.spec.name, source: cameAfter });
        };
        try {
          const outcome = await tool.run(input, signal, call);
          await note(outcome);
          if (tool.safety.providesAddresses) noteText(outcome.output);
          noteResult(tool.safety, input, outcome, false);
          return outcome;
        } catch (error) {
          await note();
          throw error;
        }
      },
    }),
  );

  const approve: TurnSettings["approve"] = async (call, _tool, signal) => {
    const safety = byName.get(call.name)?.safety;
    // Standing yeses matter only to sending, and one hubnx Agent can't read grants nothing: it never blocks a
    // read (the second review, 2026-11-13).
    const grants = safety?.effect === "sends" ? await options.grants.active(now()).catch(() => []) : [];
    const calls = (callsThisTurn.get(call.name) ?? 0) + 1;
    callsThisTurn.set(call.name, calls);
    const overLimit = safety?.perTurnLimit !== undefined && calls > safety.perTurnLimit;
    const decision = overLimit ? ({ kind: "refuse", reason: `${call.name} can be used at most ${safety!.perTurnLimit} times in one turn; say what was found so far.` } as const) : decide(call, safety, { grants, cameAfter, addressesSeen, provenance, callId: call.id });
    const judged = async (answer: Extract<LogEvent, { type: "approval" }>["answer"], summary: string, source: string | null, reason: string | null, late: { readonly answerBy: string; readonly asleepUntil: string | null } | null = null, invalidRequest = false) =>
      options.record({ type: "approval", at: now().toISOString(), toolCallId: call.id, tool: call.name, summary, cameAfter: source, answer, reason, ...(late ? { answerBy: late.answerBy, ...(late.asleepUntil ? { asleepUntil: late.asleepUntil } : {}) } : {}), ...(invalidRequest ? { invalidRequest: true } : {}) });

    if (decision.kind === "refuse") {
      await judged("refused", describeOr(safety, call, { addressesSeen, provenance, callId: call.id }), cameAfter, decision.reason, null, decision.invalid === true);
      return declined(decision.reason);
    }
    if (decision.kind === "run") {
      const used = grantUsed(call, safety, grants, { addressesSeen, provenance, callId: call.id });
      if (used) {
        await options.grants.touch(used, now());
        await judged("standing_yes", describeOr(safety, call, { addressesSeen, provenance, callId: call.id }), null, null);
      }
      return { decision: "allowed" };
    }

    const { card } = decision;
    const waitMs = options.answerTimeoutMs ?? defaultAnswerTimeoutMs;
    const answerBy = new Date(now().getTime() + waitMs);
    const spending = (await options.spendingNote?.().catch(() => null)) ?? null;
    const asked: AskedCard = { ...card, facts: spending === null ? card.facts : [...card.facts, spending], callId: call.id, answerBy: answerBy.toISOString(), timeZone: options.timeZone ?? "UTC", source: card.cameAfter === null ? source() : null, askAgain: options.origin === undefined, editable: safety?.editable !== undefined, offerDraft: safety?.draftInput !== undefined, offerReason: options.noReason !== undefined };
    // Its own signal ends when the turn stops or the wait runs out, so the channel can close the card's buttons.
    const asking = new AbortController();
    const stopAsking = () => asking.abort();
    signal.addEventListener("abort", stopAsking, { once: true });
    let waited: Waited<PersonAnswer>;
    // The reason the person wrote with a no, taken however the ask ended (a yes, a stop, the deadline): kept past this
    // card it would be told to the AI, and put in the Log, with the next no asked for the same call (the cards review, 4).
    let reasonWithNo: string | null = null;
    try {
      waited = await untilDeadline(options.askPerson(asked, asking.signal), answerBy, waitMs, now);
    } finally {
      signal.removeEventListener("abort", stopAsking);
      asking.abort();
      reasonWithNo = options.noReason?.(call.id) ?? null;
    }
    // A button pressed after the turn was stopped answers nothing: no run, no standing yes.
    if (signal.aborted) return declined("the turn was stopped before the answer came");
    if (waited.kind === "late") {
      await judged("no_answer_in_time", card.summary, card.cameAfter, null, { answerBy: asked.answerBy, asleepUntil: waited.asleepUntil });
      return declined(waited.asleepUntil ? "no answer came in time: the computer was asleep past the deadline" : "no answer came in time");
    }
    const answer = waited.answer;
    // The person's own text runs as they wrote it, and a draft saves instead (v1-screens.md › Step 5): only where the
    // card offered it, never another field than the one shown.
    if (typeof answer === "object" && answer.kind === "yes_edited" && safety?.editable && typeof answer.content === "string" && answer.content.trim() !== "") {
      await options.record({ type: "approval", at: now().toISOString(), toolCallId: call.id, tool: call.name, summary: card.summary, cameAfter: card.cameAfter, answer: "yes_edited", edited: answer.content, reason: null });
      return { decision: "allowed", input: { ...(typeof call.input === "object" && call.input !== null ? call.input : {}), [safety.editable]: answer.content } };
    }
    if (answer === "draft" && safety?.draftInput) {
      await judged("draft", card.summary, card.cameAfter, null);
      return { decision: "allowed", input: safety.draftInput(call.input) };
    }
    if (answer === "yes_once" || answer === "yes_always") {
      // "Always" counts only where it was offered; anything else is a yes for this once.
      let always = answer === "yes_always" && card.offerAlways !== null && card.recipient !== null;
      let reason: string | null = null;
      if (always) {
        // The person's yes stands even if it can't be kept for next time.
        await options.grants.add({ effect: "sends", tool: call.name, recipient: card.recipient! }, now()).catch(() => {
          always = false;
          reason = "the standing yes couldn't be saved, so this was a yes for this once";
        });
      }
      await judged(always ? "yes_always" : "yes_once", card.summary, card.cameAfter, reason);
      return { decision: "allowed" };
    }
    // Their reason goes to the AI with the no, in their own words, so its next try is right (Hermes #157342).
    const because = answer === "no" ? reasonWithNo : null;
    await judged("no", card.summary, card.cameAfter, because === null ? null : `you said no: “${because}”`);
    return declined(answer !== "no" ? "no clear answer was given" : because === null ? "the person said no" : `the person said no, because: “${because}”`);
  };

  /**
   * A reply searched the web with the AI's own search (v1-step2.md › 2c): what it brought in is outside content, as a
   * page opened is, and the pages it cites may be opened, as addresses the conversation has shown.
   */
  const noteSearched = async (sources: readonly WebSource[]) => {
    cameAfter = sources.length > 0 ? `web search results (${sources.slice(0, 3).map((source) => hostOf(source.url)).join(", ")})` : "web search results";
    for (const source of sources) noteAddress(source.url);
    await options.record({ type: "outside_content_read", at: now().toISOString(), tool: "web_search", source: cameAfter });
  };

  /**
   * One card for a batch (v1-screens.md › Step 5): a round's several calls to one sending tool that would each be
   * asked are asked once, "Send 3 emails", each item ticked. Calls a rule refuses or a standing yes allows aren't in
   * it (`approve` settles them alone); each call batched is recorded and answered on its own. Never "always".
   */
  const approveRound: NonNullable<TurnSettings["approveRound"]> = async (calls, signal) => {
    const decided = new Map<string, ApprovalDecision>();
    const byTool = new Map<string, ToolCall[]>();
    for (const call of calls) if (byName.get(call.name)?.safety.effect === "sends") byTool.set(call.name, [...(byTool.get(call.name) ?? []), call]);
    for (const [name, group] of byTool) {
      if (group.length < 2) continue;
      const safety = byName.get(name)!.safety;
      const grants = await options.grants.active(now()).catch(() => []);
      const asking = group.flatMap((call) => {
        const decision = decide(call, safety, { grants, cameAfter, addressesSeen, provenance, callId: call.id });
        return decision.kind === "ask" ? [{ call, card: decision.card }] : [];
      });
      if (asking.length < 2) continue;
      for (const { call } of asking) callsThisTurn.set(call.name, (callsThisTurn.get(call.name) ?? 0) + 1);
      const first = asking[0]!.card;
      const noun = safety.batchNoun ?? "of these";
      const waitMs = options.answerTimeoutMs ?? defaultAnswerTimeoutMs;
      const answerBy = new Date(now().getTime() + waitMs);
      const card: AskedCard = {
        ...first,
        summary: `${first.yes} ${asking.length} ${noun}`,
        yes: `${first.yes} ${asking.length} ${noun}`,
        content: null,
        lead: null,
        recipient: null,
        facts: [],
        offerAlways: null,
        cameAfter: asking.find((each) => each.card.cameAfter !== null)?.card.cameAfter ?? null,
        object: `${asking.length} ${noun}`,
        callId: asking[0]!.call.id,
        answerBy: answerBy.toISOString(),
        timeZone: options.timeZone ?? "UTC",
        source: first.cameAfter === null ? source() : null,
        askAgain: false,
        offerReason: options.noReason !== undefined,
        batch: asking.map(({ call, card: item }) => ({ callId: call.id, summary: item.summary, lead: item.lead ?? null, content: item.content, facts: item.facts })),
      };
      const stop = new AbortController();
      const stopAsking = () => stop.abort();
      signal.addEventListener("abort", stopAsking, { once: true });
      let waited: Waited<PersonAnswer>;
      let reasonWithNo: string | null = null;
      try {
        waited = await untilDeadline(options.askPerson(card, stop.signal), answerBy, waitMs, now);
      } finally {
        signal.removeEventListener("abort", stopAsking);
        stop.abort();
        reasonWithNo = options.noReason?.(card.callId) ?? null;
      }
      const answer = waited.kind === "answered" && !signal.aborted ? waited.answer : null;
      const because = answer === "no" ? reasonWithNo : null;
      const chosen = answer === "yes_once" ? new Set(asking.map(({ call }) => call.id)) : typeof answer === "object" && answer !== null && answer.kind === "chosen" ? new Set(answer.callIds) : new Set<string>();
      for (const { call, card: item } of asking) {
        const record = (answerGiven: Extract<LogEvent, { type: "approval" }>["answer"], reason: string | null) =>
          options.record({ type: "approval", at: now().toISOString(), toolCallId: call.id, tool: call.name, summary: item.summary, cameAfter: item.cameAfter, answer: answerGiven, reason, ...(waited.kind === "late" ? { answerBy: card.answerBy, ...(waited.asleepUntil ? { asleepUntil: waited.asleepUntil } : {}) } : {}) });
        if (signal.aborted) {
          decided.set(call.id, declined("the turn was stopped before the answer came"));
        } else if (waited.kind === "late") {
          await record("no_answer_in_time", null);
          decided.set(call.id, declined("no answer came in time"));
        } else if (chosen.has(call.id)) {
          await record("yes_once", null);
          decided.set(call.id, { decision: "allowed" });
        } else {
          await record("no", answer !== "no" ? "you left it out" : because === null ? null : `you said no: “${because}”`);
          decided.set(call.id, declined(answer !== "no" ? "the person left this one out" : because === null ? "the person said no" : `the person said no, because: “${because}”`));
        }
      }
    }
    return decided;
  };

  return { tools, approve, approveRound, notePersonWords, noteSearched };
}

function declined(reason: string): ApprovalDecision {
  return { decision: "declined", reason };
}

/** The most recent outside content these events record, carried over through compaction too. */
function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** A link's address without what comes after its path: the same link with data added still came from the email (S4). */
function linkPath(normal: string): string | null {
  try {
    const url = new URL(normal);
    return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
  } catch {
    return null;
  }
}

function shortened(text: string, most: number): string {
  const characters = Array.from(text);
  return characters.length > most ? `${characters.slice(0, most - 1).join("")}…` : text;
}

export function outsideContentRead(events: readonly LogEvent[]): string | null {
  const read = events.findLast((event) => event.type === "outside_content_read");
  return read?.type === "outside_content_read" ? read.source : null;
}

function describeSource(safety: ToolSafety, input: unknown): string {
  try {
    // A source that can't be named, or names itself as nothing, is still outside content.
    return safety.bringsOutsideContent?.(input)?.trim() || "outside content";
  } catch {
    return "outside content";
  }
}

function describeOr(safety: ToolSafety | undefined, call: { name: string; input: unknown }, context: DescribeContext): string {
  try {
    return safety?.describe(call.input, context).summary ?? `Use the tool ${call.name}`;
  } catch {
    return `Use the tool ${call.name}`;
  }
}

function grantUsed(call: { name: string; input: unknown }, safety: ToolSafety | undefined, grants: readonly Grant[], context: DescribeContext): Grant | undefined {
  if (safety?.effect !== "sends") return undefined;
  const recipient = safety.describe(call.input, context).recipient;
  return grants.find((grant) => grant.tool === call.name && grant.recipient === recipient);
}

type Waited<T> = { readonly kind: "answered"; readonly answer: T } | { readonly kind: "late"; readonly asleepUntil: string | null };

/**
 * The answer, or late. The deadline holds by the clock: a computer asleep pauses timers, so a yes given after waking
 * would otherwise run on a card long past its time (docs/decisions/v1-screens.md › Step 1: never late on a stale yes).
 * The clock is checked a few times a wait; a gap far longer than one check spans a sleep, and a sleep the deadline
 * fell inside is said, with when the computer woke. The timer alone still ends the wait when the clock is held still
 * (a test's fixed clock).
 */
function untilDeadline<T>(promise: Promise<T>, deadline: Date, waitMs: number, now: () => Date): Promise<Waited<T>> {
  const checkEveryMs = Math.max(5, Math.min(10_000, waitMs / 4));
  return new Promise((resolve, reject) => {
    let checkedAt = now().getTime();
    let settled = false;
    const finish = (waited: Waited<T> | { readonly kind: "failed"; readonly error: unknown }) => {
      if (settled) return;
      settled = true;
      clearInterval(clock);
      clearTimeout(timer);
      if (waited.kind === "failed") reject(waited.error);
      else resolve(waited);
    };
    /** Late when the clock is past the deadline; asleep when it got there in one long gap. */
    const lateNow = (): Waited<T> | null => {
      const at = now().getTime();
      const slept = at - checkedAt > checkEveryMs * 3 && checkedAt < deadline.getTime();
      checkedAt = at;
      if (at < deadline.getTime()) return null;
      return { kind: "late", asleepUntil: slept ? new Date(at).toISOString() : null };
    };
    const clock = setInterval(() => {
      const late = lateNow();
      if (late) finish(late);
    }, checkEveryMs);
    const timer = setTimeout(() => finish(lateNow() ?? { kind: "late", asleepUntil: null }), waitMs);
    promise.then(
      (answer) => finish(lateNow() ?? { kind: "answered", answer }),
      // A channel that couldn't show the card fails the ask, said as such ("approval couldn't be asked").
      (error: unknown) => finish({ kind: "failed", error }),
    );
  });
}
