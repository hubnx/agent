// The cards a chat channel has asked and not yet seen ended, and every rule for settling them, the same for every
// channel (docs/port/asks-first.md, docs/decisions/v1-step3.md › 3a). A card is shown once, its first answer wins, a
// stale or forwarded button counts for nothing, an answer given elsewhere ends it here with that answer, and what came
// of it (it ran, failed, got no answer) settles it later, however the channel draws it. A channel supplies only how
// to show a message, edit it and press its buttons (`CardSurface`); Telegram and Discord both ask through this.

import { randomBytes } from "node:crypto";
import type { AskedCard, PersonAnswer } from "../agent/guard.ts";
import { readChoiceData, type Choice } from "./card-layout.ts";
import { cardOutcomeWords, type AskedAgain, type Asking, type CardOutcome } from "./channel.ts";

/** What a shown card is edited to: plain words, or the channel's own format (a card whole), and the buttons it keeps (none: it ends). */
export type CardEdit<Buttons> = { readonly text: string; readonly formatted: boolean; readonly buttons?: Buttons };

/** How a channel shows a card; `Handle` is where one is (its chat and message), `Buttons` its way of writing buttons. */
export type CardSurface<Handle, Buttons> = {
  /** As the person reads it beside a card answered elsewhere: "answered on Telegram". */
  readonly channelName: string;
  /** Edits a shown card. Edits to one card must go in the order asked, the newest winning (channels/pacing.ts). */
  edit(handle: Handle, edit: CardEdit<Buttons>): void;
  same(a: Handle, b: Handle): boolean;
  /** A button that asks again: `data` is what it carries back. */
  askAgainButtons(data: string): Buttons;
  /** "Show all" on a card cut short: its whole text in messages of its own, each at most `partSize` characters. */
  readonly wholeText: {
    readonly partSize: number;
    send(handle: Handle, part: string): Promise<void>;
    /** The rest is too long to send here: said, and left to the window. */
    sayTooLong(handle: Handle): Promise<void>;
  };
};

/** A card ready to show: the channel has drawn it, and says how to send it. */
export type ShownCard<Handle, Buttons> = {
  /** The choices its buttons carry now. */
  readonly offered: ReadonlySet<Choice>;
  /** What it reads once all of it has been sent, and the choices then. */
  readonly whole: CardEdit<Buttons>;
  readonly wholeOffered: ReadonlySet<Choice>;
  /** Sends it, resolving with where it now is. */
  send(): Promise<Handle>;
};

/** What a press came to, for the channel to tell the person at once (Telegram's toast, Discord's answer to the press). */
export type PressResult = {
  /** `answered`: the card ended with this press; `working`: it started something (all of it sent, asking again); `refused`: it counted for nothing. */
  readonly kind: "answered" | "working" | "refused";
  readonly said: string;
};

/** The most parts "Show all" sends; past them the window shows the rest, and the channel offers only the no. */
const mostParts = 12;

