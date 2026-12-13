// What every channel (Telegram, the app's window) gives the running hubnx Agent (core/src/running/): the person's
// messages in; replies, cards and what was said elsewhere out. One conversation runs across them all
// (docs/decisions/v1-app.md › 6).

import type { AskedCard, PersonAnswer } from "../agent/guard.ts";
import { marks, type Mark } from "../agent/marks.ts";
import type { ReceiptLine } from "../agent/receipt.ts";
import { clockTime } from "../schedules/zoned.ts";
import type { UserPart } from "../models/index.ts";

export type IncomingMessage = {
  readonly content: readonly UserPart[];
  /** When the person sent it (or edited it): a late one is answered with its age said. */
  readonly sentAt: Date;
  readonly edited: boolean;
  /** Where the words came from when they aren't the person's own (a message they forwarded): outside content. */
  readonly outsideContent: string | null;
};

/**
 * How a message's turn ended, for the channel to mark it: "answered" marks it handled; "kept_for_restart" leaves it
 * to be handled again when hubnx Agent next starts (one that came in while hubnx Agent was closing, never lost).
 */
export type MessageOutcome = "answered" | "kept_for_restart";

/** `silent`: delivered on time without a sound, as a schedule's message at night is (running/quiet-hours.ts). */
export type Delivery = { readonly silent: boolean };

/**
 * How a card is asked: `alsoAskedOn` names the other channels showing it, so an answer given here says where it was
 * given ("answered in the app") on every copy: a trust signal when someone else could answer from the person's phone
 * or with their bot token (v1-step3.md › 3a's review).
 */
export type Asking = Delivery & {
  readonly alsoAskedOn: readonly string[];
  /** This ask's own id, the same on every channel: an answer elsewhere ends only this card, never another with the same tool call (step 3's review, telegram 2). */
  readonly askId: string;
};

/** How old a message is when it counts as late, and is answered with its age said. */
const lateMs = 10 * 60_000;

/** How late a message is, in milliseconds, for answering with its age said; null when it isn't late. */
export function lateBy(sentAt: Date, now: Date): number | null {
  const age = now.getTime() - sentAt.getTime();
  return age > lateMs ? age : null;
}

/** The window's own channel name, as a card's "answered in the app" says it. */
export const appChannelName = "the app";

/** Something said on another channel, for a channel that shows the whole conversation (the app's window). */
export type SaidElsewhere = { readonly by: "person" | "surehand"; readonly text: string; readonly via: string; readonly receipt?: Receipt };

/** Under a reply in a turn that acted (docs/decisions/v1-app.md › 8): what it did, from the log, and what it cost. */
export type Receipt = { readonly lines: readonly ReceiptLine[]; readonly cost: string };

export type TellExtras = { readonly delivery?: Delivery; readonly receipt?: Receipt };

/** How a card ended, as facts (`cardOutcomeWords` says them, the same on every channel). */
export type CardOutcome =
  /** The person chose yes; the action is running. */
  | { readonly kind: "running"; readonly always: boolean }
  /** `as`: done as the person chose it when that wasn't plainly yes (an edited text sent, a draft saved). */
  | {
      readonly kind: "done";
      readonly at: string;
      readonly as?: "edited" | "draft";
      /** One card for a batch: how many of its items went, were left out, or failed (v1-step5.md › decision 6). */
      readonly batch?: { readonly done: number; readonly of: number; readonly leftOut: number; readonly failed: number; readonly mayHave: number; readonly why: string | null };
    }
  | { readonly kind: "failed"; readonly why: string }
  /** It started, and whether it finished isn't known (stopped, closed or crashed mid-way). */
  | { readonly kind: "may_have_run" }
  /** The person said yes, and the turn was stopped before it ran. */
  | { readonly kind: "stopped_before_running" }
  | { readonly kind: "said_no" }
  | { readonly kind: "no_answer"; readonly answerBy: string; readonly asleepUntil: string | null }
  /** Its turn was stopped first. */
  | { readonly kind: "withdrawn" }
  /** hubnx Agent was closed first. */
  | { readonly kind: "closed" };

