// The person's one conversation, across every channel (docs/decisions/v1-app.md › 6): a message from any channel goes
// into the same session (`main-N`); the reply goes back to every channel that took part in the turn and shows on any
// other that shows the whole conversation (the app's window); the turn's cards are asked where it started. `/new`
// and `/stop` work from any channel.

import type { AskPerson } from "../agent/guard.ts";
import { cannotSeePicturesWords, type PictureSight } from "../models/index.ts";
import type { Handover, openSession, SessionReply } from "../agent/session.ts";
import { looksLikeTypedAnswer, useTheButtons, type AskedAgain, type Channel, type IncomingMessage, type MessageOutcome, type Receipt } from "../channels/channel.ts";
import { stopReadingPdfs } from "../channels/pdf.ts";
import type { CardOutcomes } from "./card-outcomes.ts";
import { taskOf, type StatusTracker } from "./status.ts";
import { askEverywhere } from "./ask-everywhere.ts";

type Session = ReturnType<typeof openSession>;

/** The AI changed: its name now, the one before, and the handover that one wrote (null when it couldn't). */
export type SwitchedAi = { readonly ai: string; readonly from: string; readonly handover: Handover | null };
type TurnEnded = Extract<SessionReply, { kind: "turn_ended" }>;

export async function personConversation(options: {
  /** Opens conversation number `conversation`, its cards asked through `askPerson`, from a handover when there is one. */
  readonly open: (conversation: number, askPerson: AskPerson, handover?: { readonly text: string; readonly from: string; readonly outsideContent: string | null }) => Promise<Session>;
  readonly conversation: number;
  /** Keeps the new number when `/new` starts the next conversation. */
  readonly saveConversation: (conversation: number) => Promise<void>;
  /** Every channel: what's said on one shows on those that show the whole conversation. */
  readonly channels: () => readonly Channel[];
  readonly status: StatusTracker;
  /** Where each card was shown, so what came of it goes back there. */
  readonly cards: CardOutcomes;
  /** The reply's receipt, with its cost in words (running/receipt.ts); null when the turn only looked. */
  readonly receiptFor: (reply: TurnEnded) => Promise<Receipt | null>;
  /** Whether the AI chosen now can read pictures, asked only for a message that has one. */
  readonly seesPictures: () => Promise<PictureSight>;
}) {
  let number = options.conversation;
  // The turn under way, and the channels its messages came from (where it started first: its cards are asked there).
  // A turn, or asking again about a card: one at a time.
  let current: Promise<unknown> | null = null;
  let turnChannels: Set<Channel> | null = null;
  const turnEnded = () => current?.then(() => undefined, () => undefined);
  // The next conversation while it opens (its tool servers can take seconds): a message waits for it, so it lands
  // in the conversation /stop and closing can reach (step 1's review, finding 5).
  let switching: Promise<void> | null = null;

  // A card goes to every channel the person might answer on (v1-step3.md › 3a): the turn's own with a sound, the
  // others quietly; what comes of it settles it everywhere it was shown.
  const askInTurn: AskPerson = (card, signal) => {
    const first = turnChannels?.values().next().value ?? options.channels()[0];
    if (!first) throw new Error("There's no channel to ask the person on");
    const everywhere = [first, ...options.channels().filter((channel) => channel !== first)];
    options.cards.asked(card.callId, everywhere, card.batch?.map((item) => item.callId));
    return options.status.waitingOn(card.callId, askEverywhere(everywhere, card, signal, (channel) => ({ silent: channel !== first })));
  };
  let session = await options.open(number, askInTurn);

  /** Said on each of `to`, and shown on every other channel that shows the whole conversation. */
  async function say(to: ReadonlySet<Channel>, text: string, receipt: Receipt | null = null): Promise<void> {
    const via = [...to][0]!.name;
    for (const channel of to) await channel.tell(text, receipt ? { receipt } : {});
    for (const other of options.channels()) if (!to.has(other) && other.show) await other.show({ by: "surehand", text, via, ...(receipt ? { receipt } : {}) });
  }

  /** `switched`: the person changed the AI, and what the one before wrote for the next (null: it couldn't). */
  async function newConversation(from: Channel, switched?: SwitchedAi): Promise<void> {
    while (switching) await switching;
    const done = Promise.withResolvers<void>();
    switching = done.promise;
    try {
      // The turn under way is stopped first: once the conversation changes, /stop couldn't reach it.
      session.stop();
      await turnEnded();
      number += 1;
      await options.saveConversation(number);
      session = await options.open(number, askInTurn, switched?.handover ? { ...switched.handover, from: switched.from } : undefined);
    } finally {
      switching = null;
      done.resolve();
    }
    // One ongoing conversation, started fresh: the window marks it with a divider; a channel without one is told.
    const at = new Date().toISOString();
    const mark = switched ? { ai: switched.ai, handedOver: switched.handover !== null } : undefined;
    for (const channel of options.channels()) await channel.startedFresh?.(at, mark);
    if (!from.startedFresh) await from.tell(switched ? `Switched to ${switched.ai}. hubnx Agent still remembers you${switched.handover ? ", and picked up where you left off" : ""}.` : "Fresh start. hubnx Agent still remembers you.");
  }

  /** Stops the turn under way and any PDF being read for a message; false when nothing was running. */
  function stopTurn(): boolean {
    const running = current !== null;
    session.stop();
    return stopReadingPdfs() || running;
  }

  // Closing: every message being answered is answered (or told it was cut short) before the channels stop. One that
  // arrives after closing began is kept for the restart, and answered when hubnx Agent runs again.
  let closing = false;
  const answering = new Set<Promise<unknown>>();

  /** Taken in, unless closing: closing waits for each one taken. */
  function track<Outcome>(work: () => Promise<Outcome>, whenClosing: Outcome): Promise<Outcome> {
    if (closing) return Promise.resolve(whenClosing);
    const answered = work();
    answering.add(answered);
    const settle = () => void answering.delete(answered);
    answered.then(settle, settle);
    return answered;
  }

  async function answerMessage(from: Channel, message: IncomingMessage): Promise<MessageOutcome> {
    const text = message.content.find((part) => part.type === "text")?.text.trim() ?? "";
    for (const other of options.channels()) if (other !== from && other.show) await other.show({ by: "person", text, via: from.name });
    // Checked again after every wait below: a turn started once closing has begun is one nothing stops (finding 6).
    if (closing) return "kept_for_restart";
    if (text === "/new") {
      await newConversation(from);
      return "answered";
    }
    while (switching) await switching;
    if (closing) return "kept_for_restart";
    if (text === "/stop") {
      const running = stopTurn();
      await turnEnded();
      if (!running) await say(new Set([from]), "Nothing was running.");
      return "answered";
    }
    // A typed answer is never an approval (docs/port/asks-first.md), whichever channel the card waits on (finding 11).
    if (options.status.current().kind === "waiting" && looksLikeTypedAnswer(text)) {
      await say(new Set([from]), useTheButtons);
      return "answered";
    }
    // Found out before anything is sent: the message and its files are already kept, so nothing is lost by saying so.
    if (message.content.some((part) => part.type === "image") && (await options.seesPictures()) === "no") {
      await say(new Set([from]), cannotSeePicturesWords);
      return "answered";
    }
    // Someone else's words (a forwarded message) start a turn of their own, marked as outside content: they can't
    // join a turn whose gate was set up without them. Several forwarded at once take turns (finding 3).
    if (message.outsideContent) {
      while (current) {
        await turnEnded();
        if (closing) return "kept_for_restart";
      }
    }
    // A new turn is a task of its own: its cards and tools are counted as its work (status.ts).
    const work = current ? null : options.status.begin(taskOf(text));
    const send = () => session.send(message.content, message.outsideContent ? { outsideContent: message.outsideContent } : {});
    const sending = work ? work.run(send) : send();
    if (!work) {
      // Joins the turn under way: its reply reaches this channel too.
      turnChannels?.add(from);
    } else {
      const channels = new Set([from]);
      turnChannels = channels;
      const tracked = sending.finally(() => {
        current = null;
        turnChannels = null;
        work.end();
      });
      // The turn's failure is answered below; this copy of it must not also go unhandled (finding 4: it ended the
      // command's process).
      tracked.catch(() => undefined);
      current = tracked;
    }
    const channels = turnChannels!;
    const reply = await sending;
    if (reply.kind === "joined_running_turn") {
      await turnEnded();
      return "answered";
    }
    if (closing && reply.outcome.ended === "stopped") {
      // Said, so it's answered: run again by itself after the restart, a half-done step could be done twice.
      await say(channels, "hubnx Agent was closed while working on that, so it stopped part-way. Ask again when it's running if it's still wanted.");
      return "answered";
    }
    const late = from.lateBy(message.sentAt);
    // What was saved to memory is on the receipt, with everything else the turn did: said once.
    const parts = [
      late ? `(Your message from ${ageInWords(late)} ago.)` : "",
      reply.outcome.text,
      reply.notice ?? "",
      reply.memoryFull.length > 0 ? `Memory is full (${reply.memoryFull.join(", ")}): tidy it to save more.` : "",
    ].filter((part) => part.trim() !== "");
    const receipt = await options.receiptFor(reply);
    if (parts.length > 0 || receipt) await say(channels, parts.join("\n\n"), receipt);
    return "answered";
  }

  /** The window's "Ask me again" on a card that got no answer: a fresh card for the very same call, asked on `from`. */
  /** Whether a fresh card was asked: Telegram's button stays when it wasn't (step 3's review, telegram 8). */
  async function askAgain(from: Channel, callId: string): Promise<AskedAgain> {
    while (switching) await switching;
    if (closing) return "not_asked";
    if (current) {
      await say(new Set([from]), "hubnx Agent is busy with something else: ask again once it's done.");
      return "not_asked";
    }
    turnChannels = new Set([from]);
    // A task like a turn: its card is its own (status.ts).
    const work = options.status.begin("Asking again");
    const asking = work.run(() => session.askAgain(callId));
    const tracked = asking.finally(() => {
      work.end();
      current = null;
      turnChannels = null;
    });
    tracked.catch(() => undefined);
    current = tracked;
    const asked = await asking;
    if (asked.kind === "busy") await say(new Set([from]), "hubnx Agent is busy with something else: ask again once it's done.");
    else if (asked.kind === "not_found") await say(new Set([from]), "That card was in an earlier conversation, so it can't be asked again here: ask hubnx Agent in words.");
    else if (asked.kind === "already_answered") await say(new Set([from]), "That was asked again already, and answered.");
    else {
      // Settled like a result in a turn: the card says what came of it.
      options.cards.recorded({ type: "tool_result", at: asked.at, toolCallId: asked.callId, toolName: "", output: asked.result.output, outcome: asked.result.outcome, ...(asked.result.ended ? { ended: asked.result.ended } : {}) });
      return "asked";
    }
    return "not_asked";
  }

  return {
    /** A channel's message; resolves when the turn it started or joined has ended. */
    answer: (from: Channel, message: IncomingMessage) => track(() => answerMessage(from, message), "kept_for_restart" as MessageOutcome),
    /** As `/new`, said on `from`, and like any message, not once closing has begun; `switched` when the AI changed. */
    newConversation: (from: Channel, switched?: SwitchedAi) =>
      track(async (): Promise<MessageOutcome> => {
        await newConversation(from, switched);
        return "answered";
      }, "kept_for_restart"),
    /** What this conversation's AI writes for the next, before a switch (session.ts › handover). */
    handover: () => session.handover(),
    askAgain: (from: Channel, callId: string) => track(() => askAgain(from, callId), "not_asked" as AskedAgain),
    stopTurn,
    /** The current conversation's number: its session is `main-<number>`. */
    number: () => number,
    /** Whether a turn (or an "Ask me again") is under way now, for the Log (running/log.ts). */
    busy: () => current !== null,
    /** Stops the turn under way and takes no more messages; `settled` waits until each one taken is answered. */
    close(): void {
      closing = true;
      session.stop();
      stopReadingPdfs();
    },
    settled: () => Promise.allSettled(answering),
  };
}

function ageInWords(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 120) return `${minutes} minutes`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} hours` : `${Math.round(hours / 24)} days`;
}