export function askedCards<Handle, Buttons>(surface: CardSurface<Handle, Buttons>, options: { readonly onProblem: (text: string) => void; readonly onAskAgain?: (callId: string) => Promise<AskedAgain> }) {
  // Cards waiting for the person's press, by their random id; gone after a restart, so an old card has expired.
  // `shownElsewhere`: the window shows it too, so an answer here says "answered on Telegram" on both copies.
  // `askId`: the ask's own id, for an answer elsewhere.
  type Waiting = { readonly offered: ReadonlySet<Choice>; readonly handle: Handle; readonly card: AskedCard; readonly askId: string; readonly shownElsewhere: boolean; readonly whole: CardEdit<Buttons>; readonly wholeOffered: ReadonlySet<Choice>; resolve(answer: PersonAnswer): void };
  const waiting = new Map<string, Waiting>();
  // "Ask me again" buttons by a short token, the newest kept.
  const askAgainTokens = new Map<string, string>();
  const askAgainCards = new Map<string, string>();
  // Cards whose outcome is still to come, by their tool call, for `settle` to edit once more: one answered yes
  // (`running`: it ran or failed) or one withdrawn (a stop, or its deadline: "no answer by …"). `answeredOn`: the
  // channel it was answered on, when it was shown on more than one.
  const settling = new Map<string, { readonly handle: Handle; readonly card: AskedCard; readonly running: boolean; readonly answeredOn: string | null }>();
  // An answer given elsewhere while a card was being sent (and what came of it, if that came too), by its ask's id:
  // it ends with them once it's sent, instead of as withdrawn.
  const answeredWhileSending = new Map<string, { readonly callId: string; readonly answer: PersonAnswer; readonly on: string; readonly outcome: CardOutcome | null }>();
  // The tool call of each card being sent, by its ask's id, so an answer from elsewhere can be kept for it.
  const sendingCall = new Map<string, string>();
  // What came of a card withdrawn (a stop, its deadline) while it was still being sent, by its tool call: it ends with
  // that once sent, never as plainly withdrawn (step 4's run: a stop during a slow send lost "no answer by …").
  const settledWhileSending = new Map<string, CardOutcome>();
  // Set when hubnx Agent begins closing: a card withdrawn from then on was cut off by the close.
  let closing = false;
  let stopped = false;

  const ended = (card: AskedCard, outcome: CardOutcome, answeredOn: string | null) => `${card.summary}\n\n${cardOutcomeWords(card, outcome, answeredOn)}`;
  const endedAs = (handle: Handle, card: AskedCard, outcome: CardOutcome, answeredOn: string | null) => surface.edit(handle, { text: ended(card, outcome, answeredOn), formatted: false });
  const answered = (answer: PersonAnswer): CardOutcome => (answer === "no" ? { kind: "said_no" } : { kind: "running", always: answer === "yes_always" });

  /** The card's last words: what came of it once answered or withdrawn. */
  function settle(callId: string, outcome: CardOutcome): void {
    const card = settling.get(callId);
    if (!card) {
      // What came of a card still being sent: kept for it, found by its tool call.
      const early = [...answeredWhileSending].find(([, kept]) => kept.callId === callId);
      if (early) answeredWhileSending.set(early[0], { ...early[1], outcome });
      else if ([...sendingCall.values()].includes(callId)) settledWhileSending.set(callId, outcome);
      return;
    }
    settling.delete(callId);
    // No answer came: the card can be asked again from here, as in the window, where it can be at all (telegram 9).
    const words = ended(card.card, outcome, card.answeredOn);
    const again = outcome.kind === "no_answer" && options.onAskAgain && card.card.askAgain === true ? askAgainButton(callId, words) : null;
    surface.edit(card.handle, { text: words, formatted: false, ...(again ? { buttons: again } : {}) });
  }

  /** An "Ask me again" button for this call, by a fresh short token; only the newest few are kept. `words`: the card without it, once asked. */
  function askAgainButton(callId: string, words: string): Buttons {
    const token = randomBytes(9).toString("base64url");
    askAgainTokens.set(token, callId);
    askAgainCards.set(token, words);
    for (const old of [...askAgainTokens.keys()].slice(0, Math.max(0, askAgainTokens.size - 50))) {
      askAgainTokens.delete(old);
      askAgainCards.delete(old);
    }
    return surface.askAgainButtons(`g1:${token}`);
  }

  /** The person answered this card in the window: it ends here with their answer, its buttons gone. */
  function answeredElsewhere(askId: string, answer: PersonAnswer, on: string): void {
    const callBeingSent = sendingCall.get(askId);
    if (callBeingSent !== undefined) answeredWhileSending.set(askId, { callId: callBeingSent, answer, on, outcome: null });
    for (const [cardId, card] of waiting) {
      if (card.askId !== askId) continue;
      waiting.delete(cardId);
      const outcome = answered(answer);
      if (outcome.kind === "running") settling.set(card.card.callId, { handle: card.handle, card: card.card, running: true, answeredOn: on });
      card.resolve(answer);
      endedAs(card.handle, card.card, outcome, on);
    }
  }

  /**
   * The whole of a card cut short, in messages of its own split where the text breaks, then its yes: nothing is
   * approved unread. A card that ended meanwhile (answered elsewhere, past its deadline, hubnx Agent closing) gets nothing
   * more and no buttons back (telegram 1); past `mostParts` the rest is the window's to show, and only the no stays
   * (telegram 7).
   */
  async function showAll(cardId: string, card: Waiting): Promise<void> {
    const parts = textParts(card.card.content ?? "", surface.wholeText.partSize);
    const stillWaiting = () => {
      const current = waiting.get(cardId);
      return current !== undefined && surface.same(current.handle, card.handle) && !closing && !stopped;
    };
    for (const part of parts.slice(0, mostParts)) {
      if (!stillWaiting()) return;
      await surface.wholeText.send(card.handle, part);
    }
    if (!stillWaiting()) return;
    if (parts.length > mostParts) {
      await surface.wholeText.sayTooLong(card.handle);
      return;
    }
    const current = waiting.get(cardId)!;
    waiting.set(cardId, { ...current, offered: current.wholeOffered });
    surface.edit(card.handle, current.whole);
  }

  return {
    /**
     * Shows a card (`prepare` draws it, given its random id) and waits: resolves with the person's press, or "no" when
     * the ask is withdrawn. Throws when it can't be shown, or when hubnx Agent is closing.
     */
    async ask(card: AskedCard, signal: AbortSignal, asking: Asking | undefined, prepare: (cardId: string) => ShownCard<Handle, Buttons>): Promise<PersonAnswer> {
      if (closing || stopped) throw new Error("hubnx Agent is closing, so nobody can be asked");
      const cardId = randomBytes(16).toString("base64url");
      const shown = prepare(cardId);
      const askId = asking?.askId ?? cardId;
      let handle: Handle;
      sendingCall.set(askId, card.callId);
      try {
        handle = await shown.send();
      } catch (error) {
        // Not shown: no answer from elsewhere is kept for it (telegram 11).
        answeredWhileSending.delete(askId);
        settledWhileSending.delete(card.callId);
        throw error;
      } finally {
        sendingCall.delete(askId);
      }
      const before = answeredWhileSending.get(askId);
      answeredWhileSending.delete(askId);
      if (before) {
        const outcome = before.outcome ?? answered(before.answer);
        if (outcome.kind === "running") settling.set(card.callId, { handle, card, running: true, answeredOn: before.on });
        endedAs(handle, card, outcome, before.on);
        return before.answer;
      }
      return new Promise<PersonAnswer>((resolve) => {
        const done = (answer: PersonAnswer) => {
          signal.removeEventListener("abort", withdraw);
          resolve(answer);
        };
        const withdraw = () => {
          if (!waiting.delete(cardId)) return;
          // Withdrawn by its turn: a stop, or its deadline (then `settleCard` says "no answer by …").
          endedAs(handle, card, closing ? { kind: "closed" } : { kind: "withdrawn" }, null);
          settling.set(card.callId, { handle, card, running: false, answeredOn: null });
          const settled = settledWhileSending.get(card.callId);
          settledWhileSending.delete(card.callId);
          if (settled) settle(card.callId, settled);
          done("no");
        };
        waiting.set(cardId, { offered: shown.offered, handle, card, askId, shownElsewhere: (asking?.alsoAskedOn.length ?? 0) > 0, whole: shown.whole, wholeOffered: shown.wholeOffered, resolve: done });
        signal.addEventListener("abort", withdraw, { once: true });
        if (signal.aborted) withdraw();
        settledWhileSending.delete(card.callId);
      });
    },

    /**
     * A button pressed on the message at `on`. The channel has checked the person first (a stranger's press never gets
     * here); this checks the card: still waiting, this message, a choice it offered. The first answer wins: the card is
     * taken from the waiting list before anything else, and its edit is asked before the answer goes on, so what came of
     * it can never be overwritten by "working on it" (telegram 5).
     */
    press(data: string, on: Handle): PressResult {
      if (data.startsWith("g1:")) {
        const token = data.slice(3);
        const callId = askAgainTokens.get(token);
        if (!callId || !options.onAskAgain) return { kind: "refused", said: "This card has expired." };
        // The token is spent, and the old card loses its button, only once a fresh card is asked: a busy hubnx Agent
        // leaves the button working (step 3's review, telegram 8).
        void options
          .onAskAgain(callId)
          .then((asked) => {
            if (asked !== "asked") return;
            askAgainTokens.delete(token);
            const words = askAgainCards.get(token);
            askAgainCards.delete(token);
            if (words) surface.edit(on, { text: words, formatted: false });
          })
          .catch((error: unknown) => options.onProblem(`Couldn't ask again: ${error instanceof Error ? error.message : String(error)}`));
        return { kind: "working", said: "Asking again" };
      }
      const read = readChoiceData(data);
      const card = read ? waiting.get(read.cardId) : undefined;
      // Only the press is answered: the message keeps how it ended ("· answered in the app"), never overwritten (telegram 10).
      if (!read || !card || !surface.same(card.handle, on)) return { kind: "refused", said: "This card has expired." };
      if (!read.choice || !card.offered.has(read.choice)) return { kind: "refused", said: "That isn't one of this card's choices." };
      if (read.choice === "show_all") {
        // Sent apart from the updates, so a /stop or another press isn't held behind it (telegram 7).
        void showAll(read.cardId, card).catch((error: unknown) => options.onProblem(`A card's whole text couldn't be sent to ${surface.channelName}: ${error instanceof Error ? error.message : String(error)}`));
        return { kind: "working", said: "Sending all of it" };
      }
      waiting.delete(read.cardId);
      const answer: PersonAnswer = read.choice === "yes_once" ? "yes_once" : read.choice === "yes_always" ? "yes_always" : "no";
      const outcome = answered(answer);
      const answeredOn = card.shownElsewhere ? surface.channelName : null;
      if (outcome.kind === "running") settling.set(card.card.callId, { handle: card.handle, card: card.card, running: true, answeredOn });
      endedAs(card.handle, card.card, outcome, answeredOn);
      card.resolve(answer);
      return { kind: "answered", said: answer === "no" ? card.card.no : card.card.yes };
    },

    answeredElsewhere,
    settle,
    /** Cards waiting for a press now: a channel shows "typing…" only while nothing waits on the person. */
    waitingCount: () => waiting.size,
    /** False once hubnx Agent is closing: no new card is shown. */
    canAsk: () => !closing && !stopped,
    /** hubnx Agent is closing: a card withdrawn from now on says "hubnx Agent was closed before you answered". */
    closing(): void {
      closing = true;
    },
    /** A card still waiting is withdrawn (its turn has been stopped first, so this isn't recorded as the person's no). */
    stop(): void {
      stopped = true;
      for (const [id, card] of waiting) {
        waiting.delete(id);
        endedAs(card.handle, card.card, { kind: "closed" }, null);
        card.resolve("no");
      }
      // Running when hubnx Agent closed: its result never came.
      for (const [callId, card] of settling) {
        settling.delete(callId);
        if (card.running) endedAs(card.handle, card.card, { kind: "may_have_run" }, card.answeredOn);
      }
    },
  };
}

/**
 * Text in parts of at most `size` characters, for messages a chat takes whole, split where the text breaks: at a line
 * end, else a sentence end, else a space, a word cut only when one is longer than a part (v1-step3.md ›
 * Step 3's fresh review).
 */
export function textParts(text: string, size: number): string[] {
  const parts: string[] = [];
  let rest = Array.from(text);
  while (rest.length > size) {
    const window = rest.slice(0, size).join("");
    const at = [window.lastIndexOf("\n"), Math.max(window.lastIndexOf(". "), window.lastIndexOf("! "), window.lastIndexOf("? ")), window.lastIndexOf(" ")].find((index) => index > size / 4);
    // A part that ends right where the text breaks is a whole part.
    const cut = rest[size] === "\n" || rest[size] === " " ? size : at === undefined ? size : Array.from(window.slice(0, at + 1)).length;
    parts.push(rest.slice(0, cut).join("").trimEnd());
    rest = rest.slice(cut);
    while (rest[0] === "\n" || rest[0] === " ") rest = rest.slice(1);
  }
  if (rest.length > 0) parts.push(rest.join(""));
  return parts;
}