export type Channel = {
  /** As the person reads it beside something said there ("on Telegram"). */
  readonly name: string;
  /** Starts it; a refusal (a revoked token) is thrown in plain words. */
  start(): Promise<void>;
  /**
   * hubnx Agent is closing: a card withdrawn from now on says "hubnx Agent was closed before you answered", and no new
   * card is shown. Called before the turns are stopped.
   */
  closing(): void;
  /**
   * Withdraws what's still waiting and stops. Its turns are stopped first (running/start.ts), so a card ended here is
   * never recorded as the person's no.
   */
  stop(): Promise<void>;
  tell(markdown: string, extras?: TellExtras): Promise<void>;
  /** Shows the card with buttons; resolves with the person's choice, or "no" when the signal withdraws it. */
  askPerson(card: AskedCard, signal: AbortSignal, asking?: Asking): Promise<PersonAnswer>;
  /** False when a card can't be asked here now (Telegram not paired yet), so it isn't counted as shown here. */
  canAsk?(): boolean;
  /**
   * The reason the person gave here with their no to the card asked for `callId` ("No, because…"), handed over once,
   * then forgotten; null when they gave none. Their own words, passed to the AI so its next try is right. A reason
   * never outlives its card: asking a new card for the same `callId` drops one still held.
   */
  noReason?(callId: string): string | null;
  /** The card asked for `callId` settles with what came of it, once known (it ran, failed, or no answer came). */
  settleCard?(callId: string, outcome: CardOutcome): void;
  /**
   * The person answered this card on another channel (v1-step3.md › 3a: a card answered on either): it ends here with
   * their answer, as if given here, never as withdrawn, saying where (`on`, that channel's name); what comes of it
   * settles it later (`settleCard`). A card still being shown when the answer comes ends the same way once it is.
   */
  answeredElsewhere?(askId: string, answer: PersonAnswer, on: string): void;
  /** The person named their assistant (Settings › Your assistant): a channel with a name of its own takes it (Telegram's bot). */
  named?(name: string): Promise<void>;
  /** How late a message is, for answering with its age said; null when it isn't. */
  lateBy(sentAt: Date): number | null;
  /** Only a channel that shows the whole conversation has this. */
  show?(said: SaidElsewhere): Promise<void>;
  /**
   * The person's reply as it's being written, whole so far; null once it's over (said as a message, or withdrawn).
   * Only a channel that shows a reply growing has this (the window); nothing of it is kept.
   */
  draft?(text: string | null): void;
  /** Marks where a fresh start began, for a channel that shows the whole conversation (the window's divider). */
  startedFresh?(at: string, switched?: { readonly ai: string; readonly handedOver: boolean }): Promise<void>;
};

/** Makes a channel, given what answers its messages: resolves when the turn the message started or joined ends. */
/**
 * Makes a channel that hands the person's messages to `answer`, and `askAgain`: "Ask me again" pressed on a card that
 * got no answer, for a channel whose card can carry the button (Telegram; the window asks through its own requests).
 */
export type ChannelMaker = (answer: (message: IncomingMessage) => Promise<MessageOutcome>, askAgain: (callId: string) => Promise<AskedAgain>) => Channel;

/** What "Ask me again" came to: a fresh card shown, or not (busy, or a card that can't be asked again from here). */
export type AskedAgain = "asked" | "not_asked";

/**
 * A typed "yes" or "no" while a card waits: never an approval (docs/port/asks-first.md), only a card's buttons are.
 * The conversation answers it with `useTheButtons`, whichever channel the card waits on (running/conversation.ts).
 */
export function looksLikeTypedAnswer(text: string): boolean {
  return /^\s*(yes|y|ok|okay|sure|go ahead|do it|no|n|nope|don't|stop)\s*[.!]*\s*$/i.test(text);
}

export const useTheButtons = "Please use the buttons on the card above to answer it.";

/** The card's fixed lines, the same on every channel (docs/decisions/v1-screens.md › Step 1). */
export function cardLines(card: Omit<AskedCard, "tool">): { readonly facts: readonly string[]; readonly source: string | null; readonly warning: string | null; readonly deadline: string } {
  const at = (iso: string) => clockTime(iso, card.timeZone);
  return {
    facts: [...card.facts, card.costUsd !== null ? `Spends $${card.costUsd.toFixed(2)}` : null, card.undoable ? null : "Can't be undone"].filter((fact) => fact !== null),
    source: card.source === null ? null : card.source.kind === "person" ? `You asked at ${at(card.source.at)}: “${card.source.words}”` : `Your schedule “${card.source.name}” asked for this`,
    warning: card.cameAfter === null ? null : `This came after hubnx Agent read ${card.cameAfter}: check it's what you want.`,
    deadline: `No answer by ${at(card.answerBy)} means no`,
  };
}

/**
 * What a settled card says came of it: "Sent to Ann · 9:16 AM", "Not sent · you said no"; with where it was answered
 * when it was shown on more than one channel (`answeredOn`, the channel's name): "… · answered on Telegram".
 */
export function cardOutcomeWords(card: Pick<AskedCard, "yes" | "done" | "notDone" | "recipient" | "timeZone">, outcome: CardOutcome, answeredOn: string | null = null): string {
  const words = outcomeWords(card, outcome);
  return answeredOn === null ? words : `${words} · ${answeredOn === appChannelName ? "answered in the app" : `answered on ${answeredOn}`}`;
}

function outcomeWords(card: Pick<AskedCard, "yes" | "done" | "notDone" | "recipient" | "timeZone">, outcome: CardOutcome): string {
  const at = (iso: string) => clockTime(iso, card.timeZone);
  switch (outcome.kind) {
    case "running":
      return `You chose “${card.yes}”${outcome.always ? " (always)" : ""} · working on it`;
    case "done":
      if (outcome.as === "draft") return `Saved as a draft · ${at(outcome.at)}`;
      // The settled line people glance at later: never "Sent" over a batch with an item left out (decision 6).
      if (outcome.batch) {
        const { done, of, leftOut, failed, mayHave, why } = outcome.batch;
        return `${card.done} ${done}${done < of ? ` of ${of}` : ""} · ${at(outcome.at)}${leftOut > 0 ? ` · you left ${leftOut} out` : ""}${mayHave > 0 ? ` · ${mayHave} may have gone: check before trying again` : ""}${failed > 0 ? ` · ${failed} didn't go${why ? `: ${why}` : ""}` : ""}`;
      }
      return `${card.done}${outcome.as === "edited" ? " (edited)" : ""}${card.recipient ? ` to ${card.recipient}` : ""} · ${at(outcome.at)}`;
    case "failed":
      return `${card.notDone} · it failed: ${outcome.why}`;
    case "may_have_run":
      return "May have partly happened · check before trying again";
    case "stopped_before_running":
      return `${card.notDone} · stopped before it ran`;
    case "said_no":
      return `${card.notDone} · you said no`;
    case "no_answer":
      return outcome.asleepUntil ? `${card.notDone} · your computer was asleep until ${at(outcome.asleepUntil)}` : `${card.notDone} · no answer by ${at(outcome.answerBy)}`;
    case "withdrawn":
      return `${card.notDone} · stopped before you answered`;
    case "closed":
      return `${card.notDone} · hubnx Agent was closed before you answered`;
  }
}

// A failure may have partly happened (a send cut off mid-way may still have gone out), so it's marked as one.
const receiptMarks: Record<ReceiptLine["kind"], Mark> = { done: "done", not_done: "not_done", failed: "may_have_happened", may_have_run: "may_have_happened" };

/** A receipt line's mark and words, the same on every channel: "✗", "Not sent: an email to Bo · you said no". */
export function receiptLineWords(line: ReceiptLine): { readonly mark: string; readonly words: string } {
  return { mark: marks[receiptMarks[line.kind]], words: `${line.what} · ${line.kind === "done" ? line.when : line.why ?? line.when}` };
}

/** The most actions a one-line receipt names before "and N more". */
const namedInOneLine = 3;

/**
 * A receipt as one line under a reply, for a channel where a list would outgrow the reply (Telegram, v1-screens.md ›
 * Step 3): "✓ Did: sent an email to Ann, set up the schedule “Water” · ✗ Not sent: an email to Bo (you said no) · 2¢".
 * Done steps first in one list, then each one not done or unsure with its reason, then the cost; the window shows all.
 */
export function receiptOneLine(receipt: Receipt): string {
  const done = receipt.lines.filter((line) => line.kind === "done").map((line) => line.what.charAt(0).toLowerCase() + line.what.slice(1));
  const named = done.length > namedInOneLine ? [...done.slice(0, namedInOneLine), `and ${done.length - namedInOneLine} more`] : done;
  const others = receipt.lines.filter((line) => line.kind !== "done").map((line) => `${marks[receiptMarks[line.kind]]} ${line.what}${line.why ? ` (${line.why})` : ""}`);
  return [...(named.length > 0 ? [`${marks.done} Did: ${named.join(", ")}`] : []), ...others, receipt.cost].join(" · ");
}
